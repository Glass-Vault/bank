# Glass Vault: three-way roadmap

Three tracks and one shared Day 0. Once the contracts and fakes exist, nobody waits for anybody, and anyone can run a step or two ahead. Every step has an ID (A1, B2, C3 and so on) that is a GitHub issue. It follows the [plan](PLAN.md): David owns the transaction engine, Radu storage and history, Cristi verification.

## How nobody waits

Every dependency between the three tracks goes through something that exists from Day 0, so nobody's work depends on a teammate finishing first.

- **Agreed interfaces:** the engine-to-storage interface, the simulator's I/O ports, the command and event types and the chaos session log format live in a shared `contracts` module from Day 0.
- **Fakes first:** Radu ships an in-memory storage fake on Day 0, so David builds the engine against it. Cristi's simulator drives his own reference ledger until the real engine and storage are merged.
- **Mocked APIs:** the OpenAPI spec generates a typed client and a mock server, so every screen can be built before its endpoint exists.
- **Owned folders:** each person has their own modules and screen routes, guarded by a `CODEOWNERS` file, so pull requests rarely touch the same files.
- **Swap points instead of hand-offs:** each fake is replaced by the real thing behind a config switch when it is ready. The owner of the real thing flips the switch; nobody blocks on it.

## Day 0: the contract pack

One session together, about three hours, before anyone writes feature code. This is the only point where all three of you need to be in the same room.

- [ ] Decision records 1 to 5 in `docs/decisions/`: engine to storage, the simulator's I/O boundary, the invariants and the reference ledger's API, commands and events, the chaos session log. (All three)
- [ ] Repo skeleton: Gradle modules `contracts`, `engine`, `storage`, `simulator`, `api`, plus the two web apps, Docker Compose and a CI workflow. (Cristi)
- [ ] Interfaces in `contracts`: the storage interface, the `Clock`, `Random`, `Network` and `Disk` ports, the command and event types. (David and Radu together)
- [ ] In-memory storage fake implementing the storage interface. (Radu)
- [ ] Reference ledger API skeleton. (Cristi)
- [ ] OpenAPI spec stubs, a generated TypeScript client and a mock server. (David)
- [ ] `CLAUDE.md` rules, `CODEOWNERS`, issue and pull request templates, ArchUnit boundary tests. (Cristi)
- [ ] Each person writes the specs for their week 1 steps in `docs/specs/`. (All three)

## The three tracks at a glance

| | Day 0 | Weeks 1–2: Must | Weeks 3–4: Should | Week 5: Could |
| --- | --- | --- | --- | --- |
| **David** (engine) | Together: decisions, contracts, fakes, repo, CI | Reservation primitive, engine on one node, payment APIs, home and send-money UI | Sharding and sagas, hot-account split, card payments and card sim, stand-in approval | Step-up approval, load tests |
| **Radu** (storage) | Together, plus the storage fake | Storage core over a fake disk, outbox in the same append, history API and screen | Consistent snapshots, PostgreSQL adapter, Kafka and notifications, two-view time travel | Proof of liabilities, transparency page, non-blocking snapshots |
| **Cristi** (verification) | Together, plus the repo skeleton | Invariant checker and reference ledger, simulator core, property tests, login, shells, end-to-end test | Network faults, storage parity tests, live chaos mode, replay, hosted demo | Audit log, held-payments review, reconciliation, chaos tests in CI |

Gate 1 (end of week 2): the simulator is green in CI on one node, and a customer can log in and send money. Gate 2 (end of week 4): faults pass and a recorded chaos session replays green. Gates are demos of `main`, not hand-offs.

## David: transaction engine

The engine core is hand-written; Claude Code does the API adapters and screens. Until Radu's storage core lands, everything runs on the in-memory storage fake.

