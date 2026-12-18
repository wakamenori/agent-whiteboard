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
import * as Sync from '../../src/web/board/state/sync';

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
  writeFailures = 0;
  private idCounter = 0;

  constructor(initialTitle = 'Init', initialProject = 'a') {
    this.serverBoard = createBoardDocument(
      { title: initialTitle, project: initialProject },
      '2026-12-17T00:00:00.000Z',
      'board_sim',
    );
    const opened = Sync.applyWsOpen(Sync.createSyncState());
    const started = Sync.beginRefresh(opened);
    this.state = Sync.completeRefresh(
      started.state,
      started.fetchToken ?? 0,
      this.serverBoard,
      [],
    ).state;
  }

  requestRefresh(): void {
    const started = Sync.beginRefresh(this.state);
    this.state = started.state;
    if (started.fetchToken !== undefined) {
      this.inFlightGet = { token: started.fetchToken, snapshot: this.serverBoard };
    }
  }

  deliverInFlightGet(): void {
    if (!this.inFlightGet) return;
    const g = this.inFlightGet;
    this.inFlightGet = null;
    const done = Sync.completeRefresh(this.state, g.token, g.snapshot, []);
    this.state = done.state;
    if (done.nextFetchToken !== undefined) {
      this.inFlightGet = { token: done.nextFetchToken, snapshot: this.serverBoard };
    }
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
      this.writeFailures += 1;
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
          this.state = Sync.applyWsOpen(this.state);
          this.requestRefresh();
        }
        break;
      case 'getStart':
        this.requestRefresh();
        break;
      case 'getDeliver':
        this.deliverInFlightGet();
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
      this.state = Sync.applyWsOpen(this.state);
      this.requestRefresh();
    }
    for (let guard = 0; guard < 10 && this.inFlightGet; guard++) {
      this.deliverInFlightGet();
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
    if (Sync.needsPostDrainRefresh(this.state)) {
      this.requestRefresh();
    }
    for (let guard = 0; guard < 10 && this.inFlightGet; guard++) {
      this.deliverInFlightGet();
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
        expect(sim.state.refreshPhase).toBe('idle');
        expect(sim.state.server).toEqual(sim.serverBoard);
        expect(sim.state.displayed).toEqual(sim.serverBoard);
      },
    );
    fc.assert(convergenceProperty, { seed: 1670928609, numRuns: 25 });
    fc.assert(convergenceProperty, { seed: -778838125, numRuns: 25 });
    fc.assert(convergenceProperty, { numRuns: 2000 });
  });

  it('never drops a final explicit user metadata save across arbitrary Tier-1 HTTP/WS/watcher/reset/Undo interleavings', () => {
    const explicitSaveProperty = fc.property(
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
    );
    fc.assert(explicitSaveProperty, { seed: 2, path: '774:2:1:4:6:5:4:6', endOnFailure: true });
    fc.assert(explicitSaveProperty, { seed: 2, numRuns: 1000 });
    fc.assert(explicitSaveProperty, { numRuns: 2500 });
  });

  it('reports only externally changed elements in the external notice under every fault, and every external element when nothing forced a discard', () => {
    const expectOnlyExternal = (state: Sync.SyncState) => {
      for (const id of state.external?.keys() ?? []) expect(id).toMatch(/^r_/);
      const summary = Sync.summarizeExternalChanges(state);
      expect(summary?.deleted ?? 0).toBe(0);
      for (const id of summary?.ids ?? []) expect(state.displayed?.elements[id]).toBeDefined();
    };
    const soundness = fc.property(
      fc.array(simEventArb, { minLength: 1, maxLength: 35 }),
      (events) => {
        const sim = new SyncHarness();
        for (const ev of events) {
          sim.step(ev, true);
          expectOnlyExternal(sim.state);
        }
        sim.drainToQuiescence();
        expectOnlyExternal(sim.state);
      },
    );
    fc.assert(soundness, { numRuns: 2000 });

    const resyncFree = simEventArb.filter(
      (ev) =>
        ev.kind !== 'watcherResetLowerRev' && ev.kind !== 'getStart' && ev.kind !== 'getDeliver',
    );
    let exactRuns = 0;
    const completeness = fc.property(
      fc.array(resyncFree, { minLength: 1, maxLength: 35 }),
      (events) => {
        const sim = new SyncHarness();
        for (const ev of events) sim.step(ev, false);
        sim.drainToQuiescence();
        expectOnlyExternal(sim.state);
        const external = Object.keys(sim.serverBoard.elements).filter((id) => id.startsWith('r_'));
        const reported = Sync.summarizeExternalChanges(sim.state)?.ids ?? [];
        const missed = external.filter((id) => !reported.includes(id));
        // A write failure discards the notice by design, so only failure-free runs must be complete.
        const exact = sim.writeFailures === 0;
        exactRuns += exact ? 1 : 0;
        expect(reported.filter((id) => !external.includes(id))).toEqual([]);
        expect(exact ? missed : []).toEqual([]);
      },
    );
    fc.assert(completeness, { numRuns: 1000 });
    expect(exactRuns).toBeGreaterThan(500);
  });

  it('is strictly deterministic across wall-clock time (including ID-less operations) and recovers across aborted refreshes and mid-initial-GET WS opens', async () => {
    const trace: SimEvent[] = [
      { kind: 'localRename', title: 'Alpha', project: 'c' },
      { kind: 'localSticky', slot: 1, text: 'N1' },
      { kind: 'undo' },
      { kind: 'redo' },
    ];
    const runA = new SyncHarness();
    for (const ev of trace) runA.step(ev, true);
    const idlessOps: BoardOperation[] = [
      { op: 'defineProperty', property: { name: 'Status', type: 'text' } },
      { op: 'defineLabel', label: { name: 'Urgent', color: 'red' } },
      { op: 'upsert', element: { type: 'sticky', text: 'ID-less sticky' } },
    ];
    const idlessA = Sync.enqueueCommit(runA.state, idlessOps, 'ent_idless');
    await new Promise((resolve) => setTimeout(resolve, 12));
    const runB = new SyncHarness();
    for (const ev of trace) runB.step(ev, true);
    const idlessB = Sync.enqueueCommit(runB.state, idlessOps, 'ent_idless');
    expect(runB.state).toEqual(runA.state);
    expect(idlessB).toEqual(idlessA);

    // Closed session still drains already-queued pending writes without losing saves:
    runA.drainToQuiescence();
    const queuedBeforeClose = Sync.enqueueCommit(
      runA.state,
      { title: 'Saved Before Nav' },
      'e_nav',
    );
    expect(queuedBeforeClose.ok).toBe(true);
    const closedWithPending = Sync.closeSync(
      queuedBeforeClose.ok ? queuedBeforeClose.state : runA.state,
    );
    const preparedAfterClose = Sync.prepareNextWrite(closedWithPending, 'mut_after_close');
    expect(preparedAfterClose.request).toEqual({
      mutationId: 'mut_after_close',
      change: { title: 'Saved Before Nav' },
    });

    // WS opens while initial GET is still in flight, then server restarts with zero pending writes:
    const boardV1 = createBoardDocument(
      { title: 'V1', project: 'a' },
      '2026-12-17T00:00:00.000Z',
      'board_boot',
    );
    const boardV2 = applyBoardMetaPatch(
      boardV1,
      { title: 'V2 After Restart', project: 'b' },
      '2026-12-17T00:02:00.000Z',
    );
    let st = Sync.createSyncState();
    const bootGet = Sync.beginRefresh(st);
    st = bootGet.state;
    expect(bootGet.fetchToken).toBe(0);
    expect(st.refreshPhase).toBe('busy');

    // WS opens BEFORE initial GET completes -> queues follow-up refresh
    st = Sync.applyWsOpen(st);
    const wsOpenGet = Sync.beginRefresh(st);
    st = wsOpenGet.state;
    expect(wsOpenGet.fetchToken).toBeUndefined();
    expect(st.refreshPhase).toBe('queued');

    // Initial GET completes -> immediately transitions to busy with nextFetchToken!
    const done1 = Sync.completeRefresh(st, bootGet.fetchToken ?? 0, boardV1, []);
    st = done1.state;
    expect(done1.nextFetchToken).toBeDefined();
    expect(st.refreshPhase).toBe('busy');

    // Queued GET completes -> cleanly returns refreshPhase to 'idle'!
    const done2 = Sync.completeRefresh(st, done1.nextFetchToken ?? 0, boardV1, []);
    st = done2.state;
    expect(done2.nextFetchToken).toBeUndefined();
    expect(st.refreshPhase).toBe('idle');

    // Server restarts with no pending writes, and the first reconnect GET transiently aborts!
    st = Sync.applyWsDisconnect(st);
    st = Sync.applyWsOpen(st);
    const reconnectGet = Sync.beginRefresh(st);
    st = reconnectGet.state;
    expect(reconnectGet.fetchToken).toBeDefined();
    const aborted = Sync.failRefresh(st, reconnectGet.fetchToken ?? 0);
    st = aborted.state;
    expect(aborted.nextFetchToken).toBeDefined();
    expect(aborted.retryDelayMs).toBe(250);
    expect(st.refreshPhase).toBe('busy');

    // Automatic retry GET succeeds -> converges to boardV2 and returns to 'idle'!
    const done3 = Sync.completeRefresh(st, aborted.nextFetchToken ?? 0, boardV2, []);
    expect(done3.accepted).toBe(true);
    expect(done3.state.refreshPhase).toBe('idle');
    expect(done3.state.displayed).toEqual(boardV2);

    // Stale 404 (superseded by WS board restore + queued saves) must NEVER wipe newer state or pending saves!
    st = Sync.applyWsDisconnect(done3.state);
    st = Sync.applyWsOpen(st);
    const delayed404Get = Sync.beginRefresh(st);
    st = delayed404Get.state;
    st = Sync.applyWsBoardUpdate(st, { board: boardV2 }).state;
    const s1 = Sync.enqueueCommit(st, { title: 'Save 1' }, 'e_s1');
    expect(s1.ok).toBe(true);
    if (s1.ok) st = s1.state;
    const s2 = Sync.enqueueCommit(st, { title: 'Save 2' }, 'e_s2');
    expect(s2.ok).toBe(true);
    if (s2.ok) st = s2.state;
    const stale404 = Sync.failRefresh(st, delayed404Get.fetchToken ?? 0, true);
    expect(stale404.deleted).toBeUndefined();
    expect(stale404.stale).toBe(true);
    expect(stale404.state.pending).toHaveLength(2);
    expect(stale404.state.displayed?.title).toBe('Save 2');

    // Initial 404 arriving AFTER WS open queued a post-subscribe refresh must preserve and execute the queued refresh!
    let boot404 = Sync.createSyncState();
    const initialBootGet = Sync.beginRefresh(boot404);
    boot404 = Sync.applyWsOpen(initialBootGet.state);
    boot404 = Sync.beginRefresh(boot404).state;
    expect(boot404.refreshPhase).toBe('queued');
    const afterInitial404 = Sync.failRefresh(boot404, initialBootGet.fetchToken ?? 0, true);
    expect(afterInitial404.stale).toBe(true);
    expect(afterInitial404.nextFetchToken).toBeDefined();
    expect(afterInitial404.state.refreshPhase).toBe('busy');
    const loadedOnQueuedGet = Sync.completeRefresh(
      afterInitial404.state,
      afterInitial404.nextFetchToken ?? 0,
      boardV1,
      [],
    );
    expect(loadedOnQueuedGet.accepted).toBe(true);
    expect(loadedOnQueuedGet.state.displayed).toEqual(boardV1);
    expect(loadedOnQueuedGet.state.refreshPhase).toBe('idle');

    // Authoritative 404 after restart (matching generation, zero pending writes) clears stale board and halts retries!
    st = Sync.applyWsDisconnect(done3.state);
    st = Sync.applyWsOpen(st);
    const auth404Get = Sync.beginRefresh(st);
    const deletedOnRestart = Sync.failRefresh(auth404Get.state, auth404Get.fetchToken ?? 0, true);
    expect(deletedOnRestart.deleted).toBe(true);
    expect(deletedOnRestart.nextFetchToken).toBeUndefined();
    expect(deletedOnRestart.state.displayed).toBeUndefined();
    expect(deletedOnRestart.state.refreshPhase).toBe('idle');
    expect(deletedOnRestart.state.needsResync).toBe(false);
  });
});
