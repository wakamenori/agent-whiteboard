# Engineering Principles

## 1. Core Objectives

- **Verification**: Run `pnpm check` from the repository root before reporting a change complete. It formats files locally and checks formatting in CI. Name new checks `check:*` to run them automatically in declaration order. Review similarity findings and consolidate only code that owns the same decision.
- **Locality of Change**: Every decision has a single owning module; changing a specification maps uniquely to its owner.
- **Locality of Verification**: Structural, authority, and invariant boundaries isolate unmodified modules; review requires checking only new decisions, new couplings, and weakened guarantees.
- **Mechanical Enforcement**: Shortcuts, boundary leaks, type escapes, rule suppressions, and skipped checks fail deterministically in `pnpm check`.

## 2. Irreversibility Hierarchy

- **Layer A — Irreversible**: Data persistence, cross-process exclusivity, and trust-boundary validation. Guarantee atomic writes, strict single-owner exclusivity, and zero data loss under all faults.
- **Layer B — Semi-Irreversible**: Persisted schemas, wire contracts, CLI interfaces, and module dependency directions. Keep minimal, backward-compatible, and free of internal UI or transient state concerns.
- **Layer C — Reversible**: Presentation and local interaction ergonomics. Apply the [UX principles](docs/ux-principles.md) when designing, implementing, and reviewing interactions. Optimize clarity and responsiveness within module boundaries without leaking complexity into Layer B or Layer A.

## 3. System and Fault Model

- **Tier 1 — Normal Concurrency**: A single local user operating alongside concurrent local CLI automation and external file-sync updates under arbitrary asynchronous delivery order. Preserve user intent, optimistic responsiveness, and non-destructive history seamlessly.
- **Tier 2 — Discontinuity and Multi-Faults**: Transport disconnects or overlapping external resets during in-flight operations. Guarantee Layer A integrity and eventual convergence to authoritative server state; use fail-safe resynchronization rather than stateful protocol expansion.
- **Tier 3 — Out of Scope**: Selective long-lived loopback partitions and multi-human real-time collaborative editing. Never add state, branches, or wire contracts for Tier 3 scenarios.

## 4. Complexity and Trade-off Rules

- **Functional Core, Imperative Shell**: Express domain transitions, synchronization state machines, and history merging as synchronous, deterministic pure functions; restrict I/O modules to thin effect executors with minimal mutable handles.
- **Resync Over Protocol Bloat**: When handling rare concurrency anomalies, prefer fail-safe resynchronization to authoritative state over adding flags, headers, caches, or message types unless Tier 1 requires them.
- **No Upward Cost Transfer**: Never expand Layer B contracts to mask transient Layer C edge cases.
- **Subtractive Evolution**: When introducing a more exact mechanism, delete the heuristic or state it supersedes in the same change; maintain one representation of truth.
- **Review Blocker Scope**: Treat a finding as blocking only when it violates Layer A integrity, breaks eventual convergence, degrades Tier 1 concurrency, or breaches a mechanical gate.
