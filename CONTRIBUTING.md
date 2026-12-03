# Contributing to Glass Vault

These rules apply to everyone, in every pull request. CI enforces what it can; reviewers check the rest.

## Project rules

1. **No framework in the core.** `contracts`, `engine`, `storage` and `simulator` are plain Java 21. Spring, Kafka, PostgreSQL and other infrastructure stay at the edges, in `api` and in adapters. This is what lets the simulator control every clock, network and disk call.
2. **Money is a `long` in minor units.** Amounts are whole cents (or the currency's smallest unit) in a `long`. Never use `double`, `float` or `BigDecimal` for amounts in the core.
3. **Every write has an idempotency key.** Every command that changes state carries one, and a write with a given key is applied at most once.
4. **No secrets in the repo.** Local values go in a git-ignored `.env`, copied from `.env.example`, which holds dev-only values. Real secrets live in GitHub's encrypted secrets only.
5. **`contracts` changes are additive only.** Add types and fields; never rename or remove them. Every change to `contracts` needs approval from all three owners.
6. **Small pull requests that close an issue.** One issue per pull request, with `Closes #N` in the description. Merge at least daily and keep `main` green. Unfinished screens go behind feature flags.
7. **Every pull request is reviewed by the rotating reviewer** (see [Reviews](#reviews)). The author can explain every file in it.

## Module boundaries

| Module | May depend on |
| --- | --- |
| `contracts` | Nothing but the JDK |
| `engine` | `contracts` |
| `storage` | `contracts` |
| `simulator` | `contracts`, `engine`, `storage` (never `api`) |
| `api` | Any module, plus Spring Boot and other infrastructure |

None of `contracts`, `engine`, `storage` or `simulator` may use Spring, Jakarta, Kafka, PostgreSQL or Hibernate.

Two checks enforce this table, and both run in `./gradlew build`:

- **ArchUnit tests** (`ArchitectureTest` in each of the four modules) fail when a class imports something it may not use.
- **The `verifyModuleBoundaries` Gradle task** (defined in `buildSrc/src/main/kotlin/module-boundaries.gradle.kts`) fails when a module's build declares a dependency it may not have.

Changing either check changes the architecture, so it needs approval from all three owners, like a `contracts` change.

## Workflow

1. Pick an issue and branch from `main`, named after it: for example `c3-simulator-core`.
2. Before opening a pull request, run the same checks as CI:

   ```bash
   ./gradlew build
   npm run lint && npm test && npm run build
   ```

3. Write commit messages as a short imperative summary, for example "Add reservation settle command".
4. Open the pull request with the template filled in. The **Gradle build** and **Web apps** checks must pass, and the code owners in `.github/CODEOWNERS` must approve.

## Reviews

Reviews rotate, so everyone can answer questions about every part of the bank:

| Author | Reviewer |
| --- | --- |
| David Ionescu-Mircea | Radu Stefan Malmare |
| Radu Stefan Malmare | Andrei-Cristian Calin |
| Andrei-Cristian Calin | David Ionescu-Mircea |

Changes to `contracts` are reviewed by all three.
