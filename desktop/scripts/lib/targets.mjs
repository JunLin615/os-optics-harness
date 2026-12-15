/** OS Optics desktop targets, their upstream package targets and artifact names (spec D3). */

export const TARGETS = Object.freeze({
  'win-x64': { upstream: 'win-x64', platform: 'win32', extension: 'exe', suffix: '-setup.exe' },
  'darwin-arm64': { upstream: 'mac-arm64', platform: 'darwin', extension: 'dmg', suffix: '.dmg' },
  'darwin-x64': { upstream: 'mac-x64', platform: 'darwin', extension: 'dmg', suffix: '.dmg' },
  'linux-x64': { upstream: 'linux-x64', platform: 'linux', extension: 'AppImage', suffix: '.AppImage' },
})

/** @returns the target record, or throws with the supported names. */
export function requireTarget(name) {
  if (!Object.hasOwn(TARGETS, name)) {
    throw new Error(`unknown desktop target ${JSON.stringify(name)}; expected one of ${Object.keys(TARGETS).join(', ')}`)
  }
  return TARGETS[name]
}

/**
 * @returns `OSO-<version>-<target><suffix>`, or `OSO-<version>-<target>-interim<suffix>` for an app built from an
 *   interim payload (never a release artifact name).
 */
export function artifactName(prefix, version, target, { interim = false } = {}) {
  return `${prefix}-${version}-${target}${interim ? '-interim' : ''}${requireTarget(target).suffix}`
}
