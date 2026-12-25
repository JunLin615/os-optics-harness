/**
 * Strings of the header's requirement control (`DesignBindingControl.tsx`), the Command Center's team activity line and
 * the stopped run status. Spread into the workbench dictionary (`locales.ts`), so they keep the workbench namespace.
 * Requirement ids and paths are never shown (except a project folder that is gone): only names, solution names and these words.
 *
 * Vocabulary: the container is a requirement (需求); a line of development answering it is a solution (方案). "Design"
 * (设计) is only the optical design itself, the design tree and the design team (`test/unit/vocabulary.test.ts`).
 */
export const designBindingEn = {
  'binding.menu': 'Requirement',
  'binding.none': 'Choose requirement',
  'binding.noneHint': 'This conversation is not working on a requirement yet. Continue one here or start a new one; otherwise the assistant chooses before it first changes something.',
  'binding.currentHint': 'The requirement this conversation works on',
  'binding.solution': 'Solution',
  'binding.continue': 'Continue another requirement',
  'binding.continueHint': 'This conversation continues an existing requirement of this workspace.',
  'binding.new': 'New requirement',
  'binding.newHint': 'This conversation starts a new requirement. Other requirements stay as they are.',
  'binding.copy': 'New solution from this one',
  'binding.copyHint': 'Start another solution of this requirement from the current state. The current solution stays as it is.',
  'binding.rename': 'Edit name and statement',
  'binding.renameHint': 'Correct the name or the statement of this requirement. The earlier statement is kept.',
  'binding.browse': 'Browse all requirements',
  'binding.browseHint': 'Show every requirement of this workspace in the Viewer, read-only.',
  'binding.back': 'Back to this requirement',
  'binding.browsing': 'Browsing all requirements (read-only)',
  'binding.title': 'Name',
  'binding.spec': 'What is to be designed (optional)',
  'binding.create': 'Create',
  'binding.save': 'Save',
  'binding.cancel': 'Cancel',
  'binding.empty': 'No other requirements in this workspace yet.',
  'binding.loading': 'Loading…',
  'binding.status.active': 'In progress',
  'binding.status.delivered': 'Delivered',
  'binding.error.DESIGN_BUSY': 'The assistant is still working in this conversation. Wait until it finishes, or stop it, then change the requirement or solution.',
  'binding.error.DESIGN_AMBIGUOUS': 'Several requirements match. Pick one from the list.',
  'binding.error.DESIGN_NOT_FOUND': 'That requirement is no longer in this workspace.',
  'binding.error.other': 'The requirement could not be changed. Try again.',
  'binding.switched.requirement': 'Now working on requirement "{name}", solution {solution}',
  'binding.switched.solution': 'Switched to solution {solution} of requirement "{name}"',
  'binding.switched.unanswered': 'No requirement was chosen: started the new requirement "{name}", solution {solution}',
  'binding.switched.belongs': 'This belongs to "{name}" instead',
  'binding.switched.close': 'Close',
  'binding.lost': 'The work of this conversation is not at {folder}. The project folder was moved, renamed, deleted or replaced (by an older copy, for example), or its drive is not connected. To go on here, connect the drive or put the folder back (an empty folder that is there now can be removed). If it has a new place, add that folder as a workspace and continue the requirement in a new conversation there.',
  'binding.choice.ask': 'The assistant is waiting to know which requirement this conversation is for. Continue one, or start a new one:',
  'binding.choice.continue': 'Continue "{name}"',
  'binding.choice.more': 'More…',
  'binding.choice.new': 'Start a new requirement',
  'activity.region': 'Design team activity',
  'activity.lead': 'The lead is working',
  'status.stopped': 'Stopped',
}

export type DesignBindingDict = typeof designBindingEn

export const designBindingZh: DesignBindingDict = {
  'binding.menu': '需求',
  'binding.none': '选择需求',
  'binding.noneHint': '此对话还没有对应的需求。可以在这里继续已有的需求或新建一个；否则助手会在第一次修改前先选定。',
  'binding.currentHint': '此对话正在处理的需求',
  'binding.solution': '方案',
  'binding.continue': '继续另一个需求',
  'binding.continueHint': '此对话继续此工作区中已有的一个需求。',
  'binding.new': '新建需求',
  'binding.newHint': '此对话开始一个新需求，其他需求保持不变。',
  'binding.copy': '由当前方案新建方案',
  'binding.copyHint': '从当前状态开始此需求的另一个方案，当前方案保持不变。',
  'binding.rename': '修改名称和需求说明',
  'binding.renameHint': '更正此需求的名称或说明，原先的说明会保留。',
  'binding.browse': '浏览全部需求',
  'binding.browseHint': '在查看器中以只读方式显示此工作区的所有需求。',
  'binding.back': '返回此需求',
  'binding.browsing': '正在浏览全部需求（只读）',
  'binding.title': '名称',
  'binding.spec': '需求说明（可选）',
  'binding.create': '创建',
  'binding.save': '保存',
  'binding.cancel': '取消',
  'binding.empty': '此工作区中还没有其他需求。',
  'binding.loading': '正在加载…',
  'binding.status.active': '进行中',
  'binding.status.delivered': '已交付',
  'binding.error.DESIGN_BUSY': '助手仍在此对话中工作。请等它完成或先停止，然后再更换需求或方案。',
  'binding.error.DESIGN_AMBIGUOUS': '有多个需求符合，请从列表中选择一个。',
  'binding.error.DESIGN_NOT_FOUND': '该需求已不在此工作区中。',
  'binding.error.other': '未能更换需求，请重试。',
  'binding.switched.requirement': '现在处理需求「{name}」，方案 {solution}',
  'binding.switched.solution': '已切换到需求「{name}」的方案 {solution}',
  'binding.switched.unanswered': '未选择需求：已新建需求「{name}」，方案 {solution}',
  'binding.switched.belongs': '这其实属于「{name}」',
  'binding.switched.close': '关闭',
  'binding.lost': '此对话的工作不在 {folder}。项目文件夹已被移动、重命名、删除或替换（例如换成了较旧的副本），或者它所在的磁盘没有连接。连接磁盘或把文件夹放回原处（那里现有的空文件夹可以删除）后，即可在此继续。如果它有了新位置，请把那个文件夹添加为工作区，并在那里用新对话继续该需求。',
  'binding.choice.ask': '助手正在等待确定此对话处理哪个需求。请继续已有的一个，或开始一个新需求：',
  'binding.choice.continue': '继续「{name}」',
  'binding.choice.more': '更多…',
  'binding.choice.new': '开始新需求',
  'activity.region': '设计团队动态',
  'activity.lead': '主助手正在工作',
  'status.stopped': '已停止',
}

/** The refusal sentence key for a route code (unknown codes: the generic sentence). */
export function bindingErrorKey(code: string): keyof DesignBindingDict {
  const key = `binding.error.${code}`
  return Object.hasOwn(designBindingEn, key) ? key as keyof DesignBindingDict : 'binding.error.other'
}
