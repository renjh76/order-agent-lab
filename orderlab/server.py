from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

from . import __version__
from .agent import Assistant, deepseek_model, probe_connection
from .config import public_config
from .domain import DomainError, Store
from .runs import RunManager

ROOT = Path(__file__).resolve().parents[1]
WEB = Path(__file__).resolve().parent / 'web'
if not WEB.is_dir():
    WEB = ROOT / 'web'


def make_server(store: Store, mode='offline', port=0, *, daily_limit=40, showcase=False):
    if showcase and mode != 'offline':
        raise ValueError('The disposable demonstration only runs offline')
    runs = RunManager(store,daily_limit=daily_limit)
    def current_mode():
        return ('deepseek' if public_config()['configured'] else 'offline') if mode=='auto' else mode

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def send(self, status, data, content_type='application/json; charset=utf-8', filename=None):
            raw = json.dumps(data, ensure_ascii=False).encode() if not isinstance(data,bytes) else data
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length',str(len(raw)))
            self.send_header('Cache-Control','no-store')
            if filename:
                self.send_header('Content-Disposition',f'attachment; filename="{filename}"')
            self.send_header('X-Content-Type-Options','nosniff')
            self.send_header('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            try: self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError): pass

        def check_host(self):
            allowed = {f'127.0.0.1:{self.server.server_port}',f'localhost:{self.server.server_port}'}
            if self.headers.get('Host') not in allowed:
                raise DomainError('BAD_HOST','仅允许通过本机地址访问',403)

        def do_GET(self):
            try:
                self.check_host()
                return self.get_route()
            except DomainError as e:
                return self.send(e.status,{'error':{'code':e.code,'message':e.message}})
            except (sqlite3.OperationalError, OSError):
                return self.send(503,{'error':{'code':'STORAGE_UNAVAILABLE','message':'本地存储暂时不可用，请稍后重试'}})
            except Exception:
                return self.send(500,{'error':{'code':'INTERNAL_ERROR','message':'本地服务异常，请保留操作步骤以便排查'}})

        def get_route(self):
            path = urlsplit(self.path).path
            if path == '/api/health':
                return self.send(200,{'ok':True,'mode':current_mode(),'simulation':True,'api_version':2,
                                      'version':__version__, 'showcase':showcase})
            if path == '/api/ready':
                checks = store.state()['checks']
                consistent = all(value is True for name, value in checks.items() if name != 'cash_drift')
                assets = all((WEB / name).is_file() for name in ('index.html','app.js','style.css'))
                ok = consistent and assets
                return self.send(200 if ok else 503, {'ok':ok,'version':__version__,
                    'ledger_consistent':consistent,'web_assets':assets,'simulation':True,'mode':current_mode()})
            if path == '/api/state':
                return self.send(200, dict(store.state(),mode=current_mode()))
            if path == '/api/config':
                cfg = public_config() if mode != 'offline' else {
                    'configured':False, 'format_valid':False, 'model':'scripted-rule-demo',
                    'hint':'离线模式不读取模型配置。'}
                return self.send(200,dict(cfg,mode=current_mode(),budget=runs.budget()))
            if path == '/api/runs':
                params = parse_qs(urlsplit(self.path).query)
                return self.send(200,{'runs':runs.list(params.get('order_id',[None])[0]),'budget':runs.budget()})
            if m := re.fullmatch(r'/api/runs/([A-Za-z0-9_.:-]{1,80})(/export)?',path):
                run_id, export = m.groups()
                record = dict(runs.get(run_id),simulation=True,schema_version=2)
                # Replay can warn about newer writes. Exports stay point-in-time.
                if not export:
                    record['current_revision'] = store.revision()
                return self.send(200,record,filename=f'orderlab-run-{re.sub("[^A-Za-z0-9_-]","_",run_id)}.json' if export else None)
            if m := re.fullmatch(r'/api/orders/(O-\d{6,10})',path):
                return self.send(200,store.snapshot(m.group(1)))
            assets = {'/':('index.html','text/html; charset=utf-8'), '/app.js':('app.js','text/javascript; charset=utf-8'),'/style.css':('style.css','text/css; charset=utf-8')}
            if path in assets:
                name,mime = assets[path]
                return self.send(200,(WEB/name).read_bytes(),mime)
            return self.send(404,{'error':{'code':'NOT_FOUND','message':'Not found'}})

        def do_POST(self):
            try:
                self.check_host()
                origin = self.headers.get('Origin')
                allowed = {f'http://127.0.0.1:{self.server.server_port}',f'http://localhost:{self.server.server_port}'}
                if origin and origin not in allowed:
                    raise DomainError('BAD_ORIGIN','不接受其他站点发起的写入',403)
                if self.headers.get('Content-Type','').split(';')[0] != 'application/json':
                    raise DomainError('CONTENT_TYPE','请求须为 JSON',415)
                try:
                    length = int(self.headers.get('Content-Length','0'))
                except ValueError:
                    raise DomainError('INVALID_BODY','请求长度无效')
                if not 0 < length <= 16384:
                    raise DomainError('BODY_TOO_LARGE','请求长度须在 1 至 16384 字节内',413)
                try:
                    data = json.loads(self.rfile.read(length))
                except (ValueError,UnicodeDecodeError):
                    raise DomainError('INVALID_JSON','JSON 格式错误')
                if not isinstance(data,dict):
                    raise DomainError('INVALID_BODY','请求须为 JSON 对象')
                path = urlsplit(self.path).path
                if path == '/api/orders':
                    result = store.submit(data.get('symbol'),data.get('quantity'),data.get('limit_price'),data.get('request_id'))
                elif m := re.fullmatch(r'/api/orders/(O-\d{6,10})/(fills|cancel)',path):
                    oid,action = m.groups()
                    if action == 'fills':
                        result = store.fill(oid,data.get('quantity'),data.get('price'),data.get('request_id'))
                    else:
                        result = store.cancel(oid,data.get('request_id'))
                elif path == '/api/assistant':
                    actual_mode = current_mode()
                    result = runs.execute(data.get('request_id'),kind='assistant',question=data.get('question'),
                                          order_id=data.get('order_id'),mode=actual_mode,model=deepseek_model() if actual_mode=='deepseek' else 'scripted-rule-demo',
                                          invoke=lambda question:Assistant(store,mode=actual_mode).ask(question,data.get('order_id')))
                elif path == '/api/connection-check':
                    actual_mode = current_mode()
                    result = runs.execute(data.get('request_id'),kind='connection',question='连接检查',order_id=None,
                                          mode=actual_mode,model=deepseek_model() if actual_mode=='deepseek' else 'scripted-rule-demo',
                                          invoke=lambda _:probe_connection(actual_mode))
                else:
                    raise DomainError('NOT_FOUND','接口不存在',404)
                return self.send(200,result)
            except DomainError as e:
                return self.send(e.status,{'error':{'code':e.code,'message':e.message}})
            except sqlite3.OperationalError:
                return self.send(503,{'error':{'code':'DB_BUSY','message':'数据库繁忙，请稍后使用相同请求编号重试'}})
            except Exception:
                return self.send(500,{'error':{'code':'INTERNAL_ERROR','message':'本地服务异常'}})

    server = ThreadingHTTPServer(('127.0.0.1',port),Handler)
    server.daemon_threads = True
    return server


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--db',type=Path,default=ROOT/'data/demo.db')
    parser.add_argument('--mode',choices=['offline','deepseek','auto'],default='auto')
    parser.add_argument('--port',type=int,default=8765)
    parser.add_argument('--daily-call-limit',type=int,default=40)
    args = parser.parse_args()
    mode = args.mode
    server = make_server(Store(args.db),mode,args.port,daily_limit=args.daily_call_limit)
    print(f'Order Lab: http://127.0.0.1:{server.server_port}  mode={mode}',flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
