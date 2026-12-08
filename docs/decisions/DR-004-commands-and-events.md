# DR-004: Commands and events

- **Status:** Proposed
- **Date:** 2026-12-08

## Context

The layers meet on shared types in `contracts`:

- **Commands** are the engine's input: transfers, reservations, captures, releases, card authorizations. David owns their shape.
- **Entry groups** are what storage records (DR-001). Radu owns their shape.
- **Events** are what leaves the ledger through the outbox (B3) into Kafka (B7). Radu owns the envelope and format; the engine owns the list of event types.

This record has two halves. The command half is David's and is written in this file when he opens his part of the pull request. The event half is below.

Events feed everything after the ledger, never shard-to-shard traffic (design decision 1):

- The history read model and screen (B4, B7) and its catching-up state (invariant 8).
- Live notifications over WebSocket (B7).
- The back-office ledger explorer and the replay viewer, which show events next to the entries behind them.

They all need one envelope, one format and an order they can reason about. The types change additively only once Accepted, like the rest of `contracts`.

Builds on DR-001 (entry groups, sequence numbers, timestamps) and DR-002 (no random IDs, `long` epoch milliseconds, typed immutable records in `contracts`, serialization only at the edges).

## Decision

### Commands (David)

To be written by David. Already fixed by the plan and the other records:

- Money is a `long` in minor units, in one currency for the whole bank. No amount carries a currency code; more currencies are out of scope (the plan's Won't list).
- Every command that changes state carries an idempotency key and is applied at most once.
- Commands carry their event time, set at the ingress (DR-002).
- They are immutable records in `contracts`, used by both the engine and the reference ledger (DR-003).

DR-003 proposes, for David to confirm: keys scoped by client and kept for ever; a reused key with a different payload rejected with `IDEMPOTENCY_CONFLICT`; rejection reason codes `INSUFFICIENT_FUNDS`, `UNKNOWN_ACCOUNT`, `RESERVATION_CLOSED`, `ABOVE_TOLERANCE`, `SHARD_UNAVAILABLE` and `TIMEOUT`. DR-001 asks this half to define the account naming and how group keys are composed from command keys.

Also proposed by DR-003's owner, for David to confirm: opening an account and changing its limits (overdraft limit, stand-in caps) are commands. Each produces an entry group with no entries and a `ledger.account.opened` or `ledger.account.limits-changed` event, so the limits that invariant 3 and recovery need are in the log.

### One event per entry group

Every entry group carries exactly one event (DR-001), so every committed group becomes exactly one event on the outbox and one record on Kafka. A cross-shard transfer is two groups, so it produces two events, one per shard, linked by their correlation ID. A group with no entries, such as a rejection, still carries its event.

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
- **No timestamps in payloads.** Event time and recorded time are in the envelope. Keeping them out of the payload means a retried command produces an identical event, which DR-001's duplicate check relies on.
- **Typed in `contracts`.** Each event type is a record implementing `LedgerEvent` (`type()`, `schemaVersion()`, `toJson()`). `toJson()` is a small hand-written encoder with a fixed field order and no whitespace, so the same event always gives the same bytes, in the simulator and live. `contracts` stays JDK-only.
- **Storage never parses payloads.** Consumers in `api` read them with Jackson.
- Binary formats (Protobuf, Avro) and anything that needs a schema registry are out of scope. A later record can supersede this if payload size ever matters.

### Event types

`type` is a dotted string, `<domain>.<thing>.<past-tense verb>`. The engine owns the list; this record fixes the shape. Proposed first set, matching the reservation endings in DR-003:

- `ledger.account.opened`, `ledger.account.limits-changed`
- `ledger.transfer.committed`, `ledger.transfer.rejected`, `ledger.transfer.cancelled`
- `ledger.reservation.opened`, `ledger.reservation.captured` (not final), `ledger.reservation.settled`, `ledger.reservation.partly-settled`, `ledger.reservation.released`, `ledger.reservation.expired`
- Later, additively: `ledger.reservation.increased` and `ledger.refund.committed` (A7), `card.authorization.stood-in` (A9)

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
2. **(David)** The event types the engine will emit in weeks 1–2 and 3–4, so B4 and B7 can be written against a stable list.
3. **(David)** Account opening and limit changes as commands with empty groups, as proposed under "Commands".
