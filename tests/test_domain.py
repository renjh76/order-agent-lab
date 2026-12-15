from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import sqlite3
from contextlib import closing

import pytest

from orderlab.domain import DomainError


def order(store, q=100, p='10.00', key='submit'):
    return store.submit('DEMO',q,p,key)['order_id']


def assert_balances(store, available, frozen, spent):
    state = store.state()
    assert state['account'] == {'initial':'10000.00','available':available,'frozen':frozen,'spent':spent}
    assert all(v for k,v in state['checks'].items() if k!='cash_drift')


def test_partial_fill_cancel_and_repeat(store):
    oid=order(store)
    assert_balances(store,'9000.00','1000.00','0.00')
    store.fill(oid,40,'9.80','fill')
    assert_balances(store,'9008.00','600.00','392.00')
    result=store.cancel(oid,'cancel')
    assert result['status']=='CANCELLED_PART' and result['filled_quantity']==40
    assert_balances(store,'9608.00','0.00','392.00')
    store.cancel(oid,'cancel')
    store.cancel(oid,'second-request')
    assert_balances(store,'9608.00','0.00','392.00')
    assert len(store.state()['ledger'])==3


def test_cancel_unfilled(store):
    oid=order(store)
    assert store.cancel(oid,'cancel')['status']=='CANCELLED_ALL'
    assert_balances(store,'10000.00','0.00','0.00')


def test_complete_fill_and_reject_cancel(store):
    oid=order(store)
    assert store.fill(oid,100,'9.90','fill')['status']=='FILLED_ALL'
    with pytest.raises(DomainError,match='全部成交'):
        store.cancel(oid,'cancel')
    assert_balances(store,'9010.00','0.00','990.00')


def test_two_fills_with_decimal_prices(store):
    oid=order(store,3,'0.30')
    store.fill(oid,1,'0.10','first')
    store.fill(oid,2,'0.20','second')
    assert_balances(store,'9999.50','0.00','0.50')


def test_exact_balance_boundary(store):
    order(store,1000,'10')
    assert_balances(store,'0.00','10000.00','0.00')
    with pytest.raises(DomainError) as e:
        order(store,1,'0.01','other')
    assert e.value.code=='INSUFFICIENT_FUNDS'
    assert len(store.state()['orders'])==1


@pytest.mark.parametrize('qty',[0,-1,1.5,True,'100',1_000_001])
def test_invalid_quantity_leaves_ledger_unchanged(store,qty):
    with pytest.raises(DomainError) as e: order(store,qty)
    assert e.value.code=='INVALID_QUANTITY'
    assert store.state()['orders']==[] and store.state()['ledger']==[]


@pytest.mark.parametrize('price',['0','-1','9.801','NaN','Infinity','1e3',True,'1000001'])
def test_invalid_price_leaves_ledger_unchanged(store,price):
    with pytest.raises(DomainError) as e: order(store,p=price)
    assert e.value.code=='INVALID_PRICE'
    assert_balances(store,'10000.00','0.00','0.00')


def test_submit_and_fill_idempotency(store):
    oid=order(store)
    assert order(store)==oid
    a=store.fill(oid,40,'9.80','fill')
    assert store.fill(oid,40,'9.80','fill')==a
    assert len(store.state()['ledger'])==2
    assert_balances(store,'9008.00','600.00','392.00')


def test_conflicting_idempotency_key(store):
    order(store)
    with pytest.raises(DomainError) as e: order(store,101)
    assert e.value.code=='IDEMPOTENCY_CONFLICT'
    assert_balances(store,'9000.00','1000.00','0.00')


@pytest.mark.parametrize('qty,price,code',[(101,'10','OVERFILL'),(1,'10.01','PRICE_ABOVE_LIMIT')])
def test_bad_fill_rolls_back(store,qty,price,code):
    oid=order(store)
    before=store.state()
    with pytest.raises(DomainError) as e: store.fill(oid,qty,price,'fill')
    assert e.value.code==code
    assert store.state()==before


def test_multiple_orders_reconcile(store):
    first=order(store)
    second=order(store,50,'20','second')
    store.fill(first,40,'9.80','fill')
    store.cancel(first,'cancel')
    assert_balances(store,'8608.00','1000.00','392.00')
    assert store.get_order(second)['reserved']=='1000.00'


def test_reconcile_distinguishes_price_improvement_from_refund(store):
    oid=order(store)
    store.fill(oid,40,'9.80','fill')
    store.cancel(oid,'cancel')
    evidence=store.reconcile(oid)
    assert evidence['cancel_released']=='600.00'
    assert evidence['price_improvement_released']=='8.00'
    assert evidence['fees']=='0.00'
    assert evidence['order']['spent']=='392.00'


def test_transaction_rolls_back_on_failed_invariant(store):
    oid=order(store)
    with closing(sqlite3.connect(store.path)) as c:
        c.execute('UPDATE account SET available_cents=available_cents+1')
        c.commit()
    before=store.state()
    with pytest.raises(DomainError) as e: store.fill(oid,40,'9.80','fill')
    assert e.value.code=='INVARIANT_VIOLATION'
    assert store.state()==before


def test_cancel_then_fill_is_rejected(store):
    oid=order(store)
    store.cancel(oid,'cancel')
    with pytest.raises(DomainError) as e: store.fill(oid,1,'9.80','fill')
    assert e.value.code=='ORDER_CLOSED'
    assert_balances(store,'10000.00','0.00','0.00')


def test_concurrent_fill_cancel_serializes_without_cash_loss(store):
    oid=order(store)
    barrier=Barrier(2)
    def run(kind):
        barrier.wait()
        try:
            return store.fill(oid,40,'9.80','fill') if kind=='fill' else store.cancel(oid,'cancel')
        except DomainError as e: return {'error':e.code}
    with ThreadPoolExecutor(max_workers=2) as pool: results=list(pool.map(run,['fill','cancel']))
    state=store.state()
    assert all(v for k,v in state['checks'].items() if k!='cash_drift')
    final=store.get_order(oid)
    assert final['status'] in ['CANCELLED_PART','CANCELLED_ALL']
    assert state['account']['available'] == ('9608.00' if final['filled_quantity']==40 else '10000.00')
    assert all('error' not in r or r['error']=='ORDER_CLOSED' for r in results)


def test_concurrent_double_cancel_records_one_release(store):
    oid=order(store)
    barrier=Barrier(2)
    def run(i):
        barrier.wait()
        return store.cancel(oid,f'cancel-{i}')
    with ThreadPoolExecutor(max_workers=2) as pool: list(pool.map(run,[1,2]))
    assert_balances(store,'10000.00','0.00','0.00')
    assert len(store.state()['ledger'])==2
