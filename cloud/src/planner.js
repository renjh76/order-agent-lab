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
function decompose(q){
  // Product names describe the order, not necessarily a price question.
  const subject=q.replace(/限价(?:委托|订单|买单|单)/g,'委托');
  const plan=topics.map(([key,regex])=>[key,subject.search(regex)]).filter(([,pos])=>pos>=0)
    .sort((a,b)=>a[1]-b[1]).map(([key])=>key);
  if(plan.includes('refund')&&/只退|少退|只回|为何|为什么|少了|剩下的钱/.test(q)&&!plan.includes('fills'))plan.push('fills');
  if(!plan.length&&/成交/.test(q))plan.push('status','fills');
  return plan;
}
function inspectQuestion(body,lab,archive=false){
  const {order_id:oid,compare_order_id:other,question}=body;
  const original=validateInput(question,oid,other);
  const focus=archive?null:topicScope(original);
  const q=focus?.positive??original;
  selectOrder(lab,oid);
  if(other!==undefined){
    requireThat(typeof other==='string'&&/^O-\d{6,10}$/.test(other)&&other!==oid,'请选择两笔不同的订单。');
    selectOrder(lab,other);
  }
  if(focus?.excluded&&!scopePlan(expandQuestion(q)).length)
    clarify('请说明还需要核对哪一项。',['查看订单状态','查询成交支出','核对账户余额']);
  const scope=q.replace(/(?:两笔|第二笔|另一笔|哪一?笔)(?:成交|流水|退款|支出明细)/g,'明细');
  const wantsTwo=/两笔|两单|两个订单|这俩|对比|比较|另一笔|第二笔|上一单|哪一?笔|两张/.test(scope);
  if(wantsTwo&&!other)clarify('先在「对比订单」里选择另一笔，再查询两单。',['比较两单的成交支出和剩余冻结','比较两单的状态']);
  if(!isRepeat(q)&&!(archive?decompose:scopePlan)(expandQuestion(q)).length){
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
  const scope=env.OL_RAG_V14?null:topicScope(context.resolved);
  const normalized=context.resolved.normalize('NFKC').replace(/\s/g,'');
  const expanded=expandQuestion(scope?.positive??normalized);
  const required=isRepeat(q)?context.previous:(scope?scopePlan:decompose)(expanded);
  const ids=other?[oid,other]:[oid];
  const call=(name,args,fn)=>{
    const output=fn();
    events.push({name,args,output,ok:true});
    steps.push({name,state:'ok',order_id:args.order_id});
    return output;
  };
  steps.push({name:'decompose',state:'ok',sections:required});
  const orders=ids.map(order_id=>call('lookup_order',{order_id},()=>publicOrder(selectOrder(lab,order_id))));
  const relevant=orders.find(o=>o.cancelled_quantity)||orders[0];
  const result=scope?scopedSearch(normalized,relevant,scope):null;
  const candidates=result?.candidates??hybrid(expanded);
  const hits=result?.hits??applicable(expanded,candidates,relevant);
  steps.push({name:'retrieve',state:hits.length?'ok':'fallback',ids:hits.map(h=>h.id)});
  // Check accounting before spending the single model allowance.
  if(other)context.peerStatus=orders[1].status;
  const request=scope?.excluded?{...body,question:scope.positive}:body;
  const {usage,mode,reason,calls,tokens,rawPlan}=await chooseSections(env,request,ctx,{order:orders[0]},hits);
  const plan=planSections(q,context.previous,required,rawPlan,orders);
  if(scope?.excluded&&scope.suppressed.has('F2')&&!required.includes('fills')&&plan.includes('fills'))
    plan.splice(plan.indexOf('fills'),1);
  const adjusted=!!rawPlan&&rawPlan.join()!==plan.join();
  steps.push({name:'plan',state:reason?'fallback':adjusted?'replan':'ok',sections:plan});
  let refs=related(expanded,plan,hits,orders[0]);
  if(other){
    for(const ref of related(expanded,plan,hits,orders[1]))if(!refs.some(x=>x.id===ref.id))refs.push(ref);
  }
  if(scope?.excluded){
    const direct=refs.filter(r=>!scope.suppressed.has(r.id));
    if(direct.length)refs=direct;
  }
  call('lookup_rule',{ids:refs.map(r=>r.id)},()=>({
    rule_id:refs[0].rule_id,text:refs.map(r=>'['+r.id+'] '+passages.find(p=>p.id===r.id).text).join(' ')
  }));
  const snapshots=ids.map((order_id,i)=>{
    const args={order_id},order=orders[i];
    const e=evidence(lab,order_id);
    if(plan.includes('fills'))call('list_fills',args,()=>confirmFills(order,e.audit.fills));
    if(plan.includes('refund'))call('check_refund',args,()=>confirmReleases(order,e.audit.ledger));
    call('reconcile_cash',args,()=>{
      requireThat(e.revision===lab.ledger.length&&e.cash.consistent&&
        order.quantity*price(order.limit_price)===cents(order.spent)+cents(order.reserved)+cents(order.cancel_released)+cents(order.price_improvement_released),
        '资金分解不一致，已停止核验。',409);
      return e.cash;
    });
    return e;
  });
  const parts=[],each=other?plan.filter(k=>!['balance','fees'].includes(k)):plan;
  let comparison;
  if(other){
    const summary=call('compare_orders',{order_ids:ids},()=>compareOrders(...orders));
    comparison={order_id:other,evidence:snapshots[1],...summary};
    const summaryText=comparisonText(plan,summary);
    if(summaryText)parts.push(summaryText);
  }
  if(each.length)for(const e of snapshots)parts.push((other?e.order.order_id+' · '+e.order.symbol+'\n':'')+explain(e,each,scope?.suppressed));
  if(other){
    const common=plan.filter(k=>!each.includes(k));
    if(common.length)parts.push(explain(snapshots[0],common,scope?.suppressed));
  }
  if((scope&&hits.some(h=>h.id==='C1'))||/已成交的股票保留|可撤数量|可撤股/.test(expanded))parts.push(passages.find(c=>c.id==='C1').text);
  if((scope&&hits.some(h=>h.id==='C3'))||(/重复|两次|多次/.test(expanded)&&/退款|撤单|撤销|取消/.test(expanded)))parts.push(passages.find(c=>c.id==='C3').text);
  steps.push({name:'verify',state:'ok',revision:lab.ledger.length});
  return {run_id:rid,schema_version:2,simulation:true,status:'ok',order_id:oid,compare_order_id:other,question:q,
    started_at:new Date(start).toISOString(),completed_at:new Date().toISOString(),
    result:{status:'ok',answer:parts.join('\n\n'),mode,plan,raw_plan:rawPlan,usage,comparison,
      context:{inherited:context.inherited,revision_changed:context.revision_changed},steps,
      rules:refs,retrieval:scope?{method:'scoped',expanded:expanded!==scope.positive,candidates,
        selected:hits.map(h=>h.id),limit:result.limit,excluded:scope.excluded,supplements:refs.filter(r=>r.score==null).map(r=>r.id)}:
        {method:'hybrid',expanded:expanded!==normalized,candidates},
      trace:steps.map(x=>x.name),model:mode==='deepseek'?MODEL:'rules',reason,events,evidence:snapshots[0],
      citations:[...new Set(refs.map(x=>x.rule_id))],metrics:{tool_calls:events.length,external_calls:calls,tokens,
        retries:steps.filter(x=>x.state==='retry').length,duration_ms:Date.now()-start}}};
}
