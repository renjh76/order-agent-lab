// Only bounded, local actions are available here. No database writes, model or HTTP retries.
function recoveryGuard(env,sample){
  const actions=[];
  const log=(issue,action,tool)=>actions.push({issue,action,...(tool?{tool}:{})});
  const meter=()=>[sample.external||0,(sample.usage?.input||0)+(sample.usage?.output||0)];
  let planned;
  function sealPlan(){planned=meter()}
  const finish=state=>{
    const [calls,tokens]=meter();
    const [paid,used]=planned??[calls,tokens];
    const record={v:1,state:state||(actions.length?'recovered':'clean'),actions,
      extra_calls:calls-paid,extra_tokens:tokens-used};
    if(!state)requireThat(calls===paid&&tokens===used,'纠错过程超出模型预算，已停止核验。',409);
    sample.recovery=record;
    return record;
  };
  function stop(issue){
    log(issue,'stop');finish('stopped');sample.approved=false;
    throw new Problem(409,issue==='stale'?'核验期间账本或会话已变化，请刷新后重新查询。':'核验未通过，未生成答复。请核对订单和账本后重试。');
  }
  function permit(){
    // Offline ablation uses the same detector but stops before corrective work.
    if(typeof env.OL_STOP_LAB==='function'&&env.OL_STOP_LAB())stop('control');
  }
  let switched=false;
  function read(name,fn,proof){
    let value,issue='missing_read';
    try{
      value=fn();
      if(typeof env.OL_READ_LAB==='function')value=env.OL_READ_LAB(name,structuredClone(value));
    }catch(err){
      if(err instanceof Problem||!proof||!['TimeoutError','AbortError'].includes(err?.name))throw err;
      value=null;issue='timeout';
    }
    if(value==null){
      if(!proof)stop('no_source');
      if(switched)stop('read_limit');
      permit();switched=true;log(issue,'snapshot',name);
      value=proof();
      if(value==null)stop('no_source');
    }else if(proof&&JSON.stringify(value)!==JSON.stringify(proof()))stop('tool_conflict');
    return value;
  }
  function reject(stage){
    if(sample.recovery?.state==='stopped')return;
    log(({critic:'source_conflict',compose:'delivery_conflict',repair:'repair_failed'})[stage]||'tool_conflict','stop');
    finish('stopped');sample.approved=false;
  }
  return {log,finish,stop,permit,read,reject,sealPlan};
}
// A third path for disputed *derived* values only. Do not trust the previous
// calculation or copy the critic's expected values. Rebuild from raw fills and
// cancelled quantities, with integer division for half-up rounding.
function rebuildClaims(goals,snapshots){
  let initial=0,spent=0,filled=0,improved=0,refund=0,reserved=0;
  for(const {order:o,audit} of snapshots){
    const limit=price(o.limit_price);
    initial+=limit*o.quantity;
    refund+=limit*o.cancelled_quantity;
    reserved+=limit*o.open_quantity;
    for(const f of audit.fills){
      const p=price(f.price);
      filled+=f.quantity;spent+=p*f.quantity;improved+=(limit-p)*f.quantity;
    }
  }
  requireThat(initial===spent+improved+refund+reserved,'重算结果不平衡，已停止核验。',409);
  const total=improved+refund;
  const facts={
    average:{spent:money(spent),quantity:filled,price:filled?money(Number((BigInt(spent)*2n+BigInt(filled))/(2n*BigInt(filled)))):null},
    released:{improved:money(improved),refund:money(refund),total:money(total)},
    allocation:{initial:money(initial),spent:money(spent),reserved:money(reserved),released:money(total)}
  };
  return Object.fromEntries(goals.map(k=>[k,facts[k]]));
}
function snapshotRead(e,name){
  const o=e.order;
  if(name==='list_fills')return e.audit.fills;
  if(name==='check_refund')return {count:Number(o.cancelled_quantity>0),released:o.cancel_released};
  return e.cash;
}
