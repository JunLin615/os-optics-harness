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
| [`smoke/`](smoke) | Behaviour smoke for Linux, Windows and macOS builds (`run-smoke.mjs`), with its own `package.json`. |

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
| 1 | Identity | Product name "OS Optics", app ID `io.github.junlin615.osoptics`, the package name `os-optics-desktop` in the built app, userData folder "OS Optics", artifact names `OSO-…`, and the executable name. The app's version, author (publisher) and description are the product's: `OSO_DESKTOP_VERSION` (`build.mjs --version`), `product.json` `publisher` and `description` (see "Version and native identity"). It also copies DeepSeek Harness's `LICENSE` and `THIRD_PARTY_NOTICES.md` into `resources/licenses/`, where the upstream copyright and licence notices live. The About panel (macOS, Linux) and the executable's and installer's copyright carry `product.json` `copyright`, the product's own line, which names no runtime. The package-name change also stops the NSIS uninstaller's `%APPDATA%\<package name>` cleanup from deleting DeepSeek Harness Desktop's data. |
| 2 | No `dsh://`, no dsh command | Removes the `protocols` entry, `setAsDefaultProtocolClient('dsh')` and its `open-url` handler, and the "Manage dsh Command…" menu item. Renames the uninstaller's registry keys so it never touches DeepSeek Harness Desktop's `Software\DeepSeekHarness\Command` or `Software\Classes\dsh`. |
| 3 | No update feed, no mandatory-update policy | `scripts/oso-updates.mjs`: a build has an update feed only when an OS Optics HTTPS feed is configured (`product.json` `updateFeed`, or `OSO_DESKTOP_UPDATE_FEED` for one build). `*.deepseek.com` is refused. There is no mandatory-update policy without such a feed and an explicit policy origin. Signed and unsigned builds follow the same rule. Unsigned builds on every platform, Windows included, use the local unsigned package environment, so the upstream requirement for a policy origin is gone. "Check for Updates" is shown only when the app has an update configuration, and only then does the window's preload offer the update-channel bridge (`src/oso-update-flag.ts`): without a feed there is no channel row in Settings, no channel toast and no hidden nightly unlock on the version row. |
| 4 | Remote configuration off | The desktop Host bundle inserts `@deepseek-ai/dsh-remote-config` enabled upstream; the patch inserts it disabled. The composition's desktop layer disables it too. |
| 5 | Desktop supervisor | See "Runtime" below. `src/oso-supervisor.ts` (including the workbench plugin install that is trusted only when the installed files equal the tarball's, step 5), `main.ts` wiring (including `OSO_DESKTOP_RELAUNCH`), the Host's `patchFiles` from `OSO_DESKTOP_PATCH_FILES`, and the payload as an `extraResources` entry in `resources/<payloadResource>` (`product.json`). |
| 6 | Welcome and copy | The upstream welcome window (same frame, CSS and IPC) shows OS Optics: the OS Optics wordmark, "Welcome to OS Optics", a description that wraps inside the fixed 600×700 window, and **Get started**. It names neither the runtime nor its vendor, and neither do the About dialog, the About panel and the workbench About, which show OS Optics only; the upstream licence and notices ship in `resources/licenses/` (patch 1). It has no DeepSeek sign-in and no DeepSeek API-key page; models are configured in Settings. Every localized string that names the upstream product names OS Optics (`src/oso-locale.ts`; welcome copy in English and Chinese, English welcome copy for the other six languages). The startup error for a busy address no longer names "DSH" or `dsh web`, and the About dialog (Windows) shows "About OS Optics", "OS Optics" and the OS Optics version (`app.getVersion()`, pre-release suffix included) and nothing else: no "Built on" line and no runtime version. The welcome check tolerates the disabled DeepSeek account service. The shell sends no product analytics. |
| 7 | Product title in local builds | The `local` client profile keeps `DSH_CLIENT_TITLE`, so the window title and the client chrome say "OS Optics" instead of "DSH Local Build". |
| 8 | Build from a source export | The packager accepts the upstream commit from `DSH_DESKTOP_BUILD_COMMIT`, because the build tree is a `git archive` export, not a checkout. |
| 9 | No outside requests from the shell | On Windows and Linux, Chromium's spell checker downloads Hunspell dictionaries from Google; the patch turns it off there. macOS uses the system spell checker. The Linux smoke found this request. |
| 10 | OS Optics mark in the client | The client's fish logo (sidebar fallback, conversation hero) draws the OS Optics mark. The sidebar and hero name the product, and the "Into the Unknown" tagline and its "Preview" badge are dropped. The composition's desktop layer turns off `@deepseek-ai/dsh-client-ui-brand-official`, the whale frame around the empty conversation. |
| 11 | Offline computers | The window talks to its own Host on 127.0.0.1, so the browser's offline report must not stop the connection. Upstream shows "Disconnected" and never loads the workspace on a computer with no network interface up. The patch sets `followBrowserNetwork: false` on the connection row. The Linux smoke, run in a loopback-only network namespace, found this. |
| 12 | Agent-preset copy | Settings → Agent presets is the runtime's own page. Its copy named the runtime ("add capabilities to DSH", "Customize DSH through conversation", "make your own DSH plugin", the Creator mode guide) and described Chat mode as "close to DeepSeek Chat on the web". In every language the client registers (`src/client/oso-copy.ts` in `ui-agent-preset`), every string that names DSH names OS Optics, and Chat mode is described by what it does. Standard mode's guide paragraph about the dsh-doc skill is not renamed but replaced (English and Chinese, the languages whose guide has it): that skill documents the runtime OS Optics is built on, so the guide says it helps with plugin and preset work and no longer sends questions about OS Optics there; keys and every other string stay upstream, so names stay localized and the presets stay in the Built-in group. The product name is the generated `oso-product.ts` below. The composition gives the same two presets an OS Optics persona ([dsh/README.md](../dsh/README.md)). The web profile of the portable bundle runs the published client; there the workbench plugin puts the same copy on these surfaces by shadowing their slot registrations (plugin README, **Agent presets copy**), and in this app that changes nothing, since the dictionaries already name OS Optics. |
| 13 | Agent-preset names wrap | On the same page a preset that publishes its own name, such as the OS Optics design-team presets, showed as "OS…" beside its badge and id at the app's usual window sizes (1280×792: the card leaves the name about a third of its width). The name wraps at word boundaries and the badge moves to the next line when there is no room (`AgentPresetSection.module.css`); built-in names fit and look as before. The web profile of the portable bundle runs the published client and still shortens long names there. |
| 14 | macOS signing walk | electron-builder signs the macOS app (ad-hoc when unsigned) through `@electron/osx-sign`, whose `walkAsync` reads the head of every file in the app to find the binaries. It did that for every child of a folder at once, and with the payload inside the app (tens of thousands of files) the mac-arm64 build failed with EMFILE while signing. Raising the open-file limit does not help: Node already raises its own limit to the maximum at startup. The patch extends the upstream pnpm patch of `@electron/osx-sign` (`patches/@electron__osx-sign@1.3.3.patch`, which already changes `stat` to `lstat`) so the walk visits a folder's children one at a time, with the same results in the same order, and updates its hash in `pnpm-lock.yaml`. |
| 15 | macOS signing leaves the OS Optics payload as verified | electron-builder's osx-sign re-signed the nested apps, binaries and libraries in resources/<payloadResource>, so build.mjs found 365 payload files differing from SHA256SUMS and 5 new _CodeSignature files. mac.signIgnore now also excludes that resource tree (pattern built from product.json payloadResource: the root and everything below it, not a sibling such as payload2). The app, its helpers, frameworks and other resources are still signed. |
| 16 | macOS Intel Office smoke time | The desktop runtime smoke (smoke-runtime.ts, run in prepare:dsh and again on the packaged app) converts real Office files with the Office Kit in a temporary profile. On the macOS Intel CI runners one LibreOffice operation ran past the Office Kit's 60 s deadline (its `office-kit` row's `timeoutMs`). For a darwin x64 runtime only, the smoke profile sets `timeoutMs` to 180 s (restating the bundle's `outputDirectory`), and the requests around it keep upstream's 60 s margin: PDF conversion 240 s (was 120 s), image rendering + conversion + xlsx recalculation 600 s (was 240 s). Node's fetch gives up on a response after 300 s, so there the two Office requests use node:http. The app's own Office Kit configuration, the other platforms, the conversions and their checks are unchanged; there are no retries (`apps/desktop/scripts/oso-smoke-office.mjs`). |
| 17 | Windows app-cast helper as C++20 | The Windows window-capture helper of `@deepseek-ai/dsh-app-cast` (`packages/computer-use/app-cast/native/windows/Main.cpp`) uses C++/WinRT, which includes the standard `<coroutine>` under C++20 and `<experimental/coroutine>` under C++17. `native/build.mjs` compiled it with `/std:c++17`, and MSVC 14.52 (Visual Studio 18) rejects `<experimental/coroutine>` with error STL1011, so the Windows x64 build stopped at "app-cast: cl failed (2)". The helper now compiles with `/std:c++20`; every other flag, the sources, the SDK, the libraries and the macOS build are unchanged, with no `/await` and no suppression macro. |
| 18 | Windows package set reads manifests beside the tarball | `prepare:packages` (`apps/desktop/scripts/prepare-package-set.ts`) read each packed manifest with its own `tar -xOzf <absolute tarball> package/package.json`. On the Windows runner Git Bash's GNU tar comes first on PATH and reads the colon in `D:\a\_temp\…` as a remote host, so the Windows x64 build stopped with "tar (child): Cannot connect to D: resolve failed". The script now uses `packedManifest` from upstream's `scripts/release/tarball.ts`, which runs tar in the tarball's folder with the file name only (as its `tarballFiles`, already used here, does) and applies the same check; its local copy and the `capture` import are gone. Only error texts change: a failed tar call names the file without its folder, and a tarball without a manifest object reads "<tarball> has no manifest". `tarball.ts` and its other callers are unchanged. |
| 19 | Welcome once | Upstream shows the welcome as a sign-in gate at every start without an account or a stored key. OS Optics has no sign-in there (patch 6), so that gate showed the same greeting, a separate window with only **Get started**, at every start until a model key was stored: to users of the example without a key, users who set a model up later and gateway users without a stored key; closing it quit the app on Windows and Linux. The welcome now shows once per userData: **Get started** opening the workspace writes `<userData>/desktop/oso-welcome-seen` (beside the locale cache, written the same way, `src/oso-welcome.ts`), and later starts open the workspace directly, where the workbench's own Start view greets while no model works. Quitting at the welcome shows it again at the next start; a marker that cannot be read or written only shows the welcome again. An existing install shows it once more after the upgrade. |
| 20 | Team preset names in the app language | The composition declares the four design-team presets with English names and descriptions ([dsh/README.md](../dsh/README.md)), and the runtime translates only its own shipped presets: a Chinese app showed "OS Optics lead" in the session header, the composer chip, the picker and Settings from the first session. Every one of those surfaces reads preset copy through `presetDisplayText` (re-exported by `ui-agent-preset`'s `locales.ts`); the patch re-exports a wrapper (`src/client/oso-team-copy.ts`) that gives the team presets dictionary copy, registered with the agent-preset dictionaries: Chinese OS Optics 主智能体, 参谋, 战术指挥官 and 智能秘书 with Chinese descriptions, the published English elsewhere. A field is translated only while the preset with that id still publishes exactly the English text the composition declares, so a user's own preset is never relabelled; every other preset goes to the upstream fold. The web profile of the portable bundle runs the published client and shows the declared English names. |
| 21 | Startup window | Upstream creates the main window hidden and shows it only when the workspace (or the welcome) opens. With the OS Optics launcher and the Host in front of that, nothing was on screen for seconds on a warm Linux computer and much longer on a cold Windows one, so people launched again or thought the app had not started. The app now shows its window right after the single-instance lock, before anything slow (`src/oso-startup.ts`): a script-free OS Optics page (the mark, the name, "Starting OS Optics…", Chinese for a Chinese app, in the theme the app last used) that the main window then takes over, so the application loads into the same window and the workspace opens in it. The launcher's import notice is drawn in that window. A failure before the workspace opens replaces the page with an OS Optics error state: what failed (the launcher's own words when it gave them), what to do, the details in a selectable field and the log folder; the recovery dialog still offers restart or quit. Closing the window before the workspace quits the start (a launcher that is preparing is stopped the documented way); only while an import runs does closing hide it. A second launch shows nothing and brings the window forward. See "Startup" below for the theme cache and the timing file. |
| 22 | Boot page | The client's boot page (`packages/client/web` `boot-page.ts`), the application's first frame, drew "HARNESS", "Loading plugins…" and, on a failure, an English "Failed to load plugins" with the plugin ids. It now draws what the startup window draws: the OS Optics mark and name and "Starting OS Optics…" then "Opening the workspace…", in the app's language (`boot-copy.ts`: the desktop preload hands the page the app's language, else the browser's decides; Chinese and English) and the app's theme from the first frame (the system scheme, which the desktop sets to the app's theme, until the client's theme bootstrap runs). A failure reads "OS Optics could not open the workspace" with what to do, the entries that did not load, the details in a focusable, selectable block and a **Copy details** button; it shows even when the desktop's recovery dialog reports it too. The root keeps only its class and `data-dsh-boot`, which the UI renderer hydrates from. The web app's e2e specs that waited for the old words wait for the new ones. The portable bundle's web profile runs the published client and keeps the runtime's page. |
| 23 | Work details compact by default | Upstream's desktop client starts the chat's work-details mode at Standard when the user never chose one (`packages/client/ui-chat` `apply.ts`, the fallback beside `'dshDesktop' in globalThis`). OS Optics starts it at Compact: tool calls, reasoning and the running command fold into one work group per turn, while every reply the assistant writes (its progress paragraphs included, since "Replies after collapse" stays at its default, all replies) stays visible during the turn, after it and after a reopen; the work group opens on a click. Only the fallback changes: a choice the user saved in Settings (any of the four modes) still wins, nothing is written for the user, and there is no composition overlay (one would sit above the user's layer and lock the row). The upstream test of the desktop fallback expects Compact. The portable bundle's web profile runs the published client and keeps the runtime's default there. |
| 24 | A held turn reads Stopped | When the user stops all work in a conversation (or stops and archives it), a helper's late result can still wake the lead; the workbench's design stop (or the runtime's archive gate) then holds the step back and the runtime closes that turn as `blocked` before any work. Upstream labelled every end other than a stop or an error with the turn's time, at least one second, so the transcript showed "Completed in 1s" under a design the user had just stopped (Harness #38). The turn header now reads Stopped for `blocked` too, with no duration (`TurnProcessNodeView.tsx`); completed, failed and stopped turns read as before. The portable bundle's web profile runs the published client and keeps the runtime's label. |
| 25 | Out of memory says so | When the desktop Host runs out of memory (Windows exit 0xE0000008 = 3758096392, the Chromium/Electron out-of-memory code; also STATUS_NO_MEMORY 0xC0000017 = 3221225495, or V8's own fatal "JavaScript heap out of memory" / "Fatal process out of memory" report among the last 40 stderr lines), upstream's recovery dialog and crash report quoted the Host's last stderr line as the failure: in the kit#216 trial "dsh desktop host exited with 3758096392: [llm-deepseek-api-key] model listing … loaded 2 model(s)", which reads like a key or model problem (Harness #59). The Host process now marks such an exit (`src/oso-host-exit.ts`, `host-process.ts`). The dialog's headline then reads "OS Optics ran out of memory and stopped." and its details start with what to do (close the conversations not in use and other programs, then Restart; interrupted conversations continue with a new message), then, under "Technical details", the exit code with its meaning, the Host's error and stderr tail, and the report path; the reinstall advice is left out (`fatal-recovery.ts`). The crash report (`crash-*-host.log`) opens with a summary section in the app's language and English (`crash-report.ts`, `main.ts`); its error section is unchanged and also shows the mark. Chinese and English copy, added to every dictionary in `locale.ts` (other languages use the English copy). When the whole computer is short of memory the window's renderer can go first: an exit Electron gives the reason `oom` is reported the same way (`main.ts`). Before the workspace opens, the startup window's error state (patch 21) also names the cause and what to do. A failed send on a Host message channel waits up to one second for the Host's exit, so that the exit's cause is what gets reported. Every other exit reads as before. |
| 26 | The window reopens where it was | Upstream opens the main window at 1280×820 on the primary display at every start. The app now keeps the window's size, place and whether it was maximized in `<userData>/desktop/oso-window-state.json` (`src/oso-window-state.ts`) and opens the next window from it; the startup page shows there too. The size is limited to the display it is on, and when that display is gone, or the file cannot be read, the window opens as upstream does. The conversation that was open is restored by the runtime's client. |
| 27 | Model setup starts with the key | The API key field of the runtime's Models page (Add provider, and every provider's card) asked for an environment variable first: the placeholder read "Leave blank to use env as auth (NAME)" and an amber line below said "Env var not detected". It now reads "Enter your API key", with a plain line below on where the key comes from and that it is saved on this computer; an environment variable is mentioned only when one was found ("Leave this blank to use it"). The variable names stay in the field's "?" help, and how keys are found and stored does not change. The copy is `src/client/oso-copy.ts` in `ui-settings-models`, in the client's eight languages. The portable bundle's web profile runs the published client and keeps the runtime's copy there. |
| 28 | Recommended automations name OS Optics | With no automation yet, the Schedules page recommends a "Plugin compatibility check" whose description and prefilled request watched for new versions of "DSH". They name OS Optics, in every language (`src/client/oso-copy.ts` in `ui-schedule`, with the generated product name below). The portable bundle's web profile keeps the runtime's copy. |
| 29 | Read-only PowerShell keeps its full language | Windows PowerShell asks the script policy with two files it writes to temp at startup. A read-only command (a conversation that has not chosen a requirement, or the user's own Read Only) could not write there, so PowerShell started in ConstrainedLanguage: the runtime's UTF-8 preamble failed with two error records before every command, cmdlets printed in the console's code page, so Chinese file names came out garbled, and .NET calls were refused (Harness #51). The Windows sandbox runner (`packages/sandbox/sandbox-windows-acl`, `src/oso-probe-dir.ts`) now starts a read-only PowerShell command with its own empty folder as `TMP` and `TEMP`: files (no folders) may be created there and nowhere else, and the runner removes it afterwards. The command text then begins by setting `TMP` and `TEMP` back, so the programs it runs see the usual, refused temp: in a temp that takes files but no folders, Python's `tempfile.mkdtemp` looks for a free name without end. When the folder cannot be prepared, or PowerShell is not started with `-Command`, it runs as upstream. Other programs, workspace-write and the other platforms are unchanged. The portable bundle's web profile runs the published runtime and keeps ConstrainedLanguage there. |
| 30 | The launcher starts again | Only the launcher starts the Viewers and restarts one that stops. When the launcher itself ended while the app ran (killed, crashed), the 3D view said it was restarting and never came back until the user restarted the app. The app now starts the launcher again (`src/oso-supervisor-keeper.ts`), after 1 s at first and up to five times in a row with growing pauses; see "Runtime", step 9. |
| 31 | The note under an interrupted turn names OS Optics | A turn that was cut off because the app ended (a crash, a log-off, a shutdown) said that "the DSH process exited" and "DSH restarted". It names OS Optics, in every language (`src/client/oso-copy.ts` in `ui-chat`, with the generated product name below). The portable bundle's web profile keeps the runtime's copy. |
| 32 | Starting the app again while it quits | A quit takes a second or more after the window has gone (the Host, the Viewer and the launcher stop first), and the app holds its single-instance lock that long. Starting OS Optics again in that time did nothing at all: the second launch ended silently and the first one had no window left. The quitting app now schedules its own restart (`src/oso-reopen.ts`), once, and not when the session is ending. |

Generated at apply time from `product.json`, so the patches carry no product values:

- `apps/desktop/oso-product.json`;
- `apps/desktop/src/oso-product.ts`;
- `apps/desktop/src/oso-mark.ts` (the icon's shapes, which the startup window draws);
- `apps/desktop/installer/oso-product.h` (the name the Windows installer's native helper shows);
- `packages/client/ui-primitives/src/client/OsoMark.tsx` (the icon as React, basic SVG shapes only);
- `src/client/oso-product.ts` in `ui-agent-preset`, `ui-schedule` and `ui-chat` below `packages/client` (the product
  name in the agent-preset, recommended-automation and interrupted-turn copy);
- `packages/client/web/src/oso-product.ts` (the product name and the icon's shapes on the boot page);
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

The supervisor starts with the login-shell environment minus every `OSO_*` variable and `ELECTRON_RUN_AS_NODE`
(`osoSupervisorEnvironment`): an `OSO_ROOT` or `OSO_DATA_DIR` left by a portable run or a user profile never points the
installed app at another bundle or data folder, and an inherited `OSO_LAN_ONLY` or `OSO_LAN_MODEL_HOSTS` never
switches its overlays. Those two variables are for the portable bundle only; the desktop app reads the same settings
from files in its data folder (`%LOCALAPPDATA%\OS Optics`, `~/Library/Application Support/OS Optics`, or
`$XDG_DATA_HOME/os-optics`): an empty file `oso/lan-only` for LAN-only mode, and `oso/lan-model-hosts.txt` (one host
per line) for the LAN model hosts.

After that scrub the app adds one variable of its own, `OSO_LANG`: the app's language (the one it last confirmed, kept
in its locale cache, else the one it starts in from the system languages). The launcher's people-facing text (startup
errors, the import and undo results) therefore follows the app, not the login shell's locale or a stale `OSO_LANG`; the
small import window uses the same language. The supervisor's language is fixed for one run: after a language change in
Settings, the launcher's text follows at the next start.

Machine lines are `<KIND> <json>` with ASCII-only JSON (the launcher escapes every other character as `\uXXXX`, a
surrogate pair outside the BMP), so they read the same under any Windows code page or locale; Chinese paths, Latin-1
names and emoji arrive exactly. Other output and unknown kinds are ignored.

1. Main reads `OSO_DESKTOP_READY <json>` (an `OSO_DESKTOP_ERROR` line is shown as the startup error). The start
   fails after 180 s without it, counted from the start and again from each `OSO_DESKTOP_IMPORTING {"action",
   "elapsed_s"}` line: the launcher prints one at once and then every few seconds while it imports from an older folder
   (or undoes an import) before it is ready, so a long import keeps the start alive and the app never stops the
   supervisor in the middle of one. While those lines arrive, the startup window says "Importing from the older
   folder…" ("Undoing the import…"; Chinese for a Chinese app), and closing it only hides it. The small separate
   notice window of earlier versions remains only for a start whose startup window is gone.
2. Main applies `ready.env` after the login-shell import, so a user's `DSH_*`, `PYTHON*`, `CLAUDE_CONFIG_DIR` or
   `CODEX_HOME` cannot override it.
3. Main sets `DSH_HOME` and `DSH_AGENTS_HOME` before the desktop paths are resolved.
4. Main passes `ready.patch_files` to the Host as its overlays.
5. Main installs `ready.plugin` into the desktop profile with the Host CLI (`plugin --profile desktop add
   file:<tarball> --offline --ignore-scripts`) and then checks what it installed (`installOsoPlugin`). Nothing runs
   when the installed package folder holds exactly the tarball's files (same paths, same bytes, no others; its own
   `node_modules` aside) and the profile's `package.json` and `pnpm-lock.yaml` name this tarball path and its
   integrity; that check reads the tarball and the installed files, a few milliseconds. Otherwise the command runs,
   and the install counts only when the installed files then equal the tarball's. The package manager's hoisted
   linker decides that a package is already in place from its name, version and tarball path, not its bytes: an
   upgrade over an earlier build ships the same `@os-optics/dsh-plugin-os-optics` version at the same path, and the
   add then succeeded while it kept the earlier files, so the app showed plain chat with no workbench. A package folder
   that differs from the tarball is therefore moved aside (`<profile>/.os-optics-plugin-replaced-*`) before the add,
   which then places the tarball's files, and the earlier folder is deleted once the new files check out. A profile
   left in that state by an earlier version is repaired the same way at its next start. `.os-optics-plugin.sha256`
   only records the digest of the package last verified in place; it is never a reason to skip the check. When the
   tarball cannot be read, the command fails or the files still differ, the start fails with `PLUGIN_INSTALL`
   naming the log, no marker is left, and a folder moved aside is put back as it was. Other plugins, the profile's
   settings and the user's data are not touched; only the package manager writes the manifest and lockfiles.
   Another plugin operation can run on the same profile (`dsh plugin --profile desktop …` in a terminal). The command
   takes the runtime's write lock, `<profile>/package.json.lock`; the look at the folder with the move, the check, and
   the putting back each take that lock too, so they wait for a running operation (at most 2 minutes, then
   `PLUGIN_INSTALL`) and none runs during them. If one runs between them and the files differ afterwards, the
   replacement is repeated, up to three times in all. A healthy start takes no lock. The lock names its process: one
   whose process is gone is taken over at once, and one a crashed start left is removed after 30 s even when another
   program now has that process ID. The folder moved aside also names its process, so a second start removes only
   those of starts that ended.
6. Main registers `ready.workspace` before the window boots.
7. On quit, main closes the supervisor's stdin; if the supervisor has not exited after a grace period, main sends
   SIGTERM, then SIGKILL. The app's `will-quit` holds the exit until the supervisor has gone (at most 10 s,
   `createOsoWillQuitHandler`), then calls `app.exit`, so the instance a relaunch starts normally finds the earlier
   supervisor gone instead of waiting for it (the launcher still tolerates a late one: it waits, then defers).
8. `OSO_DESKTOP_RELAUNCH {"reason": …}` (an in-app import or its undo waits for the next start, before the Host runs):
   main takes its normal quit decision first, which asks only when tasks would be interrupted. Approved: `app.relaunch()`
   and quit. Cancelled: nothing happens, and the request stays for the next start. The relaunch is scheduled only after
   approval because Electron cannot withdraw one. A Linux AppImage runs from a FUSE mount that disappears when it
   exits, so it restarts from the AppImage file itself (`APPIMAGE`, with the same arguments; `osoRelaunchOptions`);
   an extracted AppImage and the Windows and macOS apps restart their own executable.

9. When the launcher ends while the app runs, main starts it again with the same command (patch 30). It stops a Viewer
   the ended one left behind and starts a new one, which the workbench finds as it finds any restarted Viewer; the Host
   keeps running with the environment of the first start. A launcher that ends again within a minute of its start is
   retried up to five times in a row, over about a minute and a half, and a quit waits at most 10 s for one that is
   starting. With an in-app import or its undo pending the launcher stays off, because it would carry the import out
   under the running Host; both wait for the app's next start.

Supervisor output is logged to `<userData>/logs/supervisor.log`, and plugin installation to
`<userData>/logs/plugin-install.log`. The renderer origin stays `dsh-app://app` (standard, secure), and the launcher
gives the Viewer exactly that origin as its parent (`--parent-origin dsh-app://app`). The Kit admits only that exact
origin as a frame ancestor: a sibling host (`dsh-app://shell`, `dsh-app://appx`, `dsh-app://app.evil`), a port, a
path or another scheme is refused. It still accepts the scheme-only `dsh-app:` that older launchers pass.

### Startup

The window is on screen before the login-shell read, the launcher and the Host (patch 21), in this order: Electron
ready, the startup page painted, then the slow steps. The page has no script and loads nothing (its content security
policy allows inline style only); it stops its spinner under reduced motion and its top band moves the window on
Windows and macOS. It uses the app's language (the locale cache, else the system languages) and the theme the app last
used: the app writes the theme to `<userData>/desktop/oso-theme` (beside the locale cache, `0600` in a `0700`
folder) whenever it changes, and a missing or unreadable file only leaves the first frame on the system theme. The app
has no hidden launch (no flag, no hidden login item): only the instance that holds the single-instance lock shows a
window, and a second launch focuses it, or opens the app again when it is already quitting (patch 32). The sequence is startup page, then the client's boot page (patch 22, the same
look), then the workspace; with the welcome still unseen (patch 19) the welcome window opens instead and the startup
window hides behind it.

`OSO_DESKTOP_TIMING_FILE=<absolute path>` appends one JSON line per milestone
(`{"schema":"os-optics-harness.desktop-startup-timing","event","ms","pid","at"}`, `ms` since the process started); the
same milestones go to the log as `OS Optics desktop: startup <event> at <ms> ms`. The events are `main-loaded`,
`app-ready`, `feedback-window-created`, `feedback-shown` (the first feedback), `login-shell-read`, `supervisor-ready`,
`app-document-loading`, `app-document-loaded`, `plugin-checked`, `host-ready`, `app-mounted` (the application replaced
the boot page: the first usable frame), `workspace-shown` or `welcome-shown`, and `startup-failed`.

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
3. Exports the tag (`git archive` of the pinned commit; it fails if the tag moved).
4. Applies the series, the generated files and the brand.
5. Runs `pnpm install --frozen-lockfile` with the tag's own pnpm (corepack, else npx).
6. Runs the upstream packager for the target (`scripts/package-target.ts <target> --unsigned`), including the
   upstream packaged-runtime smoke, with `OSO_DESKTOP_PAYLOAD` and `OSO_DESKTOP_VERSION` (`--version`) in its
   environment (`lib/packager.mjs`).
7. On `win-x64`, checks the Windows path budget again over the unpacked app (`win-unpacked`).
8. Copies the artifact to `<out>/OSO-<version>-<target>-setup.exe` (Windows, NSIS per-user),
   `OSO-<version>-<target>.dmg` (macOS) or `OSO-<version>-<target>.AppImage` (Linux, smoke only, not a release
   target). A payload that is not release grade (its `build-info.json` `release_grade` is not `true`, as in the
   Agent's `--dev` bundle `OSO-<version>-dev-<target>`) gives `OSO-<version>-dev-<target>…` (`lib/targets.mjs`
   `desktopArtifact`). That holds for every build from such a payload, not only desktop candidates: a platform of
   `release.desktop` built in a dev run (no tag, no `release_grade` input) is named `-dev` too, and the Agent's
   `desktop-record` and `plan` expect that name there. No app of a dev run can carry a release name. There is no flag
   for this: the payload decides.
9. Writes `<out>/desktop-build-info.json`:
   - `schema` `os-optics-harness.desktop-build-info`;
   - upstream repository, tag and commit;
   - `electron`, `app_id`, `artifact` and `sha256`;
   - `payload`: the bundle's name, version, target, Agent and Harness commits, `release_grade`, the hashes of its
     `build-info.json`, `versions.lock.json` and `SHA256SUMS`, whether the files were verified, and `interim`;
   - `interim_payload`, `dev` (built from a payload that is not release grade), and `windows_paths` (the budget,
     `win-x64` only, else `null`);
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
- **The built app reports the product version** (see "Version and native identity").
- **The payload is included as checked, not trimmed.** The whole portable bundle is about 2.8 GB unpacked; the Linux
  AppImage is about 1 GB.

### Version and native identity

The app's own identity is the OS Optics product's, independent of the DeepSeek Harness runtime it bundles:

- `build.mjs` passes `--version` (which must equal the payload's version) to the packager as `OSO_DESKTOP_VERSION`.
  Patch 1 sets `extraMetadata.version` from it, and `extraMetadata.author.name` and `description` from `product.json`
  (`publisher`, `description`). The upstream `apps/desktop/package.json` keeps DeepSeek's author, description and the
  runtime version for the runtime's own checks.
- What follows the product: `app.getVersion()` (About panel and dialog), the packaged `package.json` in `app.asar`,
  the NSIS `DisplayVersion`, `Publisher` and uninstaller name (`productName`), the installer's and uninstaller's own
  texts in every language (`osoInstallerLocales`) and its native helper's window titles and reports
  (`installer/oso-product.h`), the Windows executable's version resources, macOS `CFBundleShortVersionString` and the dmg title, and the AppImage desktop entry (`Comment`,
  `X-AppImage-Version`).
- What stays the runtime's: `DSH_CLIENT_VERSION`, the bundled runtime's own release version (checked against
  `apps/desktop/package.json`), the upstream build version, and the workbench plugin's `engines.dsh`. These are build
  provenance and update-protocol values, not shown: the About dialog and the About panel show the product name and
  version only, with no runtime name or version.
- Two product versions build from one runtime with nothing but the version changed (`test/build-config.test.mjs`).
  Linux was built and its packaged metadata inspected; Windows and macOS metadata are configured the same way but
  not built here.

### Line endings and Git settings

The build and the tests do not depend on a contributor's Git configuration:

- The root `.gitattributes` keeps every text file LF in every checkout (`* text=auto eol=lf`), never converts patches
  (`*.patch -text -whitespace`) and marks images binary. A clone made before it existed keeps its old line ends until
  it is checked out again (`git rm --cached -r -q . && git reset --hard`, or a fresh clone); the scripts work either way.
- Every git call in the desktop scripts passes `-c core.autocrlf=false -c core.eol=lf -c core.safecrlf=false
  -c core.attributesFile=` (`lib/git.mjs`): `git apply` outside a repository and `git archive` would otherwise
  convert what they write.
- Patches are fed to `git apply` as LF bytes, and text brand files (the SVGs and the product icon) are hashed and
  copied as LF bytes, so a CRLF checkout applies the same series to the same tree and the brand record still matches.

Checked on Linux by cloning with `core.autocrlf=true` (through `GIT_CONFIG_*` for that process only): the tests pass,
and a checkout with every patch and SVG in CRLF produces a byte-identical applied tree.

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

- `cd desktop && npm test`. The pin, apply-mechanics, line-ending, brand-record, artifact-name and `build.mjs` argument
  tests run anywhere. The supervisor tests (`test/supervisor.test.mjs`: inherited environment and the app's language as `OSO_LANG`, ASCII machine lines
  with CJK, Latin-1 and non-BMP text, `OSO_DESKTOP_RELAUNCH` and its quit decision, `OSO_DESKTOP_IMPORTING` and the
  start deadline, the import notice, the bounded `will-quit` wait, real child processes) read
  `src/oso-supervisor.ts` from patch 5 and run it with Node's type stripping (Node 22.18+); with a Python 3 on `PATH`
  the machine lines come from Python's own `json.dumps(..., ensure_ascii=True)`. The real child processes start the
  stand-in runtime the way the app starts the bundled one (`-I -B <payload>/app/launcher/oso_launcher.py
  --desktop-supervisor`, stdin piped) and stop it by closing that stdin: on Linux and macOS the runtime is a Node script
  with a shebang; on Windows `runtime\python\python.exe` is the redirector of a Python virtual environment made with the
  Python 3 on `PATH` (without one those tests skip), whose `oso_launcher.py` runs the same Node program on its own
  stdin, stdout and stderr. The agent-preset copy test
  (`test/preset-copy.test.mjs`) runs patch 12's `oso-copy.ts` the same way, and with the applied tree checks the
  upstream dictionaries of every language as shipped. The welcome test (`test/welcome.test.mjs`) runs patch 6's
  `oso-locale.ts` and patch 19's `oso-welcome.ts` from the series (welcome copy and About strings without the runtime
  or an attribution line, the welcome mark and its failures), and with the applied tree checks the entry page in every
  language, the About dialog and About panel as the main process builds them (their text in every language, with the
  bundled runtime version on offer, must name OS Optics and its version only) and the main-process wiring. The team-name test (`test/team-preset-names.test.mjs`) runs patch 20's `oso-team-copy.ts`,
  checks its English copy against the generated composition (`dsh/composition/os-optics-team-gui.patch.yml`), and with
  the applied tree runs it over the real fold and the shipped dictionaries.
  The startup tests (`test/startup.test.mjs`) run patch 21's `oso-startup.ts` and `oso-startup-ipc.ts` from the
  series with stand-in windows: the window shown before a slow start ends and taken over by the main window, the
  starting page in English and Chinese, light and dark (no script, request or percentage), the error state with the
  launcher's words, details and log folder (escaped, bounded), closing (quits, except during an import), a second
  launch, the theme cache, the timing file and the preload's first-usable-frame report; with the applied tree they
  check the main-process wiring and run the tree's single-instance lock. The boot-page tests
  (`test/boot-page.test.mjs`) run patch 22's `boot-copy.ts` from the series, and with the applied tree run the real
  `boot-page.ts` over a stand-in DOM (name, mark, language, progress, the failure report and its copy button, none of
  upstream's words) and check its theme stylesheet and the web entry.
  The out-of-memory tests (`test/host-exit.test.mjs`) run patch 25's `oso-host-exit.ts` from the series (the exit
  codes, V8's fatal reports and the ordinary exits it leaves alone, the mark through aggregates and causes, the
  English and Chinese copy and the report summary), and with the applied tree run the tree's own `fatal-recovery.ts`
  and `crash-report.ts` (transformed with `node:module` `stripTypeScriptTypes`, since they use parameter properties):
  the dialog for the kit#216 exit in English and Chinese, a long stderr tail, an ordinary exit and a failed restart
  as upstream, the copy in every dictionary, the report's summary and raw error, the startup window's
  error state, and the main wiring; the tree's own `host-process.ts` runs over a stand-in child process (an
  out-of-memory `close`, and a failed channel send just before it).
  The client-project test (`test/client-tsconfig.test.mjs`) follows, in the applied tree, the relative imports of
  every file `apps/desktop/tsconfig.client.json` lists and fails on a module the list leaves out, which the desktop
  build reports as TS6307 (patch 25 first left `oso-host-exit.ts`, imported by `locale.ts`, out).
  The plugin-install tests (`test/plugin-install.test.mjs`) run patch 5's `installOsoPlugin` from the series with a
  stand-in CLI that keeps a same-version package folder the way the package manager does: tar reading (ustar, pax,
  GNU long names), the file comparison, the manifest and lockfile check, upgrade, repair of a profile whose marker
  names the new build over the earlier files, failures (`PLUGIN_INSTALL`, no marker, the earlier folder put back)
  and a healthy start that runs nothing; and the install overlapped with another operation on the profile (running
  before it, between its steps, never ending), with a second start, with a start killed in the middle, and with locks
  a crash left. `test/plugin-install-real.test.mjs` runs the same upgrade, repair and failure scenarios with the applied
  tree's own `oso-supervisor.ts` and its pinned pnpm in temporary profiles (HOME, XDG, DSH_HOME, store all temporary;
  `--offline`), and, with `OSO_DESKTOP_DSH_MODULES=<node_modules with the published @deepseek-ai/dsh of the pinned
  tag>` (for example a portable bundle's `app/node_modules`), through the desktop Host CLI laid out as packaged
  (`OSO_DESKTOP_REQUIRE_HOST_CLI=1` turns that skip into a failure), where it also overlaps replacements with the real
  plugin manager adding and removing another plugin. `OSO_DESKTOP_PLUGIN_TARBALL` (and
  `OSO_DESKTOP_PLUGIN_OLD_TARBALL`) use real workbench tarballs instead of synthetic ones.
  Tests that need the applied tree run when `OSO_DESKTOP_TREE=<applied tree>` is set, after
  `pnpm install --frozen-lockfile --ignore-scripts --filter @deepseek-ai/dsh-desktop` for the builder-config tests.
  Set `OSO_DESKTOP_UPSTREAM_GIT=<clone>` for the upstream-brand comparison, and `OSO_DESKTOP_REQUIRE_TREE=1` to turn
  skips into failures.
- [`.github/workflows/desktop.yml`](../.github/workflows/desktop.yml) runs only when someone
  starts it. It checks the pin, fetches the tag, applies the series, installs the desktop app's own
  dependencies (no Electron download, no install scripts) and runs `npm test` with the tree required. With
  `-f smoke=true` (`gh workflow run desktop.yml --ref <branch> -f smoke=true`) its `linux-smoke` job also builds the
  Linux app with `build.mjs`, from a fresh extract of the latest published OS Optics Linux portable archive (checked
  against its `.sha256`), and runs the smoke below on it on the hosted Ubuntu runner (bubblewrap, `xvfb-run`,
  unprivileged user namespaces allowed for the job). Its `windows-smoke` job builds the Windows app on
  `windows-latest` from a fresh extract of the latest published win-x64 portable archive (checked against its
  `.sha256`), installs it with its own installer (`/S`, per user: one uninstall entry `OS Optics` under HKCU with the
  product version and publisher, the app under `%LOCALAPPDATA%`, not started by the install) and runs the same smoke on
  the installed app. `-f smoke_platforms=linux` or `windows` runs one of the two jobs (default `both`).
  Use `-f smoke_platforms=macos` for Apple silicon and Intel, or `all` for all four builds. Only the
  smoke's evidence and `desktop-build-info.json` are uploaded; the app is not.
- The smoke on Linux:

  ```
  node desktop/smoke/run-smoke.mjs --appimage <OSO-…-linux-x64.AppImage> --work <new dir> --evidence <dir> \
    --driver-modules <dir with node_modules/playwright-core> [--no-sandbox]
  ```

  It runs under bubblewrap with a constructed root, a private loopback-only network namespace and a private PID
  namespace, under `xvfb-run`. Its scratch HOME also holds a DeepSeek Harness install, `~/.agents`, Claude Code and
  Codex files, a hostile login shell and a hostile `PYTHONPATH`. It checks:
  - identity and welcome (no runtime footer; Get started marks it seen);
  - the workbench and the real Kit Viewer under `dsh-app://app` with the HMAC challenge: the Viewer document has
    exactly the descriptor's `http://127.0.0.1:<port>` origin, its frame chain is exactly the boundary document and
    the window, both `dsh-app://app`, and the workbench takes Viewer messages only from the Viewer's own window
    (selections posted into the boundary and the window are refused as `wrong-source` and never taken);
  - the theme;
  - Settings → Agent presets in English and Chinese (switched through the `locale` setting): the section, Creator
    mode's card (`data-agent-preset-id="cordis"`) and its guide name OS Optics and neither DSH nor DeepSeek (patch 12;
    the `dsh-doc` skill name is allowed), with `settings-agent-presets-<locale>.png`. The app loads the payload's
    workbench plugin (patch 5, recorded as `workbenchPlugin`), so this checks the desktop's own dictionaries, not the
    plugin's slot shadowing;
  - the data folders;
  - the Host environment;
  - the menus;
  - that the foreign files are byte-identical;
  - that nothing registered a handler;
  - the network log;
  - the proxy: the app runs with `--proxy-server` pointing at a recording proxy on loopback, with no bypass list (a
    user's proxy setting as the browser gets it; never `<-loopback>`, which proxies loopback too). The proxy records
    each request as method and host:port and refuses it with 502. Two controls: the window's session sends the
    smoke's own outside name (`oso-proxy-control.invalid`, over http and https) to that proxy, so the app does use it;
    and a session the smoke makes, told to proxy loopback too (`<-loopback>`), sends the Viewer URL to a second
    recorder, so a recorder would see loopback traffic. The verdict, over the whole run up to quit: no request for
    127.0.0.0/8, `localhost` or `::1` (the Viewer document, its probes and sockets) and none without a destination
    reached the app's proxy, and no outside request but the control. The control's name is the one outside host the
    network log may name (listed as `netlog.control`);
  - a clean quit.

  `--no-sandbox` is needed here: an extracted AppImage cannot keep `chrome-sandbox` setuid-root, and Ubuntu 23.10+
  blocks unprivileged user namespaces for Chromium.
- The smoke on Windows (`run-smoke.mjs --executable <installed OS Optics.exe> …`) has neither bubblewrap nor a virtual
  display: the app runs in the runner's desktop session as the runner's user, with Chromium's own sandbox. The app's
  folders are the user's known folders, which no variable moves, so the foreign files go into the runner's profile
  (none of them may exist before; no `.bashrc` or `.profile`, there is no login shell to read) with the same hostile
  parent variables. It makes the same in-app checks: welcome, the exact frame origins, the HMAC challenge and the
  message source, theme, Agent presets in English and Chinese, `userData` in `%APPDATA%\OS Optics` and `DSH_HOME` and
  `DSH_AGENTS_HOME` under `%LOCALAPPDATA%`, menus, the supervisor's `-I -B`, the proxy and the network log. It checks
  the sockets of the app's own processes (there is no namespace), that no `HKCU\Software\Classes\dsh` key was
  written, and that nothing in the app's process tree or folder survives quit. The supervisor's and the Host's
  environments are not checked there (Windows gives no other process's environment); `smoke-result.json` lists them
  under `not_checked`. Without a network namespace, the network log and the proxy record are what show that the app
  reached nothing but loopback.

- To request the macOS smoke alone, run
  `gh workflow run desktop.yml --ref <branch> -f smoke=true -f smoke_platforms=macos`.
  The two `macos-smoke` jobs each verify the latest matching portable archive against its checksum, build an
  unsigned DMG on the target architecture, mount it read-only, copy `OS Optics.app` to `~/Applications`, detach
  the image and run `run-smoke.mjs --executable "$HOME/Applications/OS Optics.app/Contents/MacOS/OS Optics" …`.
  Use a disposable account. Like Windows, the smoke writes foreign files in the runner's profile, refuses existing
  ones and leaves them in place. It also refuses existing OS Optics data. It checks the bundle ID, executable and
  protocol declarations in Info.plist, `userData`, `DSH_HOME` and `DSH_AGENTS_HOME` under
  `~/Library/Application Support/OS Optics`, the same in-app behaviour as Windows (including the real Viewer and
  Agent presets), the network log, proxy, app sockets (`lsof`) and clean quit (`ps`). Child process environments
  are listed under `not_checked`. The runner uses its own desktop session and network. These builds do not check
  Gatekeeper on a downloaded release, tracked separately in [agent#122](https://github.com/JunLin615/os-optics-agent/issues/122).

### What is verified where

| Item | Where |
| --- | --- |
| Pin consistency, series applies to the pinned tag, generated identity, no protocol, no feed, no policy | CI (`desktop.yml`) and `npm test` |
| Payload checks (version, target, lock, `SHA256SUMS`, interim label), work-folder cleanup, Windows path budget arithmetic | `npm test`; payload checks also on a fresh 1.0.0 extract by hand |
| No upstream brand image survives | `npm test` with the tree and the upstream clone (CI) |
| Native identity follows the product (version, publisher, description), two versions on one runtime, no update-channel bridge without a feed | `npm test` with the tree (configuration); a Linux AppImage built and its packaged `package.json` and desktop entry inspected by hand |
| Supervisor environment, ASCII machine lines, relaunch request and its quit decision | `npm test` (from the series, no tree needed) |
| The workbench plugin is trusted only when its installed files equal the payload tarball's: an upgrade to a rebuilt package of the same name, version and path installs the new files, a profile left with the new marker over the earlier files is repaired at a normal start, a healthy start runs no CLI, failures leave no marker; other plugins, settings and credentials kept (patch 5) | `npm test` (from the series with a stand-in CLI; with the tree, the tree's pinned pnpm); the packaged Host CLI layout over the published runtime with `OSO_DESKTOP_DSH_MODULES`, by hand; a Windows upgrade over an earlier build only on Windows |
| The macOS signing walk finds the same binaries with an open-file limit far below a folder's file count (patch 14) | `npm test` with the tree (the tree's own `@electron/osx-sign`, run on Linux); macOS itself not built here |
| The macOS payload is left as verified by the builder's signing (patch 15) | `npm test` with the tree: the tree's own config, app-builder-lib filter and osx-sign signing loop with a codesign stand-in on a synthetic app, checked with build.mjs's SHA256SUMS check; real codesign and the packaged macOS app only in the macOS desktop jobs |
| The macOS Intel runtime smoke gives LibreOffice 180 s per operation, with request deadlines that leave room for it (patch 16); other runtimes unchanged | `npm test` (values per runtime, and the node:http fetch against a local server); with the tree, the Office Kit's own setting, the bundle row the smoke restates, and both smokes' use of the module; macOS not run here |
| The Windows app-cast helper compiles as C++20 with upstream's other flags and libraries (patch 17) | `npm test` with the tree: the tree's own `native/build.mjs` run on Linux as win32 with a recording `cl` stand-in and a stand-in frame-forwarding SDK; the real MSVC compile only in the Windows desktop jobs |
| `prepare:packages` reads packed manifests and file lists beside the tarball, by file name, so Git Bash tar is not handed a drive path (patch 18) | `npm test` with the installed tree: the tree's own script run with its tsx for win-x64 on stand-in tarballs under a `D:` folder (one file name with spaces), with a recording `tar` stand-in that refuses an absolute or drive-style archive the way MSYS tar does; the Windows runner's Git Bash tar only in the Windows desktop jobs |
| The welcome names OS Optics and no runtime in every language; the native About (Windows dialog, macOS/Linux panel) shows OS Optics and its version only, with no attribution line and no runtime version, in English and Chinese (patches 1 and 6); the upstream licence and notices still ship (patch 1) | `npm test` (copy from the series; with the tree, the entry page's strings in all eight languages); the Linux smoke checks the rendered window |
| The welcome shows once per userData: Get started marks it, later starts open the workspace (patch 19) | `npm test` (the mark and its failures from the series; with the tree, `openInitialWindow` and the Get started action); the Linux smoke checks the mark after Get started; a second start of a packaged app only by hand |
| The startup window shows before the slow steps and carries the start to the workspace; error state with details and log folder; close, second launch, theme cache, timing file (patch 21) | `npm test` (from the series with stand-in windows; with the tree, the main-process wiring and the single-instance lock); first-feedback and usable times measured on Linux with the timing file, by hand; Windows and macOS not run here |
| The boot page shows OS Optics in the app's language and theme and a localized failure with copyable details (patch 22) | `npm test` (copy from the series; with the tree, the real page over a stand-in DOM, the stylesheet and the web entry); the upstream client specs (`packages/client/web/tests/boot*.spec.ts`) in the tree with its vitest, by hand; the rendered page only in a desktop build |
| Team preset names and descriptions in the app language, guarded by the published English text (patch 20) | `npm test` (from the series, English copy equal to the generated composition; with the tree, the real fold and the shipped dictionaries); the rendered client only in a desktop build |
| An out-of-memory Host exit (0xE0000008, 0xC0000017, V8's fatal report) reads "OS Optics ran out of memory" with what to do in the dialog (English, Chinese) and the crash report, the exit code and stderr kept in the details; other exits as upstream; the same for a renderer exit with the reason `oom` and in the startup window (patch 25) | `npm test` (classification and copy from the series; with the tree, the tree's own `fatal-recovery.ts`, `crash-report.ts`, `oso-startup.ts` and `host-process.ts` over a stand-in child, and the main wiring); not reproduced with a real out-of-memory app |
| A launcher that ends while the app runs is started again, a bounded number of times, and not during a quit or with an import pending (patch 30) | `npm test` (from the series with stand-in launchers; with the tree, the main wiring) |
| Starting the app while it quits opens it again, once, and not at a log-off (patch 32) | `npm test` (from the series; with the tree, the main wiring) |
| Build and tests independent of Git line-ending settings | `npm test` (`GIT_CONFIG_*` simulation); a `core.autocrlf=true` clone by hand |
| Linux build and behaviour | Linux build plus smoke: `desktop.yml` with `-f smoke=true` (on demand, from the latest published Linux portable archive), or by hand (about 7 minutes on 16 CPUs, 1 GB artifact) |
| Windows NSIS per-user installer and the installed app's behaviour | `desktop.yml` with `-f smoke=true` (`windows-smoke`): built from the latest published win-x64 portable archive, installed silently per user, the smoke above on the installed app; the installer's pages, an upgrade and uninstall only by hand |
| Chromium's loopback bypass under a user's proxy (`--proxy-server`, no bypass list) | the Linux, Windows and macOS smokes (recording proxy with both controls) |
| macOS DMG and installed app | `desktop.yml` with `-f smoke=true -f smoke_platforms=macos` for `darwin-arm64` and `darwin-x64`. Check each job's evidence for the result. |
| Signing, notarization, SmartScreen and Gatekeeper, coexistence with a real DeepSeek Harness Desktop | Not verified |

## harness#11 status

The Linux build of the pinned tag (0.3.0-rc.2) with this series runs the real Kit Viewer from the OS Optics bundle,
not a stub. The Viewer is framed in the workbench under `dsh-app://app`; the Viewer document's `ancestorOrigins` ends
in `dsh-app://app`. It answers the workbench's HMAC challenge. The smoke drives it in a loopback-only namespace. The
issue's steps 1–3 (install the plugin, point the Viewer, framing and handshake) have smoke tests on Linux,
Windows and macOS. Step 4 (two Desktop windows with independent focus and layout) remains open.
