# Glass Vault

@README.md
@CONTRIBUTING.md

Read `docs/PLAN.md` (design decisions, invariants, ownership) and `docs/ROADMAP.md` (step IDs, swap points, rules of the road) when a task touches design, scope or another track.

## Project

Glass Vault is a working digital bank for a fictional brand that proves its customers' money is right: a sharded double-entry ledger tested by a deterministic simulator that crashes nodes and drops, duplicates and reorders messages. Fake data only, no real money.

Team and tracks:

- **Track A, transaction engine:** David Ionescu-Mircea
- **Track B, storage and history:** Radu Stefan Malmare
- **Track C, verification:** Andrei-Cristian Calin

## Commands

Run from the repo root. On Windows PowerShell use `.\gradlew.bat` instead of `./gradlew`.

```bash
./gradlew build                                                # everything: compile, tests, ArchUnit, boundary check
./gradlew :engine:test                                         # one module's tests
./gradlew :engine:test --tests dev.glassvault.engine.ArchitectureTest   # one test class
./gradlew verifyModuleBoundaries                               # build-level boundary check only
./gradlew :api:bootRun                                         # api on :8080, health at /actuator/health

npm ci                                                         # install all web workspaces
npm run lint                                                   # all workspaces (also: npm test, npm run build)
npm test -w @glass-vault/customer                              # one workspace (also: run lint, run build)
npm test -w @glass-vault/customer -- src/App.test.tsx          # one test file
npm run dev -w @glass-vault/customer                           # http://localhost:5173
npm run dev -w @glass-vault/backoffice                         # http://localhost:5174
npm run generate:api                                           # regenerate the TypeScript client after changing the OpenAPI document
npm run mock                                                   # mock API from the OpenAPI examples on http://localhost:4010

cp .env.example .env                                           # once, before compose
docker compose up -d --wait                                    # PostgreSQL :5432, Kafka :9092, Keycloak :8081
docker compose down
```

Before saying work is done, run `./gradlew build` and, if `web/` changed, `npm run lint && npm test && npm run build`.

## Architecture

| Module | Holds | May depend on |
| --- | --- | --- |
| `contracts` | Storage interface, `Clock`/`Random`/`Network`/`Disk` ports, command and event types | Nothing but the JDK |
| `engine` | Reservations, transfers, sagas, card logic | `contracts` |
| `storage` | Append-only log, balances, snapshots | `contracts` |
| `simulator` | Seeded scheduler, simulated clock/network/disk, faults, reference ledger, invariant checker | `contracts`, `engine`, `storage` |
| `api` | Spring Boot services, HTTP API, adapters | Any module |

- Spring, Kafka and PostgreSQL live only at the edges (`api` and adapters). Never in `contracts`, `engine`, `storage` or `simulator`.
- In the core modules, all time, randomness, network and disk access goes through the `contracts` ports. No `System.currentTimeMillis`, `Instant.now`, `new Random`, threads, sockets or files directly: the simulator must be able to replace every one.
- Base package is `dev.glassvault.<module>`.
- The rules are enforced by `ArchitectureTest` in each core module and by `buildSrc/src/main/kotlin/module-boundaries.gradle.kts`. Keep the two in step with this table and with CONTRIBUTING.md.

## Conventions

- Java 21. Money is a `long` in minor units; never `double` or `float`.
- Every write command carries an idempotency key and is applied at most once.
- Java tests: JUnit Jupiter and ArchUnit. Property tests will use jqwik.
- Web tests: Vitest and Testing Library.

## Workflow

- At the start of a task, check the current state:
  - `gh issue list --state all --milestone "<milestone>"`. Milestones are `Day 0`, `Weeks 1–2`, `Weeks 3–4` and `Week 5`; the weeks use an en dash.
  - `git log --oneline -20`
  - `docs/decisions/`
- Every roadmap step is an issue whose title starts with its ID, such as "C3: Deterministic simulator". Read or write its spec in `docs/specs/` first, and wait for approval before writing code.
- Core logic is written by the layer's owner:
  - the reservation primitive and sagas (engine);
  - the log and snapshots (storage);
  - the simulator scheduler, reference ledger and invariant checker (simulator).

  For these, review the owner's code against the spec, point out bugs and suggest tests. Don't write the implementation unless explicitly asked.
- Tests that judge a layer come from someone other than that layer's owner.
- Use one branch per issue and small commits with imperative messages.
- The PR title is `<ID>: <title>`. The body follows `.github/pull_request_template.md` and ends with `Closes #N`.
- Never push to `main`. Never push or open a PR without asking first.
- Changes to `contracts`, to the module boundary rules or to an accepted decision record are additive only and need approval from all three.

## Never

- Commit secrets or `.env`.
- Add a framework or infrastructure library to `contracts`, `engine`, `storage` or `simulator`.
- Add co-author trailers, tool-generated footers or any other attribution to commits, PRs, issues or comments. The project settings already turn it off; keep it that way.
- Rewrite history on shared branches: no force-push, no rebasing pushed commits.
- Skip, disable or weaken a failing test or check to make CI pass. Fix the cause or ask.

## Gotchas

- jest-dom matchers are registered with `expect.extend(matchers)` in each app's `src/test/setup.ts`. The one-line `import '@testing-library/jest-dom/vitest'` fails on a fresh install (cold Vitest cache), so don't switch back to it.
- `.gitattributes` forces LF, so Windows needs `git config core.autocrlf input`.
- Node 22.22 or newer is required (Vitest 5 and jsdom 31).
- TypeScript is pinned to `~6.0` because typescript-eslint doesn't support 7 yet. Don't bump it with the Vite template.
- JUnit 6 comes from Spring Boot 4's BOM (`gradle/libs.versions.toml`). Upgrade both together.
- Keycloak runs on 8081 so that 8080 stays free for `api`.
- The OpenAPI document is `api/src/main/resources/openapi.yaml`. After changing it, run `npm run generate:api` and commit `web/api-client/src/schema.ts`, or CI fails.
- `openapi-typescript` declares a peer of TypeScript 5, so it lives in `web/api-client/codegen` with its own lockfile, outside the workspaces. Don't add it to a workspace or turn on `legacy-peer-deps`.
- Prism serves paths without the `/api` prefix; the customer app's Vite proxy strips it for the mock.
- Prism needs Node 24.18 or newer. `npm run mock` checks it first and stops below that; on Node 22 use `docker compose --profile mock up -d api-mock`.
- `docker compose` refuses to start without `.env`: copy `.env.example` first.
