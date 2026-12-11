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
- It shows that URL's iframe if it is cached, without a remount, so WebGL state survives. Otherwise it probes the URL first. Only when the URL answers from its own origin does it add an iframe, evicting the least recently used hidden one. A dead descriptor shows **disconnected** and leaves the pool alone. A URL that redirects out of its origin is refused as `redirect`; the redirect is not followed.
- Hidden iframes stay laid out at full size but are invisible and inert.
- A read or probe that finishes after a focus change is discarded.
- Each Viewer iframe sits inside its own destination boundary (next section). Both the boundary iframe and the Viewer iframe have `sandbox="allow-scripts allow-same-origin"`, `referrerpolicy="no-referrer"` and an empty `allow` list, so there are no popups, no top navigation and no extra features.
- Both are also `credentialless`. Every `127.0.0.1` port is same-site with the DSH page and shares its host-only cookies, so without this the DSH session cookie would be sent to whatever listens on the port `viewer.json` names.
- No server-side code is added. The descriptor is read through the runtime's existing `workspace-files` Remote, which resolves paths from the Session's workspace.

**Destination boundary.** The browser keeps the embedded Viewer and the liveness probe on the approved Viewer origin. Verified on DSH Web 0.2.2-rc.5 in Playwright Chromium (`boundary.spec.ts`); not run on DSH Desktop.

- **Frame.** Each pooled entry is a `srcdoc` boundary iframe. It has the DSH page's origin, which the Viewer, being cross-origin, cannot script. Its Content-Security-Policy is `default-src 'none'; frame-src <Viewer origin>; script-src 'nonce-…'`. The workbench attaches a `securitypolicyviolation` listener and a message listener to it, then adds the Viewer iframe inside it.
  - Chromium checks `frame-src` on every navigation of the Viewer iframe: the initial load, each server redirect hop, and navigations the Viewer starts itself (location, meta refresh, links, `data:` URLs).
  - A destination outside the exact origin (scheme, host and port) is blocked before its request is sent. The iframe gets the browser's error page.
  - The workbench shows **refused** `navigation-blocked` and does not reload that entry for the same descriptor. A newer descriptor (a Viewer restart) reloads it.
- **Probe.** The probe fetches the URL (`no-cors`, `credentials: 'omit'`) from a hidden, script-less `srcdoc` document whose policy is `connect-src <Viewer origin>`.
  - A redirect out of the origin is blocked before the next request and reported as `redirect`. The pool is untouched, so nothing is added, evicted or reloaded.
  - A visible Viewer whose URL starts redirecting is hidden, without a reload, until the URL answers from its own origin again.
- **Bridge.** The Viewer's parent is now the boundary document, so it still sees messages from `window.parent` at `location.ancestorOrigins[0]` (the DSH origin).
  - Outbound messages are posted by a relay function, allowed by a nonce, in the boundary document's realm.
  - Inbound messages are accepted only on the entry's boundary window, from the Viewer iframe's window and its exact origin. Anything posted to the DSH window is rejected (`wrong-source`, or `wrong-receiver` when it comes from a Viewer window).
- **Own origin.** A descriptor naming the DSH page's own origin is refused as `host-origin`, because a frame on that origin could script the page and no boundary could contain it. Another loopback spelling is a different origin and is embedded as usual.
- **Not covered.**
  - A redirect or navigation within the approved origin is followed: CSP matching ignores paths after a redirect, so the boundary is the origin.
  - Frames the Viewer itself nests, and the Viewer's own subresource requests, are governed by the Viewer's own policy.
  - If the boundary cannot be set up (for example a host CSP that blocks its relay), the Viewer is not loaded and the state is `boundary-unavailable`.
  - Form submission and popups are stopped by the sandbox, not by `frame-src`.
