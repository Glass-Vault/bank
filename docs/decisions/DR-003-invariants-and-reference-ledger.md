# DR-003: Invariants and reference ledger API

- **Status:** Proposed
- **Date:** 2026-12-05

## Context

The invariants are the definition of "the money is right". They judge everyone's work, so Cristi owns the list and the reference ledger, and all three agree on them. The simulator checks the invariants after every step; on the real deployment, the live invariant panel checks them on consistent snapshots (design decision 3). Two behaviours that look like bugs are explicit rules instead: a bounded stand-in overdraft, booked as money the customer owes the bank (design decision 5), and a capture slightly above the hold within a tolerance rule.

The reference ledger is an independent, simple model of correct behaviour. Until the real engine and storage are merged (A2 with B2), the simulator drives it in their place. Afterwards, property tests (C4) compare any engine with it, and those tests are the done-when check for A1 and A2.

The twelve invariants, as in the plan:

1. **Balanced books:** total debits equal total credits, counting transit and reserved sub-accounts.
2. **Exactly once:** a write with a given idempotency key is applied at most once.
3. **No overdraft:** no available balance goes below its limit, except a stand-in overdraft within its explicit bound, booked as money owed.
4. **Every transfer resolves:** each cross-shard transfer ends committed on both sides or cancelled on both, once faults stop.
5. **Append-only history:** replaying the log rebuilds exactly the current balances.
6. **Every reservation ends once:** settled, partly settled, released or expired, never two of these; a settlement above the reserved amount only within the tolerance rule.
7. **Consistent snapshots:** a snapshot never shows money missing or doubled in transit.
8. **Read models catch up:** once events stop, history matches the ledger exactly.
9. **Both time-travel views are honest:** each equals replaying the log up to that moment, by event time or by recorded time.
10. **Liabilities proof holds:** the published root's total equals customer liabilities in the same snapshot, and every inclusion proof verifies.
11. **Untampered audit:** the hash chain verifies from the first entry to the published head.
12. **Replays agree:** a recorded chaos session replayed in the simulator ends in the same state as the live run, with every invariant green throughout.

