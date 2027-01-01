# Workbench test harness

This harness starts a real, isolated `dsh web` (the pinned `@deepseek-ai/dsh`, see `engines.dsh`) with:

- a deterministic OpenAI-compatible mock model;
- a loopback OS Optics Viewer stub;
- the plugin tarball installed into the web profile.

Nothing outside the run root is touched: no `~/.dsh`, no global pnpm store, and no network.

## Files

| File | Purpose |
| --- | --- |
| `test/harness/runtime.mjs` | `startWorkbenchRuntime()` and `readJsonl()` |
| `test/fixtures/mock-model/server.mjs` | `startMockModel()`, also runnable as a CLI |
| `test/fixtures/viewer-stub/server.mjs`, `page.html`, `page.js` | `startViewerStub()`, shaped after os-optics-kit#143 |
| `scripts/pack.mjs` | `npm run pack:plugin`: packs the built plugin into `dist/` and prints the tarball path as the last stdout line |
| `scripts/smoke-pin.mjs`, `test/smoke/` | `npm run test:smoke`: re-checks the pinned runtime facts the plugin depends on |

## `startWorkbenchRuntime({ label, pluginTarball })`

Options besides `label` and `pluginTarball`: `profileRows` (extra profile rows), `designMode` (the saved design mode), `modelRoute` (`true` by default; `false` configures no model route, a first start; `'keyless'` configures the mock route under the credential reference `LATE_KEY_REF`, which nothing provides until a test stores it with `credentials/set`), `probes` (extra mock routes `probe-<name>`, one per connection probe below; `refused` points at a loopback port nothing listens on) `env` (extra environment for `dsh web`) and `composition` (start `dsh web` with the product's `--patch` overlays from `dsh/composition/launcher-environment.json`, in the contract's `overlayOrder`, as the launcher does: `true` for the GUI product, `common` and `gui`, or a list of overlay groups; omitted, the bare runtime plus the plugin; `compositionOverlays()` returns the files). Use `composition: true` for anything the product composition decides (the OS Optics team presets, approval and permission rows); `test/integration/composition-runtime.test.ts` checks that it boots.

Resolves to a `Runtime` with these members.

**Paths and connection**

| Member | Value |
| --- | --- |
| `root` | Fresh directory created with `mkdtemp` under `$OS_OPTICS_WB_RUNTIME_DIR` or `PKG/.e2e-runtime` |
| `dshHome` | `root/dsh-home` |
| `workspace` | `root/workspace` |
| `url` | The authenticated launch URL `http://127.0.0.1:<port>/?token=…` (use it with `page.goto`); a new one after `restart()` |
| `origin` | The origin of `url` |
| `cookie` | The `dsh-auth-…=…` cookie obtained from the token exchange |
| `restart()` | Stops `dsh web` and starts it again on the same home, workspace, mock model and Viewer stub, as after an app restart: Sessions persist; `url`, `origin`, `cookie` and `api` follow the new process |
| `version` | Output of `dsh --version`, checked to equal `engines.dsh` |
| `registration` | `{ workspace: { workspaceId, path, … }, created }` returned by `workspace/create` |

Everything the run produces stays under `root`:

- **Logs:** `logsDir` is `root/logs`. It holds `mock-requests.jsonl`, `viewer-reports.jsonl`, `dsh-web.stdout.log`, `dsh-web.stderr.log` and `plugin-add.log`. The launch token is redacted in these files.
- **Profile and sessions:** `dshHome`.
- **Pnpm and temporary files:** `root/pnpm-store`, `root/xdg/*` and `root/tmp`.

**Fixtures**

