const TTL=86400000,VERSION='1.16.0';
const digest=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),n=>n.toString(16).padStart(2,'0')).join('');
const sql=(db,s,...params)=>params.length?db.prepare(s).bind(...params):db.prepare(s);
const headers={'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-robots-tag':'noindex'};
const json=(x,status=200)=>new Response(JSON.stringify(x),{status,headers:{...headers,'content-type':'application/json;charset=UTF-8'}});
async function reserve({db,id,network,day},rid){
  // Every attempt has its own idempotent ticket. Colons in step suffixes cannot occur in a request ID.
  const s='INSERT OR IGNORE INTO credits(ticket,visitor,network,day) SELECT ?,?,?,? WHERE '+
    '(SELECT count(*) FROM credits) < ? AND (SELECT count(*) FROM credits WHERE day=?) < ? AND '+
    '(SELECT count(*) FROM credits WHERE day=? AND (visitor=? OR network=?)) < ?';
  const r=await sql(db,s,await digest(id+rid),id,network,day,TOTAL,day,DAILY,day,id,network,PER_VISITOR).run();
  return r.meta.changes===1;
}
async function remaining({db,id,network,day}){
  const r=await sql(db,'SELECT count(*) AS n, sum(day=?) AS d, sum(day=? AND (visitor=? OR network=?)) AS v FROM credits',day,day,id,network).first();
  return Math.max(0,Math.min(TOTAL-r.n,DAILY-(r.d||0),PER_VISITOR-(r.v||0)));
}
async function limits(ctx,write){
  const {db,now,network}=ctx;
  const n=await sql(db,'INSERT INTO windows(k,hits,expires) VALUES(?,1,?) ON CONFLICT(k) DO UPDATE SET hits=hits+1 RETURNING hits',
    network+(write?'w':'r')+Math.floor(now/60000),now+120000).first();
  requireThat(n.hits<=(write?45:120),'操作过于频繁，请稍后重试',429);
  ctx.sample.clean=n.hits===1;
  if(n.hits===1){
    await db.batch([
      sql(db,'DELETE FROM windows WHERE expires<?',now),
      sql(db,'DELETE FROM requests WHERE lab IN (SELECT id FROM labs WHERE expires<=?)',now),
      sql(db,'DELETE FROM labs WHERE expires<=?',now),
      sql(db,'DELETE FROM workflows WHERE expires<=?',now),
      sql(db,'DELETE FROM jobs WHERE expires<=?',now),
      sql(db,'DELETE FROM requests WHERE created<=?',now-TTL),
      sql(db,"UPDATE credits SET visitor='',network='' WHERE day<>? AND visitor<>''",ctx.day)
    ]);
  }
}
async function loadLab({db,id,now}){
  const row=await sql(db,'SELECT rev,body,expires FROM labs WHERE id=? AND expires>?',id,now).first();
  return row?{rev:row.rev,lab:JSON.parse(row.body),expires:row.expires}:{rev:0,lab:emptyLab(),expires:now+TTL};
}
async function snapshot(ctx,env,row){
  const {db,id,now}=ctx;
  const hist=!row.rev?{results:[]}:await sql(db,'SELECT outcome FROM requests WHERE lab=? AND created>? AND outcome IS NOT NULL ORDER BY created DESC LIMIT 12',id,Math.max(now-TTL,row.expires-TTL-1)).all();
  return {...state(row.lab),revision:row.rev,expires:row.expires,model:!!env.DEEPSEEK_API_KEY,
    left:env.DEEPSEEK_API_KEY?await remaining(ctx):0,history:hist.results.map(r=>JSON.parse(r.outcome))};
}
async function writeOrder(ctx,env,action,body,fp){
  const {db,id}=ctx;
  for(let i=0;i<5;i++){
    const row=await loadLab(ctx),{lab,rev,expires}=row;
    const prev=lab.seen.find(e=>e.r===body.request_id);
    if(prev){
      requireThat(prev.f===fp,'相同请求号的参数不一致',409);
      ctx.sample.replay=true;
      return json({state:await snapshot(ctx,env,row),order_id:prev.o,replayed:true});
    }
    requireThat(body.revision===rev,'账本已有更新，请刷新后确认当前状态',409);
    const oid=mutate(lab,action,body);
    lab.seen.push({r:body.request_id,f:fp,o:oid});
    const saved=rev===0?await sql(db,'INSERT OR IGNORE INTO labs(id,rev,body,expires) VALUES(?,1,?,?)',id,JSON.stringify(lab),expires).run():
      await sql(db,'UPDATE labs SET rev=rev+1,body=? WHERE id=? AND rev=?',JSON.stringify(lab),id,rev).run();
    if(saved.meta.changes===1)return json({state:await snapshot(ctx,env,{rev:rev+1,lab,expires}),order_id:oid,replayed:false});
  }
  throw new Problem(409,'账本繁忙，请刷新后重试');
}
async function ask(ctx,env,body,fp){
  const {db,id,now}=ctx, rid=body.request_id;
  ctx.steps=[];
  const stage=name=>span(ctx.sample,name);
  stage('snapshot');
  const row=await readStep(ctx,'snapshot',()=>loadLab(ctx));
  stage('guard');
  if(env.OL_ARCHIVE){intent(body.question,body.order_id);selectOrder(row.lab,body.order_id)}
  else inspectQuestion(body,row.lab,env.OL_RAG_V14,!env.OL_RAG_V14&&!env.OL_PLAN_V16&&!env.OL_PLAN_V110);
  ctx.steps.push({name:'guard',state:'ok'});
  stage('dedup');
  const found=await sql(db,'SELECT digest,outcome FROM requests WHERE lab=? AND rid=?',id,rid).first();
  if(found){
    requireThat(found.digest===fp,'请求内容冲突',409);
    requireThat(found.outcome,'问答仍在处理，请稍后刷新记录',409);
    ctx.sample.replay=true;
    stage('respond');
    return json({record:JSON.parse(found.outcome),replayed:true,state:await snapshot(ctx,env,row)});
  }
  requireThat(row.rev===body.revision,'订单已变化，请刷新后重试',409);
  stage('resolve');
  ctx.born=row.expires-TTL;
  ctx.context=await readStep(ctx,'resolve',()=>resolve(ctx,body,row.rev,row.lab));
  stage('audit');
  requireThat(row.lab.ledger.length===row.rev,'账本版本不一致。',409);
  audit(row.lab);
  stage('reserve');
  const hold=await sql(db,'INSERT OR IGNORE INTO requests(lab,rid,digest,created) SELECT ?,?,?,? WHERE (SELECT count(*) FROM requests WHERE lab=?)<60',id,rid,fp,now,id).run();
  requireThat(hold.meta.changes===1,'重复请求或本次体验已达 60 条问答，请刷新记录',409);
  let result;
  try{
    result=await (env.OL_ARCHIVE?archivedAssistant:assistant)(env,row.lab,body,ctx);
    stage('persist');
    result.result.trace_id=ctx.sample.trace_id;
    ctx.sample.tools=result.result.metrics.tool_calls;
    ctx.sample.retries=result.result.metrics.retries;
    ctx.sample.adjusted=result.result.steps?.some(s=>s.state==='replan');
    // A model can finish after a fill or reset. Check revision and account generation
    // in the write itself, without spending another model ticket on a changed order.
    const saved=await sql(db,'UPDATE requests SET outcome=? WHERE lab=? AND rid=? AND digest=? AND outcome IS NULL '+
      'AND EXISTS (SELECT 1 FROM labs WHERE id=? AND rev=? AND expires=? AND expires>?)',
      JSON.stringify(result),id,rid,fp,id,row.rev,row.expires,Date.now()).run();
    if(!saved.meta.changes){
      delete ctx.sample.memory;
      if(ctx.guard)ctx.guard.stop('stale');
      throw new Problem(409,'会话已变化，请刷新后重新查询。');
    }
  }catch(err){
    if(ctx.guard&&ctx.sample.stage!=='persist')ctx.guard.reject(ctx.sample.stage);
    await sql(db,'DELETE FROM requests WHERE lab=? AND rid=? AND digest=? AND outcome IS NULL',id,rid,fp).run();
    throw err;
  }
  stage('respond');
  return json({record:result,replayed:false,state:await snapshot(ctx,env,await loadLab(ctx))});
}
async function serve(req,env,sample,runtime){
  const url=new URL(req.url),path=url.pathname,method=req.method,db=env.DB;
  if(Object.hasOwn(ASSETS,path)&&['GET','HEAD'].includes(method)){
    const mime=path.endsWith('.js')?'text/javascript':path.endsWith('.css')?'text/css':'text/html';
    return new Response(method==='HEAD'?null:ASSETS[path],{headers:{...headers,'content-type':mime+';charset=utf-8',
      'content-security-policy':"default-src 'self'; script-src 'self'"+(path==='/replay'?" 'unsafe-inline'":"")+"; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'"}})
  }
  if(path==='/api/health')return json({version:VERSION,ok:true,simulation:true});
  if(path==='/api/ready'){
    await sql(db,'SELECT 1 FROM labs,requests,windows,credits,observations,workflows,jobs LIMIT 0').all();
    return json({version:VERSION,ok:true,model:!!env.DEEPSEEK_API_KEY});
  }
  const write=method==='POST';
  requireThat((method==='GET'&&['/api/state','/api/metrics','/api/workflow','/api/queue'].includes(path))||(write&&['/api/submit','/api/fill','/api/cancel','/api/ask','/api/reset','/api/workflow','/api/queue'].includes(path)),'接口不存在',404);
  const key=req.headers.get('x-lab-key')||'';
  requireThat(/^[a-f0-9]{64}$/.test(key),'请使用本页独立体验账户',401);
  requireThat(!req.headers.get('origin')||req.headers.get('origin')===url.origin,'请从当前站点操作',403);
  const now=Date.now(),day=new Date(now+8*3600000).toISOString().slice(0,10);
  const id=await digest('ol1.'+key);
  const network=await digest(day+'|'+(req.headers.get('cf-connecting-ip')||req.headers.get('oai-authenticated-user-id')||id));
  const ctx={db,now,day,id,network,sample};
  await limits(ctx,write);
  if(path==='/api/metrics')return readMetrics(ctx);
  if(write&&path!=='/api/reset'){sample.op=path.slice(5);sample.visitor=id}
  if(sample.op==='ask')initTrace(sample);
  if(!write&&path==='/api/queue')return queueGet(ctx,url);
  if(!write){
    const row=await loadLab(ctx);
    if(path==='/api/state'&&runtime?.waitUntil){
      const task=sample.clean?sweepJobs(env):rescueJobs(ctx,env,runtime,row);
      runtime.waitUntil(task.catch(()=>console.warn('rescue_deferred')));
    }
    const workflow=await currentFlow(ctx,row);
    return json(path==='/api/workflow'?{workflow}:{...await snapshot(ctx,env,row),workflow});
  }
  requireThat(req.headers.get('content-type')?.split(';')[0]==='application/json','需使用 JSON 请求',415);
  requireThat(Number(req.headers.get('content-length')||0)<=2048,'请求过长',413);
  const reader=req.body?.getReader();let len=0,buf=new Uint8Array(2048);
  if(reader)while(true){const {value,done}=await reader.read();if(done)break;len+=value.length;requireThat(len<=2048,'请求过长',413);buf.set(value,len-value.length)}
  const raw=new TextDecoder().decode(buf.slice(0,len));let body;
  try{body=JSON.parse(raw)}catch{throw new Problem(400,'请求格式错误')}
  requireThat(typeof body?.request_id==='string'&&/^[a-zA-Z0-9-]{12,64}$/.test(body.request_id),'无效请求号');
  if(path==='/api/reset'){
    await db.batch([sql(db,'DELETE FROM jobs WHERE lab=?',id),sql(db,'DELETE FROM workflows WHERE lab=?',id),sql(db,'DELETE FROM labs WHERE id=?',id),sql(db,'DELETE FROM requests WHERE lab=?',id),sql(db,'DELETE FROM observations WHERE lab=?',id)]);
    return json({ok:true});
  }
  const fp=await digest(path+'|'+raw);
  if(path==='/api/queue')return queuePost(ctx,env,runtime,body,fp);
  if(path==='/api/workflow')return advanceFlow(ctx,env,body,fp);
  return path==='/api/ask'?ask(ctx,env,body,fp):writeOrder(ctx,env,path.split('/')[2],body,fp);
}
export default {fetch:handleRequest,scheduled};
