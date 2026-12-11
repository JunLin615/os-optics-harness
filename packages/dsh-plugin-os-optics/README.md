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

**Session binding.** The panel declares one `session-maybe` child slot, `osOptics.workbench.session`. That slot inherits the host's focused main Session, so the workbench shows whichever Session the user picked with the host's own session controls: session rows, **New session**, or **New session in \<workspace\>**. The plugin creates no Session and has no session switcher of its own.

**Following host navigation.** Host navigation resets the main panel to the plain conversation. When that reset follows a change of the main Session in the same task, the workbench re-selects itself in the same notification. So it stays open and mounted, and its cached Viewers survive. Closing the panel without changing Session is left alone.

**Conversation.** The chat is the shipped `conversation.content` factory, rendered with `variant: 'embedded'` for the focused Session, with exactly one composer per window. Within a Session, the factory renders once at a fixed DOM position and presentation changes only through CSS, so the composer node, the draft and the transcript stay intact. Each Session keeps its own draft through DSH's per-Session draft storage, so drafts survive focus switches too. Tasks keep running when their Session is not focused.

**Viewer pool.** Each window keeps up to four same-page Viewer iframes, keyed by validated URL; the visible one counts toward the four.

- On focus, the workbench reads the focused Session's `.os-optics/run/viewer.json`.
- It shows that URL's iframe if it is cached, without a remount, so WebGL state survives. Otherwise it adds one, evicting the least recently used hidden iframe.
- Hidden iframes stay laid out at full size but are invisible and inert.
- A read that finishes after a focus change is discarded.
- Each iframe has `sandbox="allow-scripts allow-same-origin"`, `referrerpolicy="no-referrer"` and an empty `allow` list, so there are no popups, no top navigation and no extra features.
- Each iframe is also `credentialless`. Every `127.0.0.1` port is same-site with the DSH page and shares its host-only cookies, so without this the DSH session cookie would be sent to whatever listens on the port `viewer.json` names.
- No server-side code is added. The descriptor is read through the runtime's existing `workspace-files` Remote, which resolves paths from the Session's workspace.

**Per-window state.** Focus, the visible Viewer and the presentation are local to each open browser tab. Presentation persists per tab in `sessionStorage`; `localStorage` only seeds a new tab. The focused Session after a *reload* is the host's choice: DSH restores the last Session focused in any tab.

## Presentations

| Mode | Behaviour |
| --- | --- |
| `docked` | A resizable left column, adjusted by pointer drag or arrow keys. The Viewer always keeps at least 240 px and resizes with the column. |
| `floating` | A card positioned inside the panel. Drag the header to move it and the corner to resize it; it is clamped to the panel. The Viewer gets the whole stage. |
| `minimized` | A compact pill showing OS Optics run status (ready, running, needs input, finished, failed). **Restore** returns to the previous presentation. |

The presentation and geometry persist in `localStorage` (`osOptics.workbench.layout`). The draft persists through DSH's own per-Session draft storage.

## Viewer endpoint (`.os-optics/run/viewer.json`)

