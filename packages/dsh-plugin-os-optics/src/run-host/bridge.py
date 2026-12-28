"""The Kit's side of a managed run: `meter` runs numerical jobs, `ledger` keeps the delivery ledger.

One JSON request per line on stdin, one JSON answer per line on stdout. The host starts one process for each side, because
the Kit reads the identity of a ledger writer from the environment of the process. End of input ends the process, and the
meter then cancels and settles the jobs that still run.
"""
import inspect
import json
import math
import os
from pathlib import Path
import re
import signal
import sys
import threading
import time

from os_optics_kit import workflow_common as wc

OUTPUT_MAX = 64_000
RESULT_MAX = 8_000_000
FINAL_WAIT_S = 3.0
_out, _lock = os.fdopen(os.dup(1), "w", encoding="utf-8"), threading.Lock()
os.dup2(2, 1)  # nothing else may write into the answers


class NotFinite(ValueError):
    """JSON has no NaN and no infinity, though Python writes them."""


def finite(text):
    if text in ("NaN", "Infinity", "-Infinity") or not math.isfinite(float(text)):
        raise NotFinite(text)
    return float(text)


def send(**message):
    line = json.dumps(message, allow_nan=False)  # a caller answers a failure with an error
    with _lock:
        _out.write(line + "\n")
        _out.flush()


def refuse(code, message):
    return wc.WorkflowError(code, message)


def answer(number, work, **more):
    try:
        send(id=number, value=work())
    except wc.WorkflowError as exc:
        send(id=number, error={"code": exc.code, "message": str(exc), **more})
    except Exception as exc:  # noqa: BLE001 - the host decides what a failure means
        send(id=number, error={"code": "FAILED", "message": f"{type(exc).__name__}: {exc}"[:500], **more})


def tail(path):
    try:
        with open(path, "rb") as file:
            file.seek(max(0, os.fstat(file.fileno()).st_size - OUTPUT_MAX))
            return file.read().decode("utf-8", "replace")
    except OSError:
        return ""


