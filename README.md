[English](README.md) | [简体中文](README.zh-CN.md)

# FlowAgent

**A local workflow state machine and visual Studio for AI coding agents.**

FlowAgent gives coding agents an explicit, auditable workflow graph stored as plain local JSON files. Each run copies a preset, tracks its current node and transition history, exposes only the allowed exits from the current step, and pairs with a built-in web Studio for visual editing and live inspection.

![FlowAgent Studio Overview](docs/images/studio-overview.png)

## Why FlowAgent

- **Strict graph state machine**: Runs advance only through declared exits (`next`), support revision loops, record explicit bypasses (`jump --reason`), and allow safe step-back (`undo`) and closure (`close`).
- **Layered instructions**: Combine node descriptions, live preset-level rules (`fa preset rules` / `fa rules`), and global boolean conditions (`fa cond`) with a deterministic precedence order: **Active condition rules > Preset rules > Node description**.
- **Local-first, zero runtime dependencies in core**: All data lives in `~/.flowagent` (or `FLOWAGENT_HOME`) as readable JSON and JSONL files. No database, no cloud account, and no LLM API keys required.
- **Visual Studio**: Inspect active and archived runs, drag and edit workflow graphs, manage roles and conditions, and edit preset rules in English or Simplified Chinese.
- **Works with any coding agent**: Ships with a universal Agent Skill ([`skills/flowagent/SKILL.md`](skills/flowagent/SKILL.md)) and agent guide ([`docs/ai-guide.md`](docs/ai-guide.md)) for Claude Code, Codex, Cursor, and other CLI-capable agents.
- **Optional Orca integration**: Optionally link runs to Orca items or bind roles to Orca bots. Studio hides Orca UI elements only when Orca is unavailable (or disabled) **and** no readable run (active or archived) has an `orca-item` link and no role uses an `orca-bot` binding; if existing Orca-linked data is present, the corresponding UI stays visible for inspection and management.

| Active Run Graph | Preset Editor & Rules |
| --- | --- |
| ![FlowAgent Studio Run Graph](docs/images/studio-run.png) | ![FlowAgent Studio Preset Canvas](docs/images/studio-canvas.png) |

## Quick Start (3 Minutes)

Requires **Node.js 20+** and **pnpm** (or Corepack: `corepack enable`).

```sh
git clone https://github.com/QCMaxcer/FlowAgent.git
cd FlowAgent
pnpm install --frozen-lockfile
pnpm build
```

### Option A: Run directly from the checkout

```sh
# 1. Import starter presets (linear, solo-agent, team-review) and sample roles
node packages/cli/dist/main.js init

# 2. Start a run (the first line of output is the run ID, e.g. 20261214-abcd)
node packages/cli/dist/main.js run init --preset solo-agent --entry implement --title "Add export validation"

# 3. Inspect its current node and advance along an allowed exit (replace RUN_ID with the ID from step 2)
node packages/cli/dist/main.js status RUN_ID
node packages/cli/dist/main.js next RUN_ID --via implemented

# 4. Open FlowAgent Studio in your browser (http://127.0.0.1:4318)
node packages/cli/dist/main.js studio
```

### Option B: Link global `fa` and `flowagent` commands (optional)

Link the built CLI from your local checkout so you can run `fa` from any directory:

**macOS / Linux:**

```sh
cd packages/cli && pnpm link --global
fa --help
```

**Windows (PowerShell):**

```powershell
# Ensure PNPM_HOME is configured if pnpm link --global asks for a global bin directory
Push-Location packages/cli
try { pnpm link --global } finally { Pop-Location }
fa --help
```

> If `pnpm` is not directly on your `PATH`, prefix commands with `corepack pnpm ...`. Linked commands point to this checkout—keep the directory in place and run `pnpm build` after pulling updates.

Set `FLOWAGENT_HOME` to store data in a custom directory instead of `~/.flowagent`.

## CLI Quick Reference

All commands support `--lang en|zh-CN`, `--json`, `--no-orca`, and `--help`. Both `--as <actor>` and `--expected-version <n>` are supported by `run init` (`0` for a new run), `run apply-flow`, `next`, `jump`, `undo`, and `close`. `run archive`, `run unarchive`, `run rename`, and `run delete` accept `--expected-version <n>` only. `init`, `preset`, `role`, and `cond` accept neither.

