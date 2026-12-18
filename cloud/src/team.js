// Message contracts: task -> selected rules -> planned tools -> facts -> review.
// Only the planner may request a model. Neither specialists nor the reviewer receive its credentials.
const objectives=['released','allocation','average'];
function requestedCalculations(question){
  const q=question.replace(/\s/g,'');
  const combined=/(?:价差|差价|差额)/.test(q)&&/(?:撤单|退款|撤销|退回)/.test(q)&&
    /(?:价差|差价|差额|退款|退回|撤单).{0,14}(?:加起来|合并|加上|合起来|一共释放|总共释放|共解冻)/.test(q);
  const allocation=/(?:资金|冻结|冻结款).{0,10}(?:去向|分解|分配|拆分|去哪|花在哪)|最初冻结.{0,20}对得上/.test(q);
  const released=combined||/(?:累计|总共|合计|共计|一共|总计)(?:释放|解冻)|(?:释放|解冻)(?:的)?(?:资金|金额)?(?:合计|总额|总计)/.test(q)&&
    (!/价差|差价|撤单|退款/.test(q)||/价差|差价/.test(q)&&/撤单|退款/.test(q));
  const average=/(?:成交|买入|加权)?均价|平均(?:每股|成交价|买入价)|每股平均|一股平均|平均一股/.test(q);
  return objectives.filter(k=>({released:released||allocation,allocation,average})[k]);
}
function plannerTask(q,context,archive,legacyFill=false,legacyPlan=false){
  const normalized=context.resolved.normalize('NFKC').replace(/\s/g,'');
  const scope=archive?null:topicScope(normalized);
  const expanded=expandQuestion(scope?.positive??normalized);
  const repeated=isRepeat(q);
  if(!archive&&!legacyFill&&!legacyPlan){
    const intent=repeated?{required:[...context.previous],goals:[...context.previousGoals],direct:[],previous:[...context.previous,...context.previousGoals]}:compileIntents(scope,context);
    return {normalized,scope,expanded,...intent};
  }
  const goals=archive?[]:repeated?context.previousGoals:requestedCalculations(scope.positive);
  // A concrete computation already determines the tools. Avoid turning "成交均价"
  // into a status query that gets inherited by every subsequent turn.
  const required=new Set(repeated?context.previous:scope?
    scopePlan(expanded,legacyFill||!goals.length):decompose(expanded));
  if(goals.length)required.add('fills');
  if(goals.includes('released'))required.add('refund');
  if(goals.includes('allocation'))required.add('frozen');
  return {normalized,scope,expanded,goals,required:[...required]};
}
async function plannerAgent(task,q,previous,orders,select){
  const selection=await select();
  const {required,scope}=task;
  const plan=planSections(q,previous,required,selection.rawPlan,task.branch?[]:orders);
  if(scope?.excluded&&scope.suppressed.has('F2')&&!required.includes('fills')&&plan.includes('fills'))
    plan.splice(plan.indexOf('fills'),1);
  return {...selection,plan};
}
function retrievalAgent(task,orders){
  const {normalized,scope,expanded}=task;
  const relevant=orders.find(o=>o.cancelled_quantity)||orders[0];
  const result=scope?scopedSearch(normalized,relevant,scope):null;
  const candidates=result?.candidates??hybrid(expanded);
  return {result,candidates,hits:result?.hits??applicable(expanded,candidates,relevant)};
}
function ruleAgent(task,orders,hits,plan,missing=[]){
  const refs=new Map();
  for(const order of orders)for(const ref of related(task.expanded,plan,hits,order))refs.set(ref.id,ref);
  for(const id of missing){
    const p=passages.find(x=>x.id===id);
    requireThat(p,'缺少可验证规则，已停止核验。',409);
    refs.set(id,{id,rule_id:p.rule_id,text:p.text,score:null});
  }
  const all=[...refs.values()];
  const direct=all.filter(r=>!task.scope?.suppressed.has(r.id));
  return direct.length?direct:all;
}
function ledgerClaims(goals,snapshots,dependencies={}){
  // Compute from order totals in cents. Critic uses a separate event-by-event path.
  const sum=f=>snapshots.reduce((s,e)=>s+f(e.order),0);
  const values={};
  for(const goal of goals){
    if(goal==='released'){
      const improved=sum(o=>cents(o.price_improvement_released)),refund=sum(o=>cents(o.cancel_released));
      values.released={improved:money(improved),refund:money(refund),total:money(improved+refund)};
    }
    if(goal==='allocation'){
      values.allocation={initial:money(sum(o=>o.quantity*price(o.limit_price))),spent:money(sum(o=>cents(o.spent))),
        reserved:money(sum(o=>cents(o.reserved))),released:(values.released??dependencies.released).total};
    }
    if(goal==='average'){
      const spent=sum(o=>cents(o.spent)),quantity=sum(o=>o.filled_quantity);
      values.average={spent:money(spent),quantity,price:quantity?money(Math.floor((2*spent+quantity)/(2*quantity))):null};
    }
  }
  return values;
}
function renderClaims(values,orders){
  const {released:r,allocation:a,average:v}=values,lines=[];
  if(r)lines.push('合计释放 '+r.total+' 元，其中成交价差 '+r.improved+' 元，撤单退回 '+r.refund+' 元。');
  if(a)lines.push('初始冻结 '+a.initial+' 元 ＝ 成交支出 '+a.spent+' 元 ＋ 剩余冻结 '+a.reserved+' 元 ＋ 已释放 '+a.released+' 元。');
  if(v)lines.push(v.quantity?'成交均价 '+v.price+' 元/股（支出 '+v.spent+' 元 ÷ 已成交 '+v.quantity+' 股，按分四舍五入）。':'尚无成交，暂无成交均价。');
  if(v&&orders.length===2&&orders[0].symbol!==orders[1].symbol)
    lines.push('两笔模拟代码不同，均价仅表示合并支出除以已成交股数，不能作为单只证券的成本价。');
  return lines.length?(orders.length===2?'所选两单合并核算':'本单核算')+'\n'+lines.join('\n'):'';
}
function ledgerAgent(lab,ids,orders,plan,call){
  const snapshots=ids.map((order_id,i)=>{
    const args={order_id},order=orders[i],e=evidence(lab,order_id);
    if(plan.includes('fills'))call('list_fills',args,()=>confirmFills(order,e.audit.fills),()=>snapshotRead(e,'list_fills'));
    if(plan.includes('refund'))call('check_refund',args,()=>confirmReleases(order,e.audit.ledger),()=>snapshotRead(e,'check_refund'));
    call('reconcile_cash',args,()=>{
      requireThat(e.revision===lab.ledger.length&&e.cash.consistent&&
        order.quantity*price(order.limit_price)===cents(order.spent)+cents(order.reserved)+cents(order.cancel_released)+cents(order.price_improvement_released),
        '资金分解不一致，已停止核验。',409);
      return e.cash;
    },()=>snapshotRead(e,'reconcile_cash'));
    return e;
  });
  const summary=ids.length===2?call('compare_orders',{order_ids:ids},()=>compareOrders(...orders),()=>compareOrders(...snapshots.map(s=>s.order))):null;
  return {snapshots,summary};
}
function criticAgent({revision,ids,goals,required,plan},draft){
  const {snapshots,summary,refs,claims}=draft;
  const check=ok=>requireThat(ok,'独立复核发现证据不一致，已停止回答。',409);
  check(snapshots.length===ids.length&&Boolean(summary)===(ids.length===2));
  check(plan.length===new Set(plan).size&&required.every(k=>plan.includes(k)));
  const lines=new Set(),sums={initial:0,spent:0,held:0,improved:0,refund:0,quantity:0};
  for(const [i,e] of snapshots.entries()){
    const o=e.order,oid=ids[i];
    check(e.revision===revision&&o.order_id===oid&&e.cash.consistent&&e.audit.ledger.length);
    const fills=new Map(e.audit.fills.map(f=>[f.id,f]));
    check(fills.size===e.audit.fills.length);
    let initial=0,spent=0,held=0,improved=0,refund=0,quantity=0,last=0;
    for(const row of e.audit.ledger){
      const a=cents(row.available_delta),h=cents(row.frozen_delta),s=cents(row.spent_delta);
      check(row.order_id===oid&&!lines.has(row.id)&&row.id>last&&row.id<=revision&&a+h+s===0&&!refund);
      lines.add(row.id);last=row.id;
      if(row.event==='RESERVE'){
        check(!initial&&h===price(o.limit_price)*o.quantity&&s===0);initial=h;
      }else if(row.event==='FILL'){
        const f=fills.get(row.id);
        check(f?.order_id===oid&&f.quantity>0&&s===price(f.price)*f.quantity&&-h===price(o.limit_price)*f.quantity&&a>=0);
        fills.delete(row.id);quantity+=f.quantity;improved+=a;
      }else{
        check(row.event==='CANCEL'&&s===0&&a===held&&a>0);refund=a;
      }
      held+=h;spent+=s;check(held>=0);
    }
    check(!fills.size&&quantity===o.filled_quantity&&o.quantity===quantity+o.cancelled_quantity+o.open_quantity);
    check(money(spent)===o.spent&&money(held)===o.reserved&&money(refund)===o.cancel_released&&money(improved)===o.price_improvement_released);
    check(initial===held+spent+improved+refund);
    for(const [k,v] of Object.entries({initial,spent,held,improved,refund,quantity}))sums[k]+=v;
  }
  const {initial,spent,held,improved,refund,quantity}=sums;
  if(summary){
    for(const [key,total] of Object.entries({spent,reserved:held,price_improvement_released:improved,cancel_released:refund,filled_quantity:quantity})){
      const format=key==='filled_quantity'?v=>v:money;
      const [x,y]=snapshots.map(e=>key==='filled_quantity'?e.order[key]:cents(e.order[key]));
      check(summary.totals[key]===format(total)&&summary.leaders[key].difference===format(Math.abs(x-y))&&
        summary.leaders[key].order_id===(x===y?null:ids[x>y?0:1]));
    }
  }
  const expected={
    released:{improved:money(improved),refund:money(refund),total:money(refund+improved)},
    allocation:{initial:money(initial),spent:money(spent),reserved:money(held),released:money(initial-held-spent)},
    average:{spent:money(spent),quantity,price:quantity?money(Math.trunc(spent/quantity)+Number(2*(spent%quantity)>=quantity)):null}
  };
  const disputed=[];
  for(const [key,data] of Object.entries(claims)){
    check(goals.includes(key));
    if(JSON.stringify(data)!==JSON.stringify(expected[key]))disputed.push(key);
  }
  check(refs.every(r=>passages.some(p=>p.id===r.id&&p.text===r.text&&p.rule_id===r.rule_id)));
  const rules=new Set();
  if(goals.length)rules.add('F2');
  if(goals.includes('released'))rules.add('C2');
  if(goals.includes('allocation'))rules.add('K2');
  const missingRules=[...rules].filter(id=>!refs.some(r=>r.id===id));
  const missingFacts=goals.filter(k=>!Object.hasOwn(claims,k));
  return {missingRules,missingFacts,disputed,checked:lines.size,ok:!missingRules.length&&!missingFacts.length&&!disputed.length};
}
