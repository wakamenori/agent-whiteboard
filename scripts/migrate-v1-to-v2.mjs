#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { createConnection } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { z } from 'zod';

const DATA_DIR_LOCK_FILE = 'boards.lock';
const DATA_DIR_EVICT_DIR = 'boards.lock.evict';
const LOCK_POLL_MS = 25;
const LOCK_ACQUIRE_TIMEOUT_MS = 15_000;
const EVICT_DIR_STALE_MS = 5_000;
const DATA_DIR_LOCK_WRITE_GRACE_MS = 2_000;
const LOCK_PROBE_TIMEOUT_MS = 400;

const BEACON_WORKER_SCRIPT = `
const { createServer } = require('node:net');
const { parentPort, workerData } = require('node:worker_threads');
const sockets = new Set();
const server = createServer((socket) => {
  sockets.add(socket);
  socket.on('error', () => socket.destroy());
  socket.on('close', () => sockets.delete(socket));
  socket.setTimeout(1000, () => socket.destroy());
  socket.end('wb-lock:' + workerData.token + '\\n');
});
server.on('error', (err) => {
  parentPort?.postMessage({ error: String(err) });
});
server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  parentPort?.postMessage({ port: addr && typeof addr === 'object' ? addr.port : 0 });
});
parentPort?.on('message', (msg) => {
  if (msg === 'close') {
    for (const s of sockets) s.destroy();
    server.close(() => process.exit(0));
  }
});
`;

const COLOR_TOKENS = /** @type {const} */ ([
  'white',
  'gray',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
  'black',
  'gray-bold',
  'red-bold',
  'orange-bold',
  'yellow-bold',
  'green-bold',
  'teal-bold',
  'blue-bold',
  'purple-bold',
  'pink-bold',
]);

const ElementIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/, 'invalid id');
const BoardIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/, 'invalid board id');
const ColorTokenSchema = z.enum(COLOR_TOKENS);
const ShapeKindSchema = z.enum(['rectangle', 'rounded', 'ellipse', 'diamond']);
const FontSizeSchema = z.enum(['sm', 'md', 'lg', 'xl']);
const AnchorSideSchema = z.enum(['top', 'right', 'bottom', 'left']);
const ConnectorRoutingSchema = z.enum(['curved', 'elbow', 'straight']);
const StrokeStyleSchema = z.enum(['solid', 'dashed', 'dotted']);
const StrokeWidthSchema = z.union([z.enum(['thin', 'thick']), z.number().min(1).max(8)]);
const V1ConnectorHeadSchema = z.enum(['none', 'arrow']);
const V1LineStyleSchema = z.enum(['solid', 'dashed', 'dotted']);
const V1PortSideSchema = z.enum(['n', 'e', 's', 'w']);
const V1_PORT_SIDES = /** @type {const} */ ({ n: 'top', e: 'right', s: 'bottom', w: 'left' });
const V2ConnectorHeadSchema = z.enum(['none', 'arrow', 'dot', 'diamond']);
const FillStyleSchema = z.enum(['solid', 'soft', 'none']);
const BorderStyleSchema = z.enum(['solid', 'dashed', 'none']);
const TextAlignSchema = z.enum(['left', 'center', 'right']);

const coordinate = z.number().finite();
const dimension = z.number().finite().positive();
const zIndex = z.number().finite();
const sectionId = ElementIdSchema.nullable().optional();
const label = z.string().optional();
const BoardPointSchema = z.strictObject({ x: coordinate, y: coordinate });
const V1AnchorSchema = z
  .union([
    z.strictObject({ side: V1PortSideSchema, offset: z.number().min(0).max(1) }),
    BoardPointSchema,
  ])
  .nullish();

const PropertyDefinitionSchema = z.strictObject({
  id: ElementIdSchema,
  name: z.string().trim().min(1),
  type: z.enum(['text', 'number']),
});
const PropertyValueSchema = z.union([z.string(), z.number().finite()]);
const CardPropertiesSchema = z.record(ElementIdSchema, PropertyValueSchema);
const LabelDefinitionSchema = z.strictObject({
  id: ElementIdSchema,
  name: z.string().trim().min(1),
  color: ColorTokenSchema,
});
const CardLabelIdsSchema = z.array(ElementIdSchema);

