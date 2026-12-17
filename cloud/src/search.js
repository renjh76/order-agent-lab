// Eight rule passages, indexed once per Worker isolate. A query never contains account data.
const passages=RULES.flatMap(r=>r.chunks.map(c=>({...c,rule_id:r.rule_id,topic:r.topic})));
function counts(s){
  const bag=new Map(),add=w=>bag.set(w,(bag.get(w)||0)+1);
  for(const run of s.match(/[\u4e00-\u9fff]+/g)||[]){
    for(let i=0;i<run.length;i++){add(run[i]);if(i)add(run.slice(i-1,i+1))}
  }
  return bag;
}
const rawDocs=passages.map(p=>counts([p.title,p.terms,p.text].join(' ')));
const df=new Map();
for(const d of rawDocs)for(const term of d.keys())df.set(term,(df.get(term)||0)+1);
function normalize(bag){
  let norm=0;
  for(const [term,n] of bag){
    const idf=1+Math.log((1+passages.length)/(1+(df.get(term)||0)));
    const v=(1+Math.log(n))*idf*(term.length===1?.22:1);
    bag.set(term,v);norm+=v*v;
  }
  for(const [term,v] of bag)bag.set(term,v/Math.sqrt(norm));
  return bag;
}
const index=rawDocs.map(normalize);
function retrieve(question){
  const q=normalize(counts(question));
  return passages.map((p,i)=>{
    let score=0;
    for(const [term,w] of q)score+=w*(index[i].get(term)||0);
    return {id:p.id,score};
  }).filter(h=>h.score>=.14).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,2);
}
const meaning={refund:'撤单退回和未成交余量',fills:'实际成交与价差释放',status:'已成交和待成交数量',balance:'账户余额与资金守恒',fees:'手续费和税费',price:'限价与成交价格',frozen:'初始冻结和剩余冻结'};
const repeatRE=/^(?:那|那么)?(?:现在|它|这笔|这单|刚才那笔|现在怎么样|再算一次|再查一次|重新算一下)?(?:呢|吗)?[?？。！!]*$/;
// Only accept entire, topic-free refresh requests. Never treat a question with a
// new explicit topic as a continuation. The prior record must still match the account and order(s).
function refreshIntent(q){
  const text=q.normalize('NFKC').replace(/\s/g,'').replace(/[?。!.]+$/,'');
  if(/^(?:那|那么)?(?:现在|目前|最新)(?:的结果)?是多少(?:了|呢)?$/.test(text))return 'number';
  if(/^(?:(?:请|麻烦|帮我|给我)|请帮我)?(?:更新|刷新|重算)(?:一下|下)?(?:刚才的|上次的|之前的)?(?:结果|数据|数字)$/.test(text))return 'refresh';
  const body=text.replace(/^(?:请|麻烦|帮我)?(?:沿用|按照|按|照)?(?:上次|刚才|刚|上一轮)(?:比较|对比)?的?(?:那两笔|核验项|口径|问题|结果|标准)[,、]?/,'')
    .replace(/^(?:请|麻烦|帮我)?(?:按|根据|用)(?:现在|目前|最新|当前)的?(?:情况|进展|数据|成交|结果|数字)[,、]?/,'');
  return body!==text&&/^(?:请|麻烦|帮我)?(?:再|重新)(?:算|算算|计算|核对|核验|比较|对比|查)(?:一?[次遍下])?$/.test(body)?'refresh':null;
}
const isRepeat=q=>!!refreshIntent(q)||/^(?:再核对一次|重新核对|再算一遍|再比较一次|刚才那两笔呢|重新对比|再对比一下)[?？。！!]*$/.test(q.replace(/\s/g,''))||
  repeatRE.test(q.replace(/\s/g,''))&&/呢|再算|再查|重新算|现在/.test(q);
