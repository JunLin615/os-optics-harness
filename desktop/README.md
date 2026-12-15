# OS Optics desktop app

The OS Optics desktop app is the [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) desktop app
(`apps/desktop` and its Host, `apps/desktop-host`) at one pinned upstream tag, plus a short series of OS Optics
patches, plus the OS Optics portable bundle as the app's payload. The app has its own name, application ID, icons,
data folders and welcome window. It starts the bundled OS Optics launcher, which prepares the environment, the
composition overlays, the workbench plugin and the Kit Viewer, and then runs the DeepSeek Harness Host with that
environment. The product decision is D4 of the product review. Tracking issue:
[harness#11](https://github.com/JunLin615/os-optics-harness/issues/11) (Desktop framing).

| Path | What |
| --- | --- |
| [`upstream.json`](upstream.json) | Pinned upstream: repository, tag, commit, the tag's pnpm and Electron versions. |
| [`product.json`](product.json) | OS Optics identity, the single source for every name, ID and path below. |
| [`patches/`](patches) | The patch series (`series` gives the order), in `git format-patch` form. |
| [`brand/`](brand) | Rendered OS Optics images that replace every upstream image, and `brand.json`. |
| [`scripts/`](scripts) | `build.mjs` (spec D3), `apply-patches.mjs`, `check-pin.mjs`, `check-windows-paths.mjs`, `render-brand.mjs` and their library. |
| [`test/`](test) | `node:test` unit tests (`npm test`). |
| [`smoke/`](smoke) | Behaviour smoke for a Linux build (`run-smoke.mjs`), with its own `package.json`. |

`desktop/` has no root lockfile and no dependencies. The scripts use only Node and git; the upstream build brings
its own toolchain (pnpm, Electron, electron-builder) through its frozen lockfile.

## Why a patch series and not a fork

There is no configuration-only way to rebrand the upstream app. The application ID, product name, `dsh://`
registration, update feed and policy, welcome window and Host environment are all fixed in `apps/desktop`'s
source. A fork would have to be merged with every upstream release. A patch series keeps every OS Optics change
small, named and reviewable. Re-pinning is mechanical: export the new tag, apply the series, and fix only the hunks
that no longer apply. The series never edits upstream files outside what each patch names. Product values are not
hard-coded in the patches: they come from `product.json` through the generated files listed below.

## The patches

| # | Patch | What and why |
| --- | --- | --- |
| 1 | Identity | Product name "OS Optics", app ID `io.github.junlin615.osoptics`, the package name `os-optics-desktop` in the built app, userData folder "OS Optics", artifact names `OSO-…`, and the executable name. It also copies DeepSeek Harness's `LICENSE` and `THIRD_PARTY_NOTICES.md` into `resources/licenses/`. The About panel carries the "Built on DeepSeek Harness" copyright line. The package-name change also stops the NSIS uninstaller's `%APPDATA%\<package name>` cleanup from deleting DeepSeek Harness Desktop's data. |
| 2 | No `dsh://`, no dsh command | Removes the `protocols` entry, `setAsDefaultProtocolClient('dsh')` and its `open-url` handler, and the "Manage dsh Command…" menu item. Renames the uninstaller's registry keys so it never touches DeepSeek Harness Desktop's `Software\DeepSeekHarness\Command` or `Software\Classes\dsh`. |
| 3 | No update feed, no mandatory-update policy | `scripts/oso-updates.mjs`: a build has an update feed only when an OS Optics HTTPS feed is configured (`product.json` `updateFeed`, or `OSO_DESKTOP_UPDATE_FEED` for one build). `*.deepseek.com` is refused. There is no mandatory-update policy without such a feed and an explicit policy origin. Signed and unsigned builds follow the same rule. Unsigned builds on every platform, Windows included, use the local unsigned package environment, so the upstream requirement for a policy origin is gone. "Check for Updates" is shown only when the app has an update configuration. |
| 4 | Remote configuration off | The desktop Host bundle inserts `@deepseek-ai/dsh-remote-config` enabled upstream; the patch inserts it disabled. The composition's desktop layer disables it too. |
| 5 | Desktop supervisor | See "Runtime" below. `src/oso-supervisor.ts`, `main.ts` wiring, the Host's `patchFiles` from `OSO_DESKTOP_PATCH_FILES`, and the payload as an `extraResources` entry in `resources/<payloadResource>` (`product.json`). |
| 6 | Welcome and copy | The upstream welcome window (same frame, CSS and IPC) shows OS Optics: the OS Optics wordmark, "Welcome to OS Optics", a description that wraps inside the fixed 600×700 window, **Get started** and "Built on DeepSeek Harness". It has no DeepSeek sign-in and no DeepSeek API-key page; models are configured in Settings. Every localized string that names the upstream product names OS Optics (`src/oso-locale.ts`; welcome copy in English and Chinese, English welcome copy for the other six languages). The welcome check tolerates the disabled DeepSeek account service. The shell sends no product analytics. |
| 7 | Product title in local builds | The `local` client profile keeps `DSH_CLIENT_TITLE`, so the window title and the client chrome say "OS Optics" instead of "DSH Local Build". |
| 8 | Build from a source export | The packager accepts the upstream commit from `DSH_DESKTOP_BUILD_COMMIT`, because the build tree is a `git archive` export, not a checkout. |
| 9 | No outside requests from the shell | On Windows and Linux, Chromium's spell checker downloads Hunspell dictionaries from Google; the patch turns it off there. macOS uses the system spell checker. The Linux smoke found this request. |
| 10 | OS Optics mark in the client | The client's fish logo (sidebar fallback, conversation hero) draws the OS Optics mark. The sidebar and hero name the product, and the "Into the Unknown" tagline and its "Preview" badge are dropped. The composition's desktop layer turns off `@deepseek-ai/dsh-client-ui-brand-official`, the whale frame around the empty conversation. |
| 11 | Offline computers | The window talks to its own Host on 127.0.0.1, so the browser's offline report must not stop the connection. Upstream shows "Disconnected" and never loads the workspace on a computer with no network interface up. The patch sets `followBrowserNetwork: false` on the connection row. The Linux smoke, run in a loopback-only network namespace, found this. |

Generated at apply time from `product.json`, so the patches carry no product values:

- `apps/desktop/oso-product.json`;
- `apps/desktop/src/oso-product.ts`;
- `packages/client/ui-primitives/src/client/OsoMark.tsx` (the icon as React, basic SVG shapes only);
- the name fields of `apps/web/public/manifest.webmanifest`.

Brand images are copied from `brand/files/` (see `brand/brand.json`). Apply refuses to run if the icon changed
since the last render (`node desktop/scripts/render-brand.mjs --tree <applied tree after pnpm install>`) or if a
brand file no longer replaces an upstream file.

## Runtime

Electron main runs the bundled launcher as the desktop supervisor:

```
<payload>/runtime/python/bin/python3 -I -B <payload>/app/launcher/oso_launcher.py --desktop-supervisor --parent-origin dsh-app://app
```

On Windows it runs `python.exe`. The payload is `resources/<payloadResource>` (`payload`), or `OSO_DESKTOP_PAYLOAD` for an
unpackaged run.

1. Main reads `OSO_DESKTOP_READY <json>` (an `OSO_DESKTOP_ERROR` line is shown as the startup error).
2. Main applies `ready.env` after the login-shell import, so a user's `DSH_*`, `PYTHON*`, `CLAUDE_CONFIG_DIR` or
   `CODEX_HOME` cannot override it.
3. Main sets `DSH_HOME` and `DSH_AGENTS_HOME` before the desktop paths are resolved.
4. Main passes `ready.patch_files` to the Host as its overlays.
5. Main installs `ready.plugin` into the desktop profile with the Host CLI, offline and without install scripts.
   This is skipped when the installed tarball's hash is unchanged.
6. Main registers `ready.workspace` before the window boots.
7. On quit, main closes the supervisor's stdin; if the supervisor has not exited after a grace period, main sends
   SIGTERM, then SIGKILL.

Supervisor output is logged to `<userData>/logs/supervisor.log`, and plugin installation to
`<userData>/logs/plugin-install.log`. The renderer origin stays `dsh-app://app` (standard, secure); the Kit accepts
`dsh-app:` as a parent origin.

## Building

```
node desktop/scripts/build.mjs --target <win-x64|darwin-arm64|darwin-x64|linux-x64> --payload <portable bundle dir> \
  --version <product version> --out <dir> --unsigned [--interim-payload] [--upstream <local clone or git URL>] \
  [--work <parent dir>] [--keep-work]
```

`build.mjs` runs these steps:

1. Checks the payload before any work (exit 2 when it does not fit):
   - it is an OS Optics portable bundle (`app/launcher/oso_launcher.py`, `build-info.json` of schema
     `os-optics-agent.build-info`, `versions.lock.json`);
   - its `build-info.json` names `--target` and `--version`, its `versions.lock.json` names the same product version,
     and `lock_sha256` is the hash of that lock;
   - every file equals its `SHA256SUMS` line, and no regular file is missing from `SHA256SUMS`. A bundle that has
     been run has logs, bytecode, workspace files and possibly credentials in `data/`; none of that may ship. Pass a
     fresh extract of the archive (or the build folder before any smoke runs in it);
   - on `win-x64`, the Windows path budget (below).
2. Checks the pin.
2. Exports the tag (`git archive` of the pinned commit; it fails if the tag moved).
3. Applies the series, the generated files and the brand.
4. Runs `pnpm install --frozen-lockfile` with the tag's own pnpm (corepack, else npx).
5. Runs the upstream packager for the target (`scripts/package-target.ts <target> --unsigned`), including the
   upstream packaged-runtime smoke.
6. On `win-x64`, checks the Windows path budget again over the unpacked app (`win-unpacked`).
7. Copies the artifact to `<out>/OSO-<version>-<target>-setup.exe` (Windows, NSIS per-user),
   `OSO-<version>-<target>.dmg` (macOS) or `OSO-<version>-<target>.AppImage` (Linux, smoke only, not a release
   target).
8. Writes `<out>/desktop-build-info.json`:
   - `schema` `os-optics-harness.desktop-build-info`;
   - upstream repository, tag and commit;
   - `electron`, `app_id`, `artifact` and `sha256`;
   - `payload`: the bundle's name, version, target, Agent and Harness commits, `release_grade`, the hashes of its
     `build-info.json`, `versions.lock.json` and `SHA256SUMS`, whether the files were verified, and `interim`;
   - `interim_payload`, and `windows_paths` (the budget, `win-x64` only, else `null`);
   - plus product, version, target, `unsigned` and the applied patch hashes.

The build works in a new folder `oso-desktop-build-XXXXXX` inside `--work` (default: the system temporary folder).
Only that folder is removed, after a successful build without `--keep-work`; a failed build keeps it and prints its
path. Nothing else in `--work` is touched, so it can be `$RUNNER_TEMP` or a folder that also holds the payload.

`--interim-payload` is for smoke builds from a hand-assembled payload, which carries `INTERIM-PAYLOAD.txt` (a payload
with that file is refused without the flag). The payload's version and `SHA256SUMS` are then not checked; its target
still is. The artifact is named `OSO-<version>-<target>-interim…`, and the build info records `interim_payload: true`
and the payload's note. Release builds never pass it.

Constraints:

- **Signed builds are refused.** Signing, notarization and an OS Optics update feed need credentials and a release
  decision this repository does not have.
- **Each target builds on its own OS.** The upstream Windows packager runs PowerShell and NSIS; macOS needs
  `hdiutil` and `codesign`.
- **The built app reports the upstream version.** It keeps `app.getVersion()` = the upstream Harness version, which
  upstream requires to extend the runtime version. The OS Optics version appears in the artifact name and the build
  info.
- **The payload is included as checked, not trimmed.** The whole portable bundle is about 2.8 GB unpacked; the Linux
  AppImage is about 1 GB.

### Windows path budget

The NSIS installer is per-user and does not let the user choose the folder, so the app lands in
`C:\Users\<profile>\AppData\Local\Programs\OS Optics`, with the payload in `resources\payload`. That payload folder
is 60 characters plus the profile folder name. Without Windows long paths (the default), every installed file has to
stay within MAX_PATH (259 characters). The bundled launcher also refuses to start (`WINDOWS_PATH_TOO_LONG`) when the
payload folder is longer than 258 minus the payload's deepest relative path.

`product.json` `windowsProfileNameBudget` (36) is the profile folder name length every Windows build must support:
a 20-character account name (the Windows account-name limit) plus `.` and a 15-character domain name, the folder
Windows creates when a local profile of the same name already exists. `build.mjs` refuses a `win-x64` build whose
deepest payload file, or deepest file of the unpacked app, leaves less. `node desktop/scripts/check-windows-paths.mjs
--payload <win-x64 bundle> [--app <win-unpacked>]` reports the same budget on any host.

Measured (`lib/windows-paths.mjs` over the `OSO-1.0.0-win-x64.zip` listing, and over the Linux build of this series
for the app's own files):

| Part | Deepest relative path | Longest profile folder name |
| --- | --- | --- |
| 1.0.0 payload as shipped | 178 (`app/node_modules/@deepseek-ai/dsh-experimental-inspector/…/descriptions/*.md`) | **20**: refused |
| 1.0.0 payload without `dsh-experimental-inspector` | 143 (`libreoffice-kit-win32-x64` patches) | 55 |
| App files outside the payload (Linux layout) | 177 below the install folder (`resources/app.asar.unpacked/dsh/node_modules/@deepseek-ai/libreoffice-kit-linux-x64-glibc/…`) | 39 |

So a Windows desktop build needs a payload without the experimental inspector's DevTools texts (or otherwise no
deeper than 162 characters). Shortening `payloadResource` would gain only a few characters; the payload depth is
the lever.

## Re-pinning and rebasing the series

The desktop tag follows the runtime pin: `upstream.json` `tag` must be `dsh-v<@deepseek-ai/dsh in dsh/package.json>`.
`check-pin.mjs` and CI fail otherwise.

1. Move the runtime pin as described in [dsh/README.md](../dsh/README.md#changing-the-pinned-runtime).
2. [`scripts/set-runtime-pin.mjs`](../scripts/set-runtime-pin.mjs) (step 1) also sets `tag`, `commit`, `pnpm` (the
   tag's `packageManager`) and `electron` (the tag's lockfile resolution for `apps/desktop`) in `upstream.json`.
   `node desktop/scripts/check-pin.mjs --tree <export>` checks the last two.
3. Rebase the series:
   1. Export the new tag into a scratch folder and `git init` it with one commit.
   2. Write the generated files with `apply.mjs`'s `writeProductFiles`, or apply the old series to see which hunks
      fail.
   3. Re-create each patch as one commit, in order, then run
      `git format-patch --zero-commit --no-signature --full-index -o desktop/patches <base>..HEAD`.
   4. Regenerate `patches/series`.

   Keep every patch scoped to its row in the table above. Re-check upstream for new outside calls: services,
   telemetry, update channels or brand assets. The smoke's network log catches what the shell itself fetches.
4. Run `node desktop/scripts/apply-patches.mjs --tree <new dir>`, then `npm test` in `desktop/` with
   `OSO_DESKTOP_TREE` set (see below), then a Linux build and smoke.

## Tests, CI and the smoke

- `cd desktop && npm test`. The pin, apply-mechanics, brand-record and `build.mjs` argument tests run anywhere.
  Tests that need the applied tree run when `OSO_DESKTOP_TREE=<applied tree>` is set, after
  `pnpm install --frozen-lockfile --ignore-scripts --filter @deepseek-ai/dsh-desktop` for the builder-config tests.
  Set `OSO_DESKTOP_UPSTREAM_GIT=<clone>` for the upstream-brand comparison, and `OSO_DESKTOP_REQUIRE_TREE=1` to turn
  skips into failures.
- [`.github/workflows/desktop.yml`](../.github/workflows/desktop.yml) runs on pull requests and merges to `main` that
  touch the series. It checks the pin, fetches the tag, applies the series, installs the desktop app's own
  dependencies (no Electron download, no install scripts) and runs `npm test` with the tree required. It does not
  build the app.
- The smoke runs on Linux only:

  ```
  node desktop/smoke/run-smoke.mjs --appimage <OSO-…-linux-x64.AppImage> --work <new dir> --evidence <dir> \
    --driver-modules <dir with node_modules/playwright-core> [--no-sandbox]
  ```

  It runs under bubblewrap with a constructed root, a private loopback-only network namespace and a private PID
  namespace, under `xvfb-run`. Its scratch HOME also holds a DeepSeek Harness install, `~/.agents`, Claude Code and
  Codex files, a hostile login shell and a hostile `PYTHONPATH`. It checks:
  - identity and welcome;
  - the workbench and the real Kit Viewer under `dsh-app://app` with the HMAC challenge;
  - the theme;
  - the data folders;
  - the Host environment;
  - the menus;
  - that the foreign files are byte-identical;
  - that nothing registered a handler;
  - the network log;
  - a clean quit.

  `--no-sandbox` is needed here: an extracted AppImage cannot keep `chrome-sandbox` setuid-root, and Ubuntu 23.10+
  blocks unprivileged user namespaces for Chromium.

### What is verified where

| Item | Where |
| --- | --- |
| Pin consistency, series applies to the pinned tag, generated identity, no protocol, no feed, no policy | CI (`desktop.yml`) and `npm test` |
| Payload checks (version, target, lock, `SHA256SUMS`, interim label), work-folder cleanup, Windows path budget arithmetic | `npm test`; payload checks also on a fresh 1.0.0 extract by hand |
| No upstream brand image survives | `npm test` with the tree and the upstream clone (CI) |
| Linux build and behaviour | Linux build plus smoke, run by hand, not in CI (about 7 minutes on 16 CPUs, 1 GB artifact) |
| Windows NSIS per-user installer, macOS dmg | Wired (`build.mjs` targets, upstream packager) but **not built or run**: needs those hosts. The Agent release workflow is the first place they build. |
| Signing, notarization, SmartScreen and Gatekeeper, coexistence with a real DeepSeek Harness Desktop | Not verified |

## harness#11 status

The Linux build of the pinned tag (0.3.0-rc.2) with this series runs the real Kit Viewer from the OS Optics bundle,
not a stub. The Viewer is framed in the workbench under `dsh-app://app`; the Viewer document's `ancestorOrigins` ends
in `dsh-app://app`. It answers the workbench's HMAC challenge. The smoke drives it in a loopback-only namespace. The
issue's steps 1–3 (install the plugin, point the Viewer, framing and handshake) are covered on Linux. Step 4 (two
Desktop windows with independent focus and layout) and every Windows and macOS check remain open.
