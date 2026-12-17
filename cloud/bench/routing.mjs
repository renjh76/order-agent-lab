// No model or persistent ledger by default. Only --live with an explicit cap can pay.
import {readFileSync,writeFileSync,mkdirSync,appendFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';
const read=x=>JSON.parse(readFileSync(new URL(x+'.json',import.meta.url),'utf8'));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const suite=read('route-cases'),rates=read('../src/rates'),sha=hash(suite);
assert.equal(sha,'4009be16292f36058cb448cea4983657765af140ceaed76f7675e5517638fcfa');
const [mode='--replay',cap,tag]=process.argv.slice(2);
const live=mode==='--live',mock=mode==='--mock';
assert.ok(live||mock||mode==='--replay');
const prior=live||mock?null:read('route-results');
const dir='artifacts/routes-'+tag;
const flash='deepseek-flash',pro='deepseek-v4-pro',limit=20000000;
const report={sha,mode:mock?'mock':'live',rates,started:prior?.started??new Date().toISOString(),samples:[],tasks:[]};
if(live){
  assert.ok(cap==='--cap=15'&&/^[a-z0-9-]{1,32}$/.test(tag||'')&&process.argv.length===5);
  assert.ok(process.env.DEEPSEEK_API_KEY?.trim().startsWith('sk-'),'missing config');
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/start.json',JSON.stringify(report),{flag:'wx'});
}
const send=globalThis.fetch;
const log=(f,v)=>{if(live)appendFileSync(dir+'/'+f+'.jsonl',JSON.stringify(v)+'\n')};
let active,sent=0,spent=0;
globalThis.fetch=async(url,init)=>{
  const a=active,payload=JSON.parse(init.body);
  if(!a||++a.calls!==1||url!=='https://api.deepseek.com/chat/completions'||init.redirect!=='manual'||
    payload.temperature!==0||payload.max_tokens!==120||payload.stream!==false||
    payload.thinking?.type!=='disabled'||payload.model!==a.model)throw Error('unexpected provider request');
  a.prompt=hash(payload);a.inputHash=hash(payload.messages);
  if(!a.pay){
    const {raw,usage}=a.archive;
    return Response.json({model:a.model,choices:[{message:{content:JSON.stringify({sections:raw})}}],
      usage:{prompt_tokens:usage.input,completion_tokens:usage.output,total_tokens:usage.input+usage.output,
        prompt_cache_hit_tokens:usage.hit,prompt_cache_miss_tokens:usage.input-usage.hit}});
  }
  const rate=rates.peakUSDPerMillion[a.model];
  const estimate=Math.ceil(((Buffer.byteLength(init.body)+256)*rate.miss+120*rate.out)*1000);
  if(spent+estimate>limit||sent>=15)throw Error('budget');
  log('attempts',{n:++sent,id:a.id,model:a.model,prompt:a.prompt});
  const res=await send(url,init);
  a.http=res.status;
  return res;
};
const exact=(arr,want)=>arr?.length===want.length&&want.every(x=>arr.includes(x));
async function trial(c,policy,model,archive,pay=false){
  const db=localDB(),key=randomUUID().replaceAll('-','').repeat(2);
  const env={DB:db,OL_PLAN_V110:!!prior,DEEPSEEK_API_KEY:pay?process.env.DEEPSEEK_API_KEY:'offline'};
  let revision=0;
  const invoke=async(path,data)=>{
    const response=await worker.fetch(new Request('https://fixture.test/api/'+path,{
      method:data?'POST':'GET',headers:{'Content-Type':'application/json','X-Lab-Key':key},
      body:data?JSON.stringify({revision,request_id:randomUUID(),...data}):undefined}),env);
    const result=await response.json();
    assert.equal(response.status,200,c.id+' '+(result.error||response.status));
    if(data&&path!=='ask')revision++;
    return result;
  };
  try{
    const ids=[null];
    for(const [symbol,quantity,limit_price,items,cancel] of suite.fixtures){
      const {order_id}=await invoke('submit',{symbol,quantity,limit_price});
      ids.push(order_id);
      for(const [quantity,price] of items)await invoke('fill',{order_id,quantity,price});
      if(cancel)await invoke('cancel',{order_id});
    }
    const pair={order_id:ids[c.a],compare_order_id:ids[c.b]};
    if(c.prior){
      const seed=await invoke('ask',{...pair,question:c.prior});
      pair.previous_run_id=seed.record.run_id;
      await invoke('fill',{order_id:ids[2],quantity:5,price:'10.00'});
    }
    const before=await invoke('state');
    const t=active={id:c.id,model,pay,archive,calls:0};
    const start=performance.now();
    const {record:{result:r}}=await invoke('ask',{...pair,question:c.q,live:policy!=='rules',routing:policy});
    const ms=Math.round(performance.now()-start);
    active=null;
    const after=await invoke('state');
    assert.deepEqual(before.ledger,after.ledger);
    assert.deepEqual(before.account,after.account);
    assert.equal(t.calls,model?1:0,c.id+' unexpected calls for '+policy);
    assert.equal(r.metrics.external_calls,t.calls);
    assert.equal(r.routing.selected,model||'rules');
    assert.equal(r.routing.actual,model||'rules',c.id+' provider failure '+r.routing.fallback);
    assert.equal(r.model,model||'rules');
    assert.equal(before.left-after.left,t.calls);
    assert.ok(!r.routing.fallback&&r.collaboration.approved);
    assert.equal(r.context.revision_changed,!!c.prior);
    assert.equal(r.context.inherited,!!c.prior);
    const facts=[r.evidence,...(r.comparison?[r.comparison.evidence]:[])];
    assert.equal(facts.length,c.b?2:1);
    for(const [i,x] of facts.entries()){
      assert.ok(x.order.order_id===ids[i?c.b:c.a]&&x.revision===revision&&x.cash.consistent);
      assert.ok(x.audit.ledger.every(y=>y.order_id===x.order.order_id));
    }
    const misses=c.need.filter(s=>!r.answer.includes(s));
    const missingRefs=(c.refs||'').split(' ').filter(s=>s&&!r.rules.some(x=>x.id===s));
    const ok=exact(r.plan,c.plan.split(' '))&&!misses.length&&!missingRefs.length;
    const outcome={actual:r.model,code:r.routing.code,plan:r.plan,misses,missingRefs,ok};
    if(!model)return {outcome};
    const {input,output,hit}=r.usage;
    if(pay)assert.equal(t.http,200);
    assert.ok([input,output,hit].every(n=>Number.isSafeInteger(n)&&n>=0)&&input>0&&output>0&&hit<=input&&output<=120);
    const rate=rates.peakUSDPerMillion[model];
    const nano=Math.round((hit*rate.hit+(input-hit)*rate.miss+output*rate.out)*1000);
    if(pay){spent+=nano;assert.ok(spent<=limit)}
    const sample={id:c.id,model,prompt:t.prompt,inputHash:t.inputHash,raw:r.raw_plan,usage:{input,output,hit},nano,ms:archive?.ms??ms};
    if(archive&&!mock)assert.deepEqual(sample,archive,c.id+' provider input or result changed');
    return {outcome,sample};
  }finally{active=null;db.raw.close()}
}
async function run(){
  for(const [i,c] of suite.cases.entries()){
    const compound=c.id.startsWith('P'),local=c.id.startsWith('R');
    const row={id:c.id,rules:(await trial(c,'rules')).outcome};
    const samples={};
    for(const model of compound?(i%2?[pro,flash]:[flash,pro]):[flash]){
      const archive=mock?{raw:c.plan.split(' '),usage:{input:250,output:10,hit:0}}:prior?.samples[report.samples.length];
      const result=await trial(c,model===pro?'adaptive':'fixed',model,archive,live);
      samples[model]=result.sample;
      log('samples',result.sample);report.samples.push(result.sample);
      if(model===flash)row.fixed=result.outcome;
      if(live)console.log(sent,c.id,model,result.outcome.ok,spent/1e9);
    }
    if(compound)assert.equal(samples[flash].inputHash,samples[pro].inputHash);
    for(const policy of ['auto','adaptive']){
      const model=local?null:compound&&policy==='adaptive'?pro:flash;
      const {outcome}=await trial(c,policy,model,samples[model]);
      row[policy]=outcome;
      if(model===flash)assert.deepEqual(outcome,row.fixed);
      if(local)assert.deepEqual(outcome,row.rules);
    }
    report.tasks.push(row);
  }
  assert.equal(sent,live?15:0);assert.equal(report.samples.length,15);
  report.summary=['rules','fixed','auto','adaptive'].map(policy=>{
    const used=report.tasks.map(x=>report.samples.find(t=>t.id===x.id&&t.model===x[policy].actual)).filter(Boolean);
    const failed=report.tasks.filter(x=>!x[policy].ok).map(x=>x.id);
    return {policy,passed:suite.cases.length-failed.length,failed,calls:used.length,
      pro:used.filter(x=>x.model===pro).length,tokens:used.reduce((n,x)=>n+x.usage.input+x.usage.output,0),
      nano:used.reduce((n,x)=>n+x.nano,0)};
  });
  report.ended=prior?.ended??new Date().toISOString();
  if(prior)assert.deepEqual(report,prior);
  if(live)writeFileSync(dir+'/report.json',JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(mode,'provider attempts',sent,'actual peak estimate nano-USD',spent,JSON.stringify(report.summary));
}
const info=console.info;
try{console.info=()=>{};await run()}finally{console.info=info}
