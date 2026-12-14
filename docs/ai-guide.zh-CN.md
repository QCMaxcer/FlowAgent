[English](ai-guide.md) | [简体中文](ai-guide.zh-CN.md)

# AI 与 Agent 操作指南：运行、查看和修改 FlowAgent 流程

先确认要改的是**以后新建的实例**（改预设）、**一个现有实例**（改它的流程副本），还是**所有引用同一岗位或条件的流程**（改全局库）。新建实例时会复制预设和布局，之后两份图互不覆盖。

**不要直接改数据目录里的文件**。数据根目录由 `FLOWAGENT_HOME` 指定，默认是 `~/.flowagent`。草稿放在目录外，保存为 UTF-8 JSON。Studio 和命令行改的是同一份数据；每次修改都必须过结构检查（`fa check`），不能只看文件能否解析。

以下示例假设 `fa` 已在 `PATH` 中（未全局链接时可用 `node packages/cli/dist/main.js` 替代），使用 `demo` 作为示例预设、`20261214-abcd` 作为示例实例 ID，操作时替换为实际 ID 和版本。各节是独立操作，不要整篇顺序执行，尤其是删除命令。

## 1. 初始化示例与查看状态

若数据目录为空，可先导入 3 套内置示例预设（`linear`、`solo-agent`、`team-review`）及对应岗位，不覆盖已有数据：

```sh
fa init
fa init --preset solo-agent
```

查看预设和实例状态：

```sh
fa preset list
fa preset show demo --json
fa list
fa list --all
fa status 20261214-abcd --json
```

- `fa list` 默认只列未归档的进行中实例；看全部用 `fa list --all`。
- 预设详情在 `result.flow` 和 `result.layout`。实例状态看 `result.state`（含 `version`）、`result.archived`、`result.positions`（当前位置、描述、岗位及合法出口）、顶层 `result.activeRules`（当前位置生效的条件规则汇总）与可选的 `result.presetRules`。`status` 不是整张图。
- **执行优先级**：**生效中的条件规则（`result.activeRules`） > 预设规矩 > 节点描述**。这些指令指导当前节点如何执行，不会自动选择出口。
- **预设规矩送达**：`fa run init` 和第一次看到新版的 `fa status` 会展示规矩全文并记为已看。后续 `status` 只提醒版本和字数；清空仅提醒一次。JSON 中读 `result.presetRules`，仅 `fresh: true` 时带 `text`。**会话压缩后先运行 `fa rules <run>` 重读完整规矩**。预设已删除时，该命令会显示该实例最后读过的规矩（如有）。

## 2. 推进、跳步、撤销与结束

```sh
fa run init --preset demo --entry review --title "Review draft"
fa next 20261214-abcd --via pass
fa jump 20261214-abcd --to done --reason "已记录线下审批"
fa undo 20261214-abcd
fa close 20261214-abcd
fa close 20261214-abcd --cancel --reason "需求取消"
```

- 用 `fa next <run> --via <出口>` 沿当前节点的合法出口推进（多位置时用 `--at <节点>` 指定）。
- 仅在确实需要越过声明出口时使用 `fa jump <run> --to <节点> --reason <原因>`，原因必填并写入轨迹。
- `fa undo <run>` 撤销最近一次推进，不可跨过 `init`、`edit`（`apply-flow`）或 `close`。
- 仅到达结束节点（`end`）仍为 `active`（进行中）。正常结案 `fa close <run>` 只在所有当前位置都没有出口时允许；提前终止须使用 `--cancel --reason` 作废。结案与作废均会自动归档，且不可恢复为进行中。
- `run init`（新建时 `--expected-version 0`）、`run apply-flow`、`next`、`jump`、`undo`、`close` 同时支持 `--as <执行方>`（或环境变量 `FLOWAGENT_ACTOR`）与 `--expected-version <版本>`；`run archive`、`run unarchive`、`run rename`、`run delete` 仅支持 `--expected-version <版本>`；`init`、`preset`、`role`、`cond` 均不接受这两项。

## 3. 修改预设与预设规矩

若只改对该预设所有实例（包括进行中的实例）立即生效的预设规矩，不要改图，直接使用 `preset rules`：

```sh
fa preset rules demo
fa preset rules demo --file rules.md
```

规矩从 UTF-8 文件读取，最多 2000 个 Unicode 码点；空白文件会清空规矩，内容未变不升版。

修改预设流程图步骤：

1. 用 `fa preset show demo --json` 导出。确认 `ok` 为 `true`，只把 `result.flow` 对象保存为 `draft.json`；需要改布局时，把 `result.layout` 另存为 `layout.json`。不要把整段命令输出交给检查或应用命令。
2. 按第 5 节改草稿。保留原 `id`，因为 `preset apply` 会按草稿内的 ID 整体替换或新建预设，不是合并局部字段。
3. 检查完整草稿：

```sh
fa check --file draft.json
```

成功输出 `没有结构错误。`。有错误先修再查；有警告也要逐条核实（如节点不可达、岗位或条件不存在）。此检查不验证独立布局文件。

