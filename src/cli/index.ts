import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { runServer, type RunServerFlags } from '../server/run';
import { ApiClient } from './client';
import { CliError, UsageError } from './errors';
import { commandHelp, mainHelp } from './help';

type OptionValues = Record<string, string | boolean | undefined>;

interface CommandContext {
  client: ApiClient;
  values: OptionValues;
  /** The `<boardId>` argument. Empty for commands that do not take one. */
  boardId: string;
}

interface Command {
  options: NonNullable<ParseArgsConfig['options']>;
  takesBoardId?: (values: OptionValues) => boolean;
  /** Reports wrong usage and reads local input before a server is contacted. The result is passed to `run`. */
  prepare?: (values: OptionValues) => Promise<unknown>;
  run: (context: CommandContext, input: unknown) => Promise<void>;
}

const always = () => true;

const commands: Record<string, Command> = {
  list: {
    options: { project: { type: 'string' } },
    async run({ client, values }) {
      const query = values.project === undefined ? '' : `?${new URLSearchParams({ project: String(values.project) })}`;
      print(await client.request('GET', `/api/boards${query}`));
    },
  },
  create: {
    options: { title: { type: 'string' }, project: { type: 'string' }, open: { type: 'boolean' } },
    async prepare({ title, project }) {
      if (title === undefined) throw new UsageError('--title is required');
      return { title, project };
    },
    async run({ client, values }, input) {
      const created = (await client.request('POST', '/api/boards', input)) as { board: { id: string } };
      print(created);
      if (values.open) await openInBrowser(client.boardUrl(created.board.id));
    },
  },
  get: {
    options: { focused: { type: 'boolean' } },
    takesBoardId: ({ focused }) => !focused,
    async run({ client, values, boardId }) {
      print(await client.request('GET', values.focused ? '/api/boards/focused' : boardPath(boardId)));
    },
  },
  apply: {
    options: { file: { type: 'string' }, ops: { type: 'string' } },
    takesBoardId: always,
    async prepare({ file, ops }) {
      const input = parseJson(await readOperations(file as string | undefined, ops as string | undefined));
      return Array.isArray(input) ? { operations: input } : input;
    },
    async run({ client, boardId }, input) {
      print(await client.request('POST', `${boardPath(boardId)}/operations`, input));
    },
  },
  layout: {
    options: {
      mode: { type: 'string' },
      direction: { type: 'string' },
      section: { type: 'string' },
      gap: { type: 'string' },
    },
    takesBoardId: always,
    async prepare({ mode, direction, section, gap }) {
      if (mode === undefined) throw new UsageError('--mode is required');
      const gapPx = gap === undefined ? undefined : Number(gap);
      if (gap === '' || Number.isNaN(gapPx)) throw new UsageError('--gap must be a number');
      return { operations: [{ op: 'layout', mode, direction, sectionId: section, gap: gapPx }] };
    },
    async run({ client, boardId }, input) {
      print(await client.request('POST', `${boardPath(boardId)}/operations`, input));
    },
  },
  delete: {
    options: {},
    takesBoardId: always,
    async run({ client, boardId }) {
      print(await client.request('DELETE', boardPath(boardId)));
    },
  },
  open: {
    options: {},
    takesBoardId: always,
    async run({ client, boardId }) {
      await client.request('GET', boardPath(boardId));
      const url = client.boardUrl(boardId);
      await openInBrowser(url);
      print({ url });
    },
  },
};

async function main([name, ...args]: string[]): Promise<void> {
  if (name === undefined || name === '--help' || name === '-h' || name === 'help') {
    console.log(mainHelp());
    return;
  }
  if (name === 'serve') {
    const { values, positionals } = parseCommandLine(args, { port: { type: 'string' }, 'data-dir': { type: 'string' } });
    if (values.help) {
      console.log(commandHelp(name));
      return;
    }
    rejectExtraArguments(positionals);
    await runServer(values as RunServerFlags);
    return;
  }

  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (!command) throw new UsageError(`unknown command "${name}"`);
  const { values, positionals } = parseCommandLine(args, { ...command.options, 'no-autostart': { type: 'boolean' } });
  if (values.help) {
    console.log(commandHelp(name));
    return;
  }

  const [boardId = '', ...extra] = positionals;
  const needsBoardId = command.takesBoardId?.(values) ?? false;
  if (needsBoardId && !boardId) throw new UsageError(`"wb ${name}" needs a board id`);
  rejectExtraArguments(needsBoardId ? extra : positionals);

  const input = await command.prepare?.(values);
  const client = await ApiClient.connect({ autostart: !values['no-autostart'] });
  await command.run({ client, values, boardId }, input);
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

async function readOperations(file?: string, ops?: string): Promise<string> {
  if (file !== undefined && ops !== undefined) throw new UsageError('use either --file or --ops, not both');
  if (ops !== undefined) return ops;
  if (file !== undefined) return readFile(file, 'utf8');
  if (process.stdin.isTTY) throw new UsageError('pass operations with --file, --ops or stdin');
  return text(process.stdin);
}

function parseJson(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new CliError(`operations are not valid JSON: ${(error as Error).message}`);
  }
}

function boardPath(boardId: string): string {
  return `/api/boards/${encodeURIComponent(boardId)}`;
}

function openInBrowser(url: string): Promise<void> {
  const opener = { darwin: 'open', linux: 'xdg-open' }[process.platform as string];
  if (!opener) throw new CliError(`cannot open a browser on ${process.platform}; visit ${url}`);
  return new Promise((resolve, reject) => {
    const child = spawn(opener, [url], { detached: true, stdio: 'ignore' });
    child.once('error', (error) => reject(new CliError(`could not run ${opener}: ${error.message}; visit ${url}`)));
    // `xdg-open` may keep running for as long as the browser does.
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function print(result: unknown): void {
  console.log(JSON.stringify(result, null, 2));
}

main(process.argv.slice(2)).catch((error: unknown) => {
  const { message, details, exitCode } =
    error instanceof CliError ? error : new CliError(error instanceof Error ? error.message : String(error));
  console.error(JSON.stringify({ error: message, ...details }, null, 2));
  process.exitCode = exitCode;
});
