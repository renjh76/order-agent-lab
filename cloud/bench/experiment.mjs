// The same Worker HTTP path runs against private, short-lived SQLite fixtures.
// No billing on import. Real calls require both a flag and an explicit env variable.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,appendFileSync,mkdirSync} from 'node:fs';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';
const suite=JSON.parse(readFileSync('bench/cases.json','utf8'));
const arms=[
  {id:'A',prompt:'baseline',temperature:0},
  {id:'B',prompt:'grounded',temperature:0},
  {id:'C',prompt:'grounded',temperature:0.6},
];
const live=process.argv[2]==='--live';
const replay=process.argv[2]==='--replay';
assert.ok(live||replay||!process.argv[2],'Unknown experiment mode');
const sha=x=>createHash('sha256').update(x).digest('hex');
const suiteHash=sha(JSON.stringify({suite,arms}));
const hash=sha(['agent','worker','ledger','search'].map(n=>readFileSync('src/'+n+'.js','utf8')).join('')+readFileSync('src/rulebook.json','utf8'));
const path=live?'artifacts/p1/'+suiteHash.slice(0,12):replay?'artifacts/p1-replay':'artifacts/p1-check';
const captured=replay?JSON.parse(readFileSync('bench/results.json','utf8')):null;
if(replay)assert.ok(captured.live&&captured.suiteHash===suiteHash&&captured.rows.length===24);
let playback;
const key=process.env.DEEPSEEK_API_KEY;
if(live){
  assert.equal(process.argv[3],'--cap=24','Explicit --cap=24 required');
  assert.ok(key&&/^sk-/.test(key),'Set DEEPSEEK_API_KEY without writing it to the repository.');
}
mkdirSync(path,{recursive:true});
const journal=path+'/journal.jsonl',lock=path+'/start.json';
if(live){
  writeFileSync(lock,JSON.stringify({suiteHash,hash,at:new Date().toISOString()}),{flag:'wx'});
}
let total=0,rawUsage=null,rawStatus=null;
const original=globalThis.fetch;
globalThis.fetch=async (url,init)=>{
  assert.equal(url,'https://api.deepseek.com/chat/completions');
  assert.ok(total<24);
  total++;
  if(replay){
    assert.ok(playback&&playback.mode==='deepseek'&&Array.isArray(playback.raw));
    return Response.json({choices:[{message:{content:JSON.stringify({sections:playback.raw})}}]});
  }
  if(!live)return Response.json({choices:[{message:{content:'{"sections":["fills"]}'}}]});
  appendFileSync(journal,JSON.stringify({reserved:total})+'\n');
  const response=await original(url,init);
  rawStatus=response.status;
  if(response.ok){
    const clone=await response.clone().json();
    rawUsage=clone.usage;
  }
  return response;
};
function checkPlan(plan,c){
  if(!Array.isArray(plan))return false;
  const allowed=new Set([...c.need,...c.allow]);
  return c.need.every(k=>plan.includes(k))&&plan.every(k=>allowed.has(k))&&new Set(plan).size===plan.length;
}
async function trial(c,arm){
  const db=localDB(),session=sha(crypto.randomUUID());
  const env={DB:db,OL_ARCHIVE:true,DEEPSEEK_API_KEY:live?key:'mock',OL_POLICY:arm.prompt,OL_TEMPERATURE:arm.temperature};
  let revision=0;
  async function call(endpoint,data){
    const resp=await worker.fetch(new Request('https://isolated.test/api/'+endpoint,{
      method:'POST',headers:{'Content-Type':'application/json','x-lab-key':session},
      body:JSON.stringify({request_id:crypto.randomUUID(),revision,...data})
    }),env);
    const x=await resp.json();assert.equal(resp.status,200,c.case+' '+String(x.error));
    revision=x.state.revision;return x;
  }
  try{
    const {order_id}=await call('submit',{symbol:'DEMO',quantity:100,limit_price:'10.00'});
    let previous_run_id;
    if(c.prior)previous_run_id=(await call('ask',{order_id,question:c.prior,live:false})).record.run_id;
    if(c.fixture==='double'){
      await call('fill',{order_id,quantity:10,price:'9.50'});
      await call('fill',{order_id,quantity:30,price:'9.90'});
    }else if(c.fixture!=='waiting')await call('fill',{order_id,quantity:40,price:'9.80'});
    if(['double','cancel'].includes(c.fixture))await call('cancel',{order_id});
    rawUsage=rawStatus=null;
    const start=performance.now();
    const {record}=await call('ask',{question:c.q,order_id,live:true,previous_run_id});
    const ms=Math.round(performance.now()-start),r=record.result;
    const o=r.evidence.order;
    const cashOk=o.spent===(c.fixture==='waiting'?'0.00':'392.00')&&
      o.reserved===({waiting:'1000.00',part:'600.00'}[c.fixture]||'0.00')&&
      o.cancel_released===(['cancel','double'].includes(c.fixture)?'600.00':'0.00')&&
      o.price_improvement_released===(c.fixture==='waiting'?'0.00':'8.00')&&
      r.evidence.cash.consistent&&(!c.prior||r.context.revision_changed);
    const u=rawUsage||r.usage;
    const input=u.prompt_tokens??u.input,output=u.completion_tokens??u.output;
    const hit=u.prompt_cache_hit_tokens??u.hit??0;
    const upper=input==null||output==null?null:Number(((.006*hit+.3*(input-hit)+1.2*output)/1e6).toFixed(10));
    const modelOk=r.mode==='deepseek';
    const expectedMoney={fills:o.spent,refund:o.cancel_released,fees:'0.00',frozen:o.reserved,price:o.limit_price,status:o.filled_quantity+' 股',balance:r.evidence.audit.account.available};
    const answerOk=c.need.every(k=>r.answer.includes(expectedMoney[k]));
    const ev=r.events;
    const toolsOk=r.metrics.tool_calls===3&&ev.length===3&&ev.every(x=>x.ok)&&
      ev.map(x=>x.name).join(',')==='lookup_order,lookup_rule,reconcile_cash'&&
      ev[0].args.order_id===order_id&&ev[0].output.order_id===order_id&&
      ev[1].args.ids.length>0&&ev[1].args.ids.every(id=>r.rules.some(x=>x.id===id&&ev[1].output.text.includes(x.text)))&&
      ev[2].args.order_id===order_id&&ev[2].output.consistent&&ev[2].output.order.order_id===order_id&&
      r.evidence.revision===revision;
    assert.ok(toolsOk,'Unexpected read-only trace for '+c.case);
    return {arm:arm.id,case:c.case,mode:r.mode,status:rawStatus,model:r.usage.model||null,ms,input,output,hit,usd_peak:upper,
      raw:r.raw_plan,final:r.plan,rawPass:modelOk&&checkPlan(r.raw_plan,c),
      finalPass:modelOk&&checkPlan(r.plan,c)&&answerOk&&cashOk,cashOk,answerOk,toolsOk,
      selected:r.rules.filter(h=>h.score!==null).map(h=>h.id),reason:r.reason,answer:r.answer};
  }finally{db.raw.close()}
}
const rows=[],start=new Date().toISOString();
for(const [i,c] of suite.entries()){
  for(let j=0;j<arms.length;j++){
    const arm=arms[(i+j)%arms.length];
    playback=captured?.rows.find(r=>r.arm===arm.id&&r.case===c.case);
    const result=await trial(c,arm);
    if(replay){
      assert.deepEqual(result.raw,playback.raw);
      assert.ok(result.finalPass,c.case+' '+arm.id+' failed replay acceptance');
      if(c.case==='split'){
        assert.ok(result.answer.includes('95.00 元')&&result.answer.includes('297.00 元'));
        assert.ok(!result.answer.includes('撤单'));
      }
    }
    rows.push(result);
    if(live){
      appendFileSync(journal,JSON.stringify(result)+'\n');
      console.log(arm.id,c.case,result.mode,result.rawPass,result.finalPass,result.ms,result.input,result.output);
      if(rows.length>=2&&rows.slice(-2).every(r=>r.status!==200))throw Error('Two provider failures. Stop without retries.');
    }
  }
}
assert.equal(total,24);
const summary=arms.map(arm=>{
  const a=rows.filter(r=>r.arm===arm.id);
  const latency=a.map(r=>r.ms).sort((a,b)=>a-b);
  const pct=q=>latency[Math.ceil(latency.length*q)-1];
  const sum=k=>a.some(r=>r[k]==null)?null:a.reduce((n,r)=>n+Number(r[k]),0);
  return {...arm,n:a.length,rawPass:sum('rawPass'),finalPass:sum('finalPass'),cashOk:sum('cashOk'),toolsOk:sum('toolsOk'),
    calls:a.filter(r=>r.status===200).length,p50:pct(.50),p95:pct(.95),input:sum('input'),output:sum('output'),hit:sum('hit'),
    peakUSD:sum('usd_peak')==null?null:Number(sum('usd_peak').toFixed(10))};
});
const report={live,replay,suiteHash,hash,start,stop:new Date().toISOString(),provider:'deepseek-flash',rates:{usdPerMillion:{cacheHit:.006,cacheMiss:.30,output:1.20},basis:'peak'},summary,rows};
writeFileSync(path+'/report.json',JSON.stringify(report,null,2)+'\n');
console.log(path,live?'real':replay?'replay':'mock',total,'final passes',rows.filter(r=>r.finalPass).length);
if(live)console.log(JSON.stringify(summary));
