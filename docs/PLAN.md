# Glass Vault: project plan

> Living version with diagrams: the team's Claude doc. This file is the repo copy; the roadmap is in [ROADMAP.md](ROADMAP.md).

## The pitch

Glass Vault is a working digital bank for a clearly fictional brand, built around one thesis: a bank that proves to its customers that their money is right. Every feature passes one filter: it either moves money in a way that is hard to get right, or shows that it was done right. Everything else is cut.

The core is a sharded double-entry ledger, tested by a deterministic simulator that crashes nodes and drops, duplicates and reorders messages. Around it: realistic card payments that keep working when a shard dies, two-view time travel through any account, a transparency page with a proof of liabilities, and a live chaos mode whose sessions replay step by step in the simulator.

Team: David owns the transaction engine, Radu storage and history, Cristi verification. Timebox: about five weeks, until mid-January. Each owner hand-writes the core logic of their layer; Claude Code writes adapters, UI and boilerplate.

## Design decisions

These decide whether the core works and whether the simulator can test it. Each becomes a short decision record in `docs/decisions/` before any code.

1. **Shard-to-shard messaging stays out of Kafka.** The cross-shard protocol and the saga coordinator are part of the ledger cluster, so the simulator covers them. Each transfer is coordinated by the shard it starts on, with its state in that shard's own log; recovery after a crash is replaying that log. Kafka only feeds what comes after the ledger: history, notifications, review signals.
2. **One reservation primitive for everything pending.** Card holds, payments held for review, step-up approval and outgoing payments in transit are all "set money aside, then settle or release". It is built once, as real double-entry entries into a reserved sub-account, and one set of invariants covers all of them.
3. **Consistent snapshots across shards.** Summing shards at different moments shows money missing or doubled mid-transfer. First version: at each epoch, briefly pause new sagas, let in-flight ones settle into per-shard-pair transit accounts, then snapshot. A non-blocking version only if time is left. The live invariant panel and the daily published total both read from these snapshots.
4. **Hot accounts are split from the start.** The bank's settlement and fee accounts are spread as sub-accounts across shards, so card captures and fees don't pile onto one shard.
5. **Card stand-in approval.** The card network expects an answer before a timeout. If the account's shard is down, small payments are approved within a limit and settled when it returns. Because the balance is unknown at that moment, a bounded stand-in overdraft is an explicit rule, booked as money the customer owes the bank.
6. **Two timestamps on every entry.** Each entry records when it happened and when the bank recorded it, and corrections are new entries, never edits. This is part of the engine-to-storage interface and makes two-view time travel possible.
7. **Storage runs inside the simulator.** The log, balances and snapshots are plain Java writing through a disk interface the simulator replaces and crashes. PostgreSQL is an adapter for the real deployment only, so it gets its own parity and chaos tests.

## The product

Customers use a web app; staff use a back-office console. Every feature moves money through the ledger or shows that it was moved correctly.

Customers can:

- Log in and see their accounts with booked, reserved and available balances.
- Send money to other customers. A double tap or a dropped connection never pays twice, and large payments need step-up approval.
- Use a virtual card with the simulated card network: holds, partial and multiple captures, incremental authorizations, refunds and tips; freeze it and set limits.
- Browse their history and drag a time slider, switching between "as it really was" and "as the bank knew it then".
- Check on the transparency page that their balance is counted in the bank's published liabilities, next to the head of the untampered audit chain.

Staff can:

- Look up accounts and every ledger entry behind a payment.
- Release or reject payments held for review.
- Run live chaos mode: kill a shard, delay or duplicate messages and cut connections while bots keep paying and the invariant panel stays green.
- Replay any recorded chaos session step by step in the simulator's replay viewer.
- Read reconciliation reports against the simulated clearing house (Could have).

A hosted demo with demo logins and a nightly reset lets anyone try it without cloning the repo.

## Architecture

Three layers, one owner each: the engine moves money, storage records it, and verification drives both under faults and judges them. Spring, Kafka and PostgreSQL stay at the edges, so the simulator controls everything in between.

