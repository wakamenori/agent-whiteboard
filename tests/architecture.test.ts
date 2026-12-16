import { readdir, readFile } from 'node:fs/promises';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'vite';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const NODE_BUILTIN_NAMES = new Set(
  builtinModules.flatMap((mod) => {
    const bare = mod.startsWith('node:') ? mod.slice(5) : mod;
    return [bare, `node:${bare}`];
  }),
);

function isNodeBuiltinSpecifier(specifier: string): boolean {
  if (specifier.startsWith('node:')) return true;
  const root = specifier.split('/')[0] ?? specifier;
  return NODE_BUILTIN_NAMES.has(specifier) || NODE_BUILTIN_NAMES.has(root);
}

function isFsBuiltinSpecifier(specifier: string): boolean {
  const bare = specifier.startsWith('node:') ? specifier.slice(5) : specifier;
  return bare === 'fs' || bare.startsWith('fs/');
}

function packageRootName(specifier: string): string {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.slice(0, 2).join('/');
  }
  return specifier.split('/')[0] ?? specifier;
}

const SERVER_FS_OWNERS = new Set([
  'src/server/store.ts',
  'src/server/runtime.ts',
  'src/server/watcher.ts',
  'src/server/static.ts',
]);

const BOARD_SLICE_SHARED_TARGETS = new Set([
  'src/web/board/session.ts',
  'src/web/board/card.ts',
  'src/web/board/PropertyEditor.tsx',
  'src/web/board/LabelEditor.tsx',
]);

const PURE_BOARD_LOGIC_FILES = new Set(['src/web/board/undo.ts', 'src/web/board/card.ts']);

interface ImportRef {
  specifier: string;
  offset: number;
}

export interface WorkspaceFiles {
  /** Map from POSIX repo-relative path (e.g. `src/shared/index.ts`) to file contents. */
  files: ReadonlyMap<string, string>;
}

function lineOfOffset(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source.charCodeAt(i) === 10) line++;
  }
  return line;
}

function resolveRelativeTarget(
  fromPosix: string,
  specifier: string,
  knownPaths: ReadonlySet<string>,
): string | null {
  const baseDir = path.posix.dirname(fromPosix);
  const candidate = path.posix.normalize(path.posix.join(baseDir, specifier));
  const possibilities = [
    candidate,
    `${candidate}.ts`,
    `${candidate}.tsx`,
    `${candidate}.css`,
    `${candidate}/index.ts`,
    `${candidate}/index.tsx`,
  ];
  for (const match of possibilities) {
    if (knownPaths.has(match)) return match;
  }
  return null;
}

