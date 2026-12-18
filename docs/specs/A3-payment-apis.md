# A3: Payment APIs

> **Status: draft for David's approval.** Choices not already fixed by DR-001 to DR-004, the D0.3 spec or the A2 spec are marked **(proposed)** and listed again under "Open questions".

## Goal

Serve the D0.3 contract from the real engine: Spring Boot endpoints in `api` for the caller's accounts and balances and for transfers, backed by the A2 engine node running in the same process. The web apps then switch from the mock to the real API ("Mock API server" swap point in the roadmap). The controllers stay thin: every business rule lives in the engine.

Built with Claude Code (not core code). David reviews every file and can explain it.

## Issue

[#10](https://github.com/Glass-Vault/bank/issues/10). Blocked by #9 (A2) and #3 (D0.3). Part of the week 1 specs, #5 (D0.5). Unblocks switching #11 (A4) and #19 (C6) from the mock to the real API.

## Scope

**In A3:** `listAccounts`, `createTransfer` and `getTransfer` from `openapi.yaml`; running the engine node inside `api`; the `Idempotency-Key` handling; the problem responses; a development login stub; development fixture data; contract tests.

**Not in A3:**

- `listHistory`: Radu's B4.
- **Reservation endpoints (proposed):** the issue lists them, but D0.3 has none and customers never create holds: card holds come from the card network adapter (A7), held payments from C13 and step-up from A10. Each of those adds the endpoints it needs.
- Keycloak tokens (C5), the PostgreSQL adapter (B6) and more than one shard (A5).

## API

### How `api` runs the engine (proposed)

DR-002's "real deployment", in its first version:

- **One node, `shard-1`,** an `EngineNode` (A2) on its own single-threaded event loop. Every handler call (`onStart`, `onMessage`, `onTimer`) runs on that thread, so the engine stays single-threaded.
- **Ports:** `SystemClock` (epoch milliseconds from the system clock; timers on the event loop's scheduler, so they fire on the same thread) and `InProcessNetwork` (delivers a message to the node by submitting `onMessage` to its loop, and delivers the node's replies to the waiting HTTP request). Both live in `api`, which is allowed to use time and threads.
- **Storage: the in-memory fake (B1) for now.** Data lasts until `api` restarts, which is fine for weeks 1 to 2. It is swapped behind one Spring bean for the storage core (B2) or the PostgreSQL adapter (B6) when they land.
- **`NodeGateway`** is the only class controllers call. `send(Message)` returns the reply or throws `GatewayTimeout` after **2 seconds (proposed)**; it throws `ShardUnavailable` while the node is still in `onStart`.

### Reads go through the node (proposed)

Controllers never call `Storage` directly: only the node's thread may (DR-002). Two read-only message pairs, added to `contracts` in D0.2 next to A2's:

- `BalancesQuery(List<AccountId>)` → `BalancesReply(List<AccountBalances>)`, where `AccountBalances` is `(account, available, reserved, overdraftLimit)`, read with `balanceAt(…, latestSequence())` and the engine's account state.
- `StatusQuery(key)` → `StatusReply` (A2). To build a transfer resource it needs the recorded data, not only the result, so A2's replies carry the committed groups (see "Changes to A2").

### Changes to A2 (proposed)

`CommandReply` and `StatusReply` carry the committed group(s), so `api` can build a resource from what was recorded rather than from the request:

```java
record CommandReply(IdempotencyKey key, CommandResult result, Optional<CommittedGroup> group) implements Message {}
record StatusReply(IdempotencyKey key, Optional<CommittedGroup> group, Optional<CommittedGroup> outcome) implements Message {}
```

`group` is the group under `K` (empty only for `IDEMPOTENCY_CONFLICT`); `outcome` is the group under `K/outcome` (always empty until A5).

### Endpoints

All under `/api`, exactly as `openapi.yaml` defines them.

| Operation | What `api` does |
| --- | --- |
| `GET /accounts` | Looks up the caller's accounts in the customer directory, sends `BalancesQuery`, returns them ordered by ID with `booked = available + reserved`. |
| `POST /accounts/{accountId}/transfers` | Checks that `accountId` is the caller's (otherwise 404). Builds the scoped key `<client>/<accountId>/<Idempotency-Key>`, the `Transfer` command with `eventTime = clock.now()`, sends `CommandRequest`, and maps the reply. Always 201 with `Location` for a recorded decision, first call or retry. |
| `GET /accounts/{accountId}/transfers/{transferId}` | Checks ownership, builds the same scoped key, sends `StatusQuery`, and maps the reply. 404 when nothing is recorded. |

**Building a `Transfer` resource.** One mapper used by both endpoints, from the recorded group only: `id` is the client key, `from`, `to` and `amount` come from the payload's `command` object, `eventTime` from the group, and `status` and `reason` from the result as D0.3's table says. A retry therefore returns exactly what the first call returned.

**Errors.** One `@RestControllerAdvice` turns everything into D0.3's `Problem`:

| Cause | Status and `code` |
| --- | --- |
| A body, parameter or header that fails the schema, or a command constructor throwing `IllegalArgumentException` (amount, `to = from`, ID grammar) | 400 `VALIDATION_FAILED`, with `errors[]` |
| No or bad token | 401 `UNAUTHENTICATED` |
| Not the caller's account; nothing recorded under the key | 404 `NOT_FOUND` |
| `Rejected(IDEMPOTENCY_CONFLICT)` | 409 `IDEMPOTENCY_CONFLICT` |
| `ShardUnavailable` | 503 `SHARD_UNAVAILABLE`, `Retry-After: 1` |
| `GatewayTimeout` | 504 `TIMEOUT` |
| Anything else | 500 `INTERNAL`, logged with its stack trace, never sent |

Every other `Rejected(reason)` is not an error: it is a 201 transfer with `status: REJECTED`.

### Development login stub (proposed, until C5)

- Active only in the `dev` Spring profile, which is the default for `bootRun`.
- `Authorization: Bearer dev-<n>` authenticates as client `customer-<n>`. Anything else is 401.
- A **customer directory** in `api` (an in-memory map, filled from the fixture) says which accounts each customer owns. C5 replaces the token check; where the directory lives long term is an open question.

### Development fixture (proposed)

On startup in the `dev` profile, once `onStart` is done, `api` sends fixture commands through the same gateway: `customer-1` owns `acc-1` (balance 1,250.00) and `acc-2` (an overdraft limit of 100.00), and `customer-2` owns `acc-3`. Deposits come from `ext:funding`. Fixture commands use fixed keys under the client `fixture`, so sending them twice is harmless.

## Events

None of its own. `api` produces commands and reads replies; the engine writes the groups and events (A1, A2).

## Invariants touched

- **2, exactly once.** The key is required, scoped and passed through unchanged; a retry is answered from the log. A timeout is a 504 "outcome unknown", never a failure, so clients retry instead of paying again.
- **3, no overdraft.** Enforced by the engine; `api` only reports it.
- **Architecture.** `engine` and the other core modules still have no Spring; threads and system time live only in `api`.

## Acceptance tests

**Contract tests (proposed tool):** run the real `api` behind Prism in validation proxy mode (`prism proxy openapi.yaml http://localhost:8080 --errors`), which fails any request or response that doesn't match the document. A JUnit test (or a script in CI) sends, through the proxy:

1. `GET /accounts` as `dev-1`: 200, the two fixture accounts, `booked = available + reserved`.
2. A transfer within the balance: 201 `COMPLETED`, `Location` set, and the balances move by exactly the amount.
3. A transfer over the floor: 201 `REJECTED` with `INSUFFICIENT_FUNDS`.
4. A transfer to an unknown account: 201 `REJECTED` with `UNKNOWN_ACCOUNT`.
5. `getTransfer` for each of these returns the same body as the `POST` did; for an unused key, 404.
6. A missing or malformed `Idempotency-Key`, `amount: 0`, and `to` equal to the path account: 400 `VALIDATION_FAILED`.
7. Another customer's account in the path: 404. No token: 401.

**From the issue:**

8. **Two identical requests with the same key create one transfer and return the same response**, byte for byte apart from the `Date` header, and the balances move once.
9. The same key with a different amount: 409 `IDEMPOTENCY_CONFLICT`, and nothing moves.
10. `ArchitectureTest` still passes in every core module.

**Gateway behaviour (unit tests with a fake node):**

11. No reply within the timeout: 504. A retry with the same key after the node answers: 201 with the recorded transfer.
12. A request while the node is still in `onStart`: 503 with `Retry-After`.

**Manual:** with `./gradlew :api:bootRun` and `VITE_API_PROXY_TARGET=http://localhost:8080`, the customer app shows the fixture accounts from the real API.

## Open questions

For David:

1. **Reservation endpoints** move to the steps that create reservations (A7, C13, A10), not A3.
2. **The engine runs inside `api`** on one event loop with the storage fake, swapped later behind one bean.
3. **Reads go through the node** as `BalancesQuery` and `StatusQuery` messages, and A2's replies carry the committed groups.
4. **Contract tests through Prism's validation proxy**, reusing the tool D0.3 already added. The alternative is a Java validator library, but the document is OpenAPI 3.1 and support for it is patchy.
5. **The gateway timeout:** 2 seconds.

For the others:

6. **(Cristi, C5)** The dev token format `dev-<n>`, and where the customer directory (which customer owns which account) lives once Keycloak is in.
7. **(Radu)** Whether B4's history endpoint also goes through `NodeGateway` or reads from its own read model, so the two controllers are consistent.
