# DR-002: Simulator I/O boundary

- **Status:** Proposed
- **Date:** 2026-12-05

## Context

The simulator is the project's differentiator: it runs the real engine and storage code in one thread over a fake clock, network and disk, crashes nodes, and drops, duplicates and reorders messages. It is only useful if a run is fully determined by its seed: the same seed must give the same trace (C3's done-when check), so that every bug it finds becomes a permanent regression test.

That holds only if the simulator controls every source of nondeterminism in the code it drives. The plan names four: time, randomness, network messages and disk writes. Each goes through a port in `contracts`: `Clock`, `Random`, `Network` and `Disk`. `engine`, `storage` and `simulator` must not use system time, threads, sockets or files directly. The ArchUnit tests and the module boundary check already keep Spring, Kafka and PostgreSQL out of these modules; this record defines the I/O rule they will also enforce.

Forces and dependencies:

- **Design decision 1:** shard-to-shard messaging stays out of Kafka and is part of the ledger cluster, so the simulator covers the whole cross-shard protocol through `Network`. Recovery after a crash is replaying the shard's log.
- **Design decision 7:** storage is plain Java writing through `Disk`, which the simulator replaces and crashes. PostgreSQL is an adapter for the real deployment only, checked by parity tests (C8).
- **The real deployment** runs the same core with real implementations of the ports, supplied from `api` and adapters.
- **Who builds on it:** D0.2 (#2) defines the port interfaces in `contracts` (David and Radu); B2 builds the storage core over `Disk`, with an in-memory disk until C3; A2 and A5 build the engine and sagas over `Clock` and `Network`; C3 implements the simulated clock and disk and the seeded scheduler; C7 adds network faults (drop, delay, duplicate, reorder, partition); C10 replays recorded chaos sessions through the same ports.
- After Day 0, changes to `contracts` are additive only and need all three approvals. Changing this record follows [the decision record rules](README.md#changing-a-record).

## Decision

A simulator run is fully determined by its seed. To make that true, the core never touches time, randomness, the network, the disk or threads directly: each node is a single-threaded state machine that talks to the world only through four ports in `contracts`.

### Scope

- The rule applies to `contracts`, `engine`, `storage` and `simulator`. The one exception is the simulator's runner package (`dev.glassvault.simulator.runner`), which may read seed and session files and write trace files, because nothing it does feeds back into a run.
- Banned in the core modules: threads and executors, `CompletableFuture`, `java.util.Random`, `ThreadLocalRandom`, `Math.random`, `SecureRandom`, `UUID.randomUUID`, `System.currentTimeMillis`, `System.nanoTime`, every `now()` in `java.time`, `java.time.Clock`, `java.io` file classes, `java.nio.file`, `java.net`, `System.getenv`, `System.getProperty`, and the default time zone and locale (use UTC and `Locale.ROOT` explicitly). `SplittableRandom` is allowed only in the simulator's implementation of `Random`.
- **Hash-based collections:** wherever iteration order can affect output (messages sent, entries written, trace lines), use `LinkedHashMap`, `TreeMap` or an explicit sort. Keys of `HashMap` and `HashSet` must have stable hash codes: strings, numbers, and records built only from those. Enums and plain objects hash by identity, which changes between JVM runs, so use `EnumMap` and `EnumSet` for enums, and never put an enum or a plain object inside a hash key.
- **IDs are not random.** A node builds them from its node ID, its incarnation number and a counter, for example `shard-2/7/000417`. The incarnation number goes up by one on every restart and is made durable before the node handles anything (in the simulator through `Disk`, live through the storage interface), so an ID handed out before a crash is never handed out again. (Open for DR-001: the storage interface stores this node metadata.) Clients supply idempotency keys.
- **Logging** through `System.Logger` is allowed for debugging only. It never feeds back into behaviour and is not part of the trace.

### Clock

- `long now()` returns epoch milliseconds in UTC. In the simulator, time moves only when the scheduler advances it. Each node has its own `Clock`, so clock skew can be added later.
- **Timers:** `setTimer(String key, long delayMillis)` later calls the node's `onTimer(key)`. Setting a key that is already pending replaces it; `cancelTimer(key)` removes it. Timers live in memory only: a crash loses them, and recovery re-arms them from the log.
- **Recorded time** on an entry is the owning node's `Clock.now()` at the append.
- **Event time** is set once, at the ingress, on the command. For card messages it is the card network's transaction time. Every entry group a command produces carries that command's event time, including the destination side of a cross-shard transfer. (Open for DR-001: confirm both fields and their names.)

### Random

- `Random` exposes `long nextLong()` and `int nextInt(int bound)`. The core needs it only for retry jitter and backoff.
- The run seed feeds a `SplittableRandom`. Each component gets its own stream, derived from the seed and a fixed stream name (`node-1`, `workload`, `faults`, `network`), so an extra call in one component never shifts another.
- Cryptographic randomness is outside the core. Two-factor codes live in Keycloak and `api`. (Open for Radu, B9: Merkle leaf salts. Proposal: HMAC(secret, account, epoch, leaf index), with the secret injected as configuration, so proofs are reproducible in the simulator.)

### Network

- Messages are one-way: `send(NodeId to, Message message)`, delivered later through the node's `onMessage(NodeId from, Message message)`. Request and response are built on top with correlation IDs.
- Client commands are messages too. In the simulator the workload clients are nodes; on the real deployment `api` turns an HTTP request into a message and waits for the reply message.
- The core assumes nothing about delivery: a message may be lost, delayed, duplicated or reordered, and `send` never reports failure. A partition or a dead node shows up only as silence, which the core handles with timeouts.
- Messages are immutable typed records from `contracts`, so a duplicate can be the same instance. Serialization exists only in the real network adapter.

### Disk

- `Disk` works on byte files, one `Disk` per node: `append(file, bytes)` returning the offset, `sync(file)`, `read(file, offset, length)`, `size(file)`, `truncate(file, length)` and `list()`.
- `sync` is the only durability point. On a crash, synced bytes survive, and any prefix of the unsynced bytes may survive, which models torn and partial last writes. Storage detects these with a length and checksum on every record and truncates the torn tail on recovery.
- Corruption and misdirected writes are not modelled in this version.

### Execution and crashes

- Each node is a state machine with three handlers: `onStart` (recovery), `onMessage` and `onTimer`. There is no stop handler, because a crash gives no warning. Handlers run one at a time and produce output only through the ports.
- **Handlers never wait for another node.** The one synchronous call they make is to their own node's storage interface: in the simulator it returns at once, live it is a PostgreSQL transaction. Each node has its own event loop, so a slow database call delays only that node. (Open for DR-001: confirm the storage interface is synchronous.)
- A crash loses everything except synced `Disk` contents. A restart calls `onStart`, which rebuilds the node by replaying its log.
- No futures or callbacks in the core. Anything that waits keeps state and reacts to a later message or timer.

### What differs on the real deployment

- `api` runs one single-threaded event loop per node and calls the same handlers, with real implementations of `Clock`, `Random` and `Network`.
- **Storage differs:** on the real deployment the engine uses the PostgreSQL adapter behind the storage interface (DR-001), not the storage core over `Disk`. The parity tests (C8) check that the two behave the same.
- Because the ports and the storage interface are interfaces, the real deployment can record each handler call, each port result and each storage call with its result for chaos replay (DR-005), by wrapping them.
- Replays of recorded sessions run in the simulator runner, called from `api` after a session ends; the trace it writes is what the replay viewer shows.

### Enforcement

- `ArchitectureTest` in every core module bans the classes and methods listed under Scope.
- CI runs a fixed set of seeds twice and compares the SHA-256 of their traces. Any difference fails the build.

## Consequences

- Every bug the simulator finds is reproducible from its seed and becomes a permanent regression test.
- The core is event-driven with no blocking calls. That is harder to write at first, and some Java libraries cannot be used in it.
- The engine runs the same handlers in the simulator and live; only the ports and the storage implementation differ, and the parity tests cover the storage difference.
- Timers, IDs and incarnation numbers must be rebuilt from the log, so recovery code has to handle them explicitly.
- The determinism check costs one extra run of the CI seed set.

## Alternatives considered

- **Run the real system with real threads and inject faults (Jepsen style).** It finds bugs but cannot reproduce them reliably, so they cannot become regression tests.
- **Keep threads and control them with a deterministic scheduler or instrumented virtual threads.** Too much hidden machinery for a five-week project, and one uncontrolled library call breaks determinism.
- **Record and replay the nondeterminism instead of removing it.** It explains a failure after the fact but cannot explore new interleavings from a seed. (Chaos replay does record, but only on top of a core that is already deterministic.)
- **A record-level `Disk`** (append a record, read records). Simpler for storage, but it hides torn writes, which are exactly the crash bugs we want to find.
- **PostgreSQL behind `Disk`.** It would make storage identical in both worlds, but a SQL database cannot be modelled as byte files with torn writes; the storage interface is the right seam.
