import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { prepareOperations } from '../src/cli/apply';
import { commandHelp, mainHelp } from '../src/cli/help';
import { SERVER_VERSION } from '../src/server/app';
import {
  AnchorSideSchema,
  applyOperations,
  BoardDocumentSchema,
  BoardOperationSchema,
  BorderStyleSchema,
  COLOR_TOKENS,
  ConnectorHeadSchema,
  ConnectorRoutingSchema,
  createBoardDocument,
  FillStyleSchema,
  FontSizeSchema,
  PropertyTypeSchema,
  RichTextListSchema,
  ShapeKindSchema,
  StrokeStyleSchema,
  StrokeWidthSchema,
  TextAlignSchema,
} from '../src/shared';
import {
  AGENT_REQUEST_GUIDE,
  AGENT_REQUEST_MODES,
  agentRequestModeLabel,
  buildAgentRequest,
  createAgentRequestTarget,
} from '../src/web/board/canvas/agentRequestText';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_DIR = path.join(ROOT_DIR, 'skills', 'agent-whiteboard');
const SKILL_PATH = path.join(SKILL_DIR, 'SKILL.md');
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'package.json');
const MISE_TOML_PATH = path.join(ROOT_DIR, 'mise.toml');
const CI_WORKFLOW_PATH = path.join(ROOT_DIR, '.github', 'workflows', 'ci.yml');
const AGENTS_MD_PATH = path.join(ROOT_DIR, 'AGENTS.md');

