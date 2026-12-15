import json
import urllib.request
import urllib.error
import pytest


def post(url,path,data,origin=None):
    req=urllib.request.Request(url+path,data=json.dumps(data).encode(),headers={'Content-Type':'application/json',**({'Origin':origin} if origin else {})})
    try:
        with urllib.request.urlopen(req) as r: return r.status,json.load(r)
    except urllib.error.HTTPError as r: return r.code,json.load(r)


def test_api_order_idempotency_and_conflict(service):
    url,store=service
    data={'symbol':'DEMO','quantity':100,'limit_price':'10','request_id':'s'}
    assert post(url,'/api/orders',data)[0]==200
    assert post(url,'/api/orders',data)[1]['order_id']=='O-000001'
    data['quantity']=101
    code,body=post(url,'/api/orders',data)
    assert code==409 and body['error']['code']=='IDEMPOTENCY_CONFLICT'
    assert len(store.state()['orders'])==1


def test_untrusted_web_origin_cannot_write(service):
    url,store=service
    code,body=post(url,'/api/orders',{},'https://other.example')
    assert code==403 and store.state()['orders']==[]


@pytest.mark.parametrize('data,expected',[(None,'INVALID_BODY'),([], 'INVALID_BODY'),({},'INVALID_SYMBOL')])
def test_malformed_inputs_return_structured_error(service,data,expected):
    url,_=service
    code,body=post(url,'/api/orders',data)
    assert code==400 and body['error']['code']==expected


def test_api_cancellation_has_same_ledger_result(service):
    url,store=service
    oid=post(url,'/api/orders',{'symbol':'DEMO','quantity':100,'limit_price':'10','request_id':'s'})[1]['order_id']
    assert post(url,f'/api/orders/{oid}/fills',{'quantity':40,'price':'9.80','request_id':'f'})[0]==200
    assert post(url,f'/api/orders/{oid}/cancel',{'request_id':'c'})[0]==200
    assert store.state()['account']['available']=='9608.00'


def test_http_body_limit(service):
    url,_=service
    code,body=post(url,'/api/assistant',{'question':'a'*17000})
    assert code==413 and body['error']['code']=='BODY_TOO_LARGE'
