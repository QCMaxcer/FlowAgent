[English](README.md) | [简体中文](README.zh-CN.md)

# FlowAgent

**面向 AI Coding Agent 的本地工作流状态机与可视化 Studio。**

FlowAgent 为 Coding Agent 提供显式、可审计的工作流状态机，所有数据均以纯 JSON/JSONL 存储在本地。每个运行实例都会复制一份预设图，记录当前节点与完整流转轨迹，只暴露当前节点的合法出口，并附带本地 Web Studio 用于可视化查看与编辑。

![FlowAgent Studio 总览](docs/images/studio-overview.png)

## 核心能力

- **严格图状态机与回环**：实例只能沿当前节点声明的合法出口推进（`next`），支持审核/返工回环；需要越过出口时记录原因跳步（`jump --reason`），并支持撤销（`undo`）与规范结案/作废（`close`）。
- **分层规则体系**：结合节点描述、对所有运行实例实时生效的预设规矩（`fa preset rules` / `fa rules`）以及全局布尔条件（`fa cond`），执行优先级明确：**生效中的条件规则 > 预设规矩 > 节点描述**。
- **本地纯 JSON 存储，核心零第三方依赖**：数据默认存放在 `~/.flowagent`（可用 `FLOWAGENT_HOME` 覆盖），无需数据库、无需云端账号、无需配置大模型 API Key。
- **可视化 Studio**：总览进行中与已归档实例，在画布上查看当前位置、已走路径与历史轨迹，拖拽编辑预设或单实例流程，管理岗位、条件与预设规矩，内置中英双语界面。
- **跨 Agent 通用**：自带标准通用 Agent Skill（[`skills/flowagent/SKILL.md`](skills/flowagent/SKILL.md)）与双语操作指南（[`docs/ai-guide.zh-CN.md`](docs/ai-guide.zh-CN.md)），可接入 Claude Code、Codex、Cursor 等任意支持命令行的 Coding Agent。
- **可选 Orca 集成**：可选关联 Orca 事项或绑定 Orca Bot。仅当本机 Orca 不可用（或关闭查询）**且**当前数据中不存在正常实例（含已归档）的 `orca-item` 关联与岗位的 `orca-bot` 绑定时，Studio 才隐藏 Orca 界面元素；若存在既有 Orca 关联数据，即使未安装或关闭 Orca 也会保留对应界面以便查看与管理。

| 实例运行画布 | 预设编辑与规矩 |
| --- | --- |
| ![FlowAgent Studio 运行画布](docs/images/studio-run.png) | ![FlowAgent Studio 预设画布](docs/images/studio-canvas.png) |

## 3 分钟快速上手

环境要求：**Node.js 20+** 与 **pnpm**（或使用 Corepack：`corepack enable`）。

```sh
git clone https://github.com/QCMaxcer/FlowAgent.git
cd FlowAgent
pnpm install --frozen-lockfile
pnpm build
```

### 方式 A：直接运行工作树产物（无需全局安装）

```sh
# 1. 导入 3 套示例预设（linear、solo-agent、team-review）及对应岗位
node packages/cli/dist/main.js init

# 2. 创建一条实例（输出首行即为实例 ID，例如 20261214-abcd）
node packages/cli/dist/main.js run init --preset solo-agent --entry implement --title "Add export validation"

# 3. 查看当前节点并沿合法出口推进（将 RUN_ID 替换为上一步输出首行的真实 ID）
node packages/cli/dist/main.js status RUN_ID
node packages/cli/dist/main.js next RUN_ID --via implemented

# 4. 启动本地 Studio（默认 http://127.0.0.1:4318）
node packages/cli/dist/main.js studio
```

### 方式 B：可选注册全局 `fa` / `flowagent` 命令

将当前仓库的编译产物链接为全局命令，即可在任意目录直接使用 `fa`：

**macOS / Linux：**

```sh
cd packages/cli && pnpm link --global
fa --help
```

**Windows（PowerShell）：**

```powershell
# 若 pnpm link --global 提示需要全局目录，请先配置 PNPM_HOME 并加入 PATH
Push-Location packages/cli
try { pnpm link --global } finally { Pop-Location }
fa --help
```

> 若本机 `PATH` 中没有裸 `pnpm`，可将上述命令中的 `pnpm` 替换为 `corepack pnpm`。全局链接指向当前源码目录，请保留该目录并在拉取更新后重新执行 `pnpm build`。

可通过设置环境变量 `FLOWAGENT_HOME` 指定独立的数据目录（默认 `~/.flowagent`）。

## CLI 速查

所有命令均支持全局选项 `--lang en|zh-CN`、`--json`、`--no-orca`、`--help`。`run init`（新建时版本为 `0`）、`run apply-flow`、`next`、`jump`、`undo`、`close` 同时支持 `--as <执行方>` 与 `--expected-version <版本>`；`run archive`、`run unarchive`、`run rename`、`run delete` 仅支持 `--expected-version <版本>`；`init`、`preset`、`role`、`cond` 均不接受这两项。

