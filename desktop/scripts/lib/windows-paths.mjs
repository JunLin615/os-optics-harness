/**
 * Windows path budget of the installed desktop app.
 *
 * The NSIS installer is per-user and assisted (`oneClick: false`, `perMachine: false`,
 * `allowToChangeInstallationDirectory: false`; build-config tests hold the generated config to that). electron-builder
 * then installs into `$LOCALAPPDATA\Programs\<productFilename>` (app-builder-lib `getWindowsInstallationDirName`,
 * `templates/nsis/multiUser.nsh`), which is `C:\Users\<profile>\AppData\Local\Programs\OS Optics` for the default
 * profile location. The payload sits in `resources\<payloadResource>` below it.
 *
 * Without Windows long paths (LongPathsEnabled off, the default) every installed file must stay within MAX_PATH, and
 * the bundled launcher refuses to start when the payload folder is longer than `WINDOWS_MAX_PATH - 1 - <deepest
 * payload path>` (os-optics-agent packaging/launcher/oso_launcher.py, windows_root_limit). So the deepest installed
 * file decides the longest Windows profile folder name the app works for. product.json `windowsProfileNameBudget` is
 * the name length every build must support (see desktop/README.md, "Windows path budget").
 */
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** Windows MAX_PATH (260 characters including the terminating NUL); the launcher's WINDOWS_MAX_PATH. */
export const WINDOWS_MAX_PATH = 259
/** Placeholder for the Windows profile folder name in reported paths. */
export const PROFILE = '<profile>'

/** electron-builder's install folder name: productFilename when it is plain ASCII, else the package name. */
export function windowsInstallDirectoryName(product) {
  return /^[-_+0-9a-zA-Z .]+$/.test(product.productName) ? product.productName : product.packageName
}

/** @returns the per-user install folder for the profile folder name `profile`. */
export function windowsInstallRoot(product, profile = PROFILE) {
  return `C:\\Users\\${profile}\\AppData\\Local\\Programs\\${windowsInstallDirectoryName(product)}`
}

/** @returns the installed payload folder (the launcher's bundle root) for the profile folder name `profile`. */
export function windowsPayloadRoot(product, profile = PROFILE) {
  return `${windowsInstallRoot(product, profile)}\\resources\\${product.payloadResource}`
}

/**
 * The deepest file or link below `root`, as a relative path with `/` separators (its length is the same with `\`).
 * @returns {{ length: number, path: string, files: number }}
 */
export function deepestRelativePath(root) {
  let deepest = { length: 0, path: '' }
  let files = 0
  const pending = ['']
  while (pending.length > 0) {
    const relative = pending.pop()
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = relative === '' ? entry.name : `${relative}/${entry.name}`
      if (entry.isDirectory() && !lstatSync(join(root, path)).isSymbolicLink()) {
        pending.push(path)
        continue
      }
      files += 1
      if (path.length > deepest.length) deepest = { length: path.length, path }
    }
  }
  return { ...deepest, files }
}

/**
 * The Windows path budget of an install.
 * @param product - desktop/product.json.
 * @param measured - `payload`: the deepest path below the payload folder (required); `app`: the deepest path below
 *   the unpacked app folder (the install folder's contents), when the packager produced one.
 * @returns the install and payload folders, the deepest paths, the longest profile folder name that keeps every
 *   file within MAX_PATH (`max_profile_name`), the name length product.json requires and whether it fits.
 */
export function windowsPathBudget(product, measured) {
  const required = product.windowsProfileNameBudget
  if (!Number.isInteger(required) || required < 1) throw new Error('desktop/product.json: windowsProfileNameBudget must be a positive integer')
  const installFixed = windowsInstallRoot(product, '').length
  const payloadFixed = windowsPayloadRoot(product, '').length
  // The launcher's rule: payload folder length <= WINDOWS_MAX_PATH - 1 - deepest payload path.
  const limits = [{ part: 'payload', path: measured.payload.path, max_profile_name: WINDOWS_MAX_PATH - 1 - measured.payload.length - payloadFixed }]
  if (measured.app !== undefined) {
    limits.push({ part: 'app', path: measured.app.path, max_profile_name: WINDOWS_MAX_PATH - 1 - measured.app.length - installFixed })
  }
  const binding = limits.reduce((low, limit) => (limit.max_profile_name < low.max_profile_name ? limit : low))
  return {
    max_path: WINDOWS_MAX_PATH,
    install_root: windowsInstallRoot(product),
    payload_root: windowsPayloadRoot(product),
    payload_deepest: measured.payload.length,
    payload_deepest_path: measured.payload.path,
    payload_root_limit: WINDOWS_MAX_PATH - 1 - measured.payload.length,
    app_deepest: measured.app?.length ?? null,
    app_deepest_path: measured.app?.path ?? null,
    max_profile_name: binding.max_profile_name,
    binding: binding.part,
    required_profile_name: required,
    fits: binding.max_profile_name >= required,
  }
}

/** @returns the reason a budget does not fit, naming the file and the way out. */
export function windowsBudgetProblem(budget) {
  if (budget.fits) return undefined
  const deepest = budget.binding === 'payload'
    ? `${budget.payload_root}\\${budget.payload_deepest_path.replaceAll('/', '\\')} (${budget.payload_deepest} characters below the payload folder)`
    : `${budget.install_root}\\${String(budget.app_deepest_path).replaceAll('/', '\\')} (${budget.app_deepest} characters below the install folder)`
  return `the installed app works only for Windows profile folder names of at most ${budget.max_profile_name} characters `
    + `(desktop/product.json windowsProfileNameBudget requires ${budget.required_profile_name}): its deepest file is ${deepest}, `
    + `and Windows MAX_PATH is ${budget.max_path} characters without long paths. Make the ${budget.binding} shallower `
    + '(desktop/README.md, "Windows path budget").'
}
