'use strict';
// BENCH is a build-time projection of synthetic evaluations. Visitor data only comes from /api/metrics.
const $=id=>document.getElementById(id);
const esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const write=(id,str)=>$(id).innerHTML=str;
const f=n=>n.toLocaleString('zh-CN');
const cost=n=>'$'+(n/1e9).toFixed(6);
const sum=(a,key)=>a.reduce((n,x)=>n+x[key],0);
const at=t=>new Date(t).toLocaleTimeString('zh-CN',{hour12:false});
const cards=arr=>arr.map(([title,v])=>'<div><small>'+esc(title)+'</small><strong>'+esc(v)+'</strong></div>').join('');
const table=(cols,rows)=>'<div class="scroll"><table><thead><tr>'+cols.map(h=>'<th>'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+
  rows.map(row=>'<tr>'+row.map(x=>'<td>'+esc(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
const band=(name,num,peak,display)=>'<div class="band"><span>'+esc(name)+'</span><i><em style="width:'+100*num/peak+'%"></em></i><b>'+esc(display)+'</b></div>';
const labels={ask:'问答',submit:'提交委托',fill:'模拟成交',cancel:'撤单'};
const reasons={conflict:'版本或状态冲突',invalid:'输入或范围不符',missing:'订单不存在',service:'服务异常',
  clarify:'需要澄清',quota:'额度限制',disabled:'模型未启用',evidence:'模型格式不符',timeout:'模型超时',size:'内容过长',network:'模型连接失败',format:'模型响应无法解析',unavailable:'模型不可用',rejected:'请求被拒绝'};
const describe=reason=>reasons[reason]||(/^provider_\d+_/.test(reason)?'模型服务异常 '+reason.split('_')[1]:'请求异常');
const outcome=r=>r.replay?'复用原结果':r.reason?(r.fallback?'规则接管 · ':'')+describe(r.reason):'完成';
let sample=null,filter='all',tab,serial=0;
function draw(){
  const rows=sample?.records.filter(r=>filter==='all'||(filter==='ask')===(r.op==='ask'))||[];
  const lat=rows.map(r=>r.ms).sort((a,b)=>a-b);
  const pct=q=>lat.length?f(lat[Math.ceil(lat.length*q)-1])+' ms':'—';
  const usage=rows.map(x=>x.usage).filter(Boolean),calls=sum(rows,'external');
  const unknown=calls-usage.length,tokens=sum(usage,'input')+sum(usage,'output');
  const changes=rows.filter(x=>x.adjusted).length,fall=rows.filter(x=>x.fallback).length;
  const shown=rows.filter(r=>!$('unusual').checked||r.reason||r.retries||r.adjusted);
  const counts=new Map();
  for(const r of rows)if(r.reason){
    const label=describe(r.reason);
    counts.set(label,(counts.get(label)||0)+1);
  }
  $('breakdown').textContent=Array.from(counts,([name,n])=>name+' '+n+' 次').join(' · ');
  $('breakdown').hidden=!counts.size;
  write('metrics',cards([['请求数',rows.length],['P95 耗时',pct(.95)],['模型请求',calls],[unknown?'已知部分估算费用':'峰时估算费用',unknown&&usage.length===0?'用量未知':cost(sum(usage,'nano'))]]));
  $('p50').textContent='P50 '+pct(.50);
  write('usage','<dl>'+[['已知用量',f(tokens)+' tokens'],['输入 / 输出',f(sum(usage,'input'))+' / '+f(sum(usage,'output'))],
    ['用量未知',unknown+' 次'],['规则接管 / 计划修正',fall+' / '+changes],['读取重试 / 复用结果',sum(rows,'retries')+' / '+rows.filter(x=>x.replay).length]].map(([k,v])=>'<dt>'+k+'</dt><dd>'+v+'</dd>').join('')+'</dl>');
  const chart=rows.slice(0,32).reverse(),max=Math.max(1,...chart.map(x=>x.ms));
  write('bars',chart.length?chart.map(x=>'<i class="'+(x.reason?'warn':'')+'" style="height:'+Math.max(3,140*x.ms/max)+'px" title="'+at(x.at)+' '+labels[x.op]+' '+x.ms+' ms"></i>').join(''):
    '<p>当前筛选下没有记录。<br><a href="/">回工作台运行双单示例</a></p>');
  $('axis').textContent=chart.length?'从左至右由早到晚 · 最近 '+chart.length+' 次 · 最高 '+max+' ms · 橙色为拦截或回退':'统计不包含本页的刷新。';
  write('historyTable',shown.length?table(['时间','操作','HTTP','处理结果','耗时','模型','工具','估算费用'],shown.map(r=>[
    at(r.at),labels[r.op],r.http,outcome(r)+(r.adjusted?' · 已修正':'')+(r.retries?' · 已重试':''),r.ms+' ms',r.external,r.tools,r.usage?cost(r.usage.nano):r.external?'未知':'—'])):'<p>暂无符合条件的操作。</p>');
  $('save').disabled=!sample?.records.length;
  for(const btn of document.querySelectorAll('[data-op]'))btn.setAttribute('aria-pressed',btn.dataset.op===filter);
}
async function refresh(){
  const n=++serial;
  $('refresh').disabled=true;$('notice').hidden=true;
  sample=null;draw();$('asof').textContent='正在加载…';
  try{
    const key=localStorage.getItem('ol.key');
    if(!key){sample=null;$('asof').textContent='请先在工作台创建模拟账户。';return}
    const r=await fetch('/api/metrics',{headers:{'X-Lab-Key':key},cache:'no-store',signal:AbortSignal.timeout(14000)});
    if(!r.ok)throw Error();
    const result=await r.json();
    if(n!==serial)return;
    sample=result;
    $('asof').textContent='更新于 '+at(result.now)+(result.truncated?' · 仅展示最近 120 条':' · 仅当前账户');
  }catch{
    sample=null;$('asof').textContent='未获取数据';
    $('notice').textContent='无法读取监控记录，请稍后刷新。';$('notice').hidden=tab!=='mine';
  }finally{
    if(n===serial){$('refresh').disabled=false;draw()}
  }
}
function save(){
  const data=tab==='mine'?sample:tab==='retrieval'?BENCH.coverage:tab==='load'?{runAt:BENCH.runAt,node:BENCH.node,load:BENCH.load,races:BENCH.races}:
    {started:BENCH.started,rateDate:BENCH.rateDate,arms:BENCH.arms,examples:BENCH.examples};
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=url;a.download='orderlab-'+tab+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
}
function panels(){
  const {load,arms,examples,races}=BENCH;
  const last=load.at(-1);
  write('load','<div class="numbers4">'+cards([['本地请求',f(sum(load,'n'))],['最高并发',last.level],['64 并发 · 请求/秒',f(last.rps)],['64 并发 · P95',last.p95+' ms']])+'</div>'+
    '<div class="split"><section class="card"><h2>每秒请求数</h2>'+load.map(r=>band(r.level+' 并发',r.rps,Math.max(...load.map(v=>v.rps)),r.rps)).join('')+'</section>'+
    '<section class="card"><h2>竞争写入验证</h2><p>同时提交 '+races.parallel+' 次相同委托，只记账 '+races.submitted+' 次，另外 '+races.replayed+' 次返回原结果。</p><p>同一版本同时提交不同成交，只有 1 笔成功，其余 '+races.conflicts+' 笔因版本冲突被拦截。重复问答只留下 1 条记录。</p></section></div>'+
    '<section class="card"><h2>各并发档位的三轮中位数</h2>'+table(['并发用户','累计请求','请求/秒','P50 (ms)','P95 (ms)','P99 (ms)'],load.map(r=>[r.level,r.n,r.rps,r.p50,r.p95,r.p99]))+
    '<p>每轮 64 个独立模拟账户，每个账户依次提交、成交、重复成交请求、撤单、问答和读取状态。每轮分别计算延迟分位数，再取三轮中位数。竞争写入验证单独计数。</p></section>'+
    '<p class="foot">采样于 '+BENCH.runAt.slice(0,10)+' UTC · Node '+BENCH.node+' · 本机 HTTP 回环与内存 SQLite。测试未调用模型，不能据此估算云端吞吐量。</p>');
  const names={flash:'Flash 原版',focus:'Flash 精简版',pro:'Pro 原版'};
  const labels={status:'状态',price:'限价',fills:'成交与价差',fees:'费用',balance:'资金守恒',refund:'撤单退款',frozen:'冻结'};
  const phrase=list=>(list||[]).map(k=>labels[k]).join('、')||'无有效选择';
  const failures=examples.filter(x=>x.choices.some(c=>!c.correct||!c.passed));
  write('models','<div class="numbers4">'+cards([['模拟订单题',examples.length],['真实模型调用',arms.length*examples.length],['账本与工具通过',sum(arms,'cash')+' / '+arms.length*examples.length],['峰时估算费用',cost(sum(arms,'nano'))]])+'</div>'+
    '<section class="card"><h2>同题对照</h2>'+table(['配置','原始选择','最终通过','P95','总 tokens','峰时估算'],arms.map(a=>[names[a.name],a.raw+'/32',a.passed+'/32',a.p95+' ms',f(a.tokens),cost(a.nano)]))+
    '<p>原始选择检查模型是否准确选全核验项。最终通过还要求服务端修正后的核验项、关键文本、资金快照和工具记录符合预期。三组使用同一套服务端规则。</p></section>'+
    '<section class="card"><h2>逐题查看 · '+failures.length+' 道题出现偏差</h2><p>先列出原始选择或最终结果有偏差的题目，展开可比较模型选择和服务端修正。</p>'+
    [...failures,...examples.filter(x=>!failures.includes(x))].map((x,i)=>'<details class="case" '+(i===0?'open':'')+'><summary>'+esc(x.id+'　'+x.q)+'</summary><p>预期核验项为'+esc(phrase(x.target.split(' ')))+'。</p>'+
    table(['配置','原始选择','最终选择','结果'],x.choices.map((v,j)=>[names[arms[j].name],phrase(v.raw),phrase(v.plan),v.passed?v.correct?'通过':'修正后通过':'未通过']))+'</details>').join('')+'</section>'+
    '<p class="foot">'+BENCH.started.slice(0,10)+' UTC · DeepSeek Flash 与 V4 Pro，32 道合成题，每种配置每题采样一次。已知场景用于工程回归，不能代表真实用户通过率。按 '+BENCH.rateDate+' 峰时单价估算，实际费用以账单为准。</p>');
}
function retrievalPanel(){
  const {rows,legacy,groups,overall,history,structural}=BENCH.coverage;
  const [base,,latest]=overall;
  const label={base:'原版 · 最多 2 条',wide:'仅放宽到 4 条',scope:'新版 · 按需检索'};
  const topics={C1:'可撤数量',C2:'撤单退款',C3:'重复撤单',C4:'费用',F1:'限价上限',F2:'成交价差',K1:'资金守恒',K2:'流水核对'};
  const names=ids=>ids.map(id=>id+' '+topics[id]).join('、')||'无';
  const pct=n=>(100*n).toFixed(1)+'%';
  const exact=x=>x.correct+' / '+x.n;
  const cohorts=[['单主题',groups.S],['三个及以上主题',groups.M],['明确排除',groups.N],['反问与边界',groups.B],['历史回归',history],['三主题排列验证',structural]];
  const misses=legacy.filter(r=>!r.scope.ok);
  write('retrieval','<div class="numbers4">'+cards([['原版完整命中',exact(base)],['新版完整命中',exact(latest)],
    ['历史回归',exact(history[2])],['组合验证',exact(structural[2])]])+'</div>'+
    '<section class="card"><h2>一次问四件事，检索会漏掉哪一条？</h2>'+
    '<p>“请列出手续费、最高买入价、成交价差和撤单退款。” 原版只带回两条规则。新版根据问题中的独立主题增加检索条数，最多四条。</p>'+
    '<p>40 道合成题逐题比较送入模型前的规则集合，多选或漏选都算未命中。核验时补充的规则另记。</p>'+
    table(['检索方式','完整命中','漏检','误引','精确率','召回率','平均字符'],overall.map(m=>[label[m.arm],exact(m),m.miss,m.extra,pct(m.precision),pct(m.recall),m.avg.toFixed(2)]))+
    '<p>按规则条数计算精确率和召回率。平均字符只统计入选的规则正文，不能直接折算成模型费用。</p></section>'+
    '<section class="card"><h2>分组表现</h2>'+table(['题组',...overall.map(m=>label[m.arm])],cohorts.map(([name,stats])=>[name,...stats.map(exact)]))+
    '<p>历史回归沿用原标签。组合验证把 8 条规则每次取 3 条，按正序和逆序提问，检查顺序是否改变结果。各组独立展示，不合并计算总分。</p></section>'+
    '<section class="card"><div class="line"><h2>逐题核对</h2><select id="cohort" aria-label="检索题组">'+
    [['M','多主题'],['N','明确排除'],['S','单主题'],['B','反问与边界'],['H','历史未命中（'+misses.length+'）'],['all','全部 40 道压力题']].map(([k,v])=>'<option value="'+k+'">'+v+'</option>').join('')+
    '</select></div><div id="scopeCases"></div></section>'+
    '<section class="card"><h2>仍有两道历史题未命中</h2><p>“报十元的买单，能按十元零一分成交吗？”需要理解两个中文金额的大小关系。另一题只提到“两毛”，缺少说明款项来源的上下文。旧题把它标为价差，新题 B10 要求先澄清。两套标准各自保留。</p>'+
    '<a href="/">'+esc('去工作台试试「同时核对四项规则」 →')+'</a></section>'+
    '<p class="foot">v1.5 · 开发者自拟回归题，涉及调试和模板复用。数据只衡量规则选择，不代表真实用户问答准确率。'+
    '<a href="https://github.com/renjh76/order-agent-lab/blob/main/docs/Retrieval-v1.5.md">查看方法与局限</a></p>');
  function cases(){
    const key=$('cohort').value;
    const items=key==='H'?misses:rows.filter(r=>key==='all'||r.id[0]===key);
    write('scopeCases',items.map((row,i)=>'<details class="case" '+(row.id==='M04'||(i===0&&key!=='M')?'open':'')+'><summary>'+
      esc(row.id+'　'+row.q)+'</summary><p>应检索　'+esc(names(row.target))+'</p>'+
      table(['方案','实际检索','结果'],overall.map(({arm})=>[label[arm],names(row[arm].ids),row[arm].ok?'命中':
        [row[arm].miss.length?'漏 '+row[arm].miss.join('、'):'',row[arm].extra.length?'多 '+row[arm].extra.join('、'):''].filter(Boolean).join(' / ')]))+'</details>').join(''));
  }
  $('cohort').onchange=cases;cases();
}
function change(){
  tab=['load','models','retrieval'].includes(location.hash.slice(1))?location.hash.slice(1):'mine';
  for(const name of ['mine','load','models','retrieval'])$(name).hidden=tab!==name;
  for(const link of document.querySelectorAll('.switch a'))link.setAttribute('aria-current',link.hash==='#'+tab?'page':'false');
  $('scope').textContent={retrieval:'规则检索实验 · 观察模型接收了哪些依据',mine:'当前模拟账户 · 最近 24 小时的操作记录',load:'本地隔离压测 · 独立模拟账户，不含公网流量',models:'真实 API 实验 · 固定样本，浏览报告不消耗额度'}[tab];
  $('notice').hidden=true;$('refresh').hidden=tab!=='mine';
  document.querySelector('footer a[href*="/docs/"]').href='https://github.com/renjh76/order-agent-lab/blob/main/docs/'+
    (tab==='retrieval'?'Retrieval-v1.5.md':'Operations-v1.4.md');
  if(tab==='mine')refresh();else{serial++;$('save').disabled=false}
}
for(const btn of document.querySelectorAll('[data-op]'))btn.onclick=()=>{filter=btn.dataset.op;draw()};
$('unusual').onchange=draw;$('refresh').onclick=refresh;$('save').onclick=save;
window.addEventListener('hashchange',()=>{change();window.scrollTo(0,0)});
window.addEventListener('load',()=>window.scrollTo(0,0));
panels();retrievalPanel();change();