| 命令 | 说明 |
| --- | --- |
| `fa init [--preset linear\|solo-agent\|team-review]` | 导入内置示例预设、排版、规矩及依赖岗位（不覆盖已有数据） |
| `fa preset list \| show <id> \| copy <源> <新> [--name <名称>]` | 列出、查看或复制工作流预设 |
| `fa preset apply <文件> [--layout <文件>] \| remove <id> --yes` | 新建/替换或永久删除预设 |
| `fa preset rules <id> [--file <路径>]` | 读取或替换预设全局规矩（最多 2000 个 Unicode 码点，空白文件清空） |
| `fa role list \| set <id> [--name ...] [--color ...] [--bind ...]` | 管理全局岗位（`human`、`none`、`routing:<说明>` 或 `orca-bot:<名称>`） |
| `fa role remove <id>` | 删除岗位并报告仍在引用它的预设 |
| `fa cond list \| add <id> --name <名称> \| set <id> [--name ...] [--value yes\|no] \| remove <id>` | 管理全局布尔条件 |
| `fa run init --preset <id> --entry <节点> [--title ...] [--link <类型:引用>]` | 基于预设创建新实例 |
| `fa list [--all]` | 列出进行中的未归档实例（`--all` 包含已归档与已结束实例） |
| `fa status <run>` | 查看当前节点、生效条件规则、预设规矩与合法出口 |
| `fa rules <run>` | 重读实例对应的完整预设规矩（适合会话压缩后恢复上下文） |
| `fa next <run> --via <出口> [--at <节点>]` | 沿当前节点的合法出口推进 |
| `fa jump <run> --to <节点> --reason <原因>` | 跳步到指定节点并记录原因 |
| `fa undo <run>` | 撤销最近一次推进（不可跨过 `init`、`edit`、`close`） |
| `fa close <run> [--cancel --reason <原因>]` | 在无出口节点正常结案，或带原因在任意节点作废 |
| `fa run archive <run> \| unarchive <run> \| rename <run> <标题> \| delete <run> --yes` | 归档、恢复、重命名或永久删除实例 |
| `fa run apply-flow <run> <文件> [--layout <文件>] [--move <旧>=<新>]` | 仅修改单个实例的流程副本，不影响预设 |
| `fa check <id> \| check --file <文件>` | 校验已有预设/实例或本地草稿 JSON 的结构合法性 |
| `fa studio [--port <端口>] [--no-open]` | 启动本地 Studio 服务（默认 `http://127.0.0.1:4318`） |

## 接入任意 Coding Agent

FlowAgent 不绑定特定 Agent 平台，任何能执行命令行工具的 Coding Agent 均可接入：

1. **安装通用 Skill**：将 [`skills/flowagent/SKILL.md`](skills/flowagent/SKILL.md) 复制或软链到目标工具的技能/规则目录：
   - **Claude Code**：`~/.claude/skills/flowagent/SKILL.md`（全局）或 `.claude/skills/flowagent/SKILL.md`（项目级）
   - **Codex**：`~/.codex/skills/flowagent/SKILL.md` 或 `.agents/skills/flowagent/SKILL.md`
   - **Cursor**：在 `.cursor/rules/` 下添加项目规则并引用 `skills/flowagent/SKILL.md`
   - **其他 Agent**：将 [`skills/flowagent/SKILL.md`](skills/flowagent/SKILL.md) 加入系统提示词或项目指令。
2. **查阅完整协议**：阅读 [AI 与 Agent 操作指南（中文）](docs/ai-guide.zh-CN.md)（[English Guide](docs/ai-guide.md)），了解数据文件结构、安全改图步骤、规则优先级与常见报错处理。

## Studio 可视化界面

`fa studio` 提供基于同一份本地数据的 Web 界面（编译产物位于 `packages/studio/dist`）：

- 查看进行中/已归档实例、已走路径、跳步记录与历史轨迹，并可直接在网页上走出口或撤销。
- 在画布上拖拽节点、拉线添加出口、自动排版、撤销/重做（`Ctrl+Z` / `Ctrl+Shift+Z`），存在结构错误时禁止保存。
- 在线编辑预设规矩（`Ctrl/Cmd+Enter` 保存）、全局岗位与布尔条件。
- 空数据目录进入 Studio 时，可直接点击「导入示例预设」一键导入 3 套内置示例。

前端开发时，可在运行 `fa studio`（端口 `4318`）的同时执行 `pnpm --filter @flowagent/studio dev` 启动 Vite 热更新。

## 可选：Orca 集成

FlowAgent 默认完全独立运行，不依赖 Orca。若本机使用 Orca，可按需启用只读集成：

- 使用 `fa run init --link orca-item:<编号> ...` 关联 Orca 事项，在 `fa status`、`fa list` 与 Studio 中展示状态。
- 使用 `fa role set <id> --bind orca-bot:<名称>` 绑定 Orca Bot，并在 `fa check` 时核对绑定是否存在。
- 设置 `FLOWAGENT_ORCA=off` 或传 `--no-orca` 可彻底关闭所有 Orca 查询；`FLOWAGENT_ORCA_BIN` 可覆盖可执行文件路径。所有 Orca 调用均为只读且 10 秒超时，不可用时不会阻塞工作流执行。

## 开发与测试

```sh
pnpm build
pnpm typecheck
pnpm test
```

## 开源协议

[MIT](LICENSE) © 2026 QCMaxcer
