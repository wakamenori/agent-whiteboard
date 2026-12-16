import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mainHelp } from '../src/cli/help';
import { SERVER_VERSION } from '../src/server/app';
import {
  applyOperations,
  BoardDocumentSchema,
  BoardOperationSchema,
  COLOR_TOKENS,
  ConnectorHeadSchema,
  createBoardDocument,
  FontSizeSchema,
  PropertyTypeSchema,
  ShapeKindSchema,
} from '../src/shared';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_PATH = path.join(ROOT_DIR, 'skills', 'agent-whiteboard', 'SKILL.md');
const PACKAGE_JSON_PATH = path.join(ROOT_DIR, 'package.json');
const MISE_TOML_PATH = path.join(ROOT_DIR, 'mise.toml');
const CI_WORKFLOW_PATH = path.join(ROOT_DIR, '.github', 'workflows', 'ci.yml');

function extractOperationPayloads(markdown: string): string[] {
  const payloads: string[] = [];
  for (const match of markdown.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)) {
    if (match[1]) payloads.push(match[1]);
  }
  for (const match of markdown.matchAll(/wb apply [^\n]*<<\s*'EOF'\r?\n([\s\S]*?)\r?\nEOF/g)) {
    if (match[1]) payloads.push(match[1]);
  }
  return payloads;
}

describe('SKILL.md and package version contract', () => {
  it('keeps SERVER_VERSION synchronized with package.json version', async () => {
    const raw = await readFile(PACKAGE_JSON_PATH, 'utf8');
    const pkg = JSON.parse(raw) as { version: string };
    expect(SERVER_VERSION).toBe(pkg.version);
  });

  it('parses and executes every JSON operation example in SKILL.md cleanly', async () => {
    const markdown = await readFile(SKILL_PATH, 'utf8');
    const payloads = extractOperationPayloads(markdown);
    expect(payloads.length).toBeGreaterThanOrEqual(3);

    for (const payload of payloads) {
      const parsedJson: unknown = JSON.parse(payload);
      const operations = BoardOperationSchema.array().min(1).parse(parsedJson);
      const initial = createBoardDocument({ title: 'Skill Contract Verification' });
      const result = applyOperations(initial, operations);
      expect(BoardDocumentSchema.parse(result.board)).toEqual(result.board);
    }
  });

  it('documents every CLI subcommand, operation kind, and schema enum token', async () => {
    const markdown = await readFile(SKILL_PATH, 'utf8');
    const help = mainHelp();

    const expectedCommands = [
      'list',
      'projects',
      'create',
      'get',
      'apply',
      'layout',
      'open',
      'delete',
      'serve',
    ];
    for (const command of expectedCommands) {
      expect(help).toContain(`wb ${command}`);
      expect(markdown).toMatch(new RegExp(`\\bwb ${command}\\b`));
    }

    const opLiterals = BoardOperationSchema.options.map((option) => option.shape.op.value);
    for (const op of opLiterals) {
      expect(markdown).toContain(`"op": "${op}"`);
    }

    for (const color of COLOR_TOKENS) {
      expect(markdown).toContain(`\`${color}\``);
    }
    for (const shape of ShapeKindSchema.options) {
      expect(markdown).toContain(`"${shape}"`);
    }
    for (const size of FontSizeSchema.options) {
      expect(markdown).toContain(`"${size}"`);
    }
    for (const head of ConnectorHeadSchema.options) {
      expect(markdown).toContain(`"${head}"`);
    }
    for (const propType of PropertyTypeSchema.options) {
      expect(markdown).toContain(`"${propType}"`);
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

    expect(pkg.scripts?.['check']).toBe(
      'pnpm run format:check && pnpm run typecheck && pnpm run lint && pnpm run test && pnpm run build:check',
    );
    expect(pkg.scripts?.['lint']).toContain('--type-aware');
    expect(pkg.scripts?.['lint']).toContain('--deny-warnings');
    expect(pkg.scripts?.['test']).toContain('--allowOnly=false');
    for (const project of ['tsconfig.shared.json', 'tsconfig.node.json', 'tsconfig.web.json']) {
      expect(pkg.scripts?.['typecheck']).toContain(project);
    }

    const pnpmMatch = rawMise.match(/^pnpm\s*=\s*"([^"]+)"/m);
    const nodeMatch = rawMise.match(/^node\s*=\s*"(\d+)\.[^"]+"/m);
    const minNodeMatch = pkg.engines?.node?.match(/^>=(\d+)\./);
    expect(pnpmMatch?.[1]).toBeTruthy();
    expect(pkg.packageManager).toBe(`pnpm@${pnpmMatch?.[1] ?? ''}`);
    expect(Number(nodeMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(Number(minNodeMatch?.[1] ?? 999));

    expect(rawCi).toContain('pull_request:');
    expect(rawCi).toContain('node-version-file: mise.toml');
    expect(rawCi).toContain('pnpm install --frozen-lockfile');
    expect(rawCi).toContain('pnpm run check');
  });
});
