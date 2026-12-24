# Import records written by the OS Optics launcher

These files are what the OS Optics launcher (Agent repository, `packaging/launcher/oso_launcher.py`) wrote for an
in-app import, copied so that the plugin reads the launcher's real shapes in its tests. They come from the launcher's
own in-app import scenario (`tests/test_launcher_import_request.py` fixtures: an OS Optics 1.0 folder with
conversations, model routes, keys by name, a sign-in, skills, attachments, a design tree and Live history; a desktop
data folder with its own routes, keys and default model). No value of any key is in them, only names.

Absolute paths were replaced by `/fixture/...` (and the runtime's folder key of that path by `-fixture`).

| File | What it is |
| --- | --- |
| `import-done.{report,status,request}.json` | an import that completed, with the YAML route merge (`providers.status: merged`) |
| `import-entry-level.report.json` | the same import where the route merge was not available (`providers.status: entry-level`) |
| `undo-after-continuation.status.json` | the undo of that import after the plugin continued its conversations: the workspace list changed since, so it is kept (`kept_changed`) |
| `undo-refused.rollback-status.json` | an undo the launcher refused because a later import exists (`IMPORT_ROLLBACK_NOT_LATEST`) |
| `import-interrupted.status.json` | an import whose process was killed part way (as the launcher's kill tests do); the next start undid it from its journal (`IMPORT_INTERRUPTED`) |
| `undo-stopped.status.json` | an undo that stopped on an error part way (a file in use, injected into the launcher run: `IMPORT_FAILED`); the report stays complete, so it can be asked for again |
| `import-helper-missing.report.json` | an import by an installation without its import helper (`providers.status: helper-missing`, `providers.missing`) |
| `import-other-folders.report.json` | an import from an older folder without a workspace list: conversations started in other folders (`sessions_elsewhere`) and ones the runtime cannot load (`sessions_left_out`) |

When the launcher's report changes, regenerate them from that scenario rather than editing them by hand.
