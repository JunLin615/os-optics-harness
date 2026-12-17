# OS Optics v1 development brief
## Product and delivery contract

> **Note (2026-12-16): zero human inputs applies to Autonomous runs only.** This supersedes the scope of these
> statements in this section, which stay below as the owner wrote them: "one submitted optical design brief is the
> final user action before delivery" and "The run from submission to delivery must require zero human inputs" with its
> test list and "Any blocking interaction fails acceptance". They hold for a run in the **Autonomous** design mode,
> not for every run. The current rule: guided or interactive methods may ask the user; Autonomous runs must not block.
> OS Optics has two design modes (`packages/dsh-plugin-os-optics/src/design-mode.ts`), chosen in the workbench header
> or with `os-optics-kit mode set`; `OS_OPTICS_DESIGN_MODE` in the Host environment overrides both for every session.
>
> - **Autonomous** (自主设计, the default): the agent leads the design and new sessions start on the `os-optics-lead`
>   preset. Nobody is expected to answer: while this mode is in force the plugin denies the blocking question tool
>   (`ask_user_question`) to every agent, helpers and nested calls included, and the agent decides, records its
>   assumptions and continues (`src/autonomy-guard.ts`). The zero-human-input acceptance and its tests apply here.
> - **User-Directed** (用户主导): the agent follows the user, starts no team on its own and asks when a choice is the
>   user's; the guard is off and the question tool is available.
>
> A guided or interactive method means the User-Directed mode. The guard decides by the mode in force alone: in
> Autonomous the question tool stays refused even when the brief asks to be consulted, so the user switches the mode
> (workbench header, or `os-optics-kit mode set user-directed` when `OS_OPTICS_DESIGN_MODE` does not pin it), and the
> agent meanwhile tells them so and continues without waiting.
>
> In both modes the user may send instructions at any time and an explicit user decision wins, and the capability
> boundary holds: an unavailable capability ends in a recoverable tool error or a terminal result. The rest of this
> brief stands as written; the zero-interaction acceptance in Track 1 item 4, Track 2 item 6, the track
> acceptance texts and the release-level proof is the Autonomous requirement.

The v1 customer deliverable is **OS Optics**, a standalone optical design agent. Its name, icon, launch and removal entry points, window or page title, onboarding, settings and release materials identify it as OS Optics. The distribution owns its pinned runtime and starts from its own launcher on a machine without DSH. DSH and the workbench plugin are bundled implementation dependencies.

