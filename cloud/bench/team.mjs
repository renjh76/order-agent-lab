// Offline task and fault comparison. The baseline is an unmodified, previously built v1.5 Worker.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
const url=file=>new URL(file,import.meta.url);
const suite=JSON.parse(readFileSync(url('team-cases.json'),'utf8'));
const sha=createHash('sha256').update(JSON.stringify(suite)).digest('hex');
assert.equal(sha,'8e36883c7ce3bf851b35f8078ef87f12e4c0cfcc99b8eac60cf82b8125c5ba57');
const measure=process.argv.includes('--measure'),inspect=process.argv.includes('--inspect');
const baseline=measure?(await import('../artifacts/worker-v15.mjs')).default:null;
const arms=measure?['original','single','team']:['single','team'];
let calls=0;
globalThis.fetch=async()=>{
  calls++;
  return Response.json({choices:[{message:{content:'{"sections":["fills"]}'}}],
    usage:{prompt_tokens:210,completion_tokens:10,total_tokens:220,prompt_cache_hit_tokens:0}});
};
const faults={
  missingRule:d=>{d.refs.splice(d.refs.findIndex(x=>x.id==='C2'),1)},
  missingFact:d=>{delete d.claims.average},
  persistent:d=>{delete d.claims.released},
  badTotal:d=>{d.claims.released.total='628.01'},
  badPrice:d=>{d.claims.average.price='10.40'},
  stale:d=>{d.snapshots[0].revision--},
  wrongOrder:d=>{d.snapshots[0].audit.ledger[0].order_id='O-000003'},
  wrongSource:d=>{d.refs[0].text='invalid'},
  wrongLeader:d=>{d.summary.leaders.spent.order_id='O-000002'}
};
async function setup(arm){
  const app=arm==='original'?baseline:worker;
  const db=localDB(),env={DB:db},key=randomUUID().replaceAll('-','').repeat(2);
  let fault=null,revision=0;
  if(arm==='single')env.OL_TEAM_LAB=()=> 'single';
  const invoke=async(path,data)=>{
    const req=new Request('https://fixture.test/api/'+path,{method:data?'POST':'GET',
      headers:{'Content-Type':'application/json','X-Lab-Key':key},body:data?JSON.stringify(data):undefined});
    const start=performance.now(),res=await app.fetch(req,env),value=await res.json();
    return {status:res.status,value,ms:performance.now()-start};
  };
  const version=(await invoke('ready')).value.version;
  assert.equal(version,arm==='original'?'1.5.0':'1.14.0');
  const mutate=async(op,payload)=>{
    const res=await invoke(op,{request_id:randomUUID(),revision,...payload});
    assert.equal(res.status,200);
    revision++;return res.value;
  };
  const ids=[null];
  for(const [symbol,quantity,limit_price,items,cancel] of suite.fixtures){
    const {order_id}=await mutate('submit',{symbol,quantity,limit_price});ids.push(order_id);
    for(const [quantity,price] of items)await mutate('fill',{order_id,quantity,price});
    if(cancel)await mutate('cancel',{order_id});
  }
  const ask=(a,b,question,extra={})=>invoke('ask',{revision,request_id:randomUUID(),order_id:ids[a],
    compare_order_id:ids[b]||undefined,question,...extra});
  const state=async()=>(await invoke('state')).value;
  const inject=name=>{
    fault=name;
    if(!fault&&arm==='team'){delete env.OL_TEAM_LAB;return}
    env.OL_TEAM_LAB=(draft,round)=>{
      if(fault&&(round===1||fault==='persistent'))faults[fault](draft);
      return arm==='single'?'single':'team';
    };
  };
  return {ask,ids,env,state,inject,mutate,close:()=>db.raw.close()};
}
function matches(answer,needle){
  let i=answer.indexOf(needle);
  while(i>=0){
    if(!/^\d/.test(needle)||(!/\d/.test(answer[i-1]||'')&&!/\d/.test(answer[i+needle.length]||'')))return true;
    i=answer.indexOf(needle,i+1);
  }
  return false;
}
// A fill price can coincide with the weighted mean. A number without the right label is not an answer.
function coversQuestion(id,answer){
  const avg={R05:'10.20',R08:'2.45',A01:'9.80',A02:'10.20',A03:'9.35',A04:'1.01',A06:'11.00',A07:'10.01',A08:'9.80'};
  const total={R01:'628.00',R02:'608.00',R03:'610.52',R04:'22.52',R05:'628.00',R06:'628.00',R07:'608.00',R08:'2.53'};
  const valueAfter=(re,amount)=>!amount||[...answer.matchAll(re)].some(m=>m[1]===amount);
  return valueAfter(/(?:均价|平均每股|平均成交价)[^\d\n]{0,8}(\d+\.\d+)/g,avg[id])&&
    valueAfter(/(?:合计释放|累计解冻|总共释放|(?<!价差)释放合计|解冻合计|释放总额|已释放)[^\d\n]{0,8}(\d+\.\d+)/g,total[id]);
}
async function normal(arm){
  const x=await setup(arm),rows=[];
  try{
    const before=await x.state();
    for(const [id,a,b,q,expected,exclude=[]] of suite.cases){
      const {status,value,ms}=await x.ask(a,b,q);
      const record=value.record,r=record?.result,answer=r?.answer||'';
      const pass=typeof expected==='number'?status===expected&&!r:
        Boolean(status===200&&record.order_id===x.ids[a]&&(record.compare_order_id||null)===x.ids[b]&&
          r.evidence.cash.consistent&&(!b||r.comparison?.evidence.cash.consistent)&&
          r.metrics.external_calls===0&&expected.every(n=>matches(answer,n))&&!exclude.some(n=>matches(answer,n)));
      if(r&&arm==='team'){
        assert.ok(r.collaboration.approved&&[1,2].includes(r.collaboration.rounds));
        assert.ok(r.collaboration.handoffs.every(h=>['supervisor','planner','retrieval','ledger','critic'].includes(h.agent)));
      }
      if(!pass&&inspect)console.log(arm,id,status,answer.slice(0,200)||value.error);
      rows.push({id,raw:pass,pass:pass&&coversQuestion(id,answer),status,ms,calls:r?.metrics.external_calls||0,tokens:r?.metrics.tokens||0,extra:r?.collaboration?.rounds===2});
    }
    const after=await x.state();assert.deepEqual(after.ledger,before.ledger);assert.deepEqual(after.account,before.account);
    return rows;
  }finally{x.close()}
}
async function faulty(arm){
  const x=await setup(arm),out=[];
  try{
    const before=await x.state();
    for(const key of Object.keys(faults)){
      x.inject(key);
      const {status,value}=await x.ask(1,2,suite.cases[4][3]);
      const r=value.record?.result;
      const repaired=['missingRule','missingFact','badTotal','badPrice'].includes(key);
      const approved=r?.collaboration?.approved;
      const correct=repaired?status===200&&approved&&r.collaboration.rounds===2&&r.derived.average.price==='10.20'&&
        r.derived.released.total==='628.00'&&r.rules.some(t=>t.id==='C2'):status===409&&!r;
      if(arm==='team')assert.ok(correct,key+' '+status);
      else assert.equal(status,200);
      out.push({key,status,action:status===409?'stop':approved?'repair':'unchecked'});
    }
    const after=await x.state();assert.deepEqual(after.ledger,before.ledger);
    if(arm==='team')assert.equal(after.history.length,4);
    if(arm==='team')assert.equal(out.filter(x=>x.action==='repair').length,after.history.length);
    return out;
  }finally{x.close()}
}
async function contract(){
  const x=await setup('team');
  try{
    x.env.DEEPSEEK_API_KEY='fixture-only';
    const start=calls,request_id=randomUUID();
    x.inject('missingFact');
    const paid=()=>x.ask(1,2,suite.cases[4][3],{live:true,request_id});
    const {value}=await paid(),r=value.record.result;
    assert.equal(r.collaboration.rounds,2);
    assert.ok(r.answer.includes('两笔模拟代码不同'));
    assert.equal(r.metrics.external_calls,1);
    assert.equal((await paid()).value.replayed,true);
    assert.equal(calls-start,1);
    x.inject(null);
    const open=await x.ask(2,0,'这笔订单的成交均价和累计解冻金额是多少？');
    assert.equal(open.value.record.result.derived.released.total,'20.00');
    await x.mutate('fill',{order_id:x.ids[2],quantity:5,price:'10.00'});
    const now=await x.ask(2,0,'那现在呢？',{previous_run_id:open.value.record.run_id});
    assert.equal(now.value.record.result.derived.average.price,'10.80');
    assert.equal(now.value.record.result.derived.released.total,'30.00');
    assert.ok(now.value.record.result.context.revision_changed);
    const single=await x.ask(5,0,'这单成交均价多少？');
    assert.deepEqual(single.value.record.result.derived.average,{spent:'2.01',quantity:2,price:'1.01'});
    const empty=await x.ask(3,0,'成交均价怎么算？');
    assert.equal(empty.value.record.result.derived.average.price,null);
    const ext=await x.ask(1,2,'对比两单的合计释放和成交均价',{OL_SINGLE_PASS:true,OL_TEAM_LAB:'single',fault:'wrongOrder'});
    assert.ok(ext.value.record.result.collaboration.approved);
    if(process.argv.includes('--export')){
      const out=process.argv[process.argv.indexOf('--export')+1];
      writeFileSync(out,JSON.stringify(ext.value.record));
      writeFileSync(out+'.single',JSON.stringify(single.value.record));
      writeFileSync(out+'.empty',JSON.stringify(empty.value.record));
    }
    assert.equal(calls-start,1);
  }finally{x.close()}
}
const rounds=measure?5:1;
const runs=Object.fromEntries(arms.map(a=>[a,[]]));
const originalInfo=console.info;
try{
  console.info=()=>{};
  if(measure)for(const a of arms)await normal(a);
  for(let i=0;i<rounds;i++){
    for(const a of [...arms.slice(i%arms.length),...arms.slice(0,i%arms.length)])runs[a].push(...await normal(a));
  }
  assert.equal(calls,0);
  const summary=arms.map(arm=>{
    const r=runs[arm],times=r.map(x=>x.ms).toSorted((a,b)=>a-b);
    const pct=p=>Number(times[Math.ceil(times.length*p)-1].toFixed(3));
    const failed=[...new Set(r.filter(x=>!x.pass).map(x=>x.id))];
    const raw=suite.cases.length-new Set(r.filter(x=>!x.raw).map(x=>x.id)).size;
    return {arm,passed:suite.cases.length-failed.length,raw,failed,p50:pct(.50),p95:pct(.95),
      calls:r.reduce((s,x)=>s+x.calls,0),tokens:r.reduce((s,x)=>s+x.tokens,0),repairs:[...new Set(r.filter(x=>x.extra).map(x=>x.id))]};
  });
  console.log('Local Worker',JSON.stringify(summary));
  const single=await faulty('single'),team=await faulty('team');
  assert.equal(calls,0);
  await contract();
  const report={sha,version:'1.14.0',node:process.version,measuredAt:new Date().toISOString(),rounds,summary,single,team};
  assert.ok(summary.filter(x=>x.arm!=='original').every(x=>x.passed===24));
  assert.ok(summary.every(x=>x.calls===0&&x.tokens===0));
  if(measure)writeFileSync(url('team-results.json'),JSON.stringify(report,null,2)+'\n');
  else{
    const old=JSON.parse(readFileSync(url('team-results.json'),'utf8'));
    assert.equal(sha,old.sha);assert.deepEqual(single,old.single);// v1.14 allows one independently verified rebuild of a disputed derived number.
    assert.deepEqual(team,old.team.map(x=>['badTotal','badPrice'].includes(x.key)?{...x,status:200,action:'repair'}:x));
    const stable=({p50,p95,...s})=>s;
    assert.deepEqual(summary.map(stable),old.summary.slice(1).map(stable));
  }
  console.log('PASS team comparison, bounded repair, hard stops, follow-up, idempotency, mock-only API');
}finally{console.info=originalInfo}
