# A2: Engine on one node

> **Status: draft for David's approval.** Choices not already fixed by DR-001 to DR-004 or the A1 spec are marked **(proposed)** and listed again under "Open questions".

## Goal

Turn A1's engine core into a running ledger node: one shard that owns every account, takes client commands as messages, answers them, fires its own expiry timers, and survives crashes by replaying its log. A2 adds the remaining week 1 to 2 commands, `Transfer` and `ChangeLimits`, and makes the two timestamps and exactly-once hold across crashes.

A2 is hand-written core code (David). It is done when 1,000 simulator seeds pass with crashes and Cristi's property tests pass. After that, the simulator swaps its reference ledger for the real engine and storage (the ROADMAP's swap point), and A3 and A5 build on it.

## Issue

[#9](https://github.com/Glass-Vault/bank/issues/9). Blocked by #8 (A1). Until B2 lands it runs on the storage fake (B1). Part of the week 1 specs, #5 (D0.5). Unblocks #10 (A3), the reference ledger swap in the simulator, and A5.

## Scope

**In A2:**

- `Transfer` between two accounts on this shard, and `ChangeLimits`.
- The node: `onStart`, `onMessage` and `onTimer` (DR-002), over the `Clock` and `Network` ports and the `Storage` interface.
- The client protocol: command messages, reply messages and a read-only status query.
- Crash recovery: `beginIncarnation`, `rebuild` and the recovery effects (DR-001 "Recovery").
- The two timestamps on every group, kept through retries and crashes.

**Not in A2:** sharding, cross-shard transfers and sagas (A5); stand-in (A9); tolerance above the hold and the `:tolerance` receivable (A7); network faults (C7, though A2 must already be correct under them, see "Acceptance tests"); a staff correction command (see "Open questions").

## API

### Commands added to A1's engine

| Command | Accepted when | Group under `K` | Event |
| --- | --- | --- | --- |
| `Transfer(from, to, amount)` | `from` and `to` exist; `available(from) − amount ≥ −overdraftLimit(from)` | debit `from`, credit `to`, both `amount` | `ledger.transfer.committed` |
| `ChangeLimits(account, overdraftLimit)` | `account` exists; no `:tolerance` or `:standin` debt; the new floor is not above the current available balance **(proposed)** | no entries | `ledger.account.limits-changed` |

Rejections, all recorded under `K` as `ledger.command.rejected`:

| Reason | When |
| --- | --- |
| `UNKNOWN_ACCOUNT` | `from`, `to` or `account` doesn't exist |
| `INSUFFICIENT_FUNDS` | the transfer would take `from` below `−overdraftLimit` |
| `DEBT_OUTSTANDING` | `ChangeLimits` while a receivable is not zero (DR-004 placeholder; it can't happen before A7 or A9, but the check is written now) |
| `LIMIT_BELOW_BALANCE` **(proposed, new code)** | `ChangeLimits` would put the floor above the current available balance. Without it, lowering the limit of an overdrawn account would break invariant 3 at once. |

- In A2, `to` must be a customer account or a `bank:` account **(proposed)**. Payments out to `ext:` accounts belong to the clearing work later. `Deposit` (A1) remains the only way money comes in from `ext:`.
- A same-shard transfer answers `Accepted(sequence, Completed)`. `Pending` first appears with A5.

### The node (proposed)

```java
public final class EngineNode implements Node {          // Node: the handler interface from D0.2 (DR-002)
    public EngineNode(NodeId id, Storage storage, Clock clock, Network network, EngineConfig config);

    public void onStart();                                 // recovery
    public void onMessage(NodeId from, Message message);
    public void onTimer(String key);
}
```

- **`onStart`:** `storage.beginIncarnation()`, then `engine.rebuild()`, then perform `engine.recoveryEffects()`. It handles nothing else until this is done.
- **`onMessage`:**
  - `CommandRequest(command)`: `engine.handle(command, clock.now())`, perform the effects, then `network.send(from, CommandReply(command.key(), result, group))`, where `group` is the committed group under the key (empty only for `IDEMPOTENCY_CONFLICT`).
  - `StatusQuery(key)`: answer from `storage.find(key)` and `storage.find(key + "/outcome")` alone, as `StatusReply(key, group, outcome)`; both are empty when nothing is recorded. A status query never writes and never decides. It backs the API's `GET .../transfers/{id}` (D0.3), which builds the transfer from the recorded groups (A3).
  - Anything else: ignored and logged.
- **`onTimer(key)`:** for `expire/<r>`, `engine.expire(r, clock.now())`, then perform the effects. Unknown keys are ignored.
- **Performing effects:** `SetTimer(key, at)` becomes `clock.setTimer(key, max(0, at − clock.now()))`; `CancelTimer(key)` becomes `clock.cancelTimer(key)`. Effects are performed in the order the engine returns them.
- **Messages** (`CommandRequest`, `CommandReply`, `StatusQuery`, `StatusReply`) are immutable records in `contracts`, added in D0.2 **(proposed)**. Replies are matched to requests by the key, so no extra request ID is needed. Replies carry the committed groups, not only the result, so callers can build resources from what was recorded (A3). A3 adds one more read pair, `BalancesQuery` and `BalancesReply`.
- Every handler runs to the end without waiting for another node (DR-002). The only synchronous call is to `Storage`.

### Two timestamps

- **Event time** is the command's, set at the ingress. Every group the command writes carries it. Expiry carries its deadline (A1).
- **Recorded time** is stamped by storage at commit (DR-001). The engine never sets it.
- **A retry keeps the first event time.** The pipeline answers it from `find`, so the retry's own event time is never written (DR-001 ignores event time when comparing).
- **Corrections are new groups, never edits.** The engine has no update or delete path, and `Storage` has none either.

### Crashes

Everything outside storage is lost on a crash: reservations, account limits and timers. `onStart` rebuilds them from the log through A1's single `apply` path, then re-arms the expiry timers. A command whose append was cut off by the crash is settled by the client's retry: `find` shows whether it committed, and the client gets the real outcome either way (DR-003, unknown outcomes).

## Events

| Type | Payload (`schemaVersion` 1) |
| --- | --- |
| `ledger.transfer.committed` | `command`, `from`, `to`, `amount` (the same type as `Deposit`) |
| `ledger.account.limits-changed` | `command`, `previousLimit`, `overdraftLimit` |
| `ledger.command.rejected` | `command` (with its `type`), `reason` |

## Invariants touched

| # | How A2 keeps it |
| --- | --- |
| 1 Balanced books | Every group balances; storage also checks. |
| 2 Exactly once | The pipeline answers retries from the log. Duplicate and reordered `CommandRequest` messages are retries. A retry after a crash finds the committed group. |
| 3 No overdraft | `Transfer` and `Reserve` check the floor. `ChangeLimits` can never move the floor above the available balance or under a debt. |
| 5 Append-only history | The node's state after a restart comes only from replaying the log through `apply`. |
| 6 Every reservation ends once | Kept from A1, now also across crashes: timers are re-armed from the log, and expiry has one step key. |

## Acceptance tests

Written for someone other than David to implement.

**Unit tests, with fake ports driven by hand:**

1. A transfer within the balance moves exactly `amount`; another that would cross the floor answers `INSUFFICIENT_FUNDS` and writes an empty group.
2. A transfer to an unknown account: `UNKNOWN_ACCOUNT`.
3. `ChangeLimits` raising the limit: accepted. Lowering it below the current overdraft: `LIMIT_BELOW_BALANCE`. Lowering it to exactly the current available balance: accepted.
4. The same `CommandRequest` delivered twice: two identical replies, one group.
5. A retry with a later event time: answered from the log, and the committed group keeps the first event time.
6. `StatusQuery` for an unknown key: both groups empty. After the command commits: the recorded group. A status query never writes.
7. `onTimer` for an expired reservation writes the expiry; for an unknown key it does nothing.

**Crash tests, with the storage fake shared across the crash:**

8. Crash after a `Reserve` commits, restart: the reservation is back, and its timer fires at the original deadline.
9. Crash with a deadline passed during the downtime: on restart the expiry is written at once, with event time = the deadline.
10. Crash right after an append, before the reply is sent: the client's retry gets `Accepted` with the original sequence, and nothing is written twice.
11. Engine state after a restart equals the state of an engine that never crashed, for the same log.

**Done-when:**

- **C3 (Cristi):** 1,000 simulator seeds with crashes and restarts are green for invariants 1, 2, 3, 5 and 6, with clients that retry with the same key. The same seed twice gives the same trace.
- **C4 (Cristi):** the property tests from A1, extended with `Transfer` and `ChangeLimits`, pass against the reference ledger.
- **Architecture:** `engine` has no Spring, threads, system time or I/O; the existing `ArchitectureTest` enforces it.
- **Ahead of C7:** the node is already correct when messages are duplicated, delayed or reordered, because every reply is computed from the log. When C7 adds network faults, A2 needs no changes.

## Open questions

For David:

1. **`LIMIT_BELOW_BALANCE`:** a new reason code for lowering a limit under the current overdraft, added to DR-004's list. The alternative is to accept it and let invariant 3 tolerate an account that is "frozen below its floor", which complicates the checker.
2. **Transfers to `ext:` accounts** are out of A2; they come with clearing.
3. **Node and message types:** `EngineNode`, plus four message records in `contracts` (D0.2). The `Node` handler interface itself comes from D0.2 too.
4. **Corrections:** the issue says corrections are new entries. A2 guarantees that structurally (no edit path exists). A staff `Correct` command, needed to demo time travel (B8), is proposed for later, with Radu, rather than for A2.

For the others:

5. **(D0.2, David and Radu)** The four message records and the `Node` interface go into `contracts`.
6. **(Cristi, C3)** The simulator's clients need to retry with the same key after a timeout or a lost reply, and use `StatusQuery` to settle unknown outcomes.
