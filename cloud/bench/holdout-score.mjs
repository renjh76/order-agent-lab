// Independent arithmetic. No imports from the service, its prompts or its ledger.
import assert from 'node:assert/strict';
const amount=x=>(x/100).toFixed(2);
const words=x=>x?x.split(' '):[];
export function oracle(deck,card){
  const [id,scope,,target,goals,refs,prior]=card;
  if(['clarify','reject'].includes(target))return {id,action:target,plan:[],goals:[],refs:[],checks:[]};
  const orders=[...scope].map(k=>{
    const [,n,p,items,cancel]=deck.fixtures[k];
    const fills=prior&&k==='B'?[...items,deck.followFill]:items;
    const shares=fills.reduce((s,[n])=>s+n,0),spent=fills.reduce((s,[n,v])=>s+n*v,0);
    return {n,p,shares,spent,initial:n*p,open:cancel?0:n-shares,improved:p*shares-spent,
      frozen:cancel?0:p*(n-shares),refund:cancel?p*(n-shares):0};
  });
  const pair=orders.length===2,first=orders[0],sum=k=>orders.reduce((n,r)=>n+r[k],0);
  const cash=k=>amount(sum(k)),released=amount(sum('refund')+sum('improved'));
  const checks=[];
  for(const key of words(target)){
    if(key==='status')checks.push(pair?'成交合计 '+sum('shares')+' 股':'已成交 '+first.shares+' 股，待成交 '+first.open+' 股');
    if(key==='frozen')checks.push((pair?'剩余冻结合计 ':'当前剩余冻结 ')+cash('frozen')+' 元');
    if(key==='fills')checks.push((pair?'支出合计 ':'，支出 ')+cash('spent')+' 元');
    if(key==='fees')checks.push('费用为 0.00 元');
    if(key==='price')checks.push('限价 '+amount(first.p)+' 元是买入的价格上限');
    if(key==='refund')checks.push((pair?'撤单退回合计 ':' = ')+cash('refund')+' 元');
  }
  const derived={};
  for(const key of words(goals)){
    if(key==='average'){
      const price=amount(Math.round(sum('spent')/sum('shares')));
      derived.average={price,quantity:sum('shares'),spent:cash('spent')};
      checks.push('成交均价 '+price+' 元/股');
    }
    if(key==='released'){
      derived.released={improved:cash('improved'),refund:cash('refund'),total:released};
      checks.push('合计释放 '+released+' 元');
    }
    if(key==='allocation'){
      derived.allocation={initial:cash('initial'),spent:cash('spent'),reserved:cash('frozen'),released};
      checks.push('初始冻结 '+cash('initial')+' 元 ＝ 成交支出 '+cash('spent')+' 元 ＋ 剩余冻结 '+cash('frozen')+' 元 ＋ 已释放 '+released+' 元');
    }
  }
  return {id,action:'answer',plan:words(target),refs:words(refs),goals:words(goals),checks,derived,orders};
}
export function judge(gold,status,body,ctx){
  const r=body.record?.result,issues=new Set(),add=k=>issues.add(k);
  const action=status===200&&r?'answer':status===422&&body.options?.length?'clarify':
    [400,403].includes(status)&&body.error?'reject':'error';
  const plan=r?.plan||[],goals=Object.keys(r?.derived||{}),refs=r?.rules?.map(x=>x.id)||[];
  const missing=gold.plan.filter(x=>!plan.includes(x)),extra=plan.filter(x=>!gold.plan.includes(x));
  const absent=gold.checks.filter(text=>!r?.answer.includes(text)),missingRefs=gold.refs.filter(x=>!refs.includes(x));
  if(action!==gold.action)add('action');
  if(ctx.blocked)add('would_call');
  if(gold.action==='answer'&&r){
    if(r.routing.fallback)add('fallback');
    if(missing.length||gold.goals.some(k=>!goals.includes(k)))add('missing');
    if(extra.length||goals.some(k=>!gold.goals.includes(k)))add('extra');
    if(missingRefs.length)add('reference');
    if(absent.length&&!issues.has('missing'))add('text');
    if(!r.collaboration.approved)add('review');
    if(ctx.inherit&&(!r.context.inherited||!r.context.revision_changed))add('context');
    const evidence=[r.evidence,...(r.comparison?[r.comparison.evidence]:[])];
    assert.equal(evidence.length,ctx.ids.length,'order scope');
    for(const [i,e] of evidence.entries()){
      const o=e.order,x=gold.orders[i];
      assert.equal(o.order_id,ctx.ids[i],'wrong order');
      assert.ok(e.audit.ledger.every(y=>y.order_id===ctx.ids[i]),'mixed evidence');
      if(e.revision!==ctx.revision||!e.cash.consistent)add('evidence');
      if(o.filled_quantity!==x.shares||o.open_quantity!==x.open||o.spent!==amount(x.spent)||
        o.reserved!==amount(x.frozen)||o.cancel_released!==amount(x.refund)||
        o.price_improvement_released!==amount(x.improved))add('numeric');
    }
    for(const k of gold.goals)if(r.derived[k]&&Object.entries(gold.derived[k]).some(([field,v])=>r.derived[k][field]!==v))add('numeric');
  }
  return {ok:!issues.size,action,status,plan,goals,issues:[...issues],
    ...(action==='answer'&&gold.action==='answer'?{missing,extra,absent,missingRefs}:{}),
    ...(!r&&body.error?{reason:body.error}:{}),path:ctx.blocked?'blocked':r?.routing.actual||'none'};
}
export function interval(k,n){
  if(!n)return null;
  const p=k/n,z=1.959963984540054,d=1+z*z/n;
  const m=(p+z*z/(2*n))/d,half=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d;
  return [m-half,m+half].map(v=>Math.round(v*1000)/10);
}
export function summarize(rows){
  const score=(a,k)=>{
    const pass=a.filter(t=>t[k].ok).length;
    return {pass,n:a.length,interval:interval(pass,a.length),calls:a.filter(t=>t[k].path==='deepseek-flash').length};
  };
  const pairs=(a,b)=>rows.filter(t=>t[a].ok&&!t[b].ok).map(t=>t.id);
  const groups={};
  for(const g of ['S','M','T','C','X']){
    const a=rows.filter(t=>t.id.startsWith(g));
    groups[g]=score(a,'auto');
  }
  return {rules:score(rows,'rules'),auto:score(rows,'auto'),...(rows[0]?.fixed?{fixed:score(rows,'fixed')}:{}),groups,
    gained:pairs('auto','rules'),lost:pairs('rules','auto'),
    failed:rows.filter(t=>!t.auto.ok).map(t=>t.id)};
}
