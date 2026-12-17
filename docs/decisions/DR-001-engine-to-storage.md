# DR-001: Engine-to-storage interface

- **Status:** Proposed
- **Date:** 2026-12-08

## Context

The engine (David) decides what happens to money; storage (Radu) records it. Every move the engine makes, from a transfer to a card hold to one leg of a cross-shard saga, lands in storage as entries. The interface has to stay the same across three implementations, because the engine must not change when the store does: the in-memory fake (B1), the storage core over `Disk` (B2) and the PostgreSQL adapter (B6), whose parity with the core is checked by C8.

What the interface must support:

- **Atomic, balanced writes:** several entries land together or not at all (invariant 1).
- **Exactly once:** every write carries an idempotency key and is applied at most once, and a retry learns the real outcome (invariant 2, DR-003).
- **Reads at a sequence number,** not only the latest, for snapshots and time travel (invariants 7 and 9).
- **Two timestamps** on what is written: when it happened and when the bank recorded it (design decision 6, invariant 9).
- **Reservations as plain double-entry** into reserved sub-accounts, with no reservation concept in storage (design decision 2).
- **The outbox event in the same atomic write** as the entries (B3, DR-004).
- **Recovery and checking from the log:** a restarted node rebuilds itself by replaying its log (DR-002), the checker reads each shard's entry groups in log order (DR-003), and replaying the log rebuilds the balances exactly (invariant 5).

Builds on DR-002 (ports, single-threaded nodes, IDs, the open points it leaves to this record) and DR-003 (entry groups, reservations, unknown outcomes). DR-004 defines the event carried in each write. This is the boundary most likely to cause friction, so it goes first. After Day 0 its types in `contracts` change additively only, with all three approvals.

## Decision

The interface is a plain Java `Storage` type in `contracts`, with no framework or infrastructure dependency. One `Storage` instance serves one shard and belongs to that shard's node. It is called only from the node's single-threaded handlers (DR-002), so it need not be thread-safe.

### The unit of writing: the entry group

The engine writes **entry groups**, the term from DR-003: the entries one command commits together on one shard, with their event. A cross-shard transfer is three groups, each balanced on its own shard: the debit into transit and the outcome on the source, the credit or refusal on the destination (DR-004).

- **One sequence number per group.** Sequence numbers are per shard, start at 1, go up by one per committed group and never have gaps. `(shard, sequence)` identifies a group, its event (DR-004) and its audit link (DR-003, invariant 11).
- **Event time is per group.** The command sets it once at the ingress (DR-002), and every group the command produces carries it.
- **Recorded time is per group,** stamped by storage at commit from the node's `Clock`: `max(clock.now(), the previous group's recorded time)`, so it never goes backwards along the log. The recorded-time view "as of t" is therefore always a prefix of the log.
- **Corrections are new groups, never edits.** The interface has no update or delete. A correction is a new group, usually with an earlier event time, so it shows in the past in the event-time view and only from its recorded time on in the recorded-time view (DR-003).
- **A group may have no entries.** It then records a decision durably and under its key: a rejected command (so a retry gets the same answer, DR-003), a saga step, or an account being opened or its limits changed (DR-004). Account settings are therefore in the log too, so recovery and the checker rebuild each account's overdraft limit from it. Stand-in caps are bank-wide constants, not account settings (DR-003, DR-004).

### Types

```java
record AccountId(String value) {}        // opaque to storage, see "Accounts"
record IdempotencyKey(String value) {}   // composed by the engine, unique per shard
record CorrelationId(String value) {}    // the transfer, reservation or saga a group belongs to
record Sequence(long value) {}           // per shard, from 1, one per committed group

enum EntryType { DEBIT, CREDIT }

record Entry(
    AccountId account,
    EntryType type,
    long amount                          // minor units, > 0; the type carries the sign
) {}

record EntryGroup(
    IdempotencyKey key,
    long eventTime,                      // epoch milliseconds, UTC, set at the ingress
    CorrelationId correlation,
    List<Entry> entries,                 // copied with List.copyOf; may be empty
    OutboxEvent event                    // exactly one per group (DR-004)
) {}

record CommittedGroup(
    Sequence sequence,
    long recordedTime,                   // epoch milliseconds, UTC, stamped by storage
    EntryGroup group
) {}

