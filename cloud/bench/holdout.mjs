// Replays recorded model outputs by default. Only the explicit --live path can reach DeepSeek.
import {readFileSync,writeFileSync,appendFileSync,mkdirSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';
import {oracle,judge,summarize} from './holdout-score.mjs';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url),'utf8'));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const deck=read('holdout-deck'),source=read('holdout-questions'),rates=read('../src/rates');
const [mode='--replay',cap,tag]=process.argv.slice(2),live=mode==='--live';
assert.ok(['--live','--replay','--candidate'].includes(mode));
assert.equal(hash(deck),'a1f362e5473bed72ad8053ee801227fec4630432474628f93f8981312dfdf467');
assert.equal(hash(source),'c285e078d7f85f8246ccb011d31eec741a0e7291f446f65d139c6e8c4d10bcfe');
assert.equal(hash(rates),'4e04d01eccedb488c9d533d926c54742e1faf7d94bc8baa97c461e4b78bc6315');
const prior=live?null:read('holdout-results');
const dir='artifacts/holdout-'+tag;
const report={deck:hash(deck),questions:hash(source),model:'deepseek-flash',base:deck.runner,
  sampled:prior?.sampled??new Date().toISOString(),samples:[],tasks:[],repeat:[]};
const save=(name,v)=>writeFileSync(dir+'/'+name+'.json',JSON.stringify(v,null,2)+'\n',{flag:'wx'});
if(live){
  assert.ok(cap==='--cap=38'&&/^[a-z0-9-]{1,25}$/.test(tag||'')&&process.argv.length===5);
  assert.ok(process.env.DEEPSEEK_API_KEY?.trim().startsWith('sk-'));
  mkdirSync(dir,{recursive:true});save('started',report);
}
const native=globalThis.fetch,flash=rates.peakUSDPerMillion[report.model];
let active,attempts=0,spent=source.usage.nano;
const archive=new Map((prior?.samples||[]).map(x=>[x.key,x]));
let fatal;
globalThis.fetch=async(url,init)=>{
  try{
    const a=active;
    assert.ok(a&&++a.requests===1&&url==='https://api.deepseek.com/chat/completions'&&init.redirect==='manual');
    if(a.guard){a.blocked=true;return new Response('',{status:403})}
    const payload=JSON.parse(init.body);
    assert.ok(payload.model===report.model&&payload.thinking.type==='disabled'&&payload.temperature===0&&payload.max_tokens===120);
    const prompt=hash(payload),key=a.key;
    if(!a.pay){
      const sample=archive.get(key);
      assert.ok(sample,key+' no captured response, collect fresh data separately');
      assert.equal(sample.prompt,prompt,key+' model input changed');
      const {input,output,hit}=sample.usage;
      a.sample=sample;
      return Response.json({model:report.model,choices:[{message:{content:JSON.stringify({sections:sample.raw})}}],
        usage:{prompt_tokens:input,completion_tokens:output,total_tokens:input+output,
          prompt_cache_hit_tokens:hit,prompt_cache_miss_tokens:input-hit}});
    }
    const ceiling=Math.ceil(((Buffer.byteLength(init.body)+256)*flash.miss+120*flash.out)*1000);
    assert.ok(live&&attempts<38&&spent+ceiling<=20000000,'cost cap');
    appendFileSync(dir+'/attempts.jsonl',JSON.stringify({key,prompt,n:++attempts})+'\n');
    const start=performance.now(),response=await native(url,init);
    assert.ok(response.ok,'upstream HTTP '+response.status);
    const data=await response.json();
    const raw=JSON.parse(data.choices[0].message.content).sections;
    const {prompt_tokens:input,completion_tokens:output,prompt_cache_hit_tokens:hit}=data.usage;
    assert.ok([input,output,hit].every(v=>Number.isSafeInteger(v)&&v>=0)&&output<=120&&hit<=input);
    const nano=Math.round((flash.miss*(input-hit)+flash.hit*hit+flash.out*output)*1000);
    spent+=nano;assert.ok(spent<=20000000);
    assert.ok(Array.isArray(raw)&&raw.every(v=>['fills','fees','balance','frozen','price','refund','status'].includes(v)));
    a.sample={key,prompt,raw,usage:{input,output,hit,nano},ms:Math.round(performance.now()-start)};
    archive.set(key,a.sample);
    appendFileSync(dir+'/samples.jsonl',JSON.stringify(a.sample)+'\n');
    return Response.json(data);
  }catch(e){fatal=e;throw e}
};
async function trial(card,policy,round=1){
  const [id,scope,,,,,priorQuestion]=card,gold=oracle(deck,card);
  const db=localDB(),token=randomUUID().replaceAll('-','').repeat(2);
  const pay=live&&policy==='fixed';
  const env={DB:db,DEEPSEEK_API_KEY:pay?process.env.DEEPSEEK_API_KEY:'offline'};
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
    if(live)assert.equal((await invoke('ready')).version,deck.version);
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
    const before=await invoke('state'),a=active={key:id+'-'+round,pay,guard:gold.action!=='answer',requests:0};
    const {status,body}=await invoke('ask',{...pair,question:source.questions[id],live:policy!=='rules',routing:policy},true);
    active=null;
    const after=await invoke('state');
    assert.deepEqual(before.ledger,after.ledger,'mutation');assert.deepEqual(before.account,after.account);
    assert.deepEqual(before.orders,after.orders);
    assert.equal(before.left-after.left,a.requests);
    if(a.sample){
      assert.deepEqual(body.record?.result.raw_plan,a.sample.raw);
      if(policy==='fixed')report.samples.push(a.sample);
    }
    assert.ok(status<500,'service failure');
    const scored=judge(gold,status,body,{blocked:a.blocked,revision,ids:[...scope].map(k=>ids[k]),inherit:!!priorQuestion&&['T1','T2','T3','T4'].includes(id)});
    if(live&&a.pay)console.log(a.key,'sent',attempts,'total nano-USD',spent);
    return scored;
  }finally{active=null;db.raw.close()}
}
async function run(){
  for(const card of deck.cards){
    const [id]=card;
    const rules=await trial(card,'rules'),fixed=await trial(card,'fixed'),auto=await trial(card,'auto');
    report.tasks.push({id,rules,fixed,auto});
  }
  for(const round of [2,3])for(const id of round===2?deck.repeat:[...deck.repeat].reverse()){
    const card=deck.cards.find(x=>x[0]===id);
    report.repeat.push({id,round,fixed:await trial(card,'fixed',round)});
  }
  const triples=deck.repeat.map(id=>[1,2,3].map(n=>archive.get(id+'-'+n))).filter(a=>a.every(Boolean));
  for(const a of triples)assert.equal(new Set(a.map(x=>x.prompt)).size,1);
  report.stability={eligible:triples.length,identical:triples.filter(arr=>new Set(arr.map(x=>hash(x.raw))).size===1).length,
    allCorrect:deck.repeat.filter(id=>triples.some(a=>a[0].key===id+'-1')&&report.tasks.find(t=>t.id===id).fixed.ok&&
      report.repeat.filter(t=>t.id===id).every(t=>t.fixed.ok)).length};
  report.summary=summarize(report.tasks);
  report.bill={calls:report.samples.length,tokens:report.samples.reduce((n,x)=>n+x.usage.input+x.usage.output,0),
    nano:report.samples.reduce((n,x)=>n+x.usage.nano,0)};
  if(live){
    assert.equal(attempts,report.samples.length);save('report',report);
  }else{
    assert.equal(attempts,0);
    assert.deepEqual(report.samples,prior.samples,'unexpected model calls');
    if(mode==='--candidate'){
      const delta={tasks:report.tasks,summary:report.summary,repeat:report.repeat,stability:report.stability};
      writeFileSync('artifacts/holdout-candidate.json',JSON.stringify(delta,null,2)+'\n');
    }else assert.deepEqual(report,prior);
  }
  console.log(mode,'new model requests',attempts,JSON.stringify([report.summary,report.stability,report.bill]));
}
const info=console.info;
try{console.info=()=>{};await run()}finally{console.info=info;globalThis.fetch=native}