class Meter:
    def __init__(self):
        self.runner, self.jobs = None, {}

    def probe(self, boundary, cgroup=None):
        from os_optics_kit.numerical_jobs import capabilities
        found = capabilities(cgroup)
        named = [boundary] if boundary != "auto" else ["local", "cgroup"]
        if not any(found[name]["available"] for name in named):
            gaps = sorted({gap for name in named for gap in found[name]["gaps"]})
            raise refuse("BOUNDARY_UNAVAILABLE", f"this machine cannot measure jobs in boundary {boundary}: {', '.join(gaps)}")
        return found

    def open(self, state, run_id, budget_us, wall_limit_us, cores, accept, origin_ns, boundary, cgroup=None):
        from os_optics_kit.numerical_jobs import Limits, Runner
        self.runner = Runner.create(state, run_id, Limits(budget_us, wall_limit_us, cores), accept=accept, origin_ns=origin_ns,
                                    boundary=boundary, cgroup=cgroup, grace_s=1.0)
        threading.Thread(target=self._relay, daemon=True).start()
        return self.runner.status()

    def _relay(self):
        """Pass live counters on. The final receipt comes with the answer to `run`."""
        last = 0
        while True:
            try:
                for row in self.runner.receipts(last):
                    last = row["seq"]
                    if row["args"]["status"] == "running":
                        send(receipt=row["args"])
            except Exception:  # noqa: BLE001 - a later round reads the same receipts
                pass
            time.sleep(0.25)

    def run(self, number, request):
        """Answer when the job has ended. An error with `admitted` false means that nothing was started."""
        cancelled, job = threading.Event(), {}
        self.jobs[number] = (cancelled, job)

        def work():
            from os_optics_kit.numerical_jobs import JobRequest
            wanted = JobRequest(**request)
            while True:
                began = time.monotonic()
                if cancelled.is_set():
                    raise refuse("CANCELLED", "cancelled before it started")
                try:
                    row = self.runner.submit(wanted)
                    break
                except wc.WorkflowError as exc:
                    if exc.code != "CAPACITY_BUSY":
                        raise
                cancelled.wait(max(0.1, 5 * (time.monotonic() - began)))  # large inputs are hashed again each time
            job["admitted"], execution = True, row["execution"]
            job["execution"] = execution
            if cancelled.is_set():
                self.runner.cancel(execution=execution)
            row = self.runner.wait(execution)
            due = time.monotonic() + FINAL_WAIT_S
            while True:
                last = [r["args"] for r in self.runner.receipts() if r["args"]["execution"] == execution][-1]
                if last["status"] != "running" and (last["verified"] or cancelled.is_set() or time.monotonic() >= due):
                    break
                time.sleep(0.05)
            found = {"receipt": last, "reason": row.get("reason"), "exit_code": row.get("exit_code"),
                     "boundary": row["boundary"], "coverage": row["coverage"]}
            if last["status"] == "succeeded":
                path = Path(self.runner.result(execution))
                size = path.stat().st_size
                with open(path, "rb") as file:
                    found["output"] = file.read(OUTPUT_MAX).decode("utf-8", "replace")
                if size > OUTPUT_MAX:
                    found["output"] += f"\n[cut: the whole result has {size} bytes]"
                if size <= RESULT_MAX:
                    try:
                        document = json.loads(path.read_bytes(), parse_float=finite, parse_constant=finite)
                    except NotFinite:
                        document = {"measurements": None}  # no readings, and the host tells the agent
                    except ValueError:
                        document = None
                    if isinstance(document, dict):
                        found["result"] = {k: document[k] for k in ("measurements", "conditions", "design") if k in document}
            elif last["status"] in ("failed", "transient"):
                folder = self.runner.state / "executions" / execution
                found["output"] = "\n".join(filter(None, (tail(folder / "stdout"), tail(folder / "stderr"))))
            return found

        def guarded():
            try:
                send(id=number, value=work())
            except Exception as exc:  # noqa: BLE001
                send(id=number, error={"code": getattr(exc, "code", "FAILED"), "message": str(exc)[:500],
                                       "admitted": "admitted" in job})
            finally:
                self.jobs.pop(number, None)

        threading.Thread(target=guarded, daemon=True).start()

    def cancel(self, job):
        found = self.jobs.get(job)
        if found is None:
            return False
        found[0].set()
        if "execution" in found[1]:
            self.runner.cancel(execution=found[1]["execution"])
        return True

    def close(self):
        if self.runner is not None:
            self.runner.close()


WORD = re.compile(r"(?!.*//)[A-Za-z0-9+.-][A-Za-z0-9+._:/-]{0,79}")
FREE_TEXT = ("display_name", "basis", "source_edition", "note", "notes", "description", "title", "label")


def quiet(project):
    """An anonymous project for a blind reader: numbers and fixed words, no sentence, web address or text that the team chose.
    The Kit keeps such text for the attribution of a material and leaves it to a person's release review. The catalog's name of a
    copied material is left out too, because any word can stand there."""
    names = {material.get("material_id"): f"material-{index}" for index, material in enumerate(project.get("model_materials") or [])}

    def shown(key, value):
        if not isinstance(value, str) or value in names:
            return True
        return key not in FREE_TEXT and WORD.fullmatch(value) and (key != "medium" or value in ("air", "vacuum"))

    def walk(value, key=None):
        if isinstance(value, dict):
            return {k: walk(v, k) for k, v in value.items() if shown(k, v) and (key, k) != ("copied_from", "material_id")}
        if isinstance(value, list):
            return [walk(v, key) for v in value if shown(key, v)]
        return names.get(value, value) if isinstance(value, str) else value

    return walk(project)


