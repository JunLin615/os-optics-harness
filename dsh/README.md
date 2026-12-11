# dsh: OS Optics model access on the pinned runtime

This directory is Track 1 of the [v1 development brief](../docs/v1-development-brief.md) ([os-optics-harness#2](https://github.com/JunLin615/os-optics-harness/issues/2)). It holds the OS Optics runtime composition, provider examples and CI fixtures. They target the pinned runtime, DeepSeek Harness `@deepseek-ai/dsh` **0.2.2-rc.5**, pinned exactly in `package.json` and `package-lock.json`.

OS Optics reuses the runtime's own model settings, credential store, catalog and default-model selection. This directory adds only OS Optics defaults and deployment gaps. The user-facing guide is [docs/model-access.md](../docs/model-access.md).

## Layout

| Path | Contents |
| --- | --- |
| `composition/launcher-environment.json` | Launcher contract: runtime home paths, telemetry settings, variables to unset, overlay groups and their order |
| `composition/os-optics.patch.yml` | Common overlay: approval policy `never`, DeepSeek account sign-in omitted |
| `composition/os-optics-gui.patch.yml` | Web and desktop overlay: account UI omitted |
| `composition/lan-only.patch.yml` | Optional LAN-only overlay: web search/fetch and the cloud DeepSeek route removed |
| `composition/lan-only-gui.patch.yml` | Optional LAN-only web and desktop overlay, generated; do not edit |
| `composition/optional/deepseek-account*.patch.yml` | Opt-in overlays that restore DeepSeek account sign-in as an explicitly optional provider feature |
| `examples/providers/` | vLLM, Ollama and SGLang routes for the profile layer |
| `examples/magpie/` | External Magpie gateway route and the per-conversation `X-Magpie-Session` header plugin (documentation only) |
| `scripts/generate-lan-only-gui.mjs` | Generator for `lan-only-gui.patch.yml` |
| `test/` | `node:test` suite; `test/support/` holds the loopback stub, test-home harness, network log preload, catalog probe and interaction audit |

## Running the tests

Requires Node `>=24.9.0`.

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
| web, desktop | `os-optics.patch.yml`, `os-optics-gui.patch.yml` |
| headless, LAN-only | `os-optics.patch.yml`, `lan-only.patch.yml` |
| web, desktop, LAN-only | `os-optics.patch.yml`, `os-optics-gui.patch.yml`, `lan-only.patch.yml`, `lan-only-gui.patch.yml` |
| any, with optional account sign-in | the rows above, then `optional/deepseek-account.patch.yml` (and `optional/deepseek-account-gui.patch.yml` for web and desktop) |

For example:

```sh
dsh --profile web \
  --patch composition/os-optics.patch.yml \
  --patch composition/os-optics-gui.patch.yml
```

Overlays apply above the profile layer `$DSH_HOME/profiles/<profile>/cordis.patch.yml`, which is where the Models page writes customer configuration. A row set by an overlay cannot be changed from Settings. The overlays therefore never touch `llm-pi-ai` or `agent-default-model`.

To check a composition by hand, run it with `--dump-config` and the same overlays. A skipped row is reported only there, on stderr, and the exit code is still 0, so treat any stderr output as a failure.

## Regenerating `lan-only-gui.patch.yml`

The web-app agent presets compose `tool-web` as a child row, and a child row cannot be patched by id. `lan-only-gui.patch.yml` therefore restates every preset that contains `tool-web`, unchanged apart from that child. The generator reads the presets from the installed, lockfile-pinned `@deepseek-ai/dsh-web-app`.

After changing the pinned runtime version:

```sh
cd dsh
npm ci --ignore-scripts
node scripts/generate-lan-only-gui.mjs
```

CI runs `node scripts/generate-lan-only-gui.mjs --check`. It fails when the committed file no longer matches the pinned presets.
