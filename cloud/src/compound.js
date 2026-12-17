// Bounded, read-only planning. Dependencies are internal keys, never executable model text.
const needs={average:['fills'],released:['fills','refund'],allocation:['frozen','released']};
const anchors={price:'F1',fills:'F2',refund:'C2',fees:'C4',allocation:'K2'};
function taskOrder(keys){
  const done=new Set(),pending=new Set();
  function visit(k){
    if(done.has(k))return;
    requireThat((sections.includes(k)||objectives.includes(k))&&!pending.has(k),'核验项无效。',409);
    pending.add(k);
    for(const dep of needs[k]||[])visit(dep);
    pending.delete(k);
    done.add(k);
  }
  for(const key of keys)visit(key);
  return [...done];
}
function addsToLast(q){
  const text=q.normalize('NFKC').replace(/\s/g,'');
  return /(?:上次|上一(?:问|轮|次)|刚才|之前|原来|前面).{0,20}(?:基础上|保留|不变|加上|加问|追加|增加|加个|再(?:加|查|看|问|算|帮|核对)|还要|另外|同时|顺便|补充|也查)|(?:保留|沿用|接着|延续|除了).{0,8}(?:上次|上一[问次轮]|刚才|之前|前面).{0,18}(?:加|另|还|再|也|补)|^(?:再加上|再加个|追加|再补充|再加一项)/.test(text)&&
    !/换个话题|不再|改为|只(?:看|查|问|算)/.test(text)&&!isRepeat(q);
}
function needFocus(){
  clarify('请先在同一订单范围内明确上一问，再追加核验项。',['查询成交均价','查询剩余冻结金额','查询成交股数']);
}
const signalsByKey=[
  ['fees',/服务费|平台费|交易成本费|额外费|另(?:收|付).{0,4}费|手续费|佣金|交易费|费用|收费/],
  ['fills',/掏(?:了|出去|出)?(?:多少|几|的)|(?:实际|总共|合计|一共|共计|总计)(?:上)?(?:花|付|用|扣|支出|付款|支付)(?:出去|掉|了)?(?:多少|几|的|钱|款|金额)|总花销|实付(?:款|金额|多少)?|花销|花(?:了|掉)?多少(?:钱|元)|成交支出|成交金额/],
  ['frozen',/(?<!解)冻(?:着|住|了|结)|(?:钱|资金|款|金额).{0,6}(?:不能动|不能用|动不了|用不了|被锁|被占)|(?:动不了|用不了|不能动用).{0,5}(?:钱|资金)|(?:压|锁|占)着/],
  ['status',/几股|多少股|股数|买(?:到|进)(?:的|了)?股.{0,5}(?:多少|几)|(?:还有|还剩|剩下).{0,6}没(?:买|成交)|成交数量|待成交数量/],
  ['price',/(?:价格|挂单|报价|买入|出价|委托|每股|一股|买价).{0,8}(?:上限|最高|最多)|(?:最高|最多).{0,8}(?:出价|肯出|愿意出|愿付|出多少|出几|愿意付|每股|一股)|限价(?:是|为|多少|$)|挂单价|委托价/],
  ['refund',/退款|撤回.{0,5}(?:退|钱|金额)|退回|退了|退还|退多少|撤单退/]
];
function calcIntents(q){
  const out=new Set(requestedCalculations(q));
  if(/(?:一股|每股|每一股).{0,8}(?:平均|均摊)|平均.{0,9}(?:每股|一股|单价|成本|买价|花费|花了|价格)|均摊到每股|股均成本/.test(q))out.add('average');
  if(/(?:最初|原先|当初|起初|初始|开始|一开始|原来).{0,8}(?:冻|锁|占|扣|那笔钱).{0,21}(?:哪|分|拆|去|流向|用在|用途|对账)|(?:分解|拆解|拆开|去向|分配).{0,12}(?:冻|原始资金)/.test(q))
    out.add('allocation');
  if(/价差|差价|差额/.test(q)&&/撤|退款|退回/.test(q)&&
    (/加(?:上|起来)|合(?:并|起来)|之和/.test(q)||/(?:价差|差价|差额).*(?:撤|退款|退回).{0,6}(?:合计|一共|总共|总计)|(?:撤|退款|退回).*(?:价差|差价|差额).{0,6}(?:合计|一共|总共|总计)/.test(q)))out.add('released');
  return [...out];
}
function compileIntents(focus,context){
  const q=focus.positive;
  const goals=calcIntents(q),direct=new Set(),fromLast=context?.append?context.previous:[];
  if(context?.append&&!fromLast.length)needFocus();
  const clauses=q.split(/[,;。!?、]+|另外|顺便|以及|还想问|同时|并且/).filter(Boolean);
  for(const part of clauses){
    const expanded=expandQuestion(part);
    for(const k of scopePlan(expanded,false))direct.add(k);
    for(const [key,re] of signalsByKey)if(re.test(part))direct.add(key);
  }
  // Keep cross-clause relations, e.g. refund plus a separately stated price improvement.
  const whole=scopePlan(expandQuestion(q),false);
  for(const k of whole)direct.add(k);
  if(/低于限价|挂高买低|买得便宜/.test(q)&&!whole.includes('price')&&!/限价(?:是多少|多少|呢|和)/.test(q))direct.delete('price');
  if(!whole.includes('refund')&&/可撤|能撤|已成交的股票保留/.test(q))direct.delete('refund');
  if(!whole.includes('fills')&&/限价|价格上限/.test(q)&&!/花|掏|支出|费用以外|实际成交|成交金额/.test(q))direct.delete('fills');
  if(goals.includes('allocation')&&!/账户|余额|可用资金|总资产|守恒|流水/.test(q))direct.delete('balance');
  if(!goals.length&&!direct.size)for(const k of scopePlan(expandQuestion(q)))direct.add(k);
  if(direct.size&&clauses.some(p=>/^(?:还[有要]?|那|另外|再|然后|也|再看|以及)?(?:那笔|这笔|那点|那部分|这部分)(?:钱|金额|款)(?:呢|是多少|去哪了|多少)?$/.test(p)))
    clarify('另一笔资金指的是哪一项？',['查询撤单退回金额','查询成交价差','查询剩余冻结金额']);
  const previous=context?.append?[...fromLast,...context.previousGoals]:[];
  const explicit=[...new Set([...direct,...goals])];
  const keys=taskOrder([...previous,...explicit]);
  const blocked=new Set(signalsByKey.filter(([,re])=>re.test(focus.skip)&&!re.test(q)).map(([key])=>key));
  for(const k of calcIntents(focus.skip))if(!goals.includes(k))blocked.add(k);
  if(keys.some(k=>blocked.has(k)||focus.suppressed.has(anchors[k]))||
     (keys.includes('allocation')&&focus.suppressed.has('K2')))
    clarify('这项核算依赖已排除的内容，请确认需要保留的项目。',['只查成交均价','只查剩余冻结','核对冻结资金去向']);
  if(context?.append&&!explicit.length)
    clarify('希望在上一问的基础上增加哪项核验？',['再加上手续费','再加上成交股数']);
  return {direct:explicit,previous,required:keys.filter(k=>sections.includes(k)),goals:keys.filter(k=>objectives.includes(k))};
}
function taskGraph(task,plan){
  const keys=taskOrder([...plan,...task.goals]);
  return keys.map(key=>({
    key,after:needs[key]||[],
    source:task.previous?.includes(key)?'prior':task.direct?.includes(key)?'question':
      task.required.includes(key)?'dependency':'supplement'
  }));
}
// Delivery is checked separately from the upstream arithmetic and plan. A missing
// output can be re-rendered once from approved snapshots without another API call.
function checkedDelivery(graph,plan,claims,snapshots,events,refs,suppressed,hook){
  const ran=(name,id)=>events.some(e=>e.ok&&e.name===name&&e.args.order_id===id);
  const completed=new Set();
  for(const {key,after} of graph){
    const tool=key==='fills'?'list_fills':key==='refund'?'check_refund':'lookup_order';
    const proof=after.length?Object.hasOwn(claims,key):plan.includes(key)&&snapshots.every(e=>ran(tool,e.order.order_id));
    requireThat(proof&&after.every(k=>completed.has(k))&&(!anchors[key]||refs.some(r=>r.id===anchors[key])),
      '缺少必要的核验依据，已停止回答。',409);
    completed.add(key);
  }
  const expected=new Map();
  const orders=snapshots.map(s=>s.order);
  for(const key of Object.keys(claims))expected.set(key,renderClaims({[key]:claims[key]},orders).split('\n')[1]);
  for(const key of plan){
    const common=['fees','balance'].includes(key);
    const rows=common?snapshots.slice(0,1):snapshots;
    expected.set(key,rows.map(s=>key==='refund'&&snapshots.length===1&&!s.order.cancelled_quantity?
      '尚未撤单，撤单退回 = 0.00 元。':explain(s,[key],suppressed)).join('\n'));
  }
  let repaired=[];
  for(let pass=0;pass<2;pass++){
    const delivery=new Map(expected);
    if(hook)hook(delivery,pass);
    const missing=graph.filter(n=>!delivery.get(n.key)).map(n=>n.key);
    requireThat([...delivery].every(([key,text])=>expected.has(key)&&text===expected.get(key)),
      '回答内容与已核验结果不一致。',409);
    if(!missing.length){
      const blocks=[],pair=orders.length===2;
      const each=plan.filter(key=>!pair||!['balance','fees'].includes(key));
      const common=plan.filter(key=>!each.includes(key));
      if(each.length)for(const [i,o] of orders.entries()){
        const lines=each.map(key=>delivery.get(key).split('\n')[i]);
        blocks.push((pair?o.order_id+' · '+o.symbol+'\n':'')+lines.join('\n'));
      }
      if(common.length)blocks.push(common.map(key=>delivery.get(key)).join('\n'));
      const computed=renderClaims(claims,orders);
      requireThat(Object.keys(claims).every(k=>computed.includes(delivery.get(k))),'计算项未完整输出。',409);
      return {blocks,computed,repaired};
    }
    repaired=missing;
  }
  throw new Problem(409,'回答缺项，已停止输出。');
}
