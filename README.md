# Glass Vault

Glass Vault is a working digital bank for a clearly fictional brand, built around one idea: a bank that proves to its customers that their money is right. At its core is a sharded double-entry ledger, tested by a deterministic simulator that crashes nodes and drops, duplicates and reorders messages. Around it are card payments that keep working when a shard dies, two-view time travel through any account, and a transparency page with a proof of liabilities.

It is a personal project built by a team of three. It uses fake data only, handles no real money and has no real customers.

- [Project plan](docs/PLAN.md)
- [Roadmap](docs/ROADMAP.md)
- [Contributing rules](CONTRIBUTING.md)

## Stack versions

| Part | Version |
| --- | --- |
| Java | 21 (Temurin) |
| Gradle | 9.9.3, through the wrapper |
| Spring Boot | 4.2.0 (`api` module only) |
| Node.js | 22.22 or newer (CI uses 24) |
| React, Vite, TanStack Query | 19, 8, 5 |
| PostgreSQL, Kafka, Keycloak | 17, 4.4 (KRaft), 26.8 (Docker Compose) |

## Repository layout

| Path | What it holds |
| --- | --- |
| `contracts/` | Shared interfaces and types: storage interface, I/O ports, commands and events |
| `engine/` | Transaction engine: reservations, transfers, sagas |
| `storage/` | Storage and history: append-only log, balances, snapshots |
| `simulator/` | Deterministic simulator and fault injection |
| `api/` | Spring Boot services and HTTP API |
| `web/customer/` | Customer web app (mobile-first) |
| `web/backoffice/` | Back-office console (desktop) |
| `docker-compose.yml` | Local PostgreSQL, Kafka and Keycloak |

## Team

| Name | Layer | GitHub |
| --- | --- | --- |
| David Ionescu-Mircea | Transaction engine | [andrei29git](https://github.com/andrei29git) |
| Radu Stefan Malmare | Storage and history | [red2954](https://github.com/red2954) |
| Andrei-Cristian Calin | Verification | [Andrei-Cristian26](https://github.com/Andrei-Cristian26) |

## Getting started

### Prerequisites

- **WSL 2** (Windows only): Docker Desktop runs on it.
- **JDK 21**
- **Node.js 22.22 or newer** (the current LTS is recommended)
- **Docker Desktop**
- **Git**

### Install on Windows

In PowerShell as administrator, then restart when `wsl --install` asks you to:

```powershell
wsl --install
winget install --id EclipseAdoptium.Temurin.21.JDK --exact
winget install --id OpenJS.NodeJS.LTS --exact
winget install --id Docker.DockerDesktop --exact
winget install --id Git.Git --exact
```

Start Docker Desktop once and check that it uses the WSL 2 based engine (Settings, General).

### Install on macOS

With [Homebrew](https://brew.sh):

```bash
brew install --cask temurin@21
brew install node git
brew install --cask docker-desktop
```

Start Docker Desktop once after installing it.

### Check the tools

Open a new terminal and run:

```bash
java -version            # 21.x
node -v                  # v22.22 or newer
npm -v
docker --version
docker compose version
git --version
```

### Configure Git

```bash
git config --global user.name "Your Name"
git config --global user.email "you@example.com"
git config --global core.autocrlf input
```

`core.autocrlf input` keeps line endings as LF in the repository. `.gitattributes` enforces the same for the files that need it, such as `gradlew`.

### First run

```bash
git clone https://github.com/Glass-Vault/bank.git
cd bank
cp .env.example .env               # dev-only values, never commit .env

./gradlew build                    # Windows PowerShell: .\gradlew.bat build

npm ci
npm run lint
npm test
npm run build

docker compose up -d --wait        # PostgreSQL, Kafka and Keycloak, waits until healthy
docker compose ps
docker compose down                # stop them when you are done
```

### Run the apps

| What | Command | URL |
| --- | --- | --- |
| API | `./gradlew :api:bootRun` | http://localhost:8080/actuator/health |
| Customer app | `npm run dev -w @glass-vault/customer` | http://localhost:5173 |
| Back office | `npm run dev -w @glass-vault/backoffice` | http://localhost:5174 |
| Keycloak admin console | `docker compose up -d` | http://localhost:8081 (login from `.env`) |

PostgreSQL listens on `localhost:5432` and Kafka on `localhost:9092`. Ports can be changed in `.env`.

## API contract

The web apps and the backend share one OpenAPI document, [`api/src/main/resources/openapi.yaml`](api/src/main/resources/openapi.yaml). It is written by hand and changes additively only; its design is in [the D0.3 spec](docs/specs/D0.3-openapi.md).

- **Typed client.** `web/api-client` (`@glass-vault/api-client`) holds a TypeScript client generated from the document, with `openapi-fetch` and TanStack Query hooks on top. After changing the document, regenerate it and commit `web/api-client/src/schema.ts` with the change:

  ```bash
  npm run generate:api
  ```

  CI fails when the committed client is out of date. The generator lives in `web/api-client/codegen`, outside the npm workspaces, because it needs TypeScript 5; the script installs it there by itself.
- **Lint.** `npm run lint` checks the document with Redocly, including every example against its schema.
- **Mock server.** [Prism](https://github.com/stoplightio/prism) serves the document's examples on http://localhost:4010, so screens can be built before their endpoints exist:

  ```bash
  npm run mock                                      # with Node
  docker compose --profile mock up -d api-mock      # or with Docker
  ```

  `npm run mock` needs Node 24.18 or newer, because Prism does; on an older Node it stops with a message. The Docker command works with any Node version.

  In development, the customer app sends `/api` to the mock. Set `VITE_API_PROXY_TARGET=http://localhost:8080` to use the real `api` instead. Requests need an `Authorization: Bearer <anything>` header. To get another example or an error, send a `Prefer` header, for example `Prefer: example=rejected-insufficient-funds` or `Prefer: code=503`. The mock keeps no state: a `POST` does not change what a later `GET` returns.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening your first pull request.

## License

[MIT](LICENSE)
