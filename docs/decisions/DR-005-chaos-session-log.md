# DR-005: Chaos session log

- **Status:** Proposed
- **Date:** 2026-12-05

## Context

Live chaos mode (C9) injects faults into the running bank while bots keep paying: staff kill a shard, delay or duplicate messages and cut connections from the chaos panel, using Toxiproxy and a shard-kill endpoint, while the live invariant panel stays green. Each session is recorded and replayed step by step in the simulator with every invariant checked at every step (C10). This links the live demo to the proof, and it is the verification track's showpiece.

The session log is the format that connects the two. The live system writes it; the simulator reads it and replays the session exactly; the back-office replay viewer steps through it. Invariant 12 judges the result: a recorded session replayed in the simulator ends in the same state as the live run, with every invariant green throughout.

Forces and dependencies:

- **Two different worlds:** the live run uses Spring Boot, PostgreSQL, Kafka, real time and a real network between shards. The replay runs the same engine and storage code in one thread over the simulated `Clock`, `Random`, `Network` and `Disk` (DR-002).
- **What must be captured:** enough to reproduce the session exactly in the simulator, although the live system's threads, network timing and PostgreSQL commit order are not under our control.
- **Regression tests:** the plan makes every bug a permanent regression test, "its seed or its recorded session". This record decides which of the two carries that role for bugs found live.
- **Builds on:** DR-002 (the ports the replay drives), DR-003 (invariant 12 and the checker), DR-004 (the command and event types the log carries).
- **Who builds on it:** C9 (chaos panel and fault injection), C10 (recorder, replay and replay viewer, which works against this format from Day 0), C15 (automated chaos tests in CI), and the replay viewer in the back office, which also steps through simulator runs.
- After Day 0, changes to this record need all three approvals.

## Decision

**Record every node's inputs, and replay each node from them.** DR-002 makes each node a single-threaded state machine whose only inputs are its handler calls (`onStart`, `onMessage`, `onTimer`), the values its ports return (`Clock.now()`, `Random`) and the results of its storage calls. Given the same inputs in the same order, a node does the same thing. So the live system records, for every node, the exact sequence of inputs it saw, and the replay feeds each node that sequence in the simulator.

This makes the replay exact without controlling the live network's timing: whatever the network did (a dropped, delayed, duplicated or reordered message, a partition, a timeout) shows up as which messages and timers a node received, and in which order.

### What is recorded

- **Per node, in order:** every handler call with its argument (the message and its sender, or the timer key), every value a port returned during it, every storage call with its result, and every output it produced (messages sent, replies, entry groups appended).
- **Storage is recorded at the storage interface,** not at `Disk`, because live storage is the PostgreSQL adapter (DR-002). In the replay, each node's engine runs against a recorded-storage adapter that returns the recorded results and checks that every write matches the recorded one. The replay therefore tests the engine and the cross-shard protocol under the live run; the storage core is tested by the simulator's own seeds and the parity tests (C8).
- **Crashes and restarts** of each node, as inputs.
- **Faults started and healed** from the chaos panel, with their parameters. These are for the replay viewer and the session report; the replay itself doesn't need them, because their effects are already in the nodes' inputs, including the timeouts that make a stand-in approval legal (DR-003).
- **Client commands** are external inputs: they reach a shard as messages from the `api` ingress, which is not a recorded node. Every source (bots, the web app, the back office, the card network simulator) goes through it.

Recording happens where the inputs enter: the per-node event loop and the port adapters in `api` (DR-002), by wrapping the ports. Nothing in the core changes.

### Faults in live chaos mode

- **Message faults** (drop, delay, duplicate, reorder, partition between shards) are injected by our own network adapter in `api`, at the level of typed messages. This is what lets chaos mode duplicate and reorder messages as the plan promises, which Toxiproxy cannot do at the TCP level.
- **Toxiproxy** adds TCP-level faults (latency, bandwidth limits, connection resets) on the connections to PostgreSQL and Kafka.
- **Shard kill and start** go through the shard-kill endpoint.
- All three reach the replay the same way: as what the nodes received.

### Order across nodes