function validateAgentsMdContract(agentsMd: string): string[] {
  const problems: string[] = [];
  const lines = agentsMd.trim().split(/\r?\n/);
  if (lines.length > 80) problems.push(`too many lines: ${lines.length}`);
  for (const heading of [
    '## 1. Core Objectives',
    '## 2. Irreversibility Hierarchy',
    '## 3. System and Fault Model',
    '## 4. Complexity and Trade-off Rules',
  ]) {
    if (!agentsMd.includes(heading)) problems.push(`missing heading: ${heading}`);
  }
  for (const line of lines) {
    if (line.length === 0) continue;
    if (!/^(?:# [A-Z][^\n]*|## [1-4]\. [A-Z][^\n]*|- \*\*[^*]+\*\*: [^\n]+)$/.test(line)) {
      problems.push(`non-axiomatic or code/HTML block line: ${line}`);
    }
  }
  if (/(?:^|[^A-Za-z0-9])(?:e\s*\.\s*g\s*\.|i\s*\.\s*e\s*\.)/i.test(agentsMd)) {
    problems.push('contains Latin example abbreviation (e.g. / i.e.)');
  }
  if (/\b(?:examples?|for\s+instance|such\s+as)\b/i.test(agentsMd)) {
    problems.push('contains example phrasing');
  }
  if (/```|~~~/.test(agentsMd)) {
    problems.push('contains fenced code block');
  }
  if (/<\/?[a-z!][^>]*>/i.test(agentsMd)) {
    problems.push('contains raw HTML tag or block');
  }
  return problems;
}

function extractOperationPayloads(markdown: string) {
  const payloads: { ops: string; compact: boolean }[] = [];
  for (const match of markdown.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)) {
    if (match[1]) payloads.push({ ops: match[1], compact: false });
  }
  for (const match of markdown.matchAll(/wb apply [^\n]*<<\s*'EOF'\r?\n([\s\S]*?)\r?\nEOF/g)) {
    if (match[1])
      payloads.push({
        ops: match[1],
        compact: match[0].split('\n')[0]?.includes('--compact') ?? false,
      });
  }
  return payloads;
}

describe('SKILL.md and package version contract', () => {
  it('keeps SERVER_VERSION synchronized with package.json version', async () => {
    const raw = await readFile(PACKAGE_JSON_PATH, 'utf8');
    const pkg = JSON.parse(raw) as { version: string };
    expect(SERVER_VERSION).toBe(pkg.version);
  });

  it('links every reference and executes the examples in the skill and each reference', async () => {
    const markdown = await readFile(SKILL_PATH, 'utf8');
    const links = [...markdown.matchAll(/\]\((references\/[^)]+)\)/g)].map((m) => m[1]);
    const references = (await readdir(path.join(SKILL_DIR, 'references'))).map(
      (name) => `references/${name}`,
    );
    expect(new Set(links)).toEqual(new Set(references));
    expect(references).toEqual(
      expect.arrayContaining([
        'references/labels.md',
        'references/properties.md',
        'references/rich-text.md',
      ]),
    );

    for (const source of ['SKILL.md', ...references]) {
      const payloads = extractOperationPayloads(
        await readFile(path.join(SKILL_DIR, source), 'utf8'),
      );
      expect(payloads.length).toBeGreaterThan(0);
      for (const payload of payloads) {
        const batch = await prepareOperations(payload);
        if (!batch || typeof batch !== 'object' || !('operations' in batch))
          throw new Error('Invalid skill example');
        const operations = BoardOperationSchema.array().min(1).parse(batch.operations);
        const initial = createBoardDocument({ title: 'Skill Contract Verification' });
        const result = applyOperations(initial, operations);
        expect(BoardDocumentSchema.parse(result.board)).toEqual(result.board);
      }
    }
  });

  it('directs agents to help for all commands and the complete operation schema', async () => {
    const markdown = await readFile(SKILL_PATH, 'utf8');
    expect(markdown).toContain('wb --help');
    expect(markdown).toContain('wb apply --help');
    const help = mainHelp();
    for (const command of [
      'list',
      'projects',
      'create',
      'get',
      'search',
      'apply',
      'layout',
      'upload',
      'image',
      'open',
      'screenshot',
      'delete',
      'serve',
    ]) {
      expect(help).toContain(`wb ${command}`);
      expect(commandHelp(command)).toContain(`wb ${command}`);
    }

    const apply = commandHelp('apply');
    for (const option of BoardOperationSchema.options) {
      expect(apply).toContain(`"op":"${option.shape.op.value}"`);
    }
    expect(apply).toContain(`Colors: ${COLOR_TOKENS.join(' ')}`);
    for (const [key, schema] of Object.entries({
      shape: ShapeKindSchema,
      fontSize: FontSizeSchema,
      startHead: ConnectorHeadSchema,
      endHead: ConnectorHeadSchema,
      side: AnchorSideSchema,
      routing: ConnectorRoutingSchema,
      strokeStyle: StrokeStyleSchema,
      strokeWidth: StrokeWidthSchema,
      fillStyle: FillStyleSchema,
      borderStyle: BorderStyleSchema,
      textAlign: TextAlignSchema,
      type: PropertyTypeSchema,
    })) {
      expect(apply).toContain(`"${key}":"${schema.options.join('|')}"`);
    }
  });

  it('covers every list kind in the rich text reference', async () => {
    const richText = await readFile(path.join(SKILL_DIR, 'references/rich-text.md'), 'utf8');
    for (const kind of RichTextListSchema.options) {
      expect(richText).toContain(`"${kind}"`);
    }
  });

  it('documents the format, modes, and commands of requests copied from the browser', async () => {
    const markdown = await readFile(SKILL_PATH, 'utf8');
    const help = mainHelp();
    const boardId = 'board_abc123';
    const target = createAgentRequestTarget(boardId, ['n1', 'n2', 'n3']);
    if (!target) throw new Error('expected a request target');

    expect(markdown).toContain(`## ${AGENT_REQUEST_GUIDE}\n`);
    const header = buildAgentRequest(target, 'summary').split('\n').slice(0, 3).join('\n');
    expect(markdown).toContain(`\`\`\`text\n${header}\n\`\`\``);

    for (const mode of AGENT_REQUEST_MODES) {
      expect(markdown).toContain(`**${agentRequestModeLabel(mode)}**`);
      const request = buildAgentRequest(target, mode);
      const commands = [...request.matchAll(/`(wb [^`]+)`/g)].map((match) =>
        (match[1] ?? '').replaceAll(boardId, '<boardId>'),
      );
      expect(commands).toContain('wb get <boardId>');
      for (const command of commands) {
        expect(markdown).toContain(`\`${command}\``);
        expect(help).toContain(command.split(' ').slice(0, 2).join(' '));
      }
    }
  });

  it('keeps package.json check gate, mise.toml toolchain pins, and CI workflow synchronized', async () => {
    const [rawPkg, rawMise, rawCi] = await Promise.all([
      readFile(PACKAGE_JSON_PATH, 'utf8'),
      readFile(MISE_TOML_PATH, 'utf8'),
      readFile(CI_WORKFLOW_PATH, 'utf8'),
    ]);
    const pkg = JSON.parse(rawPkg) as {
      packageManager?: string;
      engines?: { node?: string };
      scripts?: Record<string, string>;
    };

    const scripts = pkg.scripts ?? {};
    expect(scripts.check).toBe('pnpm run --sequential "/^check:/"');
    expect(Object.keys(scripts).find((name) => name.startsWith('check:'))).toBe('check:format');
    expect(scripts['check:format']).toBe(
      'if [ -n "$CI" ]; then oxfmt --check; else oxfmt --write; fi',
    );
    expect(scripts['check:similarity']).toBe(
      'mise exec github:mizchi/similarity -- similarity-ts src --threshold 0.90',
    );
    expect(scripts['check:lint']).toBe('oxlint --type-aware --deny-warnings');
    expect(scripts['check:test']).toBe('pnpm test');
    expect(scripts.test).toBe('vitest run --allowOnly=false');
    expect(scripts['check:build']).toBe('pnpm run build --check');
    expect(scripts.build).toBe('node scripts/build.mjs');
    for (const project of ['tsconfig.shared.json', 'tsconfig.node.json', 'tsconfig.web.json']) {
      expect(scripts['check:types']).toContain(project);
    }
    expect(scripts['check:types']).toMatch(/&&\s*tsc --noEmit$/);

    const parseSemver = (version: string): [number, number, number] | null => {
      const match = version.match(/^(\d+)\.(\d+)\.(\d+)$/);
      return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
    };
    const compareSemver = (a: [number, number, number], b: [number, number, number]): number =>
      a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

    const pnpmMatch = rawMise.match(/^pnpm\s*=\s*"([^"]+)"/m);
    const nodeMatch = rawMise.match(/^node\s*=\s*"([^"]+)"/m);
    const minNodeMatch = pkg.engines?.node?.match(/^>=(\d+\.\d+\.\d+)$/);
    expect(pnpmMatch?.[1]).toBeTruthy();
    expect(pkg.packageManager).toBe(`pnpm@${pnpmMatch?.[1] ?? ''}`);
    expect(rawMise).toMatch(/^"github:mizchi\/similarity"\s*=\s*"\d+\.\d+\.\d+"$/m);

    const miseNode = parseSemver(nodeMatch?.[1] ?? '');
    const engineNode = parseSemver(minNodeMatch?.[1] ?? '');
    expect(miseNode).not.toBeNull();
    expect(engineNode).not.toBeNull();
    expect(compareSemver(miseNode ?? [0, 0, 0], engineNode ?? [999, 0, 0])).toBeGreaterThanOrEqual(
      0,
    );

    const activeCi = rawCi
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    expect(activeCi).toMatch(/^on:\n  push:\n    branches:\n      - main\n  pull_request:\s*$/m);
    expect(activeCi).not.toMatch(/^\s*if:\s*(?:false|\$\{\{\s*false\s*\}\})/m);
    expect(activeCi).not.toMatch(/^\s*continue-on-error:\s*true\b/m);
    expect(activeCi).not.toMatch(/^\s*types:\s*\[/m);
    expect(activeCi).toMatch(/^\s*node-version-file:\s*mise\.toml\s*$/m);
    expect(activeCi).toMatch(/^\s*uses:\s*jdx\/mise-action@/m);
    expect(activeCi).toMatch(/^\s*install_args:\s*github:mizchi\/similarity\s*$/m);
    expect(activeCi).toMatch(/^\s*run:\s*pnpm install --frozen-lockfile\s*$/m);
    expect(activeCi).toMatch(/^\s*run:\s*pnpm check\s*$/m);
  });

  it('keeps AGENTS.md concise, axiomatic, and free of ad-hoc examples or code/HTML blocks', async () => {
    const agentsMd = await readFile(AGENTS_MD_PATH, 'utf8');
    expect(validateAgentsMdContract(agentsMd)).toEqual([]);
    expect(agentsMd).toContain('Run `pnpm check`');

    const mutations = [
      `${agentsMd}\n- **Sample**: Avoid shortcuts (e.g. skipping tests).`,
      `${agentsMd}\n- **Sample**: Keep layers separate, i.e. pure core.`,
      `${agentsMd}\n- **Example**: Never mutate globals.`,
      `${agentsMd}\n- **Sample**: Avoid hacks, for  instance global state.`,
      `${agentsMd}\n- **Sample**: Avoid shortcuts, such   as skipping lint.`,
      `${agentsMd}\n- **Sample**: <pre><code>const x = 1;</code></pre>`,
      `${agentsMd}\n~~~\nconst x = 1;\n~~~`,
      `${agentsMd}\n    const indentedCodeBlock = 1;`,
    ];
    for (const mutated of mutations) {
      expect(validateAgentsMdContract(mutated).length).toBeGreaterThan(0);
    }
  });
});
