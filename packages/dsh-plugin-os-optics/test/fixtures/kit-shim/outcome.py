"""Stand-in for the Agent's scripts/outcome.py in the team-observer integration test (never the real script).

`write --review STATUS` writes deliverable/outcome.json (schema v2 shape: a DELIVERED physical status and a review
block with STATUS) and prints the WRITTEN line the observer recognises. Bound to a design (DSH_OSO_DESIGN_DIR set), it
writes into that working folder, as the Agent's script does; else into the working directory.
"""
import json
import os
import pathlib
import sys

args = sys.argv[1:]
status = args[args.index("--review") + 1] if "--review" in args else "NOT_REQUIRED"
scope = [] if status in ("REVIEWED", "NOT_REQUIRED", "WAIVED") else ["no optical review", "no mission review"]
doc = {"schema_version": 2, "status": "DELIVERED", "review": {"status": status, "required_because": [], "reviews": [],
                                                              "unreviewed_scope": scope, "waiver_source": None}}
path = pathlib.Path(os.environ.get("DSH_OSO_DESIGN_DIR") or ".") / "deliverable" / "outcome.json"
path.parent.mkdir(parents=True, exist_ok=True)
path.write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
print(json.dumps({"status": "WRITTEN", "path": str(path), "review": status, "unreviewed_scope": scope}))
