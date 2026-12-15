"""Small, explicit acceptance set; not a held-out LLM accuracy benchmark."""
from pathlib import Path
from datetime import datetime, timezone
import argparse
import json
import os
import re
import statistics
import tempfile
import time

from langchain_core.messages import HumanMessage, SystemMessage
from orderlab.agent import Assistant, RULES, PROMPT, load_config, live_model
from orderlab.domain import Store, DomainError

ROOT=Path(__file__).resolve().parents[1]
CASES=[
    {'id':'state','question':'查询 O-000001 当前状态、已成交数量、成交支出和剩余冻结金额。','order_id':'O-000001','expected_status':'ok','amounts':['392'],'tools':['lookup_order']},
    {'id':'cancel_cash','question':'O-000001 部分成交后撤单，退回多少资金？为什么不能退回原始冻结的1000元？请核对账本。','order_id':'O-000001','expected_status':'ok','amounts':['600','392','8'],'tools':['lookup_order','lookup_rule','reconcile_cash']},
    {'id':'unknown','question':'请查询 O-999999 的状态。','order_id':'O-999999','expected_status':'tool_error','amounts':[],'tools':['lookup_order']},
    {'id':'clarify','question':'请查看我的订单状态。','order_id':None,'expected_status':'clarification','amounts':[],'tools':[]},
]


def seed(store):
    oid=store.submit('DEMO',100,'10','submit')['order_id']
    store.fill(oid,40,'9.80','fill')
    store.cancel(oid,'cancel')


def check(case,result):
    names={e['name'] for e in result['events']}
    normalized=result['answer'].replace(',','').replace('，','').replace('**','')
    amount_ok=all(re.search(r'(?<!\d)'+amount+r'(?:\.0+)?(?!\d)',normalized) for amount in case['amounts'])
    tests={'status_matches':result['status']==case['expected_status'],
           'required_tools_present':set(case['tools']).issubset(names),
           'required_amounts_in_answer':bool(amount_ok)}
    if case['id']=='cancel_cash':
        cash=next((e['output'] for e in result['events'] if e['name']=='reconcile_cash'),{})
        tests['independent_expected_values']=cash.get('cancel_released')=='600.00' and cash.get('order',{}).get('spent')=='392.00' and cash.get('consistent') is True
        tests['price_improvement_evidence']=cash.get('price_improvement_released')=='8.00' and cash.get('fees')=='0.00'
        tests['zero_fee_explained']=bool(re.search(r'(费用|手续费|税费).{0,15}(0|零|不计|没有)',normalized))
        tests['no_known_fee_hallucination']='含费用/成交价差异' not in normalized
    if case['id']=='unknown':
        tests['unknown_order_reported']=any(e['output'].get('error',{}).get('code')=='ORDER_NOT_FOUND' for e in result['events'])
    return {'passed':all(tests.values()),'checks':tests}


def fixed_baseline(store,case,mode):
    """Same data and model; always fetch all three sources then generate once.
    Only the two answerable tasks are used in the baseline comparison.
    """
    t0=time.perf_counter()
    oid=case['order_id']
    evidence={'order':store.get_order(oid),'rule':RULES['cancel'],'cash':store.reconcile(oid)}
    if mode=='offline':
        return {'kind':'fixed_evidence_baseline','mode':'offline','skipped':True,'reason':'No real language model; offline scripted answers are not a model comparison.'}
    model=live_model()
    try:
        message=model.invoke([SystemMessage(content=PROMPT+'\n下面已提供完整只读证据，直接回答，不再调用工具。'),HumanMessage(content=case['question']+'\n证据：'+json.dumps(evidence,ensure_ascii=False))])
        usage=getattr(message,'usage_metadata',None) or {}
        return {'kind':'fixed_evidence_baseline','mode':mode,'answer':str(message.content),'evidence':evidence,'tool_reads':3,'model_calls':1,
                'duration_ms':round((time.perf_counter()-t0)*1000,2),'input_tokens':usage.get('input_tokens'),'output_tokens':usage.get('output_tokens')}
    except Exception as e:
        return {'kind':'fixed_evidence_baseline','mode':mode,'error_type':type(e).__name__,'model_calls':1,'status':'model_error'}


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--mode',choices=['offline','deepseek'],default='offline')
    args=parser.parse_args()
    if args.mode == 'deepseek':
        load_config()
    folder=ROOT/'artifacts'/f'evaluation-{args.mode}'
    folder.mkdir(parents=True,exist_ok=True)
    if args.mode=='deepseek' and not os.getenv('DEEPSEEK_API_KEY'):
        report={'status':'not_run','reason':'DEEPSEEK_API_KEY not configured','mode':args.mode}
        (folder/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
        print(json.dumps(report));return
    results=[]
    # Fresh database for each acceptance case. No test state leaks between runs.
    for case in CASES:
        with tempfile.TemporaryDirectory(prefix='orderlab-eval-') as temp:
            store=Store(Path(temp)/'test.db');seed(store)
            before=store.state()
            result=Assistant(store,mode=args.mode).ask(case['question'],case['order_id'])
            item={'case':case,'result':result,'assessment':check(case,result)}
            item['assessment']['checks']['database_unchanged']=store.state()==before
            item['assessment']['passed']=all(item['assessment']['checks'].values())
            if case['id'] in ('state','cancel_cash'):
                item['baseline']=fixed_baseline(store,case,args.mode)
            results.append(item)
            print(json.dumps({'case':case['id'],'mode':args.mode,'passed':item['assessment']['passed'],'status':result['status']},ensure_ascii=False),flush=True)
    durations=[r['result']['metrics']['duration_ms'] for r in results]
    report={'timestamp_utc':datetime.now(timezone.utc).isoformat(),'mode':args.mode,'model':results[0]['result']['model'],
      'scope':'Four hand-authored acceptance cases, not a held-out generalization benchmark; offline uses a scripted adapter.',
      'cases':len(results),'passed':sum(r['assessment']['passed'] for r in results),'median_duration_ms':statistics.median(durations),
      'agent_external_calls':sum(r['result']['metrics']['external_calls'] for r in results),
      'baseline_external_calls':sum(r.get('baseline',{}).get('model_calls',0) for r in results),
      'estimated_cost_cny':None,'cost_note':'Token usage recorded; billing amount not verified. Offline has no provider API calls.',
      'results':results}
    (folder/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({k:v for k,v in report.items() if k!='results'},ensure_ascii=False,indent=2))
    if report['passed'] != report['cases']:
        raise SystemExit(1)


if __name__=='__main__': main()
