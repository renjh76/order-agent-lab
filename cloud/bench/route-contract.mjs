// Check the public API using synthetic keys, in-memory D1 and a fail-closed fake provider.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';

const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'mock-only'};
const flash='deepseek-flash',pro='deepseek-v4-pro',calls=[];
let behavior='ok',user='a'.repeat(64);
const compound='买这笔股票还要另付服务费吗？下完这笔委托有多少钱还不能动用？';
const implicit='我下了这笔委托，平台还会收服务费吗？';
globalThis.fetch=async(url,init)=>{
  const p=JSON.parse(init.body);calls.push(p.model);
  assert.equal(url,'https://api.deepseek.com/chat/completions');
  assert.equal(init.redirect,'manual');
  if(behavior==='error')return new Response('',{status:503});
  if(behavior==='timeout')throw new DOMException('simulated','AbortError');
  const sections=behavior==='bad'?['invalid']:p.model===pro?['fees','frozen']:['fees'];
  return Response.json({model:p.model,choices:[{message:{content:JSON.stringify({sections})}}],
    usage:{prompt_tokens:200,completion_tokens:12,total_tokens:212,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:200}});
};
async function call(op,data,status=200){
  const res=await worker.fetch(new Request('https://fixture.test/api/'+op,{
    method:data?'POST':'GET',headers:{'Content-Type':'application/json','X-Lab-Key':user},
    body:data?JSON.stringify(data):undefined}),env);
  assert.equal(res.status,status,op+' '+res.status);
  return res.json();
}
const body=(revision,data)=>({revision,request_id:randomUUID(),...data});
const order=async()=>(await call('submit',body(0,{symbol:'TMP',quantity:20,limit_price:'10.00'}))).order_id;
const ask=(question,routing='adaptive',extra={})=>body(1,{order_id:'O-000001',question,live:true,routing,...extra});
const result=async(...args)=>(await call('ask',ask(...args))).record.result;
const info=console.info;
try{
  console.info=()=>{};
  await order();
  const before=await call('state');
  const x=await result(compound,'adaptive',{live:false,model:pro});
  assert.equal(x.routing.policy,'rules');assert.equal(x.routing.actual,'rules');
  const explicit=(await call('ask',ask('请看这笔的委托数量和剩余冻结。'))).record;
  assert.equal(explicit.result.routing.code,'explicit');
  assert.equal((await result('那现在呢？','adaptive',{previous_run_id:explicit.run_id})).routing.code,'repeat');
  assert.equal((await result('算一下成交均价及合计释放金额。')).routing.code,'compute');
  await call('ask',ask('请帮我撤单。'),400);
  await call('ask',ask('比较两单成交均价'),422);
  await call('ask',ask('订单 O-000008 的状态'),400);
  await call('ask',ask(implicit,'untrusted'),400);
  assert.equal(calls.length,0);
  assert.equal((await call('state')).left,5);
  const ticket=ask(compound);
  const a=(await call('ask',ticket)).record.result;
  assert.equal(a.routing.actual,pro);assert.equal(a.model,pro);
  assert.equal(a.metrics.external_calls,1);
  assert.equal((await call('ask',ticket)).replayed,true);
  await call('ask',{...ticket,routing:'fixed'},409);
  assert.equal(calls.length,1);
  assert.equal((await result(compound,'auto',{model:pro,OL_EXPERIMENT_MODEL:pro})).routing.actual,flash);
  assert.equal((await result(implicit)).routing.actual,flash);
  // Before v1.8 clients supplied only live:true, which requests a single Flash plan.
  const legacy=ask('查询手续费');delete legacy.routing;
  assert.equal((await call('ask',legacy)).record.result.routing.actual,flash);
  behavior='error';
  const failed=await result(compound);
  assert.equal(failed.routing.actual,'rules');assert.equal(failed.routing.selected,pro);
  assert.ok(failed.routing.fallback.startsWith('provider_503'));
  const over=await result(compound);
  assert.equal(over.routing.fallback,'quota');assert.equal(over.metrics.external_calls,0);
  assert.equal((await result('查询本单冻结')).routing.fallback,null);
  assert.deepEqual(calls,[pro,flash,flash,flash,pro]);
  const state=await call('state');
  assert.equal(state.left,0);assert.deepEqual(state.ledger,before.ledger);
  const m=await call('metrics'),paid=m.records.filter(r=>r.external);
  assert.equal(paid.length,5);
  assert.equal(paid.at(-1).usage.nano,311520);
  assert.ok(m.records.some(r=>r.route?.code==='explicit'&&!r.external&&!r.fallback));
  assert.ok(!JSON.stringify(m).includes(compound));
  user='b'.repeat(64);
  await order();
  for(const kind of ['bad','timeout']){
    behavior=kind;
    const res=await result(compound);
    assert.equal(res.routing.fallback,kind==='bad'?'evidence':'timeout');
    assert.equal(res.routing.actual,'rules');
    assert.equal(res.metrics.external_calls,1);
  }
  delete env.DEEPSEEK_API_KEY;
  assert.equal((await result(implicit)).routing.fallback,'disabled');
  assert.equal(calls.length,7);
  console.log('PASS routing consent, complexity, legacy requests, budget, replay, pricing, isolation and fallback');
}finally{console.info=info;db.raw.close()}
