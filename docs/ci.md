# CI: what runs, what it may cost, and when to change it

This page is the CI policy of this repository, for people and for coding agents. The workflows implement it; when the two disagree, fix one of them in the same pull request.

## What a pull request runs

| Workflow | Starts when these change | Runs | Typical cost |
| --- | --- | --- | --- |
| `workbench` | `packages/dsh-plugin-os-optics/`, `scripts/`, the runtime pin, `dsh/composition/`, `dsh/scripts/`, `dsh/examples/providers/` | The plan, build, types, unit tests and the pin smoke always; integration tests unless only prose changed; browser specs by area | 1 to 17 runner minutes, see below |
| `model-access` | `dsh/`, `scripts/`, the plugin's pins, `src/policy.ts`, `cordis.patch.yml` | The pinned runtime against a loopback model stub, inside a loopback-only network namespace | 1.2 runner minutes |
| `desktop` | `desktop/`, the runtime pin, the plugin icon | The desktop patch series applied to the pinned upstream tag, and its unit tests | 0.9 runner minutes |

Other files (this page, the root README) start no workflow.

[`scripts/ci-plan.mjs`](../scripts/ci-plan.mjs) chooses the browser specs from the changed paths. To see its choice for your branch before pushing:

```sh
git fetch origin && node scripts/ci-plan.mjs          # committed changes against origin/main
```

| Change | Browser specs | Projected runner minutes, time to result |
| --- | --- | --- |
| Prose of the plugin | None, and no integration tests | 1.3, 1.3 min |
| Unit or integration tests, and support files no browser spec loads | None | 2.9, 2.9 min |
| One area (for example `team-observer.ts`, `mark.ts`, `design-binding.ts`) | The core specs and those of the area | 6 to 9, 4 to 6 min |
| Host wiring (`index.ts`, `runtime.ts`), the mock model, or a host module without a rule | The core specs and one spec of every host feature | 7.8, 5.2 min |
| Interface wiring (`Workbench.tsx`, `client/index.tsx`), or an interface module without a rule | The core specs and those of every part of the interface | about 10, 7 min |
| Runtime pin, lockfile, build scripts, shared browser harness, this workflow or its plan, a path no rule names, a change that cannot be read | All | 17, 7.5 min |

The core specs load the plugin, take one brief to its end without a person, and use the Viewer and the chat together. Besides the rules, a spec always runs when a file it imports changes, directly or through the files that file imports, or any file of a fixture folder it loads (a fixture's server serves its other files). Deleted files and both names of a renamed file count as changed. The run's summary lists the choice, the reason for it and every skip.

The job **workbench plugin (build, unit, smoke, e2e)** is the result. It fails when the plan failed, and when a chosen job failed, was cancelled, was skipped or is missing. If branch protection is ever turned on, require that job, and first remove the workflow's `paths` filter: a workflow that does not start would leave a required check waiting.

## After a merge

`workbench` runs once on the merge commit. It repeats the baseline, the integration tests and the core specs, and adds the specs the pull request skipped, so every spec has run against every product change by the time it is on `main`. When the merged tree of a product change is not the pull request's own tree, because `main` had moved, nothing the pull request ran counts and every spec runs. That is the common case while several pull requests are open, so expect many landing runs near the upper end of their cost. Merging `main` into the branch before the merge avoids that. `model-access` and `desktop` run again on `main` for their paths.

The landing run trusts that the pull request's own run passed: merge only on a green **workbench plugin (build, unit, smoke, e2e)**, or the specs only the pull request ran never run on `main`.

A failure on `main` is a regression that selection let through or that two changes made together: fix or revert it before other work, and add the missing path to the rules.

There are no scheduled or manually started runs, and none on pushes to other branches.

## What hosted CI does not run

- **Tests against a real Kit.** Hosted CI has no Kit, so those tests skip. A change to a file that speaks to the Kit (design binding, run publication, team observer, delivery review, FAREMA, headless runs, the run host, run observation, team control, project Viewers, Viewer protocol) needs `node scripts/check-upstream-mains.mjs` against clean checkouts of the current mains ([how](../packages/dsh-plugin-os-optics/README.md#kit-integration-tests)). Record in the pull request the exact commit of each repository from its `sources.json`, and the result. The plan names this when it applies.
- **The desktop app itself.** It is built and smoke-tested where it is packaged ([desktop](../desktop/README.md#tests-ci-and-the-smoke)).

Local results are evidence for a reviewer. They never replace a failed or missing hosted job.

## Budget

| | Target |
| --- | --- |
| Runner minutes of one ordinary pull request revision, all workflows together, median | 8 |
| First result to last result of an ordinary revision, queues included | 5 min median, 10 min P90 |
| Prose only | 2 min |

An ordinary revision is one that does not run every browser spec. These are targets for designing CI. They are never a timeout, a merge check, or a reason to drop coverage.

Exceptions, with their projected cost:

- A change that runs every spec costs about 17 runner minutes. The two browser jobs run side by side, which costs 1.3 minutes more than one job and halves the wait.
- The run after a merge costs between 5 and 17 runner minutes. It is counted per landed pull request, not per revision.

Before this policy the `workbench` job took 14.7 runner minutes for every revision (median of 16 runs in December 2026, 14.9 min to finish), whatever had changed.

## Changing CI

- **A new source file** needs nothing. Until it has a rule in `scripts/ci-plan.mjs`, it runs one spec of every feature on its side. Add a rule when it belongs to an area.
- **A new browser spec** is `test/e2e/<name>.spec.ts`; the plan fails on a test Playwright would find under another name or in a subfolder, because the browser jobs pass specs by name. It needs a rule that names it. Otherwise only its own changes, the changes that run everything and the run after a merge start it. Add its measured seconds as well; they balance the jobs.
- **A new job or a longer one**: say in the pull request what it catches that nothing else does, when it runs, its runner minutes per run and per week, and what it replaces. Prefer removing repeated work to adding jobs. A job repeats 80 seconds of setup, so do not split below several minutes of tests.
- **Moving a check off pull requests**: name the run that still executes it.
- Keep jobs read-only and without secrets on pull requests, and never run a pull request's code with more.
- A change to the workflow or to the rules runs everything.

## Measuring, and reacting to drift

Use the existing Actions records; add no job to measure CI.

- **Time to result**: from the first workflow of the revision being created to the last applicable job finishing. Take first attempts that succeeded; report the median, the nearest-rank P90 and the number of samples.
- **Runner minutes**: the sum of all job durations of the revision over all three workflows. These are not billed minutes.
- Report prose, ordinary, run-everything and landing runs separately. Count retries, cancelled runs, the total per landed pull request, and new failures on `main` on their own.

```sh
gh api 'repos/{owner}/{repo}/actions/runs/<id>/jobs' \
  --jq '[.jobs[] | select(.completed_at and .conclusion != "skipped") | (.completed_at|fromdate) - (.started_at|fromdate)] | add / 60'
```

Look at the numbers at each release, and whenever the ordinary P90 is over target for two weeks in a row. Look at the slowest steps, repeated work and what failed only on `main`. Then correct the rules, or restore the check that would have caught it, and record any exception here with its cost. With fewer than ten samples of a kind, say so and keep the target.
