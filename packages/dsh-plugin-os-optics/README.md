# OS Optics workbench plugin for DSH

`@os-optics/dsh-plugin-os-optics` is the browser-side OS Optics workbench. It puts the loopback OS Optics Viewer beside the real DSH conversation and offers three chat presentations: docked, floating and minimized.

This is Part 1 of [harness#1](https://github.com/JunLin615/os-optics-harness/issues/1), a prototype. It now embeds the Kit Viewer through its authenticated bridge and follows the agent's `ui.layout` events by tailing the events file (both described below). The following are separate follow-up work:

- the production release and installer;
- the design tree (the tree page's selection is not yet reflected; see Known limits);
- writing events (the workbench only reads `.os-optics/events.jsonl`).

The plugin targets exactly the pinned runtime, `@deepseek-ai/dsh` at the version in [`dsh/package.json`](../../dsh/package.json) (the repository's single source), through `engines.dsh`. The runtime refuses to install it on any other version. Each plugin version is built for one runtime: when `engines.dsh` changes, the plugin version changes too, and [`runtime-history.json`](runtime-history.json) records the runtime of every plugin version (`scripts/check-runtime-pins.mjs` at the repository root checks all of this). Statements below marked "observed on" a version were measured on that runtime version.

## What it adds

**Panels.** The workbench is the Conversation seat. It registers into the root `main` keyed slot under the runtime's reserved key `conversation`, at priority −1, below ui-conversation's own conversation panel (priority 0). The keyed slot renders the lowest priority, so the workbench takes the place of the runtime's conversation page, and `selectPanel(null)` ("show the Conversation") shows the workbench. There is no separate **OS Optics** panel or `sidebar.panellist` row. Global pages (**Plugins**, **Automation tasks**) stay `main` panels of their own; Settings is a full-window dialog over everything. If the workbench entry crashes, the slot falls back to the runtime's own conversation instead of a blank page, and unloading the plugin restores it too (`test/unit/panel-registration.test.ts`; `npm run test:smoke` re-checks the reserved key, ui-conversation's priority and the slot core's shadowing on the pinned runtime). The registration lives in [`src/client/workbench-seat.ts`](src/client/workbench-seat.ts).

**Session binding.** The workbench declares one `session-maybe` child slot, `osOptics.workbench.session`. That slot inherits the host's focused main Session, so the workbench shows whichever Session the user picked with the host's own session controls: session rows (also the one already shown), search results, **New session** (also the sidebar's **OS Optics** brand, which is New session), **New session in \<workspace\>**, the composer's workspace chip, and the runtime's own openers (subagents, schedules, a resumed run). The plugin creates no Session and has no session switcher of its own. With no Session (after the current one is archived) the workbench stays, with the host's hero.

**Following host navigation.** Every host navigation that shows a Session ends in `selectPanel(null)`, which is the workbench, so there is nothing to follow: startup, a reload, a second window, the desktop app reopening its window, a Session or history row, New session (also when the host reuses the current blank Session), a workspace, archiving the current Session, and a Session picked on a global page all land in the workbench, whether or not any sidebar row is pinned. The plugin never selects a panel during navigation and has no navigation timer, list scan or re-select; it cannot abort the host's own restoration of the last Session. Navigation that keeps the Session (its row clicked again, a reused blank) does not remount the workbench: its Viewer iframes, the composer draft and an expanded step stay. A view switch keeps them too. A global page the user opens (**Plugins**, **Automation tasks**) stays until the user picks a Session, the runtime's own rule; it unmounts the workbench (so its Viewer pool, endpoint reads and probes stop) and the next Session pick mounts it again. The More menu's **Import from an older OS Optics folder…** and the Start view's entry points call `showWorkbench`, which leaves such a global page and does nothing on the Conversation seat.

Because the workbench is the runtime's Conversation, the runtime's Session affordances work beside it: the sidebar highlights the current Session row, the Session shortcuts (rename, mark read, archive) apply, the browser title names the Session, and file references, deliverables, plans and skills open the runtime's right panel beside the workbench (in Command Center and Engineering View it narrows the Viewer; its own collapse control closes it, and the Viewer gets its width back with the same iframe). A view chosen while no Session is bound is kept for that page only, not for any workspace. The About panel's diagnostics name what the main cell shows (`Panel: workbench`, or a global page's key such as `plugins`).

**Conversation.** The chat is the shipped `conversation.content` factory, rendered with `variant: 'embedded'` for the focused Session, with exactly one composer per window. A blank Session gets the host's hero, by the same rule as the shipped embedded conversation. The hero carries the host's Session options: the workspace chip (a workspace picked there opens that workspace's Session as the main Session through the host's own workspace navigation, which the workbench then shows), the agent mode and, when the experimental forge bundle is enabled in a git workspace, its **New worktree** checkbox and base-branch picker. Within a Session, the factory renders once at a fixed DOM position and presentation changes only through CSS, so the composer node, the draft and the transcript stay intact. Each Session keeps its own draft through DSH's per-Session draft storage, so drafts survive focus switches too. Tasks keep running when their Session is not focused.

**Viewer pool.** Each window keeps up to four same-page Viewer iframes, keyed by validated URL; the visible one counts toward the four.

- On focus, the workbench reads `.os-optics/run/viewer.json` under the focused Session's workspace, by absolute path from the workspace the Session is registered in (the Session list's `cwd`). Branch Sessions of one workspace, whose working directory is a worktree, therefore share that workspace's Viewer and reach it with their branch context (below). Since DSH 0.3 the runtime resolves a relative path against a live Session's sandbox root, which is the worktree (observed on 0.3.0-rc.2), so a relative read would miss the Viewer.
- It shows that URL's iframe if it is cached, without a remount, so WebGL state survives. Otherwise it probes the URL first. Only when the URL answers from its own origin does it add an iframe, evicting the least recently used hidden one. A dead descriptor shows **disconnected** and leaves the pool alone. A URL that redirects out of its origin is refused as `redirect`; the redirect is not followed.
- Hidden iframes stay laid out at full size but are invisible and inert.
- A hidden iframe whose Viewer has stopped (it refused the connection twice, asked every 30 s) is removed: it would keep its page and 3D scene in the window's memory for nothing. The launcher stops a project's Viewer about two minutes after the last window left the project.
- A read or probe that finishes after a focus change is discarded.
- Each Viewer iframe sits inside its own destination boundary (next section). Both the boundary iframe and the Viewer iframe have `sandbox="allow-scripts allow-same-origin"`, `referrerpolicy="no-referrer"` and an empty `allow` list, so there are no popups, no top navigation and no extra features.
- Both are also `credentialless`. Every `127.0.0.1` port is same-site with the DSH page and shares its host-only cookies, so without this the DSH session cookie would be sent to whatever listens on the port `viewer.json` names.
- The browser side adds no server-side code for the Viewer. The descriptor is read through the runtime's existing `workspace-files` Remote. The Host-side code is the project skill provider (below), the autonomy guard, the team observer and host identity (Team, below), the Test connection route (Start view) and the project Viewers route (below), which only lists projects for the OS Optics launcher and starts no process.
- `credentialless` on the boundary iframe is set through the DOM before its `srcdoc`, because the browser reads it when a navigation starts and React renders the attribute differently in React 18 and React 19 (the DSH 0.3 client runs React 19). `viewer.spec.ts` checks that both documents really load credentialless (`window.credentialless`).

**Destination boundary.** The browser keeps the embedded Viewer and the liveness probe on the approved Viewer origin. Verified in Playwright Chromium on DSH Web (`boundary.spec.ts`; observed on 0.2.2-rc.5 and 0.3.0-rc.2); not run on DSH Desktop.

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
- **Own origin.** A descriptor naming the DSH page's own origin is refused as `host-origin`, because a frame on that origin could script the page and no boundary could contain it. Another `127.0.0.1` port is a different origin and is embedded as usual.
- **Not covered.**
  - A redirect or navigation within the approved origin is followed: CSP matching ignores paths after a redirect, so the boundary is the origin.
  - Frames the Viewer itself nests, and the Viewer's own subresource requests, are governed by the Viewer's own policy.
  - If the boundary cannot be set up (for example a host CSP that blocks its relay), the Viewer is not loaded and the state is `boundary-unavailable`.
  - Form submission and popups are stopped by the sandbox, not by `frame-src`.
- **Host.** The boundary is set up only for the v1 endpoint form `http://127.0.0.1:<port>` (next section). `localhost`, `[::1]` and non-loopback descriptors never reach the probe or the frame.

**Per-window state.** Focus, the visible Viewer and the presentation are local to each open browser tab. Presentation persists per tab in `sessionStorage`; `localStorage` only seeds a new tab. The focused Session after a *reload* is the host's choice: DSH restores the last Session focused in any tab.

## Start view and model setup

The header's **Start** button (**开始**) opens the Start view over the workbench; it opens by itself on a page load where new Sessions cannot run: no model route can serve a model, or the default model (`models/catalog` `default`, which new Sessions start on) is not listed by a routable provider. The second case is shown as a warning, never as **Model ready**: it names the default, lists the routes that work now, and tells the user to pick a working model in the chat box's model menu (the composer's `session/selectModel`, which also saves the default). The status uses the composer model selector's own rule, and the catalog is re-read when the view opens. It stays open once the route becomes usable, so the user can test it; after that it opens only from the button. It is user-initiated UI only: it never sends a prompt and never blocks a run. An explicit **New session** (the sidebar's New session of any workspace, its keyboard shortcut, or a workspace picked to start one) closes a Start view that covers the workbench, so the user lands in that conversation in the view they chose; the Start view a first run shows by itself because no model is set up yet stays until the user closes it, and **Start** opens it again at any time. Picking an existing conversation (a sidebar row, the search) closes the Start view in every case. (`src/client/new-session.ts` wraps the `uiWorkspace` navigation's `startSession` and `openSession` on that service object and removes the wrappers when the plugin goes away.)

- **Connect a model.** Three plain-language choices, each a short list of steps into the upstream Models page, which the Start view embeds (the same `settings.section.view` occurrence as Settings and the Plugins page, so there is one settings store): a **cloud provider** with an API key (DeepSeek's card, or **Add model provider → Third-party model provider**; the providers are the runtime's own catalog), a **company gateway** (**Custom model API**), or **this computer or LAN** (Ollama, vLLM, SGLang). The local values (Provider ID, Base URL on `127.0.0.1`, protocol, model, context length) are derived at build time from [`dsh/examples/providers/`](../../dsh/examples/providers), the routes [`docs/model-access.md`](../../docs/model-access.md) documents.
- **Test connection** (the Start view, and every saved provider card of the Models page) asks the plugin's Host route `POST /api/os-optics.connection-test` (an exact Fetch route on the runtime's authenticated `/api` channel). The Host checks that the route exists, lists the server's models when the route is hand-declared (`llm/discoverModels`; catalog routes answer from the catalog), and makes one tiny completion offering one harmless tool. The browser sends only a provider and model and never sees a key; the detail it shows is redacted and cut to 300 characters. Each step has a 30 s limit (`OS_OPTICS_CONNECTION_TEST_TIMEOUT_MS` in the Host environment changes it, 0.5 to 120 s). Failures are told apart as: missing key, key rejected, unknown model, unreachable server, timeout, TLS, proxy (from `HTTPS_PROXY`/`NO_PROXY`), no tool calls, rate limit or quota, server error; each has a short message and what to try, in English and Chinese.
- **Start working.** **New requirement**, **Open an existing design** (a `.zmx`/`.seq`/`.len` prescription to attach, or an OS Optics project folder from the Host's directory picker) and **Analyze a design** open the chosen workspace's blank Session with a draft (`uiWorkspace.startSession`, `whenDraftExists: 'append'`), never sent. The fourth entry needs no model and is feature-checked: when the visible Viewer announces the `examples` bridge capability (proposed, not yet in the Kit) it reads **See an example** and sends `os-optics.example.show`; otherwise it reads **Show the Viewer** and says it only reveals the workspace's Viewer (its starter design, if it has one), not a separate example.

## Design mode

The workbench header has a **Design mode** select (**设计模式** in Chinese) with two choices. It is the same setting as the Kit's `os-optics-kit mode`, so any agent that uses the Kit alone reads the same choice. Every decision below comes from one module, `src/policy.ts` (the OS Optics policy, os-optics-agent#12), wired on the Host by `src/policy-host.ts`, so the header, new sessions, the runtime guard and the effective runtime read the same resolved values. No user setup is needed.

| Mode | Default preset for new sessions | Agent Teams (DSH shared task board) |
| --- | --- | --- |
| **Autonomous** (自主设计), the default | `os-optics-lead` | On for each new root session that starts on the lead. The lead decides per task whether to work alone or adopt the design team (`os-optics-kit team`). |
| **User-Directed** (用户主导) | given back to `standard`, or to the user's own pick | Off by default. Every tool, skill and team preset stays available to choose, and the user can switch Agent Teams on in the model menu. |

- **One store.** The Kit's settings file: `OS_OPTICS_USER_SETTINGS`, else `~/.os-optics/settings.json` (key `design_mode`, schema `os-optics-kit.settings`; other keys are kept). The mode in force follows the Kit's precedence: `OS_OPTICS_DESIGN_MODE` in the Host environment, else the file, else Autonomous. A file that is not UTF-8 JSON means Autonomous (with a warning in the log), exactly as `os-optics-kit mode` reports it, and is never rewritten; nor is a file of another schema or a newer version. While the mode is the default, no file is created. The plugin keeps no copy: the header reads and writes the file only through one route on the runtime's authenticated `/api` channel, `GET`/`POST /api/os-optics.design-mode` (`src/policy-contract.ts`), and re-reads it every two seconds while the page is visible, so a change made with `os-optics-kit mode set …` shows up there. The select is disabled while `OS_OPTICS_DESIGN_MODE` decides or the file cannot be rewritten.
- **Default preset.** Autonomous makes the lead the agent-preset registry's `selectedDefault` while that setting is unset; User-Directed gives it back. The policy writes `selectedDefault` only while it is unset or still holds the value the policy itself wrote, which it records in this plugin's hidden `policyPreset` field. A preset the user picked (Settings → Agent presets → Make default), `standard` included, is never replaced by any switch of the mode. If the lead preset is missing or broken, nothing is written. The check runs at start, after a header change and every second (for `os-optics-kit mode` changes made from a shell), so a new chat opened within that second may still start on the previous default.
- **Agent Teams at creation.** A Host `agent/created` listener switches DSH Agent Teams on (`agentTeams.setEnabled`) for a new root session (`source: startup`, or a stored blank one that **New session** reuses after a restart; not a helper, no saved Team selection) whose preset is the lead while the mode in force is Autonomous, before its first step, so the lead's first model request already carries the `team_task_*` tools and the `team:policy` guidance. If the preset of a blank session changes before its first turn (the new-session preset chip), the policy decides again: it switches Agent Teams on for the lead, and takes back only what it switched on itself. Sessions in which a turn has started and a user's own toggle are never touched; a mode switch applies to new sessions only. A failure is logged and never stops the session from starting. `agent-team.defaultEnabled` stays unset.
- **Resources and role rights.** The delegation depth and the parallel-call budget are deployment tuning (`TUNING` in `src/policy.ts`), shipped as product defaults in this plugin's bundle patch `cordis.patch.yml`, which `scripts/generate-bundle-patch.mjs` generates from `TUNING` (`--check` compares; `test/unit/policy.test.ts` runs it). The bundle layer sits below the profile, so **Settings → Subagent** (`maxDepth`, one depth for every preset, product default enough for lead → commander → staff) and **Settings → Agent loop** (`maxParallelToolCalls`, parallel-safe calls per step) can be changed and reset. Only concurrency-safe tools (reads, searches, web fetches, helper starts) run in parallel; shell commands, edits and writes always run one at a time, so heavy Kit and Engine compute stays serial within a step. The cap on active helpers is the runtime's own (8 per session tree). Role rights stay in the team presets (`dsh/scripts/lib/team.mjs`): staff cannot delegate, and each role names who it may start.
- **Unattended in Autonomous.** In Autonomous mode nobody is expected to answer while a design runs. The Host guard (`src/autonomy-guard.ts`) is a prepended `tools/pre-execute` listener that denies `ask_user_question` to every agent while the mode in force is Autonomous: the lead, helpers started with `subagent`, workflow children and calls made from `run_code`. The model receives the refusal as the tool's error result (code `USER_INPUT_UNAVAILABLE`), told to decide, record the assumption and continue, so the turn never stops for input. Messages the user sends still reach the agent, and a switch to User-Directed takes effect on the next question (the guard reads the mode in force at each question). Approvals are already off in the OS Optics composition, and plan mode is only entered by the user (`/plan`), so neither is touched; helpers' plan-mode rules return the plan instead of asking the user to switch modes (`dsh/scripts/lib/team.mjs`). The unattended run audit (`test/support/unattended-audit.ts`) does not count an `ask_user_question` the guard refused (code `USER_INPUT_UNAVAILABLE`), since no person was asked.
- **Staff stay off the shared task board.** The same guard denies the `team_task_*` tools to an agent composed as `os-optics-staff`, in either mode (code `STAFF_BOARD_DENIED`): staff give an independent judgement from a fresh context (principles 1 and 15 of os-optics-agent#12), and the board would hand them the lead's conclusions. The lead, commanders and secretaries keep it. Presets are not a security sandbox; this is a guard against accidental anchoring.
- **Where Autonomous can still involve a person.** The guard covers the blocking question tool only. These stay as DSH defines them: a question already waiting when the user switches to Autonomous keeps waiting until answered or cancelled; plan mode, which only the user enters (`/plan`), still asks the user to approve the plan; goals (`dsh-tool-goal`) disarm after a resume or fork and pause at their round limit or when blocked, and only the user can edit, pause or resume them; computer-use approvals stay, as an authorisation boundary. A model can also end its turn with a question in prose; the Kit's guidance tells it not to, but no runtime check can stop it.
- **Upgrade from 0.3.0 builds** that mirrored the mode in the profile (`os-optics-workbench` row, `designMode`): at the first start, a saved `user-directed` is written to the Kit file once when the file holds no `design_mode`, then the old field is cleared (a file that cannot be read or rewritten keeps it for a later start). A `selectedDefault` of `os-optics-lead` found beside an old `autonomous` counts as the policy's (marker `policyPreset` recorded), since that build wrote it there; beside `user-directed` that build had given the default back, so a lead there is the user's pick and is kept, like any other value. The `designMode` field stays in the schema, deprecated, for one release.
- Tests: `test/unit/policy.test.ts` (mode precedence, Agent Teams decisions, default-preset provenance, migration, the generated bundle patch), `test/unit/policy-host.test.ts` (the Host wiring against a runtime double), `test/unit/design-mode.test.ts` (header ↔ route ↔ file), `test/unit/autonomy-guard.test.ts` (guard decisions), `test/integration/policy-runtime.test.ts` (the product composition in a real `dsh web`: Agent Teams on before the first step only for new Autonomous lead roots, an explicit off kept, a resumed session untouched, lead → commander → staff at the default depth and `DEPTH_EXCEEDED` at Settings depth 1, staff denied the board, 12 parallel fetches in flight together while two shell calls stay serial), `test/integration/autonomy-guard.test.ts` (a model, a `run_code` call, a workflow child and a `subagent` helper each ask the user; in Autonomous every ask is denied and the run completes, in User-Directed the ask still waits for input) and `test/e2e/design-mode.spec.ts` (header, file, reload, Kit change, a picked default kept across switches, Chinese labels). The negative controls in `test/e2e/negative-control.spec.ts` run in User-Directed mode, where a question can still block.

## Progress updates

The agent the user talks to is asked to write short progress updates while it works, so a long design is not silent until its final answer. The Host registers one system-prompt section (`src/progress-updates.ts`), a backport of DeepSeek Harness's own `@deepseek-ai/dsh-progress-updates` (MIT, Copyright (c) 2026 DeepSeek; upstream merge `e5327f90c57f`, not in the pinned runtime). [`NOTICE.md`](NOTICE.md) ships the license in the tarball, and `npm run pack:plugin` refuses to pack without it.

- **What the model reads.** The upstream sentence, verbatim ("Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next."), plus one OS Optics sentence: put each update in the same reply as the tool call that starts the next step. In this runtime a reply without a tool call ends the turn, so an update sent on its own would stop an Autonomous design halfway. The section keeps the upstream name `behavior:progress-updates` and order 100, right after the persona. The language of every message to the user is already set by the workspace instructions, so the section does not repeat it.
- **Who gets it.** Agents composed from `os-optics-lead` (Autonomous) or `standard` (User-Directed), and helpers that inherit one of those presets. Staff, commanders, secretaries, Chat, Creator and PTC agents get nothing: their text is empty, which the runtime neither renders nor admits. A child returns only its closing message to the lead, so updates never reach the lead as reports.
- **What the user sees.** Rendering is the runtime's own. An update is reply text, so it stays outside the folded work groups in every work-details mode (compact, standard, detailed, verbose) and every workbench view, while the turn runs and after it ends. Only the user's own setting "Replies after collapse: Final answer only" hides it after folding. There is no fixed event prose, no summarizer call and no progress percentage; run status (running, finished, stopped, failed) stays the header's.
- **Upgrading the runtime.** `npm run test:smoke` (group f) fails once the pinned runtime ships upstream's section. Then delete the backport and `NOTICE.md`, and decide two things: where the continuation sentence goes, and whether commanders and secretaries keep the upstream row they would inherit from `standard`. A runtime row of the same name in a preset's scope wins over this global one, so the guidance is never sent twice in the meantime.
- Tests: `test/unit/progress-updates.test.ts` (who gets the text; the pinned system-prompt service: one section after the persona, empty for staff, a same-named scoped row wins, disposal), `test/integration/progress-updates.test.ts` (a real `dsh web` with the product composition: lead and standard guided once per request with the workspace instructions once; Chat, Creator and PTC not; staff, commander and secretary children not, and their reports reach the lead; a helper on the lead's preset inherits it; an update with a tool call continues to the final answer; negative control: an update without a tool call ends the turn) and `test/e2e/progress-updates.spec.ts` (below).

## PowerShell on Windows

On Windows every agent but Chat reads one more system-prompt section (`src/windows-shell-note.ts`): what Windows PowerShell 5.1, the shell of a stock Windows, does to redirected files, `2>&1` and a pipe cut with `Select-Object -First`, and how to write, read and shorten output instead. Other platforms get no section.

## Blocked commands

OS Optics never asks for approval, so a request for wider sandbox access is refused without a person seeing it. The runtime's texts assume one: a blocked command invites a retry with `sandbox_permissions`, and the refusal says the user rejected it and tells the agent to stop. While a conversation's approval policy is `never`, the plugin replaces both (`src/unattended-refusal.ts`): nobody can approve wider access, so write inside the working folder or go on without the step and say so.

## Command-line runtime

The OS Optics launcher loads `os-optics-headless.patch.yml` and the adjacent
`os-optics-headless.mjs` from the private app. The packager copies both files from the plugin’s `lib/` directory. The overlay disables DSH's generic
one-shot runner and keeps its argument parser, providers, sandbox and session store.
The driver mounts the role before the first model request, waits for the whole tree
including delivery reviews, and uses DSH's JSON projection for `--json`.
The web and desktop entry adds the graphical controls to the same [runtime](src/runtime.ts).
No UI server or plugin installation in a user's DSH profile is required.

The overlay generator reads the pinned standard preset and the existing OS Optics role
declarations. Only role-specific tools move out of the base profile. The LAN-only layer
still controls network tools. Shell calls carry role, session, experiment and design identity.
Independent staff retain their shell for Kit checks. Tool masks do not sandbox shell contents.

Run commands through `launch.sh --headless` or `launch.cmd --headless` in an OS Optics
bundle with these files. Keep the same workspace, data directory, role and assignment
when using `--session-id`. A generic pre-upgrade CLI session without a preset can join
once outside experiments. The driver rejects child sessions and a change of experiment
before sending another prompt. Its assignment digest lives in a DSH plugin record.
The GUI provider profile remains separate.

## Controlled FAREMA experiments

The usual autonomous design mode keeps all components available. To run a trial, set
`OS_OPTICS_FAREMA` to the **contents** of one [Kit profile](https://github.com/JunLin615/os-optics-kit/tree/main/docs/farema)
before starting the host. Use a fresh process, workspace and user profile for each assignment.
Check `os-optics-kit mode farema` in the same environment. Clear the variable after the run.
The host snapshots this assignment for shell tools in `DSH_OSO_FAREMA` and checks the Kit receipt before
starting reviewers. The two components must support the same settings.

- `off` blocks built-in delegation and workflows that can start helpers. Numerical tools remain available.
  `conventional_ma` keeps ordinary delegation without the FAREMA team protocol.
- In `farema`, disabling a review excludes it from automatic starts. The delivered review record still shows
  actual coverage. Disabling host reminders does not change stop, permission or question handling.
- These controls apply to the OS Optics host and Kit. They cannot prevent copying methods by hand or invoking
  external tools. Record actual calls and any intervention alongside the [assignment](https://github.com/JunLin615/os-optics-kit/blob/main/docs/en/farema.md).

## Managed runs

A managed run enforces one team organization on every real dispatch and reports what happened. It is off unless the
host names a run manifest. Ordinary sessions, the FAREMA settings above and the workbench behave as before.

```sh
OS_OPTICS_RUN_MANIFEST=/absolute/path/run.json launch.sh --headless "TASK"
```

Metered jobs and the delivery ledger come from the Kit: the [run host](../../docs/run-observation.md#the-host-of-a-managed-run) in
this package needs OS Optics Kit 0.10.0 or later.

Keep the file outside the team's workspace. The [contract](src/team-control/contract.ts) defines the manifest
(`os-optics.run.v1`), the events and the provider interfaces, and imports nothing. The runner reads the file once and removes
the variable before any shell starts.

| `arm` | Posts | Model calls at once | Team |
| --- | --- | --- | --- |
| `B0` | `designer` | 1 | One designer. No helpers or messages. |
| `B1` | `lead`, `lens-designer`, `imaging-optimizer`, `assembly-verifier` | up to 4 | Fixed posts, shared history, repeated delegation, replacement |
| `Full` | The same at the start | up to 4 | Also adds and dissolves posts, moves tasks, and can ask for optical and mission reviews |

An arm is a preset over [independent capabilities](src/team-control/capabilities.ts). A smaller `max_calls` lowers the limit. Without
`OS_OPTICS_FAREMA` the matching settings follow from the arm. A given value must agree with it: `off`, `conventional_ma`, or
`farema` with `host_guard` off. `optical_review`, `mission_review` and `task_persistence` each narrow `Full`. Without
`task_persistence` a task ends where it began: no replacement and no move to another post. A full-history mission review, shared
reviewer context and disabled handoffs are refused.

A manifest can instead put a team together choice by choice. `arm` then selects no rights and only has to fit the roster:

```json
{"arm": "B1", "assignment": {"schema": "os-optics.assignment.v1", "roster": "fixed", "execution": "posts",
  "reviews": ["optical", "mission"], "secretary": true}}
```

- `roster`: `single` (arm `B0`, one `designer`), `fixed` (`B1`, a `lead` and an `executor`) or `flexible` (`Full`, the same at the start, and
  the lead may add and dissolve posts and move tasks). Nothing else differs between a fixed and a flexible team with the same other choices.
- `execution`: with `posts` the lead directs, inspects, delegates, selects and closes, and executes nothing. It has no `numerical_job`.
  Its shell reads files and records and may commit, mark or select a design that a post made. It writes only Markdown notes, which it cannot
  commit as a design or as evidence, and any tool that is
  not known to be harmless is refused (`EXECUTION_RESERVED`). With `owner` it may also do the work itself. A single designer needs `owner`.
- `reviews`: the independent reviews the lead may ask for, in either roster.
- `secretary`: a post that keeps the brief, the decisions and the open items with `team_record`. Everybody reads them, and a new instance
  starts with them. It executes nothing.

Nobody has to use a review or the secretary, and the host never asks for it. `run-start` reports the assignment as requested and in force.
The Kit's delivery ledger knows only the three arms, so a team with an assignment gets a ledger of arm `Full` with the same reviews. That
ledger would allow the lead more, such as a job of its own. This runtime refuses it first, and the report's `delivery.organization` says so.

- **Calls.** Every model attempt passes one gate, including reviewers, repeats and compaction. A post has at most one call at a time.
  A call without a free slot waits. All calls use the provider, model and effort of the first one, the runtime's own compaction
  calls included.
  A transient failure is repeated once if the provider's retry policy repeats it, and a full context is compacted once. No other
  failure is repeated.
- **Team.** Only the lead delegates, replaces, reorganizes, asks for reviews or changes the delivery portfolio. A task stays with its
  post when a fresh instance takes over. The replaced instance can no longer call a model or a tool. A post other than the lead
  starts numerical jobs only for an unfinished task it holds now. When a task moves, its former holder stays on its post, is told
  at its next step and is not woken for it. Jobs that already run finish. A job that waits for a free place is withdrawn, and one that
  was asked for but has not started is refused (`TASK_MOVED`), also when the post has another task by then.
- **Reviews.** The lead decides whether to have any. A reviewer is a fresh session with one tool, `review_submit`. Its composition has no
  workspace instructions, runtime context or history. A mission reviewer first gets the brief, the public limits and every settled
  job under a neutral name, with its outcome and accepted readings. Rules, ranking, explanations and spend follow after its first
  judgment is sealed. The review counts from the lead's request: results after it, failures included, are listed separately, also
  while the packet is still being prepared. Each reviewer request is compared with the frozen
  material before it goes out. A stage counts as delivered once the model has answered it. A failed attempt is reported as such,
  and a run in which no attempt succeeded is not `qualified`.
- **What a reviewer lacks.** The runtime sees receipts, not design files, so its own packets hold no prescriptions and no
  measurement conditions beyond a reading's field, axis and wavelength. Without a settled job, as always with `manual`, they hold no
  results either. The reviewer and the lead are told, and a run with such a review is not `qualified`. A connected packet provider
  can supply them. It names the receipt behind each case, and its packets are compared with the run's own record first. A packet
  that does not match ends the review before a reviewer starts. Beside the packet the reviewer reads one line from the runtime: the
  limits of the run, the kind and outcome of each case, the jobs without readings and, for an optical review, the team's history.
  What a packet says about designs, conditions and limits beyond the record is the provider's responsibility.
- **Questions.** Nobody answers. Each question is reported as its own request, with its options and their descriptions, before it is
  filtered. The agent reads only `User unavailable.`
  A tool that asks for approval gets the same answer. Running jobs continue. The host sends no reminders, starts no reviewers
  and does not continue a finished run.
- **Outside information.** No agent has the web, MCP or desktop tools, even if the profile offers them.
- **Numerical work.** With `meter` set to `host` or `synthetic`, a connected provider runs every `numerical_job` and returns
  cumulative CPU receipts. The shell then only handles files and Kit records. A Kit command that runs the Engine, such as
  `node reproduce`, needs a job too. A job runs in the solution folder of the conversation's requirement, under the same rules as
  a write: the first one registers a requirement, and none starts in a solution another conversation took over. Its input digest
  covers the command, the declared inputs and every file of the folder that the command names. The provider gets the variables a
  shell of that agent would have, and starts the program in the file sandbox of that shell. The agent reads the program's output, also when it failed, but not after a cancellation or once
  the run has stopped. The cost of a job counts even when its result is refused. Its readings reach the team's history and a
  reviewer only with an accepted, verified final receipt. The agent that asked for an unverified job is told that it is unverified. With `manual`,
  nothing is metered and the shell is unrestricted, so a post without a task is told, not stopped.
- **Limits.** The time limit, or a receipt that reaches the CPU budget, stops all work and closes model requests in flight. A
  provider then has 5 seconds to return its final receipt. After that the run ends without it and reports it as missing. The
  process then leaves, even if the provider still holds a program of its own. That program is the provider's to stop.
- **Events.** A `job` names its `decision`. A `decision` names the assignment or task it acts on and what its agent had observed: an
  `observe` event at a model call lists the verified results that agent has read since. A closing answer is a `signal` of kind
  `final`. A `job-source` names the tool call that asked for a job, what kind of command it started (words of the Kit's and the Engine's
  own commands, `python` or `other`) and the digests of the project files it was given, so a file that changed under the same name is
  another design. A `kit-command` is a shell call that used the Kit without a job, such as reading a report.
  A `job-design` follows a receipt with readings and names the digest of the design they belong to, or null if that is not known.
  These join a job to its caller, task, receipts and design. They say what was started, not why. A job is charged once, with its
  child processes inside its total. Nothing divides that total between commands, and nothing counts tolerance samples.
- **Delivery.** With a connected delivery provider the run starts with a requirement, named after `task` in the manifest, whose
  statement is the assignment. The provider issues the delivery before time zero, and a refusal stops the run. It keeps its ledger
  still while a shell command uses the Kit. Once the lead has closed the portfolio, the other agents and their running jobs are stopped, further
  jobs, tasks, team changes and reviews are refused (`DELIVERY_CLOSED`) and only the lead's closing answer follows. A provider that fails or cannot settle its ledger at the end
  does not stop the work, but the run is not `qualified`. A job asked for while the lead closes the portfolio waits for the outcome.
- **Shell calls that use the Kit**, in a run with a delivery, return when their command has ended, also when it takes longer than the
  runtime's limit of one minute or the agent asked for the background. A command that the shell line itself sends to the background
  (`... &`) is stopped with its shell.

A plugin row of the same profile connects through the `osOpticsRunControl` service: `observe(listener)`,
`provideNumerical(provider)`, `provideReviewPackets(provider)` and, in a metered run, `provideDelivery(provider)`. A plugin that cannot do
what the host set it up for calls `refuse(error)`, and the run does not start. The [test plugin](test/fixtures/run-probe/index.mjs) is a complete example.
The runner ends with one line on standard error, `OS Optics managed run: {...}`, that says whether every required control
was present (`qualified`), what was missing, which limit stopped the run (`stop`) and whether it ended without a completed
answer (`failed`).

The run stops before any model call when the manifest is invalid, the FAREMA settings conflict, the session is resumed or a
required numerical provider is missing or a provider cannot get ready. The workbench refuses to start with a manifest.

Known limits:

- Without connected providers nothing is metered and no Kit ledger is kept.
- `physical_cores` and `capacity` are passed on, not enforced.
- A shell or a numerical program can still reach the network. Close it off outside this plugin when that matters.
- Shell rules read the command text, including text handed to another shell. They are no sandbox: a script file, a program's
  own options or configuration, or text put together at run time can hide what runs.
- The runtime does not report the provider's own time for a call, so `provider_us` is always null.
- `waiting` is always false: nobody answers, so a closing answer that asks for something still ends the run.

## Passive run observation

A trial host can record one headless run without influencing it, and read back its first stop, optical CPU, interventions
and coverage. This is off by default. The package contains it as part of the run host: see [Passive run observation](../../docs/run-observation.md).

## Team: who did the work, and independent reviews

Two Host modules make the OS Optics design team real at runtime. They add no thresholds on steps, time or agent count. The lead decides how the work is organised; the host starts helpers itself only once per conversation: as the corrective review below, when the lead ignored its checkpoint, or as the delivery check's reviews, when the lead answers after design work nobody reviewed.

- **Who ran each command** (`src/identity-env.ts`). Every model shell call gets host-attested identity through one `shellEnv` contributor, `os-optics-identity`, beside the runtime's own `DSH_SESSION_ID` (the calling agent's Session): `DSH_OSO_ROOT_SESSION_ID` (the top-level conversation; a side conversation or rewind is its own), `DSH_OSO_PRESET` (the agent's composed preset), `DSH_OSO_PARENT_SESSION_ID` and `DSH_OSO_AGENT_NAME` (helpers only), `DSH_OSO_CONTEXT` (`root`; `fresh` for a `subagent` helper with its own context; `fork` for a `subagent_fork` helper that inherited it) and `DSH_OSO_REVIEW_EXPECTED` (`1` once the conversation did substantive design work, below). A fact that is not known is left out. The OS Optics Kit stamps them on its team journal as `actor`, so `os-optics-kit team status` shows who did each step and whether a review was independent, and the Agent's `outcome.py` asks for a review when `DSH_OSO_REVIEW_EXPECTED=1`. These are the host's word against honest mistakes, not security: a command can set its own variables.
- **One organisation checkpoint** (`src/team-observer.ts`). Shell calls that did their work are classified into design signals. That is exit 0, or a finished calculation that missed its requirement (`src/verdict-exit.ts`: exit 1 or 2 of `os-optics project run|evaluate` with a completed calculation, `NO_FEASIBLE` or `STOPPED` of `os-optics-kit optimize`, `NO_FEASIBLE` or `GATED` of the Kit's studies and `dfx`; the exit code and the printed result document must both be that command's), or a PowerShell line whose `Select-Object -First N` cut the program after N lines, which exits 1; never a refused, crashed or incomplete call. The signals: a second solution (`node commit --branch` or `--solution`, `architecture` or `optimize` with `--branch`, `evaluate.py --branch`, or the lead's commit on a second solution it is bound to) or `team route open`; an evaluation criterion (`team ledger add criterion`) or an `architecture`/`optimize`/`study` run; an optimisation or sweep that leaves a requirement unmet; manufacturing work (`tolerance`, `sensitivity`, `dfx`, `cad export`); and the terminal `outcome.py write`. At the first non-terminal signal of the conversation's own lead (preset `os-optics-lead`, Autonomous mode), the lead gets one notice (source kind `os-optics-team-checkpoint`) at its next step. It names the signal and asks the lead to decide now: delegate (the exact `team task open`, `team brief tactical-commander --task` and `subagent` with `agent_preset: "os-optics-commander"` commands), commission independent optical and mission reviews from fresh `os-optics-staff` helpers, or continue alone and record why (`team ledger add strategy`). An explicit decision from the user wins. Helpers never get it; User-Directed mode and other presets get none; simple direct work and lookups (`candidates`, `os-optics-lens`, `study status|budget`, `dfx rules|profile|metrics`, help) give no signal. It is not repeated, also not after a restart: the root Session's own events are read back. After a restart the conversation's stored shell calls (the root's and its helpers') are classified again before its first shell call runs, so `DSH_OSO_REVIEW_EXPECTED` stays `1` in every mode.
- **One corrective review when the checkpoint is ignored.** In Autonomous mode, when the root lead got its checkpoint and then does more costly work (another non-terminal signal once three lead steps completed after the step that delivered the checkpoint, `CORRECTIVE_GRACE_STEPS`, so the lead has time to organise the work before a review judges an early design, and only while the lead's last evaluation of the design did not miss the design's own targets, `targetsVerdict`, because such a design is about to change and the outcome write or the delivery check still brings the review; or, without waiting, it is about to run `outcome.py write`) while the conversation has no help (no helper in its tree, no dispatch in flight, no Kit task or review that this conversation opened in `.os-optics/team/journal.jsonl`; another conversation's reviews and tasks in a shared workspace are not its help) and the lead recorded no decision after the checkpoint (`team ledger add strategy`, its explicit opt-out), the host starts ONE independent optical review through the real paths: it runs the Kit in the conversation's workspace (`resolveKitCommand`: in the packaged app, where the launcher sets `OS_OPTICS_ROOT`, only the app's own Kit and never PATH, so another Kit installed on the machine cannot answer instead; on Windows that is the bundle's `runtime\python\python.exe -s -P -m os_optics_kit` started directly, with the environment its `bin\os-optics-kit.cmd` would give it, because a `.cmd` cannot be started without cmd.exe and user text must not pass through it; on POSIX the bundle's `bin/os-optics-kit` wrapper; a standalone Harness without `OS_OPTICS_ROOT` finds `os-optics-kit` on the Host process PATH, on Windows only as an `.exe` or `.com`; the arguments always go to the program as an array, without a shell) with the lead's attested identity (`DSH_SESSION_ID` and `DSH_OSO_*` of the lead): `team init --text <the user's first message, verbatim> --source "the user's first message (recorded by the OS Optics host)"` when the workspace has no recorded requirement, then `team review start optical`. When the workspace's requirement was recorded by another conversation, the review is started with `--focus` quoting this conversation's first user message verbatim (cut at the Kit's 2000-character limit, saying so), so the reviewer judges this conversation's request. It then starts one child of the lead through the runtime's subagent service exactly as the `subagent` tool does (provider `spawn`, preset `os-optics-staff`, name `optical-reviewer`, the Kit's prompt verbatim, result delivered to the lead), bound to the review so a second dispatch of the same brief is refused. The reviewer is a fresh staff helper of the same conversation that is not the starter, so the Kit can count its review as independent. The lead gets one notice (`os-optics-team-corrective`) naming the ignored checkpoint, the signal, the reviewer and the Kit review id; it keeps strategic control (it may use the review, start more help, or record its decision). When this is impossible (the packaged app's Kit missing, naming the file, or for a standalone Harness no Kit on PATH; a Kit refusal with its exit and error code, no user message to record, the staff preset missing or broken, no fresh provider, no free helper slot, a depth or runtime refusal) nothing is started and the notice states the concrete reason; the outcome stays honestly unreviewed. There is at most one attempt per conversation, never retried; the notice is read back from the root Session after a restart, and so are the grace's steps (the `step/start` events after the checkpoint, counted live as they are recorded) and the last verdict on the targets. User-Directed mode, other presets, helpers, simple work and a lead that organised help or recorded its decision get none.
- **One delivery check at the answer** (`src/delivery-review.ts`). A design helper (a commander on a Kit task) satisfies the checkpoint, so the corrective review never comes, and the review check below needs an `outcome.py write`; a lead could therefore optimise, decide and answer directly with no review and no word about it. So when the root lead (Autonomous mode) is about to end its turn (`agent/turn-stopping`; `npm run test:smoke` group g re-checks that the pinned runtime awaits it and can steer) after consequential design work (a non-terminal signal of the lead or of a helper that is not a reviewer) done after its delivered checkpoint, with no outcome written since that work and no helper still working or being started, and for optical or mission there is no review this conversation opened after that work, the lead gets one notice (`os-optics-delivery-review`) steered into the turn, so it reads it before its answer stands. When the conversation never opened a review, the lead recorded no decision (`team ledger add strategy`), the user did not switch Agent Teams off for it and the host's one attempt (shared with the corrective review) is unused, the host first starts fresh optical and mission reviews through the same paths as the corrective review (`team review start optical`, `team review start mission`, one `os-optics-staff` child each, named `optical-reviewer` and `mission-reviewer`, bound to its review, results to the lead) and the notice names them and asks the lead not to call the work reviewed before their final judgements. Otherwise, or for any review that cannot be started (the corrective review's limits: Kit, brief, staff preset, provider, helper slots, depth, runtime), nothing more is started and the notice names the unreviewed scope and asks the lead to state it apart from the physical results; when only the scope is named or no review could be started, the notice asks for one or two sentences added to the answer the lead already wrote (not a second answer), does not push a lead that recorded its decision to commission reviews, and is not sent at all when that answer already says plainly that the work was not independently reviewed (`statesUnreviewed`, a small set of English and Chinese statements; a denial or overclaim of review such as "none of it is unreviewed" or 未经评审的部分为零 is not one; after a restart the stored answer of the last finished turn is read). The notice names the last design step without its outcome ("last: a sweep run"). Review coverage follows the Kit's `team status` with the rule the Kit documents and `outcome.py` applies: a final independent review still covers the design while `project_changes_since_start` is 0 (when that field is a valid count; else `commits_since_start` must be 0) and `mandate_changes_since_start` is 0, so a report or ledger commit does not stale a review; a review whose recorded brief or judgement was altered (`input_state` is `invalid`) is not counted, and the notice says so; such commits after a review that no longer covers are named on a line of their own ("Records changed after review (Project unchanged)"), never as unreviewed scope. A design helper's work is never counted as a review. It is given once per scope of new work and at most twice per conversation; the stored notices are read back after a restart (the work before them counts as checked). A cancelled turn, helpers, simple work, a single signal answered at once, User-Directed mode and other presets get none.
- **A stopped design tree** (`ObserverOptions.isStopped`, default never; the host wires it to the design-stop module). For a conversation whose tree the user stopped, the observer gives no checkpoint, review check, failed-helper notice, corrective review or delivery check, drops notices queued for it, and stops starting reviewers mid-way.
- **One delivery review check.** When the lead writes `deliverable/outcome.json` and its `review.status` (outcome schema v2) is `UNREVIEWED` or `PARTIAL`, the lead gets one notice (`os-optics-review-check`) per outcome content, at most two per conversation: commission the missing reviews, or finish and state the unreviewed scope apart from the physical results, never calling the work reviewed.
- **One helper per Kit task or review.** A helper whose prompt hands over a Kit brief (`.os-optics/team/briefs/<role>-<task>-<n>.md`, `.os-optics/team/reviews/RN/brief-initial.md`) is bound to that task or review. Another `subagent` call with the same brief is refused while the bound helper runs or has queued work (code `ALREADY_RUNNING`; use `send_message`), and refused once while it is idle or stopped without a recorded end (`HELPER_KEEPS_CONTEXT`; `os-optics-kit team task instance NAME LABEL --end` records it), after which a repeated call is allowed, so the lead keeps authority. A review brief is refused through `subagent_fork` (`REVIEW_NOT_INDEPENDENT`) and through `subagent` without `agent_preset: "os-optics-staff"` when the tool offers that preset (`REVIEW_NEEDS_STAFF`). A review opened with `team review start --inputs` is refused (`REVIEW_VIEW_UNSUPPORTED`): the Kit leaves it to the host to mount its frozen view for the reviewer, which this Host does not do; the lead opens it again without `--inputs`. When a bound helper stops with an error, abort or token limit, the agent that started it gets one notice (`os-optics-team-child-failed`): the mandate stays open; resume it with `send_message` or record its end and replace it.
- **Reviews judge first.** Until a review helper submits its initial judgement, its file tools cannot read under `.os-optics/team/` (except its own brief) and its shell commands cannot name `.os-optics/team` or `os-optics-kit team status|ledger|brief|route|task|review history` (a mission reviewer also no `node` command but `node show NODE --project`, the one its brief names). This keeps the first judgement independent of the team's history. It is not a sandbox: a shell command can still reach any file.
- **Limits.** Binding needs the Kit's prompt passed verbatim; a paraphrased prompt binds nothing (the Kit record still shows who did what). The refuse-once memory is per process, so a restart can add one more refusal per brief. The notices are English, like the runtime's own notices. They are plugin notices, never human input: the unattended audit lists their source kinds (`PLUGIN_NOTICE_KINDS`) and does not count them.
- Tests: `test/unit/identity-env.test.ts`, `test/unit/team-observer.test.ts` (the Kit lookup, and the Windows packaged launch executed with argv checked byte for byte; classifier, checkpoint, corrective, delivery-check and review-check decisions, the corrective, limit and delivery notices, the stopped-tree predicate, dispatch guard, isolation, journal facts, the audit) and `test/integration/team-observer.test.ts` (the product composition and scripted mock leads with a PATH-shim `os-optics-kit`; in Autonomous mode `OS_OPTICS_ROOT` names a representative packaged folder whose Kit the host-started review must use, with a first message full of shell characters: a stubborn solo lead that ignores its checkpoint and gets one real host-started reviewer, a Kit refusal, the reviewer after an app restart, a lead that delegates after its checkpoint, a lead that delegated a design branch and answers after more work without an outcome (two real fresh reviewers, one notice), the same lead with its recorded decision, with Agent Teams switched off, and cancelled, a second stubborn conversation in the same workspace, simple direct work, User-Directed mode, an opt-out, distinct helpers with their identity, no double dispatch, review independence, a failed helper, and an app restart). With `OS_OPTICS_KIT_BIN_DIR` set to a folder holding a real `os-optics-kit`, more tests run against that Kit: the corrective review for two conversations in one workspace, the delivery check's optical and mission reviews, the coverage it reads from the real `team status` (an altered judgement included), and the refusal of a review with frozen inputs.

## Stop all work in this conversation

The runtime's own **Stop generating** stops only the turn of the Session it belongs to: a lead's helpers (subagents) keep working, and the runtime's only way to stop them is "Stop and archive". The workbench adds an honest view of that and one stop for the whole conversation, without archive or deletion (`src/design-stop.ts`, `src/design-stop-contract.ts`, `src/client/design-stop.ts`, `src/client/DesignStopBar.tsx`).

- **What the user sees.** While a helper of the focused conversation works (a helper Session shows its lead's conversation), a bar under the chat card's header says so: "The lead and N helpers are working", or after the lead stopped "N helpers are still working", with **Stop all work in this conversation** (keyboard reachable, its tooltip says what it does and that Stop generating stops only the lead). The minimized pill carries the same control as **Stop all**. While helpers work, the run status shows Running, never Finished. After the stop the bar says "All work in this conversation stopped: N helpers stopped. Send a message to continue." (or which helpers have not stopped yet, or that the stop could not be sent) until the user writes to the conversation again. A conversation without working helpers gets no bar: its Stop stays one click without a dialog. English and Chinese; other locales fall back to English; light and dark from the runtime's tokens.
- **The route.** `POST /api/os-optics.design-stop` on the runtime's authenticated `/api` channel, `{ action: 'status' | 'stop', rootSessionId }`. It acts only on the conversation named, which must be a top-level Session (a helper's id answers 400 `not-a-root`, an unknown id 404), and on its own tree: the helpers in the parent-owned catalogs below it (`subagents.listDescendants`) and the live Agents whose subagent ancestry leads to it. `status` answers whether the lead runs, the helpers inside a turn (deepest first, named) and whether the design is stopped. `stop` writes the stop record first, interrupts every running helper deepest first with the runtime's user interrupt (`subagents.interrupt(id, { kind: 'user' })`, what a helper's own Stop calls), stops the lead with the user's own Stop (`cancel({ kind: 'user' }, { keepInbox: true })`, what Stop generating calls), waits up to 5 s for them to end and answers for the lead and per helper: `stopped`, `already-finished`, `stopping` (still running when the answer was written) or `failed` (the runtime refused, with its message), with complete counts. A second stop answers `already-finished`. The workbench asks for `status` when the focus or the runtime's Session status in that tree changes, every 2 s while something in it runs or the stop is in force, and every 15 s otherwise, only while the page is visible.
- **Nothing restarts by itself.** Until the user sends the conversation's lead a new message, no member of its tree enters a model step: an `agent/pre-step` gate (the same mechanism as the runtime's archived-Session gate) rejects the step that a late wake proposes (a helper's settlement, the user's message that was queued before the stop, a plugin notice), so that turn ends `blocked` without a model request and no helper can be started. Unlike the archive gate it puts the claimed messages back at the head of the inbox, so nothing is lost: they show in the composer's queue and are read with the user's next message. A message the user sends straight to one helper lets that helper work again (its report then waits at the lead). The record is in the Host process; `isDesignStopped(rootSessionId)` exports it for the team observer.
- **How the work ended.** The run status of an idle conversation comes from its log, so it is the same after a reload, a restart or a crash: Finished, Stopped (the user's Stop, or a turn cut off when the app closed) or Failed (`src/run-outcome.ts`, a session projection over `turn/end`; `src/client/run-status.ts`). Stopped or failed work stays so until a turn answers a request (the user's message or Continue, a schedule, a goal round): the short turn in which a lead reads a late helper's report or a job's notice completes nothing. The duration line above each turn is the runtime's own and speaks of that turn only. Tests: `test/unit/run-outcome.test.ts`, `test/integration/run-outcome.test.ts`, `test/e2e/run-status.spec.ts`.
- **What is not touched.** Other conversations and their helpers, background jobs (a Kit Viewer, a local computation: they make no model request; their completion notice wakes nothing while the stop holds) and schedules. Nothing is archived or deleted.
- Tests: `test/unit/design-stop.test.ts` (the record, gate and lift; the stop over a fake runtime: membership, deepest-first order, the record before any stop, outcomes, idempotence, refusals; the route; the bar's state, polling and words in English and Chinese), `test/integration/design-stop.test.ts` (the real runtime with the product composition: a lead and its helper both in a blocking shell call and a queued user message are stopped; the helper's late result and the queued message wake the lead without a step; an unrelated conversation and an unrelated background helper keep running and finish; idempotence; a helper's id refused; the next message continues with the held result and the queued message) and `test/e2e/design-stop.spec.ts` (Stop generating stops only the lead in one click and the bar says the helper still works; Stop all work in this conversation by keyboard; Chinese, dark, a 900 px window and the minimized pill; a conversation without helpers gets no bar and no dialog).

## Low-memory notice

A desktop Host or window that runs out of memory stops every conversation, so the workbench says so before: "The computer running OS Optics is almost out of memory ...", under the header, with what to do and **Dismiss**.

- **What is measured.** What a program can still get, not what is free. On Windows that is the commit limit (physical memory and page files) less what is committed: allocations fail there while physical memory is still free. On Linux it is available memory and free swap. macOS has no notice: it grows its swap as it needs, and the free memory Node reports there is low on a healthy system.
- **When it shows.** Less than 5% of the total and less than 1 GiB is left, in two readings 5 s apart (Windows can enlarge its page file in between). It goes when twice that is available. After **Dismiss** it stays away until memory has recovered and runs short again.
- **Cost.** `GET /api/os-optics.memory` every 30 s, only while the page is visible; the Host then makes one system call (through the runtime's own Koffi) or reads `/proc/meminfo`. A program that takes the last gigabytes within seconds is faster than this.
- Code: `src/memory.ts`, `src/memory-contract.ts`, `src/client/memory-notice.ts`, `src/client/MemoryNotice.tsx`.

## Project skills (`.os-optics/skills`)

The plugin's Host module registers one skill provider, `os-optics-project`. It lists the skills in `<project>/.os-optics/skills/` for the Session's workspace, so skills an agent writes for one OS Optics project stay with that project. Another project does not see them, and an ordinary DSH install never loads this plugin, so it never sees them either.

- **Project root.** The runtime's rule, with one OS Optics addition: the nearest ancestor of the workspace that has a `.git` entry, otherwise the workspace itself. A `.git` at the user's home folder does not count, so a home-folder repository never makes every project share one folder.
- **Layout.** The same as DSH skill folders: `<name>/SKILL.md` bundles or flat `<name>.md` files, with `name` and `description` in the front matter. Invalid or unreadable entries are skipped with a warning. A symbolic link may point to another place inside the folder; one that leads outside it is skipped, so nothing outside the folder reaches the model through it.
- **Updates.** A `write` or `edit` tool call on a `.md` file under the folder refreshes the list at once. Other changes are picked up by a light poll (every 2 s, at most 32 watched projects).

**Lookup order.** DSH mounts its own skill filesystem inside every agent preset, so those sources always come before a plugin's provider. In the Host layer, this provider uses rank 700, after DSH's bundled rank (600), so DSH's own bundled skills, such as the Office skills, also win. A skill name is resolved in this order, and the first match wins:

1. shared project skills: `.dsh/skills`, `.agents/skills`;
2. the agent preset's own skills (its custom skill folder);
3. OS Optics user skills: `$DSH_HOME/skills`, `$DSH_AGENTS_HOME/skills`;
4. official OS Optics skills (`$DSH_BUNDLED_SKILL_DIR`);
5. DSH's own bundled skills, such as the Office skills;
6. private project skills: `.os-optics/skills`.

A private project skill therefore never replaces a shared, user or official skill. When one has the same name as a skill earlier in the list, it is not used. The provider logs a warning once, naming both paths, when the earlier skill is in one of those folders; when it is one of DSH's in-memory bundled skills, DSH logs that it ignored the project skill. Give it a new name.

## Presentations

| Mode | Behaviour |
| --- | --- |
| `docked` | A resizable left column, adjusted by pointer drag or arrow keys. The Viewer always keeps at least 240 px and resizes with the column. |
| `floating` | A card positioned inside the panel. Drag the header to move it and the corner to resize it; it is clamped to the panel. The corner is also a focusable separator: the arrow keys resize the card (Shift for larger steps). Escape on the card's own header or resize handle minimizes it; inside the conversation, Escape stays with the host. The Viewer gets the whole stage. |
| `minimized` | A compact pill showing OS Optics run status (ready, running, needs input, finished, stopped, failed). **Restore** returns to the previous presentation. |

**Reset layout** in the header returns to the default: the docked column at its default width, and the floating card's default position and size for the next time it is used. Like the mode buttons, it is a manual choice, so it pins the presentation (see **Manual pin** below).

The presentation and geometry persist per tab in `sessionStorage` (`osOptics.workbench.layout`); the same key in `localStorage` keeps the last one used, to seed a new tab. The draft persists through DSH's own per-Session draft storage.

## Header and Viewer layout

**Header.** One toolbar row coordinated with the host's conversation header: the brand, the focused workspace's display name (the registry's title, as the sidebar shows it) and **Start**; then the Viewer selection, the agent's layout reason or **Follow agent**, and the Viewer status; then design mode, the chat presentations, **Reset layout**, the view switch and **About**. Sizes and colours follow the host's design tokens; [`src/client/styles.ts`](src/client/styles.ts) lists the token and metric values used (the Kit's embedded workspace layout mirrors them). The header never cuts a word: below the container widths named there a button shows its icon only (its text stays the accessible name and tooltip), except the current view, which the view switch names at every width; long names and ids wrap inside themselves, and what still does not fit wraps to a second row. The brand mark keeps its size.

**The mark.** Every OS Optics mark the plugin draws (the header brand, the minimized pill, the Start view, the About title, and the runtime's sidebar and empty-conversation brand slots) is `OsOpticsMark`: the glyph of [`icon.svg`](icon.svg) (mark #06, the source the desktop app's icons are generated from) without its dark tile, in the surrounding text colour, cropped to the glyph ([`src/client/mark.ts`](src/client/mark.ts)). `test/unit/mark.test.ts` checks its paths against `icon.svg` and that no source draws an earlier mark; `test/e2e/header-brand.spec.ts` checks the marks the running app shows.

**Views.** The header's view switch has three views, chosen by the user only: **Command Center** (指挥中心, the default: the Kit's Live page in its broadcast-style `presentation` layout), **Engineering View** (工程视图: its `workspace` layout, the optical model and design controls first, diagnostics on demand) and **Chat Only** (纯对话: the conversation alone at the stage's full width; the header then leaves out what lays out the chat card or its Viewer: the presentations, **Reset layout**, the agent's reason, **Follow agent** and the Viewer status). The choice is kept per workspace folder in this browser profile (`localStorage` key `osOptics.workbench.viewerLayout`, entries `workspace` and `chat`; Command Center, the default, is stored as absence, so a workspace without a stored choice, also one that had the earlier `workspace` default, opens as Command Center; at most 64 workspaces). Activity, the design mode, parallel work, the agent's `ui.layout` events and a Viewer reconnecting never change the view. Chat Only is host-side: the workbench then has no Viewer pool, so its Viewer frames (and their WebGL contexts, frame loops and nested Inspect frames) are removed and its endpoint reads, probes and proof timers stop; a workspace remembered as Chat Only opens without starting the Viewer at all. Choosing another view creates one pool, which reads the endpoint and opens one authenticated frame on the current Viewer. The Kit's Viewer service itself keeps running. The About panel's diagnostics name the view (`View: presentation|workspace|chat`) beside the chat presentation.

**Viewer layout (contract C4).** Command Center and Engineering View reach the Viewer as `os-optics.layout` (`presentation` or `workspace`), sent only to a Viewer whose `ready` announced `layout`, and only after the Viewer proved itself: after every `ready` (a reload, a renewed proof, a focus change) and on every change. A Viewer that did not announce it (an older Kit, the classic or audit page) is sent nothing; the switch stays, as Chat Only needs no Viewer. When a later `ready` of the same document names another layout than the one sent (an older Kit, or one keeping its own choice), the switch shows the Viewer's layout and the next press sends the choice again.

**The agent's reason.** While an agent `ui.layout` event is in force (see **Agent layout requests**), the header shows a compact **Agent layout** control whose accessible name and tooltip carry the whole reason; pressing it opens the reason below the toolbar (Escape or a second press closes it). The header keeps its height whatever the reason's length.

## Product identity in the runtime's surfaces (contract C5)

- **Composer text.** The empty composer of a Session invites an optical brief (a Session with turns: "Ask about or change the design"), in English or Chinese, through the runtime's `conversation.input.placeholder` slot. In plan mode the runtime's own plan text stays.
- **Settings → General → Current version** shows `OS Optics <version>` ("OS Optics (development build)" / `OS Optics（开发版本）` when the Host was not started by the launcher, the name alone while the Host's answer is not in or could not be read) and nothing else: the runtime's `current-version` row (which showed the runtime's own version) is shadowed at priority -1, and the product row names no runtime (no "Built on DeepSeek Harness" line, no runtime version; `test/e2e/header-brand.spec.ts` keeps both out). The runtime is not attributed here, in the workbench About (collapsed or expanded), in Copy diagnostics or in the desktop app's native About. The runtime's licence and third-party notices ship with the app and its packages (`NOTICE.md`, the desktop app's `resources/licenses/`, the bundle's `THIRD_PARTY_NOTICES.md`), and its version stays in the build provenance (this package's `engines.dsh`, the bundle lock). The plugin Host serves the facts on one exact route, `GET`/`HEAD /api/os-optics.product` on the runtime's authenticated `/api` channel, `cache-control: no-store`: `{schema: "os-optics.product", v: 1, name, version, defaultWorkspace}`. `version` is the launcher's `OS_OPTICS_VERSION` (null when the Host was not started by the OS Optics launcher: "development build"); `defaultWorkspace` is the real path of `<OS_OPTICS_DATA or OS_OPTICS_DATA_DIR>/workspace`, or null. The answer carries nothing about the runtime; the client ignores fields it does not know (an earlier Host's `runtime`).
- **Default workspace name.** The OS Optics launcher registers `<data>/workspace`, which the runtime titles `workspace`. The client renames that one record, through the runtime's `workspace/rename` (a durable write to the runtime's workspace registry, so the sidebar, the composer's workspace chip and the header agree), to `OS Optics workspace` / `OS Optics 工作区`. It renames only the record at the default folder whose title is `workspace` or one of those two titles, and never a title the user chose or a title another workspace already has. Several clients may show different languages (the desktop window and a Remote-connection browser), so a client renames at most once each: the runtime's own title, its start (the name follows a language changed between runs) and each language switch of its own (Settings → Language, or the stored preference replacing the browser's language at start). It never answers a rename another client made; the last write wins and the name then stays.
- The runtime's personalized-recommendation rows are left out of the OS Optics web and desktop profiles by the composition ([`dsh/README.md`](../../dsh/README.md)), because their copy speaks for the runtime product and cannot be reworded by a plugin. The runtime's Chat and Creator mode presets are kept with all their tools; the composition gives them a model-neutral OS Optics persona, and in the desktop app their descriptions and guides name OS Optics (desktop patches 12-13; the web profile keeps the runtime's wording). OS Optics sets these two presets itself, so a preset or bundle that overrides `chat` or `cordis` by id does not take effect: make a new preset instead.

## Viewer endpoint (`.os-optics/run/viewer.json`)

The endpoint file is the one `os-optics-kit view --embed` writes ([kit#143](https://github.com/JunLin615/os-optics-kit/issues/143)): mode 0600 in a 0700 `.os-optics/run/`. The focused Session's file is polled once per second.

**Two forms.**

- **Kit v1** (`schema: "os-optics-kit.viewer-endpoint"`, `schema_version: 1`). `url` must be exactly `http://127.0.0.1:<port>/`, and `origin`, `host` and `port` must agree with it. Any other `schema` or version is refused as `unsupported-schema`; a URL with a path, query or fragment as `not-canonical`.
- **Fixture** (no `schema`). The same authority rules, but a path after the authority is tolerated, because the boundary tests point it at redirecting and self-navigating fixture pages.

Both forms must carry `instance_id` (`missing-instance`) and the per-instance `secret`: unpadded base64url of 32 to 256 bytes (`no-secret`, `bad-secret`). The secret is held in an opaque credential object that prints as `[secret]` and is stripped from everything the workbench exposes (the programmatic API, the DOM, diagnostics).

**v1 endpoint scope.** The embedded Viewer binds the literal `127.0.0.1` on an OS-assigned port (`port=0`) and publishes `http://127.0.0.1:<port>/`. That is the only form this prototype embeds:

- Only `http://127.0.0.1:<port>`, with an explicit port and an optional path. A restarted Viewer on a new OS-assigned port is followed through its new descriptor.
- `localhost` and `[::1]`, in any spelling (including a trailing dot and `*.localhost` names), are refused as `unsupported-host`. `localhost` may resolve to `::1` or `127.0.0.1`, so it does not name one concrete origin. Any other host is refused as `not-loopback`.
- Ports 80 and 443 are refused (`bad-port`). `http://127.0.0.1:80` serializes to a port-less origin, and Chromium lets a port-less CSP source also match `https://127.0.0.1` on port 443 (a scheme upgrade to another listener), so the boundary could not pin it. An OS-assigned port is never either.
- No credentials.
- The check runs on the raw text, so normalised disguises such as `127.1` or `0x7f000001` are refused.
- A refused descriptor is refused before the probe or the frame requests anything (`boundary.spec.ts` checks this with request detectors and controls).
- The DSH page's own origin may differ from the Viewer's: it can be served from `127.0.0.1`, `localhost` or `dsh-app:`. The Viewer stub's `frame-ancestors` list keeps all of them.

**Identity handshake (bridge v1).** `instance_id`, `pid` and `started_at` are public markers; what proves the serving process is the secret. It is the protocol of the Kit's `embed-bridge.js`:

1. Each time a Viewer document loads (and on every focus change that reveals it), the workbench posts `{type: "os-optics.auth.challenge", v: 1, nonce, instance_id}` to the exact Viewer origin. The nonce is 32 bytes from `crypto.getRandomValues`, unpadded base64url.
2. The page asks its own server, same-origin, for `/api/embed/proof?nonce&instance_id` and posts `{type: "os-optics.auth.proof", v: 1, nonce, instance_id, proof}`.
3. The workbench verifies `proof` = HMAC-SHA-256(secret, UTF-8 of the JSON array `["os-optics.viewer-auth.v1", nonce, instance_id, origin]`) with `crypto.subtle.verify`. The secret never leaves the workbench: it is not in a URL, a message, a log or the DOM.

Until a proof verifies, the frame stays hidden and gets no application message: no `select`, context, insets, theme or locale. Anything it posts other than a proof is refused as `unauthenticated`. A frame whose current document never proved itself is not displayed in any state, also not dimmed under the **disconnected** overlay; a lost Viewer stays visible there only when that same document (same iframe and load) had proved itself. The proof is accepted once:

- only for an outstanding nonce (`unknown-challenge`; a replayed or foreign nonce is refused), issued to the same document load of the same frame, in the entry's current challenge epoch. Every challenge (a load, a focus change, a refresh) starts a new epoch, so a proof still being verified when a newer challenge goes out authenticates nothing: the entry waits for the answer to the newer one;
- only for the instance its descriptor names (`bad-proof`, and `auth-failed` for the entry);
- only within 5 s of the challenge. After that the nonce is dropped and the entry is refused as `auth-timeout`; the frame is reloaded with the same backoff as a Viewer that never announced itself.

A wrong secret is `bad-proof` / `auth-failed`, with no reload loop. Authentication is cleared, and a new challenge issued, on every load event of the Viewer iframe (any navigation), on replacing the iframe, on a descriptor or instance change, on a reload, and when the Viewer is lost (a failed probe or a blocked navigation). So a process that takes over the port after a restart cannot inherit the earlier Viewer's standing, and a same-instance descriptor with a different secret is refused. Messages that arrive while a proof is being verified wait for the verdict (at most 16; more are refused as `verify-queue-full`).

**Proof freshness.** A navigation inside the Viewer origin is seen only at the new document's `load` event. Until then the pool still holds the earlier document's authentication. To bound that window, an outbound message is sent only while the last verified proof answers a challenge issued at most 10 s earlier (`PROOF_TTL_MS`). The visible Viewer is challenged again after 5 s, keeping its iframe displayed. While that challenge is open, or once the proof is older than 10 s, nothing is sent; the message is dropped and theme, locale and insets are re-sent after the next proof, together with any focus context not yet delivered. A challenge left unanswered for 5 s refuses the entry as `auth-timeout`. The window this leaves is described under Known limits.

**Every message is checked** for the entry's boundary window as receiver, the Viewer iframe's window as source, the exact origin (an opaque `"null"` origin is refused as `opaque-origin`), `v: 1` (`bad-version`), and, once authenticated, the verified `instance_id` (`wrong-instance`). The Kit bridge ignores, without losing its authentication, a challenge naming another instance; it answers only the newest challenge for its own.

**Refused:**

- `embed: false`;
- non-JSON content;
- files over 16 KiB.

**States** for the focused Session: `no-session`, `no-endpoint`, `refused`, `connecting`, `connected`, `disconnected`.

- A **refused** Viewer is explained by a plain sentence in the UI language, with the raw refusal code (for example `stale-descriptor`) shown beneath it for support.
- Only the visible Viewer is probed.
- Slow is not dead. A probe that times out is only a miss: the Viewer shows **disconnected** after 3 failed probes in a row *and* 15 s since its last answer. Each further timeout doubles the probe's timeout, from 2.5 s up to 5 s, so a hung Viewer (its port open, nothing answering) shows **disconnected** about 15 s after its last answer (probes of 2.5 s, 5 s and 5 s, one poll apart).
- A refused connection is not slow. A connected Viewer shows **disconnected** at a refusal that follows another failed probe, whether that one was refused or timed out; a single refusal right after an answer is tolerated. A Viewer that is not yet connected shows **disconnected** at its first refusal.
- When a lost Viewer answers again and the iframe still holds the same document that proved the same descriptor, that document is challenged again instead of reloaded (the Viewer server signs the proof, so only the same instance can answer). It stays **disconnected**, and gets nothing, until a fresh proof verifies; then the overlay clears, and the design, selection and camera are still there.
  - A probe that times out while that proof is being signed or verified leaves the challenge alone; only the 5 s challenge timeout decides whether the proof was late. A refusal, a replaced document or a changed descriptor withdraws it.
  - A challenge left unanswered (or answered late) is asked again, with a fresh nonce, on a later probe that answers, at most 2 more times; then the iframe reloads. A bad proof or a replaced document reloads it at once, and a changed descriptor is decided as in the table below (a new instance restarts the entry); the old document is never connected for it.
- A new URL switches to that URL's pool entry.

**Several descriptors for one cached URL.** A cached iframe is shown only for a descriptor its Viewer has not contradicted:

| Descriptor, compared with the cached entry | Result |
| --- | --- |
| Same URL, instance, pid and start time | Shown as is. |
| Names the instance the iframe announced in its last `ready` | Shown without a reload; the entry adopts this descriptor. |
| Started no later than the descriptor the entry was loaded for | Refused as `stale-descriptor`. The cached Viewer is neither shown, messaged, probed nor reloaded. |
| Newer, or no start times to compare | Treated as a restart: once the URL answers, the entry reloads. The reloading frame is not displayed and gets no messages until it announces itself. If it announces another instance, the result is `wrong-instance`: the iframe stays hidden and gets no context. The entry goes back to the descriptor that instance was confirmed for, and the Session whose descriptor names it reuses the iframe without another reload. While the same instance answers, the refuted descriptor is refused at once and never reloads the frame again. |

**Bridge rules:**

- Every inbound message must come from a pooled Viewer iframe's `contentWindow`, be delivered to that entry's boundary window, and carry that entry's exact origin. It must also be a known type with valid fields, and at most 4 KiB.
- Inbound types: `os-optics.auth.proof`, `os-optics.ready` (`{v, instance_id, page}`), `os-optics.selection` (`{v, instance_id, page, node_id?, stream?, auto?, case?, attempt?, context_id?, scope?}`). Every type but the proof is accepted only after the handshake.
  - `ready` records the page kind (`classic`, `live`, `tree`) and any `capabilities`. A Viewer that announces `layout` may name the layout in force (`layout: "workspace" | "presentation"`); another value is ignored, not refused (see **Header and Viewer layout**).
  - A proof for an instance other than the descriptor's is refused, and the focused Session shows `wrong-instance` instead of that iframe.
  - A Viewer that never proves itself is reloaded with backoff (10 s, 20 s, 40 s, then 60 s).
  - A single refused liveness probe after an answer, or timed-out probes for up to 15 s, are tolerated before the state becomes **disconnected** (see **States**).
  - A selection is accepted only from the visible Viewer once it has announced itself (`not-focused`, `not-ready` otherwise).
  - If a selection carries a `context_id`, it must be the context last sent to that Viewer for the current focus (`stale-context` otherwise).
  - A Viewer is **context-aware** once its `ready` lists `capabilities: ["context"]` or once it echoes a context. From then on, a selection without `context_id` is refused (`missing-context`), because it may have been produced for an earlier Session. A reload resets this until the next `ready`.
- Outbound types, all with `v: 1`: `os-optics.auth.challenge`; then, only to the visible, authenticated Viewer: `os-optics.select`, `os-optics.insets`, `os-optics.theme` (`{theme: "light" | "dark"}`), `os-optics.locale` (`{locale: "en" | "zh-CN"}`), `os-optics.layout` (`{layout: "workspace" | "presentation"}`, only to a Viewer whose `ready` announced `layout`) and `os-optics.context`. They go to its exact origin, through its boundary's relay.
- Theme and locale follow the host. Each is sent after every verified proof (the first one, a focus change that reveals a pooled Viewer, a reload or reconnect) and whenever it changes. The locale is the host's active locale mapped for the Kit ([kit#163](https://github.com/JunLin615/os-optics-kit/pull/163)): any `zh…` id becomes `zh-CN`, anything else `en`. The Viewer applies it without storing it.

**Focus context.** On every focus change the visible Viewer is challenged again (a new epoch: whatever it posts before the new proof is refused) and, once it proves itself, receives one Kit `os-optics.select` naming the focused Session's workspace or branch, also when several Sessions share its URL:

```json
{ "type": "os-optics.select", "v": 1, "branch": "dsh-…", "context": "/…/optics-repo/.agents/worktrees/dsh-…", "session": "session-…", "lineage": ["session-…"] }
```

`context` is the Session's working directory, or its workspace when they are the same; `branch` is sent when the runtime reports one. `selectNode(id)` adds `node_id`. The Viewer's `os-optics.selection` is reflected in the workbench's selection label (node, stream, or the live page's case and attempt).

**Whose design the Live view shows.** `session` is the focused conversation's id and `lineage` the Sessions it was rewound from (its parent while it is a rewind child, nearest first, at most 8; side children are conversations of their own). A helper Session (a subagent child) rolls up to the conversation that started it (`liveConversation`), whose id the host gives its commands as `DSH_OSO_ROOT_SESSION_ID`, so opening a helper shows the design its runs belong to. The Kit's `live run` records the conversation that publishes a run (`--session`, by default the shell's `DSH_OSO_ROOT_SESSION_ID`, then `DSH_SESSION_ID`), and a Live page that announces `capabilities: ["scope"]` shows only the runs of that Session and its lineage as this design: a new Session waits for its first visualization instead of showing another conversation's result, other conversations' cases are marked, and one the user holds is labelled a reference. Its selection echoes `scope` (`off`, `waiting`, `own`, `reference`), shown on the workbench root as `data-os-optics-scope`. A Live page without the capability (an earlier Kit) shows every design of the workspace; the header then says so (**Live shows every design in this workspace**, with the reason in its tooltip).

A Viewer that announces `capabilities: ["context"]` in `ready` (the test stub does; the Kit does not yet) also receives the fixture-level `os-optics.context` message:

```json
{ "type": "os-optics.context", "context_id": "ctx-7", "session_id": "session-…",
  "workspace_path": "/…/optics-repo", "workspace_name": "optics-repo",
  "working_directory": "/…/optics-repo/.agents/worktrees/dsh-…", "branch": "dsh-…" }
```

- `working_directory` is sent when it differs from the workspace.
- `branch` is sent when the runtime reports one: the worktree projection of the experimental forge bundle (observed on 0.2.2-rc.5 and 0.3.0-rc.2).
- A Viewer echoes `context_id` in `os-optics.selection` and announces that it does with `capabilities: ["context"]` in `os-optics.ready`.
- The payload, the echo and the capability are a fixture-level proposal; the Kit's v1 bridge carries the context in `select` instead. For a Viewer without the capability, the focus epoch above is the guard: a selection is accepted only after the proof that follows the focus change, which the Kit bridge sends before its first selection of that epoch.

## Project Viewers (contract C10)

A project (a workspace other than the OS Optics workspace, for example a folder the user added from the sidebar) gets its own Kit Viewer while a workbench window shows one of its conversations in a view with the Viewer (Command Center or Engineering View). Nobody has to start it: no prompt, command or manual start, and no switch to the OS Optics workspace.

- **Who starts it.** The OS Optics launcher (os-optics-agent `oso_launcher.py`, `ProjectViewers`: the desktop app's supervisor and the portable start), with the bundled Kit and the same checks as the OS Optics workspace's Viewer: `os-optics-kit view <home> --tree <project> --live --embed --ensure --no-open --port 0 --parent-origin <this start's workbench origin>`, then `verify_viewer` (the canonical descriptor at `<project>/.os-optics/run/viewer.json`, exactly that parent origin, the project's design tree, the authenticated instance check). The workspace gets a design-tree store (`.os-optics/VERSION`, through the Kit's API) when it has none; the home Project (`deliverable/project.json`, else the Kit's catalog-free starter in `.os-optics/run/viewer-home.json`) is never shown as the conversation's design: the embedded Live page is scoped to the conversation (`os-optics.select`) and shows its live runs (`os-optics-kit live run`, the project's `.os-optics/live`) and, under **TREE**, the project's design tree (`node commit`); before the conversation's first live run it shows the Kit's own waiting card.
- **When.** The workbench client holds a lease per Viewer pool (one per window while it shows a view with the Viewer) on the focused Session's workspace: `POST /api/os-optics.workspace-viewer {workspace_path, holder, want, retry?}` on the runtime's authenticated `/api` channel, at once, every 2 s while the Viewer is still coming and every 30 s after that. The plugin Host resolves that folder in the runtime's own workspace list (`resolveByPath`; an unknown folder is refused) and writes the leased projects (by the record's own folder and id; never the OS Optics workspace, which keeps the launcher's own Viewer), newest first and at most three, to `oso/run/viewer-requests.json` in the data folder (`OS_OPTICS_DATA_DIR`). The launcher's 1 s loop starts what is listed and stops what is not; it answers in `oso/run/viewer-status.json`, which the Host reads back: `starting`, `running`, `reused` (a healthy Viewer of the same project and input that the Kit's `--ensure` reused and that the launcher never stops), `off` (the Kit refused the folder, e.g. `EMBED_ENDPOINT_UNPROTECTED`), `refused` (`PROJECT_TOO_WIDE`: a whole drive or the home folder; `PROJECT_PRIVATE`: OS Optics' own folders; `PROJECT_MISSING`) or `failed` (after three failed starts in a row). The launcher tries a project it gave up on again only after seeing it off the list, so on `retry` (the pane's **Try again**) or a new lease the Host leaves it off until the launcher's status has dropped it, then lists it again.
- **For how long.** A lease ends when its window gives it back (Chat Only: at once, this window's lease only; the window's Viewer pool going away), when nobody renewed it for 120 s (the window closed or shows another project, so a quick return finds the Viewer still running), or when the workspace leaves the runtime's list; a project is listed while any lease on it lasts. The launcher stops a Viewer once its project is no longer listed (the process group on POSIX; CTRL_BREAK, then TerminateProcess after 2 s on Windows, where there are no process groups to signal; then it retracts the descriptor if it still names that instance) and stops all of them, and removes both files, when the app quits or the portable start ends. A plugin refresh keeps the list: the next Host adopts it, and leases nobody renews end as usual. A launcher start first clears an earlier start's list; the Host writes its list again whenever the file is missing while a project is listed.
- **What the pane says.** While the Viewer is coming: "Starting the 3D Viewer for this project…". When it cannot run there, the reason in that project, with what to do (a folder above it others can change, a whole drive, an OS Optics folder, a folder that is gone, a start that failed), the code and the launcher's reason folded away for support, and **Try again** where another try can help; after a failed try, that OS Optics is trying again; after 45 s, that it takes longer than usual; never "Back to OS Optics workspace". The OS Optics workspace keeps its own Viewer and sentences. Without the OS Optics launcher's project Viewers (`service: 'none'`: a plain runtime with this plugin) the pane keeps its plain sentences (a project Viewer appears when one is started there, and the way back to the OS Optics workspace). `data-os-optics-project-viewer` on `.osw-viewer` holds `<service>:<state>`; `projectViewer()` returns the same.
- **What is not trusted.** The pool reads and verifies the project's descriptor like any other (the rules above, unchanged). The launcher starts only the bundled Kit (`python -s -P -m os_optics_kit`: nothing from the project folder is imported or run) and only for a folder the runtime lists as a workspace.

Code: [`src/workspace-viewer-contract.ts`](src/workspace-viewer-contract.ts), [`src/workspace-viewer.ts`](src/workspace-viewer.ts) (Host), [`src/client/workspace-viewer-client.ts`](src/client/workspace-viewer-client.ts) (lease), [`src/client/project-viewer-pane.ts`](src/client/project-viewer-pane.ts) (pane). Tests: `test/unit/workspace-viewer*.test.ts`, `test/unit/project-viewer-pane.test.ts`, `test/integration/workspace-viewer.test.ts` (the route on the real runtime, and the real launcher with the real Kit when `OSO_AGENT_REPO` and `OS_OPTICS_KIT_VENV` are set), `test/e2e/viewer-project.spec.ts`.

## Agent layout requests (`ui.layout`)

The workbench follows the agent's presentation hints from the focused Session's `.os-optics/events.jsonl`, written by `os-optics-kit node layout docked|floating|minimized [--reason TEXT]`. It reads the file through the `workspace-files` Remote and never writes to it.

- **Tailing.** On attach it reads the last 64 KiB and drops the partial first line; after that it reads from its byte offset as the file changes (the Remote's change stream, with a 2 s poll if the stream fails). It starts again from the tail when the file shrinks, is replaced or removed, when the byte before its offset is not a newline, or on the Kit's rotation marker.
- **Lines.** A line over 4 KiB is skipped whole. Only lines of type `ui.layout` with `chat_mode` exactly `docked`, `floating` or `minimized` are used; any other value or malformed field is counted as invalid and never followed. `source` is `agent` by default (`agent`, `script` or `user`). `reason` is reduced to plain text (control and bidirectional characters removed, cut at 200 characters) and shown on demand from the header's **Agent layout** control.
- **Staleness.** An event holds for `ttl_s` seconds (default 600; a value above 86400 is invalid). A live event is timed from its arrival; an event replayed on attach is timed from its own time `t`, or from now when `t` is in the future. On attach only the newest fresh event of the tail applies; older and expired ones are ignored. Staleness is measured on the workbench's wall clock. The Kit stamps `t` with `SOURCE_DATE_EPOCH` when that is set, so in such runs replayed events count as stale and only live events apply. When the event in force expires and the presentation is still the one it set, the previous presentation is restored.
- **Pacing.** Events within 400 ms coalesce into the newest one, and two applied transitions are at least 1.5 s apart. Duplicate `seq` values from the same workspace's events file are ignored. The transition animates only under `prefers-reduced-motion: no-preference`.
- **Manual pin.** Choosing a mode by hand pins it. While pinned, agent and script events are held, not applied; the **Follow agent** button appears and applies the newest held event that is still fresh, then unpins. A held event belongs to the events file it came from: switching to a Session of another workspace forgets it. A reload also unpins. A `user` event applies even while pinned, and when it expires the pinned mode comes back. `applyUiLayout` stays a direct entry point that bypasses the follower.

## Programmatic surface

`globalThis.__OS_OPTICS_WORKBENCH__` is a frozen object with these members:

| Member | Purpose |
| --- | --- |
| `applyUiLayout({ chat_mode })` | Applies `docked`, `floating` or `minimized`. Any other field or value is refused with a reason and is never followed. |
| `layout()` | The current presentation state. |
| `viewer()` | Viewer state for the focused Session, the visible entry, the pool, evictions and diagnostic counters. |
| `selectNode(id)` | Sends `os-optics.select` with `node_id` and the focused context. |
| `layoutFollow()` | The `ui.layout` follower: pinned, the event in force and its reason, whether an event is held, and ignored counts by cause. |
| `followAgent()` | Same as the **Follow agent** button. |
| `observedInteractions()` | Evidence only: every pending approval or question seen in any Session. The workbench never answers one. |
| `runStatusHistory()` | Evidence only: the run statuses the workbench displayed. |
| `diagnostics()` | The About panel's **Copy diagnostics** text (see below). |
| `projectViewer()` | The OS Optics launcher's view of the focused project's own Viewer (contract C10): `{workspacePath, service: 'running' \| 'none', state?, code?, reason?}`, or undefined while not known (no lease, or the Host has no route). |
| `start()` | The Start view: whether it is shown, the model route (`loading`, `none`, `unusable` (another route works but the default model cannot), `ready`, `error`) and the last Test connection outcome. |
| `setStartOpen(open)` | Same as the **Start** button. |
| `testConnection({ provider?, model? })` | Same as **Test connection** (no argument: the default route). |
| `designStop()` | The **Stop all work in this conversation** bar's state for the focused conversation: `hidden`, `working` (helper count, whether the lead runs, a stop in flight) or `stopped`. |

## About and diagnostics

**About** in the header opens a small panel (`src/client/about.ts` decides its facts). By default it shows OS Optics (the mark, the name and "Optical design workbench"), the product **Version** exactly as the Host reports it (the launcher's `OS_OPTICS_VERSION`, pre-release suffix included, such as `1.1.0-rc.1`; "Development build" when the Host was not started by the launcher; "Not known" while it cannot be read; never made up), the visible **Viewer**'s status (with the refusal's sentence when the Viewer was refused), and the support controls: **Copy diagnostics** (focused when the panel opens, described by the note on what it leaves out) and **Close**. **Technical details**, a native disclosure collapsed each time the panel opens (Tab to it, Enter or Space toggles it), shows the plugin version, the Kit version and the visible Viewer's instance from its descriptor (or "Not known"). Neither part names the runtime the plugin runs on or shows that runtime's version. The labels are English and Chinese like the rest of the workbench. Escape anywhere in the panel, or **Close**, dismisses it and returns focus to **About**. **Copy diagnostics** copies a plain-text summary for a support request (its text and line keys, which the Agent's GUI check parses, did not change with this layout): the plugin version, the Viewer's status, instance and Kit version, plus locale, theme, presentation, the view, what the main cell shows (`Panel`), run status, the focused workspace and branch, any refusal and its detail, the pool size, the last endpoint read and the counts of rejected bridge messages. It is built from public fields only (never the endpoint's secret) and then redacted again: values of `secret`, `nonce`, `token`, `proof` and similar fields (also as the end of a longer key such as `access_token` or `client_secret`), bearer tokens and any run of 43 or more base64url characters become `[redacted]`; in URLs the userinfo (`user:pass@`), every query value and the fragment become `[redacted]`; and the user's home directory (`/home/<user>`, `/Users/<user>`, WSL's `/mnt/<drive>/Users/<user>`, `/root`, `C:\Users\<user>`) becomes `~`. Where the clipboard is unavailable, the text is shown for manual copying. Tests: `test/unit/about.test.ts` (which facts are default and which are technical, versions never made up, no runtime name or version in any state, en and zh), `test/unit/diagnostics.test.ts` (the text and its redaction) and `test/e2e/header-brand.spec.ts` (English and Chinese, light and dark, a 900 px and a 480 px window, the keyboard path, the copied text equal to `diagnostics()` line for line; the panel's whole text collapsed and expanded and the copied text contain the OS Optics version and none of "DeepSeek Harness", "Built on", "基于 … 构建" or the pinned runtime version).

## Develop and test

The tools are Node (a version the pinned runtime's `engines.node` admits; `package.json` repeats it) and npm. The package lockfile is self-contained, and resolves every `@deepseek-ai` package to the same version and integrity as `dsh/package-lock.json`. To move the runtime, follow [`dsh/README.md`](../../dsh/README.md#changing-the-pinned-runtime); it moves this package's pins too.

```sh
cd packages/dsh-plugin-os-optics
npm ci
npm run build          # lib/index.js (Host: project skills, policy, autonomy guard, team observer, Test connection, progress updates) + lib/client.js (browser bundle)
npm run typecheck
npm run test:unit      # node --test: endpoint, protocol, layout, locales, diagnostics, Viewer pool, unattended audit, onboarding
npm run test:smoke     # re-checks the pinned DSH facts the plugin relies on, incl. the versions of the shell's modules
npm run test:integration  # real `dsh web`: autonomy guard, product composition, progress updates; the real Kit Viewer and layout writer (skips without a Kit)
npx playwright install chromium
npm run test:e2e       # real `dsh web` (the pinned runtime) + mock model + Viewer stub, in Chromium
```

### Kit integration tests

`test/integration/kit-viewer.test.ts` starts the real `os-optics-kit view --embed` in a temporary workspace and checks:

- the descriptor's permissions and that it parses as `kit-v1`;
- that its `/api/embed/proof` answers verify with WebCrypto, and that wrong nonces, instances and origins do not; the route refuses another instance (409), a cross-site fetch (403) and a bad nonce (400);
- the pool's full handshake through a frame that relays challenges to the real server as `embed-bridge.js` does, ending with the context `select`, and that the secret never crosses a window;
- the real `node layout` writer's events, tailed from disk into the follower (replay, live event, pin and **Follow agent**).

Point it at a Kit with `OS_OPTICS_KIT_PYTHON` (default `python3`), `OS_OPTICS_KIT_PYTHONPATH` (for a checkout: `<kit>/tools`) and optionally `OS_OPTICS_KIT_PROJECT` (default: the checkout's `cases/detector-measurements/project.json`). Each test skips, with the reason, when that Kit cannot run it: no `view --embed` before kit#162, or no `node layout`.

With `OS_OPTICS_KIT_BIN_DIR` (a folder holding `os-optics`, `os-optics-kit` and their `python`), `real-kit.test.ts` drives a bound requirement (run publication, nodes, solutions, a derived requirement) and compares FAREMA assignments with the Kit, `run-publish.test.ts` publishes ordinary runs, `team-observer.test.ts` runs reviews, and `kit-shell.test.ts` runs a study with worker processes in the agent's sandboxed shell. With `OSO_AGENT_REPO` and `OS_OPTICS_KIT_VENV`, `workspace-viewer.test.ts` and `viewer-project.spec.ts` use the launcher's project Viewers. `OS_OPTICS_KIT_SOURCE` (`<kit>/tools/os_optics_kit`) lets a unit test compare the command table with the Kit's parsers. `OS_OPTICS_KIT_DELIVERY` (the `os-optics-kit` command) lets another replay the recorded delivery ledger with that Kit.

Hosted CI sets none of these on Linux, so it skips all of these tests there; its Windows run sets them for `workspace-viewer.test.ts` and `kit-shell.test.ts`. To check the Harness with the current Engine, Kit and Lens library, use clean checkouts of their `main` and the repository's

```sh
node scripts/check-upstream-mains.mjs --engine <os-optics> --kit <os-optics-kit> --lens <os-optics-lens> --agent <os-optics-agent> --e2e
```

It builds a wheel of each, installs them into a new environment, verifies that environment with the Kit's `mains_provenance.py`, runs the checks above with every variable set, and fails if a Kit test skips. `sources.json` and `summary.json` in its output folder record the commits, wheel hashes and results. It changes no pin.

`--sources <file>` takes the commits from a file instead, such as the `mains-report.json` of os-optics-agent:

```json
{"commits": {"os-optics": {"repo": "https://github.com/JunLin615/os-optics.git", "commit": "<40 hex>", "path": "<optional checkout that has it>"},
             "os-optics-kit": {"commit": "<40 hex>"}, "os-optics-lens": {"commit": "<40 hex>"}},
 "builds": {"os-optics": {"commit": "<40 hex>", "path": "<wheel>", "sha256": "<64 hex>"}}}
```

Each commit is checked out into the output folder, so a checkout named by `path` may be dirty or on another branch. A wheel in `builds` (optional) is verified and installed instead of a new build. `--engine`, `--kit` or `--lens` replaces one entry with a clean checkout.

| Option | Use |
| --- | --- |
| `--plan` | Print the inputs and steps and write `plan.json`; nothing is fetched, built or installed |
| `--checks install` | Stop once the environment is installed and verified |
| `--checks typecheck,unit` | Build the plugin and run only these; also `build`, `smoke`, `integration`, `e2e` |

An uncommitted edit, a missing component or a wheel with another hash is refused; nothing falls back to a published package. If the Kit's `os-optics` range excludes the selected Engine, `install` fails and says so: give the check wheels that agree through `builds`.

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
| `viewer.spec.ts` | Boundary and Viewer iframe constraints, including the boundary's `frame-src`. The bridge in both directions. Forged messages from the Viewer origin rejected by source. A real Viewer posting to `top` instead of its parent rejected as `wrong-receiver`. No popup or top navigation. Disconnected state and recovery on the same port. A restarted Viewer on a new OS-assigned port followed. Refused and missing endpoints, including `localhost` and `[::1]` (`unsupported-host`) and the DSH page's own origin (`host-origin`). |
| `boundary.spec.ts` | Endpoint refusal: `localhost` (on the live Viewer's port and on a trap's), `[::1]` (two spellings) and non-loopback descriptors are refused, and nothing is requested from them; the same URLs fetched by the page reach each detector (controls). Redirect refusal on both paths, each to another `127.0.0.1` port, `localhost`, `[::1]` and an external name. Probe: such a Viewer URL is refused as `redirect`, and the probe received the 302. Frame: a redirect served only to the iframe navigation, which the probe never sees, is blocked. So are Viewer self-navigations (location, meta refresh, link) to those targets or a `data:` URL. Both show **refused** `navigation-blocked`, with no reload loop. Trap servers on `127.0.0.1` and `::1`, sharing one OS-assigned port, record every request, so `localhost:<trap port>` reaches a trap (with that Host header) whichever address Chromium uses. The external name is mapped to the trap by Chromium's host resolver rules, so even a followed redirect hop stays local and is recorded, and no DNS query leaves the machine. Every direct non-loopback request is also intercepted and aborted. Each detector is checked with a control. No blocked destination is requested, no popup opens, no cookie reaches the Viewer and the page does not navigate. A same-origin redirect stays inside the boundary. A direct Viewer reconnects after a same-port restart and after a restart on a new OS-assigned port, with the boundary's `frame-src` re-pinned to the new origin. |
| `navigation.spec.ts` | One navigation rule, through the host's own controls only, never an OS Optics entry: startup, reload and a second window open on the workbench with the current Session row selected and the view kept per workspace; clicking the active Session row keeps the same Viewer iframe (no reload) and an expanded step, which also survive the view switch with the draft; the switch is there in all three views; New session (and the brand) reusing the blank keeps the workbench; a workspace stored as Chat Only opens without a frame or endpoint read; a search result opens an older Session in the workbench; Plugins and Settings stay until left, with no endpoint read behind Plugins; there is no OS Optics panel row, and the More menu's import shows the workbench from Plugins; archiving the current Session leaves the workbench without a Session; a file reference opens the right panel beside the workbench, which stays usable, and closing it gives the Viewer its width back with the same iframe; at a narrow window (< 768 px) the sidebar opener does not cover the workbench header. |
| `attribution.spec.ts` | Conversation attribution of the Live view against the stub (announcing `scope`, page `live`): A -> B waiting -> B published -> A -> B in one workspace, each focus naming its Session in `os-optics.select` and the echoed scope on the workbench; cross-workspace, each workspace's Viewer hearing only its own Sessions and keeping their designs; the header chip for a Live page without `scope`, in English and Chinese. |
| `multi-session.spec.ts` | Covers several Sessions, switched only through the host's session rows and **New session in** buttons. The scenarios are listed below the table. |
| `onboarding.spec.ts` | The Start view opens itself without a usable route (a route whose key is missing) and names the missing key; with a keyless default next to a working route it warns instead of saying ready, Test connection agrees, and choosing the working model in the chat box's model menu turns it ready; it stays once the key is saved and Test connection passes; a later page load does not open it. Each provider card reports its class in English and Chinese against the mock's connection probes (`/probe/<name>/…`: 401, unknown model, refused port, slow answer, text without tool call, 429). The entry points leave unsent drafts (no turn, no model request); the fourth entry reads **See an example** and asks a Viewer with the `examples` capability, and reads **Show the Viewer** and only reveals one without it. EN/zh, light/dark screenshots go to `OS_OPTICS_HO_EVIDENCE` when set. |
| `progress-updates.spec.ts` | With the product composition, a new Session starts on the lead and its requests carry the progress guidance. An update written in the same reply as a tool call is readable in Command Center, Engineering View and Chat Only, in each of the four work-details modes, while the turn is running (header `running`, final answer not yet there) and after the turn, above the final answer beside the folded work group. "Final answer only" (the user's setting) hides it after folding. Screenshots of every view and mode go to the test's output folder. |
| `project-skills.spec.ts` | The plugin's Host module activates in the real runtime. Skills in `.os-optics/skills` show up in that project's Session only; shared project, user-level and `.os-optics` copies of one name resolve in the documented order; a skill added later appears without a restart and stays out of the other project. |

The `multi-session.spec.ts` scenarios:

- **Overlap.** Overlapping delayed tasks run in two workspaces, each with its own Viewer on an OS-assigned port. Each task keeps running while unfocused. The visible Viewer follows focus, and returning to a Viewer shows the same iframe element with no reload. A draft survives focus and layout changes. A reply the hidden Viewer sends late is refused, and so are replies built for its earlier context once it is visible again.
- **Branches.** Two Sessions of one git workspace run overlapping tasks. Both are created with **New session in optics-repo**; the second ticks the forge **New worktree** checkbox, shown inside the workbench, before its brief. Focus moves between them through their session rows while both run; neither is interrupted. They share one Viewer: the same iframe, a context naming the branch, and late replies built for the other Session's context are refused. The main checkout's HEAD and every existing ref stay as they were; the only new ref is the Session's own `dsh-…` branch.
- **Eviction.** A fifth Viewer evicts the least recently used hidden one.
- **Two tabs.** Focus, Viewer and presentation stay independent in two tabs.
- **Descriptors.** A stale, mismatched or dead descriptor never shows the wrong Viewer and never evicts a cached one. A descriptor without start times that names another instance reloads the live Viewer once; after that its Session is refused without further reloads.

### The unattended audit

`test/support/unattended-audit.ts` is pure and unit-tested with synthetic traces (`test/unit/unattended-audit.test.ts`). It scans the root Session trace and, recursively, every child Session's trace (by its header's `parentSession`; a fork child only after its inherited prefix). Any of these fails the run:

- **Input.** More or fewer than the one brief in the root. A further user message into a child, or a steer. A `retry`, `user-question-reply`, `user-approval`, `plan-mode` or `model-selection` message. The plugin's own notices (`os-optics-team-checkpoint`, `os-optics-review-check`, `os-optics-team-child-failed`, `os-optics-team-corrective`, `os-optics-delivery-review`) are automated and never count. Any `command/run`, action-card decision, `approval/asked` or `approval/decided`.
- **Questions.** `ask_user_question` or `exit_plan_mode` as a `tool/call` or as a code-dispatched sub-call (`tool/ptc-dispatch-start`, `tool/ptc-dispatch`). A tool call or sub-call that never settled. Plan mode becoming active. A goal paused, resumed or blocked.
- **Policy.** `permission/preset`, `sandbox/mode`, `approval/policy` or `model/selection` written after the first turn started.
- **Resume.** In the root Session, `session/end-seed` or a `request/header` with reason `resume` after the first turn started. In a child, the runtime writes these itself (a fork seed, or a message from its parent), so they are not counted; a person reaching a child shows up as a further user message.
- **Unfinished work.** A background job (`job/registered`) that never settled, or a non-empty `queue` in `session/state` or `session/wait`.
- **Terminal outcome.** A turn without `turn/end`. A `turn/end` that is not `completed`: `error` and `max-tokens` are failed, `aborted`, `blocked` and `interrupted` are interrupted, and any other kind is unknown.
- **Live state.** `pendingInput` not empty, `running` not false, `session/wait` not `idle`, an active plan or question projection, or an offered continuation. Also anything the workbench saw pending, any trusted input after submission, or a second page.

An approval request fails even when the policy rejected it without asking. That makes this check stricter than Track 1's audit under its `approval: never` overlay.

## Known limits

**Start view.** The Models page's editor state is its own, so the Start view cannot open a particular provider's editor; its steps name the page's buttons instead (observed on 0.3.0-rc.2). The runtime's own first-run key dialog (`ui-settings-models` `credentialOnboarding`, on by default) is a composition setting outside this plugin. The example design depends on the Viewer: without the proposed `examples` capability it shows whatever the workspace's Viewer shows (the launcher's starter design until a project is delivered). Prescription import relies on the composer's own attachments; the plugin has no file picker of its own.

**No Desktop coverage.** DSH Desktop is not tested here. Observed on 0.2.2-rc.5: there was no Linux Desktop build, and the upstream packaging documented Linux as unsupported. Observed on 0.3.0-rc.2: upstream builds a Linux Desktop package for test feeds only, and Windows and macOS packages need those hosts, so the Desktop status has to be re-measured per platform (Windows and macOS first). Source reading shows that Desktop serves the app from `dsh-app://app/` without a CSP, so the Viewer CSP must allow `dsh-app:` as a frame ancestor. Per-window behaviour is tested with two browser tabs, not two Desktop windows.

**Branch Sessions need the forge bundle.** Core DSH has no branch concept (observed on 0.2.2-rc.5 and 0.3.0-rc.2). `@deepseek-ai/dsh-experimental-forge-bundle` is installed with the runtime but disabled by default. It provides:

- the worktree service;
- the **New worktree** option in the hero (`conversation.hero.options`);
- the `forgeWorktree` projection that names the branch.

On the first prompt of a Session with the option ticked, it runs `git worktree add -b dsh-<id>` from the chosen base into `<repo>/.agents/worktrees/<branch>`. It then moves the Session's working directory there. It never switches the main checkout, and the new branch is the only ref it creates. It needs a git checkout with at least one commit, and the option is hidden otherwise.

The multi-session test enables the bundle once at setup through the plugin manager's `setBundleEnabled` Remote, which applies at once. After that, every Session is created and focused through the host UI. The workbench reads the branch from `forgeWorktree` and the worktree from the `workingDirectory` projection. Without the bundle, two worktrees registered as separate workspaces still get distinct workspace paths, but no branch name.

**The pool is lost on a global page** (#12). The pool lives in the workbench. If the user opens another main panel (**Plugins**, **Automation tasks**), the workbench unmounts and its iframes are released; picking a Session loads them again. An expanded step is lost the same way, and when the user switches to another Session and back (the runtime keeps step disclosure in the mounted conversation only). A window-lifetime pool would need a DOM position that never moves, because reparenting an iframe reloads it.

**The right panel narrows the Viewer.** The runtime's right panel keeps 400 px for the centre column; in Command Center and Engineering View that column holds the chat and the Viewer, so at a 1400 px window with the sidebar open the Viewer is about 180 px wide while a file is shown beside it (measured by `navigation.spec.ts`). Closing the panel, or Chat Only, gives the room back.

**Only `127.0.0.1` Viewers are embedded (v1).** A Viewer that advertises `localhost` or `[::1]` is refused, not translated.

**IPv6 DSH parents are unsupported** (#15). Chromium rejects `http://[::1]:*` in `frame-ancestors` ("does not support the source expression"), so a Viewer cannot authorise a DSH page served from `[::1]`. Serve DSH from `127.0.0.1`, `localhost` or `dsh-app:`; the OS Optics launcher binds `127.0.0.1`. The Kit's `--parent-origin` and the test stub's `frame-ancestors` list therefore name IPv4 and `localhost` parents only.

**A same-origin navigation can receive up to 10 s of messages.** The pool learns of a navigation inside the Viewer origin only from the new document's `load` event. A new document from the Viewer's own server could receive `select`, context, theme, locale or insets posted after it committed and before that event, but only within 10 s of the last verified proof (see Proof freshness). That document is served by the same Viewer process that proved the secret; a frame navigating outside the origin is stopped by the boundary.

**The handshake trusts the descriptor file.** The secret is as private as `.os-optics/run/viewer.json` (mode 0600 in a 0700 directory, on the same account). A process of the same user that can read it can impersonate the Viewer; that is outside this boundary. The proof is bound to the origin, so it cannot be replayed to another port.

**Tree-page selections are not yet sent.** The Kit bridge reflects the classic and live pages' selection. The design-tree page reports its selection only once it dispatches `os-optics:selection-changed` (kit#161 and kit#137).

**The destination boundary is verified in Chromium only.** It is verified on DSH Web in Playwright Chromium. It has not been run on DSH Desktop, whose Electron renderer is Chromium-based but serves the app from `dsh-app://app/`; the boundary document would inherit that origin. It has not been run in other browsers either.

**Product identity outside the workbench.** The browser title (`dsh web`; the desktop app sets its own) and the agent's system prompt still say DeepSeek Harness. Those belong to the launcher and composition work, not this plugin.
