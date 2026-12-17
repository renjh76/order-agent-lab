// Bounded action/observation protocol. The provider sees an enum, never the
// selected order, a balance, tool arguments, tool source code or free-form reasoning.
const loopLimits=Object.freeze({turns:3,tokens:3800,output:96,ms:18000});
const checkNames={'有成交':'filled','已经成交':'filled','已成交':'filled','已经有成交':'filled','有过成交':'filled',
  '已撤单':'cancelled','已经撤单':'cancelled','撤单了':'cancelled','还有冻结':'held','有冻结':'held','仍有冻结':'held'};
function branchSpec(q){
  const compact=q.normalize('NFKC').replace(/\s/g,'');
  if(!/否则|不然|^(?:如果|假如|要是|若)(?:这笔订单|这单|本单)?(?:已经有成交|有过成交|有成交|已经成交|已成交|已撤单|已经撤单|撤单了|还有冻结|仍有冻结|有冻结)/.test(compact))return null;
  const m=compact.match(/^(?:如果|假如|要是|若)(?:这笔订单|这单|本单)?(已经有成交|有过成交|有成交|已经成交|已成交|已撤单|已经撤单|撤单了|还有冻结|仍有冻结|有冻结)(?:金额|资金|款)?[,;]?(?:就|则)?(.+?)[,;。]?(?:否则|不然)[,;]?(.+?)["。!?]*$/);
  if(!m||[m[2],m[3]].some(x=>/如果|假如|要是|否则|不然|^若/.test(x)))
    clarify('请明确一个订单条件和两种处理方式。',['如果有成交，就算成交均价，否则只看冻结。','如果已撤单，就看退款，否则查待成交股数。']);
  return {test:checkNames[m[1]],yes:m[2],no:m[3]};
}
function branchTask(q,ctx,body,lab){
  const question=ctx.repeatBranch||q,spec=branchSpec(question);
  if(!spec)return null;
  if(body.compare_order_id)clarify('条件查询一次只核验一笔订单。',['比较两单成交金额','比较两单待成交数量']);
  const arms=[];
  for(const part of [spec.yes,spec.no]){
    validateInput(part,body.order_id);
    if(/两单|两笔订单|另一单|另一笔|上一单|第二单|第二笔订单|比较|对比/.test(part)||isRepeat(part)||addsToLast(part))
      clarify('请给出当前这一笔订单的两个明确查询项。',['查询成交股数','查询当前冻结']);
    const t=compileIntents(topicScope(part));
    arms.push(t.direct);
    if(!t.required.length)clarify('条件中的查询项不够明确。',['查询订单状态','查询成交均价']);
  }
  const o=publicOrder(selectOrder(lab,body.order_id));
  const truth={filled:o.filled_quantity>0,cancelled:o.cancelled_quantity>0,held:cents(o.reserved)>0}[spec.test];
  return {test:spec.test,truth,question,when:{test:spec.test,yes:arms[0],no:arms[1]},chosen:truth?spec.yes:spec.no};
}
function probeFact(source,test,lab,order){
  if(source==='order')return {filled:order.filled_quantity>0,cancelled:order.cancelled_quantity>0,held:cents(order.reserved)>0}[test];
  const rows=publicLedger(lab).filter(r=>r.order_id===order.order_id);
  if(test==='held')return rows.reduce((v,r)=>v+cents(r.frozen_delta),0)>0;
  return rows.some(r=>r.event===(test==='filled'?'FILL':'CANCEL'));
}
const actionSystem='你是模拟订单的只读规划器。每轮只输出一个JSON对象，无解释和金额。条件问题必须先查条件，按返回布尔值选择唯一分支。'+
  '检查格式 {"action":"probe","test":"filled","source":"order"}。test只可用filled有成交、cancelled已撤单、held有冻结。先查order，若unavailable仅可改查ledger。'+
  '已得到条件结果或没有条件时直接提交 {"action":"finish","items":["status"]}。items只列所问各项，不加背景，不能执行交易。'+
  'status股数和状态，fills支出与价差，refund撤单退款，price限价，frozen冻结，fees费用，balance账户余额，average成交均价，released合计释放，allocation初始冻结去向。';
function actionPayload(question,observations){
  return {model:MODEL,thinking:{type:'disabled'},temperature:0,stream:false,max_tokens:loopLimits.output,
    response_format:{type:'json_object'},messages:[{role:'system',content:actionSystem},
      {role:'user',content:JSON.stringify({question:question.replace(/[oｏＯ]\s*[-－]\s*(?:[0-9０-９]\s*){6,10}/ig,'本单'),observations})}]};
}
function validateAction(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const {action,test,source,items}=value;
  if(action==='probe')return Object.keys(value).length===3&&['filled','cancelled','held'].includes(test)&&['order','ledger'].includes(source);
  return action==='finish'&&Object.keys(value).length===2&&Array.isArray(items)&&items.length>0&&items.length<=10&&
    items.every(k=>sections.includes(k)||objectives.includes(k))&&new Set(items).size===items.length;
}
async function runLoop(env,body,ctx,task,orders,lab,decision){
  const {policy,selected}=decision,s=ctx.sample,c=task.branch;
  const turns=[],observations=[],readings=[],start=Date.now(),calls=[];
  const multi=policy==='react';
  const limit=multi?loopLimits.turns:1;
  const record={policy,turns,limits:{...loopLimits,turns:selected==='rules'?0:limit}};
  s.route=decision;
  let observed=false,rawPlan=null,rawGoals=[],tokens=0,stop='',valid=0;
  const probe=(source,actor)=>{
    const test=c.test;
    span(s,'probe');
    // Test-only injection is a function on the isolated Worker environment, never a request field.
    const down=source==='order'&&typeof env.OL_PROBE_LAB==='function'&&env.OL_PROBE_LAB();
    const value=down?'unavailable':probeFact(source,test,lab,orders[0]);
    requireThat(down||value===c.truth,'订单条件与账本不一致。',409);
    const obs={source,test,value};
    observations.push(obs);turns.push({actor,action:'probe',...obs});
    s.probes=observations.length;
    if(!down)observed=true;
  };
  const resolveLocal=()=>{
    if(c&&!observed){
      if(!observations.length)probe('order','local');
      if(!observed)probe('ledger','local');
    }
  };
  if(policy!=='react')resolveLocal();
  const noteFailure=code=>{stop=code;return null};
  async function request(){
    const round=calls.length+1;
    const payload=actionPayload(c?.question??(isRepeat(body.question)?task.normalized:body.question),observations);
    const wire=JSON.stringify(payload);
    // UTF-8 bytes plus framing is a conservative preflight estimate; enforce metered totals too.
    if(tokens+new TextEncoder().encode(wire).length+160+payload.max_tokens>loopLimits.tokens)return noteFailure('token_limit');
    if(!env.DEEPSEEK_API_KEY)return noteFailure('disabled');
    if(Date.now()-start>=loopLimits.ms)return noteFailure('timeout');
    span(s,'budget');
    if(!await reserve(ctx,round===1?body.request_id:body.request_id+':step:'+round))return noteFailure('quota');
    const row={valid:false,usage:null};calls.push(row);s.model_calls=calls;s.external=round;
    span(s,'provider');
    try{
      const response=await fetch('https://api.deepseek.com/chat/completions',{method:'POST',redirect:'manual',
        signal:AbortSignal.timeout(Math.max(1,Math.min(12000,loopLimits.ms-(Date.now()-start)))),
        headers:{'Content-Type':'application/json','User-Agent':'OrderLab/1.13','Authorization':'Bearer '+env.DEEPSEEK_API_KEY.trim()},body:wire});
      if(!response.ok)return noteFailure('provider_'+response.status+'_provider');
      const data=await response.json(),u=data.usage;
      const meter=usageSummary({input:u?.prompt_tokens,output:u?.completion_tokens,hit:u?.prompt_cache_hit_tokens},MODEL);
      if(!meter||!meter.input||!meter.output)return noteFailure('usage_unknown');
      row.usage=meter;readings.push(meter);tokens+=meter.input+meter.output;
      if(tokens>loopLimits.tokens||meter.output>payload.max_tokens)return noteFailure('token_limit');
      let action;
      try{action=JSON.parse(data.choices[0].message.content)}catch{return noteFailure('evidence')}
      if(!validateAction(action))return noteFailure('evidence');
      return action;
    }catch(e){return noteFailure(['AbortError','TimeoutError'].includes(e.name)?'timeout':'unavailable')}
    finally{span(s,'plan',stop?'fallback':'ok')}
  }
  if(selected!== 'rules'){
    for(let step=0;step<limit;step++){
      const next=await request();
      if(!next)break;
      if(next.action==='probe'){
        if(!c||observed||next.test!==c.test||next.source!==(observations.length?'ledger':'order')){
          stop='invalid_step';break;
        }
        probe(next.source,'model');
      }else{
        if(c&&!observed){stop='invalid_step';break}
        const requested=taskOrder(next.items);
        rawGoals=requested.filter(k=>objectives.includes(k));
        rawPlan=requested.filter(k=>sections.includes(k));
        turns.push({actor:'model',action:'finish',items:next.items});
      }
      calls.at(-1).valid=true;valid++;
      if(rawPlan)break;
    }
    if(!rawPlan&&!stop)stop='turn_limit';
  }
  resolveLocal();
  if(c){
    requireThat(observed,'无法验证订单条件。',409);
    record.condition={test:c.test,value:c.truth,question:c.question};
  }
  const usage={model:MODEL};
  for(const k of ['input','output','hit'])usage[k]=readings.reduce((total,u)=>total+u[k],0);
  usage.miss=usage.input-usage.hit;
  if(readings.length!==calls.length)usage.incomplete=true;
  record.stop=stop||'complete';record.valid=valid;
  record.rawGoals=rawGoals;
  if(stop)s.failure=stop;
  s.usage=usage;s.generated=!!rawPlan;s.planned=true;
  span(s,'plan',stop?'fallback':'ok');
  return {calls:calls.length,usage,mode:rawPlan?'deepseek':'rules',tokens,rawPlan,iteration:record,
    reason:stop?({'quota':'本次体验的模型额度已用完','disabled':'当前未启用模型','timeout':'多步规划超时',
      'invalid_step':'模型步骤不符合查询条件','evidence':'模型输出格式不符','token_limit':'已到单问用量上限',
      'turn_limit':'已到规划轮次上限','usage_unknown':'模型用量未知，已停止追加请求'}[stop]||'模型服务暂时不可用'):'',
    routing:{...decision,actual:rawPlan?MODEL:'rules',fallback:stop||null}};
}
