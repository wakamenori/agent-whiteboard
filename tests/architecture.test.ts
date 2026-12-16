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

function isModuleBuiltinSpecifier(specifier: string): boolean {
  const bare = specifier.startsWith('node:') ? specifier.slice(5) : specifier;
  return bare === 'module' || bare.startsWith('module/');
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

const PURE_CANVAS_LOGIC_FILES = new Set([
  'src/web/board/canvas/actions.ts',
  'src/web/board/canvas/geometry.ts',
  'src/web/board/canvas/shortcuts.ts',
]);

const DIRECT_BOARD_ROOT_FILES = new Set([
  'src/web/board/Board.tsx',
  'src/web/board/session.ts',
  'src/web/board/undo.ts',
  'src/web/board/card.ts',
  'src/web/board/PropertyEditor.tsx',
  'src/web/board/LabelEditor.tsx',
]);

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function unwrapCastWrappers(node: Record<string, unknown>): Record<string, unknown> {
  let current = node;
  while (
    (current.type === 'ParenthesizedExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSSatisfiesExpression') &&
    isRecord(current.expression)
  ) {
    current = current.expression;
  }
  return current;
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
const FORBIDDEN_TEST_MODIFIERS = new Set(['only', 'skip', 'todo', 'skipIf', 'runIf']);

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

function extractPropertyName(node: Record<string, unknown>): string | null {
  if (!node.computed && isRecord(node.property) && typeof node.property.name === 'string') {
    return node.property.name;
  }
  if (node.computed && isRecord(node.property) && typeof node.property.value === 'string') {
    return node.property.value;
  }
  return null;
}

/** Ensures every file under `src/` lives in an explicitly governed decision-owner directory. */
function classifySourceFile(filePosix: string): string | null {
  if (!filePosix.startsWith('src/')) return null;
  if (/^src\/shared\/[^/]+\.ts$/.test(filePosix)) return null;
  if (/^src\/server\/[^/]+\.ts$/.test(filePosix)) return null;
  if (/^src\/cli\/[^/]+\.ts$/.test(filePosix)) return null;
  if (filePosix === 'src/web/main.tsx' || filePosix === 'src/web/styles.css') return null;
  if (/^src\/web\/ui\/[^/]+\.tsx?$/.test(filePosix)) return null;
  if (/^src\/web\/drawing\/[^/]+\.tsx?$/.test(filePosix)) return null;
  if (/^src\/web\/home\/[^/]+\.tsx?$/.test(filePosix)) return null;
  if (DIRECT_BOARD_ROOT_FILES.has(filePosix)) return null;
  if (/^src\/web\/board\/canvas\/[^/]+\.tsx?$/.test(filePosix)) return null;
  if (/^src\/web\/board\/table\/[^/]+\.tsx?$/.test(filePosix)) return null;
  return `Unclassified source module "${filePosix}"; place every src/ file inside an explicitly governed layer (src/shared/*, src/server/*, src/cli/*, or src/web/{ui,drawing,home,board/{.,canvas,table}}).`;
}

function checkEdgeAllowed(
  fromPosix: string,
  specifier: string,
  resolvedInternal: string | null,
): string | null {
  const isInternal = specifier.startsWith('.');
  const isNode = !isInternal && isNodeBuiltinSpecifier(specifier);
  const pkg = !isInternal && !isNode ? packageRootName(specifier) : null;

  if (isNode && !specifier.startsWith('node:')) {
    return `Bare Node builtin "${specifier}" is forbidden; use "node:${specifier}" (if this layer allows Node APIs).`;
  }

  if (fromPosix.startsWith('src/') && isNode && isModuleBuiltinSpecifier(specifier)) {
    return `"${specifier}" (createRequire) is forbidden in src/** because it can bypass static module boundaries.`;
  }

  if (
    resolvedInternal &&
    resolvedInternal.startsWith('src/shared/') &&
    !fromPosix.startsWith('src/shared/') &&
    resolvedInternal !== 'src/shared/index.ts'
  ) {
    return `Direct import of "${resolvedInternal}" bypasses the shared domain public boundary; import from "src/shared" (src/shared/index.ts) instead.`;
  }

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
      if (
        PURE_CANVAS_LOGIC_FILES.has(fromPosix) &&
        (pkg === 'solid-js' || pkg === '@solidjs/web')
      ) {
        return `Pure canvas logic module "${fromPosix}" cannot import "${specifier}"; keep geometry, actions, and shortcuts framework-free.`;
      }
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

    if (DIRECT_BOARD_ROOT_FILES.has(fromPosix)) {
      const allowed =
        resolvedInternal === 'src/shared/index.ts' ||
        resolvedInternal?.startsWith('src/web/ui/') ||
        resolvedInternal?.startsWith('src/web/drawing/') ||
        (resolvedInternal !== null &&
          DIRECT_BOARD_ROOT_FILES.has(resolvedInternal) &&
          resolvedInternal !== 'src/web/board/Board.tsx');
      if (resolvedInternal && !allowed) {
        return `Shared board module "${fromPosix}" cannot import "${resolvedInternal}"; only Board.tsx composes canvas/ and table/ slices.`;
      }
      return null;
    }

    return `Unclassified web module "${fromPosix}"; place web files in ui/, drawing/, home/, or board/.`;
  }

  if (fromPosix.startsWith('src/')) {
    return `Unclassified source module "${fromPosix}"; place source files in shared/, server/, cli/, or web/.`;
  }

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

interface SingleFileAnalysis {
  localViolations: string[];
  imports: ImportRef[];
}

const singleFileCache = new Map<string, { source: string; analysis: SingleFileAnalysis }>();

function analyzeSingleFile(filePosix: string, source: string): SingleFileAnalysis {
  const cached = singleFileCache.get(filePosix);
  if (cached?.source === source) return cached.analysis;

  const localViolations: string[] = [];
  const imports: ImportRef[] = [];

  const classificationProblem = classifySourceFile(filePosix);
  if (classificationProblem) {
    localViolations.push(`${filePosix}:1: ${classificationProblem}`);
  }

  if (!filePosix.endsWith('.ts') && !filePosix.endsWith('.tsx')) {
    const analysis: SingleFileAnalysis = { localViolations, imports };
    singleFileCache.set(filePosix, { source, analysis });
    return analysis;
  }

  const parsed = parseSync(filePosix, source);
  for (const err of parsed.errors) {
    localViolations.push(`${filePosix}: syntax parse error: ${err.message}`);
  }

  const isSrc = filePosix.startsWith('src/');
  const isTest = filePosix.startsWith('tests/');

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
        localViolations.push(
          `${filePosix}:${line}: src/shared/index.ts is a public barrel and must contain only re-exports; move implementation code to schema.ts, operations.ts, layout.ts, or sizing.ts.`,
        );
      }
    }
  }

  if (isSrc) {
    for (const comment of parsed.comments) {
      if (comment.type === 'Line' && /^\s*\/\s*<reference\b/.test(comment.value)) {
        const line = lineOfOffset(source, comment.start);
        localViolations.push(
          `${filePosix}:${line}: triple-slash "<reference ... />" directives are forbidden in src/**; configure ambient types through tsconfig.{shared,node,web}.json.`,
        );
      }
      const match =
        /(?:^|[^A-Za-z0-9_-])(oxlint-disable|eslint-disable|@ts-ignore|@ts-nocheck|@ts-expect-error)\b/.exec(
          comment.value,
        );
      if (match?.[1]) {
        const line = lineOfOffset(source, comment.start);
        localViolations.push(
          `${filePosix}:${line}: inline suppression "${match[1]}" is forbidden in src/**; fix the underlying type or lint violation at the boundary.`,
        );
      }
    }
  }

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

    if (node.type === 'TSImportType') {
      if (isRecord(node.source) && typeof node.source.value === 'string') {
        imports.push({ specifier: node.source.value, offset: start });
      } else {
        localViolations.push(
          `${filePosix}:${lineOfOffset(source, start)}: non-literal import(...) type is forbidden.`,
        );
      }
    }

    if (node.type === 'ImportExpression') {
      if (isRecord(node.source) && typeof node.source.value === 'string') {
        imports.push({ specifier: node.source.value, offset: start });
      } else {
        localViolations.push(
          `${filePosix}:${lineOfOffset(source, start)}: computed dynamic import() is forbidden because it bypasses static dependency analysis.`,
        );
      }
    }

    if (
      node.type === 'MemberExpression' &&
      isRecord(node.object) &&
      node.object.type === 'MetaProperty'
    ) {
      const metaProp = extractPropertyName(node);
      if (metaProp === 'glob' || metaProp === 'globEager') {
        localViolations.push(
          `${filePosix}:${lineOfOffset(source, start)}: import.meta.${metaProp}() is forbidden because it bypasses explicit module dependency edges.`,
        );
      }
    }

    if (isSrc && node.type === 'ImportSpecifier' && isRecord(node.imported)) {
      if (node.imported.name === 'getBuiltinModule') {
        localViolations.push(
          `${filePosix}:${lineOfOffset(source, start)}: importing getBuiltinModule is forbidden in src/**; use static "node:*" imports so boundaries are verified.`,
        );
      }
    }

    if (isSrc && node.type === 'MemberExpression') {
      const propName = extractPropertyName(node);
      if (propName === 'getBuiltinModule') {
        localViolations.push(
          `${filePosix}:${lineOfOffset(source, start)}: process.getBuiltinModule() is forbidden in src/**; use static "node:*" imports so boundaries are verified.`,
        );
      }
    }

    if (node.type === 'CallExpression' && isRecord(node.callee)) {
      if (node.callee.type === 'Identifier' && node.callee.name === 'require') {
        if (isSrc) {
          localViolations.push(
            `${filePosix}:${lineOfOffset(source, start)}: CommonJS require() is forbidden in src/**; use static ESM imports.`,
          );
        } else if (Array.isArray(node.arguments) && isRecord(node.arguments[0])) {
          const arg0 = node.arguments[0];
          if (typeof arg0.value === 'string') {
            imports.push({ specifier: arg0.value, offset: start });
          }
        }
      }

      if (
        node.callee.type === 'MemberExpression' &&
        isRecord(node.callee.object) &&
        node.callee.object.type === 'Identifier' &&
        (node.callee.object.name === 'vi' || node.callee.object.name === 'vitest')
      ) {
        const helperName = extractPropertyName(node.callee);
        if (helperName === 'importActual' || helperName === 'importMock') {
          const arg0 = Array.isArray(node.arguments) ? node.arguments[0] : undefined;
          if (isRecord(arg0) && typeof arg0.value === 'string') {
            imports.push({ specifier: arg0.value, offset: start });
          } else {
            localViolations.push(
              `${filePosix}:${lineOfOffset(source, start)}: non-literal ${node.callee.object.name}.${helperName}() is forbidden because it bypasses static dependency analysis.`,
            );
          }
        }
      }

      if (isTest && isTestRunnerRoot(node.callee) && Array.isArray(node.arguments)) {
        for (const arg of node.arguments) {
          if (!isRecord(arg) || arg.type !== 'ObjectExpression' || !Array.isArray(arg.properties))
            continue;
          for (const prop of arg.properties) {
            if (!isRecord(prop) || !isRecord(prop.key)) continue;
            const keyName =
              typeof prop.key.name === 'string'
                ? prop.key.name
                : typeof prop.key.value === 'string'
                  ? prop.key.value
                  : null;
            if (keyName && FORBIDDEN_TEST_MODIFIERS.has(keyName)) {
              localViolations.push(
                `${filePosix}:${lineOfOffset(source, start)}: "{ ${keyName}: ... }" test option is forbidden in tests/**; every committed test must run unconditionally.`,
              );
            }
          }
        }
      }

      if (isTest && node.callee.type === 'MemberExpression') {
        const methodName = extractPropertyName(node.callee);
        if (methodName === 'skip') {
          localViolations.push(
            `${filePosix}:${lineOfOffset(source, start)}: ".skip()" is forbidden in tests/**; every committed test must run unconditionally.`,
          );
        }
      }
    }

    if (isSrc && (node.type === 'TSAsExpression' || node.type === 'TSTypeAssertion')) {
      const inner = isRecord(node.expression) ? unwrapCastWrappers(node.expression) : null;
      if (
        inner &&
        (inner.type === 'TSAsExpression' || inner.type === 'TSTypeAssertion') &&
        isRecord(inner.typeAnnotation) &&
        (inner.typeAnnotation.type === 'TSUnknownKeyword' ||
          inner.typeAnnotation.type === 'TSAnyKeyword' ||
          inner.typeAnnotation.type === 'TSNeverKeyword')
      ) {
        localViolations.push(
          `${filePosix}:${lineOfOffset(source, start)}: double type assertion ("as unknown/never/any as ...") is forbidden in src/**; parse with a Zod schema or narrow with a type guard.`,
        );
      }
    }

    if (isTest && node.type === 'MemberExpression' && isRecord(node.object)) {
      const propName = extractPropertyName(node);
      if (propName && FORBIDDEN_TEST_MODIFIERS.has(propName) && isTestRunnerRoot(node.object)) {
        localViolations.push(
          `${filePosix}:${lineOfOffset(source, start)}: ".${propName}" is forbidden in tests/**; every committed test must run unconditionally.`,
        );
      }
    }
  });

  const analysis: SingleFileAnalysis = { localViolations, imports };
  singleFileCache.set(filePosix, { source, analysis });
  return analysis;
}

