// Durable read-only plans. Only the server can create nodes and fill the cache.
// Each advance evaluates one ready frontier, then persists it with a CAS.
const flowLifetime=30*60000;
const flowTerminal=w=>['completed','cancelled','blocked','corrupt'].includes(w.state);
const flowDone=(w,k)=>Object.hasOwn(w.outputs,k);
const flowReady=(w,n)=>!flowDone(w,n.key)&&n.after.every(k=>flowDone(w,k));
function flowNodes(ids,plan,goals){
  const nodes=[],keys=new Set();
  const add=(key,after=[])=>{
    requireThat(!keys.has(key)&&after.every(k=>keys.has(k)),'任务依赖无效。',409);
    keys.add(key);nodes.push({key,after});return key;
  };
  const orders=ids.map((_,i)=>add('order'+i));
  add('rules',orders);
  for(const [i,order] of orders.entries()){
    if(plan.includes('fills'))add('fills'+i,[order]);
    if(plan.includes('refund'))add('refund'+i,[order]);
    add('cash'+i,[order]);
  }
  if(ids.length===2)add('pair',orders);
  for(const k of goals){
    const deps=needs[k].flatMap(d=>d==='frozen'?orders:d==='released'?[d]:ids.map((_,i)=>d+i));
    add(k,deps);
  }
  add('review',[...keys]);
  return nodes;
}
function flowSpec(lab,body){
  inspectQuestion(body,lab,false,true);
  const q=body.question;
  requireThat(!isRepeat(q)&&!addsToLast(q)&&!memoryCommand(q)&&!/刚才那笔|上一笔|上次那单/.test(q),
    '分步核验请写明本次要查的项目，追问和偏好可用普通查询。',422);
  const ids=[body.order_id,...(body.compare_order_id?[body.compare_order_id]:[])];
  const branch=branchTask(q,{},body,lab);
  const text=branch?.chosen??q;
  const task=plannerTask(text,{resolved:text,append:false},false);
  requireThat(task.required.length,'请写明要核对的金额、数量或订单状态。',422);
  const orders=ids.map(id=>publicOrder(selectOrder(lab,id)));
  const plan=planSections(text,[],task.required,null,branch?[]:orders);
  const goals=taskGraph(task,plan).map(n=>n.key).filter(k=>objectives.includes(k));
  return {task,plan,goals,ids,nodes:flowNodes(ids,plan,goals)};
}
async function flowPrints(lab,ids){
  return Promise.all(ids.map(oid=>digest(JSON.stringify([selectOrder(lab,oid),lab.ledger.filter(t=>t.oid===oid)]))));
}
async function planFlow(w,row){
  const {plan,goals,ids,nodes}=flowSpec(row.lab,w.input);
  const prints=await flowPrints(row.lab,ids);
  if(w.nodes){
    const samePlan=JSON.stringify([plan,goals])===JSON.stringify([w.plan,w.goals]);
    const keep={};
    for(const n of nodes){
      const key=n.key,index=Number(key.at(-1));
      const local=/^(order|fills|refund)[01]$/.test(key);
      // Account-wide evidence and final approval never cross a revision.
      if(!flowDone(w,key)||key.startsWith('cash')||key==='review')continue;
      if(local?prints[index]!==w.prints[index]:!samePlan)continue;
      if(n.after.every(x=>Object.hasOwn(keep,x)))keep[key]=w.outputs[key];
    }
    w.invalidated+=Object.keys(w.outputs).length-Object.keys(keep).length;
    w.outputs=keep;w.replans++;
  }
  Object.assign(w,{plan,goals,ids,nodes,prints,revision:row.rev,state:'paused',pending:[]});
}
function flowView(w,rev){
  const stale=!flowTerminal(w)&&w.revision!==rev;
  return {run:w.run,seq:w.seq,state:stale?'stale':w.state,revision:w.revision,expires:w.expires,
    order_ids:w.ids,question:w.input.question,invalidated:w.invalidated,replans:w.replans,retries:w.retries,
    completed:Object.keys(w.outputs).length,retained:Object.values(w.outputs).filter(x=>x.rev<w.revision).length,
    nodes:w.nodes.map(n=>{
      const v=w.outputs[n.key];
      const state=v?'done':w.pending.includes(n.key)?'retry':flowReady(w,n)?'ready':'waiting';
      return {...n,state,via:v?.via,seq:v?.seq,rev:v?.rev};
    })};
}
async function loadFlow(ctx,row){
  const stored=await sql(ctx.db,'SELECT * FROM workflows WHERE lab=?',ctx.id).first();
  if(!stored||stored.expires<=ctx.now||stored.generation!==row.expires)return null;
  // Quarantine a damaged payload without making the rest of the account unreadable.
  const w=await digest(stored.payload)===stored.checksum?JSON.parse(stored.payload):null;
  if(!w||stored.run!==w.run||stored.seq!==w.seq||stored.expires!==w.expires){
    return {run:stored.run,seq:stored.seq,state:'corrupt',expires:stored.expires,revision:row.rev,
      ids:[],nodes:[],input:{question:''},outputs:{},invalidated:0,replans:0,retries:0};
  }
  return w;
}
async function currentFlow(ctx,row){
  const w=await loadFlow(ctx,row);
  return w?flowView(w,row.rev):null;
}
function runNode(k,w,lab,alternate){
  const out=x=>w.outputs[x].value;
  const ix=Number(k.at(-1)),id=w.ids[ix];
  if(k.startsWith('order'))return alternate?evidence(lab,id).order:publicOrder(selectOrder(lab,id));
  const orders=w.ids.map((_,i)=>out('order'+i));
  if(k==='rules'){
    const {task}=flowSpec(lab,w.input);
    const search=retrievalAgent(task,orders);
    return {search,refs:ruleAgent(task,orders,search.hits,w.plan)};
  }
  if(k==='pair')return compareOrders(...orders);
  if(objectives.includes(k))return ledgerClaims([k],orders.map(order=>({order})),
    k==='allocation'?{released:out('released')}:{})[k];
  const e=evidence(lab,id);
  if(k.startsWith('fills'))return alternate?e.audit.fills:confirmFills(orders[ix],e.audit.fills);
  if(k.startsWith('refund'))return alternate?snapshotRead(e,'check_refund'):confirmReleases(orders[ix],e.audit.ledger);
  requireThat(k.startsWith('cash')&&e.cash.consistent&&e.revision===w.revision,'资金核验失败。',409);
  return e.cash;
}
function preparedCache(w){
  const out=k=>w.outputs[k].value;
  const {search,refs}=out('rules');
  const claims=Object.fromEntries(w.goals.map(k=>[k,out(k)]));
  const tools={lookup_order:'order',list_fills:'fills',check_refund:'refund',reconcile_cash:'cash'};
  return {search,refs,claims,read(name,args){
    if(name==='lookup_rule')return undefined; // Allow explicit one-round rule supplementation.
    const key=name==='compare_orders'?'pair':tools[name]+w.ids.indexOf(args.order_id);
    requireThat(flowDone(w,key),'任务缺少前置证据。',409);
    return out(key);
  }};
}
async function reviewFlow(ctx,env,w,row){
  const body={...w.input,request_id:w.run,revision:row.rev,live:false};
  ctx.sample.op='ask';initTrace(ctx.sample);ctx.steps=[];
  ctx.context=await resolve(ctx,body,row.rev,row.lab);
  ctx.cache=preparedCache(w);
  const record=await assistant(env,row.lab,body,ctx);
  const r=record.result;
  requireThat(r.collaboration.approved&&r.metrics.external_calls===0&&r.plan.join()===w.plan.join()&&
    Object.keys(r.derived).join()===w.goals.join(),'最终核验与分步计划不一致。',409);
  r.trace_id=ctx.sample.trace_id;
  return record;
}
async function runFrontier(ctx,env,w,row){
  const ready=w.nodes.filter(n=>flowReady(w,n));
  requireThat(ready.length>0,'任务没有可执行的步骤。',409);
  const retry=w.pending;w.pending=[];
  let record;
  for(const {key} of ready){
    const alternate=retry.includes(key);
    try{
      if(key==='review'){
        record=await reviewFlow(ctx,env,w,row);
        w.state='completed';
      }else{
        // Offline tests can interrupt a read, never via HTTP or an environment string.
        if(typeof env.OL_FLOW_LAB==='function')env.OL_FLOW_LAB(key,alternate);
      }
      const value=record?true:runNode(key,w,row.lab,alternate);
      requireThat(value!=null,'节点未产生证据。',409);
      w.outputs[key]={value,seq:w.seq,rev:row.rev,via:alternate?'snapshot':'direct'};
    }catch(err){
      if(key!=='review'&&/^(order|refund|fills|cash)[01]$/.test(key)&&
          ['TimeoutError','AbortError'].includes(err?.name)&&!alternate&&w.retries<2){
        w.pending.push(key);w.retries++;continue;
      }
      if(!(err instanceof Problem)&&!['TimeoutError','AbortError'].includes(err?.name))throw err;
      w.state='blocked';w.pending=[];ctx.guard?.reject(ctx.sample.stage);return null;
    }
  }
  if(!record)w.state=w.pending.length?'retry':'paused';
  return record;
}
function flowMetric(w){
  return {state:w.state,total:w.nodes.length,done:Object.keys(w.outputs).length,
    retained:Object.values(w.outputs).filter(x=>x.rev<w.revision).length,
    retries:w.retries,replans:w.replans,invalidated:w.invalidated};
}
async function persistFlow(ctx,row,old,w,record){
  const {db,id}=ctx,payload=JSON.stringify(w),checksum=await digest(payload),token=crypto.randomUUID(),now=Date.now();
  requireThat(now<w.expires,'检查点已过期，请新建。',409);
  const fields=[w.run,w.seq,row.expires,w.expires,token,payload,checksum];
  const bound='EXISTS(SELECT 1 FROM labs WHERE id=? AND rev=? AND expires=? AND expires>?)';
  const match=[id,row.rev,row.expires,now];
  const write=old?sql(db,'UPDATE workflows SET run=?,seq=?,generation=?,expires=?,token=?,payload=?,checksum=? '+
    'WHERE lab=? AND run=? AND seq=? AND expires>? AND '+bound+
    (record?' AND (SELECT count(*) FROM requests WHERE lab=?)<60':''),...fields,id,old.run,old.seq,now,...match,...(record?[id]:[])):
    sql(db,'INSERT INTO workflows(lab,run,seq,generation,expires,token,payload,checksum) SELECT ?,?,?,?,?,?,?,? WHERE '+bound+
      ' ON CONFLICT(lab) DO UPDATE SET run=excluded.run,seq=excluded.seq,generation=excluded.generation,expires=excluded.expires,'+
      'token=excluded.token,payload=excluded.payload,checksum=excluded.checksum WHERE workflows.expires<=? OR workflows.generation<>?',
      id,...fields,...match,now,row.expires);
  let saved;
  if(record){
    // Append a successful answer and commit its terminal state together. A losing
    // CAS must never insert into history, even when two tabs submit the same step.
    const finish=sql(db,'INSERT INTO requests(lab,rid,digest,created,outcome) SELECT ?,?,?,?,? '+
      'WHERE EXISTS(SELECT 1 FROM workflows WHERE lab=? AND token=?)',id,w.run,w.lastDigest,ctx.now,JSON.stringify(record),id,token);
    [saved]=await db.batch([write,finish]);
  }else saved=await write.run();
  if(saved.meta.changes!==1){
    delete ctx.sample.memory;
    if(ctx.guard)ctx.guard.stop('stale');
    throw new Problem(409,'任务或账本已变化，请刷新后继续。');
  }
}
async function advanceFlow(ctx,env,body,fp){
  const {action,request_id:rid}=body;
  requireThat(['start','step','rebase','cancel'].includes(action),'未知任务操作。');
  const fields=action==='start'?['question','order_id','compare_order_id','previous']:['run','seq'];
  requireThat(Object.keys(body).every(k=>['request_id','action','revision',...fields].includes(k)),
    '分步核验仅接受订单和问题，不能提交自定义执行结果或模型设置。');
  const row=await loadLab(ctx),old=await loadFlow(ctx,row);
  if(old?.last===rid){
    requireThat(old.lastDigest===fp,'请求号对应其他操作。',409);
    ctx.sample.replay=true;
    if(old.state==='blocked')throw new Problem(409,'复核冲突或已用完恢复次数，任务已停止。');
    return json({workflow:flowView(old,row.rev),replayed:true});
  }
  requireThat(body.revision===row.rev,'账本已变化，请刷新后继续。',409);
  let w,record;
  if(action==='start'){
    requireThat(!old||flowTerminal(old)&&old.run===body.previous,'已有任务，请先继续或结束。',409);
    requireThat(!body.previous||old?.run===body.previous,'上个任务已过期，请刷新。',409);
    requireThat(row.rev>0&&row.expires>ctx.now,'请先创建模拟订单。',409);
    const input={question:body.question,order_id:body.order_id,compare_order_id:body.compare_order_id};
    w={run:crypto.randomUUID(),seq:1,input,outputs:{},created:ctx.now,expires:Math.min(row.expires,ctx.now+flowLifetime),
      retries:0,invalidated:0,replans:0};
  }else{
    requireThat(old&&old.run===body.run&&old.seq===body.seq&&!flowTerminal(old),'检查点已更新或过期，请刷新任务。',409);
    w={...old,seq:old.seq+1};
  }
  if(action==='cancel'){
    w.state='cancelled';w.outputs={};w.pending=[];
  }else{
    requireThat(row.lab.ledger.length===row.rev,'账本版本不一致。',409);audit(row.lab);
    if(action==='rebase')requireThat(w.revision!==row.rev,'账本未变化，无需重新规划。',409);
    if(action==='step'){
      requireThat(w.revision===row.rev,'原检查点已过时，请按最新账本重新规划。',409);
      if(w.nodes.some(n=>n.key==='review'&&flowReady(w,n))){
        const n=await sql(ctx.db,'SELECT count(*) AS n FROM requests WHERE lab=?',ctx.id).first();
        requireThat(n.n<60,'本次体验已达 60 条问答。',409);
      }
      record=await runFrontier(ctx,env,w,row);
    }else await planFlow(w,row);
  }
  w.last=rid;w.lastDigest=fp;
  const view=flowView(w,row.rev);
  if(record){
    const finished=Date.now();
    record.completed_at=new Date(finished).toISOString();
    record.result.workflow={...view,created:w.created,elapsed_ms:finished-w.created};
    span(ctx.sample,'persist');
  }
  await persistFlow(ctx,row,old,w,record);
  ctx.sample.workflow=flowMetric(w);
  if(w.state==='blocked')throw new Problem(409,'复核冲突或已用完恢复次数，任务已停止。');
  return json({workflow:view,replayed:false});
}
