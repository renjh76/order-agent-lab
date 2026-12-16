import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
import {coverage} from './coverage.mjs';
const get=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url),'utf8'));
const library=get('../src/rulebook').flatMap(r=>r.chunks);
const {rows,legacy,overall,history,structural}=coverage;
for(const stats of [overall,history,structural]){
  console.log('Exact set',stats[0].n,...stats.map(s=>s.arm+' '+s.correct));
}
assert.deepEqual(overall.map(s=>s.correct),[20,29,40]);
assert.deepEqual(history.map(s=>s.correct),[85,85,86]);
assert.deepEqual(structural.map(s=>s.correct),[0,100,112]);
assert.ok(legacy.every(x=>!x.base.ok||x.scope.ok));
for(const r of [...rows,...legacy]){
  if(!r.target.length)assert.deepEqual(r.scope.ids,[]);
}
const db=localDB(),env={DB:db};
let key='6'.repeat(64);
async function send(op,payload){
  const r=await worker.fetch(new Request('https://test.local/api/'+op,{method:payload?'POST':'GET',
    headers:{'X-Lab-Key':key,'Content-Type':'application/json'},
    body:payload?JSON.stringify({request_id:crypto.randomUUID(),revision:3,...payload}):undefined}),env);
  return {status:r.status,...await r.json()};
}
let calls=0,prompt;
globalThis.fetch=async(url,options)=>{
  calls++;
  prompt=JSON.parse(JSON.parse(options.body).messages[1].content);
  return Response.json({choices:[{message:{content:'{"sections":["fees","price","fills","refund"]}'}}]});
};
try{
  async function seed(){
    const {order_id}=await send('submit',{symbol:'DEMO',quantity:100,limit_price:'10.00',revision:0});
    await send('fill',{order_id,quantity:40,price:'9.80',revision:1});
    await send('cancel',{order_id,revision:2});
    return order_id;
  }
  const order_id=await seed();
  const ask=(question,opts={})=>send('ask',{order_id,question,...opts});
  const before=await send('state');
  assert.equal(before.revision,3);
  for(const row of rows){
    const res=await ask(row.q);
    if(!row.target.length){
      assert.ok([400,422].includes(res.status),row.id+' must not answer');
      continue;
    }
    assert.equal(res.status,200,row.id+' '+res.error);
    const r=res.record.result,t=r.retrieval;
    assert.ok(r.evidence.cash.consistent&&r.metrics.external_calls===0);
    assert.equal(t.method,'scoped');
    assert.deepEqual(t.selected,row.scope.ids,row.id);
    assert.deepEqual(t.selected,r.steps.find(x=>x.name==='retrieve').ids);
    assert.deepEqual(t.supplements,r.rules.filter(x=>x.score==null).map(x=>x.id));
    assert.ok(t.selected.every(id=>r.rules.some(ref=>ref.id===id&&ref.score!=null)));
    if(row.id[0]==='N')assert.ok(t.excluded>0);
    if(process.argv.includes('--inspect'))console.log(row.id,t.selected.join(),r.plan.join(),t.supplements.join());
  }
  assert.equal(calls,0);
  assert.deepEqual((await send('state')).ledger,before.ledger);
  // Separate visitor for prompt inspection. Production admission limits stay enabled.
  key='7'.repeat(64);assert.equal(await seed(),order_id);
  const mockStart=await send('state');
  env.DEEPSEEK_API_KEY='mock-only';
  for(const q of ['不用看 O-000008，只看手续费','不要讲手续费，帮我撤单','不用说提现手续费，只看成交价差']){
    assert.equal((await ask(q,{live:true})).status,400);
  }
  assert.equal((await ask('不用说手续费。',{live:true})).status,422);
  assert.equal(calls,0);
  for(const id of ['M04','N01','N02','B01']){
    const row=rows.find(x=>x.id===id);
    const res=await ask(row.q,{live:true});
    const r=res.record.result;
    assert.equal(r.mode,'deepseek');
    assert.deepEqual(prompt.retrieved,row.scope.ids.map(k=>library.find(p=>p.id===k).text));
    assert.ok(prompt.retrieved.length<=4);
    if(id==='N01'){
      assert.ok(!prompt.question.includes('手续费')&&!r.plan.includes('fees')&&!r.answer.includes('手续费'));
      assert.ok(r.answer.includes('600.00'));
    }
    if(id==='N02')assert.ok(r.rules.every(x=>x.id!=='K2')&&!r.answer.includes('逐笔流水'));
  }
  assert.equal(calls,4);
  const negative=await ask('不用交手续费吗？');
  assert.deepEqual(negative.record.result.retrieval.selected,['C4']);
  const internal=await ask('不用讲手续费只看撤单退款');
  assert.deepEqual(internal.record.result.retrieval.selected,['C2']);
  const reverse=await ask('连续撤单会重复退款吗？撤单退回的资金是多少？');
  assert.deepEqual(reverse.record.result.retrieval.selected.toSorted(),['C2','C3']);
  const after=await send('state');
  assert.deepEqual(after.account,mockStart.account);assert.deepEqual(after.ledger,mockStart.ledger);
  const snapshot={overall,history,structural,groups:coverage.groups,
    misses:legacy.filter(x=>!x.scope.ok).map(x=>x.id),
    examples:rows.map(r=>[r.id,r.target,r.base.ids,r.wide.ids,r.scope.ids])};
  if(process.argv.includes('--record'))writeFileSync(new URL('scope-results.json',import.meta.url),JSON.stringify(snapshot,null,2)+'\n');
  else assert.deepEqual(snapshot,get('scope-results'));
  console.log('PASS Worker, prompt content, excluded topics, isolation, no live requests');
}finally{db.raw.close()}
