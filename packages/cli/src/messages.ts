import type { ErrorCode, IssueCode } from '@flowagent/core';
import type { OrcaErrorCode } from '@flowagent/orca-adapter';

type Labels = {
  help: string; run: string; preset: string; status: string; version: string; node: string; page: string;
  roles: string; owner: string; description: string; visits: string; exits: string;
  jump: string; atEndHint: string; unknownActor: string; missingRole: string; yes: string; no: string;
  noResults: string; saved: string; removed: string; stillReferenced: string;
  importedPresets: string; skippedPresets: string; importedRoles: string; skippedRoles: string;
  exampleSelection: string;
  activeRules: string; referencedRuns: string;
  cliRulesLine: (n: number, m: number, run: string) => string;
  cliRulesNew: (n: number) => string; cliRulesCleared: (n: number) => string;
  cliRulesGone: string; cliRulesNone: string; cliRulesGoneNone: string;
  rulesSaved: (n: number) => string; rulesTooLong: string;
  errors: string; warnings: string; checkOk: string; invalidOption: string;
  archived: string; deleted: string; cleanupPending: string;
  active: string; done: string; cancelled: string; human: string; none: string; routing: string; 'orca-bot': string;
  initBarrier: string; editBarrier: string; closeBarrier: string;
  nodeHasExits: (title: string) => string;
  orcaItem: string; orcaDetailsSkipped: string; orcaBindingSkipped: string; orcaBotMissing: string;
};
type Pack = {
  labels: Labels;
  errors: Record<ErrorCode, string>;
  issues: Record<IssueCode, string>;
  orcaErrors: Record<OrcaErrorCode, string>;
  studio: {
    listening: string; portInUse: string; openFailed: string; notBuilt: string;
    precondition: string; rulesPrecondition: string; conflict: string; payloadTooLarge: string; allowedMethods: string;
    blankPage: string; blankStart: string; blankEnd: string; blankExit: string;
    forbidden: string; methodNotAllowed: string;
  };
};

