/**
 * Workbench header strings added in the second product review (header layout, the agent's layout reason on demand,
 * the view switch and the About panel's product rows and technical details). They are spread into the workbench dictionary (`locales.ts`), so the header keeps one
 * namespace; kept here so the header's strings and the Start view's change independently.
 */
export const headerEn = {
  'header.workspace': 'Workspace',
  'viewer.statusLabel': 'Viewer',
  'layout.byAgent': 'Agent layout',
  'view.group': 'View',
  'view.presentation': 'Command Center',
  'view.workspace': 'Engineering View',
  'view.chat': 'Chat Only',
  'view.presentationHint': 'Command Center: the large live stage with the agents, run panels, results and activity plots. Remembered for this workspace.',
  'view.workspaceHint': 'Engineering View: the optical model and design controls first, diagnostics on demand. Remembered for this workspace.',
  'view.chatHint': 'Chat Only: the conversation at full width. The Viewer is closed and stops rendering until you choose another view. Remembered for this workspace.',
  'about.productVersion': 'Version',
  'about.runtimeVersion': 'Runtime',
  'about.developmentBuild': 'Development build',
  'about.details': 'Technical details',
  'viewer.unscoped': 'Live shows every design in this workspace',
  'viewer.unscopedHint': 'This Viewer comes from an earlier OS Optics Kit: it cannot tell which conversation published a result, so a result here may belong to another conversation. Update the Kit to see only this conversation\'s design.',
}

export type HeaderDict = typeof headerEn

export const headerZh: HeaderDict = {
  'header.workspace': '工作区',
  'viewer.statusLabel': '查看器',
  'layout.byAgent': '助手布局',
  'view.group': '视图',
  'view.presentation': '指挥中心',
  'view.workspace': '工程视图',
  'view.chat': '纯对话',
  'view.presentationHint': '指挥中心：大尺寸实时舞台，显示各个助手、运行面板、结果和活动曲线。此工作区会记住该选择。',
  'view.workspaceHint': '工程视图：光学模型和设计控件优先，诊断信息按需显示。此工作区会记住该选择。',
  'view.chatHint': '纯对话：对话占满整个宽度。查看器会关闭并停止渲染，直到你选择其他视图。此工作区会记住该选择。',
  'about.productVersion': '版本',
  'about.runtimeVersion': '运行时',
  'about.developmentBuild': '开发版本',
  'about.details': '技术细节',
  'viewer.unscoped': '实时视图显示此工作区中的所有设计',
  'viewer.unscopedHint': '此查看器来自较早的 OS Optics Kit，无法分辨结果由哪个对话发布，因此这里的结果可能属于其他对话。更新 Kit 后即可只看到本对话的设计。',
}