const SafeHrefSchema = z
  .url({ protocol: /^https?$/i })
  .regex(/^https?:\/\//i, 'href must start with http:// or https://');

const RichTextStyledRunSchema = z
  .strictObject({
    text: z.string(),
    bold: z.literal(true).optional(),
    italic: z.literal(true).optional(),
    strike: z.literal(true).optional(),
    code: z.literal(true).optional(),
    href: SafeHrefSchema.optional(),
  })
  .superRefine((run, ctx) => {
    if (run.code && (run.bold || run.italic || run.strike || run.href !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['code'], message: 'inline code is exclusive' });
    }
  });

const RichTextSchema = z.union([
  z.string(),
  z.array(
    z.strictObject({
      list: z.enum(['bullet', 'ordered']).optional(),
      runs: z.array(
        z.union([z.string(), z.strictObject({ br: z.literal(true) }), RichTextStyledRunSchema]),
      ),
    }),
  ),
]);

const spatialFields = {
  id: ElementIdSchema,
  x: coordinate,
  y: coordinate,
  width: dimension,
  height: dimension,
  sectionId,
  zIndex,
};

const V1ElementSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...spatialFields,
    color: ColorTokenSchema,
    type: z.literal('sticky'),
    text: z.string(),
    properties: CardPropertiesSchema.optional(),
    labelIds: CardLabelIdsSchema.optional(),
  }),
  z.strictObject({
    ...spatialFields,
    color: ColorTokenSchema,
    type: z.literal('shape'),
    shape: ShapeKindSchema,
    text: z.string(),
    properties: CardPropertiesSchema.optional(),
    labelIds: CardLabelIdsSchema.optional(),
  }),
  z.strictObject({
    ...spatialFields,
    color: ColorTokenSchema,
    type: z.literal('text'),
    text: z.string(),
    fontSize: FontSizeSchema,
  }),
  z.strictObject({
    ...spatialFields,
    color: ColorTokenSchema,
    type: z.literal('section'),
    title: z.string(),
  }),
  z.strictObject({
    id: ElementIdSchema,
    type: z.literal('connector'),
    fromId: ElementIdSchema.nullable(),
    toId: ElementIdSchema.nullable(),
    fromAnchor: V1AnchorSchema,
    toAnchor: V1AnchorSchema,
    waypoint: BoardPointSchema.nullish(),
    lineStyle: V1LineStyleSchema.nullish(),
    strokeWidth: z.number().min(1).max(8).nullish(),
    label,
    startHead: V1ConnectorHeadSchema,
    endHead: V1ConnectorHeadSchema,
    color: ColorTokenSchema,
    sectionId,
    zIndex,
  }),
]);

const ConnectorEndpointSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({
      kind: z.literal('box'),
      id: ElementIdSchema,
      side: AnchorSideSchema.optional(),
      offset: z.number().min(0).max(1).optional(),
    })
    .refine((endpoint) => endpoint.offset === undefined || endpoint.side !== undefined, {
      path: ['offset'],
      error: 'offset requires side',
    }),
  z.strictObject({
    kind: z.literal('point'),
    x: coordinate,
    y: coordinate,
  }),
]);

const V2ElementSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...spatialFields,
    color: ColorTokenSchema,
    type: z.literal('sticky'),
    text: RichTextSchema,
    textAlign: TextAlignSchema.optional(),
    fontSize: FontSizeSchema.optional(),
    properties: CardPropertiesSchema.optional(),
    labelIds: CardLabelIdsSchema.optional(),
  }),
  z.strictObject({
    ...spatialFields,
    color: ColorTokenSchema,
    type: z.literal('shape'),
    shape: ShapeKindSchema,
    text: RichTextSchema,
    fillStyle: FillStyleSchema.optional(),
    borderStyle: BorderStyleSchema.optional(),
    borderColor: ColorTokenSchema.optional(),
    textAlign: TextAlignSchema.optional(),
    fontSize: FontSizeSchema.optional(),
    properties: CardPropertiesSchema.optional(),
    labelIds: CardLabelIdsSchema.optional(),
  }),
  z.strictObject({
    ...spatialFields,
    color: ColorTokenSchema,
    type: z.literal('text'),
    text: RichTextSchema,
    fontSize: FontSizeSchema,
    textAlign: TextAlignSchema.optional(),
  }),
  z.strictObject({
    ...spatialFields,
    color: ColorTokenSchema,
    type: z.literal('section'),
    title: z.string(),
  }),
  z.strictObject({
    id: ElementIdSchema,
    type: z.literal('connector'),
    start: ConnectorEndpointSchema,
    end: ConnectorEndpointSchema,
    waypoint: z
      .union([
        BoardPointSchema,
        z.strictObject({ axis: z.enum(['x', 'y']), values: z.array(coordinate).min(1).max(64) }),
      ])
      .optional(),
    routing: ConnectorRoutingSchema,
    strokeStyle: StrokeStyleSchema,
    strokeWidth: StrokeWidthSchema,
    label,
    startHead: V2ConnectorHeadSchema,
    endHead: V2ConnectorHeadSchema,
    color: ColorTokenSchema,
    sectionId,
    zIndex,
  }),
]);

