'use strict';
const $=s=>document.getElementById(s);
const label={SUBMITTED:'已委托',FILLED_PART:'部分成交',FILLED_ALL:'全部成交',CANCELLED_PART:'部分成交后撤单',CANCELLED_ALL:'已撤单'};
const fmt=n=>Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const txt=(id,value)=>$(id).textContent=value;
const mk=(tag,value)=>{const e=document.createElement(tag);e.textContent=value;return e};
let session,db,oid,chosen,answer,timer,locked=false,pending,peer='';
const topicLabels={status:'订单状态',fills:'成交与价差',frozen:'冻结金额',price:'限价',balance:'账户守恒',fees:'费用',refund:'撤单退回'};
const toolLabels={snapshot:'读取账本',guard:'检查权限',resolve:'关联上下文',decompose:'拆分问题',lookup_order:'查询订单',retrieve:'检索规则',plan:'选择核验项',lookup_rule:'核对规则',list_fills:'复算成交明细',check_refund:'复核撤单流水',reconcile_cash:'验证资金守恒',compare_orders:'比较两单',verify:'核验完成'};
const describe=list=>list.map(key=>topicLabels[key]).join(' · ');
function choosePrompt(s){$('question').value=s;$('question').focus();$('clarify').hidden=true}
function askForDetail(err){
  const box=$('clarify');box.hidden=false;$('answer').hidden=true;
  box.replaceChildren(mk('p',err.message));
  for(const s of err.options){
    const b=mk('button',s);b.type='button';b.onclick=()=>choosePrompt(s);box.append(b);
  }
  box.scrollIntoView({block:'nearest'});
}
function showTasks(execution){
  const box=$('workPlan');box.replaceChildren();
  box.hidden=!execution?.tasks?.length;
  if(box.hidden)return;
  const label={...topicLabels,released:'合计释放',average:'成交均价',allocation:'资金去向'};
  const m=answer?.result.context?.memory;
  const origins={question:m?.origin==='preference'&&m.edit==='keep'?'本机偏好':'本次提问',prior:m?.origin==='recall'?'回看原题':'沿用上轮',dependency:'计算依据',supplement:'补充核验'};
  const heading=mk('div');heading.append(mk('b','任务清单'),mk('span',execution.tasks.length+' 项已核验'));
  const list=mk('ol');
  for(const {key,source,after} of execution.tasks){
    const item=mk('li');
    item.append(mk('b',label[key]),mk('span',origins[source]),mk('span',after.length?
      '依据 '+after.map(d=>label[d]).join('、'):key==='fees'||key==='price'?'模拟规则':'订单与流水'));
    list.append(item);
  }
  box.append(heading,list);
  if(execution.repaired.length)box.append(mk('p','已从核验结果补全 '+execution.repaired.map(k=>label[k]).join('、')));
  const link=mk('a','查看复合规划评测');link.href='/ops#composite';box.append(link);
}
function timeline(r,list){
  const path=$('path');path.replaceChildren();
  if(r.queue)path.append(mk('p','后台核验 · 等待 '+r.queue.waiting_ms+' 毫秒，调度重试 '+r.queue.retries+' 次，接管 '+r.queue.takeovers+' 次。'));
  if(r.workflow)path.append(mk('p','分步核验 · '+r.workflow.completed+' 个节点完成，共 '+r.workflow.seq+' 个检查点，跨版本复用 '+r.workflow.retained+' 项，含暂停共 '+(r.workflow.elapsed_ms/1000).toFixed(1)+' 秒。'));
  if(!r.steps)return;
  const info=mk('div','');info.className='stepList';
  for(const [i,s] of r.steps.entries()){
    const line=mk('div','');line.className='step '+s.state;
    const what=mk('div',toolLabels[s.name]||s.name);
    const note=s.sections?.length?describe(s.sections):s.order_id||s.ids?.join(' · ')||(s.revision?'版本 '+s.revision:'');
    if(note)what.append(mk('small',note));
    line.append(mk('span',String(i+1).padStart(2,'0')),what,mk('small',s.state==='fallback'?(s.name==='retrieve'?'使用内置规则':'规则接管'):s.state==='retry'?'暂时失败，重试':s.state==='replan'?'已修正计划':s.attempt===2?'重试成功':'完成'));
    info.append(line);
  }
  const correction=r.steps.some(s=>s.state==='replan');
  for(const t of ['已拆解 '+r.plan.length+' 项',r.metrics.tool_calls+' 次工具调用',r.comparison?'两单已核对':'账本已核对'])path.append(mk('span',t));
  if(correction)path.append(mk('span','已修正计划'));
  if(r.metrics.retries)path.append(mk('span','已重试 '+r.metrics.retries+' 次'));
  if(correction)list.append(mk('p','模型初选 · '+describe(r.raw_plan)+'。按提问范围调整为 '+describe(r.plan)+'。'));
  if(r.recovery?.actions.length){
    path.append(mk('span','已纠错并复核'));
    list.append(mk('p',recoveryText(r.recovery.actions)+'。复核阶段未追加模型请求。'));
  }
  const t=r.collaboration;
  if(t?.approved){
    path.append(mk('span',t.rounds>1?'补查后通过':'独立复核通过'));
    const panel=mk('section');panel.className='teamTrail';
    panel.append(mk('b','协作记录 · 复核 '+t.rounds+' 轮'));
    const labels={planner:'规划',ledger:'账本',retrieval:'检索',critic:'复核',supervisor:'调度'};
    for(const h of t.handoffs){
      const row=mk('div');row.className=h.work==='repair'||h.work==='return'?'repair':'';
      row.append(mk('strong',labels[h.agent]),mk('span',h.detail));panel.append(row);
    }
    const link=mk('a','查看单遍与协作的对照实验 →');link.href='/ops#team';panel.append(link);
    list.append(panel);
  }
  list.append(info);
}
function toast(s){clearTimeout(timer);txt('toast',s);$('toast').hidden=false;timer=setTimeout(()=>$('toast').hidden=true,3300)}
function fail(msg){txt('error',msg);$('error').hidden=false;$('error').scrollIntoView({block:'nearest'})}
const modelLabel={'deepseek-flash':'Flash','deepseek-v4-pro':'Pro',rules:'规则'};
function showStrategy(){
  $('routeOptions').hidden=!$('liveMode').checked;
  txt('strategyTip',{
    auto:'明确的查账、计算和重复追问使用规则。未识别主题时请求 Flash。',
    adaptive:'明确的问题使用规则。未识别主题时，单问用 Flash，包含多个问句时用成本较高的 Pro。',
    react:'Flash 逐步决定先查什么、怎样改查及最后核验哪些项。每问最多扣 3 次额度。',
    hybrid:'先在本地核实条件，再由 Flash 选择核验项。明确的普通问题不调用模型。',
    fixed:'常规提问固定使用 Flash。回看指定轮次和调用偏好始终使用本地规则。'
  }[$('strategy').value]);
}
$('strategy').onchange=showStrategy;
$('liveMode').onchange=showStrategy;
function describeRouting(r){
  const choice=r.routing;
  $('routeNote').hidden=!choice;
  if(!choice)return;
  const {policy,code,selected,fallback}=choice;
  const reason={compute:'计算目标明确',repeat:'已沿用上轮主题',explicit:'核验项明确',
    implicit:'规则未能确定核验主题',compound:'多个问句的核验主题尚未确定'}[code];
  if(r.iteration){
    const n=r.metrics.external_calls;
    const name={rules:'本地规则',react:'多步 Flash',hybrid:'混合规划',fixed:'固定 Flash',auto:'按需 Flash',adaptive:'自适应'}[policy];
    txt('routeNote',name+' · '+(n?'模型请求 '+n+' 次，'+(r.usage.incomplete?'已知用量 ':'')+r.metrics.tokens+' tokens':'未调用模型，未消耗额度')+(fallback?' · 规则接管':''));
    return;
  }
  const msg=policy==='fixed'?'固定使用 Flash':policy==='rules'?'仅使用规则':reason;
  const detail=fallback?modelLabel[selected]+' 未完成，已由规则接管':
    selected==='rules'?'未调用模型，未消耗额度':'已调用 '+modelLabel[selected]+' 一次';
  const warning=(code==='implicit'||code==='compound')&&r.mode==='rules'?'。仅展示基础核验，请确认是否覆盖所问内容':'';
  txt('routeNote',msg+' · '+detail+warning);
}
function disable(){
  drawFlow();queueControls();
  for(const id of ['submit','fill','example','cancel','reset','newTab','fillTab','ask','retry','refresh'])$(id).disabled=locked||(!db&&!['refresh','retry'].includes(id));
  $('ask').disabled=locked||!chosen;
  $('examplePair').disabled=locked||!db;
  $('peer').disabled=locked||!chosen||db.orders.length<2;
  $('fillTab').disabled=locked||!chosen;
  $('liveMode').disabled=locked||!db?.left;
  $('strategy').disabled=locked||!db?.left;
}
function amounts(){
  txt('cost','¥'+fmt(Number($('limit').value)*Number($('qty').value)));
  txt('expense','¥'+fmt(Number($('price').value)*Number($('size').value)));
}
function tab(fill){
  $('newTab').setAttribute('aria-pressed',!fill);$('fillTab').setAttribute('aria-pressed',fill);
  $('newOrder').hidden=fill;$('fillOrder').hidden=!fill;
}
function askConfirm(title,msg,yes){
  const d=$('confirm');d.returnValue='';txt('confirmTitle',title);txt('confirmText',msg);txt('accept',yes);
  return new Promise(resolve=>{d.onclose=()=>resolve(d.returnValue==='yes');d.showModal()});
}
function choose(order){
  if(oid!==order){peer='';$('question').value=''}
  oid=order;localStorage.setItem('ol.selected',oid||'');render();
  tab(!!chosen?.open_quantity);
}
function show(record){
  answer=record;$('answer').hidden=!record;
  $('follow').hidden=!record;
  $('addPrompt').hidden=!record;
  showTasks(record?.result?.execution);
  showThread(record);
  const flow=$('iteration'),loop=record?.result.iteration;
  flow.replaceChildren();flow.hidden=!loop;
  if(loop){
    const a=mk('a','对比三种策略 →');a.href='/ops#react';
    flow.append(mk('b','规划过程'));
    for(const [i,t] of loop.turns.entries())flow.append(mk('p',(i+1)+'　'+stepText(t)));
    flow.append(a);
  }
  const contextNote=memoryNote(record?.result.context);
  $('context').hidden=!contextNote;txt('context',contextNote);
  if(!record)return;
  const r=record.result,e=r.evidence,stale=e.revision!==db.revision;
  describeRouting(r);
  $('openTrace').hidden=!r.trace_id;
  $('openTrace').href=r.trace_id?'/ops#live/'+r.trace_id:'/ops#live';
  txt('source',(r.mode==='deepseek'?'DeepSeek '+(modelLabel[r.model]||'')+' 核验':'规则核验')+' · 版本 '+e.revision);
  txt('reply',(stale?'历史快照，账本已更新。\n':'')+(r.reason?r.reason+'，已改用规则核验。\n':'')+r.answer);
  const list=$('evidence');list.replaceChildren();
  timeline(r,list);
  if(contextNote)list.append(mk('p',contextNote));
  if(r.retrieval?.method==='scoped'){
    const {selected,excluded,supplements,limit,expanded}=r.retrieval;
    const info=mk('div');info.className='ruleTrace';
    info.append(mk('b','规则检索 · '+selected.length+' 条'+(limit?' / 本次上限 '+limit+' 条':'')));
    if(excluded)info.append(mk('p','已跳过 '+excluded+' 段明确排除的内容。'));
    if(expanded)info.append(mk('p','已识别口语表达。'));
    const labels={C1:'撤销范围',C2:'撤单退款',C3:'重复撤单',C4:'费用',F1:'买入限价',F2:'成交价差',K1:'资金守恒',K2:'流水核对'};
    const names=ids=>ids.map(id=>id+' '+labels[id]).join('、');
    info.append(mk('p','检索命中　'+(names(selected)||'无直接匹配')));
    if(supplements.length)info.append(mk('p','核验补充　'+names(supplements)));
    const more=mk('a','查看检索对照实验 →');more.href='/ops#retrieval';info.append(more);list.append(info);
  }
  if(r.retrieval?.method==='hybrid'){
    const hits=r.retrieval.candidates;
    list.append(mk('p','混合检索 · '+(r.retrieval.expanded?'已识别口语表达 · ':'')+(hits.length?'候选 '+hits.map(v=>v.id+(v.signal?'（意图匹配）':'')).join('、')+'。按订单事件筛选后引用。':'未达到阈值，本次使用核验项对应的规则。')));
  }
  if(r.rules&&r.retrieval?.method!=='scoped')list.append(mk('p','依据 · '+r.rules.map(h=>h.id+(h.score==null?'（规则校验）':'（检索 '+h.score.toFixed(2)+'）')).join('、')));
  if(r.plan)list.append(mk('p','核验顺序 · '+r.plan.map(k=>({refund:'撤单',fills:'成交',status:'状态',balance:'账户守恒',fees:'费用',price:'限价',frozen:'冻结'}[k])).join(' / ')));
  for(const item of r.events){
    const o=item.output, key=item.args.order_id||'';
    list.append(mk('b',item.name+'  '+key));
    const detail=item.name==='lookup_order'?label[o.status]+' · '+o.filled_quantity+' / '+o.quantity+' 股':
      item.name==='lookup_rule'?o.text:item.name==='list_fills'?o.length+' 笔成交已复算':
      item.name==='check_refund'?o.count+' 笔退款，共 '+o.released+' 元':
      item.name==='compare_orders'?'两单合计支出 '+o.totals.spent+' 元，冻结 '+o.totals.reserved+' 元。':
      '支出 '+o.order.spent+' 元，剩余冻结 '+o.order.reserved+' 元，成交价差 '+o.order.price_improvement_released+' 元，撤单释放 '+o.order.cancel_released+' 元。';
    list.append(mk('p',detail));
  }
  list.append(mk('small','模型请求 '+r.metrics.external_calls+' 次 · '+r.metrics.duration_ms+' ms · '+r.metrics.tokens+' tokens'));
}
function render(){
  for(const k of ['available','frozen','spent'])txt(k,fmt(db.account[k]));
  $('bar').querySelectorAll('i').forEach((el,i)=>{el.style.width=Number(db.account[['available','frozen','spent'][i]])/100+'%'});
  txt('connection','独立模拟账户 · 已连接');txt('verified','✓ 资金守恒');
  chosen=db.orders.find(o=>o.order_id===oid)||db.orders.at(-1);oid=chosen?.order_id;
  txt('total',db.orders.length+' 笔');
  const list=$('orderList');list.replaceChildren();
  if(!chosen)list.append(mk('p','提交委托后，可在这里切换订单。'));
  for(const o of [...db.orders].reverse()){
    const b=mk('button',o.symbol+' · '+o.order_id+'　'+label[o.status]);
    b.append(mk('small',o.filled_quantity+' / '+o.quantity+' 股　限价 '+o.limit_price+' 元'));
    b.setAttribute('aria-current',o===chosen);b.onclick=()=>{if(!locked){choose(o.order_id);$('detail').scrollIntoView({block:'nearest'})}};list.append(b);
  }
  $('intro').hidden=!!chosen;$('live').hidden=!chosen;
  const o=chosen;txt('orderTag',o?label[o.status]:'待委托');
  if(o){
    const q=o.open_quantity;
    txt('fillNotice',o.symbol+' · '+oid+'　'+(q?'待成交 '+q+' 股，限价 '+o.limit_price+' 元。':'已结束，可新建委托。'));
    $('openFields').hidden=!q;
    if(q){
      $('price').value=(Math.max(1,Math.round(Number(o.limit_price)*98))/100).toFixed(2);$('price').max=o.limit_price;
      $('size').value=Math.min(40,q);$('size').max=q;txt('cancel','撤销剩余 '+q+' 股');
    }
    $('ticket').replaceChildren(mk('b',o.symbol+' · '+oid),mk('span','已成交 '+o.filled_quantity+' / '+o.quantity+' 股'));
    document.querySelector('.track i').style.width=100*o.filled_quantity/o.quantity+'%';
    const rows=$('rows');rows.replaceChildren();
    for(const row of db.ledger.filter(r=>r.order_id===oid)){
      const tr=document.createElement('tr');
      const fill=db.fills.find(f=>f.id===row.id);
      const kind=fill?'成交 '+fill.quantity+' 股':row.event==='CANCEL'?'撤单释放':'委托冻结';
      const td=mk('td',kind);if(fill)td.append(mk('small','每股 '+fill.price+' 元'));tr.append(td);
      for(const val of [row.available_delta,row.frozen_delta,row.spent_delta]){
        const cell=mk('td',Number(val)>0?'+'+fmt(val):Number(val)===0?'—':fmt(val));if(Number(val)>0)cell.className='positive';tr.append(cell);
      }
      rows.append(tr);
    }
    txt('math','本单初始冻结 '+fmt(o.limit_price*o.quantity)+' 元 = 成交支出 '+fmt(o.spent)+' + 价差释放 '+fmt(o.price_improvement_released)+' + 撤单释放 '+fmt(o.cancel_released)+' + 剩余冻结 '+fmt(o.reserved));
  }
  if(!db.orders.some(t=>t.order_id===peer&&peer!==oid))peer='';
  const selector=$('peer');
  selector.replaceChildren(new Option(db.orders.length<2?'仅查当前订单':'不对比，仅查当前订单',''));
  for(const t of db.orders)if(t.order_id!==oid)selector.add(new Option(t.order_id+' · '+t.symbol,t.order_id));
  selector.value=peer;
  $('branchPrompt').hidden=!!peer;
  sessionStorage.setItem('ol.peer',peer);
  $('clarify').hidden=true;
  $('question').placeholder=peer?'输入想对比的项目…':'输入关于当前订单的问题…';
  $('prompts').children[1].textContent=peer?'哪笔花得更多？多多少？':'成交价差去哪了？';
  $('prompts').firstElementChild.textContent=peer?'对比两单的成交支出和剩余冻结':o?.cancelled_quantity?'为什么撤单只退了 '+Number(o.cancel_released)+' 元？':'这笔订单还冻结了多少钱？';
  txt('quota',!chosen?'请先提交委托':oid);
  txt('remain',!db.model?'（当前仅开放规则核验）':db.left?'（今日最多还可用 '+db.left+' 次）':'（额度已用完，自动使用规则）');
  if(!db.left)$('liveMode').checked=false;
  showStrategy();
  const hist=$('history');hist.replaceChildren();
  const records=db.history.filter(r=>r.order_id===oid&&(r.compare_order_id||'')===peer);
  show(records[0]);
  for(const r of records){const b=mk('button',r.question);b.append(mk('small',new Date(r.completed_at).toLocaleTimeString()+' · 版本 '+r.result.evidence.revision));b.onclick=()=>show(r);hist.append(b)}
  amounts();disable();
}
async function api(path,body){
  const response=await fetch('/api/'+path,{method:body?'POST':'GET',cache:'no-store',headers:{'X-Lab-Key':session,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(path==='ask'&&body?.routing==='react'?36000:24000)});
  const res=await response.json();if(!response.ok){const e=Error(res.error||'请求失败');e.known=response.status<500;e.options=res.options;e.trace=response.headers.get('X-OrderLab-Trace');throw e}return res;
}
function remember(p){
  pending=p;$('pending').hidden=!p;
  if(p)sessionStorage.setItem('ol.retry',JSON.stringify(p));else sessionStorage.removeItem('ol.retry');
}
async function load(){
  db=await api('state');await refreshJobs();oid=localStorage.getItem('ol.selected');peer=sessionStorage.getItem('ol.peer')||'';render();tab(!!chosen?.open_quantity);
}
async function run(fn){
  if(locked)return;locked=true;$('error').hidden=true;disable();
  try{await fn()}catch(e){
    const addLink=id=>{
      if(!/^[0-9a-f-]{36}$/.test(e.trace))return;
      const link=mk('a',' 查看问答追踪 →');link.href='/ops#live/'+e.trace;$(id).append(link);
    };
    if(e.options){remember(null);askForDetail(e);addLink('clarify');return}
    if(e.known){remember(null);try{await load()}catch{}$('answer').hidden=true}
    fail(e.known?e.message:'未收到完整响应。请刷新账本，或使用原请求号重试。');
    addLink('error');
    if(!db){txt('connection','账户连接中断');$('pending').hidden=false;$('retry').hidden=!pending}
  }finally{locked=false;disable()}
}
async function act(path,data={},repeat=false){
  if(pending&&!repeat)throw Object.assign(Error('请先确认上一次请求'),{known:false});
  const body=repeat?data:{...data,request_id:crypto.randomUUID(),revision:db.revision};
  if(!repeat&&path==='ask'){
    if(answer?.order_id===data.order_id&&(answer.compare_order_id||'')===(data.compare_order_id||''))body.previous_run_id=answer.run_id;
    if(/^请?按(?:我(?:的)?|已保存的|常用)?偏好/.test(data.question.normalize('NFKC').replace(/\s/g,''))){
      const pref=readPreference();
      if(pref)body.preference=pref;
    }
  }
  const p={path,body};remember(p);
  const res=await api(path,body);remember(null);
  if(path==='reset'){clearPreference();sessionStorage.removeItem('ol.peer');peer='';$('question').value='';localStorage.removeItem('ol.selected');await load();return}
  const prior=db.workflow;
  db=res.state;
  db.workflow=flowActive(prior)&&prior.revision!==db.revision?{...prior,state:'stale'}:prior;
  if(path==='ask'){oid=body.order_id;peer=body.compare_order_id||'';render();show(res.record);$('answer').scrollIntoView({block:'nearest'});return}
  choose(res.order_id);if(taskFeed?.jobs.length)await refreshJobs();if(res.replayed)toast('已恢复原结果，没有重复记账');
}
$('newTab').onclick=()=>tab(false);$('fillTab').onclick=()=>tab(true);
for(const field of ['qty','size','price','limit'])$(field).oninput=amounts;
$('newOrder').onsubmit=e=>{e.preventDefault();run(async()=>{await act('submit',{symbol:$('symbol').value.toUpperCase(),quantity:Number($('qty').value),limit_price:$('limit').value});toast('委托已提交，可模拟部分成交或撤单')})};
$('fillOrder').onsubmit=e=>{e.preventDefault();run(async()=>{await act('fill',{order_id:oid,quantity:Number($('size').value),price:$('price').value});toast('已记录成交，资金流水已更新')})};
$('cancel').onclick=async()=>{if(await askConfirm('确认模拟撤单？','撤销剩余 '+chosen.open_quantity+' 股，释放 '+chosen.reserved+' 元。已成交部分保留。','确认撤单'))run(async()=>{await act('cancel',{order_id:oid});toast('撤单已完成');$('detail').scrollIntoView({block:'nearest'})})};
$('reset').onclick=async()=>{if(await askConfirm('重置模拟账户？','当前浏览器的模拟订单、问答和核验偏好将被清空。重置不会恢复模型额度。','重置账户'))run(async()=>{await act('reset');toast('模拟账户已重置')})};
$('example').onclick=()=>run(async()=>{
  await act('submit',{symbol:'DEMO',quantity:100,limit_price:'10.00'});
  await act('fill',{order_id:oid,quantity:40,price:'9.80'});
  await act('cancel',{order_id:oid});
  $('question').value='为什么冻结 1000 元，撤单却只退回 600 元？';
  await act('ask',{question:$('question').value,order_id:oid,live:false});
  $('detail').scrollIntoView({block:'start'});toast('示例已完成，可查看流水和规则核验结果');
  if(location.hash==='#memory')openMemory();
  if(location.hash==='#react'){choosePrompt($('branchPrompt').dataset.prompt);toast('点击查询，查看条件判断和核验过程。')}
});
$('peer').onchange=()=>{peer=$('peer').value;render()};
$('examplePair').onclick=async()=>{
  if(!await askConfirm('创建两笔模拟订单？','将新增 2 笔模拟委托和 5 条流水。第一单部分成交后撤单，第二单保留 360 元冻结。原有订单保留，示例不调用付费模型。','创建并核对'))return;
  run(async()=>{
    if(Number(db.account.available)<1000||db.ledger.length>95){fail('示例需要至少 1,000 元可用模拟资金和 5 条流水空间。');return}
    await act('submit',{symbol:'DEMO',quantity:100,limit_price:'10.00'});
    const first=oid;
    await act('fill',{order_id:first,quantity:40,price:'9.80'});
    await act('cancel',{order_id:first});
    await act('submit',{symbol:'BETA',quantity:50,limit_price:'12.00'});
    const second=oid;
    await act('fill',{order_id:second,quantity:20,price:'11.00'});
    const repair=location.hash==='#recovery';
    const main=repair?second:first,other=repair?first:second;
    choose(main);peer=other;render();
    $('question').value=repair?'两笔委托从最初冻结到现在，资金去向能对上吗？':'对比两单的成交支出和剩余冻结';
    await act('ask',{question:$('question').value,order_id:main,compare_order_id:other,live:false});
    if(repair)$('answer').querySelector('details').open=true;
    if(location.hash==='#queue'){$('question').value='两笔订单的初始冻结怎么分解？再算一下成交均价。';openQueue();toast('选择“提交三项核验”即可体验并行调度。');return}
    if(location.hash==='#workflow'&&!flowActive(db.workflow)){flowDemo();toast('问题已填好，请点击“创建任务”。');return}
    toast('已完成两单核验，可展开执行轨迹');
  });
};
$('prompts').onclick=e=>{if(e.target.tagName==='BUTTON'){choosePrompt(e.target.dataset.prompt||e.target.textContent)}};
$('questionForm').onsubmit=e=>{e.preventDefault();run(async()=>{txt('ask','核验中');try{
  await act('ask',{question:$('question').value.trim(),order_id:oid,compare_order_id:peer||undefined,live:$('liveMode').checked,routing:$('liveMode').checked?$('strategy').value:'rules'});
}finally{txt('ask','查询')}})};
$('export').onclick=()=>{if(!answer)return;const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(answer,null,2)],{type:'application/json'}));a.download='orderlab-'+answer.order_id+'-'+answer.run_id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)};
$('retry').onclick=()=>run(()=>act(pending.path,pending.body,true));
$('refresh').onclick=()=>run(async()=>{await load();remember(null);toast('已刷新，请核对最新结果')});
try{
  session=localStorage.getItem('ol.key')||crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
  localStorage.setItem('ol.key',session);remember(JSON.parse(sessionStorage.getItem('ol.retry')||'null'));amounts();run(async()=>{
    bindFlow();bindQueue();await bindMemory();
    await load();startFlowUI();
    if(location.hash==='#queue')openQueue();
    if(location.hash==='#memory')openMemory();
    if(location.hash==='#react'){
      if(chosen&&!peer)choosePrompt($('branchPrompt').dataset.prompt);
      else{
        $('example').scrollIntoView({block:'center'});
        toast('先运行撤单示例，再点“按成交情况查询”。');
      }
    }
    if(location.hash==='#recovery'){
      txt('examplePair','试用纠错示例');
      $('examplePair').scrollIntoView({block:'center'});
      toast('点击“试用纠错示例”，查看双单资金核对和补查记录。');
    }
    if(location.hash==='#compound'){
      if(chosen)choosePrompt($('comboPrompt').dataset.prompt);
      else{
        $('examplePair').scrollIntoView({block:'center'});
        toast('先试试双单示例，再点击“均价、资金去向与费用”。');
      }
    }
  });
}catch{fail('请允许此站点使用浏览器存储，才能创建独立的模拟账户。')}