export const packs = {
  en: {
    labels: {
      help: `Usage: fa <command> [options]
  init [--preset linear|solo-agent|team-review] (import all examples by default without overwriting)
  run init --preset ID --entry NODE [--title TITLE] [--link TYPE:REF]
  status RUN | list [--all]
  rules RUN
  next RUN --via EXIT [--at NODE]
  jump RUN --to NODE --reason REASON | undo RUN
  close RUN [--cancel --reason REASON] (requires a node with no exits unless --cancel)
  run archive RUN | run unarchive RUN | run delete RUN --yes | run rename RUN TITLE
  run apply-flow RUN FILE [--layout FILE] [--move OLD=NEW]
  check ID | check --file FILE
  preset list | show ID | copy SOURCE TARGET [--name NAME] | apply FILE [--layout FILE] | remove ID --yes
  preset rules ID [--file FILE]
  role list | set ID [--name NAME] [--color COLOR] [--bind BINDING | --bind-file FILE] | remove ID
  cond list | add ID --name NAME | set ID [--name NAME] [--value yes|no] | remove ID
  studio [--port N] [--no-open]
Write options: --as ACTOR, --expected-version N (0 for a new run)
Global options: --lang en|zh-CN, --json, --no-orca, --help`,
      run: 'Run', preset: 'Preset', status: 'Status', version: 'Version', node: 'Node', page: 'Page', roles: 'Roles',
      owner: 'Owner participates', description: 'Description', visits: 'Arrival count', exits: 'Allowed exits',
      jump: 'Last effective action was a jump', atEndHint: 'At an end node. Run fa close to finish.',
      unknownActor: '(unspecified actor)', missingRole: '(missing role)', yes: 'yes', no: 'no', noResults: '(none)',
      saved: 'Saved', removed: 'Removed', stillReferenced: 'Still referenced by presets',
      importedPresets: 'Imported presets', skippedPresets: 'Skipped presets',
      importedRoles: 'Imported roles', skippedRoles: 'Skipped roles',
      exampleSelection: 'Select at least one built-in example: linear, solo-agent, or team-review.',
      activeRules: 'Active condition rules (override preset rules and the description above)', referencedRuns: 'Still referenced by these runs',
      cliRulesLine: (n, m, run) => `Preset rules v${n} (${m} chars). Not read yet or context compacted? Run fa rules ${run}.`,
      cliRulesNew: n => `Preset rules updated to v${n} (override node descriptions below; condition rules override these):`,
      cliRulesCleared: n => `Preset rules cleared (v${n}).`,
      cliRulesGone: 'Preset was deleted. Last version seen:', cliRulesNone: 'This preset has no rules yet',
      cliRulesGoneNone: 'This preset was deleted; no rules to show',
      rulesSaved: n => `Rules saved (version ${n})`, rulesTooLong: 'Could not save rules: over 2000 characters',
      errors: 'Errors', warnings: 'Warnings', checkOk: 'No structural errors.', invalidOption: 'Invalid arguments. See fa --help.',
      archived: 'Archived', deleted: 'Deleted',
      cleanupPending: 'Warning: could not remove the remaining directory',
      active: 'active', done: 'done', cancelled: 'cancelled', human: 'human', none: 'unbound',
      routing: 'routing', 'orca-bot': 'Orca bot', initBarrier: 'Cannot undo initialization.',
      editBarrier: 'Cannot undo across a flow edit.', closeBarrier: 'Cannot undo a closed run.',
      nodeHasExits: title => `Node "${title}" still has exits. Use fa next to reach an end node, or --cancel to cancel the run.`,
      orcaItem: 'Orca item', orcaDetailsSkipped: 'Some Orca item details were not loaded',
      orcaBindingSkipped: 'Orca bot binding check skipped', orcaBotMissing: 'Bound Orca bot not found',
    },
    studio: {
      listening: 'Studio listening at', portInUse: 'Studio port is in use. Try --port with a different port.',
      openFailed: 'Could not open the default browser.', notBuilt: 'The Studio web page has not been built.',
      precondition: 'If-Match is required.', rulesPrecondition: 'X-FlowAgent-Rules-Revision is required.',
      conflict: 'The data changed. Reload and try again.',
      payloadTooLarge: 'The request exceeds 1 MB.', allowedMethods: 'This method is not allowed for the resource.',
      blankPage: 'Main', blankStart: 'Start', blankEnd: 'End', blankExit: 'Continue',
      forbidden: 'Forbidden request.', methodNotAllowed: 'Only GET is allowed.',
    },
    orcaErrors: {
      ORCA_DISABLED: 'Orca integration is disabled', ORCA_NOT_FOUND: 'Orca executable not found',
      ORCA_TIMEOUT: 'Orca unavailable (timed out)', ORCA_SPAWN_FAILED: 'Could not run Orca',
      ORCA_EXIT_NONZERO: 'Orca exited unsuccessfully', ORCA_OUTPUT_LIMIT: 'Orca output exceeded the size limit',
      ORCA_BAD_JSON: 'Orca returned malformed JSON', ORCA_BAD_RESPONSE: 'Orca returned unexpected data',
      ORCA_REJECTED: 'Orca rejected the request', ORCA_INVALID_ARGUMENT: 'Invalid Orca reference',
    },
    errors: {
      INVALID_ARGUMENT: 'Invalid arguments. See fa --help.', INVALID_ID: 'Invalid identifier.',
      INVALID_DATA: 'Invalid data or inconsistent stored state.', INVALID_JSON: 'Malformed JSON.',
      UNSUPPORTED_SCHEMA: 'Unsupported schemaVersion.', CHECK_FAILED: 'Flow failed structural checks.',
      INVALID_ENTRY: 'The selected node is not an allowed entry.', REASON_REQUIRED: 'A non-empty reason is required.',
      INVALID_MOVE: 'A migration must map a removed current node to an existing target.', IO_ERROR: 'File operation failed.',
      DELETE_CONFIRMATION_REQUIRED: 'Deleting is permanent. Add --yes to confirm.',
      PRESET_RECOVERY_REQUIRED: 'Preset deletion did not complete. Restore the listed files before using its rules.',
      UNARCHIVE_INACTIVE: 'An ended run cannot be unarchived.',
      INVALID_EXIT: 'That exit is not available from the current node.', RUN_INACTIVE: 'The run has already ended.',
      POSITION_REQUIRED: 'Select a current position with --at.', INVALID_POSITION: 'No unique current position matches that node.',
      UNDO_BLOCKED: 'There is no reversible transition here.', MOVE_REQUIRED: 'Provide --move for every removed current node.',
      REVISION_CONFLICT: 'The data changed. Reload and try again.', EXISTS: 'The ID already exists.',
      VERSION_CONFLICT: 'The run changed; run status again.', LOCK_TIMEOUT: 'Timed out or lost ownership of the data lock. If you confirm no process holds it, you can manually delete the indicated lock file.',
      NOT_FOUND: 'Object or file not found.',
    },
    issues: {
      missing_target: 'Exit targets a missing node', empty_entries: 'No entry nodes', missing_entry: 'Entry node does not exist',
      duplicate_exit: 'Duplicate exit name', duplicate_target: 'Several exits lead to one node', no_exits: 'Non-end node has no exit', missing_page: 'Node page does not exist',
      missing_position: 'Current position is outside the flow', unsupported_kind: 'Node kind not supported in version 1',
      unreachable: 'Node is unreachable from the entries', missing_role: 'Node references a missing role',
      unbound_role: 'Node references an unbound role', duplicate_condition: 'Node references the condition more than once',
      missing_condition: 'Node references a missing condition', empty_rule_note: 'Condition rule note is empty',
    },
  },
  'zh-CN': {
    labels: {
      help: `用法：fa <命令> [选项]
  init [--preset linear|solo-agent|team-review]（默认导入全部示例，不覆盖已有数据）
  run init --preset 预设 --entry 入口 [--title 标题] [--link 类型:引用]
  status 实例 | list [--all]
  rules 实例
  next 实例 --via 出口 [--at 节点]
  jump 实例 --to 节点 --reason 原因 | undo 实例
  close 实例 [--cancel --reason 原因]（正常结案需在无出口节点，--cancel 不限）
  run archive 实例 | run unarchive 实例 | run delete 实例 --yes | run rename 实例 标题
  run apply-flow 实例 文件 [--layout 排版文件] [--move 旧节点=新节点]
  check 标识 | check --file 文件
  preset list | show 预设 | copy 源预设 新预设 [--name 名称] | apply 文件 [--layout 排版文件] | remove 预设 --yes
  preset rules 预设 [--file 文件]
  role list | set 岗位 [--name 名称] [--color 颜色] [--bind 绑定 | --bind-file 文件] | remove 岗位
  cond list | add 标识 --name 名称 | set 标识 [--name 名称] [--value yes|no] | remove 标识
  studio [--port 端口] [--no-open]
写命令选项：--as 执行方、--expected-version 版本（新建时为 0）
全局选项：--lang en|zh-CN、--json、--no-orca、--help`,
      run: '实例', preset: '预设', status: '状态', version: '版本', node: '节点', page: '页面', roles: '岗位',
      owner: '主人参与', description: '描述', visits: '本节点到达次数', exits: '合法出口',
      jump: '最近一次有效操作是跳步', atEndHint: '已到达结束节点，可执行 fa close 结束实例。',
      unknownActor: '（未指定执行方）', missingRole: '（岗位不存在）', yes: '是', no: '否', noResults: '（无）',
      saved: '已保存', removed: '已删除', stillReferenced: '仍被这些预设引用',
      importedPresets: '已导入的预设', skippedPresets: '已跳过的预设',
      importedRoles: '已导入的岗位', skippedRoles: '已跳过的岗位',
      exampleSelection: '请至少选择一个内置示例：linear、solo-agent 或 team-review。',
      activeRules: '生效中的条件规则（优先于预设规矩和上面的描述）', referencedRuns: '仍被这些实例引用',
      cliRulesLine: (n, m, run) => `本预设规矩第 ${n} 版（${m} 字）；没看过或会话压缩过，运行 fa rules ${run} 重读。`,
      cliRulesNew: n => `本预设规矩已更新到第 ${n} 版（高于下面的节点描述，低于条件规则）：`,
      cliRulesCleared: n => `本预设规矩已清空（第 ${n} 版）。`,
      cliRulesGone: '预设已删除，以下是最后一次看到的版本：', cliRulesNone: '这个预设还没有规矩',
      cliRulesGoneNone: '这个预设已删除，没有可显示的规矩',
      rulesSaved: n => `规矩已保存（第 ${n} 版）`, rulesTooLong: '规矩保存失败：超过 2000 字',
      errors: '错误', warnings: '警告', checkOk: '没有结构错误。', invalidOption: '参数无效。请查看 fa --help。',
      archived: '已归档', deleted: '已删除',
      cleanupPending: '警告：未能清理残留目录',
      active: '进行中', done: '已完成', cancelled: '已作废', human: '人', none: '未绑定',
      routing: '路由', 'orca-bot': 'Orca Bot', initBarrier: '不能撤销初始化。',
      editBarrier: '不能跨过流程编辑撤销。', closeBarrier: '不能撤销已结束的实例。',
      nodeHasExits: title => `当前节点「${title}」还有出口，不能结案。先用 fa next 走到终点，或用 --cancel 作废。`,
      orcaItem: 'Orca 事项', orcaDetailsSkipped: '部分 Orca 事项详情未加载',
      orcaBindingSkipped: '已跳过 Orca Bot 绑定检查', orcaBotMissing: '找不到绑定的 Orca Bot',
    },
    studio: {
      listening: 'Studio 正在监听：', portInUse: 'Studio 端口已被占用。请用 --port 指定其他端口。',
      openFailed: '无法打开默认浏览器。', notBuilt: '网页尚未构建。',
      precondition: '必须提供 If-Match。', rulesPrecondition: '必须提供 X-FlowAgent-Rules-Revision。',
      conflict: '数据已被其他操作修改，请刷新后重试。',
      payloadTooLarge: '请求超过 1 MB。', allowedMethods: '此资源不接受该请求方法。',
      blankPage: '主流程', blankStart: '开始', blankEnd: '结束', blankExit: '继续',
      forbidden: '禁止访问。', methodNotAllowed: '仅接受 GET 请求。',
    },
    orcaErrors: {
      ORCA_DISABLED: 'Orca 对接已关闭', ORCA_NOT_FOUND: '找不到 Orca 可执行文件',
      ORCA_TIMEOUT: 'Orca 不可用（响应超时）', ORCA_SPAWN_FAILED: '无法运行 Orca',
      ORCA_EXIT_NONZERO: 'Orca 异常退出', ORCA_OUTPUT_LIMIT: 'Orca 输出超出大小上限',
      ORCA_BAD_JSON: 'Orca 返回的 JSON 无效', ORCA_BAD_RESPONSE: 'Orca 返回的数据格式不符',
      ORCA_REJECTED: 'Orca 拒绝了请求', ORCA_INVALID_ARGUMENT: 'Orca 引用无效',
    },
    errors: {
      INVALID_ARGUMENT: '参数无效。请查看 fa --help。', INVALID_ID: '标识无效。',
      INVALID_DATA: '数据无效或保存的状态不一致。', INVALID_JSON: 'JSON 已损坏。',
      UNSUPPORTED_SCHEMA: '不支持此 schemaVersion。', CHECK_FAILED: '流程未通过结构检查。',
      INVALID_ENTRY: '指定节点不是合法入口。', REASON_REQUIRED: '必须填写非空原因。',
      INVALID_MOVE: '迁移必须从已删除的当前节点指向新图中存在的节点。', IO_ERROR: '文件操作失败。',
      DELETE_CONFIRMATION_REQUIRED: '删除后不能恢复，请加 --yes 确认。',
      PRESET_RECOVERY_REQUIRED: '预设删除未完成。请先恢复所列文件，再使用该预设的规矩。',
      UNARCHIVE_INACTIVE: '已结束的事项不能恢复',
      INVALID_EXIT: '当前节点没有这个出口。', RUN_INACTIVE: '实例已结束。',
      POSITION_REQUIRED: '请使用 --at 指定当前位置。', INVALID_POSITION: '指定节点没有唯一匹配的当前位置。',
      UNDO_BLOCKED: '当前没有可撤销的推进。', MOVE_REQUIRED: '请对每个被删除的当前节点指定 --move。',
      REVISION_CONFLICT: '数据已被其他操作修改，请刷新后重试。', EXISTS: '标识已存在。',
      VERSION_CONFLICT: '已被其他操作修改，请重新执行 status。', LOCK_TIMEOUT: '数据锁超时或已失去锁。确认没有进程持锁后，可手动删除所示路径的锁文件。',
      NOT_FOUND: '找不到对象或文件。',
    },
    issues: {
      missing_target: '出口指向不存在的节点', empty_entries: '没有入口节点', missing_entry: '入口节点不存在',
      duplicate_exit: '出口重名', duplicate_target: '多个出口指向同一节点', no_exits: '非结束节点没有出口', missing_page: '节点所在页不存在',
      missing_position: '当前位置不在流程中', unsupported_kind: '第一版暂不支持此节点类型',
      unreachable: '从任何入口都走不到该节点', missing_role: '节点引用不存在的岗位', unbound_role: '节点引用未绑定的岗位',
      duplicate_condition: '节点重复引用同一条件', missing_condition: '节点引用不存在的条件', empty_rule_note: '条件规则说明为空',
    },
  },
} satisfies Record<string, Pack>;
export function errorMessage(pack: Pack, code: ErrorCode, data: Record<string, unknown> = {}): string {
  if (code === 'PRESET_RECOVERY_REQUIRED') {
    return [pack.errors[code], data.id, data.rulesPath, data.layoutPath].filter(Boolean).join(' · ');
  }
  if (code === 'IO_ERROR' && data.reason === 'studio_port_in_use') return pack.studio.portInUse;
  if (code === 'INVALID_ARGUMENT' && data.reason === 'example_selection') return pack.labels.exampleSelection;
  if (code === 'INVALID_ARGUMENT' && data.reason === 'preset_rules_too_long') return pack.labels.rulesTooLong;
  if (code === 'INVALID_ARGUMENT' && data.reason === 'node_has_exits' && typeof data.title === 'string') {
    return pack.labels.nodeHasExits(data.title);
  }
  if (code === 'UNDO_BLOCKED') {
    if (data.kind === 'init') return pack.labels.initBarrier;
    if (data.kind === 'edit') return pack.labels.editBarrier;
    if (data.kind === 'close') return pack.labels.closeBarrier;
  }
  return pack.errors[code];
}
export type Language = keyof typeof packs;
export type { Pack };