/**
 * @typedef {z.infer<typeof V1ElementSchema>} V1Element
 * @typedef {z.infer<typeof V2ElementSchema>} V2Element
 * @typedef {{ id: string; type: string; sectionId?: string | null }} AnyBoardElement
 * @typedef {{
 *   properties?: Array<{ id: string; name: string; type: 'text' | 'number' }>;
 *   labels?: Array<{ id: string; name: string; color: string }>;
 *   elements: Record<string, V1Element | V2Element>;
 * }} IntegrityBoard
 * @typedef {{ pid: number; token: string; lockPort: number; acquiredAt: number }} LockPayload
 * @typedef {{
 *   dataDir?: string;
 *   backupDir?: string;
 *   dryRun?: boolean;
 *   onBeforeSwap?: (ctx: { filePath: string; fileName: string }) => Promise<void> | void;
 * }} MigrateDirectoryOptions
 * @typedef {{
 *   fileName: string;
 *   filePath: string;
 *   rawBytes: Buffer;
 *   digest: string;
 *   v2Board: z.infer<typeof V2BoardSchema>;
 * }} MigrationCandidate
 */

/**
 * @template T
 * @param {Record<string, T>} record
 * @param {string} key
 * @returns {T | undefined}
 */
function getOwn(record, key) {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * @param {Record<string, AnyBoardElement>} elements
 * @param {string} id
 * @returns {string[]}
 */
function getAncestors(elements, id) {
  /** @type {string[]} */
  const ancestors = [];
  let parentId = getOwn(elements, id)?.sectionId;
  while (parentId && !ancestors.includes(parentId)) {
    ancestors.push(parentId);
    parentId = getOwn(elements, parentId)?.sectionId;
  }
  return ancestors;
}

/**
 * @param {IntegrityBoard} board
 * @param {z.RefinementCtx} ctx
 * @param {boolean} isV2
 */
function validateBoardIntegrity(board, ctx, isV2) {
  const definitions = board.properties ?? [];
  definitions.forEach(({ id }, index) => {
    if (definitions.findIndex((other) => other.id === id) !== index) {
      ctx.addIssue({
        code: 'custom',
        path: ['properties', index, 'id'],
        message: `duplicate property id "${id}"`,
      });
    }
  });
  const labels = board.labels ?? [];
  labels.forEach(({ id }, index) => {
    if (labels.findIndex((other) => other.id === id) !== index) {
      ctx.addIssue({
        code: 'custom',
        path: ['labels', index, 'id'],
        message: `duplicate label id "${id}"`,
      });
    }
  });
  for (const [key, el] of Object.entries(board.elements)) {
    if (key !== el.id) {
      ctx.addIssue({
        code: 'custom',
        path: ['elements', key],
        message: `key does not match id "${el.id}"`,
      });
      continue;
    }
    if (el.type === 'connector') {
      /** @type {Array<[string, string]>} */
      const boxRefs = [];
      if (isV2 && 'start' in el) {
        if (el.start.kind === 'box') boxRefs.push(['start', el.start.id]);
        if (el.end.kind === 'box') boxRefs.push(['end', el.end.id]);
      } else if ('fromId' in el) {
        const ends = /** @type {const} */ ([
          ['fromId', el.fromId, el.fromAnchor],
          ['toId', el.toId, el.toAnchor],
        ]);
        for (const [field, refId, anchor] of ends) {
          if ((refId === null) !== (!!anchor && 'x' in anchor)) {
            ctx.addIssue({
              code: 'custom',
              path: ['elements', key, field],
              message: `${field} must be null exactly when its anchor is a board point`,
            });
          } else if (refId !== null) {
            boxRefs.push([field, refId]);
          }
        }
      }
      for (const [field, refId] of boxRefs) {
        const target = getOwn(board.elements, refId);
        if (!target) {
          ctx.addIssue({
            code: 'custom',
            path: ['elements', key, field],
            message: `${field} "${refId}" does not exist`,
          });
        } else if (target.type === 'connector') {
          ctx.addIssue({
            code: 'custom',
            path: ['elements', key, field],
            message: `${field} "${refId}" is a connector`,
          });
        }
      }
    }
    if (el.sectionId) {
      const section = getOwn(board.elements, el.sectionId);
      if (!section || section.type !== 'section') {
        ctx.addIssue({
          code: 'custom',
          path: ['elements', key, 'sectionId'],
          message: `sectionId "${el.sectionId}" is invalid`,
        });
      } else if (
        el.sectionId === el.id ||
        getAncestors(board.elements, el.sectionId).includes(el.id)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['elements', key, 'sectionId'],
          message: `section "${el.id}" cannot contain itself`,
        });
      }
    }
    if (el.type === 'sticky' || el.type === 'shape') {
      for (const [propId, value] of Object.entries(el.properties ?? {})) {
        const def = definitions.find((d) => d.id === propId);
        if (!def) {
          ctx.addIssue({
            code: 'custom',
            path: ['elements', key, 'properties', propId],
            message: `property "${propId}" does not exist`,
          });
        } else if (def.type === 'text' && typeof value !== 'string') {
          ctx.addIssue({
            code: 'custom',
            path: ['elements', key, 'properties', propId],
            message: `property "${propId}" must be a string`,
          });
        } else if (def.type === 'number' && !Number.isFinite(value)) {
          ctx.addIssue({
            code: 'custom',
            path: ['elements', key, 'properties', propId],
            message: `property "${propId}" must be a finite number`,
          });
        }
      }
      el.labelIds?.forEach((labelId, index, list) => {
        if (list.indexOf(labelId) !== index || !labels.some((l) => l.id === labelId)) {
          ctx.addIssue({
            code: 'custom',
            path: ['elements', key, 'labelIds', index],
            message: `invalid label "${labelId}"`,
          });
        }
      });
    }
  }
}

