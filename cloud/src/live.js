// The dashboard reads the account's existing telemetry. No questions or ledger requests.
let feed=null,feedEpoch=0,feedTimer,feedPending,feedKey='',focusTrace='',paused=false,practice=false,misses=0;
const stepNames={probe:'核对分支条件',input:'接收请求',snapshot:'读取快照',guard:'问题与权限检查',dedup:'重复请求检查',
  resolve:'追问上下文',audit:'账本审计',reserve:'登记问答',decompose:'拆分任务',orders:'读取订单',
  retrieve:'检索规则',route:'选择路径',budget:'额度检查',provider:'请求模型',plan:'确定核验项',
  rules:'补齐规则',ledger:'账本复算',critic:'独立复核',repair:'补查缺项',compose:'生成答复',
  persist:'保存结果',respond:'返回快照'};
const traceState={ok:'完成',retry:'重试',adjusted:'修正',fallback:'转规则',stopped:'拦截',error:'失败'};
const outcomeNames={replay:'复用结果',degraded:'规则接管',completed:'核验完成',clarify:'待澄清',rejected:'已拦截',conflict:'请求冲突',error:'处理失败'};
const issueNames={processing:'处理失败',provider:'模型未返回有效计划',unavailable:'模型未发出',slow:'耗时 ≥ 5 秒',missing:'费用未知'};
const pathLabel=x=>({'deepseek-flash':'Flash','deepseek-v4-pro':'Pro',rules:'规则',other:'未进入路由'})[x]||'—';
const msText=v=>v==null?'—':f(v)+' ms';
const percent=(a,b)=>b?(a/b*100).toFixed(1)+'%':'—';
const priceText=x=>x.unknown===x.calls&&x.calls?'未知':cost(x.nano);
const isAlarm=r=>r.outcome==='error'||r.fallback||r.ms>=5000||r.external&&(!r.usage||r.provider!=='ok');
const when=t=>new Date(t).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour12:false,hour:'2-digit',minute:'2-digit',second:'2-digit'});
function liveExport(){
  const minutes=Number($('range').value);
  const records=feed?.records.filter(r=>r.op==='ask'&&r.at>feed.now-minutes*60000)||[];
  return {version:feed?.version,source:practice?'synthetic':'account',now:feed?.now,window_minutes:minutes,
    truncated:!!feed?.truncated,rates_as_of:feed?.rates_as_of,agent:agentHealth(records),records:records.filter(r=>r.schema===2)};
}
function drawDetail(r,review=false){
  const el=$('tracePanel');
  if(!r){
    write('tracePanel','<h2>单次执行</h2><p>选中左侧或上方的一次问答，查看各阶段耗时与复核结果。</p>');
    return;
  }
  const calls=r.spans.filter(x=>x.name==='provider');
  const provider=calls.length?{ms:calls.reduce((n,x)=>n+x.ms,0)}:null;
  const failure=r.spans.find(x=>['error','stopped'].includes(x.state));
  const actual=r.replay?'沿用原结果':r.actual?pathLabel(r.actual):'未形成计划';
  const u=r.usage;
  const money=u?(r.model_calls?.some(x=>!x.usage)?'已知部分 ':'')+f(u.input+u.output)+' tokens · '+cost(u.nano):r.external?'用量未知，未计入费用':'未发出模型请求';
  const check=r.approved===true?'通过 · '+r.rounds+' 轮':r.approved===false?'未通过':'未执行';
  const detail=r.outcome==='error'?'执行中止于'+(stepNames[failure?.name]||'服务处理')+'。请先核对账本版本与执行记录。':
    r.outcome==='conflict'?'请先刷新账本，确认版本或重复请求状态。':
    r.outcome==='clarify'?'补充比较对象或核验主题后再问。':
    r.outcome==='rejected'?'请检查输入内容和当前选中的模拟订单。':
    r.replay?'该次请求复用了已保存的答复，没有再次核验或计费。':'';
  const tell=[];
  if(r.queue)tell.push('后台执行共 '+r.queue.elapsed+' 毫秒，含排队 '+r.queue.wait+' 毫秒，重试 '+r.queue.retries+' 次，接管 '+r.queue.takeovers+' 次。');
  if(r.workflow)tell.push('分步核验 '+r.workflow.done+'/'+r.workflow.total+'，重规划 '+r.workflow.replans+' 次，复用 '+r.workflow.retained+' 项。');
  if(r.recovery?.actions.length)tell.push(recoveryText(r.recovery.actions)+'。');
  if(r.memory){
    const name={direct:'独立提问',switch:'切换话题',repeat:'沿用上一问',append:'追加核验项',recall:'回看指定轮次',preference:'使用本机偏好'}[r.memory.origin];
    tell.push(name+'，已记录 '+r.memory.depth+' 轮摘要。'+(r.memory.refreshed?'账本已变化，已重新计算。':''));
  }
  if(r.fallback)tell.push(describe(r.provider_reason)+(r.outcome==='degraded'?'，已由规则完成核验。':'，转入规则处理。'));
  if(detail)tell.push(detail);
  if(r.ms>=5000)tell.push('超过 5 秒阈值，耗时最长的阶段为'+stepNames[r.spans.reduce((a,b)=>a.ms>=b.ms?a:b).name]+'。');
  if(r.adjusted)tell.push('模型选择的核验项经规则修正。');
  if(!r.recovery&&r.rounds>1)tell.push('首次复核要求补查，补查没有重发模型请求。');
  const meta=[['所选路径 → 实际规划',pathLabel(r.route?.selected)+' → '+actual],
    ['模型阶段',msText(provider?.ms)+(r.external?' · '+r.external+' 次':'')],['用量与峰时估算',money],['独立复核',check],['工具调用 / 读取重试',r.tools+' / '+r.retries]];
  write('tracePanel','<div class="line"><h2>单次执行 · '+esc(outcomeNames[r.outcome])+'</h2><strong>'+msText(r.ms)+'</strong></div>'+
    '<small>'+when(r.at)+' · HTTP '+r.http+'</small><code>'+esc(r.trace_id)+'</code>'+
    (tell.length?'<p class="traceNote">'+esc(tell.join(' '))+'</p>':'')+
    '<dl>'+meta.map(([k,v])=>'<dt>'+k+'</dt><dd>'+esc(v)+'</dd>').join('')+'</dl>'+
    '<details id="stages" '+(review||$('stages')?.open?'open':'')+'><summary>逐步耗时 · '+r.spans.length+' 个阶段</summary>'+
    r.spans.map(s=>'<div class="spanRow '+(s.state==='ok'?'':'flag')+'"><span>'+esc(stepNames[s.name]||'其他')+'</span>'+
      '<i><em style="width:'+Math.min(100,s.ms*100/Math.max(1,r.ms))+'%"></em></i><small>'+esc(traceState[s.state]||'—')+'</small><b>'+msText(s.ms)+'</b></div>').join('')+
    '<small>条长为该阶段占总耗时的比例。0 ms 表示计时未观测到时间差。</small></details>');
}
function drawFeed(review=false){
  const {records,agent:h,truncated}=liveExport();
  $('save').disabled=!feed||!records.length;
  $('feedState').textContent=practice?'故障演练 · 模拟数据':misses?'读取中断':paused?'已暂停自动刷新':!feed?'等待监控数据':'当前账户 · 15 秒刷新';
  $('feedDate').textContent=practice?'预设的时间与模型响应，不消耗额度':feed?'更新于 '+when(feed.now)+(truncated?' · 仅最近 120 条操作':'')+(h.legacy?' · 跳过旧记录 '+h.legacy+' 条':''):'';
  $('practice').textContent=practice?'返回我的数据':'查看故障演练';
  $('refresh').disabled=practice||!!feedPending;
  $('pauseLive').hidden=practice||!feedKey;
  $('pauseLive').textContent=paused?'恢复刷新':'暂停刷新';
  write('liveStats',cards([['问答请求',h.requests],['模型计划有效率',percent(h.valid,h.calls)],['问答 P95',msText(h.p95)],[h.unknown?'峰时估算（部分）':'峰时估算',h.calls?priceText(h):h.requests?'$0.000000':'—']]));
  write('healthNotes','<div class="signal '+(h.alerts.length?'attention':'')+'"><strong>'+
    (h.alerts.length?'需要关注':h.requests?'未触发告警':'暂无追踪记录')+'</strong><span>'+
    (h.alerts.length?h.alerts.map(a=>issueNames[a.code]+' '+a.n+' 次').join(' · '):h.requests?'当前窗口内未发现模型故障、处理失败、慢请求或用量缺失。':'在工作台查询订单，或查看故障演练。')+'</span>'+
    (h.alerts.length?'<button id="showAlarm">定位告警</button>':!h.requests?'<a href="/">打开工作台 →</a>':'')+'</div>');
  if($('showAlarm'))$('showAlarm').onclick=()=>{$('traceFilter').value='alert';focusTrace='';drawFeed(true);$('traceList').scrollIntoView({block:'nearest'})};
  const stats=h.recovery;
  $('healthNotes').insertAdjacentHTML('beforeend','<p class="caption">已纠错 '+stats.recovered+' 次，含快照改查 '+stats.rerouted+' 次、重新计算 '+stats.rebuilt+' 次。停止回答 '+stats.stopped+' 次。 <a href="/ops#recovery">查看纠错评测</a></p>');
  const mode=$('traceFilter').value;
  const selected=records.filter(r=>mode==='all'||(mode==='alert'?isAlarm(r):mode==='fallback'?r.fallback:mode==='external'?r.external:
    mode==='blocked'?['clarify','rejected','conflict'].includes(r.outcome):r.retries||r.rounds>1||r.recovery?.actions.length));
  const current=selected.find(r=>r.trace_id===focusTrace)||selected[0];
  const missing=!practice&&location.hash.startsWith('#live/')&&focusTrace&&!records.some(r=>r.trace_id===focusTrace);
  const box=$('traceList'),top=box.scrollTop;
  write('traceList',(missing?'<p>目标追踪不在当前窗口内。请检查时间范围、账户或记录保留期限。</p>':'')+(selected.length?selected.map(r=>
    '<button class="traceRow" aria-pressed="'+(current===r)+'" data-ref="'+r.trace_id+'"><span><strong class="'+(isAlarm(r)?'warn':'')+'">'+
    esc(outcomeNames[r.outcome])+'</strong><small>'+esc(r.provider_reason?describe(r.provider_reason):r.replay?'无需调用':pathLabel(r.route?.selected))+'</small></span>'+
    '<span>'+msText(r.ms)+'<small>'+at(r.at)+' · '+esc(practice?r.trace_id:r.trace_id.slice(0,6))+'</small></span></button>').join(''):'<p>当前条件下没有问答。</p>'));
  box.scrollTop=top;
  drawDetail(current,review);
  write('paths','<h2>按所选路径对照</h2><p>业务完成 '+h.completed+' 次，其中规则接管后完成 '+records.filter(r=>r.outcome==='degraded').length+
    ' 次。拦截或澄清 '+h.blocked+' 次，复用 '+h.replayed+' 次，处理失败 '+h.failed+' 次。</p>'+
    (h.requests?table(['所选路径','请求','模型有效 / 调用','复核通过','规则接管','问答 P95','已知费用','未知用量'],h.paths.map(p=>
      [pathLabel(p.path),p.n,p.calls?p.valid+' / '+p.calls:'—',p.approved,p.fallback,msText(p.p95),p.missing===p.calls&&p.calls?'未知':cost(p.nano),p.missing])):'')+
    '<p>有效模型返回 '+h.valid+' / '+h.calls+' 次，模型阶段 P95 '+msText(h.provider_p95)+'。已知用量 '+f(h.tokens)+' tokens，未知 '+h.unknown+
    ' 次。计划修正 '+h.adjusted+' 次，补查通过 '+h.repaired+' 次。</p><small>按每次请求计数，包括已验证的条件检查和最终规划。复用、未发出模型请求的规则接管都不计入模型调用分母。费用未知时仅汇总已知部分。</small>');
}
function stopFeed(){
  clearTimeout(feedTimer);feedEpoch++;
  feedPending?.abort();feedPending=null;
}
function startFeed(){
  feed=null;misses=0;practice=false;paused=false;feedKey='';
  focusTrace=location.hash.split('/')[1]||'';$('range').value='1440';$('traceFilter').value='all';
  updateFeed();
}
function scheduleFeed(){
  clearTimeout(feedTimer);
  if(tab==='live'&&!practice&&!paused&&!document.hidden&&feedKey)
    feedTimer=setTimeout(updateFeed,15000*2**Math.min(3,misses));
}
async function updateFeed(){
  if(tab!=='live'||practice||feedPending||location.hash.split('/')[0]!=='#live')return;
  const epoch=++feedEpoch;
  let key='';
  try{key=localStorage.getItem('ol.key')||''}catch{}
  if(key!==feedKey){feed=null;misses=0;feedKey=key}
  const warning=$('feedWarning');
  warning.hidden=true;
  if(!key){drawFeed();$('feedState').textContent='请先创建模拟账户';return}
  const ctrl=new AbortController();
  feedPending=ctrl;$('refresh').disabled=true;
  const timeout=setTimeout(()=>ctrl.abort(),12000);
  try{
    const response=await fetch('/api/metrics',{headers:{'X-Lab-Key':key},cache:'no-store',signal:ctrl.signal});
    if(!response.ok)throw Error();
    const data=await response.json();
    if(epoch!==feedEpoch)return;
    if(!Array.isArray(data.records)||!Number.isFinite(data.now))throw Error();
    feed=data;misses=0;
  }catch{
    if(epoch!==feedEpoch)return;
    misses++;
    warning.hidden=false;
    warning.textContent='监控数据读取失败。'+(feed?'下方保留上一次快照。':'暂无可用快照。')+
      (paused?'请手动重试。':(15*2**Math.min(3,misses))+' 秒后重试。');
  }finally{
    clearTimeout(timeout);
    if(epoch===feedEpoch){feedPending=null;drawFeed(!!focusTrace&&!$('tracePanel').children.length);scheduleFeed()}
  }
}
function bindFeed(){
  $('range').onchange=()=>drawFeed();
  $('traceFilter').onchange=()=>{focusTrace='';drawFeed()};
  $('traceList').onclick=e=>{
    const btn=e.target.closest('button[data-ref]');if(!btn)return;
    focusTrace=btn.dataset.ref;drawFeed(true);
    if(innerWidth<761)$('tracePanel').scrollIntoView({block:'start'});
    else $('tracePanel').focus({preventScroll:true});
  };
  $('pauseLive').onclick=()=>{paused=!paused;stopFeed();drawFeed();if(!paused)updateFeed()};
  $('practice').onclick=()=>{
    stopFeed();misses=0;focusTrace='';paused=false;feedKey='';
    $('traceFilter').value='all';$('range').value='1440';$('feedWarning').hidden=true;
    practice=!practice;feed=practice?BENCH.traceDemo:null;
    if(practice){focusTrace=feed.records.find(r=>r.provider_reason==='timeout')?.trace_id||'';drawFeed(true)}else{focusTrace=location.hash.split('/')[1]||'';drawFeed();updateFeed()}
  };
  document.addEventListener('visibilitychange',()=>{
    if(tab!=='live'||practice)return;
    if(document.hidden){stopFeed();$('refresh').disabled=false}
    else if(!paused)updateFeed();
  });
  window.addEventListener('storage',e=>{
    if(tab==='live'&&!practice&&(e.key==='ol.key'||e.key===null)){
      stopFeed();feed=null;feedKey='';focusTrace='';drawFeed();updateFeed();
    }
  });
}