class Ledger:
    def _act(self, instance, fresh=False):
        os.environ["DSH_SESSION_ID"] = instance
        os.environ["DSH_OSO_CONTEXT"] = "fresh" if fresh else "root"
        from os_optics_kit.delivery import Portfolio
        return Portfolio()

    def issue(self, instance, seed, config):
        """Commit the start in the requirement's working folder and issue the delivery with it."""
        from os_optics_kit import tree
        os.environ["DSH_SESSION_ID"] = instance
        file = Path("project.json")
        data = Path(seed).read_bytes()
        if file.exists() and file.read_bytes() != data:
            raise refuse("SEED_CONFLICT", "the working folder already holds another project.json")
        file.write_bytes(data)
        node = tree.commit(file)["node_id"]
        portfolio = self._act(instance)
        if "assignment" in config and "assignment" not in inspect.signature(portfolio.init).parameters:
            # Older Kits only accept the preset arms. Keep the host's stricter gates in force.
            if config.pop("assignment")["roster"] != "single":
                config["arm"] = "Full"
        event = portfolio.init(node, **config)
        return {"path": str(portfolio.path.resolve()), "event_id": event["event_id"], "run_id": event["args"]["config"]["run_id"]}

    def write(self, instance, fresh, action, data, causes):
        portfolio = self._act(instance, fresh)
        portfolio.event(action, data, causes=tuple(causes))
        return wc.read_json(portfolio.path)["events"][-1]  # a reviewer's own answer leaves the ledger's fields out

    def replay(self, path, cuts):
        """Verify the whole ledger, as the Kit's `portfolio replay` does. The host's session has no place among the designers."""
        from os_optics_kit.delivery import resources
        from os_optics_kit.delivery.ledger import fold
        state = fold(wc.read_json(path))
        return {**state.view(), "snapshots": state.snapshots(tuple(cuts)), **resources.telemetry(state)}

    def packets(self, path, review):
        """The packets the ledger froze at the invitation, and the receipt behind each case."""
        from os_optics_kit.delivery.ledger import fold
        state = fold(wc.read_json(path))
        item = state.reviews[review]
        evidence = {e["id"]: e["args"]["measurements"] for e in state.events[:item["cut_seq"] + 1]
                    if e["accepted"] and e["action"] == "receipt" and e["args"].get("measurements")}
        order = sorted(evidence, key=lambda k: wc.canonical_digest(evidence[k]))
        if [row["readings"] for row in item["packets"]["initial"]["raw"]] != [evidence[k] for k in order]:
            raise refuse("PACKET_UNKNOWN", "the ledger names its cases in an order this host does not know")
        return {"packets": item["packets"], "receipts": {f"case-{i}": k for i, k in enumerate(order)}}

    def neutral(self, files):
        """The one native Project among these files, without names and references, and why a Project among them is not shown.
        The Project is None when there is none, more than one, or the Kit refuses to make one anonymous (it needs a person);
        each refusal is named in `refused` (the file's name, the Kit's code and message), so the host can say why."""
        from os_optics_kit.delivery import native
        found, refused = [], []
        for file in files:
            try:
                document = json.loads(Path(file).read_bytes())
            except Exception:  # noqa: BLE001 - other input files are no Projects
                continue
            if not isinstance(document, dict) or "components" not in document:
                continue
            try:
                found.append(quiet(native.anonymous_project(document)))
            except wc.WorkflowError as exc:
                details = {k: v for k, v in exc.as_dict().items() if k not in ("code", "message")}
                more = f" {json.dumps(details, default=str, sort_keys=True)}" if details else ""
                refused.append(f"{Path(file).name}: {exc.code}: {exc}{more}"[:1000])
            except Exception as exc:  # noqa: BLE001 - the host decides what a refusal means
                refused.append(f"{Path(file).name}: {type(exc).__name__}: {exc}"[:500])
        return {"project": found[0] if len(found) == 1 else None, "refused": refused}

    def export(self, instance, out, cuts):
        portfolio = self._act(instance)
        try:
            return {**portfolio.export(out, cuts=tuple(cuts), projects=True), "projects_refused": None}
        except wc.WorkflowError as exc:
            if Path(out).exists():
                raise
            return {**portfolio.export(out, cuts=tuple(cuts)), "projects_refused": exc.code}


def main(side):
    signal.signal(signal.SIGINT, signal.SIG_IGN)  # the host ends this process by closing its input
    server = Meter() if side == "meter" else Ledger()
    send(ready=True)
    for line in sys.stdin:
        request = json.loads(line)
        number, op, args = request["id"], request["op"], request["args"]
        if op == "run":
            server.run(number, args)
        else:
            answer(number, lambda: getattr(server, op)(**args))
    if side == "meter":
        server.close()


main(sys.argv[1])