const V1BoardSchema = z
  .strictObject({
    version: z.literal(1),
    id: BoardIdSchema,
    title: z.string(),
    project: z.string().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    revision: z.number().int().positive().optional(),
    properties: z.array(PropertyDefinitionSchema).optional(),
    labels: z.array(LabelDefinitionSchema).optional(),
    elements: z.record(ElementIdSchema, V1ElementSchema),
  })
  .superRefine((board, ctx) => validateBoardIntegrity(board, ctx, false));

const V2BoardSchema = z
  .strictObject({
    version: z.literal(2),
    id: BoardIdSchema,
    title: z.string(),
    project: z.string().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    revision: z.number().int().positive().optional(),
    properties: z.array(PropertyDefinitionSchema).optional(),
    labels: z.array(LabelDefinitionSchema).optional(),
    elements: z.record(ElementIdSchema, V2ElementSchema),
  })
  .superRefine((board, ctx) => validateBoardIntegrity(board, ctx, true));

/**
 * @param {string | null} id
 * @param {z.infer<typeof V1AnchorSchema>} anchor
 */
function migrateV1Endpoint(id, anchor) {
  if (anchor && 'x' in anchor) return { kind: 'point', x: anchor.x, y: anchor.y };
  return anchor
    ? { kind: 'box', id, side: V1_PORT_SIDES[anchor.side], offset: anchor.offset }
    : { kind: 'box', id };
}

