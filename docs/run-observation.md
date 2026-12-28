# Passive run observation

`packages/dsh-plugin-os-optics/src/run-observation` records what happened in one headless run and reads it back: the
first stop, the optical CPU charged up to it, the interventions, and what nobody could observe. It is a sink. It
starts no work, calls no model, adds no prompt, tool, gate or permission, and holds no portfolio. It is off by default
and nothing in the workbench or the headless launcher loads it.

A managed run needs more than a sink: somebody has to run and measure its jobs and keep the Kit's ledger. The
[run host](#the-host-of-a-managed-run) does both and uses this observer.

## Read a recorded run

Node 24 runs the sources directly. No build and no runtime are needed.

```
cd packages/dsh-plugin-os-optics
node src/run-observation/cli.ts report test/fixtures/run-observation/run.json
```

| Command | Result |
| --- | --- |
| `report FILE` | The run report. |
| `stream FILE` | The shared stream, without private content. |
| `plan FILE [--ledger LEDGER]` | The Kit ledger submissions the run supports, why others are withheld, and what is still pending. |
| `membership FILE --ledger LEDGER [--head ID] [--cuts 50,100] --kit COMMAND [ARG ...]` | The membership in force at each CPU cut, through the Kit's own replay. |
| `sessions RUN_ID START_UTC FILE...` | The stream of stored, uncompressed Harness Session logs. |

`FILE` is a recorded stream, a JSON object with `manifest` and `events`, or with `--manifest MANIFEST` a bare NDJSON
list of callback events.

## The report

`{run_id, status, first_stop, stop_spent_us, spent_us, wall_us, coverage, artifact_refs}`, plus `stop_evidence` and
`interventions`. A value that is not known is `null`. An exit code is never read.

| `status` | Meaning |
| --- | --- |
| `settled` | The first stop is known, and no work or charge is outstanding. |
| `stopped` | The first stop is known. Its final accounting is not, for example because nobody metered the run or work began after the stop. |
| `running` | The last boundary says that work continues, and the stream is still open. |
| `unknown` | There is no stop evidence, or evidence before the stop was lost, or something contradicts the stop. |
| `invalid` | One event id named two different events, or events of another run arrived. |

`first_stop` is `fatal_fault`, `hard_boundary`, `authority_ended`, `terminal_request`, `other_return` or `closed`. The
flags of a boundary decide in the order `fatal`, `hard`, `pending`, `authority_ended`, `waiting`, `returned`. An unknown
flag hides every later one. Outstanding work keeps the run going whatever the flag says. `waiting` counts only with the
id of a recorded request that no person answered. A later explicit `false` answers an earlier unknown flag. At one instant
a fault outranks the limit.

`stop_spent_us` is the charge at the first stop, at most the budget. `spent_us` also contains what was charged later.

`coverage.channels` separates `observed`, `none` (a connected source would have reported it) and `unavailable` (no
source could).

## Record a run

`createObserver` returns the callback for a host's dispatch boundaries:

```ts
const observer = createObserver({ runId, manifest, sources: [{ name: 'my-host', clock: 'monotonic', channels: ['boundary', 'receipts'] }], record })
observer.observe({ run_id, source_id, at_us, actor, role, action, args, causes })
```

- `source_id` is unique in the run. The same event again is ignored. Another event under that id invalidates the run.
- `causes` names earlier events. A cause never seen is recorded as `missing_causes`.
- Only `role: "host"` attests signals, boundaries, receipts and settlement. Only the `designer` or `lead` closes a
  delivery, and only the caller or the host ends a call. Other claims are listed as problems and change nothing.
- `at_us` is the host's run-relative time in microseconds. `times` keeps generation, delivery and observation apart.
- Actions with the Kit's ledger names keep that meaning. `authorize` (`{operation, allowed, code?}`), `run-start`,
  `run-state` and the records of the Session source are diagnostics. An unknown action is kept and counted.
- `observe` never throws. A failure inside the observer becomes a gap in the stream, and the report says so.

`plugin.ts` is a complete binding for the pinned DeepSeek Harness. A trial host adds it as a profile row:

```yaml
- insert:
    - id: os-optics-run-observation
      name: file:///absolute/path/to/src/run-observation/plugin.ts
      config: { runId: demo-01, output: /private/folder/demo-01.ndjson }
```

It listens to the runtime's `session/event`, `subagent/start`, `subagent/end` and `agent/status` notifications, which
the runtime sends after the fact. `manifest` names the launcher's `os-optics.run.v1` file. `control: true` also connects
the service `osOpticsRunControl` of a managed run, whose clock and signals then apply. Notifications wait for its first
event at most a minute, then recording starts without it and says so.

A Session log proves what agents and tools did. It does not prove a scheduler state, a limit or who typed a message.
Alone it therefore gives no first stop, and later user-role input or an answered question is `unattributed`, never a human
reply.

## The host of a managed run

`lib/os-optics-run-host.mjs` in the package is one file for the launcher of a managed run. It imports the runtime's own packages, so keep it
where they resolve, as for `os-optics-headless.mjs` (see
[Managed runs](../packages/dsh-plugin-os-optics/README.md#managed-runs)). It records the run, runs its numerical jobs with
the OS Optics Kit's meter, keeps the Kit's delivery ledger and takes the review packets from it. Nothing loads it by
default. The launcher writes a row into the run's private profile:

```yaml
- insert:
    - id: os-optics-run-host
      name: file:///absolute/path/to/os-optics-run-host.mjs
      config:
        observation:
          stream: /private/run/stream.ndjson       # shared tier, new file
          local: /private/run/local.ndjson         # optional: with message text, new file
          report: /private/run/report.json         # new file, written when the process exits
        numerical:
          python: /path/to/python                  # has the Kit
          state: /private/run/meter                # new folder
          boundary: local                          # local, cgroup, strict or auto (default)
          accept: [local]                          # boundaries this host attests as verified
        delivery:                                  # optional, needs numerical
          python: /path/to/python
          seed: /private/run/project.json          # the native Project the delivery starts with
          export: /private/run/export              # optional: measurement queue and analyst's records, new folder
          constraints: Public text for reviewers.  # optional, default: the limits of the run
```

Every path is absolute and lies outside the team's workspace. A bad setting, a boundary that the machine lacks or a start
the Kit refuses ends the run before its first model call. The plugin needs no environment variable.

- **Jobs.** The Kit starts, measures and cancels them. A `local` job is measured, not contained: a program that detaches
  itself escapes the count, and nobody enforces the core limit. The report's `numerical` names the boundaries and the coverage
  that were in force. `cgroup` and `strict` need a delegated cgroup. `accept` is the host's own word that it trusts a
  boundary. Without it the receipts stay unverified and the run cannot settle. `strict` cannot hold a job that starts in the
  file sandbox of the agent's shell, so that pair is refused at the start.
  A job whose command is `os-optics-kit study imaging evaluate` succeeds with exit code 1, 2 or 3 too, and one whose command is
  `os-optics project run` with 1 or 2, because there the code is a verdict on the design. Any other nonzero code is a failure, also
  that of a shell line or a script that calls these commands.
- **Readings.** A job whose output is a JSON object can put typed readings into `measurements` and the settings of the
  measurement into `conditions`: numbers, true or false under names such as `frequency_cyc_per_mm` or `pupil_samples`. Anything else
  there is left out, and the agent is told. A result with NaN or an infinity has no readings. `design` names the JSON file of the design that the readings
  belong to, in the job's folder. Without it that is the native Project among the inputs, as it was when the job started. No
  design is shown for an `optimizer` job that names none, or when an input changed meanwhile. A blind reader gets numbers and
  fixed words, and no text that the team wrote. A mission review whose rules or explanations hold a path, a mail address or
  something like a credential is refused before it starts, because the ledger could not keep them as they are.
- **Ledger.** The plugin issues the delivery in the owner's requirement, and is its only host writer. It writes the events of the
  team too, each under the instance that acted. The owner edits the set with `os-optics-kit node portfolio`; the ledger is up
  to date before each such command, and `--spent-us` is not needed. After an event the Kit refuses, nothing more is written, and
  the run does not qualify. `delivery.refused` names that event's action and the Kit's code. Of the counters of a running job
  the ledger gets the last one before each other event.
- **Report.** The run report with `numerical` and `delivery`. `delivery.state` is `settled` when the ledger has ended, has no open
  work and agrees with the recorded run, `different` with the facts in `membership.differences` or the event in `refused`, `open` with the reason,
  `interrupted` when the run did not reach its end, or `refused` when no delivery was issued.
  `delivery.organization` names the ledger's `arm` and reports `ledger` when the ledger enforces the assignment.
  For a team using an older Kit without assignment support, it reports `host` and the ledger uses `Full`.
  Only a ledger with an explicit assignment receives secretary record digests and team job attribution. Each attributed job
  identifies the originating call or decision and, when unique, its input design digest. The operation describes the requested
  command. Scripts remain `other` and searches with internal evaluations are `mixed`. A single receipt cannot split those costs.

After the run, or after its host was interrupted:

```
node os-optics-run-host.mjs report STREAM
node os-optics-run-host.mjs reconcile LOCAL_STREAM NUMERICAL_STATE [--export FOLDER]
```

`report` gives the run report again from the stream alone. `reconcile` goes on with the ledger where the writer stopped, writes
nothing twice and ends with 1 when the ledger stays open, for example because a job has no final receipt. It invents none.
The commands of the reader above work with this file too.

## A managed root with prior visible work

An external driver can set `OS_OPTICS_RUN_HISTORY` to an absolute path outside the workspace in addition to the run
manifest. The private UTF-8 file below starts a new root with a completed exchange on the native session surface.
Send the identical brief as the command's task. The launcher checks it and stores the brief once. The first new
step uses the runtime's usual context and tool catalog, with no user message asking the agent to continue.

```json
{"schema":"os-optics.run-history.v1","messages":[
  {"role":"user","text":"Inspect the evidence."},
  {"role":"assistant","text":"Read the result.","calls":[{"id":"r1","name":"read","arguments":{"file_path":"prior.json"}}]},
  {"role":"tool","id":"r1","name":"read","text":"Three readings."}
]}
```

After the brief, repeat an assistant entry with optional visible text and one or more calls, then one result per
call in order. IDs are unique, names and IDs must match and arguments must be objects. A failed result can add
`"is_error":true`. The driver supplies public, sanitized text and arguments. The importer accepts no additional
fields, hidden blocks, permissions, provider state or ledger events. It removes the path from the environment.
Historical tools do not execute. No child inherits this history automatically. A host must keep the profile, source
history and run records private, isolate each workspace, and supply separate approved review evidence. Loading a
message confers no authority and proves no measurement.

- `history-loaded` gives the file SHA-256, initial token estimate when available, message count and parallel
  `seqs`, `ids` and `digests` in order. These session sequence numbers identify the imported surface nodes.
- For this mode `call-input` records the ordered IDs (null if absent) and digests at each gated model attempt,
  including summaries. Each digest covers canonical JSON of the message's role and content. It can change when
  a tool result is shortened in place. A call records the adapter input. Provider-side delivery remains unknown.
- Match a session's `compaction.shadowed_seqs` to the seed and check the following call's IDs. `model-context`
  records the advertised context window. A prune can happen without a summary. Check `call-route` and
  `call-outcome` for summary attempts, errors and retries, and the session events for actual replacements.

After `npm ci` and `npm run build` in the plugin, run
`node --test --test-name-pattern "settled history" test/integration/team-control.test.ts`.
Under the same 128000-token loopback model setting, a short exchange survives, one long tool result is pruned,
and 36 shorter results trigger one native summary before the live decision. The summary takes a model slot and
no optical job. These are synthetic fixtures. Keep the runtime policy unchanged for comparisons.

## What a record contains

The local stream keeps visible messages, tool inputs and tool outputs. Known credential formats, model reasoning
(also as JSON or a printed object in a tool's output), machine paths and mail addresses are removed before anything is
written. System prompts and tool schemas are not copied. The file is new, readable by its owner only, and belongs
outside the team's workspace. Its patterns catch known formats, so treat it as private.

The shared stream (`stream`) has identifiers, digests, numbers and the text of public signals: requests, replies, final
answers and automatic continuations. Every other content is replaced by the digest and length of its cleaned form. A
short or predictable text can be guessed from its digest. The output of `plan` can contain review findings and is private.

## The Kit's delivery ledger

The bridge proposes `signal`, `boundary`, `receipt` and `settle` in the ledger's own terms. The host instance named in
the ledger submits them, one writer for each transition. The ledger is the only journal: after an interruption `plan
--ledger` compares the committed events with the plan. It gives the `next` host event, or says what it waits for:

| `reason` | `blocked_by` |
| --- | --- |
| `WORK_MISSING` | A job, call or charge that the ledger lacks and the plan had to withhold. A design post issues it with the Kit. |
| `EVENT_MISSING` | An earlier call, job, cancel or retry of a design post, or its closure, that the ledger does not hold yet. |
| `WORK_OPEN` | A job or call that is still open in the ledger, so the ledger would not stop here. |
| `STOP_MISSING` | In the run host's report: the last event of the ledger, which has not ended. |
| `STOP_UNCERTAIN` | The stop or settlement itself. The run's own report does not support it, for example after a lost or refused receipt. |

Design posts write to the ledger themselves and can be ahead of the host. A boundary at which the run went on, but at
which the ledger would now end, is left out. A call that a post opened too early delays the stop with `WORK_OPEN` until it
ends. When the run is settled and the ledger has ended without knowing that, `next` is a `settle` that belongs to no single
event of the run. Nothing overtakes a blocked event, because the ledger could otherwise close at the wrong charge. Work
that began after the stop is withheld and blocks nothing. A ledger that differs from the plan is refused. An event the Kit
refused stays pending: report it, do not repeat it.

The [run host](#the-host-of-a-managed-run) is the only writer of its ledger. It submits the team's events as well, so none of
them is late, and the owner's start is the ledger's issue event.

A host event cites the nearest of its causes that the ledger holds. It does not wait for other team events, such as a
delegation or an invitation, so a post should write those at once: after the stop the ledger refuses them. The plan never
offers them, nor an `assign` made by the host. With a host meter the ledger refuses a closure until a boundary says that
nothing is pending. If that boundary was left out, the host has to report another one.

Membership edits are never proposed. `membership` runs the Kit's replay and returns ledger positions, not member keys.
`differences` lists facts on which the run and the ledger disagree, also a budget that is another one or not recorded.

This needs a Kit with `node portfolio replay` (0.10.0 or later). Without it the command answers `KIT_UNSUPPORTED`.

## Limits

- The package contains the run host, with the reader's commands. `plugin.ts` alone needs a source checkout.
- A ledger `job` needs exactly one `decision` as its cause. A job reported without one is withheld with its receipts, and
  later host events wait, unless the ledger already holds the job.
- Without receipts nobody has measured the run, so no settlement is proposed, and a reported one stays
  `STOP_UNCERTAIN`.
- A `retry` or `cancel` comes from a design post. Reported by the host, it is withheld with the receipts of the second attempt.
- The observer keeps the records of its run in memory. After a record that could not be stored it stores no more.
- In text, reasoning is recognised as JSON, up to four levels of quoting, and as a printed Python dictionary or JavaScript
  object. Not covered: YAML, printed class instances in general, event names of other providers, JSON or a
  printed object inside a printed Python or JavaScript string, reasoning that quotes a serialized reasoning block, and
  output that begins in the middle of a block.
- Presented files are named without a digest, because the runtime does not report one.
- The runtime reports no provider-side time. It stays `null`.
- An incremental host submits an instant once it is complete, because a fault at the instant of a limit goes first.
- Live child and status notices have no counterpart in a stored log. A resumed Session's earlier events are not published
  to a live observer, which reports `HISTORY_UNSEEN`.
