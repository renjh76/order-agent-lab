"""Durable request replay, local audit history and conservative API-call budget."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
import re
import time
import uuid

from .config import redact
from .domain import DomainError

SCHEMA = '''
CREATE TABLE IF NOT EXISTS assistant_runs (
 id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, kind TEXT NOT NULL,
 question TEXT NOT NULL, order_id TEXT, mode TEXT NOT NULL,
 status TEXT NOT NULL, started_at TEXT NOT NULL, completed_at TEXT,
 started_epoch REAL NOT NULL, budget_day TEXT NOT NULL,
 reserved_calls INTEGER NOT NULL, charged_calls INTEGER NOT NULL DEFAULT 0,
 input_tokens INTEGER, output_tokens INTEGER, result TEXT
);
CREATE INDEX IF NOT EXISTS runs_by_order ON assistant_runs(order_id,started_epoch);
CREATE INDEX IF NOT EXISTS runs_by_day ON assistant_runs(budget_day,status);
'''


class RunManager:
    def __init__(self, store, daily_limit=40, clock=time.time):
        if type(daily_limit) is not int or not 1 <= daily_limit <= 10000:
            raise ValueError('Daily call limit must be between 1 and 10000.')
        self.store, self.daily_limit, self.clock = store, daily_limit, clock
        with store._connection() as c: c.executescript(SCHEMA)
        self.recover()

    def _now(self):
        return datetime.fromtimestamp(self.clock(), timezone.utc).isoformat()

    def _day(self):
        return datetime.fromtimestamp(self.clock(), timezone(timedelta(hours=8))).date().isoformat()

    def _recover(self, c):
        # Never immediately steal an active request from another local server.
        # Sync provider timeout is 15 seconds per call; abandoned runs expire in 120s.
        rows = c.execute("SELECT * FROM assistant_runs WHERE status='running' AND started_epoch<?", (self.clock()-120,)).fetchall()
        for row in rows:
            result = {'status':'interrupted','mode':row['mode'],'model':'unknown',
                      'answer':'上次请求中断，实际用量无法确认，已按预留次数计入预算。查看记录不会重新调用模型；如需再问，请发起新请求。',
                      'events':[],'citations':[], 'metrics':{'model_calls':None,'external_calls':None,
                      'tool_calls':None,'input_tokens':None,'output_tokens':None,'duration_ms':None,'estimated_cost_cny':None}}
            c.execute("UPDATE assistant_runs SET status='interrupted',completed_at=?,charged_calls=reserved_calls,result=? WHERE id=? AND status='running'",
                      (self._now(),json.dumps(result,ensure_ascii=False),row['id']))

    def recover(self):
        # No writer lock for normal history/config reads. Recheck under the
        # transaction before recovering any actually abandoned requests.
        with self.store._read() as c:
            expired = c.execute("SELECT 1 FROM assistant_runs WHERE status='running' AND started_epoch<? LIMIT 1",
                                (self.clock()-120,)).fetchone()
        if not expired:
            return
        with self.store._connection() as c:
            c.execute('BEGIN IMMEDIATE')
            try: self._recover(c); c.commit()
            except Exception: c.rollback(); raise

    def execute(self, request_id, *, kind, question, order_id, mode, model, invoke, previous=None):
        if request_id is None:
            request_id = str(uuid.uuid4())
        if not isinstance(request_id,str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,80}', request_id):
            raise DomainError('INVALID_REQUEST_ID','请求编号格式无效')
        if kind not in ('assistant','connection') or mode not in ('offline','deepseek'):
            raise DomainError('INVALID_RUN','请求类型无效')
        if not isinstance(question,str) or not question.strip() or len(question)>2000:
            raise DomainError('INVALID_QUESTION','请输入 1 至 2000 字的问题')
        if order_id is not None and (not isinstance(order_id,str) or not re.fullmatch(r'O-\d{6,10}', order_id)):
            raise DomainError('INVALID_ORDER_ID','订单号格式为 O-000001')
        question = redact(question)
        payload = dict(kind=kind,question=question,order_id=order_id,mode=mode,model=model)
        if previous is not None:
            payload["previous_run_id"] = previous
        fingerprint = hashlib.sha256(json.dumps(payload,sort_keys=True).encode()).hexdigest()
        reserve = (1 if kind=='connection' else 4) if mode=='deepseek' else 0
        with self.store._connection() as c:
            c.execute('BEGIN IMMEDIATE')
            try:
                self._recover(c)
                old = c.execute('SELECT * FROM assistant_runs WHERE id=?',(request_id,)).fetchone()
                if old:
                    if old['fingerprint'] != fingerprint:
                        raise DomainError('IDEMPOTENCY_CONFLICT','同一请求编号不能修改问题、订单或模型',409)
                    if old['status']=='running':
                        raise DomainError('RUN_IN_PROGRESS','原请求仍在处理。稍后用同一编号重试，不会重复调用模型。',409)
                    result = json.loads(old['result'])
                    c.commit()
                    return dict(result,run_id=request_id,replayed=True)
                if c.execute("SELECT 1 FROM assistant_runs WHERE status='running' LIMIT 1").fetchone():
                    raise DomainError('ASSISTANT_BUSY','已有一个 AI 请求正在执行，请等待完成后重试。',429)
                used = c.execute("SELECT COALESCE(SUM(CASE WHEN status='running' THEN reserved_calls ELSE charged_calls END),0) FROM assistant_runs WHERE budget_day=?",(self._day(),)).fetchone()[0]
                if reserve and used+reserve > self.daily_limit:
                    raise DomainError('DAILY_BUDGET_EXCEEDED',f'当日模型调用预算不足；本次需预留 {reserve} 次。可查看历史记录，或次日再试。',429)
                c.execute('INSERT INTO assistant_runs(id,fingerprint,kind,question,order_id,mode,status,started_at,started_epoch,budget_day,reserved_calls) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
                          (request_id,fingerprint,kind,question,order_id,mode,'running',self._now(),self.clock(),self._day(),reserve))
                c.commit()
            except Exception: c.rollback(); raise
        try:
            result = redact(invoke(question))
        except Exception:
            # Provider details must not be persisted or returned. Unknown spend is conservative.
            result = {'status':'internal_error','mode':mode,'model':model,
                      'answer':'请求未能完成，已保存错误状态，请保留请求编号。', 'events':[],'citations':[],
                      'metrics':{'external_calls':None,'model_calls':None,'tool_calls':None,
                                 'input_tokens':None,'output_tokens':None,'duration_ms':None,'estimated_cost_cny':None}}
        metrics = result.get('metrics',{})
        calls = metrics.get('external_calls')
        charged = calls if type(calls) is int and calls>=0 else reserve
        # With no selection, the assistant may resolve an explicit ID in text.
        # Keep the original fingerprint so a retry still replays the same run.
        resolved_order = (result.get('evidence') or {}).get('order', {}).get('order_id')
        with self.store._connection() as c:
            c.execute("""UPDATE assistant_runs SET status=?,completed_at=?,charged_calls=?,input_tokens=?,
                         output_tokens=?,result=?,order_id=COALESCE(order_id,?) WHERE id=? AND status='running'""",
                      (result['status'],self._now(),charged,metrics.get('input_tokens'),metrics.get('output_tokens'),
                       json.dumps(result,ensure_ascii=False),resolved_order,request_id))
            row = c.execute('SELECT result FROM assistant_runs WHERE id=?',(request_id,)).fetchone()
            result = json.loads(row['result'])
        return dict(result,run_id=request_id,replayed=False)

    def budget(self):
        self.recover()
        with self.store._read() as c:
            row = c.execute("SELECT COALESCE(SUM(charged_calls),0) used, COALESCE(SUM(CASE WHEN status='running' THEN reserved_calls ELSE 0 END),0) reserved, COALESCE(SUM(input_tokens),0) input_tokens,COALESCE(SUM(output_tokens),0) output_tokens,COUNT(*) runs FROM assistant_runs WHERE budget_day=?",(self._day(),)).fetchone()
            unknown = c.execute("SELECT COUNT(*) FROM assistant_runs WHERE budget_day=? AND charged_calls>0 AND (input_tokens IS NULL OR output_tokens IS NULL)",(self._day(),)).fetchone()[0]
            return {'day':self._day(),'timezone':'Asia/Shanghai','limit':self.daily_limit,'used':row['used'],
                    'reserved':row['reserved'],'remaining':max(0,self.daily_limit-row['used']-row['reserved']),
                    'input_tokens':row['input_tokens'],'output_tokens':row['output_tokens'],'unknown_usage_runs':unknown,
                    'runs':row['runs'],'actual_cost_cny':None}

    def list(self, order_id=None, limit=20):
        if type(limit) is not int or not 1 <= limit <= 100:
            raise DomainError('INVALID_LIMIT','记录数量须在 1 至 100 之间')
        self.recover()
        with self.store._read() as c:
            where, params = (' WHERE order_id=?',[order_id]) if order_id else ('',[])
            rows = c.execute('SELECT id,kind,question,order_id,mode,status,started_at,completed_at,charged_calls,input_tokens,output_tokens FROM assistant_runs'+where+' ORDER BY started_epoch DESC,rowid DESC LIMIT ?',params+[limit]).fetchall()
            return [dict(row) for row in rows]

    def get(self, run_id):
        self.recover()
        with self.store._read() as c:
            row = c.execute('SELECT * FROM assistant_runs WHERE id=?',(run_id,)).fetchone()
            if row is None: raise DomainError('RUN_NOT_FOUND','未找到该问答记录',404)
            return {'run_id':row['id'],'kind':row['kind'],'question':row['question'],'order_id':row['order_id'],
                    'started_at':row['started_at'],'completed_at':row['completed_at'],'status':row['status'],
                    'reserved_calls':row['reserved_calls'],'charged_calls':row['charged_calls'],
                    'result':json.loads(row['result']) if row['result'] else None}
