// Only immutable reads may retry. The provider and ledger writes are outside this function.
async function readStep(ctx,name,fn){
  for(let n=1;n<=2;n++){
    try{
      const result=await fn();
      ctx.steps.push({name,state:'ok',attempt:n});
      return result;
    }catch(err){
      if(n===2 || err instanceof Problem || !/SQLITE_BUSY|SQLITE_LOCKED|temporarily unavailable|timed out|D1_ERROR:.*overloaded/i.test(err.message))throw err;
      ctx.steps.push({name,state:'retry',attempt:n});
      ctx.sample.retries=(ctx.sample.retries||0)+1;
      span(ctx.sample,name,'retry');
      await new Promise(ok=>setTimeout(ok,25));
    }
  }
}
function clarify(message,options){
  const err=new Problem(422,message);
  err.options=options;
  throw err;
}
const topics=[
  ['status',/状态|进度|几股|多少股|股数|数量|余量|持仓|待成交|剩多少股|成交了没|成交了吗|买到了吗|已成交的股票保留/],
  ['refund',/撤单|撤销|撤掉|撤了|退回|退款|退了|只退|退多少|还退|退钱|退还|取消|拿回/],
  ['fills',/支出|差价|价差|差额|花了|花费|花得|花多少|少花|实际花|成交价|成交(?:总)?(?:额|金额|价款)|成交总价|支付了|实际支付|付了多少|付出多少|一共付|总共付|花掉|花出去|一共花|买入成本|每笔成交|成交明细|分笔|买了多少钱|扣了多少|开销/],
  ['frozen',/冻结|锁住|占用|占着|压着|锁着|解冻金额/],
  ['price',/限价|价格上限|最高价|报价|买入价|委托价/],
  ['balance',/守恒|余额|对账|账能|核对资金|流水|账本|总资产|可用资金|可用金额|账户可用/],
  ['fees',/手续费|佣金|费用|税费|抽成|收费|交易费|费率|扣费/]
];
function decompose(q,inferFill=true){
  // Product names describe the order, not necessarily a price question.
  const subject=q.replace(/限价(?:委托|订单|买单|单)/g,'委托');
  const plan=topics.map(([key,regex])=>[key,subject.search(regex)]).filter(([,pos])=>pos>=0)
    .sort((a,b)=>a[1]-b[1]).map(([key])=>key);
  if(plan.includes('refund')&&/只退|少退|只回|为何|为什么|少了|剩下的钱/.test(q)&&!plan.includes('fills'))plan.push('fills');
  if(inferFill&&!plan.length&&/成交/.test(q))plan.push('status','fills');
  return plan;
}
function inspectQuestion(body,lab,archive=false,compound=false){
  const {order_id:oid,compare_order_id:other,question}=body;
  const original=validateInput(question,oid,other);
  const focus=archive?null:topicScope(original);
  const q=focus?.positive??original;
  selectOrder(lab,oid);
  if(other!==undefined){
    requireThat(typeof other==='string'&&/^O-\d{6,10}$/.test(other)&&other!==oid,'请选择两笔不同的订单。');
    selectOrder(lab,other);
  }
  if(compound&&memoryCommand(original))return;
  if(compound&&branchSpec(original)){
    branchTask(original,{},body,lab);
    return;
  }
  const spec=compound&&!isRepeat(q)?compileIntents(focus):null;
  const calculations=archive?[]:spec?.goals??requestedCalculations(q);
  if((calculations.length&&focus?.suppressed.has('F2'))||
      (calculations.includes('released')&&focus?.suppressed.has('C2'))||
      (calculations.includes('allocation')&&focus?.suppressed.has('K2')))
    clarify('所选计算需要刚才排除的依据，请确认核对范围。',['只看撤单退款','只看成交价差','核对全部冻结资金去向']);
  if(focus?.excluded&&!spec?.required.length&&!scopePlan(expandQuestion(q)).length&&!calculations.length)
    clarify('请说明还需要核对哪一项。',['查看订单状态','查询成交支出','核对账户余额']);
  const scope=q.replace(/(?:两笔|第二笔|另一笔|哪一?笔)(?:成交|流水|退款|支出明细)/g,'明细');
  const wantsTwo=/两笔|两单|两个订单|这俩|对比|比较|另一笔|另(?:外)?一(?:张)?单|第二笔|上一单|哪一?笔|两张/.test(scope);
  if(wantsTwo&&!other)clarify('先在「对比订单」里选择另一笔，再查询两单。',['比较两单的成交支出和剩余冻结','比较两单的状态']);
  if(!isRepeat(q)&&!spec?.required.length&&!calculations.length&&!(archive?decompose:scopePlan)(expandQuestion(q)).length){
    if(other&&/加起来|合计|一共|两笔|两单|比较|对比/.test(q))
      clarify('要比较两笔订单的哪一项？',['两单合计成交支出','两单合计冻结金额','两单合计成交股数']);
    if(/那笔钱|这笔钱|那部分|那点钱|那笔款|那笔金额|这笔款|那.{1,3}[毛角块元].{0,8}(能用|可用|退回)/.test(q))
      clarify('你想核对哪一笔资金？',['撤单退回多少钱？','成交价差是多少？','还有多少资金冻结？']);
    intent(q,oid,other);
  }
}
const cents=s=>Number(s.replace('.',''));
function compareOrders(a,b){
  const totals={},leaders={};
  for(const k of ['spent','reserved','price_improvement_released','cancel_released','filled_quantity']){
    const count=k==='filled_quantity',value=o=>count?o[k]:cents(o[k]),fmt=count?x=>x:money;
    const x=value(a),y=value(b);
    totals[k]=fmt(x+y);
    leaders[k]={order_id:x===y?null:x>y?a.order_id:b.order_id,difference:fmt(Math.abs(x-y))};
  }
  return {totals,leaders};
}
function comparisonText(plan,summary){
  const rows=[];
  const fields=[['status','filled_quantity','成交','股'],['fills','spent','支出','元'],['fills','price_improvement_released','价差释放','元'],
    ['frozen','reserved','剩余冻结','元'],['refund','cancel_released','撤单退回','元']];
  for(const [key,k,label,unit] of fields){
    if(!plan.includes(key))continue;
    const lead=summary.leaders[k];
    rows.push(label+'合计 '+summary.totals[k]+' '+unit+'，'+(lead.order_id?lead.order_id+' 多 '+lead.difference+' '+unit:'两单相同'));
  }
  return rows.length?'所选两单\n'+rows.join('。\n')+'。':'';
}
function planSections(q,previous,required,model,orders){
  if(isRepeat(q)){
    const plan=[...previous];
    if(plan.includes('refund')&&!plan.includes('fills')&&orders.some(o=>o.filled_quantity&&o.cancelled_quantity))plan.push('fills');
    return plan;
  }
  if(!required.length)return model||route(intent(q,orders[0].order_id,orders[1]?.order_id),q);
  const permitted=new Set(required);
  // A fill explains the apparent shortfall after a partial cancellation.
  if(required.includes('refund')&&orders.some(o=>o.filled_quantity&&o.cancelled_quantity))permitted.add('fills');
  const suggested=(model||[]).filter(k=>permitted.has(k));
  return [...new Set([...suggested,...required])];
}
function confirmFills(order,items){
  const n=items.reduce((t,x)=>t+x.quantity,0),s=items.reduce((t,x)=>t+x.quantity*price(x.price),0);
  requireThat(n===order.filled_quantity&&money(s)===order.spent,'成交记录与订单不符，已停止核验。',409);
  return items;
}
function confirmReleases(order,rows){
  const refund=rows.filter(x=>x.event==='CANCEL');
  requireThat(refund.length===(order.cancelled_quantity?1:0)&&
    (!refund.length||refund[0].available_delta===order.cancel_released),'退款流水不符，已停止核验。',409);
  return {count:refund.length,released:order.cancel_released};
}
async function assistant(env,lab,body,ctx){
  const {order_id:oid,compare_order_id:other,question:q,request_id:rid}=body;
  const start=ctx.now,context=ctx.context,steps=ctx.steps,events=[];
  const stage=(name,state)=>span(ctx.sample,name,state);
  stage('decompose');
  const branch=env.OL_RAG_V14||env.OL_PLAN_V16||env.OL_PLAN_V110?null:context.selected?.branch??branchTask(q,context,body,lab);
  const activeQuestion=context.selected?context.resolved:branch?.chosen??q;
  const task=context.selected?{...context.selected,normalized:activeQuestion,scope:topicScope(activeQuestion),
    expanded:expandQuestion(activeQuestion)}:plannerTask(activeQuestion,branch?{...context,resolved:activeQuestion,append:false}:context,
    env.OL_RAG_V14,env.OL_PLAN_V16,env.OL_PLAN_V110);
  task.branch=branch;
  const {scope,normalized,expanded,required,goals}=task;
  const handoffs=[];
  const report=(agent,work,detail)=>handoffs.push({agent,work,detail});
  report('supervisor','dispatch',other?'限定两笔订单':'限定当前订单');
  report('planner','decompose',required.length+' 项核验，'+goals.length+' 项合并计算');
  const ids=other?[oid,other]:[oid];
  const guard=ctx.guard=recoveryGuard(env,ctx.sample);
  const call=(name,args,fn,proof)=>{
    // Resume from server-owned outputs. Proof checks and the independent critic still run.
    const saved=ctx.cache?.read(name,args);
    const output=guard.read(name,saved===undefined?fn:()=>saved,proof);
    events.push({name,args,output,ok:true});ctx.sample.tools=events.length;
    steps.push({name,state:'ok',order_id:args.order_id});
    return output;
  };
  steps.push({name:'decompose',state:'ok',sections:required});
  stage('orders');
  const orders=ids.map(order_id=>call('lookup_order',{order_id},()=>publicOrder(selectOrder(lab,order_id)),()=>publicOrder(selectOrder(lab,order_id))));
  stage('retrieve');
  const {result,candidates,hits}=ctx.cache?.search??retrievalAgent(task,orders);
  report('retrieval','select','命中 '+hits.length+' 条规则');
  steps.push({name:'retrieve',state:hits.length?'ok':'fallback',ids:hits.map(h=>h.id)});
  // Only this planner step can spend the model allowance. The worker already audited the snapshot.
  if(other)context.peerStatus=orders[1].status;
  const request=scope?.excluded?{...body,question:scope.positive}:body;
  stage('route',hits.length?'ok':'fallback');
  const decision=routingDecision(body,task);
  // Explicit memory commands are deterministic. The profile and stored frames stay out of provider prompts.
  if(context.selected)Object.assign(decision,{selected:'rules',policy:'rules',code:'memory'});
  const looping=branch||['react','hybrid'].includes(decision.policy);
  const {usage,mode,reason,calls,tokens,rawPlan,plan,routing,iteration}=await plannerAgent(task,activeQuestion,context.previous,orders,
    ()=>looping?runLoop(env,body,ctx,task,orders,lab,decision):chooseSections(env,request,ctx,{order:orders[0]},hits,decision));
  guard.sealPlan();
  report('planner','plan',mode==='deepseek'?'模型选择核验项':reason?'模型不可用，规则接管':'规则规划');
  const adjusted=!!rawPlan&&(rawPlan.join()!==plan.join()||!!iteration&&
    (iteration.rawGoals.length!==goals.length||goals.some(k=>!iteration.rawGoals.includes(k))));
  if(iteration)iteration.turns.push({actor:'local',action:'verify',items:[...plan,...goals],adjusted});
  steps.push({name:'plan',state:reason?'fallback':adjusted?'replan':'ok',sections:plan});
  ctx.sample.adjusted=adjusted;
  if(reason)guard.log('provider','rules');
  if(adjusted)guard.log('scope','replan');
  if(iteration?.turns.some(t=>t.value==='unavailable'))guard.log('probe','ledger');
  stage('rules',adjusted?'adjusted':'ok');
  const ruleText=refs=>({
    rule_id:refs[0].rule_id,text:refs.map(r=>'['+r.id+'] '+r.text).join(' ')
  });
  const lookup=refs=>call('lookup_rule',{ids:refs.map(r=>r.id)},()=>ruleText(refs),()=>ruleText(refs));
  const graph=task.direct?taskGraph(task,plan):null;
  const orderedGoals=graph?graph.map(n=>n.key).filter(key=>objectives.includes(key)):goals;
  const mission=Object.freeze({revision:lab.ledger.length,ids:Object.freeze(ids),goals:Object.freeze(orderedGoals),
    required:Object.freeze(required),plan:Object.freeze(plan)});
  let refs=ctx.cache?.refs??ruleAgent(task,orders,hits,plan);
  lookup(refs);
  stage('ledger');
  const {snapshots,summary}=ledgerAgent(lab,ids,orders,plan,call);
  report('ledger','read','读取 '+ids.length+' 笔订单 · 账本版本 '+mission.revision);
  let claims=ctx.cache?.claims??ledgerClaims(mission.goals,snapshots);
  // Test adapter is supplied only by the local runner. HTTP input cannot set this function.
  const harness=typeof env.OL_TEAM_LAB==='function'?env.OL_TEAM_LAB:null;
  // Keep the original source separate from the mutable draft, including the account and both order IDs.
  const seal=JSON.stringify({snapshots,summary});
  let review,rounds=0;
  for(;rounds<2;){
    rounds++;
    const draft={snapshots,summary,refs,claims};
    if(harness){
      const action=harness(draft,rounds);
      if(action==='single')break;
    }
    stage('critic');
    ctx.sample.rounds=rounds;ctx.sample.approved=false;
    if(JSON.stringify({snapshots:draft.snapshots,summary:draft.summary})!==seal)guard.stop('source_conflict');
    review=criticAgent(mission,draft);
    if(review.ok){
      ctx.sample.approved=true;
      report('critic','approve','从 '+review.checked+' 条流水独立复算，通过');
      break;
    }
    // Historical planning replays must reproduce the archived fail-closed outcome.
    if(env.OL_PLAN_V16&&review.disputed.length)guard.stop('source_conflict');
    if(rounds!==1)guard.stop('review_limit');
    guard.permit();
    stage('repair','retry');
    report('critic','return','缺少规则 '+review.missingRules.length+' 条，缺少计算 '+review.missingFacts.length+' 项，计算冲突 '+review.disputed.length+' 项');
    report('supervisor','retry','限定在当前快照内修复，随后重新复核');
    if(review.missingRules.length){
      guard.log('missing_rule','retrieve');
      refs=ruleAgent(task,orders,hits,plan,review.missingRules);
      lookup(refs);
      report('retrieval','repair','补查规则 '+review.missingRules.join('、'));
    }
    if(review.missingFacts.length||review.disputed.length){
      guard.log(review.disputed.length?'calculation':'missing_fact','recompute');
      claims=rebuildClaims(mission.goals,snapshots);
      report('ledger','repair','按原始成交和订单数量重新核算 '+mission.goals.length+' 项');
    }
  }
  requireThat(calls<=(iteration?.limits.turns??1)&&(review?.ok===true||(harness&&review===undefined)),'协作流程未通过核验。',409);
  stage('compose');
  report('supervisor','finish','复核 '+(review?rounds:0)+' 轮 · 模型请求 '+calls+' 次');
  const coverage=graph&&review?.ok?checkedDelivery(graph,plan,claims,snapshots,events,refs,scope.suppressed,
    typeof env.OL_DELIVERY_LAB==='function'?env.OL_DELIVERY_LAB:null):null;
  if(coverage?.repaired.length)guard.log('missing_output','render');
  if(coverage)report('critic','coverage','核验项覆盖 '+graph.length+' / '+graph.length+
    (coverage.repaired.length?' · 本地补全 '+coverage.repaired.length+' 项':''));
  const parts=[],each=other?plan.filter(k=>!['balance','fees'].includes(k)):plan;
  if(goals.length)parts.push(coverage?coverage.computed:renderClaims(claims,orders));
  let comparison;
  if(other){
    comparison={order_id:other,evidence:snapshots[1],...summary};
    const summaryText=comparisonText(plan,summary);
    if(summaryText)parts.push(summaryText);
  }
  if(coverage)parts.push(...coverage.blocks);
  else if(each.length)for(const e of snapshots)parts.push((other?e.order.order_id+' · '+e.order.symbol+'\n':'')+explain(e,each,scope?.suppressed));
  if(other&&!coverage){
    const common=plan.filter(k=>!each.includes(k));
    if(common.length)parts.push(explain(snapshots[0],common,scope?.suppressed));
  }
  if((scope&&hits.some(h=>h.id==='C1'))||/已成交的股票保留|可撤数量|可撤股/.test(expanded))parts.push(passages.find(c=>c.id==='C1').text);
  if((scope&&hits.some(h=>h.id==='C3'))||(/重复|两次|多次/.test(expanded)&&/退款|撤单|撤销|取消/.test(expanded)))parts.push(passages.find(c=>c.id==='C3').text);
  steps.push({name:'verify',state:'ok',revision:lab.ledger.length});
  return {run_id:rid,schema_version:2,simulation:true,status:'ok',order_id:oid,compare_order_id:other,question:q,
    started_at:new Date(start).toISOString(),completed_at:new Date().toISOString(),
    result:{status:'ok',answer:parts.join('\n\n'),mode,plan,raw_plan:rawPlan,usage,routing,comparison,iteration,
      recovery:guard.finish(),derived:claims,execution:coverage?{tasks:graph,repaired:coverage.repaired}:undefined,collaboration:{handoffs,goals,rounds:review?rounds:0,approved:!!review?.ok,checked:review?.checked||0},
      context:{inherited:context.inherited,revision_changed:context.revision_changed,memory:saveFocus(ctx,task,plan,goals,lab.ledger.length)},steps,
      rules:refs,retrieval:scope?{method:'scoped',expanded:expanded!==scope.positive,candidates,
        selected:hits.map(h=>h.id),limit:result.limit,excluded:scope.excluded,supplements:refs.filter(r=>r.score==null).map(r=>r.id)}:
        {method:'hybrid',expanded:expanded!==normalized,candidates},
      trace:steps.map(x=>x.name),model:mode==='deepseek'?(usage.model||MODEL):'rules',reason,events,evidence:snapshots[0],
      citations:[...new Set(refs.map(x=>x.rule_id))],metrics:{tool_calls:events.length,external_calls:calls,tokens,
        retries:steps.filter(x=>x.state==='retry').length,duration_ms:Date.now()-start}}};
}