| ID | Weeks | Step | Works against | Done when |
| --- | --- | --- | --- | --- |
| A1 | 1–2 | Reservation primitive: reserve, settle, partly settle, release, expire, as double-entry into reserved sub-accounts | Storage fake | Cristi's property tests against the reference ledger pass |
| A2 | 1–2 | Engine on one node: transfers, idempotency keys, no-overdraft check, two timestamps per entry | Storage fake | 1,000 simulator seeds green with crashes |
| A3 | 1–2 | Payment APIs in Spring Boot: transfer, balances, reservations, matching the OpenAPI spec | A2 | Contract tests pass |
| A4 | 1–2 | Home and send-money screens: balances, review step, safe against double taps | Mock API until A3 | Cristi's end-to-end test passes |
| A5 | 3–4 | Sharding and cross-shard sagas: source shard coordinates, transit accounts, recovery from the log | Perfect network until C7 | 1,000 seeds green with drops, duplicates and reordering |
| A6 | 3–4 | Hot settlement and fee accounts split across shards | A5 | No single shard takes most card traffic in simulator stats |
| A7 | 3–4 | Card payments and card network simulator: holds, partial and multiple captures, incremental authorizations, refunds, tolerance rule | A1 | Invariant 6 green across all card cases |
| A8 | 3–4 | Card screen: virtual card, holds, freeze, limits, live alerts | Polling until B7 | End-to-end card test passes |
| A9 | 3–4 | Stand-in card approval with a bounded overdraft | Shard kill in the simulator | Invariant 3, with its stand-in rule, green while a shard is down |
| A10 | 5 | Step-up approval for large payments, as a reservation, with two-factor codes | A1, C5 | End-to-end step-up test passes |
| A11 | 5 | Load tests with k6 and hot-account numbers in the README | A6 | p99 and throughput published with the machine stated |

## Radu: storage and history

The log and snapshots are hand-written plain Java over the `Disk` port; PostgreSQL, Kafka and the screens come after. Until Cristi's simulated disk exists, an in-memory disk stands in.

| ID | Weeks | Step | Works against | Done when |
| --- | --- | --- | --- | --- |
| B1 | Day 0 | In-memory storage fake implementing the agreed interface | — | David can build A1 and A2 against it |
| B2 | 1–2 | Storage core: append-only log, balances per shard, atomic append, read balance at sequence N | In-memory disk until C3 | Crash and restart in the simulator loses nothing committed |
| B3 | 1–2 | Event formats and an outbox row written in the same append as the entries | B2 | Every committed transfer has exactly one outbox row |
| B4 | 1–2 | History API and history screen, read from the log | Mock API until the endpoint lands | Cristi's end-to-end test shows the payment in history |
| B5 | 3–4 | Consistent snapshots with pause-and-settle epochs | Single-shard snapshots until A5 | Invariant 7 green under network faults |
| B6 | 3–4 | PostgreSQL adapter for the real deployment | B2 semantics | Cristi's parity tests pass in CI |
| B7 | 3–4 | Kafka publisher from the outbox, history read model, live notifications over WebSocket, catching-up state | B3 | Invariant 8 green; with Kafka down, history shows it is catching up |
| B8 | 3–4 | Two-view time travel: as-of queries by event time and by recorded time, slider and toggle screen | Two timestamps from A2 | Invariant 9 green for both views |
| B9 | 5 | Proof of liabilities: salted Merkle sum tree, split leaves, negative balances, built from a snapshot, inclusion proof API | B5 | Invariant 10 green; proofs verify in the browser |
| B10 | 5 | Transparency page: liabilities root, own proof check, audit chain head, live invariant status | B9, C12 | A customer verifies their own balance end to end |
| B11 | 5 | Non-blocking snapshots, only if pause-and-settle is solid | B5 | Invariant 7 still green, with no pause |

## Cristi: verification

The simulator scheduler, the invariant checker and the reference ledger are hand-written; Claude Code does the infrastructure, the screens and the test scaffolding. The simulator drives the reference ledger until the real engine and storage are merged.

