// Money is always an integer number of cents in storage. Only the API formats it.
class Problem extends Error {
  constructor(status,message){super(message);this.status=status}
}
function requireThat(ok,msg,status=400){if(!ok)throw new Problem(status,msg)}
function price(value){
  requireThat(typeof value==='string' && /^\d{1,5}(?:\.\d{1,2})?$/.test(value),'价格须大于零，最多两位小数');
  const [a,b='']=value.split('.'), n=Number(a)*100+Number(b.padEnd(2,'0'));
  requireThat(n>0,'价格须大于零');return n;
}
const money=n=>(n/100).toFixed(2);
const qty=n=>requireThat(Number.isInteger(n)&&n>0&&n<=100000,'数量须为 1 至 100000 的整数');
const emptyLab=()=>({initial:1000000,orders:[],ledger:[],seen:[]});
function calc(o){
  const filled=o.fills.reduce((n,x)=>n+x.q,0), cost=o.fills.reduce((n,x)=>n+x.q*x.p,0);
  const left=o.q-filled,open=o.cancelled?0:left,held=open*o.p;
  const status=o.cancelled?(filled?'CANCELLED_PART':'CANCELLED_ALL'):(filled?(left?'FILLED_PART':'FILLED_ALL'):'SUBMITTED');
  return {filled,cost,left,open,held,status,improved:filled*o.p-cost,refund:(left-open)*o.p};
}
function publicOrder(o){
  const c=calc(o);
  return {order_id:o.id,symbol:o.symbol,quantity:o.q,limit_price:money(o.p),status:c.status,
    filled_quantity:c.filled,remaining_quantity:c.left,open_quantity:c.open,cancelled_quantity:c.left-c.open,
    spent:money(c.cost),reserved:money(c.held),price_improvement_released:money(c.improved),cancel_released:money(c.refund)};
}
function audit(lab){
  // Reconstruct each order from fills, independently of the stored account deltas.
  const all=new Map(lab.orders.map(o=>[o.id,[]]));
  let available=lab.initial,frozen=0,spent=0;
  const invariant=ok=>requireThat(ok,'资金核验失败，已停止操作。请重置模拟账户。',409);
  for(const [i,r] of lab.ledger.entries()){
    invariant(all.has(r.oid)&&r.id===i+1);
    all.get(r.oid).push([r.kind,r.a,r.f,r.s]);
    available+=r.a;frozen+=r.f;spent+=r.s;
    invariant(Math.min(available,frozen,spent)>=0&&available+frozen+spent===lab.initial);
  }
  let paid=0,hold=0;
  for(const o of lab.orders){
    let remaining=o.p*o.q;
    const rows=[['RESERVE',-remaining,remaining,0]];
    for(const f of o.fills){
      const release=f.q*o.p,charge=f.q*f.p;
      invariant(release<=remaining&&charge<=release&&charge>0);
      rows.push(['FILL',release-charge,-release,charge]);remaining-=release;paid+=charge;
    }
    if(o.cancelled){invariant(remaining>0);rows.push(['CANCEL',remaining,-remaining,0])}
    else hold+=remaining;
    invariant(JSON.stringify(all.get(o.id))===JSON.stringify(rows));
  }
  invariant(paid===spent&&hold===frozen);
  return {initial:money(lab.initial),available:money(available),frozen:money(frozen),spent:money(spent)};
}
function selectOrder(lab,id){
  const o=lab.orders.find(x=>x.id===id);requireThat(o,'当前模拟账户中没有这笔订单',404);return o;
}
function mutate(lab,action,input){
  const account=audit(lab);
  requireThat(lab.ledger.length<100,'本次体验已达 100 条流水，可重置后继续',409);
  let o;
  function entry(kind,a,f,s){lab.ledger.push({id:lab.ledger.length+1,oid:o.id,kind,a,f,s,at:Date.now()})}
  if(action==='submit'){
    const {symbol,quantity:q}=input,p=price(input.limit_price);qty(q);
    requireThat(typeof symbol==='string'&&/^[A-Z0-9]{1,10}$/.test(symbol),'请输入 1 至 10 位英文或数字模拟代码');
    const held=p*q;
    requireThat(held<=Math.round(Number(account.available)*100),'可用余额不足，试试调低数量或价格',409);
    o={id:'O-'+String(lab.orders.length+1).padStart(6,'0'),p,q,symbol,cancelled:false,fills:[]};
    lab.orders.push(o);entry('RESERVE',-held,held,0);
  }else{
    o=selectOrder(lab,input.order_id);
    const {open,held}=calc(o);
    requireThat(open>0,'订单已结束，不能重复操作',409);
    if(action==='cancel'){
      o.cancelled=true;entry('CANCEL',held,-held,0);
    }else{
      requireThat(action==='fill','未知操作');const q=input.quantity,p=price(input.price);qty(q);
      requireThat(q<=open&&p<=o.p,'成交数量不能超过待成交数量，价格不能超过委托限价',409);
      o.fills.push({id:lab.ledger.length+1,p,q});
      entry('FILL',q*(o.p-p),-q*o.p,q*p);
    }
  }
  audit(lab);return o.id;
}
function publicLedger(lab){
  return lab.ledger.map(r=>({id:r.id,order_id:r.oid,event:r.kind,at:r.at,available_delta:money(r.a),frozen_delta:money(r.f),spent_delta:money(r.s)}));
}
function state(lab){
  return {account:audit(lab),orders:lab.orders.map(publicOrder),ledger:publicLedger(lab),
    fills:lab.orders.flatMap(o=>o.fills.map(f=>({id:f.id,order_id:o.id,quantity:f.q,price:money(f.p)})))};
}
function evidence(lab,oid){
  const s=state(lab), order=publicOrder(selectOrder(lab,oid)), match=x=>x.order_id===oid;
  const cash={order,fees:'0.00',cancel_released:order.cancel_released,price_improvement_released:order.price_improvement_released,
    checks:{cash_conserved:true,order_totals_match:true,ledger_matches:true,order_ledger_matches:true,fills_match:true,order_reserves_match:true,cash_drift:'0.00'},consistent:true};
  return {revision:lab.ledger.length,order,cash,audit:{version:1,account:s.account,ledger:s.ledger.filter(match),fills:s.fills.filter(match)}};
}
