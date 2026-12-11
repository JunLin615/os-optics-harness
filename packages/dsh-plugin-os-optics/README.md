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

**Conversation.** The chat is the shipped `conversation.content` factory, rendered with `variant: 'embedded'` for the focused Session, with exactly one composer per window. A blank Session gets the host's hero, by the same rule as the shipped embedded conversation. The hero carries the host's Session options: the workspace chip, the agent mode and, when the experimental forge bundle is enabled in a git workspace, its **New worktree** checkbox and base-branch picker. Within a Session, the factory renders once at a fixed DOM position and presentation changes only through CSS, so the composer node, the draft and the transcript stay intact. Each Session keeps its own draft through DSH's per-Session draft storage, so drafts survive focus switches too. Tasks keep running when their Session is not focused.

**Viewer pool.** Each window keeps up to four same-page Viewer iframes, keyed by validated URL; the visible one counts toward the four.

- On focus, the workbench reads the focused Session's `.os-optics/run/viewer.json`.
- It shows that URL's iframe if it is cached, without a remount, so WebGL state survives. Otherwise it probes the URL first. Only when the URL answers does it add an iframe, evicting the least recently used hidden one. A dead descriptor shows **disconnected** and leaves the pool alone.
- Hidden iframes stay laid out at full size but are invisible and inert.
- A read or probe that finishes after a focus change is discarded.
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

**Several descriptors for one cached URL.** A cached iframe is shown only for a descriptor its Viewer has not contradicted:

| Descriptor, compared with the cached entry | Result |
| --- | --- |
| Same URL, instance, pid and start time | Shown as is. |
| Names the instance the iframe announced in its last `ready` | Shown without a reload; the entry adopts this descriptor. |
| Started no later than the descriptor the entry was loaded for | Refused as `stale-descriptor`. The cached Viewer is neither shown, messaged, probed nor reloaded. |
| Newer, or no start times to compare | Treated as a restart: once the URL answers, the entry reloads. The reloading frame is not displayed and gets no messages until it announces itself. If it announces another instance, the result is `wrong-instance`: the iframe stays hidden and gets no context. The entry goes back to the descriptor that instance was confirmed for, and the Session whose descriptor names it reuses the iframe without another reload. While the same instance answers, the refuted descriptor is refused at once and never reloads the frame again. |

**Bridge rules:**

- Every inbound message must come from a pooled iframe's `contentWindow` and that entry's exact origin. It must also be a known type with valid fields, and at most 4 KiB.
- Inbound types: `os-optics.ready`, `os-optics.selection`.
  - `ready` from a hidden entry only updates that entry's liveness.
  - A `ready` naming a different `instance_id` than the descriptor is rejected, and the focused Session shows `wrong-instance` instead of that iframe.
  - A Viewer that never sends `ready` is reloaded with backoff (10 s, 20 s, 40 s, then 60 s).
  - One missed liveness probe is tolerated before the state becomes **disconnected**.
  - A selection is accepted only from the visible Viewer once it has announced itself (`not-focused`, `not-ready` otherwise).
  - If a selection carries a `context_id`, it must be the context last sent to that Viewer for the current focus (`stale-context` otherwise).
  - A Viewer is **context-aware** once its `ready` lists `capabilities: ["context"]` or once it echoes a context. From then on, a selection without `context_id` is refused (`missing-context`), because it may have been produced for an earlier Session. A reload resets this until the next `ready`.
- Outbound types: `os-optics.select`, `os-optics.insets`, `os-optics.theme` and `os-optics.context`. They go only to the visible, connected Viewer at its exact origin.

**Focus context (prototype).** On every focus change the visible Viewer receives one `os-optics.context` message, also when several Sessions share its URL:

```json
{ "type": "os-optics.context", "context_id": "ctx-7", "session_id": "session-…",
  "workspace_path": "/…/optics-repo", "workspace_name": "optics-repo",
  "working_directory": "/…/optics-repo/.agents/worktrees/dsh-…", "branch": "dsh-…" }
```

