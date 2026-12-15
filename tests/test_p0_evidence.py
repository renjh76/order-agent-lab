import json
import pytest
from langchain_core.messages import AIMessage
from orderlab.agent import Assistant
from orderlab.config import public_config,settings
import orderlab.agent as agent


class Sequence:
    def __init__(self, steps): self.steps=iter(steps)
    def bind_tools(self,tools): return self
    def invoke(self,messages):
        step=next(self.steps)
        return step() if callable(step) else step


def call(name,args):
    return AIMessage(content='',tool_calls=[{'name':name,'args':args,'id':'test-'+name,'type':'tool_call'}])


def full_cash_query(oid):
    requests = [('lookup_order', {'order_id':oid}),
                ('lookup_rule', {'topic':'cancel'}),
                ('lookup_rule', {'topic':'fill'}),
                ('lookup_rule', {'topic':'conservation'}),
                ('reconcile_cash', {'order_id':oid})]
    return AIMessage(content='',tool_calls=[
        {'name':name,'args':args,'id':f'call-{i}','type':'tool_call'}
        for i,(name,args) in enumerate(requests)])


def test_full_cash_explanation_can_read_all_rules_before_reconciliation(store):
    oid=store.submit('DEMO',100,'10','s')['order_id']
    store.fill(oid,40,'9.80','f')
    store.cancel(oid,'c')
    before=store.state()
    model=Sequence([full_cash_query(oid), AIMessage(content='撤单释放 600 元，价差 8 元，支出 392 元。')])
    r=Assistant(store,model=model).ask('请结合订单、成交和撤单规则验证资金是否守恒。',oid)
    assert r['status']=='ok'
    assert r['metrics']['model_calls']==2 and r['metrics']['tool_calls']==5
    assert r['events'][-1]['name']=='reconcile_cash'
    assert r['evidence']['cash']['cancel_released']=='600.00'
    assert r['evidence']['cash']['price_improvement_released']=='8.00'
    assert r['evidence']['cash']['consistent'] and store.state()==before


def test_tool_cap_reports_local_limit_and_stops_before_sixth_execution(store):
    oid=store.submit('DEMO',100,'10','s')['order_id']
    model=Sequence([full_cash_query(oid), call('lookup_order',{'order_id':oid})])
    r=Assistant(store,model=model).ask('请核对资金',oid)
    assert r['status']=='budget_exceeded'
    assert r['error']['code']=='TOOL_CALL_LIMIT' and r['error']['limit']==5
    assert len(r['events'])==r['metrics']['tool_calls']==5
    assert r['metrics']['model_calls']==2


def test_rule_lookup_alone_cannot_support_order_facts(store):
    oid=store.submit('DEMO',100,'10','s')['order_id']
    model=Sequence([call('lookup_rule',{'topic':'cancel'}),AIMessage(content='已经成交100股')])
    r=Assistant(store,model=model).ask('订单状态',oid)
    assert r['status']=='ungrounded' and '已经成交100股' not in r['answer']


def test_refund_question_requires_reconciliation_and_rules(store):
    oid=store.submit('DEMO',100,'10','s')['order_id']
    model=Sequence([call('lookup_order',{'order_id':oid}),AIMessage(content='已退1000元')])
    r=Assistant(store,model=model).ask('撤单退了多少资金',oid)
    assert r['status']=='ungrounded' and set(r['missing_tools'])=={'lookup_rule','reconcile_cash'}


def test_tools_share_snapshot_and_flag_concurrent_ledger_change(store):
    oid=store.submit('DEMO',100,'10','s')['order_id']
    def change_then_reconcile():
        store.fill(oid,40,'9.8','f')
        return call('reconcile_cash',{'order_id':oid})
    model=Sequence([call('lookup_order',{'order_id':oid}),change_then_reconcile,
                    call('lookup_rule',{'topic':'cancel'}),AIMessage(content='快照解释')])
    r=Assistant(store,model=model).ask('请核对资金',oid)
    assert r['status']=='stale_evidence'
    assert r['evidence']['order']['filled_quantity']==0
    cash=next(e['output'] for e in r['events'] if e['name']=='reconcile_cash')
    assert cash['order']['filled_quantity']==0 and cash['order']['reserved']=='1000.00'
    assert store.get_order(oid)['filled_quantity']==40