/**
 * Pure conversion from a validated v1 board document to a validated v2 board document.
 * Plain `text` strings are preserved verbatim without Markdown interpretation.
 * v1 connectors may carry the optional ports, detached ends, waypoint and stroke fields of the
 * pre-v2 connector editor; missing or null fields take the v2 defaults.
 * @param {unknown} v1Board
 */
export function migrateV1BoardToV2(v1Board) {
  const parsed = V1BoardSchema.parse(v1Board);
  /** @type {Record<string, V2Element>} */
  const elements = {};
  for (const [id, el] of Object.entries(parsed.elements)) {
    if (el.type === 'connector') {
      const { fromId, toId, fromAnchor, toAnchor, waypoint, lineStyle, strokeWidth, ...rest } = el;
      elements[id] = {
        ...rest,
        start: migrateV1Endpoint(fromId, fromAnchor),
        end: migrateV1Endpoint(toId, toAnchor),
        ...(waypoint ? { waypoint } : {}),
        routing: 'elbow',
        strokeStyle: lineStyle ?? 'solid',
        strokeWidth: strokeWidth ?? 'thin',
      };
    } else {
      elements[id] = { ...el };
    }
  }
  return V2BoardSchema.parse({
    ...parsed,
    version: 2,
    elements,
  });
}

/**
 * @param {unknown} error
 * @param {string} code
 */
function isErrorCode(error, code) {
  return error instanceof Error && 'code' in error && error.code === code;
}

/** @param {number} pid */
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isErrorCode(error, 'EPERM');
  }
}

/**
 * @param {number} pid
 * @returns {Promise<boolean>}
 */
function isProcessStopped(pid) {
  if (process.platform === 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'state=', '-p', String(pid)], { timeout: 500 }, (error, stdout) => {
      if (error) {
        resolve(false);
        return;
      }
      resolve(stdout.trim().startsWith('T'));
    });
  });
}

/**
 * @param {string} token
 * @returns {Promise<{ port: number; close: () => Promise<void> }>}
 */
async function startLockBeacon(token) {
  const worker = new Worker(BEACON_WORKER_SCRIPT, {
    eval: true,
    execArgv: [],
    workerData: { token },
  });
  const port = /** @type {number} */ (
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        worker.off('message', onMessage);
        worker.off('error', onError);
      };
      /** @param {{ port?: number; error?: string }} msg */
      const onMessage = (msg) => {
        cleanup();
        if (typeof msg.port === 'number' && msg.port > 0) resolve(msg.port);
        else reject(new Error(msg.error ?? 'failed to bind lock beacon'));
      };
      /** @param {Error} err */
      const onError = (err) => {
        cleanup();
        reject(err);
      };
      worker.on('message', onMessage);
      worker.on('error', onError);
    })
  );
  worker.unref();
  let closed = false;
  return {
    port,
    close: async () => {
      if (closed) return;
      closed = true;
      await worker.terminate();
    },
  };
}

/**
 * @param {number} port
 * @param {string} token
 * @returns {Promise<'matched' | 'stale' | 'timeout'>}
 */
function probeLockBeacon(port, token) {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve('stale');
  return new Promise((resolve) => {
    let settled = false;
    let received = '';
    /** @param {'matched' | 'stale' | 'timeout'} outcome */
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(outcome);
    };
    const socket = createConnection({ host: '127.0.0.1', port });
    socket.setEncoding('utf8');
    socket.setTimeout(LOCK_PROBE_TIMEOUT_MS, () => {
      finish(received.length === 0 ? 'timeout' : 'stale');
    });
    socket.on('data', (chunk) => {
      received += String(chunk);
      if (received.includes(`wb-lock:${token}\n`)) finish('matched');
      else if (received.length > 128 || received.includes('\n')) finish('stale');
    });
    socket.on('end', () => finish(received.trim() === `wb-lock:${token}` ? 'matched' : 'stale'));
    socket.on('error', (error) => {
      finish(isErrorCode(error, 'ECONNRESET') && received.length === 0 ? 'timeout' : 'stale');
    });
  });
}

/**
 * @param {string} rawContent
 * @returns {Partial<LockPayload> | null}
 */
function parseLockPayloadCandidate(rawContent) {
  try {
    /** @type {unknown} */
    const candidate = JSON.parse(rawContent);
    return candidate && typeof candidate === 'object'
      ? /** @type {Partial<LockPayload>} */ (candidate)
      : null;
  } catch {
    return null;
  }
}