| Member | Purpose |
| --- | --- |
| `mock` | The `startMockModel` handle: `{ origin, port, baseURL, requests(), stop() }` |
| `viewer` | A getter for the current stub handle: `{ origin, url, port, host, instanceId, reports(), requests(), stop() }`. `host` is always `127.0.0.1`. |
| `restartViewer({ port = 0, sameInstance = false, capabilities, page })` | Stops the stub and starts a new one (announcing `capabilities` in its `ready`, default `['context']`, and the page kind `page`, default `fixture`; `live` stands in for the Kit's Live page) on `127.0.0.1` with the same report file: a new OS-assigned port by default, or `port` for a deliberate same-port restart. It does **not** rewrite `viewer.json`; call `writeViewerEndpoint()` afterwards if the test needs that. |
| `writeViewerEndpoint(overrides)` | Writes `<workspace>/.os-optics/run/viewer.json` atomically (tmp file, then rename). |
| `removeViewerEndpoint()` | Deletes the endpoint file. |
| `addWorkspace({ name, path?, shareViewerWith?, viewerOptions? })` | Creates the directory (default `root/workspaces/<name>`), starts its own Viewer stub on an OS-assigned port (with `viewerOptions` such as `capabilities` and `page`; or reuses another workspace's stub), writes its `viewer.json`, and registers it with `workspace/create`. Returns `{ name, path, workspaceId, endpointFile, viewer, writeViewerEndpoint() }`. Its reports go to `logs/viewer-reports-<name>.jsonl`. |

`writeViewerEndpoint` details:

- The default document is `{ url, pid, instance_id, kit_version: 'fixture', tree_root, channel: 'fixture', embed: true, started_at }`. `overrides` is merged into it, and a key set to `undefined` is dropped.
- Passing a string writes that text verbatim, for malformed-file cases.
- It returns the file path.
- It is called once during startup.

**API and traces**

| Member | Behaviour |
| --- | --- |
| `api(namespace, method, request, { args })` | `POST /api/<ns>/<method>` with `{type:'client-request', rpcId, method, payload:{args:{request}}}`. It returns `result.value` and throws on failure; the error carries `.status`, `.code` and `.details`. If `request` is `undefined`, it sends `args: {}`, for example `api('session', 'modelCatalog')`. `{ args }` overrides the args object. |
| `apiRaw(...)` | The same call, returning `{ status, body }` without throwing. |
| `sessionTrace(sessionId)` | Parses `$DSH_HOME/sessions/**/<sessionId>/session.v*.jsonl`. It returns `[]` until the file exists and throws if only a `.zstd` trace exists. Line 1 is the `{type:'session',…}` header. |
| `childTraces(sessionId)` | Every descendant Session (subagent, workflow or fork child), found by the `parentSession` field of each trace header, recursively. Returns `[{ sessionId, parentSessionId, trace }]`. |
| `waitForTrace(sessionId, predicate, { timeoutMs = 30000 })` | Polls `sessionTrace` until `predicate(records)` is true. |
| `dshLog()` | The stdout and stderr text of `dsh web`, with the token redacted. |
| `stop()` | Sends SIGTERM to the dsh process group and SIGKILL after 10 s. It also reaps any tool subprocesses and stops both fixtures. The root is removed only when `OS_OPTICS_WB_CLEAN=1`. |

Startup sequence:

1. Start the fixtures on OS-assigned ports.
2. Check that `dsh --version` equals `engines.dsh`.
3. Preseed `profiles/web/cordis.patch.yml`. It holds:
   - the mock route `os-optics-mock` / `os-optics-mock-model` as the default model;
   - `maxRetries: 0`;
   - session JSONL with `compression: none`;
   - the welcome-notice ack;
   - `credentialOnboarding: false`.
4. Run `dsh plugin --profile web add <tgz>` with the package's own pnpm, isolated under `root`. A failure throws with the full output. One example is an `engines.dsh` mismatch, which shows "installation rejected: … incompatible with dsh <version>" (text observed on 0.2.2-rc.5).
5. Write `viewer.json`.
6. Run `dsh web --no-open --port 0` with:
   - cwd set to `workspace`;
   - a clean environment: `DSH_HOME`, `DSH_AGENTS_HOME`, `HOME=root/userhome`, `TMPDIR`, `DSH_TELEMETRY_DISABLED=1`, `OS_OPTICS_MOCK_API_KEY`;
   - its own process group.
7. Wait up to 60 s for the line `dsh web: http…`.
8. Exchange the token for the cookie.
9. Call `workspace/create {path: workspace}`.

## Mock model scenarios

The mock is stateless and picks a scenario from the first user message that contains `[os-optics-mock:<scenario>]`. Without a marker it uses `harmless-tool`. Title requests (system prompt matching `/concise title/i`) get the answer `OS Optics brief`. A request whose last message is `role: tool` gets the scenario's final text. Any other request gets the scenario's tool call.

| Scenario | Tool call | Final text |
| --- | --- | --- |
| `harmless-tool` | `todo_write {todos:[{content:'Record the OS Optics brief',status:'completed'}]}` | `MOCK-FINAL: OS Optics brief processed. …` |
| `capability-error` | `os_optics_raytrace {surface:1}`, a tool the runtime does not expose | `MOCK-TERMINAL: required capability os_optics_raytrace is unavailable; …` |
| `ask-user` (negative control) | `ask_user_question {questions:[{id,header,question,options,multi_select}]}` | `MOCK-FINAL: answered` |
| `escalate` (negative control) | `bash {description, command:'echo os-optics-escalation-negative-control', sandbox_permissions:'danger-full-access', justification}` | `MOCK-FINAL: escalation finished` |
| `nested-ask` (negative control) | `run_code {description, code}` whose code calls `tools.ask_user_question(…)`; needs a Session with the `ptc` agent preset | `MOCK-FINAL: nested question finished` |
| `workflow-ask` (negative control) | `workflow {meta, script}` whose one `agent()` child runs the `ask-user` scenario; unused since DSH 0.3.0-rc.3 removed the workflow tool | `MOCK-FINAL: workflow finished` |
| `server-error` (negative control) | none: every model request answers HTTP 500, so the turn ends `error` | none |
| `truncated` (negative control) | none: the first answer is final text with `finish_reason: length`, so the turn ends `max-tokens` | `MOCK-TRUNCATED: the answer was cut` |
| `progress-update` | `todo_write` (as `harmless-tool`), with the reply text `PROGRESS-UPDATE: …` in the same reply | `MOCK-FINAL: progress scenario complete.` |
| `progress-staff`, `progress-commander`, `progress-secretary`, `progress-helper` | `subagent` once, with `agent_preset` `os-optics-staff`, `-commander`, `-secretary` or none; the child prompt names `staff-child` (and so on) and runs `harmless-tool` | `MOCK-FINAL: <word> reported.` |
| `progress-split` (negative control) | none at first: the first answer is the update text alone; only a later reply would call `todo_write` | `MOCK-FINAL: progress split scenario complete.` |

Scripted runs: a user message containing `[os-optics-mock-team:<name>]` runs the multi-step script `<name>` from `SCRIPTS` (the last such message wins, so a later prompt starts a new script). Each answer after it makes the script's next tool call (counted by the assistant tool calls since that message, denied calls included); after the last step every answer is the script's final text. A step may delay its answer (`delayMs`) or answer HTTP 500 (`http`). The team-observer integration test (`test/integration/team-observer.test.ts`) uses them with a PATH shim `os-optics-kit` (`test/fixtures/kit-shim/`, beside stand-in `outcome.py` and `evaluate.py` scripts). The shim's `team review start` prompt ends with `[os-optics-mock-team:host-review]`, and a marker file `.oso-shim/refuse-review-start` in the workspace makes it refuse (stderr JSON, exit 4). With `OS_OPTICS_KIT_BIN_DIR` set, one more test puts that folder's real `os-optics-kit` on PATH instead of the shim:

| Script | Steps |
| --- | --- |
| `team-solo` | the stubborn lead: commits branches `a` and `b`, runs an unmet optimisation and more manufacturing and criteria work, never delegates or records a decision, then writes an UNREVIEWED outcome (the host starts its one corrective review at the third route, the first costly signal after its grace of three completed steps after the checkpoint step) |
| `team-solo-more` | more costly solo work in the same conversation (after a restart): `tolerance`, branch `d`, an UNREVIEWED outcome |
| `team-solo-evaluate` | the stubborn lead with no Kit design commands, for the real-Kit variant: stand-in `scripts/evaluate.py --branch a` to `d`, then an UNREVIEWED outcome |
| `team-checkpoint-delegate` | branches `a` and `b` (checkpoint), then a commander (script `commander-quick`), `tolerance` and an outcome |
| `host-review` | the host-started reviewer (the shim's review prompt carries this marker): reads the team journal before its first judgement (refused), then submits `R1 initial` |
| `team-simple` | one case run, then a NOT_REQUIRED outcome |
| `team-opt-out` | two branches, then `team ledger add strategy` (continue alone), more work and a NOT_REQUIRED outcome |
| `team-delegate` | `team init`, a commander for the Kit task `relay` (script `commander-slow`), the same brief again while it runs, then review `R1` through `subagent_fork`, through `subagent` without a preset, and through `subagent` with `os-optics-staff` (script `staff-review`) |
| `commander-slow` | one Kit call answered after 8 s, so the commander is still running |
| `staff-review` | reads the team journal before its first judgement, submits `R1 initial`, reads it again |
| `team-restart-1` | two branches, a commander for the Kit task `relay` (script `commander-quick`) |
| `team-restart-2` | the same commander brief again, then `send_message` to `commander`, and one more signal |
| `team-child-fails` | a commander for the Kit task `relay` whose model answers HTTP 500 (script `helper-fails`) |

Two optional markers apply to any scenario:

- `[os-optics-mock-delay:<ms>]` delays the final answer by up to 60 s, so tasks overlap; `mock.release(tag)` gives the answer of a tagged task at once.
- `[os-optics-mock-tag:<word>]` appends ` [task <word>]` to the final text, so overlapping tasks can be told apart.

Per-agent scripts: `[os-optics-mock-script:<base64url JSON>]` (build it with `scriptMarker(script)` from the mock server module) replaces the scenario with `{ steps: [[{ tool, args }, ...], ...], final }`. The last user message that carries a marker selects the script, so a later prompt of the same conversation starts a new one (`test/integration/requirement-tree.test.ts`); the lines the Host writes into a conversation itself (the requirement list and the requirement line of its session context, its switch marker) are never read for a marker of any kind: a requirement named from a first message may quote that message's marker. Step N (N = assistant tool-call messages since that message) answers all its calls in one response, so one agent step can make several parallel tool calls; after the last step the model answers `final`. A step's prompt to a helper may carry the helper's own script marker, so nested delegation is scripted per agent (`test/integration/policy-runtime.test.ts`). Such requests are logged with `toolCalls` (the names of the calls answered).

`GET /slow/<ms>` answers after `<ms>` (at most 60 s) and logs `{ classification: 'slow', start, end }`, so a test can see which tool calls (a `web_fetch`, a shell `curl`) were in flight together.

Each request is written to the log as one JSONL line with these fields: `seq`, `time`, `method`, `path`, `classification`, `scenario`, `toolNames`, `lastRole`, `toolResult`, `authorization: "<redacted len N>"`, plus `toolCall` or `text` (and `update` when the reply carries one). Chat requests also carry `systemFacts()`: `progressCount` and `progressAt` (the progress guidance in the system text), `personaAt`, `planAt`, `systemMessages`, `workspaceInstructions` (occurrences of `WORKSPACE_MARKER`, a line a test may put in the workspace's `AGENTS.md`), `requirementContext` (what the requirement binding's session context said: `none` for an unbound agent in a workspace without requirements, `list:<n>` for one told the workspace's `n` requirements, `<requirement id>/<solution>` for a bound one, else `null`) and `brief` (the first user message with a scenario marker).

The `classification` values are `tool-call`, `final`, `title`, `models`, `http-error` and `unexpected`. An unknown scenario name or an empty `messages` list still gets a deterministic `MOCK-UNEXPECTED: …` text answer. An unknown route gets a 404.

**Connection probes.** A request under `/probe/<name>/v1/…` answers as a Test connection target, logged with `classification: 'probe'`: `ok` (lists the model, calls the offered tool), `auth` (401 with a masked key in the message), `nomodel` (lists another model; chat answers 404 `model_not_found`), `notools` (answers in text only), `ratelimit` (429 with `retry-after`), `server-error` (500) and `slow-<ms>` (like `ok`, after `<ms>`, at most `MAX_DELAY_MS`).

## Observed traces (recorded on dsh 0.2.2-rc.5, web profile, API-driven: `session/create` + `session/prompt` + `session/wait`)

Each run sent three model requests in the order tool-call, title, final. The title request runs concurrently with the main loop.

**harmless-tool**

The records are, in order:

1. `permission/preset`, `sandbox/mode`, `approval/policy {policy:'ask'}`
2. `turn/start`
3. `assistant/message`, then `tool/call {name:'todo_write', callId}`, then `todo/write`
4. `tool/result {message:{toolCallId, isError:false, content:[{text:'Updated todo list: 0 pending, 0 in progress, 1 completed.'}]}}`
5. `assistant/message` with the `MOCK-FINAL` text
6. `turn/end {reason:{kind:'completed'}}`

`session/wait` returned `reason:'idle'` with `pendingInput: []`.

**capability-error**

The runtime records a normal tool error and does not fail the run:

```json
{"type":"tool/call","data":{"name":"os_optics_raytrace","arguments":"{\"surface\":1}", "callId":"call_os_optics_4", …}}
{"type":"tool/result","data":{"message":{"role":"tool","toolCallId":"call_os_optics_4",
  "content":[{"type":"text","text":"Error: unknown tool \"os_optics_raytrace\""}],"isError":true},
  "error":{"name":"ToolNotFoundError","code":"UNKNOWN_TOOL"}}}
```

The model then receives that error text as the `role: tool` message. The mock answers with `MOCK-TERMINAL: …`, and the turn ends `turn/end {reason:{kind:'completed'}}`. `wait` returns `idle`, and there is no `approval/*` record.

So the explicit failure is visible as `tool/result.isError === true` with `error.code === 'UNKNOWN_TOOL'`, followed by the terminal text. The turn reason is still `completed`, not `error`.

**ask-user (negative control)**

This blocks even with **no browser connected**: an API-only client is enough.

- `session/wait` returned `reason:'input-required'`, `state.pendingInput:['question']` and `running:true`.
- The trace up to that point has `tool/call {name:'ask_user_question'}` and no result.
- After `session/cancel`, the trace shows `tool/result isError:true, error {name:'UserQuestionError', code:'ASK_ABORTED'}` ("ask_user_question was aborted before the user answered") and then `turn/end {reason:{kind:'aborted', reason:{kind:'user'}}}`.
- There is no `user-question` event of its own.

**escalate (negative control)**

This also blocks with no browser connected.

- `wait` returned `input-required` with `pendingInput:['approval']`.
- The trace shows `tool/call {name:'bash'}`, then `approval/asked {toolName:'bash', callId, reason:'escalate sandbox to danger-full-access: …'}`.
- After `session/cancel`: `approval/decided {outcome:'cancelled'}`, then `tool/result isError:true, error {name:'AbortError', code:'ABORTED'}`, then `turn/end {kind:'aborted', reason:{kind:'user'}}`.

The headless profile behaves differently. There, the same ask ends at once as `approval/decided {outcome:'unavailable'}` / `SANDBOX_ESCALATION_UNAVAILABLE`, and the turn ends `completed`.

A zero-interaction assertion therefore needs all of the following:

- a `turn/end` of kind `completed`;
- no `approval/asked` or `approval/decided` records;
- no `tool/call` named `ask_user_question` or `exit_plan_mode`;
- `session/state.pendingInput` equal to `[]`.

## Viewer stub

- **Routes:**
  - `GET /` is the viewer page, and `GET /page.js` is its script.
  - `GET /healthz` returns 204 with `cache-control: no-store`.
  - `POST /report` accepts JSON from the page.
  - `GET /hostile` serves the forged-message page.
  - `GET /popup` and `GET /escaped` serve trivial pages.
  - `GET /redirect?to=<url>&when=always|navigate` answers `302` to `to`, either always or only for iframe navigations (`Sec-Fetch-Dest: iframe`). Any other request gets the viewer page, so a liveness probe sees a normal Viewer. Each request is recorded as `redirect-served` or `redirect-skipped {to, when, secFetchDest, secFetchMode}`.
  - `GET /?probe=navigate&to=<url>&via=location|meta|anchor` makes the page navigate its own frame to `to` 400 ms after it announces itself, and record `navigate-attempt {via, to}`.
- **Response headers:** every response carries `Content-Security-Policy: frame-ancestors 'self' http://127.0.0.1:* http://localhost:* http://[::1]:* dsh-app:` and no `X-Frame-Options`. These are the parent (DSH page) origins it may be embedded by, independent of the Viewer's own endpoint.
- **Host and port:** the stub binds only `127.0.0.1`, with port 0 by default, and advertises `http://127.0.0.1:<port>/` with the port the OS actually assigned. This is the v1 embedded-Viewer endpoint (kit#143). `restartViewer()` gets a new OS-assigned port; `restartViewer({ port, sameInstance: true })` is the deliberate same-port restart.
- **Request log:** `requests()` returns every request the current listener received: method, path, `Host` header, `Sec-Fetch-Dest`, local socket address and time. `boundary.spec.ts` uses it to show that a refused `localhost` descriptor on the Viewer's own port was never requested.
- **Reports:**
  - The page sends `keepalive` `text/plain` POSTs. The server accepts them only from its own origin, or from `Origin: null` for an opaque sandboxed copy, and stores `requestOrigin` with each one.
  - Each stored report gets `time`, `serverInstanceId`, `serverOrigin` and `requestOrigin`. The page adds `instanceId`, `pageLoadId`, `pageSeq` and `pageOrigin`.
  - **Arrival order is not guaranteed**, so sort by `pageSeq` within one `pageLoadId`.
  - `reports()` reads the report file, so reports survive `restartViewer()`.
- **Report kinds:**
  - `loaded {href, ancestorOrigins, framed}`
  - `ready-posted {targetOrigin}` or `ready-skipped {reason}`
  - `received {origin, message}`
  - `rejected {origin, reason, message}`, where `reason` is one of `source`, `origin`, `not-an-object`, `unknown-type`, `invalid-node_id`, `invalid-insets`, `invalid-theme` or `invalid-context`. The page also accepts the prototype `os-optics.context` message and echoes its `context_id` in `os-optics.selection` replies
  - `hostile-posted {outcomes}`
  - With the `scope` capability the page takes `session` and `lineage` in `select` (prd17 C2) and echoes its scope in `os-optics.selection` (`waiting`, or `own` with the newest own case); `window.__osViewerStub.publish(session, case)` stands in for a `live run` that recorded `session`, and `scope()` reads the state
  - `navigate-attempt {via, to}` and `posted-to-top {nodeId}`. The page's `window.__osViewerStub.postToTop(nodeId)` posts a well-formed selection to `top` instead of `parent`, which breaks the protocol on purpose
  - `redirect-served` / `redirect-skipped {to, when, secFetchDest, secFetchMode}`, recorded by the server
  - `escape-attempt {vector, outcome}`
  - `escaped {path, href, topLevel, hasOpener}`, sent from `/popup` and `/escaped`

**Observed in headless Chromium inside the real dsh page.** With the destination boundary, the Viewer's parent is the boundary document, which has the dsh origin:

- `ancestorOrigins[0]` was the dsh origin.
- `ready` was posted to it.
- `select`, `insets` and `theme` were accepted and rendered.
- `select` was answered with `os-optics.selection`.
- A bad theme was rejected with `invalid-theme`, and an unknown type with `unknown-type`.
- A message from a sibling frame was rejected with `source`.
- The hostile frame's forged `selection` and `ready` messages reached the parent window. The plugin must reject them by `event.source`, because their origin equals the viewer origin.

With `?probe=escape` in an iframe sandboxed as `allow-scripts allow-same-origin`, every escape vector was contained and no `escaped` report arrived:

| Vector | Outcome |
| --- | --- |
| `window.open` | `blocked (null)` |
| `anchor-blank` | `clicked`, but no popup opened |
| `top-location` | `threw: SecurityError …` |
| `form-top` | `submitted`, but the top page did not navigate |
