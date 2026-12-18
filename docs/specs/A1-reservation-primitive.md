# A1: Reservation primitive

> **Status: draft for David's approval.** Choices not already fixed by DR-001 to DR-004 are marked **(proposed)** and listed again under "Open questions".

## Goal

The engine's one primitive for money that is set aside and later moved or given back: reserve, capture (partial, multiple, final), release and expire, each written as a balanced entry group into the account's `:reserved` sub-account (design decision 2). Card holds (A7), payments held for review (C13), step-up approval (A10) and outgoing payments in transit all build on it, so one set of invariants covers them all.

A1 is hand-written core code (David). It runs against the in-memory storage fake (B1) until the storage core (B2) lands, and it is done when Cristi's property tests against the reference ledger (C4) pass.

## Issue

[#8](https://github.com/Glass-Vault/bank/issues/8). Blocked by #2 (D0.2, the `contracts` types) and #6 (B1, the storage fake). Part of the week 1 specs, #5 (D0.5). Unblocks #9 (A2), and later A7, A10 and C13.

## Scope

**In A1 (proposed):**

- The commands `Reserve`, `Capture` and `Release`, and expiry.
- The minimum account support needed to exercise them: `OpenAccount` (with its overdraft limit) and `Deposit` (from an `ext:` account).
- The command pipeline that every later command reuses: look up the key, decide, append, apply (DR-001, DR-004 "Retries and reused keys").
- The engine's in-memory state and its single `apply` path (DR-001 "One apply path"), including rebuilding that state from the log.
- The no-overdraft check, as it applies to `Reserve`.

**Not in A1:**

- `Transfer` and `ChangeLimits` (A2).
- The node: `onStart`, `onMessage` and `onTimer` handlers over the `Clock` and `Network` ports, crash and restart in the simulator (A2). A1's engine core is called directly by tests and, from A2 on, by the node.
- Tolerance above the hold, the `:tolerance` receivable, incremental authorizations and refunds (A7). Stand-in (A9). Repayment first (A7, A9).
- Cross-shard payees (A10).

## API

### Shape (proposed)

The engine core is a plain Java class in `engine`, with no ports of its own. It reads and writes only through `Storage` (DR-001), and returns the side effects it wants instead of performing them, so it can be tested without a clock, a network or a simulator.

```java
public final class Engine {
    public Engine(Storage storage, EngineConfig config);

    /** Look up the key, decide, append, apply. `now` is the shard clock's time, passed in by the caller. */
    public Decision handle(Command command, long now);

    /** Called when the expiry timer for `reservation` fires. A no-op if it is no longer open. */
    public Decision expire(CorrelationId reservation, long now);

    /** Rebuilds all in-memory state by applying every committed group in log order. */
    public void rebuild();

    /** The effects implied by the current state, for after a rebuild: one SetTimer per open reservation. */
    public List<Effect> recoveryEffects();
}

public record Decision(CommandResult reply, List<Effect> effects) {}

public sealed interface Effect {
    record SetTimer(String key, long atMillis) implements Effect {}
    record CancelTimer(String key) implements Effect {}
}
```

- `apply(CommittedGroup)` is private. `handle`, `expire` and `rebuild` are its only callers, so live running and recovery use the same code (DR-001). `apply` only updates in-memory state; effects are computed separately from the state.
- `CommandResult`, `Outcome` and the reason codes are DR-004's. Every command in A1 answers `Accepted(sequence, Completed)` or `Rejected(reason)`.
- Timer keys are `expire/<reservation id>` **(proposed)**. The node (A2) turns `atMillis` into a delay with its `Clock`.
- Balances are never cached in the engine: it calls `storage.balanceAt(account, storage.latestSequence())` when it needs one (DR-001 makes that call cheap). The engine keeps only what storage cannot tell it: which accounts exist, their overdraft limits, and the reservations.

### The command pipeline

For every command:

1. **Look up the key.** `storage.find(command.key())`.
   - Found, and the command's canonical encoding equals the recorded `command` object: return the recorded answer (`Accepted` with the recorded sequence, or the recorded `Rejected`). Nothing is written. The outcome is never recomputed, because the state may have changed since.
   - Found with a different encoding: return `Rejected(IDEMPOTENCY_CONFLICT)`. Nothing is written or recorded (DR-004).
2. **Lazy expiry (proposed).** If the command refers to an open reservation whose deadline is `≤ now`, write that reservation's expiry first (see "Expiry"), then continue.
3. **Decide** from the in-memory state and current balances: build either the entry group the command calls for, or an empty group with a `ledger.command.rejected` event.
4. **Append** the group. `Conflict` here means an engine bug (step 1 should have caught it): throw `IllegalStateException`.
5. **Apply** the committed group, then compute its effects.

### Accounts

| Command | Accepted when | Group under `K` | Event |
| --- | --- | --- | --- |
| `OpenAccount(account, overdraftLimit)` | `account` doesn't exist yet | no entries | `ledger.account.opened` |
| `Deposit(account, source, amount)` | `account` exists | debit `source` (an `ext:` account), credit `account` | `ledger.transfer.committed` |

Rejections: `ACCOUNT_EXISTS` for `OpenAccount`, `UNKNOWN_ACCOUNT` for `Deposit`. `ext:` and `bank:` accounts always exist and are never opened. Constructors (D0.2) already reject a non-customer `account`, a non-`ext:` `source`, a negative `overdraftLimit` and an amount `≤ 0`.

### Reservations

A reservation's ID is its `Reserve` command's scoped key (DR-004). The engine keeps, per reservation: `account`, `payee`, `authorized`, `captured`, `deadline`, `toleranceProfile` and `state`. `remaining = authorized − captured`.

| Command | Accepted when | Group under `K` (correlation = the reservation ID) | State after | Event |
| --- | --- | --- | --- | --- |
| `Reserve(account, payee, amount, ttlMillis, profile)` | `account` exists; `payee` exists (or is `bank:`/`ext:`); `available − amount ≥ −overdraftLimit` | debit `account`, credit `account:reserved`, both `amount` | `OPEN`, `deadline = recordedTime + ttlMillis` | `ledger.reservation.opened` |
| `Capture(r, amount, isFinal = false)` | `r` is `OPEN`; `amount ≤ remaining` | debit `:reserved`, credit `payee`, both `amount` | `OPEN`, `captured += amount` | `ledger.reservation.captured` |
| `Capture(r, amount, isFinal = true)`, `amount = remaining` | as above | debit `:reserved` `amount`, credit `payee` `amount` | `SETTLED` | `ledger.reservation.settled` |
| `Capture(r, amount, isFinal = true)`, `amount < remaining` | as above | debit `:reserved` `remaining`; credit `payee` `amount`; credit `account` `remaining − amount` | `PARTLY_SETTLED` | `ledger.reservation.partly-settled` |
| `Release(r)`, no earlier captures | `r` is `OPEN` | debit `:reserved`, credit `account`, both `remaining` | `RELEASED` | `ledger.reservation.released` |
| `Release(r)` after captures, `remaining > 0` **(proposed)** | `r` is `OPEN` | debit `:reserved`, credit `account`, both `remaining` | `PARTLY_SETTLED` | `ledger.reservation.partly-settled` |
| `Release(r)` after captures, `remaining = 0` **(proposed)** | `r` is `OPEN` | no entries | `SETTLED` | `ledger.reservation.settled` |

Rejections, all recorded under `K` as `ledger.command.rejected`:

| Reason | When |
| --- | --- |
| `UNKNOWN_ACCOUNT` | `Reserve` on an account, or to a customer payee, that doesn't exist |
| `INSUFFICIENT_FUNDS` | `Reserve` would take the available balance below `−overdraftLimit` |
| `UNKNOWN_RESERVATION` | `Capture` or `Release` of an ID with no `Reserve` committed on this shard |
| `RESERVATION_CLOSED` | `Capture` or `Release` of a reservation in any end state, including one just expired lazily (pipeline step 2) |
| `ABOVE_TOLERANCE` | `Capture` with `amount > remaining`. **In A1 every tolerance profile allows 0 above the hold (proposed);** A7 adds the profile table and the shortfall rule from DR-003 |

Notes:

- A non-final capture may take `remaining` to 0. The reservation stays `OPEN` until a final capture, a release or expiry ends it. A final capture of 0 is impossible (constructors reject `amount ≤ 0`), so a fully captured reservation is ended by `Release` (an empty group) or by expiry.
- `payee` must not equal `account`, and must be on this shard or a `bank:`/`ext:` account (DR-004, weeks 1 to 2). In A1 there is one shard, so any existing account qualifies.
- Available balance is `balanceAt(account)`; booked balance is that plus `balanceAt(account:reserved)` (DR-001).

### Expiry

- When `ledger.reservation.opened` commits, the effects include `SetTimer(expire/<r>, deadline)`, with `deadline = recordedTime + ttlMillis` on this shard's clock (DR-004).
- Every end state cancels it: `CancelTimer(expire/<r>)`.
- **A reservation is open while `now < deadline`, and expired from `now ≥ deadline` (proposed).** The deadline itself already counts as expired.
- `expire(r, now)`: if `r` is `OPEN` and `now ≥ deadline`, write a group under `<reserve key>/expire` with event time `deadline` (DR-004): debit `:reserved`, credit `account`, both `remaining` (no entries if `remaining` is 0), event `ledger.reservation.expired`. Earlier captures stay booked. Otherwise do nothing and write nothing.
- Expiry is written either by the timer or lazily by a command that touches the reservation (pipeline step 2), whichever comes first. Both use `<reserve key>/expire`, so storage guarantees it is written once.
- After `rebuild`, `recoveryEffects()` returns one `SetTimer` per open reservation, in reservation ID order. A deadline that passed during a crash gives a timer due at once.

## Events

Payloads follow DR-004: canonical JSON, a `command` object, no absolute times, amounts in minor units. Proposed fields, all `schemaVersion` 1:

| Type | Payload |
| --- | --- |
| `ledger.account.opened` | `command` |
| `ledger.transfer.committed` (deposit) | `command`, `from`, `to`, `amount` |
| `ledger.reservation.opened` | `command`, `account`, `payee`, `amount`, `ttlMillis`, `toleranceProfile` (omitted when `NONE`) |
| `ledger.reservation.captured` | `command`, `amount`, `capturedTotal`, `remaining` |
| `ledger.reservation.settled` | `command`, `amount` (0 for a release), `capturedTotal` |
| `ledger.reservation.partly-settled` | `command`, `amount` (0 for a release), `capturedTotal`, `released` |
| `ledger.reservation.released` | `command`, `released` |
| `ledger.reservation.expired` | `reservation`, `capturedTotal`, `released` |
| `ledger.command.rejected` | `command` (with its `type`), `reason` |

`apply` rebuilds the engine's state from these payloads, so D0.2 needs a decoder next to each event's `toJson()` (see "Open questions").

## Invariants touched

| # | How A1 keeps it |
| --- | --- |
| 1 Balanced books | Every group the engine builds balances; storage also rejects an unbalanced one (DR-001). |
| 2 Exactly once | The pipeline answers a retry from the log and never recomputes it; a reused key with a different command is refused and not written. Expiry has its own step key, so it is written once whichever path writes it. |
| 3 No overdraft | `Reserve` checks `available − amount ≥ −overdraftLimit`. Captures and releases move money out of `:reserved`, so they never lower the available balance. |
| 5 Append-only history | All state comes from `apply` over the log; `rebuild` uses the same `apply`. |
| 6 Every reservation ends once | One state per reservation, end states are final, and each command checks `OPEN` first. `:reserved` equals the sum of `remaining` over open reservations after every group. |

## Acceptance tests

Written so that someone other than David (Cristi, per the rotation) can implement them. All run against the storage fake with a hand-driven `now`.

**Unit tests, one per row or rule:**

1. `OpenAccount` twice: the second answers `ACCOUNT_EXISTS` and writes an empty group.
2. `Deposit` to an unknown account: `UNKNOWN_ACCOUNT`, empty group, balances unchanged.
3. `Reserve` within the balance: entries, `OPEN`, available down and booked unchanged, a `SetTimer` at `recordedTime + ttlMillis`.
4. `Reserve` exactly to the floor with an overdraft limit: accepted. One minor unit more: `INSUFFICIENT_FUNDS`.
5. Two non-final captures, then a final capture of the rest: `SETTLED`, and `:reserved` is back to 0.
6. A final capture below `remaining`: `PARTLY_SETTLED`, the exact three entries, and the rest back in available.
7. A capture above `remaining`: `ABOVE_TOLERANCE`, nothing moved.
8. **Double settle:** a second final capture answers `RESERVATION_CLOSED`.
9. **Settle after release:** a final capture after `Release` answers `RESERVATION_CLOSED`.
10. `Release` with no captures: `RELEASED`. `Release` after a partial capture: `PARTLY_SETTLED`. `Release` after non-final captures of everything: `SETTLED` with an empty group.
11. **Expiry at the exact deadline:** a capture at `now = deadline − 1` is accepted; at `now = deadline` the reservation is expired first (group under `<reserve key>/expire`, event time = deadline) and the capture answers `RESERVATION_CLOSED`.
12. The timer fires after the reservation was released: no group is written and no effect is returned.
13. Lazy expiry and the timer both reach the same reservation: exactly one expiry group exists.
14. **Retry after the state changed:** a `Reserve` accepted earlier is retried after the account was emptied; it answers the original `Accepted` with the same sequence, and nothing new is written.
15. **Reused key:** the same key with a different amount answers `IDEMPOTENCY_CONFLICT`, nothing is written, and the original stays unchanged.
16. `Capture` of an ID that was never reserved: `UNKNOWN_RESERVATION`.

**Recovery tests:**

17. Run a mixed sequence on engine A, then build engine B over the same storage and call `rebuild()`: B's reservations equal A's, and B's `recoveryEffects()` equal one `SetTimer` per open reservation with the original deadlines.
18. A deadline that passed before the rebuild: its `SetTimer` is due immediately, and firing it writes the expiry.

**After every command in every test:** each group balances, and each account's `:reserved` equals the sum of `remaining` over its open reservations.

**Done-when (C4, Cristi):** jqwik property tests generate random sequences of `OpenAccount`, `Deposit`, `Reserve`, `Capture`, `Release`, retries of earlier commands and time advances, run them against this engine and the reference ledger (DR-003), and compare every answer and every balance.

**Determinism:** no `HashMap` or `HashSet` is iterated where the order reaches an effect, an entry or a reply (DR-002). Reservations are kept in a `TreeMap` by ID, or iterated in sorted order.

## Open questions

For David to decide before this spec is approved:

1. **Scope:** `OpenAccount` and `Deposit` are in A1 so its commands can be tested; `Transfer`, `ChangeLimits` and the node handlers stay in A2.
2. **API shape:** a port-free `Engine` that returns `Decision(reply, effects)`, with the node in A2 performing the effects.
3. **Release after captures** ends as `PARTLY_SETTLED`, or `SETTLED` if everything was already captured. DR-003 defines `RELEASED` as "no capture" and doesn't say what a release after captures is. Cristi needs to confirm it for the checker and the reference ledger.
4. **Deadline rule:** open while `now < deadline`, expired at the deadline itself, and written lazily by a command if the timer hasn't fired yet.
5. **Tolerance in A1:** every profile allows 0 above the hold until A7.
6. **Timer keys:** `expire/<reservation id>`.

For the others:

7. **(D0.2, David and Radu)** Each event record in `contracts` needs a decoder (`fromJson`) next to `toJson()`, written by hand with the same rules, so `apply` can rebuild state from the log.
8. **(Cristi, C4)** The reference ledger takes time as an argument (DR-003). The property tests need the same deadline rule as item 4 so the two models agree at the boundary.