- Each record carries its node, a per-node sequence number and the live wall-clock time in milliseconds.
- The replay merges the nodes' sequences into one order that respects causality: a message between two recorded nodes is never delivered before the record of it being sent. Messages from the ingress have no send record and are delivered at their recorded position. Ties are broken by wall-clock time, then by node ID. Invariants are checked at every step of this merged order (DR-003), and every such step is a consistent cut because it respects causality.

### What "replays exactly" means

- **Each node's outputs in the replay match its recorded outputs**, step by step: the same messages, the same replies, the same entry groups.
- **The final state matches:** the entry groups the replay produces are exactly the ones appended live, so the balances they add up to are the same.
- The first output that differs is a **divergence**. It means the live code was not deterministic (for example a hash-ordering bug) or the replay runs different code, and the replay stops there and reports the node, the sequence number, the expected and actual output, and the last 50 trace events.

### Where and how

- **Storage:** one JSON Lines file per session, `sessions/<session-id>.jsonl`, on the server's data volume and downloadable from the back office. Each record is flushed as it is written.
- **Format:** the first line is the header; every other line is one record with a `type` field: `input` (a handler call with the port and storage results it saw), `output`, `crash`, `restart`, `fault`, `heal` or `end`.
- **Header:** format version, session ID, start time, git commit of the running code, topology (number of shards and which shard owns each account), and the initial state.
- **Initial state:** a session starts by resetting the demo to its fixture dataset, named in the header, so every node's state at the start is known. (Once consistent snapshots exist, B5, starting from a snapshot is an additive option.)
- **Ending a session:** stopping it from the chaos panel heals all faults, stops the bots and waits up to two minutes until every shard reports no pending transfers and its transit accounts at zero. It then writes the `end` record with the final balances. If that wait times out, the `end` record says so, and the replay still compares state, but transfer outcomes are not judged at quiescence.
- **Cut-short sessions:** if `api` crashes, the file has no `end` record. It still replays up to its last record, with every invariant checked; there is just no final state to compare.
- **Limits:** sessions run for at most 15 minutes, and the server keeps the 50 most recent.
- **Running replays:** `api` calls the simulator runner when a session ends (DR-002). The runner writes a trace, which the back-office replay viewer reads. Simulator runs produce the same trace format, so the viewer shows both through one reader.

### Versioning and old sessions

- The header carries `formatVersion`, and every record in a file follows its header. The record format changes additively: new record types and new fields with defaults. The replay refuses a major version it doesn't know, with a clear error.
- **A session replays exactly only against the code that recorded it**, because it contains every message between nodes. A session is therefore a proof about one version of the code, named in its header, not a permanent regression test.
- **A bug found in a session becomes a seed.** The fix's pull request includes a simulator seed, or a short scripted scenario, that reproduces the bug, and that is the permanent regression test. Following the rule that tests judging a layer come from someone else, the simulator's owner (or the fix's reviewer) finds the seed or writes the scenario, not the fix's author. The session file is attached to the bug's issue.

## Consequences

- The replay is exact for the engine and the protocol: each node does in the simulator exactly what it did live, with every invariant checked as DR-003 sets out, which is what invariant 12 asks for. Storage is replayed from its recorded results, so storage bugs are left to the seeds and the parity tests.
- It also catches nondeterminism in the live code: any hidden source of it shows up as a divergence.
- Chaos mode can offer every fault the simulator has, including duplicates and reordering.
- Recording every input makes session files larger, which is acceptable for sessions of at most 15 minutes on a demo dataset.
- Sessions are tied to the code version that recorded them. Long-term regression protection comes from seeds, which keep working across code changes.

## Alternatives considered

- **Record only commands, faults and each shard's commit order, and anchor faults to positions in the shards' logs** (the first draft of this record). It cannot anchor network faults between two shards, cannot fix the order in which destination shards receive saga messages, misses timer-driven outcomes such as expiries and saga timeouts, and needs timeouts forced by hand. It would report divergences that are not bugs.
- **Anchor faults to wall-clock times.** Simulated and live time don't match, so the replay would fault at different points.
- **Record only commands and outcomes, and accept a replay with the same final state.** Too weak to explain anything: a different interleaving can reach the same end state by luck.
- **Store sessions in PostgreSQL or Kafka.** Harder to download, diff and attach to an issue than a plain file.
- **Keep old sessions replaying against new code with migrations.** Every protocol change would need a migration of recorded messages, which is more work than writing the seed that reproduces the bug.
