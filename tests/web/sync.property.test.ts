import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  applyBoardMetaPatch,
  applyOperations,
  BoardDocumentSchema,
  createBoardDocument,
  type BoardDocument,
  type BoardOperation,
} from '../../src/shared';
import * as Sync from '../../src/web/board/sync';

type SimEvent =
  | { kind: 'localRename'; title: string; project: string }
  | { kind: 'localSticky'; slot: number; text: string }
  | { kind: 'localDeleteSticky'; slot: number }
  | { kind: 'undo' }
  | { kind: 'redo' }
  | { kind: 'remoteMeta'; title?: string; project?: string | null }
  | { kind: 'remoteSticky'; slot: number; text: string }
  | { kind: 'watcherCoalescedMeta'; project: string }
  | { kind: 'watcherResetLowerRev'; project: string; revision: number; silent: boolean }
  | { kind: 'wsStep' }
  | { kind: 'httpExecOnServer'; fail: boolean }
  | { kind: 'httpDeliverToClient' }
  | { kind: 'wsDisconnect' }
  | { kind: 'wsReconnect' }
  | { kind: 'getStart' }
  | { kind: 'getDeliver' };

const titleArb = fc.constantFrom('Init', 'Alpha', 'Beta', 'Updated');
const projectArb = fc.constantFrom('', 'a', 'b', 'c');
const nonEmptyProjectArb = fc.constantFrom('a', 'b', 'c');

const simEventArb: fc.Arbitrary<SimEvent> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('localRename' as const),
      title: titleArb,
      project: projectArb,
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('localSticky' as const),
      slot: fc.integer({ min: 1, max: 3 }),
      text: fc.constantFrom('N1', 'N2', 'Long text note'),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('localDeleteSticky' as const),
      slot: fc.integer({ min: 1, max: 3 }),
    }),
  },
  { weight: 4, arbitrary: fc.constant({ kind: 'undo' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'redo' as const }) },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('remoteMeta' as const),
      title: fc.option(titleArb, { nil: undefined }),
      project: fc.option(fc.constantFrom<string | null>('a', 'b', 'c', null), { nil: undefined }),
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('remoteSticky' as const),
      slot: fc.integer({ min: 1, max: 4 }),
      text: fc.constantFrom('Remote1', 'Remote2'),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('watcherCoalescedMeta' as const),
      project: nonEmptyProjectArb,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant('watcherResetLowerRev' as const),
      project: nonEmptyProjectArb,
      revision: fc.integer({ min: 1, max: 4 }),
      silent: fc.boolean(),
    }),
  },
  { weight: 5, arbitrary: fc.constant({ kind: 'wsStep' as const }) },
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant('httpExecOnServer' as const),
      fail: fc.constantFrom(false, false, false, true),
    }),
  },
  { weight: 4, arbitrary: fc.constant({ kind: 'httpDeliverToClient' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'wsDisconnect' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'wsReconnect' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'getStart' as const }) },
  { weight: 2, arbitrary: fc.constant({ kind: 'getDeliver' as const }) },
);

interface InFlightHttp {
  request: Sync.PreparedWrite;
  serverResult?: { board: BoardDocument; previousBoard: BoardDocument } | { failed: true };
}

class SyncHarness {
  serverBoard: BoardDocument;
  state: Sync.SyncState;
  online = true;
  wsQueue: Sync.WsBoardUpdateInput[] = [];
  inFlightHttp: InFlightHttp | null = null;
  inFlightGet: { token: number; snapshot: BoardDocument } | null = null;
  pendingWatcherBroadcast = false;
  private idCounter = 0;

  constructor(initialTitle = 'Init', initialProject = 'a') {
    this.serverBoard = createBoardDocument(
      { title: initialTitle, project: initialProject },
      '2026-12-17T00:00:00.000Z',
      'board_sim',
    );
    const base = Sync.createSyncState();
    this.state = Sync.applyRefreshState(base, base.generation, this.serverBoard, []).state;
  }

  nextId(prefix = 'id'): string {
    this.idCounter += 1;
    return `${prefix}_${this.idCounter}`;
  }

  maybePrepareHttp(): void {
    if (this.inFlightHttp) return;
    const prepared = Sync.prepareNextWrite(this.state, this.nextId('mut'));
    this.state = prepared.state;
    if (prepared.request) {
      this.inFlightHttp = { request: prepared.request };
    }
  }