def test_corrupt_ledger_blocks_successful_explanation(store):
    oid=store.submit('DEMO',100,'10','s')['order_id']
    with store._connection() as c:c.execute('UPDATE account SET available_cents=available_cents+1')
    r=Assistant(store).ask('核对资金',oid)
    assert r['status']=='integrity_error' and r['evidence']['cash']['consistent'] is False


@pytest.mark.parametrize('status,code',[(401,'AUTH_FAILED'),(402,'INSUFFICIENT_BALANCE'),(429,'PROVIDER_RATE_LIMIT'),
                                      (503,'PROVIDER_UNAVAILABLE'),(400,'PROVIDER_BAD_REQUEST'),(504,'PROVIDER_TIMEOUT')])
def test_provider_failure_is_actionable_without_raw_exception(store,status,code):
    oid=store.submit('DEMO',1,'1','s')['order_id']
    class ProviderFailure(Exception): status_code=status
    def fail(): raise ProviderFailure('Authorization: sk-private-test-value')
    r=Assistant(store,model=Sequence([fail])).ask('状态',oid)
    assert r['error']['code']==code and r['status']=='model_error'
    assert 'sk-private' not in json.dumps(r) and 'Authorization' not in json.dumps(r)


def test_config_file_overrides_inherited_stale_key_and_reloads(tmp_path,monkeypatch):
    path=tmp_path/'.env'
    monkeypatch.setenv('DEEPSEEK_API_KEY','sk-stale-test')
    path.write_text('DEEPSEEK_API_KEY=sk-first-test\n',encoding='utf-8')
    assert settings(path)['DEEPSEEK_API_KEY']=='sk-first-test'
    path.write_text('DEEPSEEK_API_KEY=sk-second-test\n',encoding='utf-8')
    assert settings(path)['DEEPSEEK_API_KEY']=='sk-second-test'
    assert public_config(path)['format_valid'] and 'sk-second' not in json.dumps(public_config(path))


def test_cancelled_quantity_is_not_open_quantity(store):
    oid=store.submit('DEMO',100,'10','s')['order_id']
    store.fill(oid,40,'9.8','f');store.cancel(oid,'c')
    o=store.snapshot(oid)['order']
    assert o['remaining_quantity']==60 and o['cancelled_quantity']==60 and o['open_quantity']==0


def test_invalid_key_format_never_constructs_provider_client(store,monkeypatch):
    oid=store.submit('DEMO',1,'1','s')['order_id']
    monkeypatch.setattr(agent,'public_config',lambda:{'model':'deepseek-flash','configured':True,'format_valid':False,'hint':'请重新配置'})
    monkeypatch.setattr(agent,'live_model',lambda:pytest.fail('No provider call for invalid config'))
    r=Assistant(store,mode='deepseek').ask('状态',oid)
    assert r['status']=='configuration_required' and r['metrics']['external_calls']==0


def test_connection_probe_records_one_failed_attempt_without_secret(monkeypatch):
    class AuthError(Exception): status_code=401
    class Client:
        def invoke(self,_):raise AuthError('sk-do-not-echo')
    monkeypatch.setattr(agent,'public_config',lambda:{'model':'deepseek-flash','configured':True,'format_valid':True})
    monkeypatch.setattr(agent,'live_model',lambda **_:Client())
    r=agent.probe_connection()
    assert r['error']['code']=='AUTH_FAILED' and r['metrics']['external_calls']==1
    assert r['metrics']['input_tokens'] is None and 'sk-do-not-echo' not in json.dumps(r)
