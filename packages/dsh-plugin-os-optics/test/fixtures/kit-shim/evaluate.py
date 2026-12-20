"""Stand-in for the Agent's scripts/evaluate.py in the team-observer integration test (never the real script).

`--branch B` prints a COMPLETED evaluation of that branch, so a lead can open design branches without the Kit.
"""
import json
import sys

args = sys.argv[1:]
branch = args[args.index("--branch") + 1] if "--branch" in args else "main"
print(json.dumps({"status": "COMPLETED", "branch": branch}))