- `working_directory` is sent when it differs from the workspace.
- `branch` is sent when the runtime reports one. In 0.2.2-rc.5 that means the worktree projection of the experimental forge bundle.
- A Viewer echoes `context_id` in `os-optics.selection` and announces that it does with `capabilities: ["context"]` in `os-optics.ready`.
- The payload, the echo and the capability are a fixture-level proposal; the production shape is still to be agreed under kit#143. A Viewer without the capability still works, but until it echoes a context, a bare selection that arrives after a focus change on a shared URL cannot be told apart from a current one.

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
npm run test:unit      # node --test: endpoint, protocol, layout, Viewer pool, unattended audit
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
| `unattended.spec.ts` | One brief is submitted through the one composer and reaches a terminal answer with zero further human input: one turn, ended `completed`, no child Session. A harmless tool (`todo_write`) runs and succeeds. The verdict is the audit below, over the Session trace, `session/state`, `session/wait`, the projections, the mock request log and the page's trusted input events. |
| `negative-control.spec.ts` | The audit flags each of these against the real runtime: a blocking question and an approval, even when every dialog is hidden by CSS; a question asked from code (PTC `run_code`); a question asked inside a workflow child Session, which a root-only scan misses; a `/permission` change during a run that still completes; a run that has not ended and then a cancelled one; a model failure (`error`) followed by a manual retry; a truncated answer (`max-tokens`). |
| `capability-error.spec.ts` | A missing capability ends as an explicit `UNKNOWN_TOOL` tool error and a terminal answer. There is no approval and no escalation. |
| `presentation.spec.ts` | Covers the manual controls, kept apart from the unattended run: the three modes, drag and resize, one composer node and its draft across changes and a reload, Session binding across a reload, and the `applyUiLayout` fixture (`test/fixtures/ui-layout/requests.json`). |
| `viewer.spec.ts` | Iframe constraints; the bridge in both directions; forged messages from the Viewer origin rejected by source; no popup or top navigation; disconnected state and recovery on the same port; a new port for every host form; refused and missing endpoints. |
| `multi-session.spec.ts` | Covers several Sessions, switched only through the host's session rows and **New session in** buttons. The scenarios are listed below the table. |

The `multi-session.spec.ts` scenarios:

- **Overlap.** Overlapping delayed tasks run in two workspaces, each with its own Viewer on an OS-assigned port. Each task keeps running while unfocused. The visible Viewer follows focus, and returning to a Viewer shows the same iframe element with no reload. A draft survives focus and layout changes. A reply the hidden Viewer sends late is refused, and so are replies built for its earlier context once it is visible again.
- **Branches.** Two Sessions of one git workspace run overlapping tasks. Both are created with **New session in optics-repo**; the second ticks the forge **New worktree** checkbox, shown inside the workbench, before its brief. Focus moves between them through their session rows while both run; neither is interrupted. They share one Viewer: the same iframe, a context naming the branch, and late replies built for the other Session's context are refused. The main checkout's HEAD and every existing ref stay as they were; the only new ref is the Session's own `dsh-…` branch.
- **Eviction.** A fifth Viewer evicts the least recently used hidden one.
- **Two tabs.** Focus, Viewer and presentation stay independent in two tabs.
- **Descriptors.** A stale, mismatched or dead descriptor never shows the wrong Viewer and never evicts a cached one. A descriptor without start times that names another instance reloads the live Viewer once; after that its Session is refused without further reloads.

### The unattended audit

`test/support/unattended-audit.ts` is pure and unit-tested with synthetic traces (`test/unit/unattended-audit.test.ts`). It scans the root Session trace and, recursively, every child Session's trace (by its header's `parentSession`; a fork child only after its inherited prefix). Any of these fails the run:

