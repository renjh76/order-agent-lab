const $ = id => document.getElementById(id);
const statusNames = {SUBMITTED:'已提交',FILLED_PART:'部分成交',FILLED_ALL:'全部成交',CANCELLED_PART:'部分成交后撤单',CANCELLED_ALL:'全部撤单'};
const runNames = {ok:'完成',model_error:'模型调用失败',configuration_required:'需要配置',ungrounded:'证据不足',tool_error:'工具失败',stale_evidence:'快照已过期',interrupted:'请求中断',running:'处理中',offline:'离线演示',clarification:'需要补充信息',budget_exceeded:'超出单次预算',read_only:'只读限制',integrity_error:'账本异常'};
let selected=null, state=null, busy=false, ready=false, pending=null, lastDisplay=null, noticeTimer, refreshVersion=0, historyVersion=0;
try { selected=sessionStorage.getItem('orderlab-selected'); pending=JSON.parse(sessionStorage.getItem('orderlab-pending')||'null'); } catch (_) {}
function notify(message,error=false) {
  $('notice').textContent=message; $('notice').className=error?'error':''; $('notice').style.display='block';
  clearTimeout(noticeTimer); noticeTimer=setTimeout(()=>$('notice').style.display='none',6500);
}
async function api(path,body) {
  let response;
  try { response=await fetch(path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}); }
  catch (_) { throw Object.assign(new Error('网络中断，尚未确认处理结果。请恢复连接后使用原编号重试。'),{uncertain:true}); }
  let data;
  try { data=await response.json(); }
  catch (_) { throw Object.assign(new Error('未收到完整响应，请使用原编号重试。'),{uncertain:true}); }
  if(!response.ok) {
    const code=data.error?.code;
    throw Object.assign(new Error(data.error?.message||'请求失败'),{code,
      uncertain:response.status>=500||['RUN_IN_PROGRESS','ASSISTANT_BUSY'].includes(code)});
  }
  return data;
}
function cell(row,value) { const td=document.createElement('td');td.textContent=value;row.appendChild(td);return td; }
function controls() {
  for(const id of ['submit-order','fill-order','cancel-order','ask','check-connection']) $(id).disabled=!ready||busy||!!pending;
  const order=state?.orders.find(o=>o.order_id===selected);
  if(order&&!['SUBMITTED','FILLED_PART'].includes(order.status)) $('fill-order').disabled=true;
  $('retry-request').disabled=!ready||busy; $('pending-request').hidden=!pending||busy;
  $('pending-description').textContent=pending?pending.label+' · 请求编号 '+pending.body.request_id:'';
}
function savePending(value) {
  if(value) sessionStorage.setItem('orderlab-pending',JSON.stringify(value)); else sessionStorage.removeItem('orderlab-pending');
  pending=value;controls();
}
function clearResult(message) {
  ++playbackVersion;
  lastDisplay=null;
  $('answer').textContent=message;
  $('answer-context').textContent='';$('fact-card').hidden=true;
  $('events').textContent='';$('usage').textContent='';
  $('export-run').hidden=true;$('export-run').removeAttribute('href');
  $('evidence').open=false;
}
function selectOrder(id) {
  selected=id;
  clearResult(id?'已切换订单。请发起新查询，或查看此订单的历史记录。':'没有选中订单，请调整筛选条件。');
  renderState();loadHistory().catch(e=>notify(e.message,true));
}
function renderState() {
  if(!state) return;
  for(const key of ['available','frozen','spent']) $(key).textContent=state.account[key];
  $('mode').textContent=state.mode==='deepseek'?'DeepSeek · 真实模型':'本地规则演示 · 非大模型';
  const healthy=Object.entries(state.checks).every(([k,v])=>k==='cash_drift'||v);
  $('health').textContent=healthy?'账本一致 · 守恒检查通过':
    state.checks.order_ledger_matches===false?'账本异常 · 逐笔流水不匹配':
    !state.checks.cash_conserved?'账本异常 · 差额 '+state.checks.cash_drift+' 元':'账本异常 · 订单或成交汇总不匹配';
  $('health').className='health'+(healthy?'':' bad');
  if(!state.orders.some(o=>o.order_id===selected)) selected=state.orders[0]?.order_id||null;
  const search=$('order-search').value.trim().toUpperCase(),filter=$('order-filter').value;
  const orders=state.orders.filter(o=>(!filter||o.status===filter)&&(!search||(o.order_id+' '+o.symbol).includes(search)));
  if(!orders.some(o=>o.order_id===selected)) selected=orders[0]?.order_id||null;
  try {
    if(selected) sessionStorage.setItem('orderlab-selected',selected);
    else sessionStorage.removeItem('orderlab-selected');
  } catch (_) {}
  $('orders').replaceChildren();$('empty').hidden=!!orders.length;$('orders-table').hidden=!orders.length;
  $('empty').textContent=state.orders.length?'没有符合筛选条件的订单。':'创建第一笔委托后，在这里查看订单。';
  for(const o of orders) {
    const tr=document.createElement('tr');if(o.order_id===selected) tr.className='active';
    const td=cell(tr,'');const b=document.createElement('button');b.className='orderpick';b.textContent=o.order_id;b.onclick=()=>selectOrder(o.order_id);td.appendChild(b);
    const symbol=document.createElement('small');symbol.textContent=o.symbol;td.appendChild(symbol);
    cell(tr,statusNames[o.status]);cell(tr,o.quantity+' / '+o.filled_quantity);cell(tr,o.reserved);$('orders').appendChild(tr);
  }
  $('order-actions').hidden=!selected;$('selected-id').textContent=selected||'';
  const current=state.orders.find(o=>o.order_id===selected);
  $('order-summary').textContent=current?'订单 '+current.order_id+' · 待成交 '+current.open_quantity+' 股 · 已撤销 '+current.cancelled_quantity+' 股':'请选择订单查看资金变化。';
  $('ledger').replaceChildren();
  for(const row of state.ledger.filter(l=>$('ledger-scope').value==='all'||l.order_id===selected)) {
    const tr=document.createElement('tr');for(const key of ['order_id','event','available_delta','frozen_delta','spent_delta']) cell(tr,row[key]);$('ledger').appendChild(tr);
  }
  controls();
}
async function loadConfig() {
  const c=await api('/api/config');$('config-state').textContent=c.mode==='offline'?'本地规则演示 · 不调用模型':c.format_valid?'模型配置格式正常':'模型配置需要修正';
  if(c.mode==='offline'){
    $('budget').textContent='今日调用 '+c.budget.used+' / '+c.budget.limit+' 次 · 当前使用本地规则，查询和导出均不产生模型费用。';
    return;
  }
  const b=c.budget;$('budget').textContent='今日调用 '+b.used+' / '+b.limit+' 次 · 在途预留 '+b.reserved+' 次 · 剩余 '+b.remaining+' 次'+(b.unknown_usage_runs?' · 含用量未知的保守计数':'')+'。实际费用以平台账单为准。';
}
let playbackVersion=0;
async function openHistory(run,button,action) {
  if(button.hasAttribute('aria-busy')) return;
  if(busy) {notify('请等待当前请求完成后再回放。');return}
  const version=++playbackVersion;
  button.setAttribute('aria-busy','true');
  action.textContent='读取中…';
  try {
    const record=await api('/api/runs/'+encodeURIComponent(run.id));
    if(version!==playbackVersion||!button.isConnected) return;
    if(!record.result) {notify('此请求仍在处理中，稍后再查看。');return}
    renderResult({...record.result,run_id:record.run_id,currentRevision:record.current_revision},record.order_id,'历史记录 · '+new Date(record.started_at).toLocaleString('zh-CN')+' · 回放未调用模型');
    const context=$('answer-context');
    context.focus({preventScroll:true});
    context.scrollIntoView({block:'start'});
  } catch(e) {
    if(version===playbackVersion) notify('历史记录读取失败。'+e.message,true);
  } finally {
    button.removeAttribute('aria-busy');
    action.textContent='查看详情';
  }
}
async function loadHistory() {
  if(!ready) return;
  ++playbackVersion;
  const version=++historyVersion, scoped=$('history-scope').value==='selected';
  $('run-history').replaceChildren();
  $('history-empty').hidden=false;
  if(scoped&&!selected) {
    $('history-empty').textContent='请先选择订单，或将范围切换到“全部记录”。';
    return;
  }
  $('history-empty').textContent='正在读取记录…';
  let r;
  try {r=await api('/api/runs'+(scoped?'?order_id='+encodeURIComponent(selected):''))}
  catch(e) {
    if(version!==historyVersion) return;
    $('history-empty').textContent='记录读取失败，请刷新账本重试。';
    throw e;
  }
  if(version!==historyVersion) return;
  $('history-empty').textContent='尚无记录。';
  $('history-empty').hidden=!!r.runs.length;
  for(const run of r.runs) {
    const item=document.createElement('article');item.className='history-row';
    const button=document.createElement('button');button.className='history-open';button.type='button';
    button.setAttribute('aria-controls','answer-context fact-card answer');
    const question=document.createElement('span');question.className='history-question';question.textContent=run.question;
    const action=document.createElement('span');action.className='history-action';action.textContent='查看详情';
    const meta=document.createElement('span');meta.className='footnote';
    meta.textContent=(runNames[run.status]||run.status)+' · '+(run.order_id||(run.kind==='connection'?'连接诊断':'未指定订单'))+' · '+new Date(run.started_at).toLocaleString('zh-CN')+' · API '+run.charged_calls+' 次';
    button.append(question,meta,action);
    button.onclick=()=>openHistory(run,button,action);
    item.appendChild(button);$('run-history').appendChild(item);
  }
}
async function refresh() {
  const version=++refreshVersion,next=await api('/api/state');if(version!==refreshVersion) return;
  state=next;renderState();
  if(lastDisplay) renderResult(...lastDisplay);
  if(ready) await Promise.all([loadConfig(),loadHistory()]);
}
function showAudit(evidence) {
  const audit=evidence?.audit;
  $('audit').hidden=!audit;
  $('legacy-audit').hidden=!evidence?.cash||!!audit;
  $('audit-entries').replaceChildren();
  if(!audit) return;
  $('audit-summary').textContent='查看当时流水 · '+audit.ledger.length+' 条';
  const signed=amount=>Number(amount)>0?'+'+amount:amount;
  let fillIndex=0;
  for(const entry of audit.ledger) {
    const li=document.createElement('li'), detail=document.createElement('small');
    const fill=entry.event==='FILL'?audit.fills[fillIndex++]:null;
    const title=fill?'成交 '+fill.quantity+' 股 × '+fill.price+' 元':
      ({RESERVE:'委托冻结',CANCEL:'撤单释放'}[entry.event]||entry.event);
    li.textContent='#'+entry.id+'  '+title;
    detail.textContent='变动（元）  可用 '+signed(entry.available_delta)+' · 冻结 '+signed(entry.frozen_delta)+' · 支出 '+signed(entry.spent_delta);
    li.appendChild(detail);
    $('audit-entries').appendChild(li);
  }
  const a=audit.account;
  $('audit-account').textContent='当时账户合计（含其他订单） · 可用 '+a.available+' 元，冻结 '+a.frozen+' 元，累计支出 '+a.spent+' 元。';
}
function renderResult(r,orderId,label='本次请求') {
  if(lastDisplay?.[0]?.run_id!==r.run_id) $('audit').open=false;
  lastDisplay=[r,orderId,label];
  const latest=Math.max(state?.revision||0,r.currentRevision||0);
  const evidence=r.evidence,stale=evidence&&(evidence.stale||latest>evidence.revision),subject=evidence?.order?.order_id||orderId;
  showAudit(evidence);
  $('answer-context').textContent=label+(subject?' · '+subject:'')+' · '+(runNames[r.status]||r.status)+(r.replayed?' · 已返回原结果，无新增 API 调用':'')+(stale?' · 此证据已过期，请重新查询':'')+(subject&&subject!==selected?' · 与当前选中订单不同':'');
  if(r.trace) $('answer-context').textContent+=' · LangGraph '+r.trace.length+' 步'+(r.inherited?' · 同单追问':'')+(r.revision_changed?' · 已更新快照':'')+(r.retrieved?.length?' · '+r.retrieval+' '+r.retrieved.map(x=>x.id).join(' / '):'');
  $('answer-context').className='footnote'+(stale?' bad-text':'');$('answer').textContent=r.answer;$('facts').replaceChildren();$('fact-card').hidden=!evidence;
  if(evidence) {
    const o=evidence.order;
    const facts=[['状态',statusNames[o.status]],['已成交 / 委托',o.filled_quantity+' / '+o.quantity+' 股'],['待成交 / 已撤销',o.open_quantity+' / '+o.cancelled_quantity+' 股'],['成交支出',o.spent+' 元'],['剩余冻结',o.reserved+' 元']];
    if(evidence.cash) facts.push(['撤单释放',evidence.cash.cancel_released+' 元'],['成交价差释放',evidence.cash.price_improvement_released+' 元'],['费用',evidence.cash.fees+' 元']);
    facts.push(['快照',new Date(evidence.captured_at).toLocaleString('zh-CN')+' · 版本 '+evidence.revision]);
    for(const [name,value] of facts) {const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=name;dd.textContent=value;$('facts').append(dt,dd)}
  }
  $('events').textContent=JSON.stringify({run_id:r.run_id,status:r.status,error:r.error,citations:r.citations,evidence:r.evidence,events:r.events},null,2);
  const m=r.metrics||{};$('usage').textContent=(m.model_calls??'未知')+' 轮处理 / '+(m.tool_calls??'未知')+' 次工具调用 / '+(m.duration_ms??'未知')+' ms'+(r.mode==='offline'?' · 本地规则演示，无模型 API 调用':' · 输入 '+(m.input_tokens??'未知')+' / 输出 '+(m.output_tokens??'未知')+' tokens');
  $('export-run').hidden=!r.run_id;if(r.run_id) $('export-run').href='/api/runs/'+encodeURIComponent(r.run_id)+'/export';
}
async function sendPending() {
  if(!pending||busy||!ready) return;
  const job=pending;busy=true;controls();
  if(job.kind==='assistant') clearResult('正在查询订单并核对证据…');
  let result;
  try {result=await api(job.path,job.body)}
  catch(e) {
    busy=false;if(!e.uncertain) savePending(null);controls();notify(e.message,true);
    if(job.kind==='assistant') $('answer').textContent=e.message;
    if(job.kind==='connection') $('config-message').textContent=e.message;
    return;
  }
  savePending(null);busy=false;controls();
  if(job.kind==='submit') {
    selected=result.order_id;$('order-search').value='';$('order-filter').value='';
    if(lastDisplay?.[0]?.showcasePreview) clearResult('新委托已选中。请查询当前订单，或切回示例查看历史记录。');
  }
  if(job.kind==='assistant') renderResult(result,job.body.order_id);
  else if(job.kind==='connection') $('config-message').textContent=(result.error?.code?result.error.code+'：':'')+result.answer+(result.replayed?'（原请求结果）':'');
  else notify(job.kind==='cancel'?'撤单已确认；已成交部分保留。':job.kind==='fill'?'模拟成交已记账。':'模拟委托已创建。');
  try {await refresh()} catch(e) {notify('操作已完成，但页面刷新失败。请点击刷新账本。',true)}
}
async function perform(kind,path,body,label) {
  if(!ready||busy) return;
  if(pending) {notify('请先使用原编号重试，确认上一请求的结果。',true);return}
  try {savePending({kind,path,body:{...body,request_id:crypto.randomUUID()},label});await sendPending()}
  catch(e) {notify('浏览器无法保存请求编号，请检查浏览器存储后重试。',true)}
}
$('order-form').addEventListener('submit',e=>{e.preventDefault();perform('submit','/api/orders',{symbol:$('symbol').value,quantity:Number($('quantity').value),limit_price:$('limit-price').value},'创建委托')});
$('fill-form').addEventListener('submit',e=>{e.preventDefault();perform('fill','/api/orders/'+selected+'/fills',{quantity:Number($('fill-quantity').value),price:$('fill-price').value},'模拟成交 '+selected)});
$('cancel-order').onclick=()=>perform('cancel','/api/orders/'+selected+'/cancel',{},'撤单 '+selected);
$('ask-form').addEventListener('submit',e=>{e.preventDefault();perform('assistant','/api/assistant',{question:$('question').value.replace(/sk-[A-Za-z0-9_-]+/g,'[REDACTED]'),order_id:selected,previous_run_id:lastDisplay?.[1]===selected?lastDisplay[0].run_id:undefined},'订单问答 '+(selected||''))});
$('check-connection').onclick=()=>perform('connection','/api/connection-check',{},'模型连接检查');
$('retry-request').onclick=sendPending;
function applyFilters() {const before=selected;renderState();if(before!==selected) selectOrder(selected)}
$('order-filter').onchange=applyFilters;$('order-search').oninput=applyFilters;$('ledger-scope').onchange=renderState;
$('history-scope').onchange=()=>loadHistory().catch(e=>notify(e.message,true));
$('refresh').onclick=()=>boot().catch(e=>notify(e.message,true));
async function boot() {
  controls();const health=await api('/api/health');ready=health.api_version===2;
  $('app-version').textContent=health.version?'· v'+health.version:'· 旧服务，重启后可用逐笔核对';
  $('upgrade-note').hidden=ready;await refresh();controls();
  if(health.showcase){
    document.querySelector('.intro .sub').textContent='临时演示账本 · 预置一笔部分成交后撤单的委托，关闭服务后清空。';
    if(selected==='O-000001'&&!pending&&state.revision===3&&!busy){
      const record=await api('/api/runs/demo-audit');
      if(selected===record.order_id&&!lastDisplay&&!busy&&!pending)
        renderResult({...record.result,run_id:record.run_id,currentRevision:record.current_revision,showcasePreview:true},record.order_id,'示例回放 · 可展开流水或导出核验');
    }
  }
}
boot().catch(e=>notify(e.message,true));
