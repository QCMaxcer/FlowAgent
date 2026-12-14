[English](ai-guide.md) | [简体中文](ai-guide.zh-CN.md)

# Coding Agent Guide: Operating and Editing FlowAgent Workflows

First decide what scope you are changing: **future runs** (edit a preset), **one active run** (edit that run's flow copy), or **every workflow referencing a role or condition** (edit the global libraries). Starting a run copies the preset's flow and layout; after creation, edits to one do not overwrite the other.

**Never hand-edit files inside the data directory.** The data root defaults to `~/.flowagent` and can be overridden with `FLOWAGENT_HOME`. Keep drafts outside the data directory as UTF-8 JSON. Studio and the CLI operate on the same files; every flow change must pass structural validation (`fa check`), not merely parse as JSON.

The examples below assume `fa` is on your `PATH` (or substitute `node packages/cli/dist/main.js`), using `demo` as a sample preset ID and `20261214-abcd` as a sample run ID. Replace them with real IDs and versions. Each section is standalone—do not run the whole document sequentially, especially deletion commands.

## 1. Bootstrapping & Inspecting State

If the data directory is empty, import the built-in starter presets (`linear`, `solo-agent`, `team-review`) and their referenced roles without overwriting existing data:

```sh
fa init
fa init --preset solo-agent
```

Inspect presets and runs:

```sh
fa preset list
fa preset show demo --json
fa list
fa list --all
fa status 20261214-abcd --json
```

- `fa list` lists active, unarchived runs only; pass `--all` to include archived and ended runs.
- `preset show --json` returns `result.flow` and `result.layout`.
- `status --json` returns `result.state` (including `version`), `result.archived`, `result.positions` (current node, description, roles, and allowed exits), top-level `result.activeRules` (active condition rules across current positions), and optional `result.presetRules`. `status` is not the full flow graph.
- **Instruction precedence**: **Active condition rules (`result.activeRules`) > Preset rules > Node description**. Instructions guide execution; they never automatically select an exit.
- **Preset rules delivery**: `fa run init` and the first `fa status` observing a new rules version print the full text and mark it seen. Subsequent `status` calls show a one-line version reminder; clearing rules produces one notice. In JSON, `result.presetRules` includes `text` only when `fresh: true`. **After context compaction, run `fa rules <run>` to re-read the full rules text.** If the preset was deleted, `fa rules <run>` shows the last version seen by that run, if any.

## 2. Advancing, Jumping, Undoing, and Closing

```sh
fa run init --preset demo --entry review --title "Review draft"
fa next 20261214-abcd --via pass
fa jump 20261214-abcd --to done --reason "Out-of-band approval recorded"
fa undo 20261214-abcd
fa close 20261214-abcd
fa close 20261214-abcd --cancel --reason "Request withdrawn"
```

- Use `fa next <run> --via <exit>` to take a declared exit from the current node (add `--at <node>` if multiple positions exist).
- Use `fa jump <run> --to <node> --reason <reason>` only when bypassing declared exits is genuinely required; the reason is required and recorded in history.
- `fa undo <run>` reverses the most recent transition. Undo is blocked across `init`, `edit` (`apply-flow`), and `close`.
- Reaching an `end` node leaves the run `active`. Normal closure (`fa close <run>`) succeeds only when every current position has no exits; cancelling (`--cancel --reason`) works from any active node. Both automatically archive the run and cannot be reversed.
- `run init` (`--expected-version 0`), `run apply-flow`, `next`, `jump`, `undo`, and `close` accept both `--as <actor>` (or `FLOWAGENT_ACTOR`) and `--expected-version <n>`. `run archive`, `run unarchive`, `run rename`, and `run delete` accept `--expected-version <n>` only. `init`, `preset`, `role`, and `cond` accept neither.

## 3. Editing Presets & Preset Rules

If you only need to update live instructions that apply immediately to all runs (including active runs) of a preset, update **preset rules** instead of editing the graph:

```sh
fa preset rules demo
fa preset rules demo --file rules.md
```

Rules accept up to 2,000 Unicode code points from a UTF-8 file. A blank file clears the rules; saving identical content does not increment the version.

To edit a preset's graph:

1. Export with `fa preset show demo --json`. Confirm `ok` is `true`, then save **only** `result.flow` to `draft.json` (and optionally `result.layout` to `layout.json`). Never pass the entire command envelope to `check` or `apply`.
2. Edit `draft.json` (see Section 5). Keep `id` intact: `preset apply` replaces or creates the preset by `id`, rather than merging partial fields.
3. Validate the full draft:

```sh
fa check --file draft.json
```

A clean check prints `No structural errors.`. Fix all errors and verify every warning (such as unreachable nodes, missing roles, or missing conditions). Note that `check --file` does not validate a standalone layout file.

4. Re-read the preset to verify no concurrent edits occurred (`preset apply` has no version flag). Then apply **one** of the following: omit `--layout` to keep existing coordinates for unchanged node IDs, or pass `--layout` to save coordinates together.

```sh
fa preset apply draft.json
fa preset apply draft.json --layout layout.json
```

5. Verify the saved preset and inspect the result:

```sh
fa check demo
fa preset show demo --json
```

## 4. Editing a Single Active Run

1. Confirm the run is `active` and note `state.version`. Copy `runs/<run-id>/flow.json` (read-only) to a draft file `run.json` outside the data directory—do not substitute the latest preset. Copy `runs/<run-id>/layout.json` too if you are changing coordinates.
2. Edit and validate `run.json`. `check --file` validates entries strictly like a preset; keep valid `entries` without discarding prior run-specific edits.

```sh
fa status 20261214-abcd --json
fa check --file run.json
```

3. Apply the edit with `--expected-version`. If the current node ID was removed or renamed (for example `review` → `audit`), pass `--move review=audit` for every removed current position; omit `--move` when the current node ID still exists. Add `--layout layout.json` if updating coordinates.

```sh
fa run apply-flow 20261214-abcd run.json --expected-version 1 --move review=audit
fa check 20261214-abcd
fa status 20261214-abcd --json
```

Flow edits are recorded as `edit` entries in `history.jsonl` and do not affect the preset. On `VERSION_CONFLICT` (or `REVISION_CONFLICT` in Studio), re-read the latest state, merge your edits, re-check, and retry—never blindly bump `--expected-version` or drop concurrency checks.

## 5. Common Graph Edits

Based on the minimal `demo` preset in Section 6 (each row is independent; always check, apply, and re-verify):

| Goal | Draft change |
| --- | --- |
| Update description | Edit `nodes.review.description` with inputs, work, acceptance checks, and exit criteria. Check whether active condition rules or preset rules override it. |
| Add a node | Add `verify` with `kind: "normal"`, `exits: [{"name":"verified","to":"done"}]`, and point `review`'s `pass` exit to `verify`. Coordinates are optional; unpositioned nodes can be arranged in Studio. |
| Add a branch / loop | Append `{"name":"retry","to":"review"}` to `nodes.review.exits` and document when to choose each exit. Use multiple exits instead of `split`. |
| Remove a node | Redirect all exits pointing to the node, update `entries` if needed, then delete the node and its layout entry. Ensure no `normal` node is left without exits; pass `--move` if removing a run's current node. |
| Rename a node ID | Rename the key in `nodes`, update all `exits[].to` across all pages (including self-loops) and `entries`, and rename the key in `layout.positions` if submitting a layout. Never edit `history.jsonl`. |
| Edit one run only | Copy that run's `flow.json` and follow Section 4; do not run `preset apply`. |

### Managing Roles & Global Conditions

Inspect existing IDs first to avoid overwriting shared definitions:

```sh
fa role list --json
fa cond list --json
fa role set reviewer --name Reviewer --color '#336699' --bind human
fa cond add urgent --name Urgent
fa cond set urgent --value yes
```

- Reference role IDs in a node's `roles` array. General binding types are `routing:<text>`, `human`, and `none`.
- New conditions default to off (`false`). Add `{"cond":"urgent","note":"Review immediately."}` to a node's `rules` array (each condition ID may appear at most once per node). Missing conditions do not activate and trigger a warning.
- Toggling an existing condition with `fa cond set <id> --value yes|no` takes effect immediately without rewriting flow graphs. Keep static guidance in `description` and toggleable overrides in `rules`.

## 6. Data Files & Minimal Examples

All JSON files except `history.jsonl` carry `"schemaVersion": 1` (format version, distinct from run `version`). Preset, role, and condition IDs are 1–64 lowercase ASCII letters, digits, `_`, or `-`, starting with a letter or digit. Node and page IDs allow 1–64 Unicode letters, digits, `_`, or `-`.

### Global Libraries

`roles.json`:

```json
{"schemaVersion":1,"roles":{"reviewer":{"name":"Reviewer","color":"#336699","binding":{"type":"human"}}}}
```

`conditions.json` (absent when no conditions exist):

```json
{"schemaVersion":1,"conditions":{"urgent":{"name":"Urgent","type":"bool","value":true}}}
```

### Preset Flow & Layout

`presets/demo.json`:

```json
{
  "schemaVersion": 1,
  "id": "demo",
  "name": "Demo",
  "pages": [{"id": "main", "name": "Main"}],
  "entries": ["review"],
  "nodes": {
    "review": {
      "title": "Review",
      "page": "main",
      "roles": ["reviewer"],
      "owner": true,
      "description": "Review the draft.",
      "kind": "normal",
      "exits": [{"name": "pass", "to": "done"}],
      "rules": [{"cond": "urgent", "note": "Review immediately."}]
    },
    "done": {
      "title": "Done",
      "page": "main",
      "roles": [],
      "owner": false,
      "description": "Report result.",
      "kind": "end",
      "exits": []
    }
  }
}
```

| Node field | Meaning & constraints |
| --- | --- |
| `title` | Display label; changing it does not change the node ID. |
| `page` | Must exist in `pages`. |
| `roles` | Array of role IDs (may be empty). |
| `owner` | Boolean indicating whether the human owner participates (not a role ID). |
| `kind` | `normal` requires at least one exit; `end` may have zero exits. `split` and `join` fail validation in v1. |
| `description` | Instructions and exit criteria for the executor. |
| `exits` | Array of `{name, to}` (may cross pages). Trimmed `name` must be 1–64 characters with no newlines (`INVALID_DATA` otherwise). Exit names and target nodes must each be unique within a node. |
| `rules` | Optional array of `{cond, note}`. When `cond` is `true`, `note` overrides preset rules and `description`. |

`presets/demo.layout.json`:

```json
{"schemaVersion":1,"positions":{"review":{"x":40,"y":80}}}
```

### Run Directory Files (`runs/<run-id>/`)

1. `flow.json`: Independent copy of the preset flow.
2. `layout.json`: Independent copy of the preset layout.
3. `state.json`: Runtime state (`runId`, optional `title`, `presetId`, `presetName`, `createdAt`, `status`: `active`/`done`/`cancelled`, `positions`: active position IDs and node IDs—not canvas coordinates, `visits`, `links`, `version`).

```json
{
  "schemaVersion": 1,
  "runId": "20261214-abcd",
  "presetId": "demo",
  "presetName": "Demo",
  "createdAt": "2026-12-14T08:00:00.000Z",
  "status": "active",
  "positions": [{"id": "main", "node": "review"}],
  "visits": {"review": 1},
  "links": [],
  "version": 1
}
```

4. `history.jsonl`: Append-only JSON Lines (`seq`, `at`, `kind`: `init`/`next`/`jump`/`undo`/`edit`/`close`, plus `from`/`to`, `fromTitle`/`toTitle`, `exit`, `reason`, `actor`, `activeConditions`, `undoes`, `added`/`removed`, `moves`).
5. `meta.json` (created on demand): `archived`, optional `archivedAt`, optional `title` override.

## 7. Archiving, Renaming, and Deletion

- **Rename**: `fa run rename <run> "<new title>"` updates the title (1–80 characters, including ended runs) without changing `version` or `history.jsonl`.
- **Manual archive / restore**: `fa run archive <run>` hides an active run from `fa list` without ending it or altering its version/history; restore with `fa run unarchive <run>`. Ended runs are archived automatically and cannot be unarchived.
- **Delete run (permanent)**: `fa run delete <run>` refuses without `--yes`. Only run `fa run delete <run> --yes` after explicit confirmation. `run delete` still reads and validates the run's files and history before deletion (`--yes` only confirms intent); if JSON is malformed, required files are missing, or history/version is inconsistent, deletion fails—stop and report the error to the data owner instead of editing or deleting files in the data directory directly.
- **Delete preset (permanent)**: `fa preset remove <preset> --yes` deletes the preset permanently; existing runs retain their own flow copies and display the preset ID instead of its name.

## 8. Common Error Codes

When `--json` is set, failures return `{ok: false, error: {code, message, data}}`.

| Code | Message (English pack) | Action |
| --- | --- | --- |
| `CHECK_FAILED` | Flow failed structural checks. | Inspect `error.data.errors`, fix issues, and re-run `fa check --file`. |
| `missing_target` | Exit targets a missing node | Fix `exits[].to` on the reported `node` and `exit`. |
| `duplicate_exit` | Duplicate exit name | Give each exit on a node a unique name. |
| `duplicate_target` | Several exits lead to one node | Merge duplicate targets or point them to different nodes. |
| `MOVE_REQUIRED` | Provide --move for every removed current node. | Re-read `status` and pass `--move <old>=<new>`. |
| `VERSION_CONFLICT` | The run changed; run status again. | Re-read run state and flow, merge changes, re-check, and retry. |
| `REVISION_CONFLICT` | The data changed. Reload and try again. | Reload the preset or library and reapply changes. |
| `UNARCHIVE_INACTIVE` | An ended run cannot be unarchived. | Keep the closed record and start a new run if work resumes. |
| `DELETE_CONFIRMATION_REQUIRED` | Deleting is permanent. Add --yes to confirm. | Confirm permanent deletion; use `run archive` if you only want to hide it. |

## 9. Optional: Orca Integration

FlowAgent operates fully offline without Orca. When Orca is installed and enabled:

- Associate a run with an Orca item via `fa run init --link orca-item:<number> ...`. `fa status` and `fa list` display item title/status when available; deleting a FlowAgent run never modifies the linked Orca item.
- Bind a role to an Orca bot via `fa role set <id> --bind orca-bot:<name>`; `fa check` warns if the bound bot is not found without blocking saves.
- Pass `--no-orca` or set `FLOWAGENT_ORCA=off` to disable all Orca subprocess calls. Set `FLOWAGENT_ORCA_BIN` to override the executable path.
