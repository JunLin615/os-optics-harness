# CI on demand

Choose any useful checks, including none. An authorized Developer can merge their own focused PR
when Git can combine the branches. Resolve actual conflicts. A moving base alone requires no update,
review or rerun. Report known failures honestly. Fix new defects that prevent the requested result
and file useful follow-ups separately. Finish at the confirmed merge without waiting on CI.
External contributions retain maintainer review. Publication needs separate authorization.

Owner-authorized Developers can [decide architecture and technical versions](../AGENTS.md#developer-authority)
and [manage issues within their assignment](../AGENTS.md#github-issues) without further approval.
Release numbering and publication require separate authorization.

## What a pull request runs

No automatic suite starts on a pull request. Select the workflow and topic branch in Actions. For example, `gh workflow run workbench.yml --ref my-branch` requests plugin checks.

- `workbench.yml` covers build, types, unit and integration tests, runtime pins and all browser specs on Linux. With `-f platform=linux-kit` it also runs the tests with a real Kit on Linux, against the current `main` of the Engine, the Kit and the launcher: run publication, a bound requirement, the run host, the team observer's reviews, the Kit Viewer (also framed in Chromium by the workbench's own Viewer bridge, for two worktree branch Sessions and read-only browsing), a Kit study in the agent's shell, the launcher's project Viewers and the Live page's recompute action run through the plugin Host. The hosted Ubuntu runner has no usable bwrap, so the agent's shell gets the Landlock sandbox there. With `-f platform=windows` it runs the build, unit, desktop and integration tests on Windows instead, and with the current Engine, Kit and launcher: the desktop supervisor process with the real launcher starting a listed project's Viewer, run publication, a bound requirement, the run host (which refuses a managed run there: the Kit cannot measure jobs on Windows), a project Viewer, the Kit Viewer (also in Chromium) and a Kit study in the agent's shell, also in Windows PowerShell 5.1; with `-f platform=all` all of these. The Linux real-Kit job also runs the desktop supervisor with the real launcher. A real-Kit job fails when any of its tests skips, and the Windows desktop tests fail when they cannot start the real supervisor process.
- `model-access.yml` exercises the pinned runtime against a loopback model stub.
- `desktop.yml` checks the desktop patches against the upstream tag. With `-f smoke=true` it also builds the Linux app from the latest published Linux portable archive and runs its behaviour smoke (`desktop/smoke`): the real Kit Viewer's exact frame origins, HMAC handshake and message source in the app, in a loopback-only sandbox, behind a recording proxy no loopback request may reach. The same input builds the Windows app from the latest published win-x64 portable archive, installs it with its installer and runs the smoke on the installed app; `-f smoke_platforms=linux` or `windows` runs one of the two. `-f smoke_platforms=macos` selects both Apple silicon and Intel, each building a DMG and running the smoke on the app copied from it. `all` selects all four builds. The default `both` still means Linux and Windows.

To see which browser specs cover your committed changes, for example to run only those locally:

```sh
git fetch origin && node scripts/ci-plan.mjs          # committed changes against origin/main
```

## After a merge

No second run starts. Inspectors and Publishers can reuse applicable observations.

## What hosted CI does not run

- **Some tests against a real Kit.** The `linux-kit` and Windows jobs above install the Engine and the Kit from their current `main` (no wheel is verified against its commit), and the default `linux` run has no Kit, so its Kit tests skip. No hosted job runs the two unit tests that need a Kit source or delivery replay (`OS_OPTICS_KIT_SOURCE`, `OS_OPTICS_KIT_DELIVERY`), the browser specs with a real Kit or the Lens library. A change to a file that speaks to the Kit (design binding, run publication, team observer, delivery review, FAREMA, headless runs, the run host, run observation, team control, project Viewers, Viewer protocol) can be exercised fully with `node scripts/check-upstream-mains.mjs` against clean checkouts of the current mains ([how](../packages/dsh-plugin-os-optics/README.md#kit-integration-tests)). The resulting `sources.json` identifies the revisions used.
- **The desktop app itself on macOS.** It is built where it is packaged ([desktop](../desktop/README.md#tests-ci-and-the-smoke)); the Linux and Windows apps' smokes run here, on demand (above).

## Budget

No routine runner minutes. Choose the relevant workflow for the question at hand.

## Changing CI

Keep expensive tests callable and report failures honestly.

Name a new browser spec `test/e2e/<name>.spec.ts`: the browser jobs pass specs by name, so the plan fails on any other
test file there.

## Measuring, and reacting to drift

[Earlier CI measurements and selection rules](https://github.com/JunLin615/os-optics-harness/blob/ad6c2b3a987981d10e9640d48ed306879797b617/docs/ci.md) are available for reference.
