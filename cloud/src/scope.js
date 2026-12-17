// Apply exclusions only after the original input has passed the scope and read-only guards.
// A negated proposition ("没有收费吗") is still a request. Only remove topic instructions.
function topicScope(question){
  const text=question.normalize('NFKC').replace(/\s/g,'');
  const outside=outsideRule.test(text)||excludeDomain.test(text);
  const omit=/^(?:先|请|暂时|这次|我)?(?:不(?:用|必|需要|想|要)(?:再)?(?:看|算|查|说|谈|列|解释|告诉我|提|讲|考虑|核对|讨论|分析)?|别(?:再)?(?:讲|提|说|看|算|列|讨论|解释)|忽略|不看|不谈|不问|没问|跳过|无需|不关心)/;
  const tail=/(?:先|暂时)?(?:不谈|不看|不用说|不用管|不考虑|不用算|不用查|不关心|先略过)$/;
  const excluded=[],kept=[];
  for(const part of text.split(/[,;。!?：:]+/).filter(Boolean)){
    const factual=/^不(?:用|需要|必|要)(?:付|交|扣|收|缴|支付|另付|再付|再交|再扣|再收|手续费|佣金|税费)/.test(part);
    // A bare negation can be a question. Restrict it to a separate modifier
    // with an explicit remaining request, never e.g. “不算手续费吗？”.
    const modifier=/^(?:先|暂时|这次)?不(?:算|计|计入|考虑|包括|包含|讨论)(?:平台|交易|额外的)?(?:手续费|佣金|税费|服务费|费用|限价|成交支出|冻结金额)$/.test(part)&&/[，,;。]/.test(text);
    const narrowed=/^不(?:限价|含税费|含手续费|含佣金)$/.test(part)&&/[,;。]只(?:想|需要)?(?:问|看|查|关心|核对|知道)/.test(text);
    if((omit.test(part)||modifier||narrowed)&&!factual){
      const pivot=part.search(/(?:只(?:想|需要)?(?:看|问|核对|查|说|关心|知道)|我关心|我想问)/);
      if(pivot>0){excluded.push(part.slice(0,pivot));kept.push(part.slice(pivot))}
      else excluded.push(part);
    }else if(tail.test(part))excluded.push(part);
    else kept.push(part);
  }
  const positive=excluded.length?kept.join(','):text;
  const skip=excluded.map(expandQuestion).join(' ');
  const suppressed=new Set(features.filter(([,re])=>re.test(skip)&&!re.test(positive)).map(([id])=>id));
  return {text,positive,excluded:excluded.length,suppressed,skip,outside};
}
// Preserve independent order facts (e.g. quantities), while resolving explicit rule-only questions.
function scopePlan(expanded,inferFill=true){
  const keys=new Set(decompose(expanded,inferFill));
  if(/价格上限|最高买入价|买入价.{0,6}(?:高过|超过)|成交价.{0,6}(?:上限|超过|高于)/.test(expanded))keys.add('price');
  if(/(?:成交价|买入价).{0,6}(?:上限|超过|高于)/.test(expanded)&&
     !/成交价差|实际成交价|差额|支出|省下|少付|便宜|花了/.test(expanded))keys.delete('fills');
  if(/低于限价|成交价差|实际成交支出/.test(expanded)&&!expanded.includes('不低于限价'))keys.add('fills');
  if(/(?:省下|便宜|少付).{0,6}(?:钱|款|几元|金额)/.test(expanded))keys.add('fills');
  if(/低于限价/.test(expanded)&&!/(?:限价(?:是多少|多少|呢|和)|价格上限|最高|超过|高于限价|不低于)/.test(expanded))
    keys.delete('price');
  if(/可撤股|几股能撤|可撤数量|已(?:经)?(?:成交|买到).{0,6}(?:股票|的股).{0,8}(?:在吗|取消|保留|撤销)/.test(expanded)){
    keys.add('status');
    if(!/重复|反复|两次|钱|退|资金|费用|冻|金额|款|释放/.test(expanded))keys.delete('refund');
  }
  if(/(?:重复|再次|反复).{0,8}(撤|取消)/.test(expanded))keys.add('refund');
  if(/本金|资金平衡|账目|逐条核对/.test(expanded))keys.add('balance');
  return [...keys];
}
function scopedSearch(question,order,scope=topicScope(question)){
  const {positive,outside,suppressed}=scope;
  const expanded=expandQuestion(positive);
  const empty={expanded,hits:[],candidates:[],limit:0,excluded:scope.excluded};
  if(outside||!positive||!expanded)return empty;
  // Distinguish a price constraint from an actual execution below the limit.
  let query=expanded.replace(/(?:并)?不低于/g,'达到或超过');
  if(/(?:几|多少)股(?:还)?(?:能|可|可以)?(?:撤|取消)/.test(positive))query+=' 可撤数量';
  if(/(?:剩下|余下|剩余|未成).{0,12}(?:按什么|怎么|多少).{0,6}(?:退回|返还|退钱)/.test(positive))query+=' 撤单退款金额';
  // Rank the entire tiny corpus before the event filter. Lexical matches cannot open extra slots.
  // Only suppress an implied second refund, never a separately requested refund calculation.
  const independentRefund=positive.split(/[?!。;]+/).some(part=>
    /(?:撤|取消|退款|退回)/.test(part)&&/(?:多少|怎么算|几元|何时|什么时候|怎么退)/.test(part)&&
    !/(?:重复|两次|多次|连续|再点|再次|反复|重试|连按)/.test(part));
  const ranked=hybrid(query,true,passages.length,independentRefund).filter(h=>!suppressed.has(h.id));
  const eligible=applicable(query,ranked,order);
  const signals=eligible.filter(h=>h.signal);
  const limit=Math.min(4,Math.max(2,signals.length));
  const hits=signals.length>2?signals.slice(0,limit):eligible.slice(0,limit);
  return {expanded,candidates:ranked,hits,limit,excluded:scope.excluded};
}
