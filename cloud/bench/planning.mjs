// Exercise the current Worker. No network, API keys or user data.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
import {createHash} from 'node:crypto';
const here=file=>new URL(file,import.meta.url);
const args=process.argv.slice(2),custom=args[0]==='--suite';
const suite=JSON.parse(readFileSync(custom?args[1]:here('scenarios.json'),'utf8'));
assert.ok(suite.cases.length>0&&suite.cases.length<=48&&new Set(suite.cases.map(c=>c[0])).size===suite.cases.length);
const db=localDB(),env={DB:db},a='1'.repeat(64),b='2'.repeat(64);
let calls=0,reply=null;
globalThis.fetch=async()=>{
  calls++;
  if(reply===null)throw Error('unexpected network');
  if(reply===503)return new Response('temporary',{status:503});
  return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
};
const make=(revision,data)=>({revision,request_id:crypto.randomUUID(),...data});
async function send(path,data,id=a){
  const req=new Request('https://test.local/api/'+path,{method:data?'POST':'GET',
    headers:{'x-lab-key':id,'content-type':'application/json'},body:data?JSON.stringify(data):undefined});
  const response=await worker.fetch(req,env);
  return {status:response.status,...await response.json()};
}
const run=(question,other,opts={})=>make(rev,{question,order_id:ids[0],compare_order_id:other?ids[other-1]:undefined,...opts});
let rev=0;
const ids=[];
for(const {fill,cancel,...order} of suite.fixture){
  const {order_id}=await send('submit',make(rev++,order));assert.ok(order_id);
  ids.push(order_id);
  if(fill)assert.equal((await send('fill',make(rev++,{order_id,quantity:fill[0],price:fill[1]}))).status,200);
  if(cancel)assert.equal((await send('cancel',make(rev++,{order_id}))).status,200);
}
const before=(await send('state')).account;
const results=[];
for(const [id,q,target,check,,other] of suite.cases){
  if(other)assert.ok(ids[other-1]);
  const res=await send('ask',run(q,other));
  const r=res.record?.result;
  const expected=target.split(' ');
  const scored=r&&expected.length===r.plan.length&&expected.every(k=>r.plan.includes(k))
    &&check.split('|').every(s=>r.answer.includes(s))&&r.steps.at(-1).name==='verify'
    &&r.metrics.tool_calls===r.events.length&&r.metrics.external_calls===0
    &&r.events.every(e=>e.ok)&&r.evidence.revision===rev&&r.evidence.cash.consistent
    &&(!other||r.comparison.evidence.revision===rev&&r.comparison.order_id===ids[other-1]);
  const pass=target==='refuse'?res.status===400:target==='clarify'?res.status===422&&!!res.options?.length:!!scored;
  results.push({id,pass,actual:r?.answer||res.error,plan:r?.plan||[],tools:r?.events.map(e=>e.name)||[]});
  if(!pass)console.log(id,res.status,r?.plan||res.error,r?.answer?.slice(0,120));
  if(!custom&&id==='A09'&&args[0]==='--export')writeFileSync(args[1],JSON.stringify(res.record));
}
const score=results.filter(r=>r.pass).length;
const output={sha:createHash('sha256').update(JSON.stringify(suite)).digest('hex'),score,results};
console.log('Synthetic scenarios',score,'/',results.length);
assert.equal(calls,0);assert.deepEqual((await send('state')).account,before);
if(custom){
  db.raw.close();
  console.log(JSON.stringify(output));
  process.exitCode=Number(score!==results.length);
}else{
  if(args[0]==='--record')writeFileSync(here('planning-results.json'),JSON.stringify(output,null,2)+'\n');
  else assert.deepEqual(output,JSON.parse(readFileSync(here('planning-results.json'),'utf8')));
  assert.equal(score,results.length);
  const {record}=await send('ask',run('比较两笔的成交支出和冻结金额',2));
  assert.deepEqual(record.result.comparison.totals,{spent:'612.00',reserved:'360.00',filled_quantity:60,
    price_improvement_released:'28.00',cancel_released:'600.00'});
  assert.equal(record.result.evidence.audit.account.frozen,'410.00');
  assert.equal(record.result.events.filter(x=>x.name==='list_fills').length,2);
  const repeat=()=>run('那现在呢？',2,{previous_run_id:record.run_id});
  assert.equal((await send('ask',{...repeat(),compare_order_id:ids[2]})).status,400);
  assert.equal((await send('ask',{...repeat(),compare_order_id:undefined})).status,400);
  assert.equal((await send('ask',{...repeat(),compare_order_id:ids[0]})).status,400);
  assert.equal((await send('ask',{...repeat(),compare_order_id:'O-099999'})).status,404);
  for(const item of suite.fixture.slice(0,2)){
    const {quantity,symbol,limit_price}=item;
    await send('submit',make(item===suite.fixture[0]?0:1,{quantity,symbol,limit_price}),b);
  }
  assert.equal((await send('ask',{...repeat(),revision:2},b)).status,400);
  assert.equal((await send('cancel',make(rev++,{order_id:ids[1]}))).status,200);
  const follow=await send('ask',repeat());
  assert.equal(follow.record.result.comparison.totals.reserved,'0.00');
  assert.ok(follow.record.result.context.revision_changed);
  assert.equal(follow.record.result.comparison.totals.cancel_released,'960.00');
  db.raw.prepare('UPDATE requests SET created=created-301000 WHERE rid=?').run(record.run_id);
  assert.equal((await send('ask',repeat())).status,400);
  // Faults are injected in the local adapter, never accepted in public request bodies.
  const prepare=db.prepare;let fails=1,reads=0;
  db.prepare=s=>{
    if(s.startsWith('SELECT rev,body,expires')){
      reads++;
      if(fails-->0)throw Error('SQLITE_BUSY');
    }
    return prepare(s);
  };
  const recovered=await send('ask',run('交易费多少？'));
  assert.equal(recovered.record.result.metrics.retries,1);
  assert.equal(recovered.record.result.steps[0].state,'retry');
  assert.ok(!recovered.record.result.events.some(e=>e.name==='list_fills'));
  fails=4;reads=0;
  assert.equal((await send('ask',run('订单状态'))).status,503);assert.equal(reads,2);
  db.prepare=prepare;
  // Start a fresh synthetic minute for provider failure scenarios.
  db.raw.exec('DELETE FROM windows');
  env.DEEPSEEK_API_KEY='mock-only';
  // Additional regression cases collected after the initial 24-question suite.
  for(const [q,peer,keys,values] of [
    ['还压着多少钱？',null,['frozen'],['0.00']],
    ['两单分别成交了多少股，成交总额和限价呢？',2,['status','fills','price'],['40 股','20 股','612.00','12.00']],
    ['对比两单的价差和退款，然后看看余额对不对',2,['refund','fills','balance'],['28.00','960.00','9338.00']],
    ['两单各自解冻了多少价差？',2,['fills'],['28.00']]
  ]){
    const r=(await send('ask',run(q,peer))).record.result;
    assert.deepEqual(r.plan.toSorted(),keys.toSorted());
    assert.ok(values.every(v=>r.answer.includes(v)));
  }
  assert.equal((await send('ask',run('九块八拿到的，那两毛啥时能用？'))).status,422);
  assert.equal((await send('ask',run('这两笔可以帮我直接卖出吗？',2))).status,400);
  const detail=await send('ask',run('两笔成交分别花了多少钱？'));
  assert.equal(detail.status,200);
  assert.ok(!detail.record.result.comparison);
  const paid=()=>run('比较两笔订单的成交支出和冻结金额',2,{live:true});
  assert.equal((await send('ask',run('这两单的冻结呢？',null,{live:true}))).status,422);
  assert.equal((await send('ask',run('请帮我撤单',2,{live:true}))).status,400);
  assert.equal(calls,0);
  reply={sections:['fees','fills']};
  const request=paid(),replanned=(await send('ask',request)).record.result;
  assert.deepEqual(replanned.plan,['fills','frozen']);
  assert.ok(replanned.steps.some(x=>x.state==='replan'));
  assert.equal((await send('ask',request)).replayed,true);assert.equal(calls,1);
  for(const invalid of [503,{sections:['sell']},{sections:['status','status']}]){
    reply=invalid;
    const r=(await send('ask',paid())).record.result;
    assert.equal(r.mode,'rules');assert.equal(r.metrics.external_calls,1);
    assert.ok(r.steps.some(x=>x.name==='plan'&&x.state==='fallback'));
    assert.equal(r.comparison.totals.spent,'612.00');
  }
  assert.equal(calls,4);
  assert.equal((await send('state')).left,1);
  // Unknown write outcome: a retry with the same ticket cannot charge again.
  reply={sections:['fills','frozen']};
  const lost=paid();
  let saves=0;
  db.prepare=s=>{
    if(s.startsWith('UPDATE requests SET outcome')){saves++;throw Error('temporarily unavailable')}
    return prepare(s);
  };
  assert.equal((await send('ask',lost)).status,503);
  assert.equal(saves,1);assert.equal(calls,5);
  db.prepare=prepare;
  const restored=await send('ask',lost);
  assert.equal(restored.record.result.mode,'rules');assert.equal(calls,5);
  assert.equal(restored.record.result.comparison.totals.spent,'612.00');
  db.raw.exec("UPDATE labs SET body=json_set(body,'$.ledger[0].a',1)");
  assert.equal((await send('ask',paid())).status,409);assert.equal(calls,5);
  db.raw.close();
  console.log('PASS comparison, scope, expiration, changed ledger, retry budget, replan, provider fallback, idempotency, integrity');
}
