// A durable, account-scoped read-only queue. All dispatch decisions are server-side.
const jobLease=8000,jobWindow=120000,jobSlots=2,jobActive=4,jobRetryLimit=2;
const activePhases="('queued','running','paused','stale')";
const openJob=j=>['queued','running','paused','stale'].includes(j.phase);
const jobBound='EXISTS (SELECT 1 FROM labs WHERE id=? AND expires=? AND rev=? AND expires>?)';
const leaseFence="run=? AND lab=? AND phase='running' AND lease=? AND seq=? AND until_ms>? AND deadline>?";
const jobScope=(ctx,row,now)=>[ctx.id,row.expires,row.rev,now];
const fenceArgs=(j,now)=>[j.run,j.lab,j.lease,j.seq,now,now];

async function readJob(j){
  if(!j||await digest(j.payload)!==j.checksum)return null;
  const w=JSON.parse(j.payload);
  return w.run===j.run&&w.seq===j.seq&&w.revision===j.rev&&w.expires===j.expires&&w.created===j.created?w:null;
}
function jobPhase(j,row,now){
  if(!openJob(j))return j.phase;
  if(j.deadline<=now)return 'timeout';
  if(j.rev!==row.rev)return 'stale';
  return j.phase;
}
async function jobList(ctx,row){
  const now=Date.now();
  const {results}=await sql(ctx.db,'SELECT * FROM jobs WHERE lab=? AND generation=? AND expires>? ORDER BY created DESC,slot LIMIT 24',
    ctx.id,row.expires,now).all();
  const jobs=await Promise.all(results.map(async j=>{
    const w=await readJob(j);
    const phase=w?jobPhase(j,row,now):'corrupt';
    return {run:j.run,phase,control:j.control,priority:j.priority,revision:j.rev,seq:j.seq,
      created:j.created,started:j.started,finished:j.finished,deadline:j.deadline,
      retries:j.retries,takeovers:j.takeovers,cause:phase===j.phase?j.cause:'',
      ready:j.ready,reclaimable:phase==='running'&&j.until_ms<=now,
      ...(w?{order_ids:w.ids,question:w.input.question,progress:flowMetric(w)}:{})};
  }));
  return {jobs,revision:row.rev,now,slots:jobSlots,capacity:jobActive};
}
async function queueGet(ctx,url){
  const row=await loadLab(ctx),run=url.searchParams.get('run');
  if(!run)return json(await jobList(ctx,row));
  const r=await sql(ctx.db,"SELECT r.outcome FROM jobs j JOIN requests r ON j.lab=r.lab AND j.run=r.rid "+
    "WHERE j.lab=? AND j.generation=? AND j.run=? AND j.phase='completed' AND j.expires>?",
    ctx.id,row.expires,run,ctx.now).first();
  requireThat(r?.outcome,'结果尚未生成或已过期。',404);
  return json({record:JSON.parse(r.outcome)});
}
async function enqueue(ctx,row,body,fp){
  const {items,request_id:ticket}=body;
  requireThat(Array.isArray(items)&&items.length>0&&items.length<=3,'一次可提交 1 至 3 项任务。');
  const find=async()=> (await sql(ctx.db,'SELECT run,digest FROM jobs WHERE lab=? AND generation=? AND ticket=? ORDER BY slot',
    ctx.id,row.expires,ticket).all()).results;
  const replay=rows=>{
    requireThat(rows.length===items.length&&rows.every(r=>r.digest===fp),'相同请求号对应其他任务。',409);
    ctx.sample.replay=true;return rows.map(r=>r.run);
  };
  const prev=await find();
  if(prev.length)return replay(prev);
  requireThat(row.rev>0&&body.revision===row.rev,'请先选择订单并刷新账本。',409);
  audit(row.lab);
  const now=ctx.now,expires=Math.min(now+flowLifetime,row.expires),deadline=Math.min(now+jobWindow,expires);
  const values=[],ids=[];
  for(const [slot,item] of items.entries()){
    requireThat(item&&typeof item==='object'&&Object.keys(item).every(k=>['order_id','compare_order_id','question','priority'].includes(k))&&
      [0,1].includes(item.priority??0),'只允许指定模拟订单、问题和优先级。');
    const {order_id,compare_order_id,question}=item,run=crypto.randomUUID();
    const w={run,seq:1,input:{order_id,compare_order_id,question},outputs:{},created:now,expires,retries:0,invalidated:0,replans:0};
    await planFlow(w,row);
    const payload=JSON.stringify(w);
    ids.push(run);values.push(run,ctx.id,row.expires,ticket,slot,fp,item.priority??0,'queued',row.rev,1,now,deadline,expires,now,payload,await digest(payload));
  }
  // Admit the entire batch or none. The count and revision checks run inside one write.
  const fields='run,lab,generation,ticket,slot,digest,priority,phase,rev,seq,created,deadline,expires,ready,payload,checksum';
  const tuple='('+fields.split(',').map(()=>'?').join(',')+')';
  const saved=await sql(ctx.db,'WITH batch('+fields+') AS (VALUES '+items.map(()=>tuple).join(',')+') '+
    'INSERT OR IGNORE INTO jobs('+fields+') SELECT * FROM batch WHERE '+jobBound+
    ' AND (SELECT count(*) FROM jobs WHERE lab=? AND generation=? AND deadline>? AND phase IN '+activePhases+')<=?'+
    ' AND (SELECT count(*) FROM jobs WHERE lab=? AND expires>?)<=?'+
    ' AND (SELECT count(*) FROM requests WHERE lab=?)<=?',...values,...jobScope(ctx,row,now),
    ctx.id,row.expires,now,jobActive-items.length,ctx.id,now,24-items.length,ctx.id,60-items.length).run();
  if(saved.meta.changes===ids.length)return ids;
  const dup=await find();if(dup.length)return replay(dup);
  throw new Problem(409,'账本有变化或已达到队列上限。每账户最多 4 项进行中，30 分钟内最多 24 项。');
}
async function controlJob(ctx,row,body){
  const {action,run,control}=body;
  requireThat(typeof run==='string'&&Number.isSafeInteger(control),'缺少任务号或控制版本。');
  const j=await sql(ctx.db,'SELECT * FROM jobs WHERE lab=? AND generation=? AND run=? AND expires>?',
    ctx.id,row.expires,run,ctx.now).first();
  requireThat(j&&j.control===control&&body.revision===row.rev,'任务或账本已更新，请刷新。',409);
  const w=await readJob(j);
  requireThat(w,'原进度损坏，请重新提交。',409);
  const status=jobPhase(j,row,ctx.now);
  const allow={pause:['running','queued'],resume:['paused'],rebase:['stale'],cancel:['running','queued','stale','paused']};
  requireThat(allow[action]?.includes(status),'当前任务状态不支持此操作。',409);
  const phase=action==='pause'?'paused':action==='cancel'?'cancelled':'queued';
  // A pause/cancel racing with a checkpoint must not rewind its data or sequence.
  if(action!=='rebase'){
    const now=Date.now();
    const r=await sql(ctx.db,"UPDATE jobs SET phase=?,control=control+1,cause='',lease='',until_ms=0,ready=?,finished=? "+
      "WHERE run=? AND lab=? AND control=? AND generation=? AND deadline>? AND phase IN "+activePhases+" AND "+jobBound,
      phase,now,phase==='cancelled'?now:null,j.run,ctx.id,j.control,row.expires,now,...jobScope(ctx,row,now)).run();
    requireThat(r.meta.changes===1,'任务状态已变化，请刷新。',409);
    return [run];
  }
  audit(row.lab);w.seq++;await planFlow(w,row);
  const payload=JSON.stringify(w),hash=await digest(payload),now=Date.now();
  const saved=await sql(ctx.db,"UPDATE jobs SET phase=?,control=control+1,cause='',lease='',until_ms=0,ready=?,finished=?,"+
    "payload=?,checksum=?,rev=?,seq=? WHERE run=? AND lab=? AND seq=? AND control=? AND deadline>? AND phase IN "+activePhases+" AND "+jobBound,
    'queued',now,null,payload,hash,row.rev,w.seq,run,ctx.id,j.seq,control,now,...jobScope(ctx,row,now)).run();
  requireThat(saved.meta.changes===1,'任务已推进或账本已变化，请刷新后确认。',409);
  return [run];
}
// Atomic claim: competing invocations cannot both take a slot or inherit a live lease.
async function claimJob(db,id,generation){
  const now=Date.now();
  return sql(db,"UPDATE jobs SET phase='running',lease=?,until_ms=?,started=coalesce(started,?),"+
    "takeovers=takeovers+(phase='running'),cause='' WHERE run=("+
    "SELECT run FROM jobs WHERE lab=? AND generation=? AND deadline>? AND "+
    "((phase='queued' AND ready<=?) OR (phase='running' AND until_ms<=? AND takeovers<?)) "+
    "ORDER BY created-priority*5000,slot,run LIMIT 1) AND "+
    "(SELECT count(*) FROM jobs WHERE lab=? AND generation=? AND phase='running' AND until_ms>? AND deadline>?)<? RETURNING *",
    crypto.randomUUID(),now+jobLease,now,id,generation,now,now,now,jobRetryLimit,id,generation,now,now,jobSlots).first();
}
async function yieldJob(db,j,phase,cause='',backoff=0){
  const now=Date.now(),terminal=phase==='failed'||phase==='blocked';
  return sql(db,"UPDATE jobs SET phase=?,cause=?,finished=?,ready=?,lease='',until_ms=0,retries=retries+? WHERE "+leaseFence,
    phase,cause,terminal?now:null,now+backoff,Number(backoff>0),...fenceArgs(j,now)).run();
}
function queueReceipt(j,w,now){
  return {priority:j.priority,created:j.created,started:j.started,finished:now,deadline:j.deadline,
    waiting_ms:j.started-j.created,elapsed_ms:now-j.created,retries:j.retries,takeovers:j.takeovers,
    checkpoints:w.seq};
}
async function commitJob(ctx,j,w,row,record){
  const payload=JSON.stringify(w),hash=await digest(payload),now=Date.now(),db=ctx.db;
  const phase=record?'completed':w.state==='blocked'?'blocked':'running';
  const next=phase==='running'?now+jobLease:0;
  // A fresh marker ties history to this exact commit, including a lost response.
  const marker=record?crypto.randomUUID():j.lease;
  const write=sql(db,'UPDATE jobs SET payload=?,checksum=?,seq=?,phase=?,cause=?,lease=?,until_ms=?,finished=? WHERE '+
    leaseFence+' AND '+jobBound+(record?' AND (SELECT count(*) FROM requests WHERE lab=?)<60':''),
    payload,hash,w.seq,phase,phase==='blocked'?'review':'',marker,next,next?null:now,
    ...fenceArgs(j,now),...jobScope(ctx,row,now),...(record?[j.lab]:[]));
  let saved;
  if(record){
    record.completed_at=new Date(now).toISOString();
    record.result.workflow={...flowView(w,row.rev),created:w.created,elapsed_ms:now-w.created};
    record.result.queue=queueReceipt(j,w,now);
    const insert=sql(db,'INSERT INTO requests(lab,rid,digest,created,outcome) SELECT ?,?,?,?,? WHERE '+
      "EXISTS(SELECT 1 FROM jobs WHERE lab=? AND run=? AND lease=? AND phase='completed')",
      j.lab,j.run,j.digest,now,JSON.stringify(record),j.lab,j.run,marker);
    [saved]=await db.batch([write,insert]);
  }else saved=await write.run();
  if(!saved.meta.changes){
    const latest=await loadLab({...ctx,now:Date.now()});
    if(latest.rev!==j.rev)await yieldJob(db,j,'stale','revision');
    else if(record)await yieldJob(db,j,'failed','capacity');
    return false;
  }
  j.seq=w.seq;j.until_ms=next;
  if(!next){
    ctx.sample.workflow=flowMetric(w);
    ctx.sample.queue={phase,retries:j.retries,takeovers:j.takeovers,wait:j.started-j.created,elapsed:now-j.created};
    if(record)span(ctx.sample,'persist');
    await observe(db,ctx.sample,record?200:409);
  }
  return !!next;
}
async function executeJob(env,j,end){
  const db=env.DB;
  try{
    const w=await readJob(j);
    if(!w)return await yieldJob(db,j,'failed','checksum');
    const ctx={id:j.lab,db,now:Date.now(),born:j.generation-TTL};
    const row=await loadLab(ctx);
    if(row.expires!==j.generation||row.rev!==j.rev)return await yieldJob(db,j,'stale','revision');
    requireThat(row.lab.ledger.length===row.rev,'无效账本。',409);audit(row.lab);
    for(let i=0;i<12;i++){
      ctx.now=Date.now();
      if(ctx.now>=end)return await yieldJob(db,j,'queued','yield');
      if(ctx.now>=j.deadline||ctx.now>=j.until_ms)return;
      ctx.sample={op:'queue',visitor:j.lab,start:ctx.now};
      w.seq++;
      const record=await runFrontier(ctx,env,w,row);
      if(typeof env.OL_QUEUE_LAB==='function')await env.OL_QUEUE_LAB(j.run,w.seq,!!record);
      if(!await commitJob(ctx,j,w,row,record))return;
    }
    await yieldJob(db,j,'failed','limit');
  }catch(err){
    const transient=!(err instanceof Problem)&&/SQLITE_BUSY|SQLITE_LOCKED|temporarily unavailable|timed out|D1_ERROR:.*overloaded|TimeoutError/i.test(String(err));
    if(transient&&j.retries<jobRetryLimit)await yieldJob(db,j,'queued','backoff',250*2**j.retries);
    else await yieldJob(db,j,'failed',transient?'retries':'execution');
  }
}
async function drainJobs(env,id,generation){
  const db=env.DB,end=Date.now()+21000;
  // One invocation can run two jobs; SQL also enforces the limit across invocations.
  async function lane(){
    for(let n=0;n<10&&Date.now()<end;n++){
      const j=await claimJob(db,id,generation);
      if(j){await executeJob(env,j,end);continue}
      const now=Date.now();
      const wake=await sql(db,"SELECT min(ready) AS at FROM jobs WHERE lab=? AND generation=? AND phase='queued' AND ready>? AND deadline>?",
        id,generation,now,now).first();
      if(!wake?.at||wake.at>=end)return;
      await new Promise(resolve=>setTimeout(resolve,Math.max(1,wake.at-now)));
    }
  }
  const t=Date.now();
  await sql(db,"UPDATE jobs SET phase='failed',cause='takeovers',finished=?,lease='',until_ms=0 WHERE lab=? AND generation=? "+
    "AND phase='running' AND until_ms<=? AND takeovers>=? AND deadline>?",t,id,generation,t,jobRetryLimit,t).run();
  const lanes=await Promise.allSettled([lane(),lane()]);
  if(lanes.some(r=>r.status==='rejected'))console.warn('queue_lane_interrupted');
}
// A bounded sweep can be invoked by a scheduler. No public management route.
async function sweepJobs(env){
  const now=Date.now();
  const {results}=await sql(env.DB,"SELECT lab,generation FROM jobs WHERE deadline>? AND "+
    "((phase='running' AND until_ms<=?) OR (phase='queued' AND ready<=?)) "+
    "GROUP BY lab,generation ORDER BY min(ready) LIMIT 3",now,now,now).all();
  await Promise.all(results.map(r=>drainJobs(env,r.lab,r.generation)));
}
async function scheduled(_event,env){await sweepJobs(env)}
function dispatchJobs(runtime,env,id,generation){
  runtime.waitUntil(drainJobs(env,id,generation).catch(()=>console.warn('queue_dispatch_deferred')));
}
// Wake abandoned work on a later visit; GET /api/queue is always observation only.
async function rescueJobs(ctx,env,runtime,row){
  if(!runtime?.waitUntil||!row.rev)return;
  const old=await sql(env.DB,"SELECT 1 ok FROM jobs WHERE lab=? AND generation=? AND deadline>? AND "+
    "((phase='running' AND until_ms<=?) OR (phase='queued' AND ready<=?)) LIMIT 1",ctx.id,row.expires,ctx.now,ctx.now,ctx.now).first();
  if(old)await drainJobs(env,ctx.id,row.expires);
}
async function queuePost(ctx,env,runtime,body,fp){
  const submit=body.action==='enqueue',wake=body.action==='wake';
  requireThat(submit||wake||['cancel','pause','resume','rebase'].includes(body.action),'未知调度操作。');
  const fields=['action','revision','request_id',...(submit?['items']:wake?[]:['run','control'])];
  requireThat(Object.keys(body).every(k=>fields.includes(k)),'队列不接受模型设置、外部地址或自定义节点。');
  requireThat(typeof runtime?.waitUntil==='function','此环境未启用后台执行。',503);
  const row=await loadLab(ctx);
  const runs=submit?await enqueue(ctx,row,body,fp):wake?[]:await controlJob(ctx,row,body);
  const listing=await jobList(ctx,row);
  dispatchJobs(runtime,env,ctx.id,row.expires);
  return json({...listing,runs,replayed:!!ctx.sample.replay},submit?202:200);
}
