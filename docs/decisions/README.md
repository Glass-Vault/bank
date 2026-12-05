# Decision records

A decision record captures one design decision that the layers build on: the context, what was decided, what it costs, and which alternatives were rejected and why. Records are short (about one page) and written before the code that depends on them.

## File naming

`DR-<three-digit number>-<short-kebab-title>.md`, numbered in the order they are written. Numbers are never reused.

The Day 0 records (issue #1) are planned as:

- `DR-001-engine-to-storage.md`
- `DR-002-simulator-io-boundary.md`
- `DR-003-invariants-and-reference-ledger.md`
- `DR-004-commands-and-events.md`
- `DR-005-chaos-session-log.md`

## Status

| Status | Meaning |
| --- | --- |
| Proposed | Open for discussion in a pull request; nothing may depend on it yet. |
| Accepted | Merged with the required approvals; code builds on it. |
| Superseded | Replaced by a newer record. Link to it: "Superseded by DR-007". |

## Changing a record

- Write a new record with [TEMPLATE.md](TEMPLATE.md) and open a pull request with status Proposed. It becomes Accepted when the pull request is merged.
- Changing an Accepted record needs approval from all three owners, like a change to `contracts`.
- To reverse a decision, write a new record that supersedes the old one, and set the old one's status to Superseded. Don't delete or rewrite accepted records.