- **IPv6 loopback (`http://[::1]:<port>`).** Chromium's CSP host-source grammar cannot name an IPv6 literal (`[::1]` is dropped as an invalid source), so such a Viewer is framed and probed at its `localhost` alias: the same port, path, query and fragment at `http://localhost:<port>`. The boundary is `frame-src`/`connect-src http://localhost:<port>`, and messages must come from that exact origin. The pool key stays the descriptor's URL.
  - Chromium resolves `localhost` itself, before the hosts file or DNS, to `::1` and then `127.0.0.1`. A new connection goes to `::1` first, and to `127.0.0.1` on the same port only when `::1` refuses or stalls past the Happy Eyeballs fallback. A connection that fell back can stay open in the browser's pool and be reused by later loads. The destination is therefore always loopback port `<port>`. Every other host, port and spelling is outside the boundary and blocked before it is requested, including `127.0.0.1:<port>` and `[::1]:<port>` written out.
  - **Only while `127.0.0.1:<port>` is free.** Before the alias is probed or loaded, and on every poll while it is shown, the workbench probes `http://127.0.0.1:<port>/`. That probe has its own exact boundary (`connect-src http://127.0.0.1:<port>`), and only checks whether anything answers. If anything answers (or redirects), the alias could reach either listener: the descriptor is refused as `alias-ambiguous`, nothing is loaded, shown or messaged, and a loaded entry must announce itself again once the port is free. This also keeps a dead IPv6 Viewer from looking alive through the fallback. The check finds listeners that answer it. A hostile listener can refuse requests addressed to `127.0.0.1` and still answer the alias (see **Not covered** below).
  - **Instance required.** A `[::1]` descriptor must carry `instance_id` (`instance-required` otherwise). Its frame is shown and messaged only after a `ready` naming that instance. A `ready` without one is rejected (`missing-instance`), and one naming another instance gives `wrong-instance`. This holds for every document the frame loads. A connected entry drops back to `connecting`, hidden and sent nothing, until a `ready` names the instance again, when its iframe loads a document that has not announced the instance (a reload or navigation inside the origin), or when it gets a `ready` without one. The pool learns from each frame generation's first document whether the Viewer posts `ready` before or after its load event, and checks later documents accordingly. A disconnected aliased frame is hidden rather than dimmed.
  - **Stale fallback connections.** If a frame nevertheless announces another instance (it reached another listener through a pooled connection, see above), the entry is reloaded hidden with backoff (10 s, 20 s, 40 s, then 60 s) while the descriptor is unchanged and the port answers, until its own instance answers. An instance already confirmed for another Session's descriptor of the same URL is not retried.
  - **Not covered: a hostile local process.** The instance check stops an unrelated listener, not an adversary. `instance_id` is not a secret, since any local process can read the Viewer's page. And `http://localhost:<port>` is one web origin for both listeners, so a page served from `127.0.0.1:<port>` can fetch the IPv6 Viewer's page on a new connection and replay its instance. `viewer.spec.ts` reproduces this as a known limit. While the IPv6 Viewer is down, a process listens on `127.0.0.1:<port>`, gets a pooled connection from the Viewer document's own request, and then stops listening, so the check passes. When the Viewer returns, the reload reuses that connection, and the hostile page claims the instance and is selected. No browser-side mechanism closes this (see **Known limits**).
  - The alias relies on Chromium's built-in `localhost` resolution. A browser launched with `--host-resolver-rules` mapping `localhost`, or a proxy with the loopback bypass removed (`--proxy-bypass-list=<-loopback>`), can send it elsewhere. Both are local-user controls, not web-content ones.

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