function unwrapParens(node: Record<string, unknown>): Record<string, unknown> {
  let current = node;
  while (current.type === 'ParenthesizedExpression' && isRecord(current.expression)) {
    current = current.expression;
  }
  return current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function walkAst(node: unknown, visit: (entry: Record<string, unknown>) => void): void {
  if (!isRecord(node)) return;
  if (typeof node.type === 'string') {
    visit(node);
  }
  for (const [key, child] of Object.entries(node)) {
    if (key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
    if (Array.isArray(child)) {
      for (const item of child) walkAst(item, visit);
    } else if (isRecord(child)) {
      walkAst(child, visit);
    }
  }
}

const TEST_RUNNER_ROOTS = new Set(['describe', 'it', 'test', 'suite']);
const FORBIDDEN_TEST_MODIFIERS = new Set(['only', 'skip', 'todo', 'skipIf']);

function isTestRunnerRoot(node: Record<string, unknown>): boolean {
  if (node.type === 'Identifier' && typeof node.name === 'string') {
    return TEST_RUNNER_ROOTS.has(node.name);
  }
  if (node.type === 'MemberExpression' && isRecord(node.object)) {
    return isTestRunnerRoot(node.object);
  }
  if (node.type === 'CallExpression' && isRecord(node.callee)) {
    return isTestRunnerRoot(node.callee);
  }
  return false;
}

function checkEdgeAllowed(
  fromPosix: string,
  specifier: string,
  resolvedInternal: string | null,
): string | null {
  const isInternal = specifier.startsWith('.');
  const isNode = !isInternal && isNodeBuiltinSpecifier(specifier);
  const pkg = !isInternal && !isNode ? packageRootName(specifier) : null;

  // 1. Enforce `node:` prefix whenever Node builtins are imported anywhere in the repo.
  if (isNode && !specifier.startsWith('node:')) {
    return `Bare Node builtin "${specifier}" is forbidden; use "node:${specifier}" (if this layer allows Node APIs).`;
  }

  // 2. Outside `src/shared/**`, internal imports into `src/shared/**` MUST go through `src/shared/index.ts`.
  if (
    resolvedInternal &&
    resolvedInternal.startsWith('src/shared/') &&
    !fromPosix.startsWith('src/shared/') &&
    resolvedInternal !== 'src/shared/index.ts'
  ) {
    return `Direct import of "${resolvedInternal}" bypasses the shared domain public boundary; import from "src/shared" (src/shared/index.ts) instead.`;
  }

  // 3. Layer-specific rules
  if (fromPosix.startsWith('src/shared/')) {
    if (isNode) {
      return `Node builtin "${specifier}" is forbidden in src/shared/** (pure runtime-agnostic domain core). Move OS/IO work to src/server/** or src/cli/**.`;
    }
    if (pkg && !['zod', 'nanoid', '@dagrejs/dagre'].includes(pkg)) {
      return `External package "${specifier}" is not allowed in src/shared/** (allowed: zod, nanoid, @dagrejs/dagre).`;
    }
    if (resolvedInternal && !resolvedInternal.startsWith('src/shared/')) {
      return `src/shared/** cannot depend on outer layer "${resolvedInternal}"; keep domain logic self-contained in src/shared/**.`;
    }
    return null;
  }

  if (fromPosix.startsWith('src/server/')) {
    if (isNode && isFsBuiltinSpecifier(specifier) && !SERVER_FS_OWNERS.has(fromPosix)) {
      return `Filesystem module "${specifier}" is forbidden in "${fromPosix}"; confine disk IO to store.ts, runtime.ts, watcher.ts, or static.ts.`;
    }
    if (pkg && !['zod', 'nanoid', 'ws'].includes(pkg)) {
      return `External package "${specifier}" is not allowed in src/server/** (allowed: zod, nanoid, ws).`;
    }
    if (
      resolvedInternal &&
      resolvedInternal !== 'src/shared/index.ts' &&
      !resolvedInternal.startsWith('src/server/')
    ) {
      return `src/server/** cannot depend on "${resolvedInternal}" (allowed: src/shared/index.ts and src/server/*).`;
    }
    return null;
  }

  if (fromPosix.startsWith('src/cli/')) {
    if (pkg && !['zod'].includes(pkg)) {
      return `External package "${specifier}" is not allowed in src/cli/** (allowed: zod and node:* builtins).`;
    }
    if (resolvedInternal) {
      const allowed =
        resolvedInternal === 'src/shared/index.ts' ||
        resolvedInternal.startsWith('src/cli/') ||
        resolvedInternal === 'src/server/daemon.ts' ||
        (fromPosix === 'src/cli/index.ts' && resolvedInternal === 'src/server/run.ts');
      if (!allowed) {
        return `"${fromPosix}" cannot import "${resolvedInternal}"; CLI modules must talk to the server exclusively via src/server/daemon.ts (and src/server/run.ts from src/cli/index.ts for "wb serve").`;
      }
    }
    return null;
  }

  if (fromPosix.startsWith('src/web/')) {
    if (isNode) {
      return `Node builtin "${specifier}" is forbidden in browser layer src/web/**; keep Node APIs in src/server/** or src/cli/**.`;
    }
    if (PURE_BOARD_LOGIC_FILES.has(fromPosix)) {
      if (pkg) {
        return `Pure board logic "${fromPosix}" cannot import external/UI package "${specifier}" (including solid-js); depend only on src/shared.`;
      }
      if (resolvedInternal !== 'src/shared/index.ts') {
        return `Pure board logic "${fromPosix}" cannot import "${resolvedInternal}"; depend only on src/shared so it stays independently testable without SolidJS or DOM.`;
      }
      return null;
    }
    if (pkg && !['solid-js', '@solidjs/web', 'nanoid', 'zod'].includes(pkg)) {
      return `External package "${specifier}" is not allowed in src/web/** (allowed: solid-js, @solidjs/web, nanoid, zod).`;
    }

    // Pure `.ts` modules inside drawing / board slices must never depend on `.tsx` view components.
    if (fromPosix.endsWith('.ts') && resolvedInternal?.endsWith('.tsx')) {
      return `Pure TypeScript module "${fromPosix}" cannot import JSX component "${resolvedInternal}" (.ts -> .tsx forbidden); extract shared types/functions into a .ts module.`;
    }

    if (fromPosix === 'src/web/main.tsx') {
      const allowed =
        resolvedInternal === 'src/web/styles.css' ||
        resolvedInternal === 'src/web/home/Home.tsx' ||
        resolvedInternal === 'src/web/board/Board.tsx';
      if (resolvedInternal && !allowed) {
        return `src/web/main.tsx should only compose top-level routes (home/Home.tsx, board/Board.tsx) and styles.css, not "${resolvedInternal}".`;
      }
      return null;
    }

    if (fromPosix.startsWith('src/web/ui/')) {
      if (
        resolvedInternal &&
        resolvedInternal !== 'src/shared/index.ts' &&
        !resolvedInternal.startsWith('src/web/ui/')
      ) {
        return `Shared UI primitive "${fromPosix}" cannot depend on higher-level module "${resolvedInternal}"; keep src/web/ui/* self-contained on src/shared.`;
      }
      return null;
    }

    if (fromPosix.startsWith('src/web/drawing/')) {
      if (fromPosix.endsWith('.ts') && (pkg === 'solid-js' || pkg === '@solidjs/web')) {
        return `Pure drawing module "${fromPosix}" cannot import "${specifier}"; keep palette and previewGeometry framework-free.`;
      }
      if (
        resolvedInternal &&
        resolvedInternal !== 'src/shared/index.ts' &&
        !resolvedInternal.startsWith('src/web/ui/') &&
        !resolvedInternal.startsWith('src/web/drawing/')
      ) {
        return `src/web/drawing/* ("${fromPosix}") cannot import "${resolvedInternal}" (home/ and board/ are higher-level consumers of drawing/).`;
      }
      return null;
    }

    if (fromPosix.startsWith('src/web/home/')) {
      if (
        resolvedInternal &&
        resolvedInternal !== 'src/shared/index.ts' &&
        !resolvedInternal.startsWith('src/web/ui/') &&
        !resolvedInternal.startsWith('src/web/drawing/') &&
        !resolvedInternal.startsWith('src/web/home/')
      ) {
        return `Home screen "${fromPosix}" cannot import "${resolvedInternal}"; board-editing state and slices (src/web/board/**) are isolated from home/. Move shared visual helpers to src/web/drawing/ or src/web/ui/.`;
      }
      return null;
    }

    if (fromPosix.startsWith('src/web/board/canvas/')) {
      const allowed =
        resolvedInternal === 'src/shared/index.ts' ||
        resolvedInternal?.startsWith('src/web/ui/') ||
        resolvedInternal?.startsWith('src/web/drawing/') ||
        (resolvedInternal !== null && BOARD_SLICE_SHARED_TARGETS.has(resolvedInternal)) ||
        resolvedInternal?.startsWith('src/web/board/canvas/');
      if (resolvedInternal && !allowed) {
        return `Canvas slice "${fromPosix}" cannot import "${resolvedInternal}"; canvas/ and table/ are isolated sibling slices. Put shared card logic in src/web/board/card.ts or src/shared.`;
      }
      return null;
    }

    if (fromPosix.startsWith('src/web/board/table/')) {
      if (fromPosix.endsWith('.ts') && (pkg === 'solid-js' || pkg === '@solidjs/web')) {
        return `Pure table utility "${fromPosix}" cannot import "${specifier}".`;
      }
      const allowed =
        resolvedInternal === 'src/shared/index.ts' ||
        resolvedInternal?.startsWith('src/web/ui/') ||
        resolvedInternal?.startsWith('src/web/drawing/') ||
        (resolvedInternal !== null && BOARD_SLICE_SHARED_TARGETS.has(resolvedInternal)) ||
        resolvedInternal?.startsWith('src/web/board/table/');
      if (resolvedInternal && !allowed) {
        return `Table slice "${fromPosix}" cannot import "${resolvedInternal}"; table/ and canvas/ are isolated sibling slices. Put shared visuals in src/web/drawing/ or card logic in src/web/board/card.ts.`;
      }
      return null;
    }

    if (fromPosix === 'src/web/board/Board.tsx') {
      const allowed =
        resolvedInternal === 'src/shared/index.ts' ||
        resolvedInternal?.startsWith('src/web/ui/') ||
        resolvedInternal?.startsWith('src/web/drawing/') ||
        resolvedInternal?.startsWith('src/web/board/');
      if (resolvedInternal && !allowed) {
        return `src/web/board/Board.tsx cannot import "${resolvedInternal}" (home/ is isolated from board/).`;
      }
      return null;
    }

    if (fromPosix.startsWith('src/web/board/')) {
      const allowed =
        resolvedInternal === 'src/shared/index.ts' ||
        resolvedInternal?.startsWith('src/web/ui/') ||
        resolvedInternal?.startsWith('src/web/drawing/') ||
        (resolvedInternal !== null &&
          resolvedInternal.startsWith('src/web/board/') &&
          resolvedInternal !== 'src/web/board/Board.tsx' &&
          !resolvedInternal.startsWith('src/web/board/canvas/') &&
          !resolvedInternal.startsWith('src/web/board/table/'));
      if (resolvedInternal && !allowed) {
        return `Shared board module "${fromPosix}" cannot import "${resolvedInternal}"; only Board.tsx composes canvas/ and table/ slices.`;
      }
      return null;
    }
  }

  // 4. Test layer boundaries
  if (fromPosix.startsWith('tests/shared/')) {
    if (isNode) {
      return `tests/shared/** ("${fromPosix}") tests pure domain invariants and must not import Node builtin "${specifier}".`;
    }
    if (
      resolvedInternal &&
      resolvedInternal !== 'src/shared/index.ts' &&
      !resolvedInternal.startsWith('tests/shared/')
    ) {
      return `tests/shared/** ("${fromPosix}") cannot import "${resolvedInternal}"; keep shared tests strictly scoped to src/shared.`;
    }
    return null;
  }

  if (fromPosix.startsWith('tests/web/')) {
    if (pkg === 'ws') {
      return `tests/web/** ("${fromPosix}") runs under Vitest's browser condition and cannot import "ws" (which resolves ws/browser.js and fails). Put real-server WS tests in tests/server-cli/**.`;
    }
    if (
      resolvedInternal &&
      (resolvedInternal.startsWith('src/server/') ||
        resolvedInternal.startsWith('src/cli/') ||
        resolvedInternal.startsWith('tests/server-cli/'))
    ) {
      return `tests/web/** ("${fromPosix}") cannot import server/CLI module "${resolvedInternal}".`;
    }
    return null;
  }

  if (fromPosix.startsWith('tests/server-cli/')) {
    if (resolvedInternal?.startsWith('src/web/')) {
      return `tests/server-cli/** ("${fromPosix}") cannot import browser module "${resolvedInternal}".`;
    }
    return null;
  }

  return null;
}

export function auditArchitecture(workspace: WorkspaceFiles): string[] {
  const violations: string[] = [];
  const knownPaths = new Set(workspace.files.keys());

  for (const [filePosix, source] of workspace.files) {
    if (!filePosix.endsWith('.ts') && !filePosix.endsWith('.tsx')) continue;

    const parsed = parseSync(filePosix, source);
    for (const err of parsed.errors) {
      violations.push(`${filePosix}: syntax parse error: ${err.message}`);
    }

    const isSrc = filePosix.startsWith('src/');
    const isTest = filePosix.startsWith('tests/');

    // 1. `src/shared/index.ts` must remain a pure re-export barrel with zero implementation logic.
    if (filePosix === 'src/shared/index.ts') {
      for (const stmt of parsed.program.body) {
        const record: unknown = stmt;
        if (!isRecord(record)) continue;
        const isPureReExport =
          record.type === 'ExportAllDeclaration' ||
          (record.type === 'ExportNamedDeclaration' &&
            record.declaration === null &&
            record.source !== null);
        if (!isPureReExport) {
          const line = lineOfOffset(source, Number(record.start ?? 0));
          violations.push(
            `${filePosix}:${line}: src/shared/index.ts is a public barrel and must contain only re-exports; move implementation code to schema.ts, operations.ts, layout.ts, or sizing.ts.`,
          );
        }
      }
    }

    // 2. Loophole scan on `src/**`: forbid inline linter/TS suppressions.
    if (isSrc) {
      for (const comment of parsed.comments) {
        const match =
          /(?:^|[^A-Za-z0-9_-])(oxlint-disable|eslint-disable|@ts-ignore|@ts-nocheck|@ts-expect-error)\b/.exec(
            comment.value,
          );
        if (match?.[1]) {
          const line = lineOfOffset(source, comment.start);
          violations.push(
            `${filePosix}:${line}: inline suppression "${match[1]}" is forbidden in src/**; fix the underlying type or lint violation at the boundary.`,
          );
        }
      }
    }

    // 3. Collect all module references (`import`, `export ... from`, dynamic `import()`, `require()`)
    // plus AST loophole checks (`as unknown as` in `src/**` and `.only/.skip/.todo/.skipIf` in `tests/**`).
    const imports: ImportRef[] = [];

    walkAst(parsed.program, (node) => {
      const start = typeof node.start === 'number' ? node.start : 0;

      if (
        (node.type === 'ImportDeclaration' ||
          node.type === 'ExportAllDeclaration' ||
          node.type === 'ExportNamedDeclaration') &&
        isRecord(node.source) &&
        typeof node.source.value === 'string'
      ) {
        imports.push({ specifier: node.source.value, offset: start });
      }

      if (node.type === 'ImportExpression') {
        if (isRecord(node.source) && typeof node.source.value === 'string') {
          imports.push({ specifier: node.source.value, offset: start });
        } else if (isSrc) {
          violations.push(
            `${filePosix}:${lineOfOffset(source, start)}: computed dynamic import() is forbidden in src/** because it bypasses static dependency analysis.`,
          );
        }
      }

      if (
        node.type === 'CallExpression' &&
        isRecord(node.callee) &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'require'
      ) {
        if (isSrc) {
          violations.push(
            `${filePosix}:${lineOfOffset(source, start)}: CommonJS require() is forbidden in src/**; use static ESM imports.`,
          );
        } else if (Array.isArray(node.arguments) && isRecord(node.arguments[0])) {
          const arg0 = node.arguments[0];
          if (typeof arg0.value === 'string') {
            imports.push({ specifier: arg0.value, offset: start });
          }
        }
      }

      if (isSrc && (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion')) {
        const inner = isRecord(node.expression) ? unwrapParens(node.expression) : null;
        if (
          inner &&
          (inner.type === 'TSAsExpression' || inner.type === 'TSTypeAssertion') &&
          isRecord(inner.typeAnnotation) &&
          (inner.typeAnnotation.type === 'TSUnknownKeyword' ||
            inner.typeAnnotation.type === 'TSAnyKeyword')
        ) {
          violations.push(
            `${filePosix}:${lineOfOffset(source, start)}: double type assertion ("as unknown as ...") is forbidden in src/**; parse with a Zod schema or narrow with a type guard.`,
          );
        }
      }

      if (isTest && node.type === 'MemberExpression' && isRecord(node.object)) {
        const propName =
          !node.computed && isRecord(node.property) && typeof node.property.name === 'string'
            ? node.property.name
            : node.computed && isRecord(node.property) && typeof node.property.value === 'string'
              ? node.property.value
              : null;
        if (propName && FORBIDDEN_TEST_MODIFIERS.has(propName) && isTestRunnerRoot(node.object)) {
          violations.push(
            `${filePosix}:${lineOfOffset(source, start)}: ".${propName}" is forbidden in tests/**; every committed test must run unconditionally.`,
          );
        }
      }
    });

    for (const ref of imports) {
      const line = lineOfOffset(source, ref.offset);
      let resolvedInternal: string | null = null;
      if (ref.specifier.startsWith('.')) {
        resolvedInternal = resolveRelativeTarget(filePosix, ref.specifier, knownPaths);
        if (!resolvedInternal) {
          violations.push(`${filePosix}:${line}: unresolved relative import "${ref.specifier}".`);
          continue;
        }
      }
      const problem = checkEdgeAllowed(filePosix, ref.specifier, resolvedInternal);
      if (problem) {
        violations.push(`${filePosix}:${line}: ${problem}`);
      }
    }
  }

  return violations;
}

async function loadRealWorkspace(rootDir: string): Promise<WorkspaceFiles> {
  const files = new Map<string, string>();

  async function walkDir(relDir: string): Promise<void> {
    const absDir = path.join(rootDir, relDir);
    const entries = await readdir(absDir, { withFileTypes: true });
    for (const entry of entries) {
      const relPath = path.posix.join(relDir, entry.name);
      if (entry.isDirectory()) {
        await walkDir(relPath);
      } else if (
        entry.isFile() &&
        (relPath.endsWith('.ts') || relPath.endsWith('.tsx') || relPath.endsWith('.css'))
      ) {
        files.set(relPath, await readFile(path.join(rootDir, relPath), 'utf8'));
      }
    }
  }

  await walkDir('src');
  await walkDir('tests');
  return { files };
}

function withSyntheticFile(
  base: WorkspaceFiles,
  filePath: string,
  content: string,
): WorkspaceFiles {
  const files = new Map(base.files);
  files.set(filePath, content);
  return { files };
}

describe('architecture boundary & anti-loophole enforcement', () => {
  it('verifies the entire real src/ and tests/ workspace satisfies all dependency and loophole invariants', async () => {
    const workspace = await loadRealWorkspace(ROOT_DIR);
    expect(workspace.files.size).toBeGreaterThan(50);
    expect(auditArchitecture(workspace)).toEqual([]);
  });

  it('rejects every forbidden dependency edge and static-analysis loophole with an actionable remediation message', async () => {
    const base = await loadRealWorkspace(ROOT_DIR);

    const negativeCases: Array<{
      name: string;
      file: string;
      code: string;
      expectedPattern: RegExp;
    }> = [
      {
        name: 'bare Node builtin in src/shared',
        file: 'src/shared/bad.ts',
        code: `import fs from 'fs';\nexport const x = fs;\n`,
        expectedPattern: /Bare Node builtin "fs" is forbidden/,
      },
      {
        name: 'prefixed Node builtin in src/shared',
        file: 'src/shared/bad.ts',
        code: `import path from 'node:path';\nexport const x = path;\n`,
        expectedPattern: /Node builtin "node:path" is forbidden in src\/shared/,
      },
      {
        name: 'implementation logic inside src/shared/index.ts barrel',
        file: 'src/shared/index.ts',
        code: `export * from './schema';\nexport const leakedImpl = 42;\n`,
        expectedPattern: /public barrel and must contain only re-exports/,
      },
      {
        name: 'bypassing src/shared/index.ts barrel from server',
        file: 'src/server/hub.ts',
        code: `import { BoardIdSchema } from '../shared/schema';\nexport const x = BoardIdSchema;\n`,
        expectedPattern: /bypasses the shared domain public boundary/,
      },
      {
        name: 'direct node:fs usage in src/server/app.ts outside persistence owners',
        file: 'src/server/app.ts',
        code: `import { readFile } from 'node:fs/promises';\nexport const x = readFile;\n`,
        expectedPattern: /confine disk IO to store\.ts, runtime\.ts, watcher\.ts, or static\.ts/,
      },
      {
        name: 'CLI importing BoardStore directly instead of src/server/daemon.ts',
        file: 'src/cli/client.ts',
        code: `import { BoardStore } from '../server/store';\nexport const x = BoardStore;\n`,
        expectedPattern: /exclusively via src\/server\/daemon\.ts/,
      },
      {
        name: 'CLI helper importing server/run.ts (only cli/index.ts may run wb serve)',
        file: 'src/cli/client.ts',
        code: `import { runServer } from '../server/run';\nexport const x = runServer;\n`,
        expectedPattern: /exclusively via src\/server\/daemon\.ts/,
      },
      {
        name: 'Node builtin inside browser layer src/web',
        file: 'src/web/ui/api.ts',
        code: `import path from 'node:path';\nexport const x = path;\n`,
        expectedPattern: /Node builtin "node:path" is forbidden in browser layer src\/web/,
      },
      {
        name: 'src/web/ui importing higher-level board module',
        file: 'src/web/ui/BoardForm.tsx',
        code: `import type { Session } from '../board/session';\nexport type X = Session;\n`,
        expectedPattern: /cannot depend on higher-level module "src\/web\/board\/session\.ts"/,
      },
      {
        name: 'src/web/drawing importing board state',
        file: 'src/web/drawing/Thumbnail.tsx',
        code: `import { createSession } from '../board/session';\nexport const x = createSession;\n`,
        expectedPattern: /src\/web\/drawing\/\* .* cannot import "src\/web\/board\/session\.ts"/,
      },
      {
        name: 'src/web/home importing src/web/board (screen isolation)',
        file: 'src/web/home/Home.tsx',
        code: `import { createSession } from '../board/session';\nexport const x = createSession;\n`,
        expectedPattern: /board-editing state and slices .* are isolated from home/,
      },
      {
        name: 'pure undo.ts importing solid-js',
        file: 'src/web/board/undo.ts',
        code: `import { createSignal } from 'solid-js';\nexport const x = createSignal;\n`,
        expectedPattern:
          /Pure board logic "src\/web\/board\/undo\.ts" cannot import external\/UI package "solid-js"/,
      },
      {
        name: 'pure card.ts importing JSX component',
        file: 'src/web/board/card.ts',
        code: `import { PropertyInput } from './PropertyEditor';\nexport const x = PropertyInput;\n`,
        expectedPattern:
          /Pure board logic "src\/web\/board\/card\.ts" cannot import "src\/web\/board\/PropertyEditor\.tsx"/,
      },
      {
        name: 'extensionless .ts -> .tsx import inside canvas slice (actions.ts -> Toolbar.tsx)',
        file: 'src/web/board/canvas/actions.ts',
        code: `import type { Toolbar } from './Toolbar';\nexport type X = typeof Toolbar;\n`,
        expectedPattern: /\.ts -> \.tsx forbidden/,
      },
      {
        name: 'cross-slice import from canvas/ into table/',
        file: 'src/web/board/canvas/CardInspector.tsx',
        code: `import { sortCards } from '../table/tableUtils';\nexport const x = sortCards;\n`,
        expectedPattern: /canvas\/ and table\/ are isolated sibling slices/,
      },
      {
        name: 'cross-slice import from table/ into canvas/',
        file: 'src/web/board/table/TableView.tsx',
        code: `import { snapTarget } from '../canvas/geometry';\nexport const x = snapTarget;\n`,
        expectedPattern: /table\/ and canvas\/ are isolated sibling slices/,
      },
      {
        name: 'session.ts importing canvas slice directly (only Board.tsx composes slices)',
        file: 'src/web/board/session.ts',
        code: `import { resize } from './canvas/actions';\nexport const x = resize;\n`,
        expectedPattern: /only Board\.tsx composes canvas\/ and table\/ slices/,
      },
      {
        name: 'inline oxlint-disable comment in src/',
        file: 'src/cli/errors.ts',
        code: `// oxlint-disable-next-line no-explicit-any\nexport const x = 1;\n`,
        expectedPattern: /inline suppression "oxlint-disable" is forbidden in src/,
      },
      {
        name: 'inline @ts-ignore comment in src/',
        file: 'src/cli/errors.ts',
        code: `// @ts-ignore\nexport const x = 1;\n`,
        expectedPattern: /inline suppression "@ts-ignore" is forbidden in src/,
      },
      {
        name: 'double cast via unknown (as unknown as T) in src/',
        file: 'src/cli/errors.ts',
        code: `export const x = ('hello' as unknown) as number;\n`,
        expectedPattern: /double type assertion \("as unknown as \.\.\."\) is forbidden in src/,
      },
      {
        name: 'it.only in tests/',
        file: 'tests/shared/bad.test.ts',
        code: `import { it } from 'vitest';\nit.only('focused', () => {});\n`,
        expectedPattern: /"\.only" is forbidden in tests/,
      },
      {
        name: 'describe.skipIf in tests/',
        file: 'tests/shared/bad.test.ts',
        code: `import { describe } from 'vitest';\ndescribe.skipIf(true)('skipped', () => {});\n`,
        expectedPattern: /"\.skipIf" is forbidden in tests/,
      },
      {
        name: 'ws imported inside tests/web (breaks browser-condition Solid test project)',
        file: 'tests/web/bad.test.ts',
        code: `import { WebSocket } from 'ws';\nexport const x = WebSocket;\n`,
        expectedPattern: /runs under Vitest's browser condition and cannot import "ws"/,
      },
    ];

    for (const testCase of negativeCases) {
      const mutated = withSyntheticFile(base, testCase.file, testCase.code);
      const found = auditArchitecture(mutated);
      expect(found, `expected violation for case: ${testCase.name}`).toEqual(
        expect.arrayContaining([expect.stringMatching(testCase.expectedPattern)]),
      );
    }
  });
});
