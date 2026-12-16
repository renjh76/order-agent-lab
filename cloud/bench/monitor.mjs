import assert from 'node:assert/strict';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'mock-only'};
const a='a'.repeat(64),b='b'.repeat(64);
const prepare=db.prepare;
const req=(revision,data)=>({revision,request_id:crypto.randomUUID(),...data});
async function call(op,data,id=a,status=200){
  const r=await worker.fetch(new Request('https://local.test/api/'+op,{method:data?'POST':'GET',
    headers:{'x-lab-key':id,'content-type':'application/json'},body:data?JSON.stringify(data):undefined}),env);
  assert.equal(r.status,status);return r.json();
}
for(const [url,type,marker] of [['/ops','text/html','运行监控'],['/ops.css','text/css','.numbers4'],['/ops.js','text/javascript','const BENCH=']]){
  const r=await worker.fetch(new Request('https://local.test'+url),env);
  assert.equal(r.status,200);assert.ok(r.headers.get('content-type').startsWith(type));
  assert.ok((await r.text()).includes(marker));
}
let calls=0;
globalThis.fetch=async()=>{
  calls++;
  if(calls===2)return new Response('',{status:503});
  const usage={prompt_tokens:310,prompt_cache_hit_tokens:100,completion_tokens:10,total_tokens:320};
  return Response.json({choices:[{message:{content:'{"sections":["status"]}'}}],usage});
};
await call('metrics',null,'',401);
const order=req(0,{quantity:100,limit_price:'10.00',symbol:'RND'});
const {order_id}=await call('submit',order);
await call('submit',order);
const ask=()=>req(1,{live:true,order_id,question:'核对这笔的交易费'});
const orig=ask();
await call('ask',orig);
await call('ask',orig);
await call('ask',ask());
await call('ask',{...ask(),question:'两单一共花了多少钱？'},a,422);
await call('fill',req(0,{order_id,quantity:5,price:'9.20'}),a,409);
assert.equal(calls,2);
const m=await call('metrics');
assert.equal(m.records.length,7);
assert.equal(m.records.filter(x=>x.replay).length,2);
assert.equal(m.records.filter(x=>x.external).length,2);
assert.ok(m.records.every(x=>x.ms>=0));
assert.equal(m.records[0].reason,'conflict');
assert.equal(m.records[1].reason,'clarify');
assert.ok(m.records[2].fallback&&m.records[2].reason.startsWith('provider_503'));
assert.equal(m.records[2].usage,null);
assert.equal(m.records[3].usage,null);
assert.equal(m.records[4].usage.nano,75600);
assert.ok(m.records[4].adjusted);
assert.equal((await call('metrics',null,b)).records.length,0);
const serialized=JSON.stringify(m)+JSON.stringify(db.raw.prepare('SELECT event FROM observations').all());
for(const forbidden of [orig.question,orig.request_id,order_id,a,'RND','mock-only','10.00'])assert.ok(!serialized.includes(forbidden));
db.prepare=s=>{if(s.includes('INSERT INTO observations'))throw Error('metric storage unavailable');return prepare(s)};
const paid=await call('fill',req(1,{order_id,quantity:5,price:'9.20'}));
assert.equal(paid.state.account.spent,'46.00');
db.prepare=prepare;
db.raw.exec('UPDATE observations SET at=at-86400001');
assert.equal((await call('metrics')).records.length,0);
db.raw.exec('WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<123) INSERT INTO observations(lab,at,event) SELECT src.lab,src.at+86400001,src.event FROM (SELECT * FROM observations LIMIT 1) src,n');
const truncated=await call('metrics');
assert.ok(truncated.truncated&&truncated.records.length===120);
await call('reset',req(2,{}));assert.equal((await call('metrics')).records.length,0);
assert.equal(db.raw.prepare('SELECT count(*) n FROM observations').get().n,0);
db.raw.close();
console.log('PASS usage, failures, idempotency, privacy, truncation, retention, reset, write isolation');