sealed interface AppendResult {
    record Committed(Sequence sequence, long recordedTime, boolean duplicate) implements AppendResult {}
    record Conflict(Sequence existing) implements AppendResult {}
}
```

Timestamps are `long` epoch milliseconds because `Clock.now()` returns that (DR-002). This settles DR-002's open point: the fields are `eventTime` and `recordedTime`.

### Operations

```java
interface Storage {
    long beginIncarnation();                                // see "Node metadata"
    AppendResult append(EntryGroup group);
    Optional<CommittedGroup> find(IdempotencyKey key);
    long balanceAt(AccountId account, Sequence asOf);
    Sequence latestSequence();                              // Sequence(0) on an empty log
    List<CommittedGroup> read(Sequence from, int max);      // log order, from inclusive
}
```

- **`append`** is atomic: the group, its entries and its event land together or not at all. It returns only once the group is durable: synced through `Disk` in the core, a committed transaction in PostgreSQL.
- **Validation.** An empty or balanced list of entries is accepted. Storage throws `IllegalArgumentException` and writes nothing if an amount is not positive, if debits and credits differ, or if a field is missing; it throws `ArithmeticException` if a sum overflows (`Math.addExact`). These are engine bugs, not business outcomes. Storage checks only that the books balance, not that the right accounts move.
- **Idempotency.** If `key` is already committed with the same content, `append` writes nothing and returns the original sequence and recorded time with `duplicate = true`. If it is committed with different content, `append` writes nothing and returns `Conflict`. Keys are kept for ever per shard.
- **Same content** means an equal correlation ID, equal entries and an equal event (type, schema version and payload). **Event time is not compared:** the ingress stamps it on every request (DR-002), so a client's retry of the same command carries a new one and must still count as a duplicate. The committed group keeps the first event time; `find` returns it. For the same reason, event payloads carry no timestamps (DR-004).
- **`find`** returns the group committed under a key, if any. The engine uses it to answer retries with the real outcome and, after a crash, to learn whether an append it had started was committed.
- **Balances.** `balanceAt` is the sum of credits minus the sum of debits for `account` over all groups with `sequence ≤ asOf`. Since every group balances, all balances on all shards add up to zero (DR-003, invariant 1); customer accounts are normally positive and external accounts can go negative. `balanceAt(account, latestSequence())` must be cheap, because the engine calls it on the hot path; older sequences may be slower in B2.
- **`read`** returns committed groups in log order. The engine uses it in `onStart` to rebuild its state (reservations, sagas, timers, DR-002), and the checker's `LedgerView` (DR-003) is built on it and `balanceAt` alone: reservation and transfer states come from events and correlation IDs, and account limits from the account groups.
- **Calls are synchronous** (DR-002's open point): in the simulator they return at once; on the real deployment each one is a PostgreSQL transaction.

### Accounts and reservations

- **`AccountId` is opaque to storage:** it only compares the strings. The engine owns the naming, defined in DR-004's command half: a customer account `acc-7`, its reserved sub-account `acc-7:reserved`, its receivables `acc-7:standin` and `acc-7:tolerance`, transit accounts `transit:<from>:<to>`, bank-owned accounts `bank:<name>` and external accounts `ext:<name>`. `contracts` adds factories and queries on `AccountId` and its constructor checks the grammar, so storage rejects a malformed ID.
- **One reserved sub-account per account,** as DR-003 checks it: it equals the sum of the remaining amounts of the account's open reservations. Which reservation a group belongs to is its `correlation`. Available balance is `balanceAt(acc-7)`; booked balance is that plus `balanceAt(acc-7:reserved)`.
- **Reservations are entry groups, not a storage concept.** Example: a card hold of 1,000 on `acc-7`, captured in two parts and ended as `PARTLY_SETTLED` (DR-003). Each line is one group with correlation `card-network/acc-7/auth-42`, the reserve command's scoped key (DR-004):
  1. **Reserve 1,000:** debit `acc-7` 1,000, credit `acc-7:reserved` 1,000.
  2. **Capture 300, not final:** debit `acc-7:reserved` 300, credit `ext:card-network` 300. The reservation stays `OPEN`.
  3. **Final capture 200, releasing the rest:** debit `acc-7:reserved` 700, credit `ext:card-network` 200, credit `acc-7` 500.
- Invariant 6 (every reservation ends once) and the overdraft rule are enforced by the engine and checked by DR-003's checker, not by storage.

### Node metadata

DR-002 asks storage to keep each node's incarnation number. `beginIncarnation()` increments it, makes it durable and returns the new value. The node calls it first in `onStart`, before handling anything, so IDs built from it are never handed out twice.

### Recovery

- **Storage core (B2):** on start, it reads its files through `Disk`, checks the length and checksum of every record, truncates a torn tail (DR-002) and rebuilds current balances and the key index. A group is committed exactly when its record was synced.
- **Engine:** it then calls `beginIncarnation()` and replays `read` from sequence 1. A command whose append may have been cut by the crash is resolved with `find`.
- **One apply path.** The engine rebuilds its state by passing each committed group through the same `apply(CommittedGroup)` it calls after a live append; there is no separate replay code, so recovery and normal running cannot drift apart. `apply` only updates in-memory state: it never sends a message or sets a timer. After a live append, the engine applies the group and then performs the effects it calls for. On start, it applies every group and then works out the effects once from the final state: it sets expiry timers again (a deadline that passed during the crash fires at once) and resends the credit request of every cross-shard transfer with no `K/outcome`.

### Out of scope here, added later and additively

Consistent snapshots (B5), as-of queries by event time and by recorded time (B8), the outbox publisher (B7, DR-004) and the hash chain (C12).

## Consequences

- Storage stays a log with balances. It knows nothing about transfers, sagas or card holds, so the fake, the core and the PostgreSQL adapter implement one small interface, and C8 can compare them call by call.
- One sequence per group lines up the log, the outbox, the audit chain and the checker: each counts the same units, and a gap is always a bug.
- Retries are safe without the engine keeping its own dedupe table, and a different command reusing a key is caught as a conflict rather than silently ignored.
- Recorded time never goes backwards, so the recorded-time view is a log prefix and is easy to check (invariant 9).
- Reservation bookkeeping, the account naming and the choice of idempotency keys live in the engine. A mistake there is an engine bug that storage cannot catch; the checker will.
- Keys and both timestamps are kept for ever, so the log grows with them. Acceptable for a demo-sized dataset.
- `append` waits for durability on every group, with no group commit in the first version. Fast enough for the simulator and the demo; batching can come later behind the same interface.

## Alternatives considered

- **First-class reservations in storage** (`reserve`, `settle`, `release`). Design decision 2 keeps one reservation primitive in the engine; storage should not care how the engine groups entries.
- **One reserved sub-account per reservation** (the first draft of this record). The reserved balance becomes a scan over sub-accounts, and DR-003 checks one sub-account per account.
- **One sequence number per entry** (the first draft). Events, audit links and the checker all work per group, and would need a "first entry of the group" rule everywhere.
- **Event time per entry.** A command has one event time (DR-002); per-entry times invite groups whose entries disagree.
- **`Instant` timestamps.** `Clock` returns epoch milliseconds, and `Instant` invites `Instant.now()`, which DR-002 bans.
- **A single timestamp.** Two-view time travel needs both.
- **Signed amounts without `EntryType`.** An explicit debit or credit is easier to read and avoids sign mistakes and `Long.MIN_VALUE` overflow.
- **A global sequence across shards.** It would coordinate shards on every write. Cross-shard consistency comes from snapshots (B5).
- **The outbox as a separate call in a transaction.** The fake and the core have no transaction to wrap; one `append` keeps atomicity in the interface and maps to one SQL transaction in B6.
- **Duplicates as whole-group equality, event time included** (the first version of this record). Every client retry carries a new event time from the ingress, so a retry would get `Conflict` instead of its original result.
- **A separate `StorageReader` interface.** Two interfaces for one small store add ceremony; the engine reads the log only on recovery.

## Open questions

Need David's sign-off before this record is Accepted:

1. **Account naming:** is the proposed grammar right, or should `AccountId` be structured (owner and kind) so the compiler enforces it?
   **Answer (David):** keep `record AccountId(String value)`, add factories, queries and grammar validation on it in `contracts`. A structured record with an enum kind would put an enum in storage's hash keys, which DR-002 bans. Grammar in DR-004, adding `acc-<n>:tolerance` and `bank:<name>`; transit, bank-owned and external accounts exist on several shards under one ID, and their balance is the sum of the copies.
2. **Empty groups:** does the engine record rejections, saga steps, account openings and limit changes as groups with no entries?
   **Answer (David): yes,** every decision made under a key is a group, with no entries if no money moves. Every event payload carries the canonical encoding of what was asked for, so the engine calls `find` before deciding and tells a retry (same encoding: answer with the recorded outcome) from a reused key (different encoding: `IDEMPOTENCY_CONFLICT`, nothing written). `SHARD_UNAVAILABLE`, `TIMEOUT` and `IDEMPOTENCY_CONFLICT` are never recorded.
3. **Keys:** how does the engine compose a group's key from the command's key (scoped by client, DR-003), including the destination leg of a cross-shard transfer, for example `<command key>/credit`? DR-003's invariant 2 groups entry groups by key, so it depends on this rule.
   **Answer (David):** the ingress scopes keys by client **and home account**, `<client>/<home account>/<client key>`, so per-shard storage enforces uniqueness completely; scoping by client alone could not stop one key being applied on two shards. Step keys add a fixed suffix: `K/credit` for the destination's credit or refusal, `K/outcome` for the source's completed or cancelled, `<reserve key>/expire`, `K/standin`. Credit and refusal share one key, and so do completed and cancelled, so storage guarantees each side commits one decision. Invariant 2 groups by the base key. Details in DR-004.
4. **Recovery:** are `read` and `find` enough, or does the engine need reads by correlation ID?
   **Answer (David): `read` and `find` are enough.** The engine replays the whole log on every start through the same apply function it uses live (see "Recovery"); every payload carries what recovery needs, such as `ttlMillis`. Starting from a consistent snapshot (B5) can be added later, additively.