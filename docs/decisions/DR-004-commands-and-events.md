# DR-004: Commands and events

- **Status:** Proposed
- **Date:** 2026-12-08

## Context

The layers meet on shared types in `contracts`:

- **Commands** are the engine's input: transfers, reservations, captures, releases, card authorizations. David owns their shape.
- **Entry groups** are what storage records (DR-001). Radu owns their shape.
- **Events** are what leaves the ledger through the outbox (B3) into Kafka (B7). Radu owns the envelope and format; the engine owns the list of event types.

This record has two halves: the command half (David's) and the event half (Radu's), both below.

Events feed everything after the ledger, never shard-to-shard traffic (design decision 1):

- The history read model and screen (B4, B7) and its catching-up state (invariant 8).
- Live notifications over WebSocket (B7).
- The back-office ledger explorer and the replay viewer, which show events next to the entries behind them.

They all need one envelope, one format and an order they can reason about. The types change additively only once Accepted, like the rest of `contracts`.

Builds on DR-001 (entry groups, sequence numbers, timestamps) and DR-002 (no random IDs, `long` epoch milliseconds, typed immutable records in `contracts`, serialization only at the edges).

## Decision

### Commands (David)

Already fixed by the plan and the other records:

- Money is a `long` in minor units, in one currency for the whole bank. No amount carries a currency code; more currencies are out of scope (the plan's Won't list).
- Every command that changes state carries an idempotency key and is applied at most once.
- Commands carry their event time, set at the ingress (DR-002).
- They are immutable records in `contracts`, used by both the engine and the reference ledger (DR-003).

#### Account naming

`AccountId` stays `record AccountId(String value)` (DR-001): storage only compares the strings. `contracts` adds static factories and queries on it, so code that builds IDs gets the compiler's help and the engine, the checker, the reference ledger and `api` share one parser: `AccountId.customer("7")`, `id.reserved()`, `id.standIn()`, `id.tolerance()`, `AccountId.transit(from, to)`, `AccountId.bank("fees")`, `AccountId.external("card-network")`, and `isCustomer()`, `parent()` and similar. The constructor rejects a string outside the grammar.

| Account | ID | Where it lives |
| --- | --- | --- |
| Customer | `acc-<n>` | One shard, chosen by A5's topology; the shard is not encoded in the ID |
| Reserved sub-account | `acc-<n>:reserved` | The parent's shard |
| Stand-in receivable | `acc-<n>:standin` | The parent's shard |
| Tolerance receivable | `acc-<n>:tolerance` | The parent's shard (DR-003, tolerance shortfall) |
| Transit | `transit:<from>:<to>` | Both shards of the pair, under the same ID |
| Bank-owned | `bank:<name>` (fees, settlement) | Every shard, under the same ID |
| External | `ext:<name>` (card network, clearing house, funding) | Every shard, under the same ID |

- Segments are `[a-z0-9-]+`, separated by `:`.
- An account that exists on several shards under one ID is one account whose balance is the sum of its copies. A cross-shard transfer debits into `transit:<from>:<to>` on the source and out of it on the destination, so the pair's sum equals the amount pending and is zero once every transfer has resolved; each copy on its own is not. Bank-owned and external accounts are booked on the shard where the business happens, which is A6's hot-account split.

#### Idempotency keys

- **Scope.** The ingress composes the key as `<client>/<home account>/<client key>`. The client is the authenticated principal (`customer-12`, `card-network`, `bot-3`), `[a-z0-9-]{1,64}`. The client key is `[A-Za-z0-9_-]{1,64}`. The home account is the account the command is routed by (see "Commands"). Each home account lives on one shard, so per-shard storage enforces uniqueness completely, with no coordination between shards. The same client key used from two home accounts is two commands.
- Keys are kept for ever.
- **Step keys.** A command's key `K` is its base key; each group it produces has `K` or `K` plus a fixed suffix, so a saga retried after a crash produces the same keys. A client key cannot contain `/`, so a suffix never collides with one.

| Group | Shard | Key |
| --- | --- | --- |
| Same-shard transfer, deposit, reserve, capture, release, account commands, and any rejection | home | `K` |
| Cross-shard transfer: debit into transit | source | `K` |
| The destination's credit, **or** its refusal | destination | `K/credit` |
| The source records the destination's answer: completed or cancelled | source | `K/outcome` |
| Expiry when the timer fires | home | `<reserve key>/expire` |
| Stand-in records (protocol in the A9 spec) | standby / home | `K/standin` |

