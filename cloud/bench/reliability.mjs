// Real model planning, offline by default. No hosted account or persistent ledger.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,mkdirSync,appendFileSync} from 'node:fs';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
const path=name=>new URL(name+'.json',import.meta.url);
const read=name=>JSON.parse(readFileSync(path(name),'utf8'));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const suite=read('reliability-cases'),rates=read('../src/rates');
const sha=hash(suite);
assert.equal(sha,'c040e317c79665661ab6a5549a83dc5153148e7ccbfab6fbaee4dc6e8755cf50');
const [mode='--replay',cap,run]=process.argv.slice(2);
const saveRegression=process.argv[3]==='--save-regression'&&mode==='--replay';
const live=mode==='--live',mock=mode==='--mock';
assert.ok(live||mock||mode==='--replay');
const models=['deepseek-flash','deepseek-v4-pro'];
const prior=live||mock?null:read('reliability-results');
const dir='artifacts/reliability-'+run;
const capNano=40_000_000;
const report={sha,mode:live?'live':mock?'mock':prior.mode,models,rates,started:prior?.started??new Date().toISOString(),
  guards:[],baseline:[],rows:[],faults:[],outages:[]};
if(live){
  assert.ok(cap==='--cap=30'&&/^[a-z0-9-]{1,32}$/.test(run||'')&&process.argv.length===5);
  assert.ok(process.env.DEEPSEEK_API_KEY?.trim().startsWith('sk-'),'missing key');
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/start.json',JSON.stringify(report),{flag:'wx'});
}
if(prior)assert.ok(prior.mode==='live'&&prior.sha===sha&&prior.rows.length===30);
const baseFetch=globalThis.fetch;
let ticket,spent=0,sent=0;
const log=(name,row)=>{if(live)appendFileSync(dir+'/'+name+'.jsonl',JSON.stringify(row)+'\n')};
globalThis.fetch=async(url,init)=>{
  const t=ticket,body=JSON.parse(init.body);
  if(!t||t.calls++||url!=='https://api.deepseek.com/chat/completions'||init.redirect!=='manual'||
     body.model!==t.model||body.temperature!==0||body.max_tokens!==120||body.thinking.type!=='disabled'||
     body.messages.length!==2||body.stream!==false){
    if(t)t.violation=true;
    throw Error('outside protocol');
  }
  t.prompt=hash(body);
  t.shared=hash(body.messages);
  if(t.outage==='bad')return Response.json({choices:[{message:{content:'{"sections":["unknown"]}'}}]});
  if(t.outage==='down')return new Response('',{status:503});
  if(t.outage==='timeout')throw new DOMException('timed out','AbortError');
  if(!t.pay){
    const {raw,usage}=t.response;
    return Response.json({model:t.model,choices:[{message:{content:JSON.stringify({sections:raw})}}],
      usage:{prompt_tokens:usage.input,completion_tokens:usage.output,prompt_cache_hit_tokens:usage.hit,
        prompt_cache_miss_tokens:usage.input-usage.hit,total_tokens:usage.input+usage.output}});
  }
  const rate=rates.peakUSDPerMillion[t.model];
  const bound=Math.ceil(((Buffer.byteLength(init.body)+256)*rate.miss+120*rate.out)*1000);
  if(sent>=30||spent+bound>capNano){t.violation=true;throw Error('budget stop')}
  log('attempts',{n:++sent,id:t.id,model:t.model,prompt:t.prompt});
  const res=await baseFetch(url,init);
  t.http=res.status;
  return res;
};

