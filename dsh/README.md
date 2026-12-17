# dsh: OS Optics model access on the pinned runtime

This directory is Track 1 of the [v1 development brief](../docs/v1-development-brief.md) ([os-optics-harness#2](https://github.com/JunLin615/os-optics-harness/issues/2)). It holds the OS Optics runtime composition, provider examples and CI fixtures. They target the pinned runtime, DeepSeek Harness `@deepseek-ai/dsh`, at the exact version of the `dependencies` entry in `package.json`. That entry is the single source of the runtime version in this repository: the lockfile, the installed tree, `dsh --version`, the User-Agent the tests see on the wire, the composition headers, `launcher-environment.json` and the workbench plugin's pins are all checked against it. The pin moves as the project advances (see [Changing the pinned runtime](#changing-the-pinned-runtime)).

OS Optics reuses the runtime's own model settings, credential store, catalog and default-model selection. This directory adds only OS Optics defaults and deployment gaps. The user-facing guide is [docs/model-access.md](../docs/model-access.md).

## Layout

| Path | Contents |
| --- | --- |
| `composition/launcher-environment.json` | Launcher contract: runtime home paths, telemetry settings, variables to unset, overlay groups and their order |
| `composition/os-optics.patch.yml` | Common overlay: approval policy `never`, DeepSeek account sign-in omitted |
| `composition/os-optics-gui.patch.yml` | Web and desktop overlay: account UI and product analytics off, the runtime's automatic first-run API-key dialog off (the workbench Start view does first-run setup), and the six personalized-recommendation rows off (their copy speaks for the runtime product; `test/runtime-identity.test.mjs`). The runtime's Chat and Creator mode presets stay available with all their tools; the team layer below gives them an OS Optics persona |
| `composition/os-optics-team-gui.patch.yml` | Web and desktop overlay, generated: design-team presets (lead, staff, commander, secretary), and the runtime's Chat and Creator presets restated with a model-neutral OS Optics persona; do not edit |
| `composition/os-optics-desktop.patch.yml` | Desktop overlay (the OS Optics desktop app's Host only, [`desktop/`](../desktop/README.md)): remote configuration and the DeepSeek brand frame off |
| `composition/lan-only.patch.yml` | Optional LAN-only overlay: web search/fetch and the cloud DeepSeek route removed |
| `composition/lan-only-gui.patch.yml` | Optional LAN-only web and desktop overlay, generated; do not edit |
| `composition/optional/deepseek-account*.patch.yml` | Opt-in overlays that restore DeepSeek account sign-in as an explicitly optional provider feature |
| `examples/providers/` | vLLM, Ollama and SGLang routes for the profile layer |
| `examples/magpie/` | External Magpie gateway route and the per-conversation `X-Magpie-Session` header plugin (documentation only) |
| `scripts/generate-team-gui.mjs`, `scripts/generate-lan-only-gui.mjs` | Generators for the two generated GUI layers; shared code in `scripts/lib/` |
| `test/` | `node:test` suite; `test/support/` holds the loopback stub, test-home harness, network log preload, catalog probe and interaction audit |

## Running the tests

Requires a Node version that the runtime's own `engines.node` admits; `package.json` repeats it, and `scripts/check-runtime-pins.mjs` checks that it does.

```sh
cd dsh
npm ci --ignore-scripts
npm test
```

The suite needs no GPU, credentials or network. Each test creates a fresh test home laid out by `launcher-environment.json`, starts the pinned runtime against a deterministic OpenAI-compatible stub on loopback, and removes the home afterwards. Set `OSO_KEEP_TEST_HOMES=1` to keep the homes for inspection.

To run the whole suite inside a network namespace with only loopback:

```sh
npm run test:netns
```

This runs the suite under `bwrap --unshare-net`. It needs `bwrap` and unprivileged user namespaces. An outbound connection attempt then fails instead of reaching the network. Independently, every runtime process is wrapped in a preload that records each socket connect, DNS lookup and `fetch`, and the tests assert that only loopback was reached.

CI runs the same suite in `.github/workflows/model-access.yml`.

## How the launcher applies the overlays

The OS Optics launcher (owned by [os-optics-agent#1](https://github.com/JunLin615/os-optics-agent/issues/1)) does three things:

1. Sets `HOME`, `DSH_HOME`, `DSH_AGENTS_HOME` and `TMPDIR` under the OS Optics data directory, as given in `paths`.
2. Exports the `set` variables and removes the `unset` variables. The `DSH_*` variables must be exported; the runtime refuses them in `.env` files.
3. Passes the overlay files as `--patch` arguments, in the order of `overlayOrder`, before any app flags:

| Profile | Overlays |
| --- | --- |
| headless | `os-optics.patch.yml` |
| web | `os-optics.patch.yml`, `os-optics-gui.patch.yml`, `os-optics-team-gui.patch.yml` |
| desktop | the web row, then `os-optics-desktop.patch.yml` |
| headless, LAN-only | `os-optics.patch.yml`, `lan-only.patch.yml` |
| web or desktop, LAN-only | the web or desktop row, then `lan-only.patch.yml`, `lan-only-gui.patch.yml` |
| any, with optional account sign-in | the rows above, then `optional/deepseek-account.patch.yml` (and `optional/deepseek-account-gui.patch.yml` for web and desktop) |

The groups and their order are `overlays` and `overlayOrder` in `launcher-environment.json`; this table is that order spelled out. The desktop app gets its list from the launcher's `--desktop-supervisor` (`OSO_DESKTOP_READY.patch_files`).

For example:

```sh
dsh --profile web \
  --patch composition/os-optics.patch.yml \
  --patch composition/os-optics-gui.patch.yml \
  --patch composition/os-optics-team-gui.patch.yml
```

Overlays apply above the profile layer `$DSH_HOME/profiles/<profile>/cordis.patch.yml`, which is where the Models page writes customer configuration. A row set by an overlay cannot be changed from Settings. The overlays therefore never touch `llm-pi-ai` or `agent-default-model`.

To check a composition by hand, run it with `--dump-config` and the same overlays. A skipped row is reported only there, on stderr, and the exit code is still 0, so treat any stderr output as a failure.

## Regenerating the generated GUI layers

The web-app agent presets compose their tools as child rows, and a child row cannot be patched by id. An overlay that changes a preset therefore restates it whole. Two layers do this, and both are generated from the installed, lockfile-pinned `@deepseek-ai/dsh-web-app` presets:

- `os-optics-team-gui.patch.yml` inserts the `os-optics-lead`, `os-optics-staff`, `os-optics-commander` and `os-optics-secretary` presets, derived from `standard` (see `scripts/lib/team.mjs`). It also restates the runtime's `chat` and `cordis` presets (Chat and Creator mode, `scripts/lib/runtime-presets.mjs`) with every pinned child and one change, the persona text: the pinned Chat persona tells whatever model the user chose that it is DeepSeek, created by DeepSeek (深度求索), and Creator's says it customizes "DeepSeek Harness itself". The OS Optics personas name no model vendor. The restated rows declare no `name` or `description`, so the client keeps showing them as built-in presets with their localized names, descriptions and guides (a declared name is one string in every language: the preset schema's `name` is a plain string, `@deepseek-ai/dsh-agent-preset` `src/index.ts`, and the client translates only undeclared names of the shipped ids, `@deepseek-ai/dsh-agent-preset-registry` `src/display.ts`). The visible description copy of these presets is the client's; the desktop app's patch series replaces its runtime product naming (see [desktop/README.md](../desktop/README.md)), and the web profile shows the runtime's. It leaves `standard` and every other runtime preset untouched, so edits made in the Web preset editor keep applying to them. The four team presets and the restated Chat and Creator presets are set by this overlay, so editor changes to them do not apply, and neither does a bundle made in Creator mode that overrides Chat or Creator by row id; the Creator persona tells the agent this, so it makes a new preset instead. A user who wants a different Chat or Creator makes a new preset of their own.
- `lan-only-gui.patch.yml` restates every preset that contains `tool-web` without that child, the four team presets included. It therefore depends on the team layer and must be applied after it.

After changing the pinned runtime version (see below), regenerate them with `npm run generate` in this directory. CI runs `npm run check:generated`. It fails when a committed file no longer matches the pinned presets.

## Changing the pinned runtime

The pinned version is a project decision that moves with the project. Rehearse a candidate first, in a scratch copy, with one command from the repository root (the checkout is not modified; logs, the re-pinned copy and a diff of the regenerated layers land in the output directory):

```sh
node scripts/rehearse-runtime-pin.mjs <version> [--out <dir>] [--netns] [--e2e]
```

It runs `scripts/set-runtime-pin.mjs`, installs the exact version in `dsh/` and the workbench plugin, regenerates the GUI layers, runs `scripts/check-runtime-pins.mjs`, the desktop pin check and unit tests, the dsh suite and the plugin's build, typecheck, unit, smoke and integration suites (with `--e2e` also its Playwright suite), and lists every failing step. Failures caused by duplicated literals should no longer occur; what remains is real upstream change to read.

To make the change:

1. `node scripts/set-runtime-pin.mjs <version>` rewrites every hand-maintained pin: the dependency here and `engines.node` (the runtime's own, from `npm view`), the plugin's `@deepseek-ai/dsh*` devDependencies and `engines.dsh`, the plugin version (next minor, with a row in `packages/dsh-plugin-os-optics/runtime-history.json`), the composition headers, `launcher-environment.json` `runtime`, and `desktop/upstream.json` (tag `dsh-v<version>`, its commit in the upstream repository, and the tag's pnpm and Electron; `--desktop-upstream <clone>` reads a local clone, `--no-desktop` leaves it). It fetches before it writes, so a missing tag changes nothing, and it lists only files whose content changed.
2. `npm install --ignore-scripts && npm run generate` here, and `npm install` in `packages/dsh-plugin-os-optics`.
3. `node scripts/check-runtime-pins.mjs --require-installed dsh --require-installed plugin` from the repository root. It also reports a plugin devDependency outside a runtime peer range and a Node floor below the runtime's.
4. Read the regenerated layers' diff, fix the real failures of `npm test`, `npm run test:netns` and the plugin suites, and record behaviour that changed as "observed on <version>" where a test or document depends on it.
5. If the desktop tag moved, rebase the desktop patch series onto it ([desktop/README.md, "Re-pinning and rebasing the series"](../desktop/README.md#re-pinning-and-rebasing-the-series)); `node desktop/scripts/check-pin.mjs` is its guard.
6. Open one pull request for both packages and the desktop record; a change to either package runs both workflows, and both run the pin check.

The OS Optics Agent then moves what ships (its own `versions.lock.json` `dsh` and `harness` pins).

## Design team (os-optics-agent issue 12)

The design team itself is the OS Optics Kit's `os-optics-kit team`: the shared record, role briefs, independent reviews and private skills, usable on any host. The harness adds what only the runtime can give it:

- Delegation depth and the other resource limits are one Host setting each, never set by a preset or an overlay. **Settings → Subagent** `maxDepth` governs every preset, the team presets included (none of their delegation tools sets its own depth), and the cap on active helpers per session tree (8 unless the user changes it) applies to the team too; a parent waiting on its helpers keeps its own slot. OS Optics ships its depth default (enough for lead → commander → staff) and its parallel-call default (**Settings → Agent loop** `maxParallelToolCalls`) in the workbench plugin's bundle patch, generated from `TUNING` in `packages/dsh-plugin-os-optics/src/policy.ts`; that layer sits below the profile, so the user can lower, raise or reset them (an overlay would make the runtime refuse those Settings writes, so `test/composition.test.mjs` checks that no overlay sets the `subagent`, `agent-loop`, `agent-preset-registry` or `agent-team` rows). Role rights stay in the presets: staff have no delegation tool, and each role's `allowedAgentPresets` names who it may start. `test/team.test.mjs` checks that the Host depth the plugin bundle ships lets a lead's child start staff and that the runtime default refuses it.
- Design mode. The workbench header's **Design mode** select is the user's `os-optics-kit mode`, stored only in the Kit's settings file (`OS_OPTICS_USER_SETTINGS`, else `~/.os-optics/settings.json`). **Autonomous** (the default) makes the OS Optics lead the default preset for new sessions and switches DSH Agent Teams (the shared task board) on for each new root session that starts on the lead, so the lead decides per task whether to work alone or start a team. **User-Directed** gives the default preset back (to `standard`, unless the user picked another) and starts no team; the team presets and Agent Teams stay available to pick by hand. The plugin writes only the agent-preset registry's `selectedDefault`, never the `default` that this overlay or the user's composition sets, and only while it is unset or still holds the value the plugin wrote, so a preset the user picked is kept across every switch. Running and resumed sessions are never changed. While the mode is Autonomous the plugin also denies `ask_user_question` to every agent, so no design waits for an answer, and it keeps `os-optics-staff` off the task board in either mode; see the plugin README.
- Role presets (web and desktop). Start a session with the **OS Optics lead** preset; its `subagent` tool may name `os-optics-staff`, `os-optics-commander` or `os-optics-secretary` as `agent_preset`. Commanders may start staff and commanders, secretaries any role. Commanders and secretaries are meant to be started by another agent (picking one by hand gives a session without the question tool), so their presets drop `tool-ask-user` (the runtime refuses a subagent's question anyway) and their plan-mode rules return the plan to the agent that started them instead of asking the user to switch modes; the lead keeps the question tool for User-Directed mode. Omitting `agent_preset` starts a helper with the caller's own preset, so only staff are truly limited. Staff keep an allowlist of the standard preset's children (`STAFF_CHILDREN`) with file writing, editing and patching off: no delegation, planning, scheduling, office or plugin tools and no question to the user. Staff keep `present` and, outside LAN-only, the web tools whose backend is ready for their route; Host-level tools that are not preset children (the team task board, `working_directory`) may stay. `test/catalog.test.mjs` fails if staff gain any tool beyond that reviewed set. Reviewed for 0.3.0-rc.2, whose `standard` preset adds `apply_patch` (patching on by default) and `cordis_inspect` (read-only runtime API inspection, no network): staff get neither, and the lead, commanders and secretaries keep both, like write and edit. Presets are not a security sandbox: staff keep the shell, to run read-only Kit commands. The team presets' names and descriptions read the same (English) in every client language, Chinese included. This is a limit of the pinned runtime, not a choice: a preset's `name` and `description` are plain strings (`@deepseek-ai/dsh-agent-preset` `src/index.ts` Config schema); the client translates preset copy only for the five shipped ids (`standard`, `chat`, `ptc`, `minimal`, `cordis`) and only while they declare no name (`@deepseek-ai/dsh-agent-preset-registry` `src/display.ts` `BUILT_IN_PRESET_KEYS`, `isBuiltInPreset`); and a plugin cannot add translations to the preset dictionaries, because a locale namespace has one owner and a second registration of `settings.agentPreset` throws (`@deepseek-ai/dsh-client-locale` `src/client/index.ts` `register`). Revisit when the runtime gives presets localized metadata. The desktop app's patch series could localize these names there only, by teaching the client's display fold the four team ids (`display.ts` is in the built client source); it deliberately does not: the web profile runs the published client and would keep the English names, so the two OS Optics apps would name the same presets differently, and that fold is the runtime's one home for which preset id carries which copy, shared with the Host.
- Private skills. The project skill provider reads `<project>/.os-optics/skills`, and the runtime reads `$DSH_HOME/skills` inside the OS Optics data folder, where the Agent launcher points the Kit's user-scope private skills.