- `K/credit` and `K/outcome` are single keys on purpose: storage then guarantees that each side commits only one decision, even when a duplicated or late message arrives after a timeout. The source commits "cancelled" under `K/outcome` only after the destination has committed a refusal under `K/credit`. A timeout never allows it, because the credit may still be in flight; the source keeps retrying, and invariant 4 is judged once faults stop.
- All groups of one command share its base key, which is what DR-003's invariant 2 groups by.

#### Retries and reused keys

- **The engine calls `find` before deciding.** If the key is committed and the incoming command's canonical encoding equals the recorded `command` (see "Payload format"), the engine answers with the recorded outcome. If it differs, the engine answers `IDEMPOTENCY_CONFLICT` and writes nothing. The engine never recomputes the outcome of a known key, because the account's state may have changed since; storage's `Conflict` is only a safety net against engine bugs.
- **Every decision made under a key is a group,** with no entries if no money moves: rejections, the destination's refusal, the "completed" outcome, account openings and limit changes (DR-001). So a retry always gets the same answer, and the checker can verify invariant 2 from the log alone.

#### Commands

```java
sealed interface Command permits OpenAccount, ChangeLimits, Deposit, Transfer, Reserve, Capture, Release {
    IdempotencyKey key();    // scoped: <client>/<home account>/<client key>
    long eventTime();        // set at the ingress (DR-002)
    AccountId home();        // the account the command is routed by
}

record OpenAccount(IdempotencyKey key, long eventTime, AccountId account, long overdraftLimit) implements Command {}
record ChangeLimits(IdempotencyKey key, long eventTime, AccountId account, long overdraftLimit) implements Command {}
record Deposit(IdempotencyKey key, long eventTime, AccountId account, AccountId source, long amount) implements Command {}
record Transfer(IdempotencyKey key, long eventTime, AccountId from, AccountId to, long amount) implements Command {}
record Reserve(IdempotencyKey key, long eventTime, AccountId account, AccountId payee, long amount,
               long ttlMillis, ToleranceProfile toleranceProfile) implements Command {}
record Capture(IdempotencyKey key, long eventTime, CorrelationId reservation, long amount, boolean isFinal) implements Command {}
record Release(IdempotencyKey key, long eventTime, CorrelationId reservation) implements Command {}

enum ToleranceProfile { NONE, TIP, FUEL, TRAVEL }   // encoded by name; never in a hash key (DR-002)
```

| Command | Home account | Writes | Event |
| --- | --- | --- | --- |
| `OpenAccount` | `account` | an empty group | `ledger.account.opened` |
| `ChangeLimits` | `account` | an empty group | `ledger.account.limits-changed` |
| `Deposit` | `account` | debit `source` (an `ext:` account), credit `account` | `ledger.transfer.committed` |
| `Transfer` | `from` | one group if `to` is on the same shard, otherwise the saga in "Idempotency keys" | see "Event types" |
| `Reserve` | `account` | debit `account`, credit `account:reserved` | `ledger.reservation.opened` |
| `Capture` | the reservation's account, parsed from the reservation ID | debit `:reserved`, credit `payee`; a final capture also releases the rest | `.captured`, `.settled` or `.partly-settled` |
| `Release` | the reservation's account, parsed from the reservation ID | debit `:reserved`, credit the account | `ledger.reservation.released` |

