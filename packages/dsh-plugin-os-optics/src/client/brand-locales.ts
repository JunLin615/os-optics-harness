/**
 * Strings the plugin puts into runtime surfaces outside the workbench (contract C5): the composer's entry text, the
 * Settings version row and the default workspace's display name. Own namespace, so they never collide with the
 * runtime's dictionaries (the runtime refuses a second dictionary for one of its namespaces).
 */
export const BRAND_NS = 'osOptics.brand'

export const brandEn = {
  /** Empty composer of a Session that has no turn yet. */
  'placeholder.start': 'Describe the optical system you need, for example a 2× beam expander for a 780 nm laser. / commands, @ files',
  /** Empty composer of a Session with a design under way. */
  'placeholder.continue': 'Ask about or change the design. / commands, @ files',
  /**
   * Settings → General → version row. `{version}` is the OS Optics product version. The row names the product only;
   * the runtime it is built on is named in About → Technical details, the desktop app's native About and the notices.
   */
  'version.product': 'OS Optics {version}',
  'version.development': 'OS Optics (development build)',
  /** While the Host's answer is not in (or could not be read): the product only, no version made up. */
  'version.unknown': 'OS Optics',
  /** Display name of the OS Optics default workspace folder. */
  'workspace.default': 'OS Optics workspace',
}

export type BrandDict = typeof brandEn

export const brandZh: BrandDict = {
  'placeholder.start': '描述你需要的光学系统，例如：用于 780 nm 激光的 2 倍扩束镜。/ 调用指令，@ 引用文件',
  'placeholder.continue': '询问或修改当前设计。/ 调用指令，@ 引用文件',
  'version.product': 'OS Optics {version}',
  'version.development': 'OS Optics（开发版本）',
  'version.unknown': 'OS Optics',
  'workspace.default': 'OS Optics 工作区',
}
