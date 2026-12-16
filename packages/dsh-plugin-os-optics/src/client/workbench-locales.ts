/**
 * Workbench header strings added in the second product review (header layout, the agent's layout reason on demand,
 * the Viewer layout control and the About panel's product rows). They are spread into the workbench dictionary (`locales.ts`), so the header keeps one
 * namespace; kept here so the header's strings and the Start view's change independently.
 */
export const headerEn = {
  'header.workspace': 'Workspace',
  'viewer.statusLabel': 'Viewer',
  'layout.byAgent': 'Agent layout',
  'viewerLayout.presentation': 'Presentation',
  'viewerLayout.toPresentation': 'Show the Viewer as a presentation: the large live stage with run panels and activity plots. Remembered for this workspace.',
  'viewerLayout.toWorkspace': 'Back to the design workspace: the optical model and design controls first, diagnostics on demand. Remembered for this workspace.',
  'about.productVersion': 'OS Optics version',
  'about.runtimeVersion': 'Runtime',
  'about.developmentBuild': 'Development build',
}

export type HeaderDict = typeof headerEn

export const headerZh: HeaderDict = {
  'header.workspace': '工作区',
  'viewer.statusLabel': '查看器',
  'layout.byAgent': '助手布局',
  'viewerLayout.presentation': '演示视图',
  'viewerLayout.toPresentation': '把查看器切换为演示视图：大尺寸实时舞台，以及运行面板和活动曲线。此工作区会记住该选择。',
  'viewerLayout.toWorkspace': '返回设计工作区：光学模型和设计控件优先，诊断信息按需显示。此工作区会记住该选择。',
  'about.productVersion': 'OS Optics 版本',
  'about.runtimeVersion': '运行时',
  'about.developmentBuild': '开发版本',
}