- **Constructors validate.** An amount ≤ 0, `from` equal to `to`, `ttlMillis` ≤ 0, a negative `overdraftLimit`, or an ID or key outside its grammar throws `IllegalArgumentException`. The ingress answers HTTP 400 and nothing is recorded, so no reason code is needed for malformed commands.
- **A reservation's ID is its reserve command's scoped key.** The correlation ID of every group a command produces is its base key `K`; captures and releases refer to the reservation by that ID. The ID's middle segment is the reserve command's home account, the reserved account, so the ingress builds a `Capture` or `Release` key and routes the command by parsing the ID, with no lookup. For card payments the key is built from the card network's authorization ID, so the card adapter needs no mapping table.
- **`overdraftLimit`** is how far the available balance may go below zero, a non-negative `long`, default 0 (DR-003). It is the only per-account limit. **Stand-in caps are bank-wide constants,** the same on every node (DR-003), because the node that approves a stand-in cannot read the account's shard.
- **`ChangeLimits` is rejected with `DEBT_OUTSTANDING`** while the account's `:tolerance` or `:standin` receivable is not zero, so changing a limit never moves money. (Placeholder, finalised in the A7 and A9 specs.)
- **`payee`** must be on the home shard or a `bank:` or `ext:` account in weeks 1–2. A capture to a customer on another shard (step-up approval, A10) runs as a cross-shard transfer out of the reserved sub-account; A10's spec defines it.
- **Expiry is not a command.** When `ledger.reservation.opened` commits, the engine sets a timer for its recorded time plus `ttlMillis`, on the home shard's clock. When it fires, the engine writes the expiry under `<reserve key>/expire`. The expiry group's event time is the deadline (the reservation's recorded time plus `ttlMillis`), not the moment the timer happened to fire, so the event-time view shows the expiry when it was due. The reference ledger receives expiry as an input that moves time forward (DR-003).
- **Added later, additively:** `IncreaseReservation` and `Refund` (A7), and the stand-in commands (A9).

#### Replies

```java
sealed interface CommandResult {
    record Accepted(Sequence sequence, Outcome outcome) implements CommandResult {}  // sequence of the group under K
    record Rejected(ReasonCode reason) implements CommandResult {}
}

sealed interface Outcome {
    record Completed() implements Outcome {}
    record Pending() implements Outcome {}                    // cross-shard: debited into transit, waiting for the destination
    record Cancelled(ReasonCode reason) implements Outcome {} // the destination refused; the reason is the refusal's
}
```

- A same-shard transfer and every other command answer `Completed`. A cross-shard `Transfer` answers `Pending` once the source has debited into transit.
- **Polling.** A client polls a pending transfer by its key, either by retrying the same command or with a read-only status query that carries only the key (reads are not commands and carry no key of their own). The engine answers from `find(K)` and `find(K/outcome)`: `Pending` until `K/outcome` exists, then `Completed` or `Cancelled`. The answer only moves forward, from `Pending` to one final outcome, never back and never from one final outcome to the other.

#### Reason codes

| Recorded as `ledger.command.rejected` (a decision under the key) | Never recorded |
| --- | --- |
| `INSUFFICIENT_FUNDS`, `UNKNOWN_ACCOUNT`, `UNKNOWN_RESERVATION`, `ACCOUNT_EXISTS`, `RESERVATION_CLOSED`, `ABOVE_TOLERANCE`, `DEBT_OUTSTANDING` (placeholder, A7/A9) | `SHARD_UNAVAILABLE` and `TIMEOUT` (transport; `TIMEOUT` means the outcome is unknown, DR-003), `IDEMPOTENCY_CONFLICT` (not a decision under that key) |

The destination's `ledger.transfer.refused` uses the same codes, for example `UNKNOWN_ACCOUNT`. Later codes are additive: `CARD_FROZEN` (A8), `STAND_IN_LIMIT` (A9).

### One event per entry group

Every entry group carries exactly one event (DR-001), so every committed group becomes exactly one event on the outbox and one record on Kafka. A cross-shard transfer is three groups (the debit and the outcome on the source, the credit or refusal on the destination), so it produces three events, linked by their correlation ID. A group with no entries, such as a rejection, still carries its event.

The engine supplies the event as part of the group:

```java
record OutboxEvent(
    String type,             // see "Event types"
    int schemaVersion,       // from 1 per type, only grows
    String payload           // canonical JSON, see "Payload format"
) {}
```

### Envelope

Consumers receive the event in an envelope. Storage does not store the envelope: the publisher (B7) builds it from the committed group, so nothing is stored twice.

```java
record EventEnvelope(
    NodeId shard,                 // the shard that committed the group (DR-002)
    Sequence sequence,            // the group's sequence (DR-001)
    long recordedTime,            // the group's recorded time
    long eventTime,               // the group's event time
    String type,
    int schemaVersion,
    CorrelationId correlation,    // links the events of one transfer, reservation or saga
    IdempotencyKey causedBy,      // the group's key, linking the event back to its command
    String payload
) {}
```

- **Identity is `(shard, sequence)`.** It is unique, stable and deterministic. Its string form, for example `shard-2/417`, is used as an ID in URLs and logs. There is no random or time-based event ID, which DR-002 bans.
- Timestamps are epoch milliseconds in UTC, like everywhere else.

### Payload format

- **JSON in UTF-8**, with `lowerCamelCase` field names, amounts as integers in minor units, and no floating-point numbers.
- **No absolute times in payloads; durations are allowed.** Event time and recorded time are in the envelope. Keeping them out of the payload means a retried command produces an identical event, which DR-001's duplicate check relies on. A duration such as a reservation's `ttlMillis` is the same on every retry; the deadline it implies is derived from the group's recorded time.
- **Every payload carries what was asked for,** next to what happened: a `command` object with the client command's canonical encoding (its fields without key or event time) for groups under `K`, the step request's fields for step groups (`K/credit`, `K/outcome`), and the reservation for an expiry. The engine compares a retry against it (see "Retries and reused keys"), and the ledger explorer and history can show the request next to its outcome.
- **Typed in `contracts`.** Each event type is a record implementing `LedgerEvent` (`type()`, `schemaVersion()`, `toJson()`). `toJson()` is a small hand-written encoder with a fixed field order and no whitespace, so the same event always gives the same bytes, in the simulator and live. `contracts` stays JDK-only. Commands have an encoder with the same rules, used for the `command` object.
- **Defaults are left out of the canonical encoding.** Each optional field declares its default (absent or `null`, `0`, `false`, an empty list, or an enum constant such as `toleranceProfile` `NONE`), and the default never changes once the field is published. The encoder omits a field whose value equals its default; required fields are always written, even when they are 0. So adding an optional field to a command or an event later does not change the bytes of an old one, and an old retry is not mistaken for a conflict.
- **Storage never parses payloads.** Consumers in `api` read them with Jackson.
- Binary formats (Protobuf, Avro) and anything that needs a schema registry are out of scope. A later record can supersede this if payload size ever matters.

### Event types

`type` is a dotted string, `<domain>.<thing>.<past-tense verb>`. The engine owns the list; this record fixes the shape. The list matches the reservation endings in DR-003 and the step keys in "Commands":

| When | Type | Key | Entries |
| --- | --- | --- | --- |
| Weeks 1–2 | `ledger.account.opened`, `ledger.account.limits-changed` | `K` | none |
| | `ledger.transfer.committed` (same shard, and deposits) | `K` | yes |
| | `ledger.reservation.opened` (payload carries `ttlMillis`) | `K` | yes |
| | `ledger.reservation.captured` (not final), `ledger.reservation.settled`, `ledger.reservation.partly-settled`, `ledger.reservation.released` | `K` | yes |
| | `ledger.reservation.expired` | `<reserve key>/expire` | yes |
| | `ledger.command.rejected` (payload: `command`, with its type, and `reason`) | `K` | none |
| Weeks 3–4, A5 | `ledger.transfer.debited` (source: account to transit) | `K` | yes |
| | `ledger.transfer.credited` (destination: transit to account) | `K/credit` | yes |
| | `ledger.transfer.refused` (the destination says no, with a reason code) | `K/credit` | none |
| | `ledger.transfer.completed` | `K/outcome` | none |
| | `ledger.transfer.cancelled` (transit back to the account) | `K/outcome` | yes |
| A7 | `ledger.reservation.increased`, `ledger.refund.committed` | `K` | yes |
| A9 | `card.authorization.stood-in`, and the booking when the account's shard returns; names reserved here, fixed in the A9 spec | `K/standin` | A9 |

- **One rejection type for every command.** A consumer that only cares about transfers filters on `command.type`. A new command can be rejected without a new event type.
- **The destination's refusal is not a rejection.** It is a saga step the source acts on, not an answer to a client, so it has its own type.

### What storage guarantees downstream

1. **One event per committed group.** DR-003's outbox check (every committed group has exactly one outbox row) holds by construction.
2. **Order per shard.** A consumer that reads one shard's events in `sequence` order sees them in commit order, with no gaps.
3. **No order across shards.** Shards have their own clocks, so recorded times on different shards cannot be compared. Consumers that need both legs of a transfer group them by correlation ID.
4. **At least once.** A consumer may see an event again after a restart and deduplicates on `(shard, sequence)`. Kafka uses one topic, `ledger.events`, keyed by shard, so each shard's events stay in one partition, in order.
5. **Catching up is visible.** A read model knows the last sequence it processed per shard. History shows "catching up" while that is behind `latestSequence()` on any of the shards it covers (invariant 8). Live notifications fire only when it is caught up.
6. **Events are never deleted or edited.** A correction is a new group with its own event (design decision 6). The time-travel views and the audit chain depend on it (invariants 9 and 11).

### Outbox per implementation

- **Storage core (B2, B3):** the event is part of the group's record in the log, so it is written atomically with the entries. The publisher reads the log from its last published sequence.
- **PostgreSQL adapter (B6):** an outbox row in the same transaction as the group's entries. The publisher marks rows as sent.
- In both, the publisher lives in `api` (B7); the core never talks to Kafka.

### Schema evolution

- A new optional field is fine if leaving it out means what older code did.
- Removing, renaming or retyping a field needs a new `schemaVersion` for that type. Both versions stay in `contracts`, and the old one keeps being emitted until every consumer reads the new one.
- A new type is additive; consumers ignore types they don't know.

### Relation to the other records

- **The chaos session log (DR-005)** records storage calls with their results, which include the full entry groups and their events, so it does not need the envelope. The replay viewer builds envelopes from those groups to show them.
- **The audit chain (C12, invariant 11)** links one entry per committed group or staff action (DR-003). A group's link hashes a canonical encoding of the whole `CommittedGroup`, including the event's canonical JSON, so it covers the entries and both timestamps, not only the event. `contracts` therefore holds a hand-written canonical encoder for `CommittedGroup` too, with the same rules as payloads: fixed field order, no whitespace, integers only.

## Consequences

- One consumer skeleton serves every read model, and one dedupe key, `(shard, sequence)`, serves every consumer.
- Event identity is deterministic, so the simulator and the replay produce identical events, and an event always leads back to its group and command.
- Readable JSON lets the ledger explorer, the replay viewer and the history screen show events without a decoder. The canonical encoding gives the audit chain stable bytes to hash.
- One event per group means a group that does several things must be described by one event type. That pushes the engine towards one group per business step, which also keeps the log readable.
- Hand-written encoders in `contracts` are a little more code than annotations, but keep the core free of libraries and make the bytes predictable.
- JSON is larger and slower than Protobuf, which doesn't matter at this project's throughput (A11).
- Every consumer carries dedupe logic, because delivery is at least once.

## Alternatives considered

- **Protobuf or Avro with a schema registry.** A registry is infrastructure the simulator cannot test, and payloads stop being readable.
- **Payloads as `byte[]`** (the first draft). Records with arrays are mutable and compare by reference, which breaks DR-002's immutable messages and DR-001's equality check for duplicate appends.
- **A separate random or time-based event ID** (the first draft used UUIDv7). DR-002 bans random IDs, and `(shard, sequence)` is already unique and stable.
- **One event per entry.** Consumers would have to regroup entries to rebuild one business step, and the outbox would no longer match the units the log, the checker and the audit chain count.
- **Raw payloads with Kafka headers and no envelope.** Consumers would depend on Kafka, and the simulator and the replay viewer would need a different reader.
- **A global event order across shards.** It needs coordination between shards on every write, as DR-001 rejects for sequences. A consistent cross-shard view comes from snapshots (B5).
- **Deleting old events.** Invariants 5, 9 and 11 depend on a permanent log.

## Open questions

Need the other owners' sign-off before this record is Accepted:

1. **(David)** Is one event per group enough, or is there a case that needs two events from one atomic write?
   **Answer (David): one event per group.** No engine step needs two: a final capture that releases the rest is one `partly-settled` event with both amounts, an expiry after captures is one `expired` event, a cross-shard cancel is one `cancelled` event, and an account opened with money in it is two commands (`OpenAccount`, then `Deposit`).
2. **(David)** The event types the engine will emit in weeks 1–2 and 3–4, so B4 and B7 can be written against a stable list.
   **Answer (David):** the table under "Event types", including the cross-shard steps (`debited`, `credited`, `refused`, `completed`, `cancelled`) and one generic `ledger.command.rejected` in place of `ledger.transfer.rejected`. Payloads carry no absolute times; durations such as `ttlMillis` are allowed.
3. **(David)** Account opening and limit changes as commands with empty groups, as proposed under "Commands".
   **Answer (David): yes,** `OpenAccount` and `ChangeLimits`, each writing an empty group with its event. The overdraft limit is the only per-account limit. Stand-in caps are bank-wide constants (DR-003), because the node that approves a stand-in cannot read the account's shard.
4. **(Radu)** Should `EventEnvelope` carry the group's `List<Entry> entries`? The publisher already builds the envelope from the `CommittedGroup`, so nothing would be stored twice. Without it, history must work out per-account amounts from every payload type to show "−12.50 on acc-7", and invariant 8 compares amounts per account; with it, consumers show amounts without knowing every event type.