  applyServerChange(
    change: Sync.Change,
    mutationId?: string,
    emitWs = true,
  ): {
    board: BoardDocument;
    previousBoard: BoardDocument;
  } {
    const previousBoard = this.serverBoard;
    const board = Array.isArray(change)
      ? applyOperations(this.serverBoard, change, '2026-12-17T00:01:00.000Z').board
      : applyBoardMetaPatch(this.serverBoard, change, '2026-12-17T00:01:00.000Z');
    this.serverBoard = board;
    this.pendingWatcherBroadcast = false;
    if (emitWs && this.online) {
      this.wsQueue.push(mutationId ? { board, mutationId, previousBoard } : { board });
    }
    return { board, previousBoard };
  }

  execInFlightOnServer(forceFail = false): void {
    if (!this.inFlightHttp || this.inFlightHttp.serverResult) return;
    if (forceFail) {
      this.inFlightHttp.serverResult = { failed: true };
      return;
    }
    try {
      this.inFlightHttp.serverResult = this.applyServerChange(
        this.inFlightHttp.request.change,
        this.inFlightHttp.request.mutationId,
        true,
      );
    } catch {
      this.inFlightHttp.serverResult = { failed: true };
    }
  }

  deliverHttpResponse(): void {
    if (!this.inFlightHttp) return;
    if (!this.inFlightHttp.serverResult) this.execInFlightOnServer(false);
    const current = this.inFlightHttp;
    this.inFlightHttp = null;
    const res = current.serverResult!;
    if ('failed' in res) {
      this.state = Sync.applyWriteFailure(this.state);
    } else {
      this.state = Sync.applyWriteSuccess(this.state, current.request.mutationId, res).state;
    }
    this.maybePrepareHttp();
  }

  step(ev: SimEvent, allowDisconnectAndErrors: boolean): void {
    switch (ev.kind) {
      case 'localRename': {
        const patch = Sync.computeRenamePatch(this.state, ev.title, ev.project);
        if (patch) {
          const out = Sync.enqueueCommit(this.state, patch, this.nextId('ent'));
          if (out.ok) this.state = out.state;
          this.maybePrepareHttp();
        }
        break;
      }
      case 'localSticky': {
        const ops: BoardOperation[] = [
          { op: 'upsert', element: { id: `s_${ev.slot}`, type: 'sticky', text: ev.text } },
        ];
        const out = Sync.enqueueCommit(this.state, ops, this.nextId('ent'));
        if (out.ok) this.state = out.state;
        this.maybePrepareHttp();
        break;
      }
      case 'localDeleteSticky': {
        const id = `s_${ev.slot}`;
        if (this.state.displayed?.elements[id]) {
          const out = Sync.enqueueCommit(this.state, [{ op: 'delete', id }], this.nextId('ent'));
          if (out.ok) this.state = out.state;
          this.maybePrepareHttp();
        }
        break;
      }
      case 'undo':
        this.state = Sync.enqueueTravel(this.state, false).state;
        this.maybePrepareHttp();
        break;
      case 'redo':
        this.state = Sync.enqueueTravel(this.state, true).state;
        this.maybePrepareHttp();
        break;
      case 'remoteMeta': {
        const patch = {
          ...(ev.title !== undefined ? { title: ev.title } : {}),
          ...(ev.project !== undefined ? { project: ev.project } : {}),
        };
        if (Object.keys(patch).length > 0) this.applyServerChange(patch, undefined, true);
        break;
      }
      case 'remoteSticky':
        this.applyServerChange(
          [{ op: 'upsert', element: { id: `r_${ev.slot}`, type: 'sticky', text: ev.text } }],
          undefined,
          true,
        );
        break;
      case 'watcherCoalescedMeta':
        this.serverBoard = applyBoardMetaPatch(
          this.serverBoard,
          { project: ev.project },
          '2026-12-17T00:01:00.000Z',
        );
        if (this.online) this.pendingWatcherBroadcast = true;
        break;
      case 'watcherResetLowerRev': {
        this.serverBoard = {
          ...this.serverBoard,
          project: ev.project,
          revision: ev.revision,
        };
        if (this.online) {
          if (ev.silent) this.pendingWatcherBroadcast = true;
          else {
            this.pendingWatcherBroadcast = false;
            this.wsQueue.push({ board: this.serverBoard });
          }
        }
        break;
      }
      case 'wsStep': {
        const nextFrame = this.wsQueue.shift();
        if (nextFrame && this.online) {
          this.state = Sync.applyWsBoardUpdate(this.state, nextFrame).state;
        }
        break;
      }
      case 'httpExecOnServer':
        this.execInFlightOnServer(allowDisconnectAndErrors && ev.fail);
        break;
      case 'httpDeliverToClient':
        this.deliverHttpResponse();
        break;
      case 'wsDisconnect':
        if (allowDisconnectAndErrors && this.online) {
          this.online = false;
          this.wsQueue = [];
          this.pendingWatcherBroadcast = false;
          this.state = Sync.applyWsDisconnect(this.state);
        }
        break;
      case 'wsReconnect':
        if (!this.online) {
          this.online = true;
          this.inFlightGet = { token: this.state.generation, snapshot: this.serverBoard };
        }
        break;
      case 'getStart':
        if (!this.inFlightGet) {
          this.inFlightGet = { token: this.state.generation, snapshot: this.serverBoard };
        }
        break;
      case 'getDeliver':
        if (this.inFlightGet) {
          const g = this.inFlightGet;
          this.inFlightGet = null;
          this.state = Sync.applyRefreshState(this.state, g.token, g.snapshot, []).state;
        }
        break;
    }
  }

