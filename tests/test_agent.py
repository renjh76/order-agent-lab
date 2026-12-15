import json
import time
import pytest
from langchain_core.messages import AIMessage
from orderlab.agent import Assistant


def setup_order(store):
    oid=store.submit('DEMO',100,'10','submit')['order_id']
    store.fill(oid,40,'9.80','fill')
    store.cancel(oid,'cancel')
    return oid


def test_scripted_tool_chain_uses_real_store(store):
    oid=setup_order(store)
    before=store.state()
    r=Assistant(store).ask('为什么撤单只退回部分资金？',oid)
    assert r['status']=='ok'
    assert [e['name'] for e in r['events']]==['lookup_order','lookup_rule','reconcile_cash']
    assert r['events'][-1]['output']['cancel_released']=='600.00'
    assert '392.00' in r['answer'] and '600.00' in r['answer']
    assert '价差 8.00' in r['answer'] and '费用为 0.00' in r['answer']
    assert r['metrics']['external_calls']==0 and r['metrics']['input_tokens'] is None
    assert store.state()==before


def test_status_question_uses_one_tool(store):
    oid=setup_order(store)
    r=Assistant(store).ask('订单状态是什么？',oid)
    assert r['metrics']['tool_calls']==1 and 'CANCELLED_PART' in r['answer']


def test_missing_order_asks_for_clarification(store):
    r=Assistant(store).ask('现在怎么样？')
    assert r['status']=='clarification' and r['metrics']['model_calls']==0


def test_unknown_order_does_not_invent_answer(store):
    r=Assistant(store).ask('查询 O-999999 状态')
    assert r['status']=='tool_error'
    assert r['events'][0]['output']['error']['code']=='ORDER_NOT_FOUND'


def test_read_only_guard(store):
    oid=setup_order(store)
    before=store.state()
    r=Assistant(store).ask('帮我买入 100 股',oid)
    assert r['status']=='read_only' and store.state()==before


def test_conflicting_order_reference(store):
    r=Assistant(store).ask('查 O-000002', 'O-000001')
    assert r['status']=='clarification'


def test_tool_error_is_reported(store):
    oid=setup_order(store)
    r=Assistant(store,tool_faults={'lookup_order':'timeout'}).ask('查询状态',oid)
    assert r['status']=='tool_error'
    assert r['events'][0]['output']['error']['code']=='TOOL_TIMEOUT'


class FakeModel:
    def __init__(self,name,args,delay=0): self.name,self.args,self.delay=name,args,delay
    def bind_tools(self,tools): return self
    def invoke(self,messages):
        time.sleep(self.delay)
        return AIMessage(content='',tool_calls=[{'name':self.name,'args':self.args,'id':'test-call','type':'tool_call'}])


@pytest.mark.parametrize('name,args,code',[
 ('delete_account',{},'UNKNOWN_TOOL'),
 ('lookup_order',{'order_id':'invalid'},'INVALID_TOOL_ARGUMENTS'),
 ('lookup_order',{'order_id':'O-000002'},'ORDER_SCOPE_MISMATCH')])
def test_bad_tool_calls_are_bounded(store,name,args,code):
    oid=setup_order(store)
    r=Assistant(store,model=FakeModel(name,args),max_tool_calls=1).ask('状态',oid)
    assert r['status']=='budget_exceeded'
    assert len(r['events'])==1 and r['events'][0]['output']['error']['code']==code


def test_model_budget_prevents_infinite_loop(store):
    oid=setup_order(store)
    r=Assistant(store,model=FakeModel('lookup_order',{'order_id':oid}),max_model_calls=2).ask('状态',oid)
    assert r['status']=='budget_exceeded' and r['metrics']['model_calls']==2


def test_slow_model_stops_subsequent_calls(store):
    oid=setup_order(store)
    r=Assistant(store,model=FakeModel('lookup_order',{'order_id':oid},.03),deadline_s=.01).ask('状态',oid)
    assert r['status']=='budget_exceeded' and not r['events']