```mermaid
flowchart TB
    CUST["Customer web app<br/>home, pay, card, history, time travel"]
    BO["Back-office console<br/>lookup, review, chaos panel, replay"]
    ENG["Transaction engine (A · David)<br/>reservations, sagas, cards, stand-in approval"]
    STO["Storage and history (B · Radu)<br/>log, balances, snapshots, time travel, liabilities proof"]
    BUS["Event bus<br/>Kafka, after the ledger only"]
    RM["Read models<br/>history, alerts"]
    VER["Verification (C · Cristi)<br/>deterministic simulator, fault injection,<br/>invariant checker, reference ledger, chaos replay"]
    CUST --> ENG
    BO --> STO
    ENG -- writes --> STO
    STO -- outbox --> BUS
    BUS --> RM
    VER -- drives, checks --> ENG
    VER -- drives, checks --> STO
```

Inside the ledger cluster, shards talk directly to each other, and the shard a transfer starts on coordinates it. Storage writes an outbox row in the same transaction as the entries; from there Kafka feeds the history read model and live notifications. In the simulator, the same engine and storage code runs in one thread over a fake network, clock and disk.

## Features that prove the thesis

Each feature either moves money in a way that is hard to get right, or shows that it was done right.

1. **Realistic card payments (David).** Holds, partial and multiple captures, incremental authorizations for hotels and car rental, refunds after capture, and captures slightly above the hold for tips and fuel, within an explicit tolerance rule. All built on the reservation primitive.
2. **Stand-in approval (David's showpiece).** A shard dies mid-demo, cards keep working within limits, and the books balance once it returns.
3. **Two-view time travel (Radu's showpiece).** A toggle between "as it really was" and "as the bank knew it then": a late capture appears in the past in one view and not in the other. Always computed from the ledger log, never from read models.
4. **Proof of liabilities (Radu).** A daily Merkle sum tree over customer balances, built from a consistent snapshot. Leaves are salted and each balance is split across several leaves so proofs reveal little about neighbours; negative balances are handled explicitly. Each customer's browser checks their own inclusion proof. It proves what the bank owes, not that it holds the assets to cover it.
5. **Transparency page (Radu, with Cristi's audit chain).** One checkable statement: the liabilities root and the head of the hash-chained audit log, side by side. Here is what we owe, and here is our untampered history.
6. **Live chaos mode with deterministic replay (Cristi's showpiece).** Faults are injected into the running bank while bots pay. Each session is recorded as a command log and replayed in the simulator with every invariant checked at every step, linking the live demo to the proof.
7. **Honest Kafka outages (Radu).** When Kafka is down, history shows that it is catching up while the ledger balance stays right: the difference between the source of truth and the read models.

## Invariants it must always keep

Cristi owns this list and the reference ledger; all three agree on it, because it judges everyone's work. The simulator checks the invariants after every step; on the real deployment, the live panel checks them on consistent snapshots.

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

## The UI

Each person builds the screens for their own layer on one shared design system: a mobile-first customer app and a desktop back-office console. The brand is clearly fictional, with its own name, logo and colours, and fake data only.

| Screen | App | Owner |
| --- | --- | --- |
| Login and two-factor | Customer | Cristi |
| Home: accounts with booked, reserved and available balance | Customer | David |
| Send money, with review and step-up approval | Customer | David |
| Card: virtual card, holds, freeze, limits, live alerts | Customer | David |
| History with live updates and a catching-up state | Customer | Radu |
| Time travel: slider and two-view toggle | Customer | Radu |
| Transparency page: liabilities root, own proof check, audit head, invariant status | Customer | Radu |
| Account lookup and ledger explorer | Back office | Cristi |
| Review queue for held payments | Back office | Cristi |
| Chaos panel: faults, bot traffic, live invariant panel | Back office | Cristi |
| Replay viewer: step through any simulator run or chaos session | Back office | Cristi |

Cristi sets up the design system and both app shells in week 1, so everyone builds pages into ready-made routes.

## Testing strategy

The simulator proves the design; the other layers prove the real system behaves like the simulated one. Tests that judge a layer never come from that layer's owner or their Claude session.

| Layer | What it checks | Owner |
| --- | --- | --- |
| Deterministic simulation | All invariants under crashes, drops, duplicates, reordering and stand-in approval; thousands of seeds a night | Cristi |
| Chaos replay | Recorded live sessions replayed step by step | Cristi |
| Property-based (jqwik) | Random payment and card sequences against the reference ledger | Cristi |
| Storage parity (Testcontainers) | The PostgreSQL adapter behaves like simulated storage: atomic appends, reads at sequence N, recovery | Cristi |
| Contract | Web apps and backend agree on the OpenAPI spec | Each owner |
| End-to-end (Playwright) | Log in, pay, use a card, release a held payment, in a real browser | Cristi |
| Chaos on the real deployment (Toxiproxy) | The live invariant panel stays green under faults | Cristi |
| Load (k6) | Throughput, p99 latency and the hot-account split | David |

Every bug becomes a permanent regression test: its seed, or for a bug found in live chaos mode, a seed that reproduces it (see DR-005). The good ones get a write-up crediting two people: the owner of the code and the owner of the tool that found it.

## Tech stack

| Part | Choice | Why |
| --- | --- | --- |
| Engine, storage core, simulator | Plain Java 21, no framework | Deterministic; the simulator replaces every clock, network and disk call |
| Ledger cluster | Shards talking directly over a small protocol; the source shard coordinates each saga | The simulator covers the whole protocol |
| Real storage | PostgreSQL per shard, as an adapter | Atomic appends on the real deployment |
| Product services | Spring Boot 4 | Payment APIs, auth and back office |
| Event bus | Kafka through a transactional outbox, after the ledger only | History, read models and notifications; never shard-to-shard |
| Identity | Keycloak (OpenID Connect, two-factor codes) | Real login without custom password handling |
| Web apps | React, TypeScript, Vite, TanStack Query | Typed client generated from OpenAPI |
| Proof of liabilities | Salted SHA-256 Merkle sum tree in Java; proof check in TypeScript | The customer's browser verifies, not the server |
| Fault injection | Message faults in our own network adapter, Toxiproxy for database and Kafka connections, a shard-kill endpoint, a chaos session recorder | Live chaos mode and deterministic replay |
| Tests | JUnit 5, jqwik, Testcontainers, Playwright, k6 | See the testing strategy |
| Local run, CI, demo | Docker Compose, GitHub Actions, one small cloud server | One command to run; tests and a simulator run on every push; nightly demo reset |

Spring, Kafka and PostgreSQL never enter the engine, the storage core or the simulator.

## Building it with Claude Code

Each owner hand-writes the core logic of their layer, because that is what interviewers will ask about: the reservation primitive and sagas (David), the log and snapshots (Radu), the simulator scheduler and invariant checker (Cristi). Claude Code writes adapters, UI, API plumbing and boilerplate.

- **Specs before code:** every feature starts as a short spec with its API, events, invariants and acceptance tests.
- **Rules in `CLAUDE.md`:** no framework in the core, money in minor units, idempotency keys on every write, no secrets in the repo. ArchUnit tests in CI enforce the module boundaries.
- **One layer per person,** each in their own branch or git worktree, against the agreed interfaces.
- **Independent judging:** tests that judge a layer come from someone else, never from the owner's Claude session.
- **Every pull request is reviewed** by another person, and its author can explain every file in it.
- **Keep a log** of what Claude got wrong and how the tests caught it.

## Scope by MoSCoW

The Must haves give a working, proven bank on one shard after two weeks; the showpieces land in the Should haves; the Could haves are the cut list.

| Feature | Owner | Priority | Why |
| --- | --- | --- | --- |
| Reservation primitive: reserve, settle, release as double-entry into reserved sub-accounts | David | Must | Everything pending builds on it |
| Engine on one node: transfers, idempotency, no overdraft, two timestamps per entry | David | Must | The basic money loop |
| Storage core: append-only log, balances, atomic append over a disk interface; in-memory fake on day 1 | Radu | Must | Records everything; runs inside the simulator |
| Deterministic simulator: seeded scheduler, simulated clock and disk, crashes and restarts | Cristi | Must | The differentiator |
| Invariant checker and reference ledger | Cristi | Must | The independent judge |
| Payment APIs and send-money screen | David | Must | The first thing a demo shows |
| History screen read from the log | Radu | Must | Customers see their money move |
| Login (Keycloak), design system and both app shells | Cristi | Must | Everyone builds pages into ready routes |
| Docker Compose, CI with tests and a short simulator run | Cristi | Must | One command to run; every push checked |
| README: architecture, how to run, first bug write-ups | All | Must | What engineers actually read |
| Sharding and cross-shard sagas coordinated by the source shard, with transit accounts | David | Should | The hardest invariant: every transfer resolves |
| Hot settlement and fee accounts split across shards | David | Should | Avoids one overloaded shard |
| Card payments: holds, partial and multiple captures, incremental authorizations, refunds, tolerance rule; card network simulator; card screen | David | Should | The strongest banking story |
| Stand-in card approval with a bounded overdraft | David | Should | David's showpiece |
| Network faults in the simulator: drop, delay, duplicate, reorder | Cristi | Should | Needed to test sagas |
| Consistent snapshots: pause-and-settle epochs | Radu | Should | Live checks without false alarms |
| PostgreSQL adapter | Radu | Should | The real deployment |
| Outbox, Kafka, history read model, live notifications, catching-up state | Radu | Should | Events after the ledger, shown honestly |
| Two-view time travel | Radu | Should | Radu's showpiece |
| Live chaos mode: chaos panel, bot traffic, live invariant panel | Cristi | Should | The demo GIF |
| Chaos session recording, deterministic replay and replay viewer | Cristi | Should | Cristi's showpiece: links the demo to the proof |
| Hosted demo with demo logins and a nightly reset | Cristi | Should | Recruiters click a link |
| Proof of liabilities and the transparency page | Radu | Could | The feature no ordinary bank app has |
| Hash-chained audit log, head published on the transparency page | Cristi | Could | Tamper evidence |
| Payments held for review, with a simple rule and a review queue | Cristi | Could | Reuses the reservation primitive |
| Step-up approval for large payments, with two-factor codes | David | Could | Reuses the reservation primitive |
| Clearing house simulator and nightly reconciliation | Cristi | Could | Payments leaving the bank, checked |
| Load tests and hot-account numbers | David | Could | Measured p99 and throughput |
| Non-blocking snapshots | Radu | Could | Only if pause-and-settle works first |
| Automated chaos tests in CI | Cristi | Could | Real system checked on every run |
| Payment requests | — | Won't | Every banking app has it |
| Scheduled and recurring payments | — | Won't | Nothing new about money correctness |
| Standalone fraud rules engine | — | Won't | Kept only as held-for-review payments |
| Tracing and Grafana dashboards | — | Won't | Setup work, little to explain; only if time is left |
| Spending insights, statements, chat assistant | — | Won't | Every bank has them |
| Native mobile app, microservices or Kubernetes, multiple currencies | — | Won't | Cost without new learning |
| Real money, real bank connections, real identity checks | — | Won't | Fake data only, for legal and safety reasons |

### Schedule

Two weeks of Must haves, two of Should haves and one of Could haves, with a gate at the end of weeks 2 and 4.

| Weeks | Priority | Gate at the end |
| --- | --- | --- |
| 1–2 | Must have | Gate 1: the simulator is green in CI on one node, and a customer can log in and send money |
| 3–4 | Should have | Gate 2: sagas, cards and snapshots pass the simulator with network faults, and a recorded chaos session replays green |
| 5 | Could have | Anything unfinished is dropped, not rushed |

The weeks assume a few focused hours a day each, with lighter weeks around exams. Never drop a Must have for a Should or Could have, and never merge while tests or simulator runs fail.

## Who owns what

Each person owns one layer from top to bottom: its core, its adapters, its screens and its showpiece. Whole layers can be swapped, but a layer is never split between two people.

| | David (A) | Radu (B) | Cristi (C) |
| --- | --- | --- | --- |
| Layer | Transaction engine | Storage and history | Verification |
| Hand-written core | Reservation primitive, cross-shard sagas, crash recovery | Append-only log, balances, consistent snapshots | Deterministic simulator, invariant checker, reference ledger |
| Also builds | Payment APIs, card payments and card network simulator, hot-account split, step-up approval | PostgreSQL adapter, outbox and Kafka, read models, live notifications, proof of liabilities | Fault injection, chaos recorder and replay, audit log, review queue, reconciliation |
| Screens | Home, send money, card | History, time travel, transparency page | Login, back office: lookup, review queue, chaos panel, replay viewer |
| Shared setup | Load tests | Event formats | Design system and shells, Docker Compose, CI, hosted demo |
| Showpiece | Stand-in card approval during outages | Two-view time travel and the transparency page | Live chaos mode with deterministic replay |

Fallback: the engine is the heaviest layer. If it turns out too big, cards move to Radu; they build on the reservation primitive, so they move cleanly.

### Interfaces to agree first

All three write these as short decision records before any code. Until the real engine and storage exist, each layer works against an in-memory fake of the other.

1. **Engine to storage:** append entries atomically, read a balance at sequence N, open and close a reservation, how a reservation looks in the entries, and the two timestamps on every entry. This is the boundary most likely to cause friction, so it goes first.
2. **The simulator's I/O boundary:** every source of time, randomness, network messages and disk writes goes through interfaces the simulator can replace.
3. **The invariant list and the reference ledger's API:** Cristi owns them, all three agree.
4. **Commands and events:** the shared types, money in minor units, idempotency keys on every write, and the outbox event format.
5. **The chaos session log:** what the live system records so the simulator can replay it.

### Working rules

- The repo lives at `Glass-Vault/bank`, public, in a free GitHub organization with all three as owners. Everyone commits from their own account, and each pins the repo to their profile.
- Secrets never go in the repo: GitHub's encrypted secrets and a git-ignored `.env` only.
- The owner decides inside their layer; changes to the shared interfaces need all three.
- Reviews rotate, so everyone can answer questions about any part.
- A 15-minute weekly check-in compares features delivered against the MoSCoW list, never commit counts.
- The README has a Team section in the same format for everyone, and every bug write-up credits both the code's owner and the tool's owner.

## CV bullets and interview stories

Each person leads with their own layer and mentions the team once. Drafts, with brackets to fill from real results only:

- **David:** *Built the transaction engine of Glass Vault, a sharded double-entry bank built in a team of three (Java 21, Spring Boot, Kafka, PostgreSQL, React): cross-shard sagas, one reservation primitive behind card holds and pending payments, and stand-in card approval that keeps cards working when a shard fails; verified across [N] deterministic simulation runs.*
- **Radu:** *Built the storage and history layer of Glass Vault, a sharded double-entry bank built in a team of three (Java 21, Spring Boot, Kafka, PostgreSQL, React): an append-only ledger log with consistent cross-shard snapshots, two-view bitemporal time travel, and a Merkle-sum-tree proof of liabilities that customers verify in their browser.*
- **Cristi:** *Built the deterministic simulation and fault-injection runtime that verified Glass Vault, a sharded double-entry bank built in a team of three (Java 21, Spring Boot, Kafka, PostgreSQL, React); [N] simulated runs and replays of live chaos sessions found [K] correctness bugs in the engine and storage layers.*

Interview stories the project gives you:

- A bug the simulator found that nobody would find by hand: the seed, the events, the fix.
- One reservation primitive behind card holds, held payments, step-up approval and payments in transit.
- Stand-in approval: what a bank does when it cannot see the balance.
- Why summing shards naively shows money missing, and how snapshots fix it.
- Time travel: as it really was, against as the bank knew it.
- Proof of liabilities: what it proves, and what it does not.
- Chaos replay: turning a live demo into a reproducible proof.
- Built with Claude Code: what you wrote by hand, and how independent tests caught Claude's mistakes.

## Risks and honest limits

The biggest risk is depth: fewer features, but each one is hard, and the core of every layer is hand-written.

| Risk | What to do |
| --- | --- |
| The engine layer is too big for one person | Move cards to Radu (see the fallback); never split a layer |
| The engine-to-storage interface keeps changing | Write decision record 1 first; changes need all three; in-memory fakes from day 1 |
| The PostgreSQL adapter behaves differently from simulated storage | Parity tests in CI and chaos tests on the real deployment |
| Snapshots turn out harder than expected | Pause-and-settle first; non-blocking only if time is left |
| Stand-in overdrafts or tip captures get flagged as bugs | Both are explicit rules in the invariant list |
| Hand-writing the core is slower | Cut from the Could haves first; Claude Code keeps the rest fast |
| Someone cannot explain code they did not type | Rotating reviews and a weekly walkthrough of each layer |
| It looks like a real bank | Fictional brand and fake data; call it a personal project everywhere |
| Security claims get questioned | Describe what was built and what was left out; never call it bank-grade |

Say openly in the README and in interviews that it was built with Claude Code, and which parts each of you wrote by hand. It has no real users and handles no real money: it shows how a bank's core works and how you proved it.