| ID | Weeks | Step | Works against | Done when |
| --- | --- | --- | --- | --- |
| C1 | Day 0 | Repo skeleton, CI, Docker Compose, `CLAUDE.md`, `CODEOWNERS`, ArchUnit boundary tests | — | Everyone can open a pull request that runs CI |
| C2 | 1–2 | Reference ledger and invariant checker, invariants 1 to 6 first | — | The checker passes on the reference ledger and catches seeded bugs |
| C3 | 1–2 | Deterministic simulator: seeded scheduler, simulated clock and disk, crash and restart, workload generator with retries | Reference ledger until A2 and B2 | The same seed gives the same trace; a short seed sweep runs in CI |
| C4 | 1–2 | Property tests with jqwik that compare any engine with the reference ledger | C2 | They are the done-when for A1 and A2 |
| C5 | 1–2 | Login with Keycloak, the design system and both app shells | Dev login stub until done | Everyone can add pages to ready routes |
| C6 | 1–2 | End-to-end test: log in, send money, see it in history | Mock API until A4 and B4 | Green in CI |
| C7 | 3–4 | Network faults in the simulator: drop, delay, duplicate, reorder, partition | C3 | David's sagas run under faults |
| C8 | 3–4 | Storage parity tests with Testcontainers: PostgreSQL adapter against simulated storage | B6 | Run in CI on every push |
| C9 | 3–4 | Live chaos mode: message faults in the network adapter, Toxiproxy, shard-kill endpoint, bot traffic, chaos panel, live invariant panel | Per-shard checks until B5 | A shard dies in the demo and the panel stays green |
| C10 | 3–4 | Chaos session recorder, deterministic replay in the simulator, replay viewer | Session log format from Day 0 | Invariant 12 green for every recorded session |
| C11 | 3–4 | Hosted demo with demo logins and a nightly reset | C1 | A public link works |
| C12 | 5 | Hash-chained audit log with a head API for the transparency page | B2 | Invariant 11 green |
| C13 | 5 | Payments held for review: a simple rule and a review queue screen | A1 | A held payment is released or rejected end to end |
| C14 | 5 | Clearing house simulator and nightly reconciliation report | A3 | The report lists every injected mismatch |
| C15 | 5 | Automated chaos tests in CI | C9 | Run on every merge to `main` |

## Swap points

Each fake is replaced behind a config switch when the real thing passes its done-when check. The owner of the real thing flips the switch.

| Used first | Replaced by | Switch when | Who flips it |
| --- | --- | --- | --- |
| In-memory storage fake | Storage core (B2) | B2 survives crash and restart in the simulator | Radu |
| Reference ledger inside the simulator | Real engine and storage (A2 with B2) | A2 passes the property tests | Cristi |
| Perfect network in the simulator | Network faults (C7) | C7 is merged | Cristi |
| Mock API server | Real endpoints | Each endpoint is merged | Endpoint owner |
| Dev login stub | Keycloak (C5) | C5 is merged | Cristi |
| Polling for updates | Live notifications (B7) | B7 is merged | Radu |
| Per-shard checks on the live panel | Consistent snapshots (B5) | B5 is merged | Cristi |
| Single-node engine | Sharded engine (A5) | 1,000 seeds green with network faults | David |

## Rules of the road

- **Ahead of schedule:** keep going down your own track into next week's steps. Never take a teammate's step without asking them.
- **Behind schedule:** say so at the check-in and drop your own Could haves first. Nobody waits for you, because the fakes keep them moving.
- Small pull requests, merged at least daily; `main` is always green. Unfinished screens go behind feature flags.
- Changes to `contracts` need all three approvals and stay additive: add fields, never rename or remove them.
- Reviews rotate: David reviews Radu, Radu reviews Cristi, Cristi reviews David. Everyone reviews `contracts`.
- Gates at the end of weeks 2 and 4 are a demo of `main`, not a blocker. A failed Must have becomes its owner's first job the next week; the others carry on.
- A one-line update in the group chat each day you work, and a 15-minute check-in each week.

## GitHub issues and Claude Code

- Issue titles start with the step ID, for example "C3: Deterministic simulator". Each body holds the step, what it works against, the done-when check and its dependencies.
- Labels: the owner (`david`, `radu`, `cristi`), the priority (`must`, `should`, `could`) and the layer (`engine`, `storage`, `verification`, `frontend`, `infra`).
- Milestones: Day 0, Weeks 1–2, Weeks 3–4 and Week 5. Each gate is the end of a milestone.
- Pull requests close their issue with "Closes #N", so the milestone view is the progress report.
- Each person starts a Claude Code session with: "Read docs/PLAN.md and docs/ROADMAP.md. I am Cristi, track C. Work on issue C3: write the spec in docs/specs first, wait for my approval, then build it with tests and open a pull request." For hand-written core steps, ask Claude to review your code against the spec instead of writing it.