4. 再读一次预设，确认没有并发修改（CLI 的 `preset apply` 没有版本参数）。下面两条**择一**：只改语义时不传 `--layout` 以保留已有节点的坐标；要一起保存坐标则提供完整布局：

```sh
fa preset apply draft.json
fa preset apply draft.json --layout layout.json
```

5. 保存后再检查并回读，核对入口、出口和布局：

```sh
fa check demo
fa preset show demo --json
```

## 4. 只改一个进行中实例的流程

1. 确认实例仍是 `active`，记下状态 `version`。**只读复制** `runs/<run-id>/flow.json` 到数据目录外的 `run.json`，不要拿最新预设代替。需要改坐标时同样复制该实例目录的 `layout.json`。
2. 改草稿并检查。`check --file` 按预设严格检查入口，保留有效的 `entries`，不要为消除报错覆盖原实例的其他改动。

```sh
fa status 20261214-abcd --json
fa check --file run.json
```

3. 带 `--expected-version` 应用修改。如果当前节点 ID 被删除或改名（例如 `review` 改为 `audit`），用 `--move 旧节点=新节点` 为每个消失的当前位置指定落点；若当前节点仍在，去掉 `--move`。需要同时改布局时附加 `--layout layout.json`。

```sh
fa run apply-flow 20261214-abcd run.json --expected-version 1 --move review=audit
fa check 20261214-abcd
fa status 20261214-abcd --json
```

改图记入 `history.jsonl` 的 `edit` 轨迹，不会修改预设。Studio 保存实例时检查版本，保存预设或全局库时检查修订标识（ETag）。**遇到冲突重新读取再合并重查**，不要盲目把版本号改大或去掉保护参数。

## 5. 常见改法

以下基于第 6 节的 `demo`，每行是独立改法；修改后按第 3 或第 4 节检查、应用并复查。

| 需求 | 在草稿中怎么改 |
| --- | --- |
| 改描述 | 改 `nodes.review.description`，写清输入、要做的事、验收标准和出口选择。检查是否有生效条件规则或预设规矩覆盖新描述。 |
| 加节点 | 新增 `verify`，设 `kind` 为 `normal`、`exits` 为 `[{"name":"verified","to":"done"}]`，把 `review` 的 `pass` 指向 `verify`。新节点可不给坐标，在 Studio 中自动排版并保存。 |
| 加分支 / 回环 | 在 `nodes.review.exits` 追加 `{"name":"retry","to":"review"}`，描述里写明何时复查、何时通过。分支用多个出口，不用 `split`。 |
| 删节点 | 先把所有指向它的出口改到其他节点，更新受影响的 `entries`，再删节点和对应坐标。确保不留无出口的普通节点；若删除实例当前位置须传 `--move`。 |
| 改节点 ID | 改 `nodes` 中的键，同步改所有页中指向旧 ID 的 `exits[].to`（含自环）和 `entries`；要保留坐标则同步改 `layout.positions` 的键并提交布局。不要改 `history.jsonl`。 |
| 只改当前实例 | 复制该实例的 `flow.json` 按第 4 节做，不要执行 `preset apply`。 |

### 管理岗位、条件及条件规则

先查看现有库，避免覆盖同名岗位或误改其他流程的条件：

```sh
fa role list --json
fa cond list --json
fa role set reviewer --name Reviewer --color '#336699' --bind human
fa cond add urgent --name Urgent
fa cond set urgent --value yes
```

- 岗位通过 `fa role` 管理，创建后把岗位 ID 加入节点 `roles` 数组。通用绑定类型支持 `routing:<说明>`、`human` 与 `none`。
- 条件通过 `fa cond` 管理，新增默认关闭（`false`）。在节点 `rules` 中添加 `{"cond":"urgent","note":"Review immediately."}`，同一节点不能重复引用同一条件；缺失条件不生效且产生警告。
- 用 `fa cond set <id> --value yes|no` 开关已有条件立即生效，无需重写图。固定规则写进 `description`，随开关变化的覆盖指令写进 `rules`。

## 6. 数据文件与最小实例

除逐行记录的 `history.jsonl` 外，`schemaVersion` 均为格式版本 `1`（不同于实例的写入 `version`）。预设、岗位、条件 ID 用 1–64 位小写英文字母、数字、下划线或连字符，以字母或数字开头；节点和页 ID 可用 1–64 个 Unicode 字母、数字、下划线或连字符。

### 全局库

`roles.json`：

```json
{"schemaVersion":1,"roles":{"reviewer":{"name":"Reviewer","color":"#336699","binding":{"type":"human"}}}}
```

`conditions.json`（没有该文件时条件库为空）：

```json
{"schemaVersion":1,"conditions":{"urgent":{"name":"Urgent","type":"bool","value":true}}}
```

### 预设流程与布局

`presets/demo.json`：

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