The endpoint file is shaped after [kit#143](https://github.com/JunLin615/os-optics-kit/issues/143). The focused Session's file is polled once per second.

**Accepted URLs:**

- Only `http://` with `127.0.0.1`, `localhost` or `[::1]`.
- The port must be explicit.
- No credentials.
- The check runs on the raw text, so normalised disguises such as `127.1` or `0x7f000001` are refused.

**Refused:**

- `embed: false`;
- non-JSON content;
- files over 16 KiB.

**States** for the focused Session: `no-session`, `no-endpoint`, `refused`, `connecting`, `connected`, `disconnected`.

- Only the visible Viewer is probed.
- A failed probe while connected shows **disconnected**, and the iframe reloads once the Viewer answers again.
- A new URL switches to that URL's pool entry.
- A new pid, instance id or start time for the same URL reloads that entry.

**Bridge rules:**

- Every inbound message must come from a pooled iframe's `contentWindow` and that entry's exact origin. It must also be a known type with valid fields, and at most 4 KiB.
- Inbound types: `os-optics.ready`, `os-optics.selection`.
  - `ready` from a hidden entry only updates that entry's liveness.
  - A `ready` naming a different `instance_id` than the descriptor is rejected.
  - A Viewer that never sends `ready` is reloaded with backoff (10 s, 20 s, 40 s, then 60 s).
  - One missed liveness probe is tolerated before the state becomes **disconnected**.
  - A selection is accepted only from the visible Viewer. If it carries a `context_id`, that id must be the current one.
- Outbound types: `os-optics.select`, `os-optics.insets`, `os-optics.theme` and `os-optics.context`. They go only to the visible, connected Viewer at its exact origin.

**Focus context (prototype).** On every focus change the visible Viewer receives one `os-optics.context` message, also when several Sessions share its URL:

```json
{ "type": "os-optics.context", "context_id": "ctx-7", "session_id": "session-…",
  "workspace_path": "/…/optics-repo", "workspace_name": "optics-repo",
  "working_directory": "/…/optics-repo/.agents/worktrees/dsh-…", "branch": "dsh-…" }
```

- `working_directory` is sent when it differs from the workspace.
- `branch` is sent when the runtime reports one. In 0.2.2-rc.5 that means the worktree projection of the experimental forge bundle.
- A Viewer echoes `context_id` in `os-optics.selection`.
- This payload is a fixture-level proposal; the production shape is still to be agreed under kit#143.

## Programmatic surface

`globalThis.__OS_OPTICS_WORKBENCH__` is a frozen object with these members:

| Member | Purpose |
| --- | --- |
| `applyUiLayout({ chat_mode })` | Applies `docked`, `floating` or `minimized`. Any other field or value is refused with a reason and is never followed. |
| `layout()` | The current presentation state. |
| `viewer()` | Viewer state for the focused Session, the visible entry, the pool, evictions and diagnostic counters. |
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
| `multi-session.spec.ts` | Covers several Sessions, switched only through the host's session rows and **New session in** buttons. The scenarios are listed below the table. |

The `multi-session.spec.ts` scenarios:

- **Overlap.** Overlapping delayed tasks run in two workspaces, each with its own Viewer on an OS-assigned port. Each task keeps running while unfocused. The visible Viewer follows focus, and returning to a Viewer shows the same iframe element with no reload. A draft survives focus and layout changes.
- **Shared Viewer.** Two branches of one git workspace share one Viewer: the main checkout and a forge worktree branch. The iframe is reused and the context changes, naming the branch.
- **Eviction.** A fifth Viewer evicts the least recently used hidden one.
- **Two tabs.** Focus, Viewer and presentation stay independent in two tabs.

## Known limits

**No Desktop coverage.** DSH Desktop is not tested: 0.2.2-rc.5 has no Linux Desktop build, and the upstream packaging documents Linux as unsupported. Source reading shows that Desktop serves the app from `dsh-app://app/` without a CSP, so the Viewer CSP must allow `dsh-app:` as a frame ancestor. Per-window behaviour is tested with two browser tabs, not two Desktop windows.

**Branch identity needs the forge bundle.** Core 0.2.2-rc.5 has no branch concept. Branch names come from the experimental forge bundle's worktree projection; the multi-session test enables that bundle at runtime. Without it, two worktrees registered as separate workspaces still get distinct workspace paths, but no branch name.

**The pool is lost when the panel closes.** The pool lives in the workbench panel. If the user leaves the workbench for another main panel, its iframes are released, and re-opening the panel loads them again.

**Chromium rejects `[::1]` in `frame-ancestors`.** The source expression `http://[::1]:*` is reported as unsupported. A Viewer embedded by a DSH page served from `[::1]` therefore needs another way to authorise that ancestor. This is a finding for kit#143. The test stub keeps the kit#143 list, and the DSH page here is served from `127.0.0.1`.

**Product identity outside the workbench.** The browser title, the sidebar brand and the agent's system prompt still say DeepSeek Harness. Those belong to the launcher and composition work, not this plugin.
