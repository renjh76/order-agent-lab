// In-memory SQLite and a synthetic clock. There is no connection to a provider.
import {readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';
import {agentHealth} from '../src/health.js';

const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'mock-provider'};
const realNow=Date.now,realFetch=globalThis.fetch,info=console.info;
let tick=Date.UTC(2026,11,16,6,30),calls=0,behavior='valid',owner='a'.repeat(64);
const logs=[],traceIds=new Set();
const ask=(extra={})=>({revision:1,request_id:randomUUID(),question:'这笔委托最多肯为每一股出几块钱？',order_id:'O-000001',live:true,routing:'auto',...extra});
const request=async(op,body,status=200)=>{
  tick+=17000;
  const res=await worker.fetch(new Request('https://fixture.test/api/'+op,{method:body?'POST':'GET',
    headers:{'X-Lab-Key':owner,'Content-Type':'application/json'},body:body&&JSON.stringify(body)}),env);
  assert.equal(res.status,status,op);
  const data=await res.json(),trace=res.headers.get('X-OrderLab-Trace');
  if(op==='ask'){
    assert.match(trace,/^[0-9a-f-]{36}$/);assert.ok(!traceIds.has(trace));traceIds.add(trace);
    assert.equal(logs.at(-1).trace_id,trace);
    if(data.record&&!data.replayed)assert.equal(data.record.result.trace_id,trace);
  }
  return data;
};
const cli=items=>spawnSync(process.execPath,['bench/agent-health.mjs','--check'],
  {input:items.map(x=>JSON.stringify(x)).join('\n'),encoding:'utf8'});