| 节点字段 | 含义和约束 |
| --- | --- |
| `title` | 显示标题；改标题不改变节点 ID。 |
| `page` | 所在页的 ID，必须在 `pages` 中存在。 |
| `roles` | 参与岗位 ID 数组，可为空，可多选。 |
| `owner` | 是否需要人/主人参与（布尔值，中文界面显示为「主人参与」，不是岗位 ID）。 |
| `kind` | `normal` 为普通节点，至少一个出口；`end` 为结束节点，可无出口。`split`、`join` 在第一版暂不支持。 |
| `description` | 给执行者的操作说明和出口判断标准。 |
| `exits` | 出口数组（可跨页）。出口名去首尾空白后须为 1–64 个字符且不含换行（否则报 `INVALID_DATA`）。同一节点内出口名和目标分别不能重复。 |
| `rules` | 可选数组 `{cond, note}`；条件为真时指令优先于预设规矩和 `description`。 |

`presets/demo.layout.json`：

```json
{"schemaVersion":1,"positions":{"review":{"x":40,"y":80}}}
```

### 实例目录文件（`runs/<run-id>/`）

1. `flow.json`：独立流程副本。
2. `layout.json`：独立坐标副本。
3. `state.json`：运行状态（`runId`、可选 `title`、`presetId`、`presetName`、`createdAt`、`status`：`active`/`done`/`cancelled`、`positions`：当前位置与节点 ID，**不是坐标**、`visits`、`links`、`version`）。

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

4. `history.jsonl`：追加式 JSON Lines（`seq`、`at`、`kind`：`init`/`next`/`jump`/`undo`/`edit`/`close`，以及 `from`/`to`、`fromTitle`/`toTitle`、`exit`、`reason`、`actor`、`activeConditions`、`undoes`、`added`/`removed`、`moves`）。
5. `meta.json`（按需生成）：`archived`、可选 `archivedAt`、可选覆盖标题 `title`。

## 7. 重命名、归档与删除

- **重命名**：`fa run rename <run> <新标题>`（1–80 字符，含已结束实例），不改变 `version` 和轨迹。
- **手动归档与恢复**：`fa run archive <run>` 只隐藏进行中实例，不结束实例也不改变版本或撤销历史，可用 `fa run unarchive <run>` 恢复；已结束实例自动归档，不能恢复。
- **删除实例（不可撤销）**：`fa run delete <run>` 不带 `--yes` 会拒绝执行；得到明确确认后再执行 `fa run delete <run> --yes`。`run delete` 在删除前仍会读取并校验实例文件与历史记录（`--yes` 仅确认删除意图）；若 JSON 损坏、必要文件缺失或历史/版本不一致，命令仍会失败，此时应停止并向数据所有者报告错误，不要直接编辑或删除数据目录中的文件。
- **删除预设（不可撤销）**：`fa preset remove <preset> --yes` 永久删除预设；已创建的实例保留各自副本，显示预设 ID 而非名称。

## 8. 常见报错

传 `--json` 时，失败返回 `{ok: false, error: {code, message, data}}`。

| 代码 | 中文提示 | 处理方式 |
| --- | --- | --- |
| `CHECK_FAILED` | 流程未通过结构检查。 | 查看 `error.data.errors`，逐项修复后重新 `fa check --file`。 |
| `missing_target` | 出口指向不存在的节点 | 按 `node`、`exit` 找到出口并修正 `to`。 |
| `duplicate_exit` | 出口重名 | 给同一节点的各出口不同名称。 |
| `duplicate_target` | 多个出口指向同一节点 | 合并相同去向，或改成不同目标。 |
| `MOVE_REQUIRED` | 请对每个被删除的当前节点指定 --move。 | 重读 `status`，传入 `--move <旧节点>=<新节点>`。 |
| `VERSION_CONFLICT` | 已被其他操作修改，请重新执行 status。 | 重读实例状态与副本，合并改动并重查后再提交。 |
| `REVISION_CONFLICT` | 数据已被其他操作修改，请刷新后重试。 | 刷新后基于最新预设或全局库重新编辑。 |
| `UNARCHIVE_INACTIVE` | 已结束的事项不能恢复 | 保留原记录，需要继续时另建实例。 |
| `DELETE_CONFIRMATION_REQUIRED` | 删除后不能恢复，请加 --yes 确认。 | 确认永久删除意图；只想隐藏时改用 `run archive`。 |

## 9. 可选：Orca 集成

FlowAgent 默认完全离线运行，不依赖 Orca。若本机已安装并启用 Orca：

- 使用 `fa run init --link orca-item:<编号> ...` 关联 Orca 事项，`fa status` 与 `fa list` 会在可用时展示标题与状态；删除 FlowAgent 实例不会影响关联的 Orca 事项。
- 使用 `fa role set <id> --bind orca-bot:<名称>` 绑定 Orca Bot，`fa check` 会在找不到 Bot 时给出警告，不阻塞保存。
- 传 `--no-orca` 或设置 `FLOWAGENT_ORCA=off` 可禁用所有 Orca 子进程调用；设置 `FLOWAGENT_ORCA_BIN` 可覆盖可执行文件路径。
