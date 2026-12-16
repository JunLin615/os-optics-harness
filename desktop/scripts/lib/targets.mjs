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
 * @returns `OSO-<version>-<target><suffix>` for an app built from a release-grade payload; `OSO-<version>-dev-<target>
 *   <suffix>` for one built from a development payload (build-info.json `release_grade` is not true: the Agent's
 *   `--dev` portable bundle, itself named `OSO-<version>-dev-<target>`); `OSO-<version>-<target>-interim<suffix>` for
 *   one built from an interim payload. Neither of the last two is ever a release artifact name.
 */
export function artifactName(prefix, version, target, { interim = false, dev = false } = {}) {
  const suffix = requireTarget(target).suffix
  if (interim) return `${prefix}-${version}-${target}-interim${suffix}`
  return `${prefix}-${version}${dev ? '-dev' : ''}-${target}${suffix}`
}

/**
 * @param {{ info: { release_grade?: unknown } }} payload - lib/payload.mjs readPayload's result.
 * @returns Whether the payload is a development build (anything but `release_grade: true`).
 */
export function isDevelopmentPayload(payload) {
  return payload.info.release_grade !== true
}

/**
 * The app's file name and development flag for one build: what build.mjs names its artifact and records in
 * desktop-build-info.json (`artifact`, `dev`). The payload decides, there is no flag: an interim payload gives the
 * interim name (never dev), a payload that is not release grade a `-dev` name, a release-grade payload the release
 * name. The dev name is the release name of the version `<version>-dev`, the name the Agent's tools/oso_bundle.py
 * expects for an app built from its dev bundle (candidate_artifact).
 * @param {{ artifactPrefix: string }} product - desktop/product.json.
 * @param {string} version - The product version (build.mjs --version).
 * @param {string} target - A key of TARGETS.
 * @param {{ info: { release_grade?: unknown } }} payload - lib/payload.mjs readPayload's result.
 * @param {{ interim?: boolean }} options - interim: built with --interim-payload.
 * @returns {{ artifact: string, dev: boolean }}
 */
export function desktopArtifact(product, version, target, payload, { interim = false } = {}) {
  const dev = !interim && isDevelopmentPayload(payload)
  return { artifact: artifactName(product.artifactPrefix, version, target, { interim, dev }), dev }
}