  drainToQuiescence(): void {
    if (this.online && this.pendingWatcherBroadcast) {
      this.pendingWatcherBroadcast = false;
      this.wsQueue.push({ board: this.serverBoard });
    }
    if (!this.online) {
      this.online = true;
      this.inFlightGet = { token: this.state.generation, snapshot: this.serverBoard };
    }
    if (this.inFlightGet) {
      const g = this.inFlightGet;
      this.inFlightGet = null;
      this.state = Sync.applyRefreshState(this.state, g.token, g.snapshot, []).state;
    }
    for (
      let guard = 0;
      guard < 100 && (this.inFlightHttp || this.state.pending.length > 0);
      guard++
    ) {
      this.maybePrepareHttp();
      if (this.inFlightHttp) this.deliverHttpResponse();
    }
    while (this.wsQueue.length > 0) {
      const frame = this.wsQueue.shift()!;
      this.state = Sync.applyWsBoardUpdate(this.state, frame).state;
    }
    if (Sync.needsPostDrainRefresh(this.state, this.online)) {
      const token = this.state.generation;
      this.state = Sync.applyRefreshState(this.state, token, this.serverBoard, []).state;
    }
  }
}

describe('pure sync state machine model checking (fast-check)', () => {
  it('converges to authoritative server state across arbitrary disconnects, write failures, lower-revision resets, and out-of-order frames', () => {
    const convergenceProperty = fc.property(
      fc.array(simEventArb, { minLength: 1, maxLength: 35 }),
      (events) => {
        const sim = new SyncHarness();
        for (const ev of events) {
          sim.step(ev, true);
          expect(BoardDocumentSchema.parse(sim.state.displayed)).toEqual(sim.state.displayed);
        }
        sim.drainToQuiescence();
        expect(sim.state.pending).toEqual([]);
        expect(sim.state.server).toEqual(sim.serverBoard);
        expect(sim.state.displayed).toEqual(sim.serverBoard);
      },
    );
    fc.assert(convergenceProperty, { seed: 1670928609, numRuns: 25 });
    fc.assert(convergenceProperty, { seed: -778838125, numRuns: 25 });
    fc.assert(convergenceProperty, { numRuns: 800 });
  });

  it('never drops a final explicit user metadata save across arbitrary Tier-1 HTTP/WS/watcher/reset/Undo interleavings', () => {
    fc.assert(
      fc.property(
        fc.array(simEventArb, { minLength: 1, maxLength: 25 }),
        fc.constantFrom('Final Alpha', 'Init', 'Saved Title'),
        fc.constantFrom('', 'a', 'b', 'c'),
        (events, targetTitle, targetProject) => {
          const sim = new SyncHarness();
          for (const ev of events) {
            sim.step(ev, false);
          }
          // Deliver already-emitted WS frames (while keeping any in-flight HTTP response held!)
          // before the user inspects the screen and submits BoardForm.
          while (sim.wsQueue.length > 0) {
            const frame = sim.wsQueue.shift()!;
            sim.state = Sync.applyWsBoardUpdate(sim.state, frame).state;
          }
          if (sim.pendingWatcherBroadcast) {
            sim.pendingWatcherBroadcast = false;
            sim.state = Sync.applyWsBoardUpdate(sim.state, { board: sim.serverBoard }).state;
          }
          const patch = Sync.computeRenamePatch(sim.state, targetTitle, targetProject);
          const out = patch ? Sync.enqueueCommit(sim.state, patch, sim.nextId('ent_final')) : null;
          expect(out?.ok ?? true).toBe(true);
          if (out?.ok) {
            sim.state = out.state;
            sim.maybePrepareHttp();
          }
          sim.drainToQuiescence();
          expect(sim.serverBoard.title).toBe(targetTitle);
          expect(sim.serverBoard.project ?? '').toBe(targetProject);
          expect(sim.state.displayed).toEqual(sim.serverBoard);
        },
      ),
      { numRuns: 800 },
    );
  });
});
