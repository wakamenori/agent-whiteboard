import { execFileSync, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import {
  ApplyOperationsResponseSchema,
  BoardStateResponseSchema,
  CreateBoardResponseSchema,
  DeleteBoardResponseSchema,
  findTextOverflows,
  ListBoardsResponseSchema,
  type BoardSummary,
} from '../shared/index';
import { runServer, type RunServerFlags } from '../server/run';
import { collectTouchedIds, prepareOperations } from './apply';
import { capturePageScreenshot } from './browser';
import {
  buildCaptureUrl,
  computeCaptureViewport,
  parseCaptureOptions,
  resolveCaptureRegion,
  type CaptureOptions,
} from './captureRegion';
import { ApiClient } from './client';
import { CliError, UsageError } from './errors';
import { parseReadOptions, projectBoardState, type ReadOptions } from './get';
import { commandHelp, mainHelp } from './help';

type OptionValues = Record<string, string | boolean | undefined>;

interface CommandContext {
  client: ApiClient;
  values: OptionValues;
  boardId: string;
}

interface Command {
  options: NonNullable<ParseArgsConfig['options']>;
  takesBoardId?: (values: OptionValues) => boolean;
  prepare?: (values: OptionValues) => Promise<unknown>;
  run: (context: CommandContext, input: unknown) => Promise<void>;
}

const always = () => true;

const boardReadOptions = {
  focused: { type: 'boolean' },
  ids: { type: 'string' },
  selected: { type: 'boolean' },
} as const;

function readBoard({ client, values, boardId }: CommandContext) {
  return client.request(
    'GET',
    values.focused ? '/api/boards/focused' : boardPath(boardId),
    BoardStateResponseSchema,
  );
}

async function runRead(context: CommandContext, input: unknown) {
  const state = await readBoard(context);
  const result = projectBoardState(state, input as ReadOptions);
  print(result, result === state ? 2 : 0);
}

const commands: Record<string, Command> = {
  list: {
    options: {
      project: { type: 'string' },
      here: { type: 'boolean' },
      summary: { type: 'boolean' },
    },
    async prepare({ project, here }) {
      if (project !== undefined && here)
        throw new UsageError('use either --project or --here, not both');
      return { project: here ? detectCurrentProject() : (project as string | undefined) };
    },
    async run({ client, values }, input) {
      const { project: filter } = input as { project?: string };
      const query = filter === undefined ? '' : `?${new URLSearchParams({ project: filter })}`;
      const result = await client.request('GET', `/api/boards${query}`, ListBoardsResponseSchema);
      if (!values.summary) return print(result);
      const boards = result.boards.map(({ id, title, project, elementCount }) => ({
        id,
        title,
        project,
        elementCount,
      }));
      print({ boards, focusedBoardId: result.focusedBoardId }, 0);
    },
  },
  projects: {
    options: {},
    async run({ client }) {
      const { boards } = await client.request('GET', '/api/boards', ListBoardsResponseSchema);
      print(summarizeProjects(boards));
    },
  },
  create: {
    options: {
      title: { type: 'string' },
      project: { type: 'string' },
      'no-project': { type: 'boolean' },
      open: { type: 'boolean' },
    },
    async prepare({ title, project, 'no-project': noProject }) {
      if (title === undefined) throw new UsageError('--title is required');
      if (project !== undefined && noProject)
        throw new UsageError('use either --project or --no-project, not both');
      const resolvedProject = noProject
        ? undefined
        : ((project as string | undefined) ?? detectCurrentProject());
      return { title, project: resolvedProject };
    },
    async run({ client, values }, input) {
      const created = await client.request('POST', '/api/boards', CreateBoardResponseSchema, input);
      print(created);
      if (values.open) await openInBrowser(client.boardUrl(created.board.id));
    },
  },
  get: {
    options: {
      ...boardReadOptions,
      summary: { type: 'boolean' },
      'text-only': { type: 'boolean' },
      outline: { type: 'boolean' },
      section: { type: 'string' },
      diff: { type: 'string' },
    },
    takesBoardId: ({ focused }) => !focused,
    prepare: parseReadOptions,
    run: runRead,
  },
  search: {
    options: { board: { type: 'string' }, section: { type: 'string' } },
    prepare: parseReadOptions,
    run: runRead,
  },
  apply: {
    options: {
      file: { type: 'string' },
      ops: { type: 'string' },
      summary: { type: 'boolean' },
      compact: { type: 'boolean' },
    },
    takesBoardId: always,
    prepare: prepareOperations,
    async run({ client, boardId, values }, input) {
      const { board, createdIds, deletedIds } = await client.request(
        'POST',
        `${boardPath(boardId)}/operations`,
        ApplyOperationsResponseSchema,
        input,
      );
      const warnings = findTextOverflows(board, collectTouchedIds(input, createdIds, deletedIds));
      if (values.summary) return print({ createdIds, deletedIds, warnings }, 0);
      print({ board, createdIds, deletedIds, ...(warnings.length > 0 ? { warnings } : {}) });
    },
  },
  layout: {
    options: {
      mode: { type: 'string' },
      direction: { type: 'string' },
      section: { type: 'string' },
      gap: { type: 'string' },
      summary: { type: 'boolean' },
    },
    takesBoardId: always,
    async prepare({ mode, direction, section, gap }) {
      if (mode === undefined) throw new UsageError('--mode is required');
      const gapPx = gap === undefined ? undefined : Number(gap);
      if (gap === '' || Number.isNaN(gapPx)) throw new UsageError('--gap must be a number');
      return { operations: [{ op: 'layout', mode, direction, sectionId: section, gap: gapPx }] };
    },
    async run({ client, boardId, values }, input) {
      const { board, createdIds, deletedIds } = await client.request(
        'POST',
        `${boardPath(boardId)}/operations`,
        ApplyOperationsResponseSchema,
        input,
      );
      if (values.summary)
        return print(
          {
            boardId: board.id,
            revision: board.revision,
            elementCount: Object.keys(board.elements).length,
          },
          0,
        );
      print({ board, createdIds, deletedIds });
    },
  },
  delete: {
    options: {},
    takesBoardId: always,
    async run({ client, boardId }) {
      print(await client.request('DELETE', boardPath(boardId), DeleteBoardResponseSchema));
    },
  },
  open: {
    options: {},
    takesBoardId: always,
    async run({ client, boardId }) {
      await client.request('GET', boardPath(boardId), BoardStateResponseSchema);
      const url = client.boardUrl(boardId);
      await openInBrowser(url);
      print({ url });
    },
  },
  screenshot: {
    options: {
      ...boardReadOptions,
      section: { type: 'string' },
      rect: { type: 'string' },
      padding: { type: 'string' },
      width: { type: 'string' },
      height: { type: 'string' },
      scale: { type: 'string' },
      out: { type: 'string', short: 'o' },
      'chrome-path': { type: 'string' },
    },
    takesBoardId: ({ focused }) => !focused,
    async prepare(values) {
      return parseCaptureOptions(values);
    },
    async run(context, input) {
      const options = input as CaptureOptions;
      const state = await readBoard(context);
      const region = resolveCaptureRegion(
        state.board,
        state.selectedIds,
        options.target,
        options.padding,
      );
      const viewport = computeCaptureViewport(region, options.width, options.height);
      const outPath = resolveScreenshotOutPath(state.board.id, options.outPath);
      const url = buildCaptureUrl(context.client.boardUrl(state.board.id), region);
      await capturePageScreenshot({
        url,
        width: viewport.width,
        height: viewport.height,
        scale: options.scale,
        outPath,
        chromePath: options.chromePath,
      });
      print({
        path: outPath,
        boardId: state.board.id,
        width: Math.round(viewport.width * options.scale),
        height: Math.round(viewport.height * options.scale),
        scale: options.scale,
        region,
      });
    },
  },
};

const HELP_ARGS = new Set(['--help', '-h', 'help']);

async function runServeCommand(args: string[]): Promise<void> {
  const { values, positionals } = parseCommandLine(args, {
    port: { type: 'string' },
    'data-dir': { type: 'string' },
  });
  if (values.help) {
    console.log(commandHelp('serve'));
    return;
  }
  rejectExtraArguments(positionals);
  await runServer(values as RunServerFlags);
}

async function main([name, ...args]: string[]): Promise<void> {
  if (name === undefined || HELP_ARGS.has(name)) {
    console.log(mainHelp());
    return;
  }
  if (name === 'serve') {
    await runServeCommand(args);
    return;
  }

  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) throw new UsageError(`unknown command "${name}"`);
  const { values, positionals } = parseCommandLine(args, {
    ...command.options,
    'no-autostart': { type: 'boolean' },
  });
  if (values.help) {
    console.log(commandHelp(name));
    return;
  }

  const boardId = resolveBoardId(name, command, values, positionals);
  const input = await command.prepare?.(values);
  const client = await ApiClient.connect({ autostart: !values['no-autostart'] });
  await command.run({ client, values, boardId }, input);
}

