// Offline by default. Never connect to a live order database.
import assert from 'node:assert/strict';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
import {readFileSync,writeFileSync,appendFileSync,mkdirSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
const read=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url),'utf8'));
const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const suite=read('scenarios'),extra=read('variants'),rates=read('../src/rates');
const cases=[...suite.cases.slice(0,16).map(([id,q,keys,need,,peer])=>[id,q,keys,need,peer]),...extra];
const sha=hash([suite,extra]);
assert.equal(sha,'4412f833ce621fc1e8ab90b499a472a162a742f1f95280481df4dddbdaaaf930');
assert.equal(new Set(cases.map(x=>x[1])).size,32);
const configs=[['flash','deepseek-flash','grounded'],['focus','deepseek-flash','focus'],['pro','deepseek-v4-pro','grounded']];
const [mode='--replay',cap,run]=process.argv.slice(2);
const live=mode==='--live',mock=mode==='--mock';
assert.ok(live||mock||mode==='--replay');
const prior=live||mock?null:read('matrix-results');
const out=live?'artifacts/live-'+run:mock?'artifacts/dry':'artifacts/recheck';
const key=live?process.env.DEEPSEEK_API_KEY:'test';
if(live){
  assert.ok(key?.startsWith('sk-')&&cap==='--cap=96'&&/^[a-z0-9-]{1,32}$/.test(run||''));
  assert.equal(process.argv.length,5);
}
mkdirSync(out,{recursive:true});
const report={mode:live?'live':mock?'mock':'replay',start:new Date().toISOString(),sha,configs,rates,rows:[]};
if(live)writeFileSync(out+'/start.json',JSON.stringify(report),{flag:'wx'});
if(prior){
  assert.equal(prior.mode,'live');assert.equal(prior.sha,sha);
  assert.deepEqual(prior.configs,configs);assert.deepEqual(prior.rates,rates);
  assert.equal(prior.rows.length,cases.length*configs.length);
}
const baseFetch=globalThis.fetch;
let current,count=0,nano=0,errCount=0;
const capNano=50000000;
globalThis.fetch=async(url,init)=>{
  const t=current,p=JSON.parse(init.body);
  if(t.called||url!=='https://api.deepseek.com/chat/completions'||init.redirect!=='manual'||
    p.model!==t.model||p.temperature!==0||p.max_tokens!==120||count>=96)throw Error('request outside protocol');
  t.called=true;count++;
  t.prompt=hash(p);
  if(!live){
    const raw=mock?t.need:t.previous.raw;
    if(!mock&&t.previous.http!==200){t.http=t.previous.http;return new Response('',{status:t.http||503})}
    t.http=200;
    const usage=mock?{prompt_tokens:200,completion_tokens:16,prompt_cache_hit_tokens:0}:t.previous.usage;
    return Response.json({model:t.model,choices:[{message:{content:JSON.stringify({sections:raw})}}],usage});
  }
  const rate=rates.peakUSDPerMillion[t.model];
  const estimate=Math.ceil(((Buffer.byteLength(init.body)+128)*rate.miss+120*rate.out)*1000);
  if(nano+estimate>capNano)throw Error('budget');
  appendFileSync(out+'/attempts.jsonl',JSON.stringify({n:count,id:t.id,arm:t.arm})+'\n');
  const res=await baseFetch(url,init);
  t.http=res.status;
  return res;
};
const exact=(a,b)=>Array.isArray(a)&&a.length===b.length&&b.every(k=>a.includes(k));
async function trial(test,arm){
  const [id,q,keys,needles,peer]=test, [name,model,policy]=arm;
  const previous=prior?.rows.find(x=>x.id===id&&x.arm===name);
  if(prior)assert.ok(previous);
  const t=current={id,arm:name,model,previous,need:keys.split(' ')};
  // Reconstruct the historical prompts only for replay. Fresh trials use today's retrieval.
  const db=localDB(),env={DB:db,OL_RAG_V14:!!prior,DEEPSEEK_API_KEY:key,OL_EXPERIMENT_MODEL:model,OL_POLICY:policy};
  let revision=0;
  async function call(op,data){
    const res=await worker.fetch(new Request('https://local.test/api/'+op,{method:'POST',
      headers:{'Content-Type':'application/json','X-Lab-Key':'a'.repeat(64)},
      body:JSON.stringify({request_id:randomUUID(),revision,...data})}),env);
    if(op!=='ask')revision++;
    assert.equal(res.status,200,id+' '+name+' '+res.status);
    return res.json();
  }
  try{
    const orders=[];
    for(const {fill,cancel,...order} of suite.fixture){
      const {order_id}=await call('submit',order);orders.push(order_id);
      if(fill)await call('fill',{order_id,quantity:fill[0],price:fill[1]});
      if(cancel)await call('cancel',{order_id});
    }
    const start=performance.now();
    const {record:{result:r}}=await call('ask',{order_id:orders[0],compare_order_id:peer?orders[peer-1]:undefined,live:true,question:q});
    assert.ok(t.called&&t.http,id+' missing HTTP response or budget stop');
    const ms=Math.round(performance.now()-start),u=r.usage;
    const usage=Number.isInteger(u.input)&&Number.isInteger(u.output)?
      {prompt_tokens:u.input,completion_tokens:u.output,prompt_cache_hit_tokens:u.hit??0}:null;
    const rate=rates.peakUSDPerMillion[model];
    if(usage)assert.ok(u.model===model&&usage.prompt_cache_hit_tokens>=0&&usage.prompt_cache_hit_tokens<=u.input);
    const cost=usage?Math.round((rate.hit*usage.prompt_cache_hit_tokens+rate.miss*(u.input-usage.prompt_cache_hit_tokens)+rate.out*u.output)*1000):null;
    const cash=r.evidence.cash.consistent&&r.evidence.order.spent==='392.00'&&r.evidence.audit.account.available==='8978.00'&&
      (!peer||(r.comparison?.totals.spent==='612.00'&&r.comparison.totals.reserved==='360.00'&&r.comparison.evidence.cash.consistent));
    const valid=r.events.every(e=>e.ok)&&r.events.filter(e=>e.name==='reconcile_cash').length===(peer?2:1)&&r.metrics.external_calls===1;
    const raw=r.raw_plan,plan=r.plan;
    const textOK=needles.split('|').every(s=>r.answer.includes(s));
    const row={id,arm:name,prompt:t.prompt,http:t.http,raw,plan,rawOK:exact(raw,t.need),textOK,cash,valid,
      pass:r.mode==='deepseek'&&exact(plan,t.need)&&textOK&&cash&&valid,
      fallback:r.mode!=='deepseek',usage,nano:cost,ms};
    if(previous){
      const {ms:ignored,...old}=previous,{ms:other,...fresh}=row;
      assert.deepEqual(fresh,old,id+' '+name);
    }
    if(live)appendFileSync(out+'/rows.jsonl',JSON.stringify(row)+'\n');
    assert.ok(cost!=null,'usage missing, stop without retry');
    nano+=cost;assert.ok(nano<=capNano);
    errCount=row.fallback?errCount+1:0;
    assert.ok(errCount<2,'consecutive provider errors');
    return row;
  }finally{db.raw.close()}
}
for(const [i,test] of cases.entries()){
  for(let j=0;j<3;j++)report.rows.push(await trial(test,configs[(i+j)%3]));
  if((i+1)%8===0)console.log(mode,'completed',count,'peak USD',nano/1e9);
}
assert.equal(count,96);
report.end=new Date().toISOString();
writeFileSync(out+'/report.json',JSON.stringify(report,null,2)+'\n');
for(const [arm] of configs){
  const r=report.rows.filter(row=>row.arm===arm);
  console.log(arm,'raw',r.filter(x=>x.rawOK).length,'final',r.filter(x=>x.pass).length,
    'cash',r.filter(x=>x.cash).length,'failures',r.filter(x=>!x.pass).map(x=>x.id).join(','));
}