Dependencies: C2 builds the checker and the reference ledger, invariants 1 to 6 first; D0.4 (#4) is the reference ledger API skeleton; C3 runs the checker after every step. Other steps are done when an invariant is green: A7 (6), A9 (3), B5 (7), B7 (8), B8 (9), B9 (10), C12 (11), C10 (12). The record builds on DR-001 (entries, reservations, sequence numbers, the two timestamps) and DR-004 (command types, idempotency keys).

## Decision

### When invariants are checked

The baseline is the plan's: **every invariant is checked after every step.** There are only two exceptions, and each check in the table below says which applies:

- **At quiescence:** checks that are false by design while faults are active (a transfer cannot resolve during a partition).
- **At intervals:** full recomputations that would make long runs too slow if done every step (after every restart, every 1,000 steps and at the end of the run). Each has a cheap incremental version that does run every step.

Definitions:

- **One step** is one event processed by the scheduler: delivering a message (client commands included) to a node, firing a timer, crashing or restarting a node, or starting or healing a fault. Because the simulator is single-threaded, every step boundary is a consistent cut across all shards.
- **Quiescence:** the workload stops sending new commands (clients keep retrying commands already sent), every crashed node is restarted, every partition is healed and no more faults are scheduled. The run then continues until no messages are in flight and no timers are due, or until a grace period derived from configuration has passed (the longest saga retry budget plus the reservation expiry interval, plus a margin). Being still busy after the grace period fails invariant 4.

### What the checker reads

- **Ledger state** through a read-only `LedgerView`: each shard's entry groups in log order, and balances. It never reads engine internals, so the engine can change without breaking the checker.
- **The simulator's trace:** what each client was told, which requests timed out, and the current simulated time.
- `LedgerView` and the system-under-test interface both live in `simulator`. Two adapters implement them, both in `simulator`: one over the reference ledger (which presents itself as a single shard with its own entry log), one over the real engine and storage. So the checker runs against the reference ledger from C2 onwards, and the swap point changes one line of configuration. `engine` and `storage` never depend on `simulator`.
- **On the real deployment**, the live invariant panel checks 1, 3 (the caps only), 6 and 7 on each consistent snapshot; 8 whenever consumer lag reaches 0; 10 at each published root; and 11 at each published head. Until consistent snapshots exist (B5), it checks 1, 3 and 6 per shard: each shard's total, including its own transit accounts, is zero on its own. The others need the simulator.
- **Reporting:** the first violation stops the run and reports the seed, the step, the invariant, the accounts or IDs involved and the last 50 trace events.

### The invariants

| # | What is compared | When | Violation | On with |
| --- | --- | --- | --- | --- |
| 1 | Each committed entry group's debits and credits; the sum of all balances on all shards (transit, reserved, stand-in and external accounts included) | Every step | A group or the total not zero | C2 |
| 2 | Entry groups grouped by idempotency key; each client's answers per key | Every step | Two groups with one key; a retry answered differently from the real outcome; a reused key with a different payload that was applied | C2 |
| 3 | Each customer account's available balance (booked minus reserved) against its overdraft limit (default 0) and its stand-in debt | Every step | Available below the limit and not covered by stand-in debt; stand-in debt above its caps; a stand-in approval given before the approving node's request to the account's shard had timed out | C2; stand-in parts with A9 |
| 4 | Each transit account against the sum of transfers pending through it; each cross-shard transfer's outcome on both sides | Transit: every step. Outcomes: at quiescence | Transit differs from pending; outcomes differ; anything pending, or a transit account not zero, at quiescence | A5 |
| 5 | Balances rebuilt from each shard's log against current balances; the hash of each synced log prefix | Prefix hash: every step. Rebuild: at intervals | A balance mismatch; a synced entry changed or gone; a gap in sequence numbers | C2 |
| 6 | Each reservation's transitions; captured against authorized plus tolerance; the reserved sub-account against the open reservations' remaining amounts | Every step; expiry at quiescence | Two terminal transitions; a capture above tolerance; a sub-account mismatch; an open reservation past its expiry | C2; card parts with A7 |
| 7 | Each snapshot's balances against each shard's log replayed to the snapshot's cut; the snapshot's total including transit | At every snapshot | Any account differs; the total not zero | B5 |
| 8 | Live: the history read model against the ledger per account (IDs, amounts, both timestamps, order), once the outbox is drained and consumer lag is 0 | Live and integration tests | A missing, extra or different row; "catching up" shown when lag is 0, or hidden when it isn't | B7 |
| 9 | As-of balances and entries, by event time and by recorded time, against the log filtered to the same moment | At quiescence: every entry timestamp in short runs, 100 sampled moments in long runs | Any difference | B8 |
| 10 | The root's total against customer liabilities in the same snapshot; every inclusion proof | At every published root (all proofs in the simulator, 100 sampled live) | A total mismatch; a failing proof; a customer with a positive net position missing | B9 |
| 11 | Each shard's recomputed hash chain; the published head against the chain heads | Incrementally after every append; fully at every published head | A hash mismatch; a missing link; a head that cannot be derived; a chain that gets shorter | C12 |
| 12 | A replayed session against the recording (DR-005): each node's outputs and the final state | Outputs: every step. Final state: at the end | Any difference; any invariant red during the replay | C10 |

The outbox check (every committed entry group has exactly one outbox row) is B3's done-when, not invariant 8; the simulator runs it from B3.

### Definitions

- **Entry group:** the entries one command commits together on one shard. A cross-shard transfer is two groups, one per shard, each balanced through that shard's transit account. External accounts (card network, clearing house) can go negative, which is why the total over all accounts is always zero. (Open for DR-001: confirm the term.)
- **Unknown outcomes:** `TIMEOUT` means the outcome is unknown, not that nothing happened. The command may or may not have taken effect, and a retry with the same key must return the real outcome. The reference ledger resolves a timeout from the engine's log: if the command's entry group exists, the model applies it; otherwise it skips it. `SHARD_UNAVAILABLE`, returned before anything was sent, must have had no effect.
- **Reservations:** a reservation is `OPEN` until it ends. Captures that are not final keep it `OPEN`. It ends exactly once, as one of: `SETTLED` (the final capture brings the captured total to at least the authorized amount, up to the tolerance), `PARTLY_SETTLED` (the captured total stays below it; the rest is released in the same entry group), `RELEASED` (no capture), or `EXPIRED` (expiry; earlier captures stay booked and the rest is released). The authorized amount is the initial amount plus every incremental authorization. The remaining amount is authorized minus captured, and the reserved sub-account equals the sum of remaining amounts over open reservations. A refund is a new transfer that references the reservation after it ended, not a transition.
- **Tolerance:** captured total ≤ authorized + min(⌊authorized × tolerance basis points ÷ 10,000⌋, tolerance cap). All amounts are in minor units, the division rounds down, and the cap applies to the excess, not the total.
  - **Defaults per tolerance profile** (placeholders, finalised in the A7 spec). The profile is an optional field on the reserve command, default `NONE` (DR-004); the card network simulator chooses it per merchant.

    | Profile | Used for | Basis points | Cap |
    | --- | --- | --- | --- |
    | `NONE` (default) | Non-card holds, ordinary purchases | 0 | 0 |
    | `TIP` | Restaurants, taxis | 2,000 (20%) | 5,000 (50.00) |
    | `FUEL` | Fuel stations | 1,000 (10%) | 2,000 (20.00) |
    | `TRAVEL` | Hotels, car rental | 1,500 (15%) | 10,000 (100.00) |

  - **Tolerance shortfall** (placeholder, A7). A capture within tolerance is never refused for lack of funds. The excess above the hold comes from the available balance; the part that would take it below its floor is booked to the account's `acc-<n>:tolerance` receivable as money owed, bounded per capture by the excess that capture was allowed. Invariant 3 counts it as covered debt.
- **Stand-in debt:** each stand-in approval is booked against the account's stand-in receivable, which holds what the customer owes the bank, with a cap per approval and a cap on the total outstanding per account. A stand-in approval is legal only after the approving node sent the authorization to the account's shard and its deadline timer fired with no reply; that is visible in the trace, in the simulator and in replays alike.
  - **Caps** (placeholders, finalised in the A9 spec). Bank-wide constants, the same on every node, not per account, because the approving node cannot read the account's shard: **5,000 (50.00) per approval** and **10,000 (100.00) outstanding per account**. The checker and the reference ledger take them as configuration. The per-approval cap applies to the authorized amount; a later capture above it within tolerance follows the tolerance shortfall rule and becomes `:tolerance` debt, not stand-in debt, so the two caps never mix.
  - **One standby node per shard** (A9). Each shard has one fixed standby node that makes all stand-in approvals for its accounts, so each account's outstanding stand-in total is tracked in one place.
  - **New authorizations only** (placeholder, A9). Incremental authorizations are declined while the account's shard is down, because the standby node cannot see the original hold.
  - (Open for A9: card freeze and card spending limits (A8) must be visible to the standby node, so that a frozen card is never approved by stand-in.)
- **Repayment first** (placeholder, A7 and A9). Money arriving in an account whose `:tolerance` or `:standin` receivable is not zero repays the receivables before it counts as available balance; that covers every credit that would raise the available balance, a released reservation included. Booking a stand-in approval when the account's shard returns applies the same rule in the same group, so only the part below the floor stays as debt. The engine applies this rule in one place. Invariant 3 checks it: **while either receivable is not zero, the account's available balance equals its floor (−overdraftLimit).** `ChangeLimits` is rejected with `DEBT_OUTSTANDING` while either receivable is not zero, so a limit change never moves the floor under a debt (DR-004).
- **Time travel:** "as of t" includes entries whose timestamp is ≤ t. A correction is a new entry with an earlier event time: it appears in the event-time view for past moments, and in the recorded-time view only from its recorded time on.
- **Liabilities:** (Open for Radu, B9. Proposal: each customer's net position is the sum of their accounts, including the stand-in receivable; reserved money is still theirs. Customers with a positive net are in the tree and the liabilities total; customers with a negative net are published as a separate receivables total.)
- **Audit chain:** one chain per shard, one link per committed entry group or staff action on that shard. The published head is the hash of all shard chain heads at a snapshot epoch.
- **Proposals for DR-004:** idempotency keys are scoped by client and kept for ever in this project; a reused key with a different payload is rejected with `IDEMPOTENCY_CONFLICT`; rejections carry a reason code (`INSUFFICIENT_FUNDS`, `UNKNOWN_ACCOUNT`, `RESERVATION_CLOSED`, `ABOVE_TOLERANCE`, `SHARD_UNAVAILABLE`, `TIMEOUT`). Confirmed in DR-004's command half, with two changes: keys are scoped by client **and home account**, so per-shard storage can enforce them; and the codes add `UNKNOWN_RESERVATION`, `ACCOUNT_EXISTS` and `DEBT_OUTSTANDING`.

### Reference ledger

- **One unsharded, in-memory ledger** with no transit accounts and no concurrency, simple enough to be obviously right.
- **Pure and deterministic, with no ports.** Commands that depend on time carry the time as an argument, so it needs no `Clock`.
- **Input is the shared command types from DR-004**, so one command stream drives both the engine and the model.
- **Every command returns a result:** accepted with its effects, or rejected with a reason. Tests compare outcomes, not only final balances.
- **Operations, first version (C2):** open account, transfer, reserve, capture (partial, multiple, final), release, expire. Added later, additively: incremental authorization and refund (A7), stand-in approval (A9).
- **Queries:** booked, reserved and available balance per account; open reservations; entries per account; as-of queries from B8.
- **Comparison:** in the property tests (C4), after every command against a single-node engine. In the simulator, at quiescence, with the model applying commands in the order the engine decided them: the step at which each command's source shard committed or rejected it. Unknown outcomes and stand-in approvals are handled as described under Definitions; every other outcome must match exactly.

## Consequences

- A red check always means a bug, because the stand-in, tolerance and timeout rules are written down instead of being discovered as false alarms.
- The checker reads only ledger state and the trace, so it stays valid while the engine and storage change, and the same view runs on the reference ledger from day one.
- Transfer outcomes, time travel and replays are judged at quiescence or at the end, so a bug that heals itself before then could be missed. The per-step transit check narrows that gap for cross-shard transfers.
- The definitions tie this record to DR-001 and DR-004, and to the defaults David and Radu choose; changing those changes the checks.

## Alternatives considered

- **Check everything after every step, with no exceptions.** Invariants 4 and 8 are false by design during faults, and full replays every step make long runs too slow.
- **Treat a timeout as "no effect".** Simpler, but wrong in a distributed system: a correct engine would fail it whenever a reply is lost.
- **Collect all violations instead of failing fast.** Almost always one root cause followed by its consequences.
- **Let the checker read engine internals.** Easier at first, but it ties the judge to the code it judges, and it couldn't run on the reference ledger or the real deployment.
- **A sharded reference ledger that mirrors the engine.** It would repeat the engine's design and its mistakes; the model is useful because it is different and simple.

## Open questions

From DR-004's command half. The changes below follow from David's answers and are left for their owners to make. For Cristi, as owner of this record:

1. **Invariant 2:** group a command's entry groups by base key, the scoped key without its step suffix (`K`, `K/credit`, `K/outcome`, `<reserve key>/expire`, DR-004), and allow a retry's answer to a cross-shard transfer to move from `Pending` to one final outcome (`Completed` or `Cancelled`), never back and never between the two.
2. **Invariant 3:** debt covering an available balance below its limit can be stand-in or tolerance debt, each with its own bound; stand-in caps are bank-wide constants; and the repayment-first check above (while a receivable is not zero, available balance equals its floor).
3. **Invariant 4 and the entry group definition:** a cross-shard transfer is three groups (the debit and the outcome on the source, the credit or refusal on the destination). A transit account `transit:<from>:<to>` exists on both shards of its pair under the same ID, so the transit check and "a transit account not zero at quiescence" apply to the sum of its two copies; each copy on its own is not zero after a completed transfer.
4. **Reference ledger:** add `Deposit` and `ChangeLimits` to the first operations, and the tolerance receivable with the tolerance operations (A7).

For Radu:

5. **Liabilities (B9):** should a customer's net position count the `acc-<n>:tolerance` receivable as money owed, the same as `acc-<n>:standin`? Both are debt the customer owes the bank (see "Tolerance" and "Repayment first").