try{
  Date.now=()=>tick++;
  console.info=msg=>logs.push(JSON.parse(msg));
  globalThis.fetch=async(url,init)=>{
    calls++;
    const {model}=JSON.parse(init.body);
    if(behavior==='timeout'){tick+=15000;throw new DOMException('timeout','AbortError')}
    if(behavior==='unavailable'){tick+=191;return new Response('internal mock-provider',{status:503})}
    tick+=behavior==='slow'?5200:335;
    const sections=behavior==='invalid'?['not-an-item']:['price'];
    return Response.json({model,choices:[{message:{content:JSON.stringify({sections})}}],
      usage:{prompt_tokens:200,prompt_cache_hit_tokens:0,prompt_cache_miss_tokens:200,completion_tokens:10,total_tokens:210}});
  };
  const empty=(await request('metrics')).agent;
  assert.equal(empty.p95,null);assert.equal(empty.calls,0);assert.deepEqual(empty.alerts,[]);
  const q=ask();
  await request('submit',{revision:0,request_id:randomUUID(),symbol:'TMP',quantity:10,limit_price:'12.00'});
  const base=await request('state');
  await request('ask',ask({question:'两单一共花了多少钱？'}),422);
  const first=await request('ask',q);
  const duplicate=await request('ask',q);
  assert.ok(duplicate.replayed);assert.equal(duplicate.record.result.trace_id,first.record.result.trace_id);
  assert.equal(logs.at(-1).outcome,'replay');assert.equal(calls,1);
  await request('ask',ask({question:'单看这笔订单的手续费。'}));
  assert.equal(logs.at(-1).actual,'rules');
  const clean=cli(logs.slice(0,4));
  assert.equal(clean.status,0,clean.stderr);
  env.OL_TEAM_LAB=draft=>{draft.snapshots[0].cash.consistent=false};
  await request('ask',ask({live:false}),409);
  delete env.OL_TEAM_LAB;
  const failure=logs.at(-1);
  assert.equal(failure.outcome,'error');assert.equal(failure.approved,false);
  assert.equal(failure.spans.at(-1).name,'critic');assert.equal(failure.spans.at(-1).state,'error');
  behavior='slow';
  await request('ask',ask());
  assert.equal(logs.at(-1).provider,'ok');
  behavior='invalid';
  await request('ask',ask());
  assert.equal(logs.at(-1).provider_reason,'evidence');assert.ok(logs.at(-1).usage.nano>0);
  behavior='unavailable';
  await request('ask',ask());
  assert.match(logs.at(-1).provider_reason,/^provider_503/);
  behavior='timeout';
  await request('ask',ask({question:'这笔订单里多少钱暂时动不了？另外平台收服务费吗？',routing:'adaptive'}));
  assert.equal(logs.at(-1).route.selected,'deepseek-v4-pro');
  assert.equal(logs.at(-1).provider_reason,'timeout');assert.equal(logs.at(-1).actual,'rules');
  assert.equal(logs.at(-1).http,200);assert.equal(logs.at(-1).outcome,'degraded');
  assert.ok(logs.at(-1).spans.find(s=>s.name==='provider').ms>=15000);
  assert.equal(logs.at(-1).usage,null);
  await request('ask',ask());
  assert.equal(logs.at(-1).provider_reason,'quota');assert.equal(logs.at(-1).external,0);
  assert.equal(calls,5);
  const snapshot=await request('metrics'),rows=snapshot.records.filter(r=>r.op==='ask'),h=snapshot.agent;
  assert.deepEqual(h,agentHealth(rows));
  assert.deepEqual(rows.map(r=>r.trace_id),logs.map(r=>r.trace_id).reverse());
  assert.ok(rows.every(r=>r.ms===r.spans.reduce((total,s)=>total+s.ms,0)&&r.spans.every(s=>s.ms>=0)));
  assert.deepEqual([h.requests,h.completed,h.approved,h.calls,h.valid,h.fallback,h.replayed,h.blocked,h.failed,h.unknown,h.tokens],
    [10,7,7,5,2,4,1,1,1,2,630]);
  assert.equal(h.nano,216000);
  assert.deepEqual(h.alerts.map(x=>x.n),[1,3,1,2,2]);
  assert.ok(h.p95>=h.provider_p95&&h.provider_p95>=15000);
  assert.equal(h.paths.reduce((s,x)=>s+x.n,0),h.requests);
  assert.equal(h.legacy,0);
  assert.equal(agentHealth([...rows,{op:'ask'}]).legacy,1);
  assert.equal(agentHealth([{...rows[0],ms:4999}]).alerts.some(a=>a.code==='slow'),false);
  assert.equal(agentHealth([{...rows[0],ms:5000}]).alerts.some(a=>a.code==='slow'),true);
  const all=JSON.stringify([snapshot,logs]);
  for(const secret of [owner,q.question,q.request_id,'O-000001','mock-provider','TMP','12.00'])assert.ok(!all.includes(secret));
  const result=cli([...logs,logs[0],{bad:owner}]);
  assert.equal(result.status,1);assert.ok(!result.stdout.includes(owner));
  assert.equal(JSON.parse(result.stdout).duplicates,1);assert.equal(JSON.parse(result.stdout).skipped,1);
  assert.deepEqual(JSON.parse(result.stdout).summary.paths.map(x=>x.path).sort(),h.paths.map(x=>x.path).sort());
  assert.equal(cli([]).status,2);
  assert.deepEqual((await request('state')).ledger,base.ledger);
  assert.equal((await request('metrics')).records.length,snapshot.records.length);
  owner='b'.repeat(64);assert.equal((await request('metrics')).records.length,0);
  owner='a'.repeat(64);
  await request('reset',{revision:1,request_id:randomUUID()});
  assert.equal((await request('metrics')).agent.requests,0);
  // Do not publish request IDs. Give each demo row a deterministic, visibly synthetic label.
  const demo={version:snapshot.version,now:snapshot.now,source:'synthetic',rates_as_of:snapshot.rates_as_of,
    records:rows.map((r,i)=>({...r,trace_id:'demo-'+String(rows.length-i).padStart(2,'0')}))};
  const file=new URL('trace-demo.json',import.meta.url);
  if(process.argv[2]==='--fixture')writeFileSync(file,JSON.stringify(demo,null,2)+'\n');
  else assert.deepEqual(demo,JSON.parse(readFileSync(file,'utf8')));
  console.log('PASS 10 synthetic ask traces, 5 stub responses, 0 network calls, fallback, review, clock, privacy, CLI, reset');
}finally{Date.now=realNow;globalThis.fetch=realFetch;console.info=info;db.raw.close()}