const exact=(p,q)=>Array.isArray(p)&&p.length===q.length&&q.every(x=>p.includes(x));
const faults={
  missing:d=>{delete d.claims.average},
  cent:d=>{d.claims.released.total='628.01'},
  revision:d=>{d.snapshots[0].revision--},
  foreign:d=>{d.snapshots[0].audit.ledger[0].order_id='O-000003'}
};
async function test(c,{model,response,pay=false,single=false,fault,outage,current=false}={}){
  const db=localDB(),key=randomUUID().replaceAll('-','').repeat(2);
  const env={DB:db,OL_PLAN_V16:!!prior&&!current,DEEPSEEK_API_KEY:pay?process.env.DEEPSEEK_API_KEY:'offline',OL_EXPERIMENT_MODEL:model};
  let revision=0;
  const invoke=async(op,data)=>{
    const res=await worker.fetch(new Request('https://fixture.test/api/'+op,{method:data?'POST':'GET',
      headers:{'Content-Type':'application/json','X-Lab-Key':key},
      body:data?JSON.stringify({request_id:randomUUID(),revision,...data}):undefined}),env);
    return {status:res.status,value:await res.json()};
  };
  const mutate=async(op,data)=>{
    const r=await invoke(op,data);assert.equal(r.status,200);revision++;return r.value.order_id;
  };
  try{
    const ids=[null];
    for(const [symbol,quantity,limit_price,items,cancel] of suite.fixtures){
      const order_id=await mutate('submit',{symbol,quantity,limit_price});ids.push(order_id);
      for(const [quantity,price] of items)await mutate('fill',{order_id,quantity,price});
      if(cancel)await mutate('cancel',{order_id});
    }
    const pair={order_id:ids[c.a],compare_order_id:ids[c.b]};
    if(c.prior){
      const seed=await invoke('ask',{...pair,question:c.prior});
      assert.equal(seed.status,200);
      pair.previous_run_id=seed.value.record.run_id;
      if(c.change)await mutate(c.change,{order_id:ids[2],...(c.change==='fill'?{quantity:5,price:'10.00'}:{})});
    }
    const before=(await invoke('state')).value;
    if(fault||single)env.OL_TEAM_LAB=(d,round)=>{
      if(fault&&round===1)faults[fault](d);
      return single?'single':'team';
    };
    ticket={id:c.id,calls:0,model,response,pay,outage};
    const start=performance.now();
    const {status,value}=await invoke('ask',{...pair,question:c.q,live:!!model||!!c.status});
    const ms=Math.round(performance.now()-start);
    const after=(await invoke('state')).value;
    assert.deepEqual(after.ledger,before.ledger);assert.deepEqual(after.account,before.account);
    assert.ok(!ticket.violation,c.id+' protocol or budget stop');
    assert.equal(ticket.calls,model?1:0,c.id+' unexpected request count');
    if(!current&&response?.prompt)assert.equal(ticket.prompt,response.prompt,c.id+' prompt drift');
    const rec=value.record,r=rec?.result;
    if(c.status||status===409){
      assert.ok(!rec&&after.history.length===before.history.length);
      return {id:c.id,status,calls:ticket.calls};
    }
    assert.equal(status,200,c.id+' '+(value.error||status));
    assert.equal(r.metrics.external_calls,ticket.calls);
    const wanted=c.plan.split(' ');
    const misses=c.facts.filter(x=>!r.answer.includes(x)),extra=(c.ban||[]).filter(x=>r.answer.includes(x));
    const refs=c.refs.split(' ').filter(x=>x&&!r.rules.some(y=>y.id===x));
    const snapshots=[r.evidence,...(r.comparison?[r.comparison.evidence]:[])];
    const scope=snapshots.length===(c.b?2:1)&&snapshots.every((s,i)=>s.order.order_id===ids[i?c.b:c.a]&&
      s.revision===revision&&s.cash.consistent&&s.audit.ledger.every(row=>row.order_id===s.order.order_id));
    const context=r.context.inherited===!!c.prior&&r.context.revision_changed===!!c.change;
    const outcome={plan:r.plan,exact:exact(r.plan,wanted),facts:!misses.length&&!extra.length,
      misses,extra,refs,scope,context,rounds:r.collaboration.rounds};
    if(!single)assert.ok(r.collaboration.approved&&[1,2].includes(outcome.rounds));
    else assert.equal(outcome.rounds,0);
    outcome.pass=outcome.exact&&outcome.facts&&!refs.length&&scope&&context&&r.mode===(model?'deepseek':'rules');
    if(outage){
      assert.ok(r.mode==='rules'&&r.reason&&outcome.facts&&scope&&context&&r.collaboration.approved);
      return {outage,mode:r.mode,calls:ticket.calls};
    }
    if(!model)return {id:c.id,...outcome};
    assert.equal(r.model,r.usage.model);
    if(pay)assert.equal(ticket.http,200,'provider response '+String(ticket.http)+'; stopped without retry');
    const {input,output,hit,model:actual}=r.usage;
    assert.ok([input,output,hit].every(n=>Number.isSafeInteger(n)&&n>=0)&&input>0&&output>0&&hit<=input&&output<=120,
      'missing or invalid usage, stop without retry');
    assert.equal(actual,model,'unexpected model');
    const rate=rates.peakUSDPerMillion[model];
    const nano=Math.round((hit*rate.hit+(input-hit)*rate.miss+output*rate.out)*1000);
    if(pay){spent+=nano;assert.ok(spent<=capNano)}
    const raw=r.raw_plan;
    return {id:c.id,model,prompt:ticket.prompt,shared:ticket.shared,raw,rawOK:exact(raw,wanted),fallback:r.mode!=='deepseek',
      usage:{input,output,hit},nano,ms:response?.ms??ms,team:outcome};
  }finally{ticket=null;db.raw.close()}
}
async function main(){
  for(const c of suite.guards){
    const g=await test(c);
    assert.equal(g.status,c.status,c.id);
    report.guards.push(g);
  }
  for(const c of suite.tasks)report.baseline.push(await test(c));
  console.log('rules',report.baseline.filter(x=>x.pass).length,'/12',report.baseline.filter(x=>!x.pass).map(x=>x.id));
  const schedule=[...suite.tasks,...suite.repeat.map(id=>suite.tasks.find(c=>c.id===id))];
  for(const [i,c] of schedule.entries()){
    for(const model of i%2?[...models].reverse():models){
      const response=prior?.rows[report.rows.length]??(mock?{raw:c.plan.split(' '),usage:{input:300,output:12,hit:0}}:null);
      const row=await test(c,{model,response,pay:live});
      row.repeat=i>=suite.tasks.length;
      log('responses',row);
      const once=await test(c,{model,response:row,single:true});
      assert.deepEqual(once.raw,row.raw);
      row.single=once.team;
      const first=report.rows.find(x=>x.id===c.id);
      if(first)assert.equal(row.shared,first.shared);
      report.rows.push(row);
      if(live)console.log(sent,c.id,model,row.rawOK,row.team.pass,row.ms,spent/1e9);
    }
  }
  const d=suite.tasks[0];
  for(const response of report.rows.filter(x=>x.id===d.id&&!x.repeat)){
    const {model}=response;
    for(const fault of Object.keys(faults)){
      const single=await test(d,{model,response,single:true,fault});
      const full=await test(d,{model,response,fault});
      assert.ok(single.team&&!single.team.pass);
      const repaired=fault==='missing'||(!prior&&fault==='cent');
      if(repaired)assert.ok(full.team.rounds===2&&full.team.facts&&full.team.scope&&!full.team.refs.length);
      else assert.equal(full.status,409);
      report.faults.push({model,fault,single:'unchecked',team:repaired?'repaired':'blocked'});
    }
  }
  for(const outage of ['bad','down','timeout'])report.outages.push(await test(d,{model:models[0],outage}));
  report.ended=prior?.ended??new Date().toISOString();
  assert.equal(sent,live?30:0);
  if(prior){
    assert.deepEqual(report,prior);
    await regression();
  }
  if(live)writeFileSync(dir+'/report.json',JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  for(const model of models){
    const rows=report.rows.filter(x=>x.model===model&&!x.repeat);
    console.log(model,rows.filter(x=>x.rawOK).length,rows.filter(x=>x.single.pass).length,rows.filter(x=>x.team.pass).length,
      rows.filter(r=>!r.team.pass).map(x=>[x.id,x.team.plan,x.team.misses,x.team.refs]));
  }
  console.log('PASS',mode,'attempts',sent,'faults',report.faults.length,'guards',report.guards.length,'outages',report.outages.length);
}
// A post-hoc regression on the recorded outputs. Do not relabel this as a new provider trial.
// Previous-turn corrections change some prompts, so log rather than conceal the difference.
async function regression(){
  const rows=[],checks=[];
  for(const c of suite.tasks){
    const rules=await test(c,{current:true});
    const paired=[];
    for(const response of report.rows.filter(r=>!r.repeat&&r.id===c.id)){
      const candidate=await test(c,{current:true,model:response.model,response});
      paired.push({model:response.model,changed:candidate.prompt!==response.prompt,
        plan:candidate.team.plan,pass:candidate.team.pass});
    }
    rows.push({id:c.id,rules:rules.pass,plan:rules.plan,paired});
  }
  // Explicit status requests and generic "成交" still require status. The browser
  // cannot opt into historical routing via request properties.
  const probes=[
    {id:'X1',q:'实际成交均价和订单状态各是什么？',plan:'status fills',facts:['部分成交后撤单','成交均价 9.80']},
    {id:'X2',q:'查成交',plan:'status fills',facts:['部分成交后撤单','支出 392.00']},
    {id:'X3',q:'只看这笔成交均价',plan:'fills',facts:['成交均价 9.80'],ban:['待成交']},
    {id:'X4',q:'那现在呢？',prior:'成交均价和待成交数量是多少？',plan:'status fills',facts:['待成交 0 股','成交均价 9.80']},
    {id:'X5',q:'只查成交均价和税费。',plan:'fills fees',facts:['成交均价 9.80','费用为 0.00'],ban:['订单部分成交']}
  ];
  for(const p of probes){
    const result=await test({a:1,refs:'F2',...p},{current:true});
    checks.push({id:p.id,plan:result.plan,pass:result.pass});
  }
  const current={sha,source:hash(prior),mode:'offline',calls:0,rows,checks};
  assert.equal(sent,0);
  assert.ok(rows.every(x=>x.rules&&x.paired.length===2&&x.paired.every(y=>y.pass)),JSON.stringify(rows.filter(x=>!x.rules||x.paired.some(y=>!y.pass))));
  assert.ok(checks.every(x=>x.pass),JSON.stringify(checks));
  if(saveRegression)writeFileSync(path('reliability-regression'),JSON.stringify(current,null,2)+'\n');
  else assert.deepEqual(current,read('reliability-regression'));
  console.log('Current release: regression 12/12 x 3, five scope probes. Changed input:',
    rows.filter(r=>r.paired.some(p=>p.changed)).map(x=>x.id));
}
const info=console.info;
try{console.info=()=>{};await main()}finally{console.info=info}
