"""A disposable, loopback-only demo. Every launch starts with fresh simulated data."""
import argparse
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import webbrowser

from . import __version__
from .agent import Assistant
from .domain import Store
from .runs import RunManager
from .server import make_server

QUESTION = "部分成交后撤单，为什么没有退回全部冻结金额？请核对资金。"
SINGLE = ((40, "9.80"),)


def sample(folder, fills=SINGLE, *, inject=False):
    """Build an isolated, known example. Refuse to seed a pre-existing file."""
    path = Path(folder) / "showcase.db"
    path.touch(exist_ok=False)
    store = Store(path, inject_cancel_bug=inject)
    oid = store.submit("DEMO", 100, "10.00", "demo-submit")["order_id"]
    for n, (qty, price) in enumerate(fills):
        store.fill(oid, qty, price, f"demo-fill-{n}")
    store.cancel(oid, "demo-cancel")
    first = store.state()
    store.cancel(oid, "demo-cancel")
    store.cancel(oid, "demo-cancel-again")
    if first != store.state():
        raise RuntimeError("Duplicate cancellation changed the ledger")
    if not inject:
        runs = RunManager(store)
        result = runs.execute("demo-audit", kind="assistant", question=QUESTION, order_id=oid,
                              mode="offline", model="scripted-rule-demo",
                              invoke=lambda q: Assistant(store, mode="offline").ask(q, oid))
        if result["status"] != "ok" or result["metrics"]["external_calls"]:
            raise RuntimeError("Offline demonstration self-check failed")
    return store


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=0, help="0 selects a free local port")
    parser.add_argument("--open", action="store_true", help="Open the interactive demo")
    parser.add_argument("--idle-minutes", type=int, default=0, help="Stop after inactivity (0 disables)")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535 or not 0 <= args.idle_minutes <= 1440:
        parser.error("Invalid port or idle time")
    for name in ("LANGSMITH_TRACING", "LANGCHAIN_TRACING_V2", "LANGCHAIN_TRACING"):
        os.environ[name] = "false"
    with TemporaryDirectory(prefix="orderlab-demo-") as folder:
        with make_server(sample(folder), port=args.port, showcase=True) as server:
            url = f"http://127.0.0.1:{server.server_port}/"
            print(f"Order Lab v{__version__} | Offline demo | {url} | Ctrl+C to stop", flush=True)
            if args.open:
                webbrowser.open(url)
            try:
                if args.idle_minutes:
                    expired = Event()
                    server.timeout = args.idle_minutes * 60
                    server.handle_timeout = expired.set
                    while not expired.is_set():
                        server.handle_request()
                else:
                    server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == "__main__":
    main()
