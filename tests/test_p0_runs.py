import json
from datetime import datetime,timedelta,timezone
import threading
from concurrent.futures import ThreadPoolExecutor
import pytest
from orderlab.runs import RunManager
from orderlab.domain import DomainError


def result(calls=2):
    return {'status':'ok','answer':'已完成','mode':'deepseek','model':'test',
            'events':[], 'citations':[], 'metrics':{'external_calls':calls,'model_calls':calls,
            'tool_calls':1,'input_tokens':30,'output_tokens':5}}


def ask(manager, rid, invoke=lambda _:result(), **changes):
    options=dict(kind='assistant',question='查询订单',order_id=None,mode='deepseek',model='test',invoke=invoke)
    options.update(changes)
    return manager.execute(rid,**options)


def test_replay_survives_manager_restart_without_new_call(store):
    calls=[]
    first=ask(RunManager(store),'req-1',lambda q:(calls.append(q) or result()))
    manager=RunManager(store)
    replay=ask(manager,'req-1',lambda _:pytest.fail('Replay must not invoke provider'))
    assert first['replayed'] is False and replay['replayed'] is True
    assert len(calls)==1 and manager.budget()['used']==2
    assert manager.get('req-1')['result']['metrics']['input_tokens']==30


def test_request_id_cannot_be_reused_for_changed_payload(store):
    manager=RunManager(store);ask(manager,'same')
    with pytest.raises(DomainError) as e: ask(manager,'same',question='另一个问题')
    assert e.value.code=='IDEMPOTENCY_CONFLICT' and len(manager.list())==1


def test_concurrent_requests_reserve_budget_and_do_not_double_call(store):
    manager=RunManager(store,daily_limit=4);entered=threading.Event();release=threading.Event()
    def invoke(_): entered.set();assert release.wait(3);return result(2)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future=pool.submit(ask,manager,'first',invoke)
        assert entered.wait(3)
        try:
            assert manager.budget()['reserved']==4
            with pytest.raises(DomainError) as e: ask(manager,'first')
            assert e.value.code=='RUN_IN_PROGRESS'
            with pytest.raises(DomainError) as e: ask(manager,'second')
            assert e.value.code=='ASSISTANT_BUSY'
        finally: release.set()
        assert future.result()['status']=='ok'
    assert manager.budget()['reserved']==0 and manager.budget()['used']==2
    with pytest.raises(DomainError) as e: ask(manager,'third')
    assert e.value.code=='DAILY_BUDGET_EXCEEDED'
    assert ask(manager,'check',kind='connection',invoke=lambda _:result(1))['status']=='ok'
    assert manager.budget()['used']==3


def test_abandoned_run_recovers_conservatively_without_reexecution(store):
    now=[10000.0];manager=RunManager(store,daily_limit=4,clock=lambda:now[0])
    class Abandoned(BaseException): pass
    def stop(_): raise Abandoned()
    with pytest.raises(Abandoned): ask(manager,'abandoned',stop)
    assert RunManager(store,daily_limit=4,clock=lambda:now[0]).get('abandoned')['status']=='running'
    now[0]+=121
    restored=RunManager(store,daily_limit=4,clock=lambda:now[0])
    replay=ask(restored,'abandoned',lambda _:pytest.fail('Do not auto-retry an interrupted paid request'))
    assert replay['status']=='interrupted' and replay['metrics']['external_calls'] is None
    assert restored.budget()['used']==4 and restored.budget()['unknown_usage_runs']==1


def test_offline_history_does_not_consume_api_budget_and_redacts_secrets(store):
    manager=RunManager(store,daily_limit=1)
    secret='sk-fake-secret-for-test'
    observed=[]
    def invoke(q): observed.append(q);return dict(result(0),answer=secret)
    ask(manager,'offline',invoke,mode='offline',question='我的密钥 '+secret)
    assert secret not in observed[0]
    assert secret not in json.dumps(manager.get('offline'))
    assert secret not in json.dumps(manager.list())
    assert manager.budget()['used']==0 and manager.budget()['remaining']==1


def test_budget_resets_at_shanghai_midnight(store):
    now=[datetime(2026,12,14,23,59,59,tzinfo=timezone(timedelta(hours=8))).timestamp()]
    manager=RunManager(store,daily_limit=4,clock=lambda:now[0])
    ask(manager,'day1',lambda _:result(4));day1=manager.budget()['day']
    now[0]+=2
    assert manager.budget()['day']!=day1 and manager.budget()['used']==0
    assert ask(manager,'day2')['status']=='ok'


def test_audit_schema_upgrade_preserves_existing_account_and_orders(store):
    oid=store.submit('DEMO',100,'10','s')['order_id']
    store.fill(oid,40,'9.80','f');store.cancel(oid,'c')
    before=store.state()
    manager=RunManager(store)
    assert store.state()==before and manager.list()==[]
    assert store.cancel(oid,'c-again')['spent']=='392.00'
    assert store.state()==before


def test_unknown_internal_failure_preserves_history_without_exception_details(store):
    manager=RunManager(store)
    def fail(_): raise RuntimeError('Authorization: sk-do-not-store-this')
    r=ask(manager,'error',fail)
    assert r['status']=='internal_error'
    assert 'Authorization' not in json.dumps(manager.get('error'))
    assert manager.budget()['used']==4
