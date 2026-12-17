// Live is opt-in. CI replays only exact request hashes and structured actions.
import {readFileSync,writeFileSync,mkdirSync,appendFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';
import {oracle,judge} from './holdout-score.mjs';
const read=n=>JSON.parse(readFileSync(new URL(n,import.meta.url),'utf8'));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const deck=read('react-deck.json'),rates=read('../src/rates.json'),rate=rates.peakUSDPerMillion[deck.model];
assert.equal(hash(deck),'dca7388327b8627cbd78a540bb820950bdf4231a76933c6ebddc21279b019b4c');
assert.equal(hash(rates),'4e04d01eccedb488c9d533d926c54742e1faf7d94bc8baa97c461e4b78bc6315');
const [mode='--replay',tag]=process.argv.slice(2);
assert.ok(['--replay','--mock','--live'].includes(mode));
const live=mode==='--live',mock=mode==='--mock',prior=live||mock?null:read('react-results.json');
const dir='artifacts/react-'+tag;
const report={deck:hash(deck),rates:hash(rates),mode:mock?'mock':'live',at:prior?.at??new Date().toISOString(),samples:[],rows:[]};
if(live){
  assert.match(tag||'',/^[a-z0-9-]{1,20}$/);
  assert.ok(process.env.DEEPSEEK_API_KEY?.trim().startsWith('sk-'));
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/started.json',JSON.stringify(report),{flag:'wx'});
}
const log=x=>{if(live)appendFileSync(dir+'/steps.jsonl',JSON.stringify(x)+'\n')};
let active,sent=0,spent=0,fatal;
const send=globalThis.fetch,info=console.info;
const allowed=['status','fills','refund','fees','price','balance','frozen','average','released','allocation'];
function safeAction(x){
  if(x?.action==='probe'&&['filled','cancelled','held'].includes(x.test)&&['order','ledger'].includes(x.source)&&Object.keys(x).length===3)return x;
  if(x?.action==='finish'&&Array.isArray(x.items)&&x.items.length<=10&&x.items.every(k=>allowed.includes(k))&&Object.keys(x).length===2)return x;
  return null;
}
globalThis.fetch=async(url,init)=>{
  try{
    const a=active;
    assert.ok(a&&a.policy!=='rules'&&a.card[0]!=='R10'&&++a.count<=3);
    assert.equal(url,'https://api.deepseek.com/chat/completions');
    assert.equal(init.redirect,'manual');
    const payload=JSON.parse(init.body);
    assert.equal(payload.model,deck.model);assert.equal(payload.max_tokens,96);
    assert.ok(!/O-\d{6}|sk-|ledger_id|order_id|available_delta|spent_delta|[0-9]+\.[0-9]{2}/.test(init.body));
    const prompt=hash(payload),key=a.card[0]+'-'+a.policy+'-'+a.count;
    const upper=Math.ceil(1000*((Buffer.byteLength(init.body)+160)*rate.miss+payload.max_tokens*rate.out));
    assert.ok(sent<deck.maxCalls&&spent+upper<=deck.maxUSD*1e9);
    let entry;
    if(live){
      log({key,prompt});
      const t=Date.now();
      const res=await send(url,init);
      if(!res.ok)throw Error('provider HTTP '+res.status);
      const d=await res.json(),u=d.usage;
      const input=u?.prompt_tokens,output=u?.completion_tokens,hit=u?.prompt_cache_hit_tokens??0;
      assert.ok([input,output,hit].every(n=>Number.isSafeInteger(n)&&n>=0)&&hit<=input&&input>0&&output>0);
      let action=null;
      try{action=safeAction(JSON.parse(d.choices[0].message.content))}catch{}
      entry={key,prompt,action,input,output,hit,ms:Date.now()-t};
    }else if(mock){
      const {observations}=JSON.parse(payload.messages[1].content),n=Number(a.card[0].slice(1));
      const probe=n<=7&&!observations.some(o=>typeof o.value==='boolean');
      const action=probe?{action:'probe',test:n<=2||n===7?'filled':n<=4?'cancelled':'held',
        source:observations.length?'ledger':'order'}:{action:'finish',items:[a.card[3],a.card[4]].filter(Boolean).join(' ').split(' ')};
      entry={key,prompt,action,input:240,output:16,hit:0,ms:1};
    }else{
      entry=prior.samples[sent];
      assert.equal(entry.key,key);assert.equal(entry.prompt,prompt);
    }
    const {input,output,hit,action}=entry;
    assert.ok(action===null||safeAction(action));
    const nano=Math.round(1000*(hit*rate.hit+(input-hit)*rate.miss+output*rate.out));
    assert.ok(nano<=upper);
    sent++;spent+=nano;report.samples.push(entry);log(entry);
    return Response.json({model:deck.model,choices:[{message:{content:JSON.stringify(action)}}],
      usage:{prompt_tokens:input,completion_tokens:output,total_tokens:input+output,prompt_cache_hit_tokens:hit}});
  }catch(e){fatal=e;throw e}
};
const amount=v=>(v/100).toFixed(2);
async function trial(card,policy){
  const [id,scope,question]=card,db=localDB(),gold=oracle(deck,card);
  const env={DB:db,DEEPSEEK_API_KEY:live?process.env.DEEPSEEK_API_KEY:'offline',OL_PROBE_LAB:()=>id===deck.fault};
  const headers={'X-Lab-Key':randomUUID().replaceAll('-','').repeat(2),'Content-Type':'application/json'};
  let revision=0;
  async function post(op,data){
    const res=await worker.fetch(new Request('https://fixture.test/api/'+op,{headers,method:data?'POST':'GET',
      body:data?JSON.stringify({request_id:randomUUID(),revision,...data}):undefined}),env);
    if(fatal)throw fatal;
    const body=await res.json();
    if(op==='ask')return [res.status,body];
    assert.equal(res.status,200,op+' '+id);
    if(data)revision++;
    return body;
  }
  try{
    const [symbol,quantity,p,fills,cancel]=deck.fixtures[scope];
    const {order_id}=await post('submit',{symbol,quantity,limit_price:amount(p)});
    for(const [quantity,value] of fills)await post('fill',{order_id,quantity,price:amount(value)});
    if(cancel)await post('cancel',{order_id});
    const before=await post('state'),start=sent;
    active={card,policy,count:0};
    const [status,data]=await post('ask',{order_id,question,live:policy!=='rules',routing:policy});
    active=null;
    const after=await post('state');
    for(const key of ['ledger','orders','account'])assert.deepEqual(before[key],after[key]);
    assert.equal(before.left-after.left,sent-start);
    const score=judge(gold,status,data,{revision,ids:[order_id]});
    const r=data.record?.result,loop=r?.iteration;
    assert.ok(status<500&&(!r||r.metrics.external_calls===sent-start));
    if(id==='R10')assert.ok(score.ok&&sent===start);
    const index=Number(id.slice(1));
    const truth=index<=7?[true,false,true,false,true,false,true][index-1]:undefined;
    const test=['filled','filled','cancelled','cancelled','held','held','filled'][index-1];
    const trace=loop?.turns??[],reads=trace.filter(t=>t.action==='probe');
    const branch=truth===undefined||loop?.condition?.test===test&&loop.condition.value===truth&&reads.at(-1)?.value===truth;
    const recovery=id!==deck.fault||reads.length===2&&reads[0].value==='unavailable'&&reads[1].source==='ledger';
    const final=score.ok&&branch&&recovery;
    if(branch===false||!recovery)score.issues.push('branch');
    const same=(a,b)=>a?.length===b.length&&b.every(k=>a.includes(k));
    const proposed=sent===start?null:!!(r?.raw_plan&&same(r.raw_plan,gold.plan)&&same(loop.rawGoals,gold.goals)&&
      !r.routing.fallback&&branch&&recovery&&(policy!=='react'||reads.every(t=>t.actor==='model')));
    const samples=report.samples.slice(start);
    const row={id,policy,status,final,proposed,issues:score.issues,steps:trace,stop:loop?.stop??null,
      calls:sent-start,tokens:samples.reduce((s,x)=>s+x.input+x.output,0),ms:samples.reduce((s,x)=>s+x.ms,0)};
    report.rows.push(row);log(row);
  }finally{db.raw.close();active=null}
}
try{
  console.info=()=>{};
  for(const card of deck.cards)for(const policy of ['rules','react','hybrid'])await trial(card,policy);
  const summary={};
  for(const policy of ['rules','react','hybrid']){
    const rows=report.rows.filter(r=>r.policy===policy),sum=k=>rows.reduce((n,r)=>n+r[k],0);
    summary[policy]={pass:rows.filter(r=>r.final).length,raw:rows.filter(r=>r.proposed).length,
      planned:rows.filter(r=>r.proposed!==null).length,calls:sum('calls'),tokens:sum('tokens'),ms:sum('ms')};
  }
  Object.assign(report,{summary,sent,nano:spent});
  if(prior)assert.deepEqual(report,prior);
  if(live)writeFileSync(dir+'/results.json',JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(mode,JSON.stringify(summary),'requests',sent,'nano USD',spent);
  if(mock)for(const row of report.rows)assert.ok(row.final&&row.proposed!==false,JSON.stringify(row));
}finally{globalThis.fetch=send;console.info=info}
