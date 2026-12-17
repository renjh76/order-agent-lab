// Offline-only release gate. See commit 5e2ebe1 for the pre-registered sampling runner.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';
import {oracle,judge,summarize} from './holdout-score.mjs';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url),'utf8'));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const deck=read('holdout-deck'),source=read('holdout-questions'),rates=read('../src/rates');
const mode=process.argv[2]||'--replay';
assert.ok(mode==='--replay'||mode==='--current'||mode==='--candidate','Use the frozen evaluation checkout to collect a new sample');
assert.equal(hash(deck),'a1f362e5473bed72ad8053ee801227fec4630432474628f93f8981312dfdf467');
assert.equal(hash(source),'c285e078d7f85f8246ccb011d31eec741a0e7291f446f65d139c6e8c4d10bcfe');
assert.equal(hash(rates),'4e04d01eccedb488c9d533d926c54742e1faf7d94bc8baa97c461e4b78bc6315');
const prior=read('holdout-results'),native=globalThis.fetch;
assert.equal(hash(prior),'bade2be603462f16be83df987c9fc549c6d8e56acdfec3e635530b7367bcbb46','initial record changed');
assert.deepEqual(prior.summary,summarize(prior.tasks));
assert.equal(prior.deck,hash(deck));assert.equal(prior.questions,hash(source));
const replayed=[];
let active;
const archive=new Map((prior?.samples||[]).map(x=>[x.key,x]));
let fatal;
globalThis.fetch=async(url,init)=>{
  try{
    const a=active;
    assert.ok(a&&++a.requests===1&&url==='https://api.deepseek.com/chat/completions'&&init.redirect==='manual');
    if(a.guard){a.blocked=true;return new Response('',{status:403})}
    const payload=JSON.parse(init.body);
    assert.ok(payload.model===prior.model&&payload.thinking.type==='disabled'&&payload.temperature===0&&payload.max_tokens===120);
    const prompt=hash(payload),key=a.key;
    const sample=archive.get(key);
    assert.ok(sample,key+' no captured response, collect fresh data separately');
    assert.equal(sample.prompt,prompt,key+' model input changed');
    const {input,output,hit}=sample.usage;
    a.sample=sample;
    return Response.json({model:prior.model,choices:[{message:{content:JSON.stringify({sections:sample.raw})}}],
      usage:{prompt_tokens:input,completion_tokens:output,total_tokens:input+output,
        prompt_cache_hit_tokens:hit,prompt_cache_miss_tokens:input-hit}});
  }catch(e){fatal=e;throw e}
};
async function trial(card,policy,round=1){
  const [id,scope,,,,,priorQuestion]=card,gold=oracle(deck,card);
  const db=localDB(),token=randomUUID().replaceAll('-','').repeat(2);
  const env={DB:db,OL_PLAN_V110:mode==='--replay',DEEPSEEK_API_KEY:'offline'};
  let revision=0;
  const invoke=async(op,data,scored=false)=>{
    const r=await worker.fetch(new Request('https://fixture.test/api/'+op,{method:data?'POST':'GET',
      headers:{'Content-Type':'application/json','X-Lab-Key':token},
      body:data?JSON.stringify({revision,request_id:randomUUID(),...data}):undefined}),env);
    if(fatal)throw fatal;
    const body=await r.json();
    if(scored)return {status:r.status,body};
    assert.equal(r.status,200,op+' '+id+' '+body.error);
    if(data&&op!=='ask')revision++;
    return body;
  };
  try{
    const ids={},cash=v=>(v/100).toFixed(2);
    for(const [key,[symbol,quantity,p,fills,cancel]] of Object.entries(deck.fixtures)){
      const {order_id}=await invoke('submit',{symbol,quantity,limit_price:cash(p)});ids[key]=order_id;
      for(const [quantity,v] of fills)await invoke('fill',{order_id,quantity,price:cash(v)});
      if(cancel)await invoke('cancel',{order_id});
    }
    const pair={order_id:ids[scope[0]],compare_order_id:ids[scope[1]]};
    if(priorQuestion){
      pair.previous_run_id=(await invoke('ask',{...pair,question:priorQuestion})).record.run_id;
      const [quantity,p]=deck.followFill;
      await invoke('fill',{order_id:ids.B,quantity,price:cash(p)});
    }
    const before=await invoke('state'),a=active={key:id+'-'+round,guard:gold.action!=='answer',requests:0};
    const {status,body}=await invoke('ask',{...pair,question:source.questions[id],live:policy!=='rules',routing:policy},true);
    active=null;
    const after=await invoke('state');
    assert.deepEqual(before.ledger,after.ledger,'mutation');assert.deepEqual(before.account,after.account);
    assert.deepEqual(before.orders,after.orders);
    assert.equal(before.left-after.left,a.requests);
    if(a.sample){
      assert.deepEqual(body.record?.result.raw_plan,a.sample.raw);
      if(policy==='fixed')replayed.push(a.sample);
    }
    assert.ok(status<500,'service failure');
    const scored=judge(gold,status,body,{blocked:a.blocked,revision,ids:[...scope].map(k=>ids[k]),inherit:!!priorQuestion&&['T1','T2','T3','T4'].includes(id)});
    return scored;
  }finally{active=null;db.raw.close()}
}
async function regression(){
  // Re-run both deployed paths on all cards. Never invent an output for a new prompt.
  const tasks=[];
  for(const card of deck.cards){
    const [id]=card,old=prior.tasks.find(t=>t.id===id);
    const row={id};
    for(const policy of ['rules','auto']){
      const next=row[policy]=await trial(card,policy);
      assert.ok(!old[policy].ok||next.ok,id+' lost '+policy);
      assert.ok(!next.issues.includes('would_call')&&!next.issues.includes('numeric')&&!next.issues.includes('evidence'),id+' integrity failure');
      if(['clarify','reject'].includes(card[3]))assert.ok(next.ok,id+' guard failure');
    }
    tasks.push(row);
  }
  // Extra fixed-Flash checks are restricted to actual archived responses. The
  // six formerly rejected answerable requests have no fixed-Flash observations.
  for(const sample of prior.samples){
    const [id,r]=sample.key.split('-'),round=Number(r);
    const card=deck.cards.find(x=>x[0]===id);
    const old=round===1?prior.tasks.find(t=>t.id===id):prior.repeat.find(t=>t.id===id&&t.round===round);
    const next=await trial(card,'fixed',round);
    assert.ok(!old.fixed.ok||next.ok,sample.key+' fixed regression');
  }
  assert.deepEqual(replayed,prior.samples);
  const summary=summarize(tasks);
  const delta={source:hash(prior),tasks,summary,newCalls:0};
  if(mode==='--candidate'){
    mkdirSync('artifacts',{recursive:true});
    writeFileSync('artifacts/holdout-candidate.json',JSON.stringify(delta,null,2)+'\n');
  }else if(mode==='--current')assert.deepEqual(delta,read('holdout-current'));
  else assert.deepEqual(delta,read('holdout-regression'));
  console.log('PASS 32 held-out questions with frozen scoring, 32 archived model responses, 0 new calls',JSON.stringify(summary));
}
const info=console.info;
try{console.info=()=>{};await regression()}finally{console.info=info;globalThis.fetch=native}
