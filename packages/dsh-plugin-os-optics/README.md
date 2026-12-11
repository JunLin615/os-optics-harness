# OS Optics workbench plugin for DSH

`@os-optics/dsh-plugin-os-optics` is the browser-side OS Optics workbench. It puts the loopback OS Optics Viewer beside the real DSH conversation and offers three chat presentations: docked, floating and minimized.

This is Part 1 of [harness#1](https://github.com/JunLin615/os-optics-harness/issues/1), a prototype. The following are separate follow-up work:

- the production release and installer;
- the real Kit Viewer;
- the design tree;
- event tailing and writing;
- following `ui.layout` events.

The plugin targets exactly `@deepseek-ai/dsh` **0.2.2-rc.5**, set by `engines.dsh`. The runtime refuses to install it on any other version.

## What it adds

**Panels.** It adds an **OS Optics** root `main` panel, keyed `os-optics`, and the matching `sidebar.panellist` entry. On page load it opens that panel once, but only if no panel is open yet.

**Session binding.** The panel declares one `session-maybe` child slot, `osOptics.workbench.session`. That slot inherits the current main Session, so the workbench always shows the Session the runtime considers current. The plugin creates no Session of its own.

**Conversation.** The chat is the shipped `conversation.content` factory, rendered with `variant: 'embedded'`, as a real conversation occurrence. There is exactly one composer. The factory renders once, at a fixed DOM position, and the presentation changes only through CSS. That keeps the composer node, the draft and the Session intact across every change.

**Viewer.**

- The Viewer is a same-page iframe with `sandbox="allow-scripts allow-same-origin"`, `referrerpolicy="no-referrer"` and an empty `allow` list.
- The iframe gets no popups, no top navigation and no extra features.
- No server-side code is added. The endpoint file is read through the runtime's existing `workspace-files` Remote.

## Presentations

| Mode | Behaviour |
| --- | --- |
| `docked` | A resizable left column, adjusted by pointer drag or arrow keys. The Viewer always keeps at least 240 px and resizes with the column. |
| `floating` | A card positioned inside the panel. Drag the header to move it and the corner to resize it; it is clamped to the panel. The Viewer gets the whole stage. |
| `minimized` | A compact pill showing OS Optics run status (ready, running, needs input, finished, failed). **Restore** returns to the previous presentation. |

The presentation and geometry persist in `localStorage` (`osOptics.workbench.layout`). The draft persists through DSH's own per-Session draft storage.

## Viewer endpoint (`.os-optics/run/viewer.json`)

The endpoint file is shaped after [kit#143](https://github.com/JunLin615/os-optics-kit/issues/143). It is read from the bound Session's workspace and polled once per second.

**Accepted URLs:**

- Only `http://` with `127.0.0.1`, `localhost` or `[::1]`.
- The port must be explicit.
- No credentials.
- The check runs on the raw text, so normalised disguises such as `127.1` or `0x7f000001` are refused.

**Refused:**

- `embed: false`;
- non-JSON content;
- files over 16 KiB.

**States:** `no-session`, `no-endpoint`, `refused`, `connecting`, `connected`, `disconnected`.

- A failed liveness probe while connected shows **disconnected**.
- When the Viewer answers again, the iframe reloads.
- A new URL, pid, instance id or start time in `viewer.json` also reloads the iframe.

**Bridge rules:**

- Every inbound message must come from the current iframe's `contentWindow` and from the endpoint's exact origin. It must also be one of the known types, with valid fields, and at most 4 KiB.
- Inbound types: `os-optics.ready`, `os-optics.selection`.
- Outbound types: `os-optics.select`, `os-optics.insets`, `os-optics.theme`. They are posted only to the endpoint origin.

## Programmatic surface

`globalThis.__OS_OPTICS_WORKBENCH__` is a frozen object with these members:

| Member | Purpose |
| --- | --- |
| `applyUiLayout({ chat_mode })` | Applies `docked`, `floating` or `minimized`. Any other field or value is refused with a reason and is never followed. |
| `layout()` | The current presentation state. |
| `viewer()` | The current Viewer connection snapshot. |
| `selectNode(id)` | Sends `os-optics.select`. |
| `observedInteractions()` | Evidence only: every pending approval or question seen in any Session. The workbench never answers one. |
| `runStatusHistory()` | Evidence only: the run statuses the workbench displayed. |

## Develop and test

The tools are Node 24 and npm. The package lockfile is self-contained.

```sh
cd packages/dsh-plugin-os-optics
npm ci
npm run build          # lib/index.js (Host stub) + lib/client.js (browser bundle)
npm run typecheck
npm run test:unit      # node --test: endpoint, protocol, layout, connection state machine
npm run test:smoke     # re-checks the pinned DSH facts the plugin relies on
npx playwright install chromium
npm run test:e2e       # real `dsh web` 0.2.2-rc.5 + mock model + Viewer stub, in Chromium
```

### End-to-end tests

Each `test:e2e` file packs the plugin and starts its own isolated runtime, described in [`test/harness/README.md`](test/harness/README.md). Each runtime has:

- a fresh `DSH_HOME`;
- the plugin installed with `dsh plugin --profile web add`;
- a deterministic mock model and a loopback Viewer stub, both on OS-assigned ports.

Only local mock credentials are used.

| Spec | Proves |
| --- | --- |
| `unattended.spec.ts` | One brief is submitted through the one composer and reaches a terminal answer with zero further human input. A harmless tool (`todo_write`) runs and succeeds. The verdict uses the Session trace, `session/state`, `session/wait`, the mock request log and the page's trusted input events. |
| `negative-control.spec.ts` | Blocking question and approval scenarios are flagged by the same check, even when every dialog is hidden by CSS. |
| `capability-error.spec.ts` | A missing capability ends as an explicit `UNKNOWN_TOOL` tool error and a terminal answer. There is no approval and no escalation. |
| `presentation.spec.ts` | Covers the manual controls, kept apart from the unattended run: the three modes, drag and resize, one composer node and its draft across changes and a reload, Session binding across a reload, and the `applyUiLayout` fixture (`test/fixtures/ui-layout/requests.json`). |
| `viewer.spec.ts` | Iframe constraints; the bridge in both directions; forged messages from the Viewer origin rejected by source; no popup or top navigation; disconnected state and recovery on the same port; a new port for every host form; refused and missing endpoints. |

## Known limits

**No Desktop coverage.** DSH Desktop is not tested: 0.2.2-rc.5 has no Linux Desktop build, and the upstream packaging documents Linux as unsupported. Source reading shows that Desktop serves the app from `dsh-app://app/` without a CSP, so the Viewer CSP must allow `dsh-app:` as a frame ancestor.

**Chromium rejects `[::1]` in `frame-ancestors`.** The source expression `http://[::1]:*` is reported as unsupported. A Viewer embedded by a DSH page served from `[::1]` therefore needs another way to authorise that ancestor. This is a finding for kit#143. The test stub keeps the kit#143 list, and the DSH page here is served from `127.0.0.1`.

**Product identity outside the workbench.** The browser title, the sidebar brand and the agent's system prompt still say DeepSeek Harness. Those belong to the launcher and composition work, not this plugin.