/**
 * @param {Partial<LockPayload>} parsed
 * @returns {Promise<'alive' | 'stale'>}
 */
async function inspectLockPayload(parsed) {
  if (typeof parsed.pid !== 'number') return 'stale';
  if (typeof parsed.lockPort === 'number' && typeof parsed.token === 'string') {
    const outcome = await probeLockBeacon(parsed.lockPort, parsed.token);
    if (outcome === 'matched') return 'alive';
    if (outcome === 'timeout' && isProcessAlive(parsed.pid)) {
      if (await isProcessStopped(parsed.pid)) return 'alive';
      if ((await probeLockBeacon(parsed.lockPort, parsed.token)) === 'matched') return 'alive';
    }
    return 'stale';
  }
  return isProcessAlive(parsed.pid) ? 'alive' : 'stale';
}

/**
 * @param {string} lockFile
 * @returns {Promise<{ state: 'alive'; pid: number } | { state: 'stale' | 'writing' }>}
 */
async function inspectDataDirLock(lockFile) {
  let content = '';
  let mtimeMs = 0;
  try {
    const [raw, fileStat] = await Promise.all([readFile(lockFile, 'utf8'), stat(lockFile)]);
    content = raw;
    mtimeMs = fileStat.mtimeMs;
  } catch (error) {
    return isErrorCode(error, 'ENOENT') ? { state: 'stale' } : { state: 'writing' };
  }
  const parsed = parseLockPayloadCandidate(content);
  if (parsed && typeof parsed.pid === 'number') {
    const state = await inspectLockPayload(parsed);
    return state === 'alive' ? { state: 'alive', pid: parsed.pid } : { state: 'stale' };
  }
  return Date.now() - mtimeMs > DATA_DIR_LOCK_WRITE_GRACE_MS
    ? { state: 'stale' }
    : { state: 'writing' };
}

/**
 * @param {string} dataDir
 * @param {string} evictDir
 * @param {LockPayload} payload
 * @returns {Promise<(() => Promise<void>) | null>}
 */
async function tryAcquireEvictMutex(dataDir, evictDir, payload) {
  const stagingDir = path.join(
    dataDir,
    `.${DATA_DIR_EVICT_DIR}.${payload.token}.${randomBytes(3).toString('hex')}`,
  );
  const markerName = `${payload.token}.owner`;
  await mkdir(stagingDir, { recursive: true });
  await writeFile(path.join(stagingDir, markerName), JSON.stringify(payload));
  try {
    await rename(stagingDir, evictDir);
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    if (
      isErrorCode(error, 'EEXIST') ||
      isErrorCode(error, 'ENOTEMPTY') ||
      isErrorCode(error, 'EBUSY') ||
      isErrorCode(error, 'EPERM')
    ) {
      return null;
    }
    throw error;
  }
  return async () => {
    await unlink(path.join(evictDir, markerName)).catch(() => undefined);
    await rmdir(evictDir).catch(() => undefined);
  };
}

/** @param {string} evictDir */
async function tryCleanStaleEvictDir(evictDir) {
  const now = Date.now();
  try {
    const entries = await readdir(evictDir);
    for (const entry of entries) {
      const entryPath = path.join(evictDir, entry);
      const [entryStat, rawContent] = await Promise.all([
        stat(entryPath).catch(() => null),
        readFile(entryPath, 'utf8').catch(() => ''),
      ]);
      if (!entryStat) continue;
      const parsed = parseLockPayloadCandidate(rawContent);
      if (parsed && typeof parsed.pid === 'number') {
        if ((await inspectLockPayload(parsed)) === 'alive') return;
      } else if (now - entryStat.mtimeMs <= EVICT_DIR_STALE_MS) {
        return;
      }
      await unlink(entryPath).catch(() => undefined);
    }
    const dirStat = await stat(evictDir).catch(() => null);
    if (dirStat && (entries.length > 0 || now - dirStat.mtimeMs > EVICT_DIR_STALE_MS)) {
      await rmdir(evictDir).catch(() => undefined);
    }
  } catch {
    // Already removed.
  }
}

