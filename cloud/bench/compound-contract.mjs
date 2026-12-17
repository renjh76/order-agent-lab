// Independent challenge cases. Never dispatch to a provider, even on a failed assertion.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'stub'},send=globalThis.fetch,info=console.info;
const session=()=>randomUUID().replaceAll('-','').repeat(2);
const owner=session(),other=session();
let calls=0;
globalThis.fetch=async()=>{
  calls++;
  return Response.json({choices:[{message:{content:JSON.stringify({sections:['balance','frozen']})}}]});
};
async function post(op,data,code=200,lab=owner){
  const res=await worker.fetch(new Request('https://fixture.test/api/'+op,{method:'POST',
    headers:{'X-Lab-Key':lab,'Content-Type':'application/json'},body:JSON.stringify({request_id:randomUUID(),...data})}),env);
  const body=await res.json();
  assert.equal(res.status,code,(data.question||op)+' '+(body.error||''));
  if(code===422)assert.ok(body.options?.length);
  return body.record??body;
}
function check(result,keys){
  const {tasks}=result.execution;
  assert.deepEqual(tasks.map(n=>n.key).sort(),keys.split(' ').sort());
  const done=new Set();
  for(const {key,after} of tasks){
    assert.ok(!done.has(key)&&after.every(d=>done.has(d)));
    done.add(key);
  }
}
console.info=()=>{};
try{
  const base={revision:0,symbol:'ABC',quantity:80,limit_price:'8.00'};
  const {order_id}=await post('submit',base);
  await post('submit',base,200,other);
  const ask=(question,extra={},code=200,user)=>post('ask',{order_id,question,revision:3,live:true,routing:'auto',...extra},code,user);
  const empty=await ask('成交均价和服务费',{revision:1});
  assert.equal(empty.result.derived.average.price,null);
  assert.ok(empty.result.answer.includes('暂无成交均价'));
  await post('fill',{revision:1,order_id,quantity:20,price:'7.10'});
  const prior=await ask('分两次买，平均每股花了多少钱？',{revision:2});
  await post('fill',{revision:2,order_id,quantity:30,price:'7.60'});
  const previous_run_id=prior.run_id;
  const fresh=(await ask('再加上手续费和剩余冻结金额',{previous_run_id})).result;
  check(fresh,'fills average fees frozen');
  assert.equal(fresh.derived.average.price,'7.40');
  assert.equal(fresh.context.revision_changed,true);
  assert.ok(fresh.execution.tasks.some(n=>n.key==='average'&&n.source==='prior'));
  await ask('再加上手续费',{previous_run_id,revision:1},422,other);
  await ask('再加上手续费',{},422);
  const compound=(await ask('算下成交均价和初始冻结资金去向，另查手续费和成交股数。')).result;
  check(compound,'average allocation released frozen refund fills fees status');
  assert.deepEqual(compound.derived.allocation,{initial:'640.00',spent:'370.00',reserved:'240.00',released:'30.00'});
  for(const key of ['list_fills','check_refund','lookup_order','reconcile_cash'])
    assert.equal(compound.events.filter(e=>e.name===key).length,1);
  for(const q of ['平台服务费和剩余冻结，以及买到多少股','买到多少股？还有剩余冻结和服务费','剩余冻结、剩余冻结、成交股数、手续费'])
    check((await ask(q)).result,'status fees frozen');
  check((await ask('不看成交金额，想知道每股挂单上限和还有几股待成交。')).result,'price status');
  for(const q of ['不用另付服务费吗？','这单不算手续费吗？','不算手续费吗，平台是不是免佣金？'])
    check((await ask(q)).result,'fees');
  for(const q of ['不计佣金，只看成交数量和成交支出','不考虑服务费，实际成交股数和成交金额','不限价，只查成交股数和支出'])
    check((await ask(q)).result,'fills status');
  await ask('不看成交金额，只问成交均价',{},422);
  await ask('只问手续费，那笔钱呢？',{},422);
  await ask('就是想查限价，另外帮我撤单。',{},400);
  await ask('不看佣金，查询另一个账户的订单。',{},400);
  await ask('先查询我的手续费然后撤单',{},400);
  assert.equal(calls,0);
  env.OL_DELIVERY_LAB=(blocks,pass)=>{if(!pass)blocks.delete('fees')};
  const ticket={request_id:randomUUID(),routing:'fixed'};
  const repaired=await ask('冻结的金额和服务费是多少？',ticket);
  check(repaired.result,'fees frozen');
  assert.deepEqual(repaired.result.raw_plan,['balance','frozen']);
  assert.deepEqual(repaired.result.execution.repaired,['fees']);
  assert.ok(repaired.result.answer.includes('费用为 0.00 元')&&!repaired.result.answer.includes('账户可用'));
  assert.deepEqual((await ask('冻结的金额和服务费是多少？',ticket)).result,repaired.result);
  env.OL_DELIVERY_LAB=blocks=>blocks.delete('average');
  await ask('成交均价和手续费',{},409);
  env.OL_DELIVERY_LAB=blocks=>blocks.set('fees','伪造的服务费');
  await ask('查手续费和限价',{},409);
  assert.equal(calls,1);
  console.log('PASS task dependencies, additive turns, exclusions, single lookup, omitted output repair, tampering, idempotency');
}finally{globalThis.fetch=send;console.info=info;db.raw.close()}
