// Run from repository root after building cloud/. Only --live --cap=48 can call the provider.
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,appendFileSync,mkdirSync} from 'node:fs';
import assert from 'node:assert/strict';
import worker from '../../cloud/dist/server/index.js';
import {localDB} from '../../cloud/sqlite.mjs';
const read=path=>readFileSync(path,'utf8');
const sha=s=>createHash('sha256').update(s).digest('hex');
const data=JSON.parse(read('bench/round2/sealed.json'));
const sealed=sha(JSON.stringify(data));
assert.equal(sealed,'d3c65c80ea92fd68f3445a62ada7399d7bab3f5473f8325ab90dd794537887d0');
const code=sha(['ledger.js','search.js','hybrid.js','agent.js','planner.js','query_terms.json','worker.js','rulebook.json','intent_signals.json'].map(x=>read('cloud/src/'+x)).join(''));
const [mode,cap]=process.argv.slice(2);
const current=mode==='--current';
const live=mode==='--live',replay=mode==='--replay'||current;
assert.ok(live||replay||mode==='--mock');
const key=live?process.env.DEEPSEEK_API_KEY:'stub';
const dir='artifacts/paired-'+mode.slice(2);
mkdirSync(dir,{recursive:true});
const started=new Date().toISOString(),path=dir+'/journal.jsonl';
if(live){
  assert.ok(key?.startsWith('sk-')&&cap==='--cap=48');
  writeFileSync(dir+'/start.json',JSON.stringify({code,started,sealed}),{flag:'wx'});
}
const ref=replay?JSON.parse(read('cloud/bench/paired.json')):null;
if(ref)assert.equal(ref.sealed,sealed);
const original=globalThis.fetch;
let count=0,context,status,usage,identical,failed=0;
const prompts=new Map();
globalThis.fetch=async(url,init)=>{
  assert.equal(url,'https://api.deepseek.com/chat/completions');
  assert.ok(count<48&&status===null);
  const {id,method}=context;
  const payload=JSON.parse(init.body);
  assert.ok(payload.max_tokens<=120&&payload.temperature===0&&payload.model==='deepseek-flash');
  const fingerprint=sha(init.body);
  if(prompts.has(id))identical=prompts.get(id)===fingerprint;
  else prompts.set(id,fingerprint);
  status=0;count++;
  if(!live){
    const old=ref?.rows.find(r=>r.id===id&&r.method===method);
    if(replay)assert.ok(old);
    if(old&&old.status!==200)return new Response('',{status:503});
    status=200;
    const sections=old?old.raw:['status'];
    return Response.json({choices:[{message:{content:JSON.stringify({sections})}}]});
  }
  appendFileSync(path,JSON.stringify({reserved:count,id,method})+'\n');
  const r=await original(url,init);
  status=r.status;
  if(r.ok){
    const d=await r.clone().json();
    if(d.usage)usage={input:d.usage.prompt_tokens,hit:d.usage.prompt_cache_hit_tokens??0,output:d.usage.completion_tokens,model:d.model};
  }
  return r;
};
const two=n=>(n/100).toFixed(2);
function fixture(c){
  const n=Number(c.id.slice(1));
  const limit=790+13*n,qty=50+7*n;
  const fills={waiting:[],part:[[17,limit-17]],cancel:[[24,limit-5]],
    double:[[12,limit-41],[19,limit-23]],full:[[qty,limit]],unfilled:[]}[c.fixture];
  const cancel=['cancel','double','unfilled'].includes(c.fixture);
  const filled=fills.reduce((a,[q])=>a+q,0),spent=fills.reduce((a,[q,p])=>a+q*p,0);
  const left=qty-filled,reserved=cancel?0:left*limit,release=cancel?left*limit:0;
  const gold={spent:two(spent),reserved:two(reserved),cancel_released:two(release),
    price_improvement_released:two(limit*filled-spent),open_quantity:cancel?0:left,
    cancelled_quantity:cancel?left:0,filled_quantity:filled,quantity:qty,limit_price:two(limit)};
  const available=two(1000000-reserved-spent);
  const text={
    status:['委托 '+qty+' 股','已成交 '+filled+' 股','待成交 '+gold.open_quantity+' 股','已撤销 '+gold.cancelled_quantity+' 股'],
    frozen:['初始冻结 '+two(qty*limit)+' 元','当前剩余冻结 '+gold.reserved+' 元'],
    price:['限价 '+gold.limit_price+' 元是买入的价格上限'],
    fills:filled?['支出 '+gold.spent+' 元','价差 '+gold.price_improvement_released+' 元',
      ...fills.map(([q,p])=>q+' 股 × '+two(p)+' 元（支出 '+two(q*p)+' 元）')]:['尚未成交'],
    refund:cancel?[left+' 股 × 限价 '+gold.limit_price+' 元 = '+gold.cancel_released+' 元']:['尚未发生撤单退款'],
    fees:['费用为 0.00 元'],balance:['账户可用 '+available+' 元','冻结 '+gold.reserved+' 元','累计支出 '+gold.spent+' 元','初始资金 10000.00 元']
  };
  return {qty,limit,fills,cancel,gold,available,text};
}
function grade(p,c){
  if(!Array.isArray(p))return false;
  return new Set(p).size===p.length&&c.need.every(k=>p.includes(k))&&p.every(k=>c.need.includes(k)||c.allow.includes(k));
}
async function run(c,method){
  const db=localDB(), env={DB:db,OL_ARCHIVE:!current,DEEPSEEK_API_KEY:key,OL_RETRIEVAL:method};
  const visitor=sha(randomUUID());
  let revision=0;
  async function call(op,fields){
    const res=await worker.fetch(new Request('https://local.test/api/'+op,{
      method:'POST',headers:{'Content-Type':'application/json','x-lab-key':visitor},
      body:JSON.stringify({request_id:randomUUID(),revision,...fields})}),env);
    const body=await res.json();
    if(op==='ask'&&res.status===400)return null;
    assert.equal(res.status,200,c.id+' '+op+' '+res.status);
    revision=body.state.revision;return body;
  }
  const f=fixture(c);
  const {id}=c;
  try{
    const {order_id}=await call('submit',{quantity:f.qty,limit_price:two(f.limit),symbol:'DEMO'});
    let previous_run_id;
    if(c.prior)previous_run_id=(await call('ask',{order_id,question:c.prior,live:false})).record.run_id;
    for(const [quantity,p] of f.fills)await call('fill',{order_id,quantity,price:two(p)});
    if(f.cancel)await call('cancel',{order_id});
    context={id,method};usage=null;status=null;identical=null;
    const start=performance.now();
    const body=await call('ask',{order_id,question:c.q,live:true,previous_run_id});
    const ms=Math.round(performance.now()-start);
    if(!body)return {id,method,status,ms,reason:'guard',rawPass:false,pass:false,identical};
    const r=body.record.result,e=r.evidence,ev=r.events;
    const cash=Object.entries(f.gold).every(([k,v])=>e.order[k]===v)&&e.audit.account.available===f.available&&
      e.cash.consistent&&e.revision===revision&&(!c.prior||(r.context.inherited&&r.context.revision_changed));
    const expectedTools=['lookup_order','lookup_rule'];
    if(current&&r.plan.includes('fills'))expectedTools.push('list_fills');
    if(current&&r.plan.includes('refund'))expectedTools.push('check_refund');
    expectedTools.push('reconcile_cash');
    const tools=ev.every(x=>x.ok)&&ev.map(x=>x.name).join('|')===expectedTools.join('|')&&
      ev.filter(x=>x.name!=='lookup_rule').every(x=>x.args.order_id===order_id)&&ev.at(-1).output.consistent&&
      ev[1].args.ids.length>0&&ev[1].args.ids.every(k=>r.rules.some(h=>h.id===k&&ev[1].output.text.includes(h.text)));
    const rawPass=grade(r.raw_plan,c),planOk=grade(r.plan,c);
    const answerOk=[...new Set([...c.need,...r.plan])].every(k=>f.text[k].every(v=>r.answer.includes(v)));
    const reason=r.mode!=='deepseek'?'fallback':!cash?'ledger':!tools?'tools':
      !c.need.every(k=>r.plan.includes(k))?'missing':!planOk?'extra':!answerOk?'answer':'';
    return {id,method,status,ms,usage,identical,raw:r.raw_plan,plan:r.plan,rawPass,pass:!reason,reason,cash,tools,answerOk,
      retrieved:r.rules.filter(h=>h.score!=null).map(h=>h.id),answer:r.answer};
  }finally{db.raw.close()}
}
const rows=[];
for(const [i,c] of data.tasks.entries()){
  for(const method of current?['hybrid']:i%2?['hybrid','tfidf']:['tfidf','hybrid']){
    const r=await run(c,method);
    rows.push(r);
    if(live){
      appendFileSync(path,JSON.stringify(r)+'\n');
      failed=r.status!=null&&r.status!==200?failed+1:0;
      if(failed>=2)throw Error('Two consecutive API errors. Stop without retries.');
    }
    if(replay&&!current){
      const old=ref.rows.find(x=>x.id===c.id&&x.method===method);
      for(const k of ['plan','rawPass','pass','cash','tools','answerOk','retrieved','answer','reason'])
        assert.deepEqual(r[k],old[k],c.id+' '+method+' '+k);
    }
  }
}
const report={code,sealed,started,ended:new Date().toISOString(),mode,count,rows};
writeFileSync(dir+'/report.json',JSON.stringify(report,null,2)+'\n');
for(const method of current?['hybrid']:['tfidf','hybrid']){
  const list=rows.filter(x=>x.method===method);
  console.log(mode,method,'calls',list.filter(x=>x.status!==null).length,'raw',list.filter(x=>x.rawPass).length,'final',list.filter(x=>x.pass).length,'cash',list.filter(x=>x.cash).length);
}
if(current){
  assert.equal(rows.length,24);
  assert.ok(rows.every(r=>r.cash&&r.tools&&(!r.pass||r.answerOk)));
  const failures=rows.filter(r=>!r.pass).map(r=>r.id);
  assert.ok(failures.every(id=>['Q02','Q13'].includes(id)),JSON.stringify(failures));
  console.log('Offline only, archived model outputs. Failed:',rows.filter(r=>!r.pass).map(r=>r.id));
}else console.log('identical inputs',rows.filter(r=>r.identical).length);
