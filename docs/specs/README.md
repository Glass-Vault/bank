# Specs

Every roadmap step gets a short spec before any code is written: its goal, API, events, the invariants it touches and the acceptance tests that prove it works. The spec is the basis for the code review and for the tests that judge the step.

## File naming

`<step ID>-<short-kebab-title>.md`, using the step ID from the [roadmap](../ROADMAP.md): for example `A1-reservation-primitive.md`, `B2-storage-core.md` or `C3-deterministic-simulator.md`.

## Rules

- Start from [TEMPLATE.md](TEMPLATE.md).
- Each spec links its GitHub issue.
- Each spec is reviewed by the rotating reviewer (see [CONTRIBUTING.md](../../CONTRIBUTING.md#reviews)) and merged before the step's code.
- If the code has to differ from the spec, update the spec in the same pull request.
