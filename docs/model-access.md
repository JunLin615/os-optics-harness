# Model access and LAN integration

This guide covers how OS Optics connects to language models: cloud API keys, custom endpoints for customer gateways, on-device models, and LAN deployments. It also covers the LAN-only deployment preset and its network behaviour. Track 1 of the [v1 development brief](v1-development-brief.md) ([os-optics-harness#2](https://github.com/JunLin615/os-optics-harness/issues/2)) defines this scope.

OS Optics runs on a private copy of the pinned runtime, DeepSeek Harness `@deepseek-ai/dsh` (MIT), at the exact version in [`dsh/package.json`](../dsh/package.json). That pin moves as the project advances; [`dsh/README.md`](../dsh/README.md#changing-the-pinned-runtime) describes how. This guide describes the pinned version. A statement marked "observed on" a version was measured on that version and may differ on another. The files referenced here are under [`dsh/`](../dsh/README.md).

## What OS Optics reuses

OS Optics has no model settings of its own and needs no second profile. It reuses the following parts of the pinned runtime as they are:

| Function | Pinned runtime implementation |
| --- | --- |
| Provider settings | **Settings → Models** (`ui-settings-models`), which writes the profile layer `$DSH_HOME/profiles/<profile>/cordis.patch.yml` |
| Credential storage | `$DSH_HOME/.credentials.yaml` (`credentials`, `dsh-credentials-local`) |
| DeepSeek API-key access | entry `llm-deepseek` (`@deepseek-ai/dsh-llm-deepseek-api-key`), route `deepseek-official` |
| Third-party catalog | entry `llm-pi-ai` (`@deepseek-ai/dsh-llm-pi-ai`): every chat provider of the installed pi-ai catalog, plus custom model APIs |
| Default model | entry `agent-default-model`, config `provider`, `model`, optional `reasoningEffort` |

The runtime's own guide for the Models page ships with the pinned runtime as `dsh/node_modules/@deepseek-ai/dsh/docs/user/guide/providers.md`. Field-level references are in the `dsh-llm-pi-ai` and `dsh-llm-deepseek` package READMEs. This guide adds only what is specific to OS Optics.

A customer can finish setup without an OS Optics or DeepSeek account, using any of these:

- a DeepSeek API key on the DeepSeek card;
- a third-party catalog provider (**Add model provider → Third-party model provider**);
- a custom endpoint (**Add model provider → Custom model API**).

## Where configuration lives

The runtime composes these layers in order; the last write wins:

1. Bundle layers: the runtime's shipped defaults.
2. The profile layer `$DSH_HOME/profiles/<profile>/cordis.patch.yml`. Customer configuration lives here, and it is the file the Models page writes.
3. The home layer `$DSH_HOME/cordis.patch.yml`.
4. `--patch` overlays, in command-line order. The OS Optics overlays are applied here.
5. When `DSH_TELEMETRY_DISABLED` is set, a final row that disables `session-telemetry-otel`.

Two rules follow from the patch format:

- **`config:` replaces the whole entry config.** All pi-ai routes live in one `llm-pi-ai` row under `config.providers`. To add a route by hand, merge it into the existing row, keeping the routes already there. A second `llm-pi-ai` row would replace the first. Every example file in this guide shows one route on its own; merge it in when you use it.
- **Overlays win over the profile layer.** The Models page cannot change a row that an OS Optics overlay sets. The OS Optics overlays therefore never touch `llm-pi-ai`, `agent-default-model`, or (outside LAN-only) `llm-deepseek`.

The Provider ID, the key under `providers`, is permanent. Requests, saved sessions, the default model and credential references all use it. To rename a route, add a new one and delete the old one.

## Credentials

- In the web and desktop profiles, a key typed on the Models page goes into `$DSH_HOME/.credentials.yaml`, and the profile records only the reference name in `apiKeyEnv`. For a custom route the page derives the name `<ROUTE>_API_KEY`, with the route id in upper case and runs of other characters replaced by `_`; route `lan-vllm` becomes `LAN_VLLM_API_KEY`. A reference resolves from the stored file first, then the launch environment, then `<cwd>/.env`, then `$DSH_HOME/.env`.
- The headless profile disables the stored credential file. It reads the launch environment, then `<cwd>/.env`, then `$DSH_HOME/.env`. To make headless read the stored file, an overlay sets `disabled: false` on `credentials` and `authorization`, as the `dsh-headless` README describes.
- Names starting with `DSH_` or `XDG_`, `PATH`, `HOME`, `NODE_OPTIONS`, and the CA and TLS variables are refused in every `.env` file; the launcher exports them instead. The proxy variables `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and `NO_PROXY` (any letter case), `DEEPSEEK_BASE_URL` and `DEEPSEEK_SEARCH_BASE_URL` are accepted only from `$DSH_HOME/.env` or the launch environment, and refused in `<cwd>/.env`.
- A missing reference fails the request with `MISSING_CREDENTIAL`.

## OS Optics runtime composition

The launcher applies the versioned overlays in [`dsh/composition/`](../dsh/composition) with `--patch`, in the group order of `overlayOrder` in [`launcher-environment.json`](../dsh/composition/launcher-environment.json): `common`, `gui`, `desktop`, `lanOnly`, `lanOnlyGui`, then the opt-in account groups described below. A profile takes only the groups for it (Profiles column). `optionalOverlays` lists the groups a deployment may leave out. Launcher flags (`--profile`, `--patch`) come before app flags.

| Group | File | Profiles | Effect |
| --- | --- | --- | --- |
| `common` | `os-optics.patch.yml` | all | `approval` `policy: never`. Every `permission` preset (`read-only`, `workspace-write`, `danger-full-access`) keeps its sandbox and sets `approval: never`. An approval request, including a sandbox escalation, is rejected inside the approval service without asking anyone, and the tool returns an error. Nothing widens. The one check of the command sandbox gets 30 seconds instead of 5 (`sandbox` `probeTimeoutMs`), so that a busy machine is not taken for one without a sandbox. DeepSeek account sign-in is omitted: `deepseek-account` and `llm-deepseek-account` are `disabled: true`. |
| `gui` | `os-optics-gui.patch.yml`, `os-optics-team-gui.patch.yml` | web, desktop | Disables `ui-settings-account` and `ui-account-notifications`, and the desktop product analytics rows `desktop-product-telemetry` and `product-analytics`. Turns off the runtime's automatic first-run credential dialog (`ui-settings-models` `credentialOnboarding: false`; see [First run](#first-run-in-the-web-and-desktop-profiles)). Generated team layer: adds the `os-optics-lead`, `os-optics-staff`, `os-optics-commander` and `os-optics-secretary` presets, with role rights only (staff cannot delegate; each role names the roles it may start) and no delegation depth of their own; it also restates the runtime's `chat` and `cordis` presets (Chat and Creator mode) with a model-neutral OS Optics persona and every pinned child kept; every other runtime preset, `standard` included, stays untouched. No overlay sets a row the user edits in Settings (`subagent`, `agent-loop`, `agent-preset-registry`, `agent-team`): OS Optics ships its depth and parallel-call defaults in the workbench plugin's bundle patch, below the profile. |
| `desktop` | `os-optics-desktop.patch.yml` | desktop | The OS Optics desktop app's Host only ([`desktop/README.md`](../desktop/README.md)); the launcher's `--desktop-supervisor` lists it. Disables `remote-config` (`@deepseek-ai/dsh-remote-config`, which the desktop Host bundle inserts enabled) and `ui-brand-official` (the DeepSeek whale around the empty conversation). The npm runtime's profiles have no `remote-config` row, so this group does not compose there: the desktop tests check the layer against the patched desktop Host bundle, and the Linux desktop smoke checks the Host receives it. |
| `lanOnly` | `lan-only.patch.yml` | optional, all | Disables `tool-web`, `web`, `web-search-deepseek`, `web-deepseek-api`, `web-fetch-http` and the cloud route `llm-deepseek`. |
| `lanOnlyGui` | `lan-only-gui.patch.yml` | optional, web, desktop | Generated. Disables `ui-settings-web-search` and restates `preset-standard`, `preset-ptc`, `preset-cordis` and the four team presets without their `tool-web` child (so it needs the team layer first). |

Why `lan-only-gui.patch.yml` exists: in the web and desktop profiles, the model-facing tools are children of agent presets. A preset's child row cannot be patched by id. A preset whose `tool-web` child cannot find the `web` service, which `lan-only.patch.yml` disables, fails to mount. The file therefore restates each affected preset whole, without the child. It is generated from the lockfile-pinned presets, and CI fails when it drifts (see [`dsh/README.md`](../dsh/README.md)). While it is applied, preset edits saved from the Web preset editor do not affect those presets.

### Launcher environment

`launcher-environment.json` (`os-optics-launcher-environment/1`) is the environment contract. Paths are relative to the per-user OS Optics data directory the installer chooses:

| Variable | Value |
| --- | --- |
| `HOME` | `home` |
| `DSH_HOME` | `home/.os-optics/runtime` |
| `DSH_AGENTS_HOME` | `home/.os-optics/agents` |
| `TMPDIR` | `tmp` |
| `DSH_TELEMETRY_DISABLED` | `1` |
| `DSH_TELEMETRY_MODE` | `DISABLED` |
| unset | `DSH_PERMISSION_MODE`, `DSH_TELEMETRY_OTLP_URL`, `DSH_PRODUCT_ANALYTICS_OTLP_URL`, `PI_CACHE_RETENTION`, `XDG_RUNTIME_DIR` |

These keep OS Optics state out of any existing DSH installation (`~/.dsh`, `~/.agents`). They also stop the telemetry exporter, and keep an inherited permission mode or a cache-retention setting from changing behaviour. Unsetting `XDG_RUNTIME_DIR` stops subprocesses from being launched through a user systemd scope. The `DSH_*` values must be exported by the launcher; the runtime refuses them in `.env` files.

### Account sign-in as an optional provider feature

Default onboarding has no DeepSeek account sign-in. A deployment that wants sign-in as an explicitly optional provider feature applies the opt-in groups `optionalAccount` and, for web and desktop, `optionalAccountGui`, after the other OS Optics overlays. A profile-layer edit cannot do it, because the overlay wins. Do not combine them with the LAN-only groups: they would add the cloud route `llm-deepseek-account` back. The OS Optics launcher never applies them.

| Group | File | Profiles | Effect |
| --- | --- | --- | --- |
| `optionalAccount` | `optional/deepseek-account.patch.yml` | all | Re-enables `deepseek-account` and `llm-deepseek-account`. |
| `optionalAccountGui` | `optional/deepseek-account-gui.patch.yml` | web, desktop | Re-enables `ui-settings-account` and `ui-account-notifications`. |

API-key access is the same with or without them. CI checks in the web profile that the account route is registered only when these groups are applied. In the headless profile the stored credential file is disabled by default, so account sign-in there would also need `credentials` and `authorization` re-enabled; the opt-in files do not do that, and headless account sign-in is not tested.

## First run in the web and desktop profiles

On a page load where new sessions cannot run, the workbench opens the OS Optics **Start view** by itself: either no model route is usable, or another route works but the default model (the one new sessions start on) cannot run. The **Start** button in the workbench header opens it at any time. The [workbench plugin README](../packages/dsh-plugin-os-optics/README.md#start-view-and-model-setup) has the details.

- **Connect a model.** The Start view shows the model state and offers three guides: a cloud provider with an API key, a company gateway (custom model API), or a model on this computer or LAN (Ollama, vLLM, SGLang, with the values of the [examples](#custom-endpoints-common-rules) below). LAN-only installations show the last two. Each guide leads into the runtime's own **Settings → Models** page, shown inside the Start view, so there is one settings store.
- **Test connection.** The button in the Start view, and on every saved provider card of the Models page, checks the route from the Host with the stored key: it lists the server's models for a custom route, then makes one small request that offers a tool. The result names the failure (missing key, key rejected, unknown model, wrong address, unreachable, timeout, TLS, proxy, no tool calls, context too short, rate limit, server error and others) and what to try. A failed request in a conversation shows the same words. The key never reaches the page.
- **Make the new model the default.** New sessions use the default model. After adding a model, open a session and pick the new model once in the chat box's model menu: that choice also becomes the default for new sessions. The Models page itself has no default selector (observed on 0.3.0-rc.2). The Start view warns when the default cannot run and lists the routes that work.

The runtime's own automatic credential step is turned off. It is a DeepSeek-only API-key dialog for `deepseek-official` (it also hosts the account sign-in choice when account sign-in is enabled), opens on its own when no route is usable, and would cover the Start view. `os-optics-gui.patch.yml` sets `ui-settings-models` `credentialOnboarding: false` for the web and desktop profiles, with or without LAN-only and the optional account groups; the desktop shell's preload also suppresses it. The DeepSeek API-key card, third-party catalog providers and custom model APIs stay in **Settings → Models**. An installer that provisions a route and its key before first launch lands the customer in a working session, and the Start view does not open by itself.

On a fresh web profile, the runtime's one-time **Preview Notice** still appears before the workbench; **Continue** dismisses it for good. The desktop shell does not show it (read from the 0.3.0-rc.2 source: the notice registers only outside a native shell).

How this is checked: the composition gate asserts the setting in every web composition. The plugin's Playwright suite drives the Start view, Test connection and the model menu on the real web runtime, with the dialog turned off in its test profile rather than through these overlays. A browser check of the composed web profile on 0.3.0-rc.2 (fresh home, no key) found the API-key dialog with the previous overlays and no dialog with these, including the LAN-only and optional account groups; it is not part of CI.

## Custom endpoints: common rules

The examples in [`dsh/examples/providers/`](../dsh/examples/providers) are pi-ai routes with `api: openai-completions` (OpenAI Chat Completions). Put them in the profile layer, merged into the one `llm-pi-ai` row. Alternatively, create the route on the Models page (**Custom model API**: Provider ID, base URL, protocol, key, models) and add the YAML-only fields afterwards. The YAML-only fields are `compat`, `headers`, `cacheRetention`, timeouts and retry policy. Each example also sets `agent-default-model`. Selecting the model in the model picker does the same.

**Credential or dummy token.** The runtime refuses a custom route that has no key. It fails before any HTTP request with `PI_AI_ERROR: No API key for provider`, even when the server checks no key. Store any non-empty placeholder under the route's `apiKeyEnv`. Alternatively, give the route a static header and no `apiKeyEnv`: `headers: {Authorization: "Bearer placeholder"}`.

**Capacity, set explicitly on every model:**

- `contextWindow`: the server's real context length. The runtime budgets compaction against it. A value larger than the server serves makes long sessions fail or be silently truncated by the server.
- A first message already takes about 15,000 tokens (the workspace instructions and all tool descriptions), so with the 4096 tokens kept free below, a conversation needs at least about 19,000. Use 32768 or more. Test connection fails below the minimum, and asks vLLM, SGLang, Ollama and LM Studio on plain `http` which length they really serve.
- `maxTokens`: the output cap, sent on every agent request. pi-ai lowers it per request when the prompt leaves less room: it keeps at least 4096 tokens, or 15% of the estimated input, free in `contextWindow`. Without an explicit `maxTokens`, the route default of 128000, clamped to the context, is sent instead, and the runtime reports no default output limit for the model.

**`compat`** for vLLM, Ollama and SGLang:

| Field | Value | Why |
| --- | --- | --- |
| `maxTokensField` | `max_tokens` | For URLs it does not recognize, pi-ai's detected default is `max_completion_tokens`. |
| `supportsDeveloperRole` | `false` | Reasoning models would otherwise get the system prompt as `role: developer`, which many servers reject. |
| `supportsStore` | `false` | The detected default sends `store: false`, an OpenAI field. |
| `thinkingFormat` | `qwen-chat-template` | For Qwen3-style chat templates. Sends `chat_template_kwargs.enable_thinking` (with `preserve_thinking: true`) for models that declare reasoning levels. |

The examples also set `cacheRetention: none`, so pi-ai sends no prompt-cache fields and ignores `PI_CACHE_RETENTION`.

**Reasoning.** A hand-entered model has no reasoning levels until it declares `reasoningEfforts`; the endpoint's own default then decides whether the model thinks. The vLLM and SGLang examples declare `off:` and `high: high`. With `qwen-chat-template`, `off` sends `enable_thinking: false` and `high` sends `true`. How the server returns reasoning text depends on its reasoning parser. It is a product-integration check.

**Tool calling** depends on server flags: the vLLM `--enable-auto-tool-choice --tool-call-parser`, and the SGLang `--tool-call-parser`. The parser must match the model family. pi-ai sends tools in the OpenAI format and expects streamed `tool_calls` with a `finish_reason`.

**Vision is model-specific.** Declare `input: [text, image]` on each model that accepts images, and leave text-only models at `[text]`. Never set the route's `defaultInput: [text, image]` on a server that serves both kinds; the fallback would then claim images for every hand-entered model.

**Several endpoints or keys** get one stable route each, all in the same row:

```yaml
- id: llm-pi-ai
  config:
    providers:
      lan-vllm-a:
        api: openai-completions
        baseURL: http://192.0.2.10:8000/v1
        apiKeyEnv: LAN_VLLM_A_API_KEY
        # compat, cacheRetention and models as in vllm.patch.yml
      lan-vllm-b:
        api: openai-completions
        baseURL: http://192.0.2.20:8000/v1
        apiKeyEnv: LAN_VLLM_B_API_KEY
        # ...
```

The addresses in the examples are documentation addresses (192.0.2.0/24); replace them. In the examples, CI replaces only `baseURL` and runs each route against its loopback stub.

## vLLM

[`examples/providers/vllm.patch.yml`](../dsh/examples/providers/vllm.patch.yml), route `lan-vllm`:

| Item | Value |
| --- | --- |
| Server | `vllm serve Qwen/Qwen3-32B --host 0.0.0.0 --port 8000 --max-model-len 32768 --api-key "$LAN_VLLM_API_KEY" --enable-auto-tool-choice --tool-call-parser hermes --reasoning-parser qwen3` |
| Endpoint | `baseURL: http://192.0.2.10:8000/v1` |
| Model id | `Qwen/Qwen3-32B` (the served model name) |
| Credential | `apiKeyEnv: LAN_VLLM_API_KEY`: the `--api-key` value, or a placeholder such as `unused` when the server has none |
| Capacity | `contextWindow: 32768` (equal to `--max-model-len`), `maxTokens: 8192`, `input: [text]` |
| Compat | `supportsStore: false`, `supportsDeveloperRole: false`, `maxTokensField: max_tokens`, `thinkingFormat: qwen-chat-template` |
| Reasoning | `reasoningEfforts: {off: , high: high}` |

## Ollama

[`examples/providers/ollama.patch.yml`](../dsh/examples/providers/ollama.patch.yml), route `lan-ollama`:

| Item | Value |
| --- | --- |
| Server | `OLLAMA_HOST=0.0.0.0:11434 OLLAMA_CONTEXT_LENGTH=32768 ollama serve`, then `ollama pull qwen3:32b` |
| Endpoint | `baseURL: http://192.0.2.11:11434/v1` (Ollama's OpenAI-compatible path) |
| Model id | `qwen3:32b` (the Ollama tag) |
| Credential | `apiKeyEnv: LAN_OLLAMA_API_KEY`. Ollama checks no key; store a placeholder such as `ollama`. |
| Capacity | `contextWindow: 32768`, `maxTokens: 8192`, `input: [text]` |
| Compat | `supportsStore: false`, `supportsDeveloperRole: false`, `maxTokensField: max_tokens` |
| Reasoning | none declared; the server's default decides whether the model thinks |

Ollama's default context length is far smaller than 32768. Start the server with `OLLAMA_CONTEXT_LENGTH`, or a Modelfile `num_ctx`, at least as large as `contextWindow`. Otherwise the server truncates the prompt without an error; Test connection says so when the loaded model's length is shorter.

## SGLang

[`examples/providers/sglang.patch.yml`](../dsh/examples/providers/sglang.patch.yml), route `lan-sglang`:

| Item | Value |
| --- | --- |
| Server | `python -m sglang.launch_server --model-path Qwen/Qwen3-32B --host 0.0.0.0 --port 30000 --context-length 32768 --api-key "$LAN_SGLANG_API_KEY" --tool-call-parser qwen25 --reasoning-parser qwen3` |
| Endpoint | `baseURL: http://192.0.2.12:30000/v1` |
| Model id | `Qwen/Qwen3-32B` |
| Credential | `apiKeyEnv: LAN_SGLANG_API_KEY`: the `--api-key` value, or a non-empty placeholder |
| Capacity | `contextWindow: 32768` (equal to `--context-length`), `maxTokens: 8192`, `input: [text]` |
| Compat | as vLLM, including `thinkingFormat: qwen-chat-template` |
| Reasoning | `reasoningEfforts: {off: , high: high}` |

## Vision subagent

The brief allows an optional Qwen3-VL subagent example, with a dedicated route for text-only parent models. It is not included in this track. Vision stays model-specific, as described above.

## External Magpie gateway

Magpie is an external gateway. OS Optics documents how to reach it, but does not ship, start, or compose it. The examples in [`dsh/examples/magpie/`](../dsh/examples/magpie) are not part of the default composition.

1. Check that the gateway is running. Its default loopback port is `3425`:

   ```sh
   curl -fsS http://127.0.0.1:3425/api/hello
   ```

2. Add it as a custom model API, using the protocol and base path the gateway documents. [`magpie.patch.yml`](../dsh/examples/magpie/magpie.patch.yml) assumes OpenAI Chat Completions under `/v1`:
   - route `magpie`, `api: openai-completions`, `baseURL: http://127.0.0.1:3425/v1`;
   - `apiKeyEnv: MAGPIE_API_KEY` (a placeholder when the gateway checks none);
   - `cacheRetention: none`, and the same three `compat` fields as Ollama;
   - model `magpie-default`, to be replaced with a model the gateway serves, with `contextWindow: 32768` and `maxTokens: 8192`;
   - `agent-default-model` set to `magpie` / `magpie-default`.
3. Some gateways require a stable `X-Magpie-Session` per conversation. A route's `headers:` field holds static values only and cannot vary by conversation. Insert [`magpie-session-header.mjs`](../dsh/examples/magpie/magpie-session-header.mjs) instead, with [`magpie-session-header.patch.yml`](../dsh/examples/magpie/magpie-session-header.patch.yml), applied as an extra `--patch`. Alternatively, copy its `insert` row into the profile layer with an absolute `name`.
   - The plugin listens on the runtime's `llm-pi-ai/request-headers` waterfall.
   - It sets `X-Magpie-Session` to the Session id on requests for the route `magpie`, or for the route named in `MAGPIE_PROVIDER_ID`.
   - The session-title side request of the same Session carries the same value.
   - Requests made outside a Session carry no id and get no header.

Whether a particular Magpie version needs this header, and which protocol it speaks, is part of integrating with that gateway.

## LAN-only deployment

LAN-only is an optional preset. The customer still adds and selects the local or LAN routes in **Settings → Models**, or the installer provisions them in the profile layer. The launcher adds `lan-only.patch.yml`, plus `lan-only-gui.patch.yml` for web and desktop. The effective agent then has the following properties:

- It is offered no `web_search` or `web_fetch` tool. A call to either name returns `UNKNOWN_TOOL`.
- The DeepSeek route attaches no server-side web search, and the web-search settings card is gone.
- The cloud route `deepseek-official` is not registered. Built-in third-party catalog routes stay inert until someone configures one.

The runtime's automatic DeepSeek API-key step is off in every OS Optics GUI composition (see [First run](#first-run-in-the-web-and-desktop-profiles)). In LAN-only, the Start view's **This computer or LAN** guide adds the LAN route, or the installer provisions it before first launch.

### Outbound network paths

These are the outbound paths found in the pinned runtime, and how OS Optics treats each:

| Path | When | OS Optics handling |
| --- | --- | --- |
| `GET https://api.deepseek.com/models` | `deepseek-official` route, when a `DEEPSEEK_API_KEY` is present, the origin is the official one and `models` is the built-in list; at first use, then refreshed in the background | Setting `DEEPSEEK_BASE_URL` or disabling `llm-deepseek` (LAN-only) avoids it |
| DeepSeek model requests | `deepseek-official` route (Anthropic Messages wire). The body also carries the extension field `dsh_plugin_packages`, and a `x-deepseek-harness-user-id` header. The runtime would add the session log too (`dsh_session_log`, on by default) | Only when the customer selects that route; not registered in LAN-only. `os-optics.patch.yml` turns the session log off in every profile |
| Session telemetry exporter, default `https://dsh-otel-collector.deepseeksvc.com/v1/logs` (`session-telemetry-otel`) | Feedback upload | Disabled by `DSH_TELEMETRY_DISABLED=1` (and `DSH_TELEMETRY_MODE=DISABLED`); `DSH_TELEMETRY_OTLP_URL` unset |
| Desktop product analytics, same default collector (`desktop-product-telemetry`, `product-analytics`; desktop profile only) | Environment and device metadata, sent once `product-analytics` mounts (it needs the account service) | Not covered by the telemetry variables, and unsetting `DSH_PRODUCT_ANALYTICS_OTLP_URL` leaves the default collector in place. `os-optics-gui.patch.yml` disables both rows, also when the optional account overlays are applied; CI checks the rows are disabled in the composed web profile |
| Remote configuration, `https://harness.deepseek.com/api/v0/config` (`remote-config`, `@deepseek-ai/dsh-remote-config`; observed on 0.3.0-rc.2 in the Desktop Host bundle only) | Periodic request carrying the anonymous Harness-home id; can recommend an update channel or experimental plugins | The npm runtime's headless and web profiles do not compose it; CI fails if any OS Optics composition enables it. The `desktop` group (`os-optics-desktop.patch.yml`) disables the row, and the desktop patch series ships it disabled |
| Proxy variables (`HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`) | When set in the launch environment or `$DSH_HOME/.env` | The launcher does not unset them. A proxy can carry model requests, including LAN routes, through another host; set `NO_PROXY` for the LAN endpoints or leave the proxy unset in LAN-only deployments |
| Web search and fetch tools | Model calls `web_search` / `web_fetch` | Removed in LAN-only |
| `bash` tool (the runtime's `workflow` tool is gone since 0.3.0-rc.3) | Any command the model runs | **Not confined.** The local bwrap sandbox profile has no `--unshare-net`. |
| Plugin manager and market (Web **Plugins** page, `plugin_manager` tool in the `standard` and `cordis` presets) | Installing or inspecting bundles through pnpm (`registry.npmjs.org`, fallback `registry.npmmirror.com`); docs of uninstalled official bundles from npm file CDNs | On demand only. The tool's actions need approval or `danger-full-access`; with policy `never` they are rejected below `danger-full-access`. |
| **Fetch available models** in Settings | `GET <baseURL>/models` of the route being edited | On demand only |
| Configured model routes | Every model request, plus the session-title side request | The customer's own endpoints |

There is no update check. A headless boot makes no network connection.

A "no internet" promise cannot rest on the composition alone, because `bash` can open connections. Enforce it at the OS level with egress firewall rules or a network namespace, or remove those tools in a further overlay.

### Verifying outbound network

CI records every socket `connect` (its requested destination and the peer it reached), DNS lookup and `fetch` of the runtime process with a Node preload (`dsh/test/support/netlog.mjs`). It asserts that every fixture run reached only loopback; a connect it cannot place counts as non-loopback. A gate test runs the preload against net, http and tls connects to non-loopback IP literals and checks each is flagged. The whole suite can also run inside a network namespace that has only loopback (`npm run test:netns`), so any outbound attempt fails rather than succeeding unnoticed.

A product release must still check this on a real air-gapped LAN:

- Run the release brief (installed app, configured LAN route) while capturing the host's egress, with firewall egress logs or `tcpdump` on the external interface, and DNS queries. Expect traffic only to the configured model endpoints.
- Repeat with the GUI profile. Open Settings, the model picker and the **Plugins** page, including the plugin market, and record what each tries to reach.
- Confirm that installation and first launch complete with no network at all.

### Offline installation

- The runtime is installed from a lockfile-pinned npm tree (`dsh/package-lock.json`). The Node versions it supports are the runtime's own `engines.node`, which `dsh/package.json` repeats and `scripts/check-runtime-pins.mjs` checks.
- CI installs with `npm ci --ignore-scripts`. The packages that declare install scripts are those with `hasInstallScript` in the lockfile (observed on 0.2.2-rc.5 and on 0.3.0-rc.2: `@deepseek-ai/dsh-subprocess-local`, `koffi`, `node-pty`, `protobufjs`). The headless suite needs none of them; `node-pty` ships prebuilt binaries. The OS Optics Agent's `allowScripts` list is the checked list for what ships.
- The first launch creates `$DSH_HOME/profiles/<profile>/` from the shipped templates without network.
- Packaging is owned by the installer ([os-optics-agent#1](https://github.com/JunLin615/os-optics-agent/issues/1)). That includes whether the GUI or other platforms need those scripts or a populated package cache.

## Known runtime facts

- **Session-title side request.** The first turn of a session makes a second request to the same route and model, from entry `session-title-llm`. It carries no tools, and its output cap is `max_tokens: 4096` whatever the model's `maxTokens`, clamped only to the context. Servers see it as ordinary traffic. Disabling `session-title-llm` removes it, and the title then falls back to the first words of the brief.
- **pi-ai version.** `@deepseek-ai/dsh-llm-pi-ai` declares a range of `@earendil-works/pi-ai`, and upstream builds it with a pnpm patch that npm does not apply; the lockfile pins what npm resolved. Observed on 0.2.2-rc.5: range `^1.3.0`, patch against 1.3.0 (quadratic re-parse of streamed tool-call arguments, Gemini thought signatures), lockfile 1.9.1, so very large tool arguments were slower than upstream. Observed on 0.3.0-rc.2: range `^1.9.0`, patch against 1.10.0 (Gemini thought signatures on OpenAI-compatible endpoints only), lockfile 1.10.0, so a Gemini route through the OpenAI-compatible API can lose the thought signature on replay. Give a Gemini route `api: google-generative-ai` instead (**Gemini API** on the Models page), with the API version in its base URL (for example `https://generativelanguage.googleapis.com/v1beta`) and its key under `apiKeyEnv`.
- **Catalog drift.** The built-in pi-ai catalog changes with the pi-ai version (observed: 42 chat providers with pi-ai 1.9.1 and with 1.10.0). The tests read the installed catalog; do not rely on exact catalog contents beyond the lockfile.
- **Patch warnings.** A patch row with an unknown id or a mismatched `name` is skipped. The warning appears only on `--dump-config` stderr, which also exits 0. To check a composition, run `dsh --profile <p> --patch … --dump-config` and require empty stderr.

## What CI proves and what it does not

The workflow `.github/workflows/model-access.yml` runs the pinned runtime from a fresh OS Optics-owned test home, laid out by `launcher-environment.json`, against a deterministic OpenAI-compatible loopback stub. It proves the following, on Linux, for the pinned versions:

- **Composition gate.** `--dump-config` succeeds with no patch warnings for the headless and web profiles, with and without LAN-only and with the optional account groups. Account sign-in is disabled unless opted in, the automatic first-run credential dialog is off (with the rest of the Models row unchanged), desktop product analytics is disabled, no remote-configuration row is enabled, approval policy is `never` on every permission preset with its sandbox unchanged, and the provider, default-model, credential and sandbox rows are identical to the runtime's own. The generated `os-optics-team-gui.patch.yml` and `lan-only-gui.patch.yml` match the pinned presets, the team presets mount with their own tools (staff without write, edit, patch, runtime inspection or delegation), staff gain no tool beyond the reviewed set, no preset's delegation tool sets its own depth (the Host `subagent` depth governs every preset; a child can start a child of its own with the depth the workbench plugin bundle ships, and the runtime default refuses it), Chat and Creator (`chat`, `cordis`) differ from the pinned rows only in their persona text, which names no model vendor, every other runtime preset, `standard` included, stays as shipped, and no overlay sets the `subagent`, `agent-loop`, `agent-preset-registry` or `agent-team` rows.
- **Built-in catalog.** The `deepseek-official` models and the pi-ai catalog provider list are available. The pi-ai `deepseek` catalog route, pointed at loopback, sends its catalog-supplied `contextWindow` and `max_tokens` on the wire.
- **Custom routes from the profile layer.** Routes load with the credential taken from the stored credential file, the home `.env`, and the launch environment. The runtime reports the declared capacity (`contextWindow`, `defaultMaxTokens`), and the explicit `max_tokens` appears on the wire. The provider examples load with only `baseURL` rewritten.
- **Tool round trip.** A streamed tool call runs a permitted tool, its result reaches the next request, and the run ends with a terminal answer after one submitted brief.
- **Blocked path.** `web_fetch` returns `UNKNOWN_TOOL` and `ask_user_question` returns `UNKNOWN_TOOL`. A write outside the workspace returns `FS_SANDBOX_DENIED`. A sandbox escalation request is rejected by policy `never` without asking. The run then reaches a terminal answer.
- **Provider refusal.** A provider error produces an explicit terminal failure with exit code 1. So does a brief submitted with no model configured; it does not wait.
- **Zero interactions.** Each run is audited from its persisted session trace: one user message (the brief), no question replies, no approvals routed to an answerer, no plan mode, no manual resume, no permission change, and a terminal outcome with stdin closed.
- **LAN-only effective agent.** Headless requests on the wire offer no web tools. An Agent created on each web-profile preset has none either.
- **Web tools follow readiness.** Outside LAN-only, the runtime offers each Agent the web tools whose backend can authenticate for its route, and only those (observed on 0.3.0-rc.2: `web_fetch` through plain HTTP needs no key; `web_search` needs the route's Web credential). The suite checks this relation for an Agent created on `standard` and on each team preset, with and without a key, rather than a fixed tool list.
- **Magpie header example.** It sends one stable `X-Magpie-Session` per session, on the main and title requests.
- **Optional account overlay.** Re-applying the opt-in groups registers the account route again.
- **Network.** Every run reaches only loopback. CI runs the whole suite inside a loopback-only network namespace (`npm run test:netns`).
- **Gate controls.** Each zero-intervention check, and the outbound-network check, is shown to fail on a synthetic violation. The runtime's stock composition, run with the same escalation script, is flagged by the audit (approval routed to an answerer) and offers `web_fetch`, so the passing results depend on the OS Optics overlays.

CI does **not** prove:

- behaviour of real vLLM, Ollama, SGLang or Magpie servers, their tool-call parsers, or their reasoning output parsing;
- compaction on real long sessions, or context limits enforced by a real server;
- anything that needs a GPU or real credentials, including the real DeepSeek and catalog endpoints;
- egress behaviour on a real air-gapped network;
- GUI rendering of the composed profiles. The first run and the Models page are checked here through composition and catalog services. The workbench plugin's Playwright suite renders the Start view on the web runtime without these overlays. In the GUI presets, `ask_user_question` and plan mode remain composed; the zero-interaction proof here covers the headless profile, and the plugin's `unattended.spec.ts` covers a brief in the web workbench with these overlays.
- the desktop profile and the `desktop` group (see [`desktop/README.md`](../desktop/README.md) for the desktop tests and the Linux smoke);
- other operating systems.

These remain product-integration checks for the release: real vLLM and Ollama reasoning, compaction, tool compatibility, and air-gapped network behaviour.
