// Node + actual Worker. GET /queue never drives execution. No remote credentials.
import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';
const rows=[],audits=[],clock=Date.now,info=console.info,send=globalThis.fetch;
const sample='两笔订单的初始冻结怎么分解？再算一下成交均价。';
let external=0,offset=0;
function latch(){
  let release;
  const waiting=new Promise(resolve=>release=resolve);
  return {waiting,release};
}
async function scenario(group,id,label,fn){
  const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'fake-do-not-send'};
  let revision=0,owner='c'.repeat(64),work=[];
  const runtime={waitUntil:p=>work.push(p)};
  async function flush(){
    while(work.length)await Promise.all(work.splice(0));
  }
  async function request(path,body,status=200,key=owner,rt=runtime){
    const res=await worker.fetch(new Request('https://order.invalid/api/'+path,{method:body?'POST':'GET',
      headers:{'Content-Type':'application/json','X-Lab-Key':key},body:body?JSON.stringify(body):undefined}),env,rt);
    const data=await res.json();
    if(status)assert.equal(res.status,status,id+' '+path+' '+(data.error||''));
    return {...data,http:res.status};
  }
  const body=(action,args={})=>({action,revision,request_id:randomUUID(),...args});
  async function change(path,args){
    const r=await request(path,{...args,revision,request_id:randomUUID()});
    revision++;return r.order_id;
  }
  try{
    const a=await change('submit',{symbol:'DEMO',quantity:100,limit_price:'10.00'});
    await change('fill',{order_id:a,quantity:40,price:'9.80'});await change('cancel',{order_id:a});
    const b=await change('submit',{symbol:'BETA',quantity:50,limit_price:'12.00'});
    await change('fill',{order_id:b,quantity:20,price:'11.00'});
    const input={order_id:a,compare_order_id:b,question:sample};
    const post=(action,args,status=200)=>request('queue',body(action,args),status);
    const enqueue=(items=[input],status=202)=>post('enqueue',{items},status);
    const list=async()=> (await request('queue')).jobs;
    const action=(name,j,status)=>post(name,{run:j.run,control:j.control},status);
    const result=async run=>(await request('queue?run='+run)).record;
    function hold(seq=2){
      const enter=latch(),leave=latch();
      env.OL_QUEUE_LAB=async(run,n,final)=>{
        if(seq==='review'?final:n===seq){
          delete env.OL_QUEUE_LAB;enter.release(run);await leave.waiting;
        }
      };
      return {entered:enter.waiting,release:leave.release};
    }
    const baseline=await request('state');await flush();
    const expected=await fn({env,db,request,flush,body,change,post,input,enqueue,list,action,result,hold,a,b,runtime});
    await flush();
    const jobs=await list(),state=await request('state');await flush();
    assert.equal(state.history.length,expected,id);
    assert.equal(new Set(state.history.map(r=>r.run_id)).size,expected);
    if(revision===baseline.revision&&id!=='reset')for(const k of ['account','orders','ledger','fills'])assert.deepEqual(state[k],baseline[k]);
    for(const record of state.history){
      assert.ok(record.result.collaboration.approved);
      assert.equal(record.result.workflow.run,record.run_id);
      assert.equal(record.result.queue.checkpoints,record.result.workflow.seq);
      assert.equal(record.result.metrics.external_calls,0);
      assert.equal(record.result.queue.elapsed_ms,record.result.workflow.elapsed_ms);
      assert.equal((await result(record.run_id)).result.trace_id,record.result.trace_id);
      audits.push(record);
    }
    const feed=(await request('metrics')).records;
    assert.doesNotMatch(JSON.stringify(feed),/O-000|初始冻结|question|lease|digest|612\.00|ticket|payload/);
    assert.equal(db.raw.prepare('SELECT count(*) n FROM credits').get().n,0);
    const total=k=>jobs.reduce((sum,j)=>sum+j[k],0);
    rows.push({id,group,label,answers:expected,retries:total('retries'),takeovers:total('takeovers'),states:jobs.map(j=>j.phase).sort()});
  }finally{db.raw.close()}
}
try{
  console.info=()=>{};Date.now=()=>clock()+offset;globalThis.fetch=async()=>{external++;throw Error('network disabled')};
  await scenario('schedule','closed','提交后关闭页面',async({enqueue,flush,db,result})=>{
    const submitted=await enqueue();assert.equal(submitted.jobs[0].phase,'queued');
    await flush(); // No GET or second client request until the DB already contains the answer.
    assert.equal(db.raw.prepare("SELECT phase FROM jobs").get().phase,'completed');
    const record=await result(submitted.runs[0]);assert.equal(record.result.derived.average.price,'10.20');
    assert.equal(record.result.workflow.completed,14);return 1;
  });
  await scenario('schedule','priority','三项任务优先级与双槽并发',async({env,enqueue,flush,input,list,post})=>{
    const gate=latch(),full=latch(),seen=[];
    env.OL_QUEUE_LAB=async(run,n)=>{if(n===2){seen.push(run);if(seen.length===2)full.release();await gate.waiting}};
    const {runs}=await enqueue([input,{...input,question:'成交均价是多少？'},{...input,priority:1,question:'合计释放多少？'}]);
    await full.waiting;
    assert.deepEqual(new Set(seen),new Set([runs[2],runs[0]]));
    await post('wake');const jobs=await list();
    assert.equal(jobs.filter(j=>j.phase==='running').length,2);
    assert.equal(jobs.find(j=>j.run===runs[1]).phase,'queued');
    gate.release();await flush();assert.equal(seen.length,3);return 3;
  });
  await scenario('schedule','capacity','队列满时整批拒绝',async({env,input,enqueue,list,flush})=>{
    const gate=latch();env.OL_QUEUE_LAB=()=>gate.waiting;
    await enqueue([input,input,input]);await enqueue([input,input],409);assert.equal((await list()).length,3);
    await enqueue();await enqueue([input],409);assert.equal((await list()).length,4);
    gate.release();await flush();return 4;
  });
  await scenario('schedule','dedup','重复提交与请求号冲突',async({request,body,input,flush})=>{
    const payload=body('enqueue',{items:[input]});
    const [one,two]=await Promise.all([request('queue',payload,202),request('queue',payload,202)]);
    assert.deepEqual(one.runs,two.runs);await flush();
    assert.ok((await request('queue',payload,202)).replayed);
    await request('queue',{...payload,items:[{...input,priority:1}]},409);return 1;
  });
  await scenario('control','pause','暂停与继续保留检查点',async({hold,enqueue,flush,list,action})=>{
    const gate=hold(4);await enqueue();await gate.entered;
    const [prior]=await list();assert.equal(prior.seq,3);await action('pause',prior);
    gate.release();await flush();const [paused]=await list();assert.equal(paused.phase,'paused');assert.equal(paused.seq,3);
    await action('resume',prior,409);await action('resume',paused);await flush();
    assert.equal((await list())[0].seq,6);return 1;
  });
  await scenario('control','cancel','提交答案前取消任务',async({hold,enqueue,list,flush,action})=>{
    const gate=hold('review');await enqueue();await gate.entered;
    const [j]=await list();await action('cancel',j);gate.release();await flush();
    assert.equal((await list())[0].phase,'cancelled');await action('resume',j,409);return 0;
  });
  await scenario('control','stale','成交变化后确认重规划',async({hold,b,change,enqueue,list,flush,action,result})=>{
    const gate=hold('review');await enqueue();await gate.entered;
    await change('fill',{order_id:b,quantity:5,price:'10.00'});gate.release();await flush();
    const [stale]=await list();assert.equal(stale.phase,'stale');await action('resume',stale,409);
    await action('rebase',stale);await flush();
    const rec=await result(stale.run);assert.equal(rec.result.workflow.retained,3);
    assert.equal(rec.result.derived.average.price,'10.18');return 1;
  });
  await scenario('control','reset','重置后迟到结果不可写入',async({hold,enqueue,request,flush,list})=>{
    const gate=hold('review');await enqueue();await gate.entered;
    await request('reset',{request_id:randomUUID()});gate.release();await flush();
    assert.equal((await list()).length,0);return 0;
  });
  await scenario('recovery','takeover','租约到期后接管，旧进程晚到',async({enqueue,hold,post,db,flush,list,request})=>{
    const gate=hold(4);await enqueue();await gate.entered;
    const [j]=await list();assert.equal(j.seq,3);offset+=9000;
    const work=[];await request('state',null,200,undefined,{waitUntil:p=>work.push(p)});
    while(work.length)await Promise.all(work.splice(0));
    assert.equal(db.raw.prepare('SELECT count(*) n FROM requests').get().n,1);
    gate.release();await flush();const [saved]=await list();
    assert.equal(saved.takeovers,1);assert.equal(saved.seq,6);return 1;
  });
  await scenario('recovery','retry','暂时性存储故障后退避重试',async({env,enqueue,flush,list})=>{
    let fail=true;env.OL_QUEUE_LAB=(_,n)=>{if(n===4&&fail){fail=false;throw Error('SQLITE_BUSY')}};
    await enqueue();await flush();const [j]=await list();assert.equal(j.retries,1);assert.equal(j.seq,6);return 1;
  });
  await scenario('recovery','exhaust','连续失败达到重试上限',async({env,enqueue,flush,list})=>{
    env.OL_QUEUE_LAB=()=>{throw Error('D1_ERROR: overloaded')};
    await enqueue();await flush();const [j]=await list();assert.equal(j.retries,2);assert.equal(j.cause,'retries');return 0;
  });
  await scenario('recovery','timeout','超出任务时限停止提交',async({hold,enqueue,flush,list})=>{
    const gate=hold('review');await enqueue();await gate.entered;offset+=120001;gate.release();await flush();
    assert.equal((await list())[0].phase,'timeout');return 0;
  });
  await scenario('recovery','rollback','终态与历史记录事务回滚',async({db,enqueue,flush,list})=>{
    db.raw.exec("CREATE TEMP TRIGGER reject_history BEFORE INSERT ON requests BEGIN SELECT RAISE(ABORT,'controlled failure'); END;");
    await enqueue();await flush();const [j]=await list();assert.equal(j.phase,'failed');assert.equal(j.seq,5);return 0;
  });
  await scenario('safety','scope','跨账户不可查结果或取消',async({request,body,enqueue,flush,list})=>{
    await enqueue();await flush();const [j]=await list(),key='e'.repeat(64);
    assert.equal((await request('queue',null,200,key)).jobs.length,0);
    await request('queue?run='+j.run,null,404,key);
    await request('queue',body('cancel',{run:j.run,control:0}),409,key);return 1;
  });
  await scenario('safety','reject','拒绝付费参数与伪造结果',async({input,enqueue,post,list})=>{
    await enqueue([input,{...input,live:true}],400);await enqueue([{...input,outputs:{}}],400);
    await post('enqueue',{items:[input],lease:'x'},400);
    await enqueue([{...input,priority:2}],400);assert.equal((await list()).length,0);return 0;
  });
  await scenario('safety','runtime','无后台运行能力时明确拒绝',async({input,request,body,list})=>{
    await request('queue',body('enqueue',{items:[input]}),503,undefined,{});assert.equal((await list()).length,0);return 0;
  });
  await scenario('safety','checksum','排队进度损坏时拒绝执行',async({hold,enqueue,flush,list,action,db})=>{
    const gate=hold();await enqueue();await gate.entered;await action('pause',(await list())[0]);gate.release();await flush();
    db.raw.exec("UPDATE jobs SET payload='{}'");
    const [j]=await list();assert.equal(j.phase,'corrupt');await action('resume',j,409);return 0;
  });
  await scenario('recovery','sweep','独立调度接管已失联的执行器',async({env,db,hold,enqueue,flush})=>{
    const gate=hold(3);await enqueue();await gate.entered;
    offset+=9000;
    await worker.scheduled({}, {DB:db});
    assert.equal(db.raw.prepare("SELECT count(*) n FROM requests").get().n,1);
    gate.release();await flush();
    const j=db.raw.prepare("SELECT phase,takeovers FROM jobs").get();
    assert.equal(j.phase,'completed');assert.equal(j.takeovers,1);return 1;
  });
  await scenario('recovery','fence','连续丢失租约后停止接管',async({db,hold,enqueue,flush,list})=>{
    const gate=hold();await enqueue();await gate.entered;
    db.raw.exec("UPDATE jobs SET takeovers=2");
    offset+=9000;await worker.scheduled({}, {DB:db});gate.release();await flush();
    const [j]=await list();assert.equal(j.phase,'failed');assert.equal(j.cause,'takeovers');return 0;
  });
  await scenario('safety','history','问答历史已满时保护旧记录',async({db,enqueue,input,list})=>{
    const lab=db.raw.prepare("SELECT id FROM labs").get().id;
    const insert=db.raw.prepare("INSERT INTO requests(lab,rid,digest,created) VALUES(?,?,?,?)");
    for(let i=0;i<60;i++)insert.run(lab,randomUUID(),'test',Date.now());
    await enqueue([input],409);assert.equal((await list()).length,0);
    assert.equal(db.raw.prepare("SELECT count(*) n FROM requests").get().n,60);return 0;
  });
  assert.equal(external,0);
  const report={version:'1.16.0',rows,external};
  const file=new URL('queue-results.json',import.meta.url);
  if(process.argv[2]==='--write')writeFileSync(file,JSON.stringify(report,null,2)+'\n');
  else assert.deepEqual(report,JSON.parse(readFileSync(file,'utf8')));
  if(process.argv[2]==='--export')writeFileSync(process.argv[3],JSON.stringify(audits),{flag:'wx'});
  console.log('PASS',rows.length,'queue cases',audits.length,'approved answers, 0 external calls');
}finally{console.info=info;globalThis.fetch=send;Date.now=clock}