| Command | Purpose |
| --- | --- |
| `fa init [--preset linear\|solo-agent\|team-review]` | Import built-in starter presets, layouts, rules, and referenced roles without overwriting existing data |
| `fa preset list \| show <id> \| copy <src> <dst> [--name <name>]` | List, inspect, or duplicate workflow presets |
| `fa preset apply <file> [--layout <file>] \| remove <id> --yes` | Create/replace or permanently delete a preset |
| `fa preset rules <id> [--file <path>]` | Read or replace preset-level rules (up to 2,000 Unicode code points; blank file clears) |
| `fa role list \| set <id> [--name ...] [--color ...] [--bind ...]` | Manage global roles (`human`, `none`, `routing:<text>`, or `orca-bot:<name>`) |
| `fa role remove <id>` | Delete a role and report preset references |
| `fa cond list \| add <id> --name <name> \| set <id> [--name ...] [--value yes\|no] \| remove <id>` | Manage global boolean conditions |
| `fa run init --preset <id> --entry <node> [--title ...] [--link <type:ref>]` | Start a new run from a preset |
| `fa list [--all]` | List active runs (add `--all` for archived and ended runs) |
| `fa status <run>` | Show current node, active condition rules, preset rules, and allowed exits |
| `fa rules <run>` | Re-read full preset rules for a run (useful after context compaction) |
| `fa next <run> --via <exit> [--at <node>]` | Advance along an allowed exit |
| `fa jump <run> --to <node> --reason <reason>` | Jump to another node with a recorded reason |
| `fa undo <run>` | Reverse the most recent transition (blocked across `init`, `edit`, and `close`) |
| `fa close <run> [--cancel --reason <reason>]` | Finish at a node with no exits, or cancel from any node with a reason |
| `fa run archive <run> \| unarchive <run> \| rename <run> <title> \| delete <run> --yes` | Archive, restore, rename, or permanently delete a run |
| `fa run apply-flow <run> <file> [--layout <file>] [--move <old>=<new>]` | Update a single run's flow copy without modifying the preset |
| `fa check <id> \| check --file <file>` | Validate a stored preset/run or a standalone draft JSON file |
| `fa studio [--port <n>] [--no-open]` | Serve FlowAgent Studio locally (default `http://127.0.0.1:4318`) |

## Using with Coding Agents

FlowAgent is agent-agnostic—any coding agent that can run shell commands can follow a FlowAgent workflow.

1. **Install the universal Skill**: Copy or symlink [`skills/flowagent/SKILL.md`](skills/flowagent/SKILL.md) into your agent's skill/rules directory:
   - **Claude Code**: `~/.claude/skills/flowagent/SKILL.md` (user-wide) or `.claude/skills/flowagent/SKILL.md` (project)
   - **Codex**: `~/.codex/skills/flowagent/SKILL.md` or `.agents/skills/flowagent/SKILL.md`
   - **Cursor**: Add a project rule in `.cursor/rules/` referencing `skills/flowagent/SKILL.md`
   - **Other agents**: Include [`skills/flowagent/SKILL.md`](skills/flowagent/SKILL.md) in system or project instructions.
2. **Reference the full protocol**: See the [AI Agent Guide](docs/ai-guide.md) ([简体中文版](docs/ai-guide.zh-CN.md)) for JSON schemas, safe graph editing workflows, rule precedence, and error code handling.

## Studio

`fa studio` serves the built web UI from `packages/studio/dist` over the same data directory as the CLI:

- View active and archived runs, inspect travelled paths, jumps, and history, and take exits or undo steps directly.
- Edit presets or individual run flows on a drag-and-drop canvas with auto-layout, undo/redo (`Ctrl+Z` / `Ctrl+Shift+Z`), and structural validation before saving.
- Edit preset rules (`Ctrl/Cmd+Enter` to save), global roles, and boolean conditions.
- On an empty workspace, click **Import starter presets** to load the three built-in examples in one click.

For Studio frontend development, run `pnpm --filter @flowagent/studio dev` alongside `fa studio` on port `4318`.

## Optional: Orca Integration

FlowAgent works standalone without Orca. If you use Orca, FlowAgent provides optional read-only integration:

- Link a run with `fa run init --link orca-item:<id> ...` to display item status in `fa status`, `fa list`, and Studio.
- Bind a role with `fa role set <id> --bind orca-bot:<name>` to verify bot bindings during `fa check`.
- Set `FLOWAGENT_ORCA=off` or pass `--no-orca` to disable all Orca lookups; set `FLOWAGENT_ORCA_BIN` to override the executable path. Orca calls are strictly read-only with a 10-second timeout and never block workflow execution when unavailable.

## Development

```sh
pnpm build
pnpm typecheck
pnpm test
```

## License

[MIT](LICENSE) © 2026 QCMaxcer
