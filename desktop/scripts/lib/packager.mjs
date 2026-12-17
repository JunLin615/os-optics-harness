/**
 * The environment build.mjs gives the upstream packager (pnpm install and scripts/package-target.ts). The patched
 * electron-builder configuration reads the OS Optics values from it: the payload (OSO_DESKTOP_PAYLOAD) and the
 * product version the app reports (OSO_DESKTOP_VERSION, build.mjs --version). The DeepSeek Harness runtime keeps its
 * own version: nothing here changes DSH_CLIENT_VERSION, apps/desktop/package.json or the runtime build version.
 */

/**
 * @param {NodeJS.ProcessEnv} base - The caller's environment.
 * @param {{ work: string, pin: { commit: string }, product: { productName: string }, payload: string, version: string }} build
 *   - Work folder, upstream pin, product identity, payload folder and product version.
 * @returns {NodeJS.ProcessEnv} Packager environment.
 */
export function packagerEnvironment(base, { work, pin, product, payload, version }) {
  return {
    ...base,
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    // The export has no .git; keep the upstream build scripts from reading an enclosing checkout.
    GIT_CEILING_DIRECTORIES: work,
    // Client artifacts embed the upstream commit they were built from, and the OS Optics product title.
    DSH_CLIENT_COMMIT_HASH: pin.commit,
    // The packaged app records the upstream commit, marked modified because the OS Optics series is applied.
    DSH_DESKTOP_BUILD_COMMIT: pin.commit,
    DSH_DESKTOP_BUILD_DIRTY: '1',
    DSH_CLIENT_TITLE: product.productName,
    OSO_DESKTOP_PAYLOAD: payload,
    // The native identity (app.getVersion(), installer, Info.plist, AppImage metadata) follows the product.
    OSO_DESKTOP_VERSION: version,
  }
}
