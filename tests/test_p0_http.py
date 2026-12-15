import json
import urllib.request
from tests.test_http import post


def get(url,path):
    with urllib.request.urlopen(url+path) as r:return json.load(r)


def test_history_replay_export_and_order_filter(service):
    url,store=service
    oid=store.submit('DEMO',100,'10','s')['order_id']
    data={'request_id':'ask-1','order_id':oid,'question':'订单状态'}
    code,r=post(url,'/api/assistant',data)
    assert code==200 and r['run_id']=='ask-1' and not r['replayed']
    assert post(url,'/api/assistant',data)[1]['replayed']
    history=get(url,'/api/runs?order_id='+oid)
    assert len(history['runs'])==1 and history['budget']['used']==0
    assert get(url,'/api/runs?order_id=O-000002')['runs']==[]
    exported=get(url,'/api/runs/ask-1/export')
    assert exported['result']['evidence']['order']['order_id']==oid
    assert exported['simulation'] and exported['schema_version']==2
    assert get(url,'/api/orders/'+oid)['cash']['fees']=='0.00'


def test_config_status_exposes_no_key_and_connection_check_is_offline(service):
    url,_=service
    c=get(url,'/api/config')
    assert 'key' not in c and 'DEEPSEEK_API_KEY' not in json.dumps(c)
    r=post(url,'/api/connection-check',{'request_id':'connect'})[1]
    assert r['status']=='offline' and r['metrics']['external_calls']==0


def test_host_header_protects_local_read_endpoints(service):
    url,_=service
    req=urllib.request.Request(url+'/api/runs',headers={'Host':'untrusted.example'})
    try: urllib.request.urlopen(req);assert False
    except urllib.error.HTTPError as e:
        assert e.code==403 and json.load(e)['error']['code']=='BAD_HOST'
