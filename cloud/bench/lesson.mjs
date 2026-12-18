// Produce fixed examples using the same state transitions as the live simulator.
// Only the built evidence ships to /learn; no user's order or account is opened.
import {readFile} from 'node:fs/promises';
import {strict as assert} from 'node:assert';
const source=await readFile(new URL('../src/ledger.js',import.meta.url),'utf8');
const ledger=await import('data:text/javascript;base64,'+Buffer.from(
  source+'\nexport {emptyLab,mutate,audit,calc};').toString('base64'));

export function lessonCase(quantity,limit,filled,price){
  const lab=ledger.emptyLab();
  const order_id=ledger.mutate(lab,'submit',{quantity,symbol:'DEMO',limit_price:limit});
  ledger.mutate(lab,'fill',{order_id,quantity:filled,price});
  ledger.mutate(lab,'cancel',{order_id});
  ledger.audit(lab);
  const order=lab.orders[0], summary=ledger.calc(order);
  const [hold,fill,cancel]=lab.ledger;
  const original=hold.f, paid=fill.s, diff=fill.a, refund=cancel.a;
  assert.equal(summary.held,0);
  assert.equal(original,paid+diff+refund);
  assert.equal(refund,summary.refund);
  assert.equal(diff,summary.improved);
  assert.ok(diff>0 && new Set([refund,refund+diff,original-refund]).size===3);
  return {quantity,limit:order.p,filled,price:order.fills[0].p,original,paid,diff,refund};
}
export const examples=[lessonCase(100,'10.00',40,'9.80'),lessonCase(80,'20.00',30,'19.50')];
