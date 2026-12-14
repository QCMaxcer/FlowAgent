---
name: flowagent
description: Follow and manage local FlowAgent workflow state machines via the `fa` CLI. Use when a task is tracked by a FlowAgent run, when advancing or inspecting workflow nodes, preset rules, or global conditions, or when safely editing workflow presets and run graphs.
---

# FlowAgent Workflow Protocol

Use the `fa` CLI (or `node packages/cli/dist/main.js` from a FlowAgent checkout) to inspect and advance workflows. Never hand-edit files inside `FLOWAGENT_HOME` (default `~/.flowagent`).

## Core Execution Loop

1. **Inspect current state**:
   ```sh
   fa status <run-id>
   # or structured output:
   fa status <run-id> --json
   ```
2. **Follow instruction precedence** (highest to lowest):
   1. **Active condition rules** (`result.activeRules` in JSON)
   2. **Preset rules** (printed on `run init` and the first `status` for a new version; re-read anytime with `fa rules <run-id>`, especially after context compaction)
   3. **Current node description**
   Rules and descriptions guide how you do the work; they do not automatically take an exit.
3. **Complete the current node's work** and collect the verification evidence required by the node.
4. **Advance only through a listed exit**:
   ```sh
   fa next <run-id> --via <exit-name>
   ```
   - Never invent an exit name. If the current node is not a fit and a bypass is genuinely needed, record why:
     ```sh
     fa jump <run-id> --to <node-id> --reason "<clear reason>"
     ```
   - To reverse the last transition (blocked across `init`, `edit`, and `close`): `fa undo <run-id>`.
5. **Close when finished**:
   - Reaching an end node leaves the run `active`. Finish cleanly once at a node with no exits:
     ```sh
     fa close <run-id>
     ```
   - To cancel early from any node: `fa close <run-id> --cancel --reason "<reason>"`.

## Initializing & Managing Runs

- Bootstrap starter presets (`linear`, `solo-agent`, `team-review`) and roles without overwriting existing data:
  ```sh
  fa init
  ```
- Start a run: `fa run init --preset <preset-id> --entry <entry-node> [--title "<title>"]`
- List runs: `fa list` (active unarchived) or `fa list --all` (includes archived and ended)
- Rename / archive / restore: `fa run rename <run-id> "<title>"`, `fa run archive <run-id>`, `fa run unarchive <run-id>`

## Safe Graph & Rules Editing

- **Update live preset rules** (takes effect immediately for all runs of that preset, max 2,000 Unicode code points; blank file clears):
  ```sh
  fa preset rules <preset-id>
  fa preset rules <preset-id> --file <rules.md>
  ```
- **Edit a preset**:
  1. Export with `fa preset show <preset-id> --json` and save only `result.flow` to an external `draft.json` (and optionally `result.layout` to `layout.json`).
  2. Validate before applying: `fa check --file draft.json`. Fix all errors and review warnings.
  3. Apply: `fa preset apply draft.json [--layout layout.json]`, then re-check with `fa check <preset-id>`.
- **Edit a single active run**:
  1. Read version via `fa status <run-id> --json`; copy `runs/<run-id>/flow.json` outside `FLOWAGENT_HOME` and edit it.
  2. Validate with `fa check --file run.json`.
  3. Apply with optimistic concurrency:
     ```sh
     fa run apply-flow <run-id> run.json --expected-version <n> [--layout layout.json] [--move <old>=<new>]
     ```
  4. On `VERSION_CONFLICT`, re-read status and flow, merge changes, re-check, and retry—never blindly bump the version.

## Safety Guardrails

- **Permanent deletions** (`fa run delete <run-id> --yes`, `fa preset remove <preset-id> --yes`) are irreversible. Confirm intent before passing `--yes`; prefer `fa run archive` when only hiding a run.
- **Optional Orca integration**: Orca lookups are read-only and optional (`--no-orca` or `FLOWAGENT_ORCA=off` disables them).
- **Full reference**: For JSON schemas, role/condition management, and error codes, see `docs/ai-guide.md`.
