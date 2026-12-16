// Only an ephemeral loopback server backed by in-memory SQLite. No target URL or credentials.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {writeFileSync,mkdirSync} from 'node:fs';
import {randomBytes,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
const smoke=process.argv.includes('--smoke');
const make=(revision,fields)=>({request_id:randomUUID(),revision,...fields});
const visitor=()=>randomBytes(32).toString('hex');
const round=x=>Math.round(x*100)/100;
const p=(sorted,q)=>round(sorted[Math.ceil(sorted.length*q)-1]);
const runAt=new Date().toISOString();
const child=spawn(process.execPath,['local.mjs'],{cwd:new URL('../',import.meta.url),stdio:['ignore','pipe','inherit'],
  env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}});
try{
  const [line]=await once(child.stdout,'data',{signal:AbortSignal.timeout(15000)});
  const host=line.toString().trim().replace('Local: ','');
  assert.match(host,/^http:\/\/127\.0\.0\.1:\d+$/);
  async function api(id,path,body){
    const start=performance.now();
    const response=await fetch(host+'/api/'+path,{method:body?'POST':'GET',
      headers:{'X-Lab-Key':id,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,
      redirect:'error',signal:AbortSignal.timeout(12000)});
    const data=await response.json();
    return {status:response.status,data,ms:performance.now()-start};
  }
  const order=()=>make(0,{symbol:'DEMO',quantity:100,limit_price:'10.00'});
  async function flow(ms,i){
    const id=visitor(),qty=10+i%40;
    const doCall=async(path,data)=>{
      const result=await api(id,path,data);
      ms.push(result.ms);assert.equal(result.status,200);
      return result.data;
    };
    const {order_id}=await doCall('submit',order());
    const fill=make(1,{order_id,quantity:qty,price:'9.80'});
    await doCall('fill',fill);
    assert.equal((await doCall('fill',fill)).replayed,true);
    await doCall('cancel',make(2,{order_id}));
    const q=await doCall('ask',make(3,{order_id,question:'撤单退款和成交支出是多少？',live:false}));
    assert.ok(q.record.result.evidence.cash.consistent);
    assert.equal(q.record.result.metrics.external_calls,0);
    const s=await doCall('state');
    assert.equal(s.orders.length,1);
    assert.equal(s.ledger.length,3);
    assert.equal(s.revision,3);
    assert.equal(s.orders[0].cancel_released,((100-qty)*10).toFixed(2));
    assert.equal(s.orders[0].price_improvement_released,(qty*.2).toFixed(2));
    assert.deepEqual(s.account,{initial:'10000.00',available:((1000000-qty*980)/100).toFixed(2),
      frozen:'0.00',spent:(qty*9.8).toFixed(2)});
  }
  await flow([],0);
  const levels=smoke?[1,8]:[1,8,32,64],visitors=smoke?8:64,rounds=smoke?1:3;
  const report={runAt,node:process.version,backend:'loopback HTTP / Node / SQLite memory',levels:[],rounds,visitors};
  for(let iter=0;iter<rounds;iter++){
    for(const level of [...levels.slice(iter),...levels.slice(0,iter)]){
      const ms=[],start=performance.now();
      let next=0;
      await Promise.all(Array.from({length:level},async()=>{while(next<visitors)await flow(ms,next++)}));
      const elapsed=performance.now()-start;
      ms.sort((a,b)=>a-b);assert.equal(ms.length,visitors*6);
      const row={round:iter+1,concurrency:level,n:ms.length,rps:round(ms.length*1000/elapsed),p50:p(ms,.50),p95:p(ms,.95),p99:p(ms,.99)};
      report.levels.push(row);console.log(JSON.stringify(row));
    }
  }
  const id=visitor(),same=order(),n=12;
  const burst=fields=>Promise.all(Array.from({length:n},fields));
  const submits=await burst(()=>api(id,'submit',same));
  assert.equal(submits.filter(r=>r.status===200&&!r.data.replayed).length,1);
  assert.equal(submits.filter(r=>r.data.replayed).length,n-1);
  const order_id=submits[0].data.order_id;
  const race=await burst((_,i)=>api(id,'fill',make(1,{order_id,quantity:i+1,price:'9.90'})));
  assert.equal(race.filter(r=>r.status===200).length,1);
  assert.equal(race.filter(r=>r.status===409).length,n-1);
  const check=await api(id,'state');assert.equal(check.data.ledger.length,2);
  const repeated=make(2,{order_id,question:'还有多少股？',live:false});
  const answers=await burst(()=>api(id,'ask',repeated));
  assert.ok(answers.every(r=>[200,409].includes(r.status)));
  assert.equal(answers.filter(r=>r.status===200&&!r.data.replayed).length,1);
  assert.equal((await api(id,'state')).data.history.length,1);
  report.races={parallel:n,submitted:1,replayed:n-1,fills:1,conflicts:n-1,records:1};
  console.log('PASS concurrent duplicate submit, revision contention, single persisted answer');
  mkdirSync('artifacts',{recursive:true});
  writeFileSync('artifacts/'+(smoke?'smoke':'load')+'.json',JSON.stringify(report,null,2)+'\n');
}finally{
  if(child.exitCode===null){const ended=once(child,'exit');child.kill();await ended}
}