- Only `http://` with `127.0.0.1`, `localhost` or `[::1]` (kit#143's forms). `[::1]` is framed at its `localhost` alias and needs `instance_id` (see **Destination boundary**).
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
| Newer, or no start times to compare | Treated as a restart: once the URL answers, the entry reloads. The reloading frame is not displayed and gets no messages until it announces itself. If it announces another instance, the result is `wrong-instance`: the iframe stays hidden and gets no context. The entry goes back to the descriptor that instance was confirmed for, and the Session whose descriptor names it reuses the iframe without another reload. While the same instance answers, the refuted descriptor is refused at once and never reloads the frame again. The one exception is an `[::1]` descriptor answered by an instance never confirmed for that URL: it is reloaded hidden with backoff (see **Destination boundary**). |

**Bridge rules:**

- Every inbound message must come from a pooled Viewer iframe's `contentWindow`, be delivered to that entry's boundary window, and carry that entry's exact origin. It must also be a known type with valid fields, and at most 4 KiB.
- Inbound types: `os-optics.ready`, `os-optics.selection`.
  - `ready` from a hidden entry only updates that entry's liveness.
  - A `ready` naming a different `instance_id` than the descriptor is rejected, and the focused Session shows `wrong-instance` instead of that iframe.
  - A Viewer that never sends `ready` is reloaded with backoff (10 s, 20 s, 40 s, then 60 s).
  - One missed liveness probe is tolerated before the state becomes **disconnected**.
  - A selection is accepted only from the visible Viewer once it has announced itself (`not-focused`, `not-ready` otherwise).
  - If a selection carries a `context_id`, it must be the context last sent to that Viewer for the current focus (`stale-context` otherwise).
  - A Viewer is **context-aware** once its `ready` lists `capabilities: ["context"]` or once it echoes a context. From then on, a selection without `context_id` is refused (`missing-context`), because it may have been produced for an earlier Session. A reload resets this until the next `ready`.
- Outbound types: `os-optics.select`, `os-optics.insets`, `os-optics.theme` and `os-optics.context`. They go only to the visible, connected Viewer at its exact origin, through its boundary's relay.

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
| `viewer.spec.ts` | Boundary and Viewer iframe constraints, including the boundary's `frame-src`. The bridge in both directions. Forged messages from the Viewer origin rejected by source. A real Viewer posting to `top` instead of its parent rejected as `wrong-receiver`. No popup or top navigation. Disconnected state and recovery on the same port. A new port for `localhost` and `127.0.0.1`. An IPv6-only Viewer at `[::1]` loads through its `localhost` alias over the IPv6 loopback interface (server-side socket `::1`, nothing listening on `127.0.0.1`). It completes the handshake both ways and follows a new port and a restart. The browser never requests the IPv6 literal, with a detector control. While another stub listens on `127.0.0.1` at the same port, the IPv6 Viewer is refused as `alias-ambiguous`: nothing is loaded from either listener, and the other stub only sees the workbench's check. When that stub goes away, the IPv6 Viewer is reloaded, reached over `::1` and selected. **Known limit (not a pass):** a hostile stub that keeps a pooled `127.0.0.1` connection across an outage, as described under **Known limits**, claims the IPv6 Viewer's instance and is selected. Refused and missing endpoints, including the DSH page's own origin (`host-origin`). |
| `boundary.spec.ts` | Redirect refusal on both paths. Probe: a Viewer URL redirecting to another loopback port or to an external host is refused as `redirect`, and the probe received the 302. Frame: a redirect served only to the iframe navigation, which the probe never sees, is blocked. So are Viewer self-navigations (location, meta refresh, link) to another loopback port, an external host or a `data:` URL. Both show **refused** `navigation-blocked`, with no reload loop. A loopback trap server records every request. The external host name is mapped to that trap by Chromium's host resolver rules, so even a followed redirect hop stays local and is recorded, and no DNS query leaves the machine. Every direct non-loopback request is also intercepted and aborted. Each detector is checked with a control. No blocked destination is requested, no popup opens, no cookie reaches the Viewer and the page does not navigate. A same-origin redirect stays inside the boundary, and a direct Viewer reconnects after a restart. For an IPv6-only Viewer framed at its alias, these are checked against its own stub. A probe redirect is refused, with no escape or cookie. Iframe-only redirects to another loopback port, to `127.0.0.1` or the `[::1]` literal on the same port, and to an external host are blocked. Each is shown by the browser's violation report naming the destination, and by the trap or stub never seeing the request. Self-navigations to `127.0.0.1:<port>` and to an external host are blocked without a reload, with exactly one document loaded. Then a direct IPv6 Viewer connects over `::1`. Nothing listens on `127.0.0.1:<port>` here, because the workbench would refuse the alias. |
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

**Chromium rejects `[::1]` in CSP sources.** The source expression `http://[::1]:*` is reported as unsupported in `frame-ancestors`. A Viewer embedded by a DSH page served from `[::1]` therefore needs another way to authorise that ancestor. This is a finding for kit#143. The test stub keeps the kit#143 list, and the DSH page here is served from `127.0.0.1`.

The same grammar gap affects `frame-src` and `connect-src`. A Viewer at `http://[::1]:<port>` is therefore embedded at `http://localhost:<port>` (see **Destination boundary**). This adds two rules to kit#143's descriptor. A `[::1]` descriptor must carry `instance_id`. Its Viewer is used only while nothing answers on `127.0.0.1` at that port. Its frame has the origin `http://localhost:<port>`, so the Viewer must accept requests from that origin (the stub's `/report` does) and must not assume its `location.origin` is the IPv6 literal.

**An IPv6-only Viewer is not protected from a hostile local process.** No browser mechanism restricts a frame to exactly `[::1]:<port>`. CSP cannot name it, `http://*:<port>` would allow any host on that port, and a `no-cors` fetch cannot refuse redirects except through CSP. So the alias's destination is loopback port `<port>` on either address. A process that can listen on `127.0.0.1:<port>` while the Viewer is down can serve the frame under the Viewer's own origin. It can refuse the workbench's `127.0.0.1` check while answering the alias, or keep a pooled connection after it stops listening. It can then read the Viewer's instance and be selected (`viewer.spec.ts`, "known limit"). Closing this needs a product or host decision, not more workbench code: either the Viewer also holds `127.0.0.1` on the same port whenever it advertises `[::1]` (and the workbench then accepts that pairing instead of refusing it as `alias-ambiguous`), or the contract keeps embedding to `127.0.0.1`/`localhost` Viewers. For `127.0.0.1` descriptors, the port cannot be shared while the Viewer runs. The `localhost` form has the same two-address exposure as the alias, without the check or the instance requirement.

**The destination boundary is verified in Chromium only.** It is verified on DSH Web in Playwright Chromium. It has not been run on DSH Desktop, whose Electron renderer is Chromium-based but serves the app from `dsh-app://app/`; the boundary document would inherit that origin. It has not been run in other browsers either. The IPv6 alias depends on Chromium's built-in `localhost` resolution. That code is in Chromium's cross-platform resolver, and Electron's renderer requests use it. It was run on Linux only, not on Windows, macOS or Electron, and not with IPv6 disabled in the OS.

**Product identity outside the workbench.** The browser title, the sidebar brand and the agent's system prompt still say DeepSeek Harness. Those belong to the launcher and composition work, not this plugin.