- **Input.** More or fewer than the one brief in the root. A further user message into a child, or a steer. A `retry`, `user-question-reply`, `user-approval`, `plan-mode` or `model-selection` message. Any `command/run`, action-card decision, `approval/asked` or `approval/decided`.
- **Questions.** `ask_user_question` or `exit_plan_mode` as a `tool/call` or as a code-dispatched sub-call (`tool/ptc-dispatch-start`, `tool/ptc-dispatch`). A tool call or sub-call that never settled. Plan mode becoming active. A goal paused, resumed or blocked.
- **Policy.** `permission/preset`, `sandbox/mode`, `approval/policy` or `model/selection` written after the first turn started.
- **Resume.** In the root Session, `session/end-seed` or a `request/header` with reason `resume` after the first turn started. In a child, the runtime writes these itself (a fork seed, or a message from its parent), so they are not counted; a person reaching a child shows up as a further user message.
- **Unfinished work.** A background job (`job/registered`) that never settled, or a non-empty `queue` in `session/state` or `session/wait`.
- **Terminal outcome.** A turn without `turn/end`. A `turn/end` that is not `completed`: `error` and `max-tokens` are failed, `aborted`, `blocked` and `interrupted` are interrupted, and any other kind is unknown.
- **Live state.** `pendingInput` not empty, `running` not false, `session/wait` not `idle`, an active plan or question projection, or an offered continuation. Also anything the workbench saw pending, any trusted input after submission, or a second page.

An approval request fails even when the policy rejected it without asking. That makes this check stricter than Track 1's audit under its `approval: never` overlay.

## Known limits

**No Desktop coverage.** DSH Desktop is not tested: 0.2.2-rc.5 has no Linux Desktop build, and the upstream packaging documents Linux as unsupported. Source reading shows that Desktop serves the app from `dsh-app://app/` without a CSP, so the Viewer CSP must allow `dsh-app:` as a frame ancestor. Per-window behaviour is tested with two browser tabs, not two Desktop windows.

**Branch Sessions need the forge bundle.** Core 0.2.2-rc.5 has no branch concept. `@deepseek-ai/dsh-experimental-forge-bundle` is installed with the runtime but disabled by default. It provides:

- the worktree service;
- the **New worktree** option in the hero (`conversation.hero.options`);
- the `forgeWorktree` projection that names the branch.

On the first prompt of a Session with the option ticked, it runs `git worktree add -b dsh-<id>` from the chosen base into `<repo>/.agents/worktrees/<branch>`. It then moves the Session's working directory there. It never switches the main checkout, and the new branch is the only ref it creates. It needs a git checkout with at least one commit, and the option is hidden otherwise.

The multi-session test enables the bundle once at setup through the plugin manager's `setBundleEnabled` Remote, which applies at once. After that, every Session is created and focused through the host UI. The workbench reads the branch from `forgeWorktree` and the worktree from the `workingDirectory` projection. Without the bundle, two worktrees registered as separate workspaces still get distinct workspace paths, but no branch name.

**The focused blank Session is reused.** The host reuses a blank Session for **New session in \<workspace\>** when the focused Session is already that workspace's blank, and its row likewise re-opens the focused Session. Both reset the main panel without changing the Session. The workbench then leaves that reset alone, so the host's conversation view shows; the **OS Optics** entry returns to the workbench.

**The pool is lost when the panel closes.** The pool lives in the workbench panel. If the user leaves the workbench for another main panel, its iframes are released, and re-opening the panel loads them again.

**Chromium rejects `[::1]` in `frame-ancestors`.** The source expression `http://[::1]:*` is reported as unsupported. A Viewer embedded by a DSH page served from `[::1]` therefore needs another way to authorise that ancestor. This is a finding for kit#143. The test stub keeps the kit#143 list, and the DSH page here is served from `127.0.0.1`.

**Product identity outside the workbench.** The browser title, the sidebar brand and the agent's system prompt still say DeepSeek Harness. Those belong to the launcher and composition work, not this plugin.