/**
 * @param {string} dataDir
 * @returns {Promise<() => Promise<void>>}
 */
async function acquireDataDirLock(dataDir) {
  await mkdir(dataDir, { recursive: true });
  const lockFile = path.join(dataDir, DATA_DIR_LOCK_FILE);
  const evictDir = path.join(dataDir, DATA_DIR_EVICT_DIR);
  const token = randomBytes(9).toString('base64url');
  const beacon = await startLockBeacon(token);
  let ownershipTransferred = false;

  const removeOwnLockIfPresent = async () => {
    try {
      const parsed = parseLockPayloadCandidate(await readFile(lockFile, 'utf8'));
      if (parsed?.token === token) await rm(lockFile, { force: true });
    } catch {
      // Already removed.
    }
  };

  try {
    const deadline = Date.now() + LOCK_ACQUIRE_TIMEOUT_MS;
    for (let attempt = 0; attempt < 600 && Date.now() < deadline; attempt++) {
      const releaseMutex = await tryAcquireEvictMutex(dataDir, evictDir, {
        pid: process.pid,
        token,
        lockPort: beacon.port,
        acquiredAt: Date.now(),
      });
      if (!releaseMutex) {
        await tryCleanStaleEvictDir(evictDir);
        await sleep(LOCK_POLL_MS);
        continue;
      }
      const stillHoldsMutex = () =>
        stat(path.join(evictDir, `${token}.owner`))
          .then(() => true)
          .catch(() => false);
      try {
        const exists = await stat(lockFile)
          .then(() => true)
          .catch((error) => {
            if (isErrorCode(error, 'ENOENT')) return false;
            throw error;
          });
        if (exists) {
          const owner = await inspectDataDirLock(lockFile);
          if (owner.state === 'alive') {
            throw new Error(
              `data directory "${dataDir}" is already locked by running server (pid ${owner.pid}); stop the server before migrating`,
            );
          }
          if (owner.state === 'stale' && (await stillHoldsMutex())) {
            await rm(lockFile, { force: true });
          } else {
            continue;
          }
        }
        if (!(await stillHoldsMutex())) continue;
        const handle = await open(lockFile, 'wx');
        try {
          await handle.writeFile(
            JSON.stringify({
              pid: process.pid,
              token,
              lockPort: beacon.port,
              acquiredAt: Date.now(),
            }),
          );
        } finally {
          await handle.close();
        }
        if (!(await stillHoldsMutex())) {
          await removeOwnLockIfPresent();
          continue;
        }
        ownershipTransferred = true;
        let released = false;
        return async () => {
          if (released) return;
          released = true;
          try {
            await removeOwnLockIfPresent();
          } finally {
            await beacon.close();
          }
        };
      } finally {
        await releaseMutex();
      }
    }
    throw new Error(`could not acquire data directory lock at ${lockFile}`);
  } finally {
    if (!ownershipTransferred) await beacon.close();
  }
}

/** @param {Buffer} buffer */
function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * @param {string} parentDir
 * @param {string} childPath
 */
function isPathInside(parentDir, childPath) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function formatBackupTimestamp(date = new Date()) {
  return date.toISOString().replaceAll(':', '-').replaceAll('.', '-');
}