async function resolve(ctx,body,revision){
  const {question:q,order_id:oid,previous_run_id:prior}=body;
  const compact=q.replace(/\s/g,'');
  const append=addsToLast(compact);
  const inherited=append||isRepeat(q)||/^(那|那么|这笔|它|刚才那笔)/.test(compact)&&/呢|现在|还剩|另外|这部分|还是/.test(compact);
  const historyNeeded=isRepeat(q)||/刚才那笔|上一笔|上次那单/.test(compact);
  let focus=null;
  if((inherited||historyNeeded)&&typeof prior==='string'&&/^[a-zA-Z0-9-]{12,64}$/.test(prior)){
    const row=await sql(ctx.db,'SELECT outcome FROM requests WHERE lab=? AND rid=? AND created>?',ctx.id,prior,ctx.now-300000).first();
    const old=row?.outcome&&JSON.parse(row.outcome);
    if(old?.status==='ok'&&old.order_id===oid&&(old.compare_order_id??null)===(body.compare_order_id??null)&&old.result?.plan?.length){
      focus={conditional:old.result.iteration?.condition?.question,sections:old.result.plan.filter(k=>Object.hasOwn(meaning,k)),revision:old.result.evidence.revision,
        goals:Object.keys(old.result.derived||{}).filter(k=>objectives.includes(k))};
    }
  }
  if(append&&!focus)needFocus();
  const refresh=refreshIntent(q);
  if(refresh&&(!focus||(refresh==='number'&&(focus.goals.length>1||focus.sections.length>1))))
    clarify('请先明确要重新核验的项目。',['查询成交均价','查询成交股数','查询剩余冻结金额']);
  requireThat(!historyNeeded||focus,'请先在相同的订单范围内提出具体问题。追问上下文保留 5 分钟。');
  const resolved=isRepeat(q)?focus.sections.map(k=>meaning[k]).join('，'):q;
  return {resolved,append,repeatBranch:isRepeat(q)?focus?.conditional:null,previousGoals:focus?.goals||[],previous:focus?.sections||[],inherited:!!focus,revision_changed:!!focus&&focus.revision!==revision};
}
// Similarity is only a candidate signal. Verify the event and requested topic before citation.
function applicable(q,hits,order){
  return hits.filter(({id})=>{
    if(id==='C4')return /费|税|佣金/.test(q);
    if(id==='C3')return /重复|两次|多次|反复|连续|再次|重试|再点/.test(q)&&/撤|取消|退款/.test(q);
    if(id==='C1'||id==='C2')return /撤|取消|退款|退钱|只回|只退/.test(q)||
        (order.cancelled_quantity>0&&/剩余冻结|还冻结/.test(q));
    if(id==='K1'||id==='K2')return /守恒|账户|核对|账|流水|余额|合计|本金|明细|汇总|逐笔|初始/.test(q);
    return /成交|限价|买入|委托价|最高价|支出|冻结|差价|差额|价差|释放|少花|便宜|省下|返还/.test(q);
  });
}
function related(q,plan,hits,order){
  const rules=[...hits.map(h=>h.id)];
  if(/重复|两次|多次/.test(q)&&/退款|撤单|撤销|取消/.test(q))rules.unshift('C3');
  if(/可撤|撤销多少股|已成交的股票保留/.test(q))rules.unshift('C1');
  if(plan.includes('fees'))rules.push('C4');
  if(plan.includes('refund'))rules.push('C2');
  if(plan.includes('price'))rules.push('F1');
  if(plan.includes('fills'))rules.push('F2');
  if(plan.includes('balance'))rules.push('K1','K2');
  if(plan.includes('frozen')){
    if(order.filled_quantity>0)rules.push('F2');
    if(order.cancelled_quantity>0)rules.push('C2');
  }
  if(!rules.length)rules.push('K2');
  return [...new Set(rules)].map(id=>{
    const p=passages.find(c=>c.id===id),hit=hits.find(x=>x.id===id);
    return {id,rule_id:p.rule_id,text:p.text,score:hit?Number(hit.score.toFixed(4)):null};
  });
}