The installer and launcher belong to [os-optics-agent#1](https://github.com/JunLin615/os-optics-agent/issues/1). They provide OS Optics app identity and private runtime, credentials, configuration, plugin state, sessions, workspace defaults and local ports. Set runtime home variables for the OS Optics process and keep its writable paths and listener lifecycle independent of any existing DSH installation. Release acceptance includes running both products side by side and checking that OS Optics installation, restart, upgrade and removal leave DSH usable with its original state.

> Scope (2026-12-16): this paragraph and the next apply to Autonomous runs; see the note at the top.

After model access is configured or provisioned once, **one submitted optical design brief is the final user action before delivery**. The agent resolves ordinary engineering choices, including starting prescription, method and candidate selection. It states reasonable assumptions, uses the workspace and optical capabilities granted by the product, evaluates the outcome and delivers the project, metrics and evidence. When the brief is infeasible or a required capability is unavailable, it preserves available evidence and returns a terminal outcome with the unmet requirements or blocker.

The run from submission to delivery must require zero human inputs. Test for follow-up questions, forms, plan reviews, option selection, approval and permission requests, manual tool launches and manual resume. Any blocking interaction fails acceptance, even if the UI hides it. An unavailable capability produces a recoverable tool error within the granted scope or a terminal result. The product enforces its capability boundary throughout the run.

## Start both tracks now

Run the two tracks concurrently in `os-optics-harness` against `@deepseek-ai/dsh` **`0.2.2-rc.5`**. Each track has its own fixtures, tests and focused PR. Both can be implemented, reviewed and merged while [kit#137](https://github.com/JunLin615/os-optics-kit/issues/137) is in progress. The mock model and loopback viewer fixtures are independent of Kit's design-tree store. Product packaging, the real Viewer and design-tree integration have their own release gates.

> **Note (2026-12-15).** This supersedes only the version in the line above: the runtime version is not fixed for the project. The owner's direction of 2026-12-15 is that the pinned version moves as the project advances. The single source is the exact `@deepseek-ai/dsh` dependency in [`dsh/package.json`](../dsh/package.json) (moved to `0.3.0-rc.2` on 2026-12-15); every other pin is checked against it (`scripts/check-runtime-pins.mjs`), and [`dsh/README.md`](../dsh/README.md#changing-the-pinned-runtime) describes how to move it. `0.2.2-rc.5` remains the runtime OS Optics 1.0.0 shipped with. The rest of this brief stands as written.

## Track 1. Existing model access and LAN integration

[os-optics-harness#2](https://github.com/JunLin615/os-optics-harness/issues/2)

1. Reuse the pinned runtime's provider settings, credential storage, catalog and default-model selection in OS Optics settings. Support the existing third-party API-key flow and custom endpoints for customer gateways, on-device models and LAN deployments. A customer can finish setup without an OS Optics or DeepSeek account. Keep provider API-key access available, including DeepSeek API-key access. Omit DeepSeek account sign-in from default onboarding. Treat any retained sign-in as an explicitly optional provider feature.
2. Provide reproducible examples for configuring vLLM and Ollama through the existing custom provider path. Document the endpoint, model ID, optional credential or required dummy token, context and output limits, and endpoint-specific tool and reasoning compatibility. Use stable provider IDs for multiple endpoints or keys. Keep vision capability model-specific. If an optional Qwen3-VL subagent example is included, use a dedicated route for text-only parent models and return text findings. Document other compatible endpoints, including SGLang or external Magpie, where the existing configuration path supports them. Set `contextWindow` and `maxTokens` explicitly for custom examples and use the compatibility fields appropriate to each endpoint.
3. Supply a versioned runtime composition or patch only for OS Optics defaults and deployment gaps. Keep built-in provider configuration authoritative. Use the product launcher to set telemetry and isolated runtime environment defaults. For a LAN-only deployment, use configured local or LAN routes, turn off search and fetch in the effective agent composition, and document outbound network verification and offline installation behavior. Customers use the existing model settings. Cloud and LAN profiles are optional deployment presets. Keep external Magpie documentation-only and retain its per-conversation session requirements when applicable. Document the external gateway's `/api/hello` check, default loopback port `3425`, and a stable `X-Magpie-Session` for each conversation where required by the gateway.
4. Run CI against the pinned runtime in a clean, OS Optics-owned test home. Load the actual composition and a deterministic loopback OpenAI-compatible fixture. Verify built-in catalog availability, custom route loading, model capacity metadata, the output limit on the wire, and a full streamed tool round trip. The scripted model requests a permitted tool, receives its result, and returns a terminal answer after one submitted brief. An additional fixture attempts a capability outside the configured scope and completes with an explicit error or terminal failure. Inspect the session trace for zero blocking interactions and verify that the effective LAN-only agent exposes neither search nor fetch.

### Track acceptance

> Scope (2026-12-16): the zero-interaction requirement below applies to Autonomous runs; see the note at the top.

built-in and custom provider setup work through the reused implementation, the fixture completes without a GPU or live credentials, and the trace contains zero required user interactions after submission. Record real vLLM and Ollama reasoning, compaction, tool compatibility and air-gapped network checks as product integration verification.

## Track 2. OS Optics workbench and floating conversation prototype

[os-optics-harness#1, Part 1](https://github.com/JunLin615/os-optics-harness/issues/1)

> Superseded (2026-12-17): item 1's separate root main panel and `sidebar.panellist` row were replaced. The workbench now registers as the Conversation seat (the `main` slot's reserved `conversation` key, below the runtime's conversation panel), so every host navigation that shows a Session lands in it and there is no OS Optics panel row; see the plugin README, "Panels" and "Following host navigation". The rest of item 1 stands.

1. Package an internal browser-side Cordis plugin. Register an OS Optics root main panel through `main` and `sidebar.panellist`. Mount the focused main session using the embedded `conversation.content` factory in a `session-maybe` child. Reuse the host's session controls so users can create and switch among independently running tasks in different workspaces or on different branches of the same workspace. Show one real composer for the focused session per window. Preserve each session's own conversation state and draft across session switches and all three presentation modes. Use the pinned runtime's existing slots and keep the browser shell free of server-side implementation.
2. Add manually selectable `docked`, `floating` and `minimized` modes. Docking reserves a resizable left column and lets the iframe resize. Floating uses a draggable, resizable card positioned inside the panel. Minimizing shows compact run status. The operator can inspect progress or change presentation at any time, and the task progresses without those actions. Use OS Optics product identity throughout the prototype surface. Leave optical rendering in the Viewer.
3. Follow the focused session in each browser tab or Desktop window. On session focus, resolve that session's workspace and read its `.os-optics/run/viewer.json` descriptor from [kit#143](https://github.com/JunLin615/os-optics-kit/issues/143). Use loopback stubs bound explicitly to `127.0.0.1:0` and publish the actual OS-assigned port per workspace in the prototype. Switch to the validated URL when it changes. When sessions share the same Viewer URL, reuse its iframe and send the focused session's available workspace or branch context through the Viewer bridge. Exercise a fixture message for any focus payload that still needs agreement for the production bridge. Accept canonical `http://127.0.0.1:<port>/` descriptors for the v1 prototype, reject other host spellings before probing, and keep both the liveness probe and iframe inside the approved origin through redirects. Check iframe sandboxing and exact message source/origin, and ignore stale reads and messages after a focus change. Show a disconnected state and recover when the focused Viewer's endpoint is available again. Try the fixture in the pinned Web and Desktop runtimes early, especially Desktop framing.
4. Keep a small per-window LRU pool of Viewer iframes keyed by validated URL, with a maximum of four including the visible iframe. Switch visibility without remounting a cached Viewer so its WebGL state survives. Evict the least recently used inactive iframe when the pool is full. Keep the focused session, its visible Viewer and presentation state local to each browser tab or Desktop window. Only the focused iframe handles active Viewer selection and context updates.
5. Add a small `applyUiLayout({ chat_mode })` entry point and exercise it with a fixture. Keep manual controls and visual state independent of event ingestion. The follow-up under [harness#1](https://github.com/JunLin615/os-optics-harness/issues/1) owns incremental tailing and production event integration after the event envelope and writer are agreed. It uses the real Viewer interface from kit#143 and the design-tree fixture from kit#137.
6. In the prototype, submit one brief to a real session backed by a scripted model and a harmless tool. Observe a terminal result without answering, approving, granting access, choosing a path or changing layout. Verify from the runtime trace that the result did not depend on a blocked or hidden interaction. In a separate scenario, start overlapping mock tasks on two workspaces and switch between sessions, including two branches of a shared workspace. Confirm that each running task continues while unfocused, one composer appears for the active session, drafts survive focus and layout changes, and the correct Viewer follows focus. Verify distinct workspace URLs and same-URL context updates, iframe identity on return, eviction at the configured cap, and independent focus/layout in two browser tabs or Desktop windows. Verify no popup.

### Part 2. Viewer integration (B1)

Status: implemented in the workbench plugin against the Kit Viewer of kit#143 (`view --embed`, kit PR #162) and the Kit's `node layout` writer. The plugin README holds the detailed contract.

1. **Descriptor.** Accept the Kit's `os-optics-kit.viewer-endpoint` v1 descriptor only in its canonical form, `url` exactly `http://127.0.0.1:<port>/` with matching `origin`, `host` and `port`, plus `instance_id` and the per-instance `secret`. The schema-less fixture form keeps the same authority rules for the boundary tests. The secret stays in an opaque credential: never in a URL, a log, a message, the DOM or the programmatic API.
2. **Identity handshake.** For every Viewer document load and every focus epoch, post a challenge with a 32-byte random nonce to the exact Viewer origin. Accept one proof, `HMAC-SHA-256(secret, JSON ["os-optics.viewer-auth.v1", nonce, instance_id, origin])` checked with `crypto.subtle.verify`, within 5 s, for the active descriptor's instance and the same frame load. Keep the frame hidden and send no workspace data until then. Check receiver, source window, exact origin (`"null"` is unauthenticated), version and instance on every message. Clear authentication on navigation, iframe replacement, descriptor or instance change, reload and Viewer loss.
3. **Selection sync.** After the proof, send `os-optics.select` with the focused Session's branch and working directory, and reflect the Viewer's `os-optics.selection`.
4. **`ui.layout`.** Tail `.os-optics/events.jsonl` read-only: the last 64 KiB on attach, then byte offsets, reset on shrink, replacement or rotation, 4 KiB line cap, enum values only, plain-text reason. Honour `ttl_s` (default 600 s, source default `agent`) and restore the previous mode at expiry. Coalesce within 400 ms, keep transitions 1.5 s apart, respect reduced motion. A manual choice pins the presentation until **Follow agent** or a reload.
5. **Limits.** IPv6 DSH parents (`[::1]`) are unsupported because Chromium rejects them in `frame-ancestors` (harness#15). The Viewer pool still lives in the workbench panel (harness#12). The design-tree page's selection reaches the workbench once the Kit tree page dispatches it (kit#161, kit#137).

### Track acceptance

> Scope (2026-12-16): the unattended-run requirement below applies to Autonomous runs; see the note at the top.

The real conversation and loopback Viewer follow the focused session, and independently running sessions preserve their drafts as the user switches focus. Returning to a cached Viewer preserves its iframe within the window's pool. The unattended scripted run reaches a terminal outcome after one submission with zero further user actions. Prototype tests use no Kit design tree or production event writer. The later release test uses the actual optical tools and Viewer.

## Release-level proof

> Scope (2026-12-16): the zero post-submission actions below apply to Autonomous runs; see the note at the top.

In the installed OS Optics app, with an existing DSH installation running, configure or provision a supported model and submit one realistic optical brief, such as the beam-expander case in [os-optics-agent#2](https://github.com/JunLin615/os-optics-agent/issues/2). Leave the session unattended. Verify a final editable Project, evaluated metrics and evidence with the pinned engine and catalog. Also run an infeasible or blocked case and require an explicit terminal outcome with available evidence. Assert zero post-submission operator actions in both cases, and check that the separate DSH installation retains its configuration, credentials, sessions and plugin state. Use the launcher proxy bypass and verify direct IPv4 loopback traffic with a test proxy configured. The production Viewer must pass the nonce/HMAC identity checks in kit#143 before its frame becomes interactive.