/** @param {unknown} error */
function formatError(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Atomically migrates all v1 board files in `<dataDir>/boards/` to v2.
 * Acquires the data-dir lock, pre-validates and hashes every JSON file before writing,
 * backs up v1 originals outside `boards/`, skips already-v2 files, and aborts on hash drift.
 * @param {MigrateDirectoryOptions} [options]
 */
export async function migrateBoardsDirectory(options = {}) {
  const dataDir = path.resolve(
    options.dataDir || process.env.WB_DATA_DIR || path.join(os.homedir(), '.agent-whiteboard'),
  );
  const dryRun = Boolean(options.dryRun);
  const onBeforeSwap = options.onBeforeSwap;
  const boardsDir = path.join(dataDir, 'boards');

  const releaseLock = await acquireDataDirLock(dataDir);
  try {
    /** @type {string[]} */
    let entries = [];
    try {
      entries = (await readdir(boardsDir))
        .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
        .sort();
    } catch (error) {
      if (!isErrorCode(error, 'ENOENT')) throw error;
    }

    /** @type {MigrationCandidate[]} */
    const toMigrate = [];
    /** @type {string[]} */
    const skippedV2 = [];

    for (const fileName of entries) {
      const filePath = path.join(boardsDir, fileName);
      const expectedId = fileName.slice(0, -'.json'.length);
      const rawBytes = await readFile(filePath);
      const digest = sha256(rawBytes);

      /** @type {unknown} */
      let parsed;
      try {
        parsed = JSON.parse(rawBytes.toString('utf8'));
      } catch (error) {
        throw new Error(`corrupt board file "${fileName}": invalid JSON (${formatError(error)})`);
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`corrupt board file "${fileName}": expected JSON object`);
      }

      const record = /** @type {Record<string, unknown>} */ (parsed);

      if (record.version === 2) {
        let validatedV2;
        try {
          validatedV2 = V2BoardSchema.parse(parsed);
        } catch (error) {
          throw new Error(`invalid v2 board file "${fileName}": ${formatError(error)}`);
        }
        if (validatedV2.id !== expectedId) {
          throw new Error(
            `board file "${fileName}" id mismatch: expected "${expectedId}", got "${validatedV2.id}"`,
          );
        }
        skippedV2.push(fileName);
        continue;
      }

      if (record.version === 1) {
        let v2Board;
        try {
          v2Board = migrateV1BoardToV2(parsed);
        } catch (error) {
          throw new Error(`invalid v1 board file "${fileName}": ${formatError(error)}`);
        }
        if (v2Board.id !== expectedId) {
          throw new Error(
            `board file "${fileName}" id mismatch: expected "${expectedId}", got "${v2Board.id}"`,
          );
        }
        toMigrate.push({ fileName, filePath, rawBytes, digest, v2Board });
        continue;
      }

      throw new Error(
        `unsupported schema version in "${fileName}": ${String(record.version)} (expected 1 or 2)`,
      );
    }

    if (dryRun || toMigrate.length === 0) {
      return {
        dataDir,
        dryRun,
        backupDir: null,
        migrated: toMigrate.map((item) => item.fileName),
        skippedV2,
      };
    }

    const backupDir = path.resolve(
      options.backupDir || path.join(dataDir, 'backups', `v1-${formatBackupTimestamp()}`),
    );
    if (isPathInside(boardsDir, backupDir)) {
      throw new Error(`backup directory "${backupDir}" must live outside "${boardsDir}"`);
    }
    await mkdir(backupDir, { recursive: true });
    for (const item of toMigrate) {
      await writeFile(path.join(backupDir, item.fileName), item.rawBytes, { flush: true });
    }

    /** @type {string[]} */
    const migrated = [];
    for (const item of toMigrate) {
      if (typeof onBeforeSwap === 'function') {
        await onBeforeSwap({ filePath: item.filePath, fileName: item.fileName });
      }
      const currentBytes = await readFile(item.filePath);
      if (sha256(currentBytes) !== item.digest) {
        throw new Error(
          `aborting migration: "${item.fileName}" changed on disk before swap (backup saved at "${backupDir}")`,
        );
      }
      const tempFile = path.join(
        boardsDir,
        `.${item.v2Board.id}.${randomBytes(4).toString('hex')}.migrate.tmp`,
      );
      const serialized = `${JSON.stringify(item.v2Board, null, 2)}\n`;
      try {
        await writeFile(tempFile, serialized, { flush: true });
        await rename(tempFile, item.filePath);
      } catch (error) {
        await rm(tempFile, { force: true }).catch(() => undefined);
        throw error;
      }
      migrated.push(item.fileName);
    }

    return {
      dataDir,
      dryRun: false,
      backupDir,
      migrated,
      skippedV2,
    };
  } finally {
    await releaseLock();
  }
}

/** @param {string[]} argv */
async function runCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'data-dir': { type: 'string' },
      'backup-dir': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
    strict: true,
  });
  const result = await migrateBoardsDirectory({
    dataDir: values['data-dir'],
    backupDir: values['backup-dir'],
    dryRun: Boolean(values['dry-run']),
  });
  console.log(JSON.stringify(result, null, 2));
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(JSON.stringify({ error: formatError(error) }, null, 2));
    process.exitCode = 1;
  });
}
