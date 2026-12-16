"""FastAPI edition of the local simulator. Bind the host port to loopback only."""
import os
import re
import sqlite3
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import __version__
from .agent import deepseek_model, probe_connection
from .workflow import build_graph
from .config import public_config
from .domain import DomainError, Store
from .runs import RunManager
from .server import WEB


def create_app(db_path=None):
    app = FastAPI(title="Order Lab · local simulation", version=__version__)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"])
    store = Store(Path(db_path or os.getenv("ORDERLAB_DB", "data/api.db")))
    runs = RunManager(store, daily_limit=40)
    mode = os.getenv("ORDERLAB_MODE", "offline")
    if mode not in {"offline", "deepseek"}:
        raise ValueError("Use offline or deepseek")

    graph = build_graph(store, runs, mode)

    @app.exception_handler(DomainError)
    async def domain_error(request, exc):
        return JSONResponse({"error": {"code": exc.code, "message": exc.message}}, exc.status)

    @app.exception_handler(sqlite3.OperationalError)
    async def storage_error(request, exc):
        return JSONResponse({"error": {"code": "DB_BUSY", "message": "数据库暂不可用，请稍后重试"}}, 503)

    @app.middleware("http")
    async def scope(request: Request, call_next):
        if request.method == "POST":
            origin = request.headers.get("origin")
            if origin and origin != str(request.base_url).rstrip("/"):
                return JSONResponse({"error": {"code": "BAD_ORIGIN", "message": "来源不符"}}, 403)
            if request.headers.get("content-type", "").split(";")[0] != "application/json":
                return JSONResponse({"error": {"code": "CONTENT_TYPE", "message": "只支持 JSON"}}, 415)
            size = request.headers.get("content-length", "")
            if not size.isdigit() or len(size) > 5 or not 0 < int(size) <= 16384:
                return JSONResponse({"error": {"code": "BODY_TOO_LARGE", "message": "请求体长度无效"}}, 413)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @app.get("/api/health")
    def health():
        return dict(ok=True, version=__version__, api_version=2, simulation=True, showcase=False, mode=mode)

    @app.get("/api/ready")
    def ready():
        checks = store.state()["checks"]
        consistent = all(v is True for k, v in checks.items() if k != "cash_drift")
        assets = all((WEB / f).is_file() for f in ("index.html", "app.js", "style.css"))
        ok = consistent and assets
        return JSONResponse(dict(ok=ok, ledger_consistent=consistent, web_assets=assets, mode=mode), 200 if ok else 503)

    @app.get("/api/state")
    def state():
        return dict(store.state(), mode=mode)

    @app.get("/api/config")
    def config():
        cfg = public_config() if mode == "deepseek" else dict(configured=False, format_valid=False, model="scripted-rule-demo", hint="本地规则模式")
        return dict(cfg, mode=mode, budget=runs.budget())

    @app.get("/api/orders/{oid}")
    def order(oid: str):
        return store.snapshot(oid)

    @app.post("/api/orders")
    def submit(body: dict):
        return store.submit(body.get("symbol"), body.get("quantity"), body.get("limit_price"), body.get("request_id"))

    @app.post("/api/orders/{oid}/fills")
    def fill(oid: str, body: dict):
        return store.fill(oid, body.get("quantity"), body.get("price"), body.get("request_id"))

    @app.post("/api/orders/{oid}/cancel")
    def cancel(oid: str, body: dict):
        return store.cancel(oid, body.get("request_id"))

    @app.post("/api/assistant")
    def assistant(body: dict):
        oid = body.get("order_id")
        previous = body.get("previous_run_id")
        if previous is not None and (not isinstance(previous,str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}",previous)):
            raise DomainError("INVALID_PREVIOUS", "无效的前一轮记录编号")
        return runs.execute(body.get("request_id"), kind="assistant", question=body.get("question"),previous=previous,
                            order_id=oid, mode=mode, model=deepseek_model() if mode == "deepseek" else "scripted-rule-demo",
                            invoke=lambda q: graph.invoke(dict(question=q,selected=oid,previous=previous))["reply"])

    @app.post("/api/connection-check")
    def probe(body: dict):
        return runs.execute(body.get("request_id"), kind="connection", question="连接检查", order_id=None,
                            mode=mode, model=deepseek_model() if mode == "deepseek" else "scripted-rule-demo",
                            invoke=lambda _: probe_connection(mode))

    @app.get("/api/runs")
    def history(order_id: str | None = None):
        return dict(runs=runs.list(order_id), budget=runs.budget())

    @app.get("/api/runs/{rid}")
    def history_item(rid: str):
        return dict(runs.get(rid), simulation=True, schema_version=2, current_revision=store.revision())

    @app.get("/api/runs/{rid}/export")
    def export(rid: str):
        record = dict(runs.get(rid), simulation=True, schema_version=2)
        filename = re.sub("[^A-Za-z0-9_-]", "_", rid)
        return JSONResponse(record, headers={"Content-Disposition": f'attachment; filename="orderlab-{filename}.json"'})

    @app.get("/", include_in_schema=False)
    def home():
        return FileResponse(WEB / "index.html")

    @app.get("/app.js", include_in_schema=False)
    def javascript():
        return FileResponse(WEB / "app.js", media_type="text/javascript")

    @app.get("/style.css", include_in_schema=False)
    def styles():
        return FileResponse(WEB / "style.css")

    return app