export function auditArchitecture(workspace: WorkspaceFiles): string[] {
  const violations: string[] = [];
  const knownPaths = new Set(workspace.files.keys());

  for (const [filePosix, source] of workspace.files) {
    const { localViolations, imports } = analyzeSingleFile(filePosix, source);
    violations.push(...localViolations);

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
        name: 'triple-slash reference types directive in src/shared',
        file: 'src/shared/bad.ts',
        code: `/// <reference types="node" />\nexport const x = 1;\n`,
        expectedPattern: /triple-slash "<reference \.\.\. \/>" directives are forbidden in src/,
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
        name: 'createRequire(node:module) bypass in src/server/app.ts',
        file: 'src/server/app.ts',
        code: `import { createRequire } from 'node:module';\nexport const r = createRequire;\n`,
        expectedPattern: /"node:module" \(createRequire\) is forbidden in src/,
      },
      {
        name: 'process.getBuiltinModule bypass in src/server/app.ts',
        file: 'src/server/app.ts',
        code: `export const fsMod = process.getBuiltinModule('node:fs');\n`,
        expectedPattern: /process\.getBuiltinModule\(\) is forbidden in src/,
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
        name: 'unclassified stray file under src/extra or src/web root',
        file: 'src/web/strayHelper.ts',
        code: `export const x = 1;\n`,
        expectedPattern: /Unclassified source module "src\/web\/strayHelper\.ts"/,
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
        name: 'TSImportType import("../board/session").Session bypass from home/',
        file: 'src/web/home/Home.tsx',
        code: `export type Leaked = import('../board/session').Session;\n`,
        expectedPattern: /board-editing state and slices .* are isolated from home/,
      },
      {
        name: 'import.meta.glob bypass from home/',
        file: 'src/web/home/Home.tsx',
        code: `export const leaked = import.meta.glob('../board/*.ts');\n`,
        expectedPattern: /import\.meta\.glob\(\) is forbidden/,
      },
      {
        name: 'pure undo.ts importing solid-js',
        file: 'src/web/board/undo.ts',
        code: `import { createSignal } from 'solid-js';\nexport const x = createSignal;\n`,
        expectedPattern:
          /Pure board logic "src\/web\/board\/undo\.ts" cannot import external\/UI package "solid-js"/,
      },
      {
        name: 'pure canvas logic shortcuts.ts importing solid-js',
        file: 'src/web/board/canvas/shortcuts.ts',
        code: `import { createSignal } from 'solid-js';\nexport const x = createSignal;\n`,
        expectedPattern:
          /Pure canvas logic module "src\/web\/board\/canvas\/shortcuts\.ts" cannot import "solid-js"/,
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
        name: 'double cast via unknown/satisfies/non-null/never in src/',
        file: 'src/cli/errors.ts',
        code: `export const x = (('hello' as unknown satisfies unknown)! as never) as number;\n`,
        expectedPattern:
          /double type assertion \("as unknown\/never\/any as \.\.\."\) is forbidden in src/,
      },
      {
        name: 'it.only in tests/',
        file: 'tests/shared/bad.test.ts',
        code: `import { it } from 'vitest';\nit.only('focused', () => {});\n`,
        expectedPattern: /"\.only" is forbidden in tests/,
      },
      {
        name: 'it.runIf in tests/',
        file: 'tests/shared/bad.test.ts',
        code: `import { it } from 'vitest';\nit.runIf(false)('conditional', () => {});\n`,
        expectedPattern: /"\.runIf" is forbidden in tests/,
      },
      {
        name: '{ skip: true } option object in tests/',
        file: 'tests/shared/bad.test.ts',
        code: `import { it } from 'vitest';\nit('opt', { skip: true }, () => {});\n`,
        expectedPattern: /"\{ skip: \.\.\. \}" test option is forbidden in tests/,
      },
      {
        name: 'ctx.skip() runtime skip call in tests/',
        file: 'tests/shared/bad.test.ts',
        code: `import { it } from 'vitest';\nit('ctx', (ctx) => { ctx.skip(); });\n`,
        expectedPattern: /"\.skip\(\)" is forbidden in tests/,
      },
      {
        name: 'computed dynamic import() in tests/web',
        file: 'tests/web/bad.test.ts',
        code: `const target = '../../src/server/store';\nexport const a = import(\`\${target}\`);\n`,
        expectedPattern: /computed dynamic import\(\) is forbidden/,
      },
      {
        name: 'vi.importActual reaching server from tests/web',
        file: 'tests/web/bad.test.ts',
        code: `import { vi } from 'vitest';\nexport const a = vi.importActual('../../src/server/store');\n`,
        expectedPattern: /tests\/web\/\*\* .* cannot import server\/CLI module/,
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
  }, 15_000);
});