function resolveBoardId(
  name: string,
  command: Command,
  values: OptionValues,
  positionals: string[],
) {
  const [first = '', ...extra] = positionals;
  if (name === 'search') {
    rejectExtraArguments(extra);
    if (!first.trim()) throw new UsageError('search needs a non-empty keyword');
    if (values.board === '') throw new UsageError('--board needs a board id');
    values.keyword = first;
    values.focused = values.board === undefined;
    return typeof values.board === 'string' ? values.board : '';
  }
  const needsBoardId = command.takesBoardId?.(values) ?? false;
  if (needsBoardId && !first) throw new UsageError(`"wb ${name}" needs a board id`);
  rejectExtraArguments(needsBoardId ? extra : positionals);
  return first;
}

function parseCommandLine(args: string[], options: Command['options']) {
  try {
    const { values, positionals } = parseArgs({
      args,
      options: { ...options, help: { type: 'boolean', short: 'h' } },
      allowPositionals: true,
    });
    return { values: values as OptionValues, positionals };
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

function rejectExtraArguments([extra]: string[]): void {
  if (extra !== undefined) throw new UsageError(`unexpected argument "${extra}"`);
}

function boardPath(boardId: string): string {
  return `/api/boards/${encodeURIComponent(boardId)}`;
}

function resolveScreenshotOutPath(boardId: string, explicitPath?: string): string {
  if (explicitPath !== undefined) return path.resolve(explicitPath);
  const safeId = boardId.replace(/[^A-Za-z0-9_-]/g, '_');
  return path.join(os.tmpdir(), 'agent-whiteboard', 'screenshots', `${safeId}-${Date.now()}.png`);
}

function detectCurrentProject(cwd = process.cwd()): string | undefined {
  try {
    const commonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (commonDir) {
      const repoRoot = path.dirname(path.resolve(cwd, commonDir));
      const name = path.basename(repoRoot);
      if (name) return name;
    }
  } catch {
    // Fall back to the current directory name outside git repositories.
  }
  const fallback = path.basename(path.resolve(cwd));
  return fallback || undefined;
}

function summarizeProjects(boards: BoardSummary[]) {
  const byProject = new Map<
    string,
    { project: string; boardCount: number; latestUpdatedAt: string }
  >();
  let unassignedCount = 0;
  for (const board of boards) {
    if (!board.project) {
      unassignedCount += 1;
      continue;
    }
    const existing = byProject.get(board.project);
    if (!existing) {
      byProject.set(board.project, {
        project: board.project,
        boardCount: 1,
        latestUpdatedAt: board.updatedAt,
      });
    } else {
      existing.boardCount += 1;
      if (board.updatedAt > existing.latestUpdatedAt) existing.latestUpdatedAt = board.updatedAt;
    }
  }
  const projects = [...byProject.values()].sort((a, b) =>
    b.latestUpdatedAt.localeCompare(a.latestUpdatedAt),
  );
  return { projects, unassignedCount };
}

function openInBrowser(url: string): Promise<void> {
  const opener = { darwin: 'open', linux: 'xdg-open' }[process.platform as string];
  if (!opener) throw new CliError(`cannot open a browser on ${process.platform}; visit ${url}`);
  return new Promise((resolve, reject) => {
    const child = spawn(opener, [url], { detached: true, stdio: 'ignore' });
    child.once('error', (error) =>
      reject(new CliError(`could not run ${opener}: ${error.message}; visit ${url}`)),
    );
    // `xdg-open` may keep running for as long as the browser does.
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function print(result: unknown, indent = 2): void {
  console.log(JSON.stringify(result, null, indent));
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const { message, details, exitCode } =
    error instanceof CliError
      ? error
      : new CliError(error instanceof Error ? error.message : String(error));
  console.error(JSON.stringify({ error: message, ...details }, null, 2));
  process.exitCode = exitCode;
});
