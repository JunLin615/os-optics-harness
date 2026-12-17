/**
 * Strings of the header's design control (`DesignBindingControl.tsx`), the Command Center's team activity line and the
 * stopped run status. Spread into the workbench dictionary (`locales.ts`), so they keep the workbench namespace.
 * Design ids, branch names and paths are never shown: only titles and these words.
 */
export const designBindingEn = {
  'binding.menu': 'Design',
  'binding.none': 'Choose design',
  'binding.noneHint': 'This conversation is not working on a design yet. The assistant starts a new one when it first changes something, or continue one here.',
  'binding.currentHint': 'The design this conversation works on',
  'binding.variant': 'Working copy',
  'binding.continue': 'Continue another design',
  'binding.continueHint': 'This conversation continues an existing design of this workspace.',
  'binding.new': 'New design',
  'binding.newHint': 'This conversation starts a new design. Other designs stay as they are.',
  'binding.copy': 'Copy as variant',
  'binding.copyHint': 'Work on a copy of this design. The original stays as it is.',
  'binding.browse': 'Browse all designs',
  'binding.browseHint': 'Show every design of this workspace in the Viewer, read-only.',
  'binding.back': 'Back to this design',
  'binding.browsing': 'Browsing all designs (read-only)',
  'binding.title': 'Name',
  'binding.spec': 'Requirements (optional)',
  'binding.create': 'Create',
  'binding.cancel': 'Cancel',
  'binding.empty': 'No other designs in this workspace yet.',
  'binding.loading': 'Loading…',
  'binding.status.active': 'In progress',
  'binding.status.delivered': 'Delivered',
  'binding.error.DESIGN_BUSY': 'The assistant is still working in this conversation. Wait until it finishes, or stop it, then change the design.',
  'binding.error.DESIGN_AMBIGUOUS': 'Several designs match. Pick one from the list.',
  'binding.error.DESIGN_NOT_FOUND': 'That design is no longer in this workspace.',
  'binding.error.other': 'The design could not be changed. Try again.',
  'activity.region': 'Design team activity',
  'activity.lead': 'The lead is working',
  'status.stopped': 'Stopped',
}

export type DesignBindingDict = typeof designBindingEn

export const designBindingZh: DesignBindingDict = {
  'binding.menu': '设计',
  'binding.none': '选择设计',
  'binding.noneHint': '此对话还没有对应的设计。助手第一次修改设计时会新建一个，也可以在这里继续已有的设计。',
  'binding.currentHint': '此对话正在进行的设计',
  'binding.variant': '工作副本',
  'binding.continue': '继续另一个设计',
  'binding.continueHint': '此对话继续此工作区中已有的一个设计。',
  'binding.new': '新建设计',
  'binding.newHint': '此对话开始一个新设计，其他设计保持不变。',
  'binding.copy': '复制为变体',
  'binding.copyHint': '在此设计的副本上工作，原设计保持不变。',
  'binding.browse': '浏览全部设计',
  'binding.browseHint': '在查看器中以只读方式显示此工作区的所有设计。',
  'binding.back': '返回此设计',
  'binding.browsing': '正在浏览全部设计（只读）',
  'binding.title': '名称',
  'binding.spec': '要求（可选）',
  'binding.create': '创建',
  'binding.cancel': '取消',
  'binding.empty': '此工作区中还没有其他设计。',
  'binding.loading': '正在加载…',
  'binding.status.active': '进行中',
  'binding.status.delivered': '已交付',
  'binding.error.DESIGN_BUSY': '助手仍在此对话中工作。请等它完成或先停止，然后再更换设计。',
  'binding.error.DESIGN_AMBIGUOUS': '有多个设计符合，请从列表中选择一个。',
  'binding.error.DESIGN_NOT_FOUND': '该设计已不在此工作区中。',
  'binding.error.other': '未能更换设计，请重试。',
  'activity.region': '设计团队动态',
  'activity.lead': '主助手正在工作',
  'status.stopped': '已停止',
}

/** The refusal sentence key for a route code (unknown codes: the generic sentence). */
export function bindingErrorKey(code: string): keyof DesignBindingDict {
  const key = `binding.error.${code}`
  return Object.hasOwn(designBindingEn, key) ? key as keyof DesignBindingDict : 'binding.error.other'
}
