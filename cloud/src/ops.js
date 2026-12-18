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
const labels={queue:'后台任务',workflow:'分步核验',ask:'问答',submit:'提交委托',fill:'模拟成交',cancel:'撤单'};
const reasons={invalid_step:'模型步骤不匹配',turn_limit:'轮次上限',token_limit:'用量上限',usage_unknown:'用量缺失',verification:'核验失败',conflict:'版本或状态冲突',invalid:'输入或范围不符',missing:'订单不存在',service:'服务异常',
  clarify:'需要澄清',quota:'额度限制',disabled:'模型未启用',evidence:'模型格式不符',timeout:'模型超时',size:'内容过长',network:'模型连接失败',format:'模型响应无法解析',unavailable:'模型不可用',rejected:'请求被拒绝'};
const describe=reason=>reasons[reason]||(/^provider_\d+_/.test(reason)?'模型服务异常 '+reason.split('_')[1]:'请求异常');
const outcome=r=>r.queue?.phase==='completed'?'后台已完成':r.op==='queue'&&r.http===202?'已接收':r.replay?'复用原结果':r.reason?(r.fallback?'规则接管 · ':'')+describe(r.reason):'完成';
let sample=null,filter='all',tab,serial=0;
function draw(){
  const rows=sample?.records.filter(r=>filter==='all'||(filter==='trade'?!['ask','workflow','queue'].includes(r.op):filter==='queue'?!!r.queue||r.op==='queue':filter==='workflow'?(!!r.workflow&&!r.queue)||r.op==='workflow':r.op===filter))||[];
  const lat=rows.map(r=>r.ms).sort((a,b)=>a-b);
  const pct=q=>lat.length?f(lat[Math.ceil(lat.length*q)-1])+' ms':'—';
  const usage=rows.map(x=>x.usage).filter(Boolean),calls=sum(rows,'external');
  const unknown=calls-sum(rows.map(r=>({n:r.model_calls?r.model_calls.filter(a=>a.usage).length:Number(!!r.usage)})),'n'),tokens=sum(usage,'input')+sum(usage,'output');
  const changes=rows.filter(x=>x.adjusted).length,fall=rows.filter(x=>x.fallback).length;
  const shown=rows.filter(r=>!$('unusual').checked||r.reason||r.retries||r.adjusted||r.recovery?.actions.length);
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
    ['按需跳过模型',rows.filter(r=>['auto','adaptive','hybrid'].includes(r.route?.policy)&&r.route.selected==='rules').length+' 次'],['用量未知',unknown+' 次'],['规则接管 / 计划修正',fall+' / '+changes],['读取重试 / 复用结果',sum(rows,'retries')+' / '+rows.filter(x=>x.replay).length]].map(([k,v])=>'<dt>'+k+'</dt><dd>'+v+'</dd>').join('')+'</dl>');
  const chart=rows.slice(0,32).reverse(),max=Math.max(1,...chart.map(x=>x.ms));
  write('bars',chart.length?chart.map(x=>'<i class="'+(x.reason?'warn':'')+'" style="height:'+Math.max(3,140*x.ms/max)+'px" title="'+at(x.at)+' '+labels[x.op]+' '+x.ms+' ms"></i>').join(''):
    '<p>当前筛选下没有记录。<br><a href="/">回工作台运行双单示例</a></p>');
  $('axis').textContent=chart.length?'从左至右由早到晚 · 最近 '+chart.length+' 次 · 最高 '+max+' ms · 橙色为拦截或回退':'统计不包含本页的刷新。';
  write('historyTable',shown.length?table(['时间','操作','HTTP','处理结果','耗时','路由','请求次数','工具','估算费用'],shown.map(r=>[
    at(r.at),labels[r.op],r.http,outcome(r)+(r.adjusted?' · 已修正':'')+(r.retries?' · 已重试':''),r.ms+' ms',r.route?routeName[r.route.selected]+(r.fallback?' → 规则':''):'—',r.external,r.tools,r.usage?cost(r.usage.nano):r.external?'未知':'—'])):'<p>暂无符合条件的操作。</p>');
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
    if(n!==serial)return;
    sample=null;$('asof').textContent='未获取数据';
    $('notice').textContent='无法读取监控记录，请稍后刷新。';$('notice').hidden=tab!=='mine';
  }finally{
    if(n===serial){$('refresh').disabled=false;draw()}
  }
}
function save(){
  const data=tab==='live'?liveExport():tab==='mine'?sample:tab==='queue'?BENCH.queue:tab==='workflow'?BENCH.workflow:tab==='recovery'?BENCH.recovery:tab==='memory'?BENCH.memory:tab==='react'?BENCH.react:tab==='composite'?BENCH.composite:tab==='holdout'?BENCH.holdout:tab==='routing'?BENCH.routing:tab==='reliability'?BENCH.reliability:tab==='team'?BENCH.collaboration:tab==='retrieval'?BENCH.coverage:tab==='load'?{runAt:BENCH.runAt,node:BENCH.node,load:BENCH.load,races:BENCH.races}:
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
function teamPanel(){
  const {summary:arms,team,tasks,rounds,node,measuredAt}=BENCH.collaboration;
  const [old,once,full]=arms,labels={original:'v1.5 原版',single:'v1.6 单遍',team:'v1.6 协作'};
  const fixed=team.filter(r=>r.action==='repair').length,stopped=team.filter(r=>r.action==='stop').length;
  const faultName={missingRule:'遗漏退款依据',missingFact:'漏算成交均价',persistent:'补查后仍缺金额',badTotal:'总额偏差一分',
    badPrice:'把两单均价简单平均',stale:'账本版本过期',wrongOrder:'流水混入第三笔订单',wrongSource:'规则原文不匹配',wrongLeader:'金额较高的订单标错'};
  const total=tasks.cases.length;
  write('team','<div class="numbers4">'+cards([['正常任务',full.passed+' / '+total],['缺项补齐',fixed+' 类'],['冲突或缺证拦截',stopped+' 类'],['新增模型调用',full.calls+' 次']])+'</div>'+
    '<section class="card"><h2>两笔订单，成交均价为什么是 10.20 元？</h2>'+
    '<p>第一笔成交 40 股，支出 392 元。第二笔成交 20 股，支出 220 元。合并后，612 元除以 60 股，得到每股 10.20 元。直接平均两笔的成交均价会得到 10.40 元。</p>'+
    '<div class="teamNote">规划器拆分问题，检索器找规则，账本模块按订单汇总。复核器另从成交和流水重算。调度器只允许补查一次，数值冲突时停止回答。</div>'+
    '<p><a href="/">去工作台运行双单示例，再选「资金去向与均价」 →</a></p></section>'+
    '<section class="card"><h2>新计算能力和独立复核分别带来什么？</h2>'+
    table(['运行方式','任务通过','P50 (ms)','P95 (ms)','模型请求','Tokens'],arms.map(a=>[labels[a.arm],a.passed+' / '+total,a.p50,a.p95,a.calls,a.tokens]))+
    '<p>单遍和协作使用相同的计算方法。两组都答对 '+once.passed+' 题，协作组另有 '+full.repairs.length+' 题补查了依据。正常题上的提升来自新增计算。全部采用免费规则模式，不能由此估算在线模型耗时。</p></section>'+
    '<section class="card"><h2>故障注入 · '+team.length+' 种异常</h2>'+
    table(['注入的错误','单遍流程','协作流程'],team.map(v=>[faultName[v.key],'未独立复核',v.action==='repair'?'补查后通过':'停止回答 · 409']))+
    '<p>在账本工具返回后人为修改中间结果。单遍流程缺少第二次检查。错误只在隔离测试中注入，不计入正常题得分。</p></section>'+
    '<section class="card"><div class="line"><h2>逐题对照</h2><select id="teamGroup" aria-label="协作题组"><option value="all">全部任务</option><option value="R">资金去向</option><option value="A">加权均价</option><option value="C">常规与边界</option></select></div><div id="teamCases"></div></section>'+
    '<p class="foot">'+measuredAt.slice(0,10)+' UTC · Node '+node+' · 本地 Worker 和内存 SQLite。每组预热后轮换执行 '+rounds+' 轮，每题各轮均通过才记为通过。开发者自拟题，不能推断真实用户准确率。</p>');
  function drawCases(){
    const filter=$('teamGroup').value;
    write('teamCases',tasks.cases.filter(([id])=>filter==='all'||id[0]===filter).map(([id,a,b,q,expected],i)=>{
      const inputs=[a,b].filter(Boolean).map(k=>{
        const [sym,n,p,fills,cancel]=tasks.fixtures[k-1];
        return sym+' · '+n+' 股 × '+p+' 元 · '+(fills.map(([qty,price])=>qty+' 股按 '+price+' 元成交').join('，')||'未成交')+(cancel?'，余量撤销':'');
      });
      return '<details class="case" '+(i===0?'open':'')+'><summary>'+esc(id+'　'+q)+'</summary>'+
        inputs.map(s=>'<small>'+esc(s)+'</small>').join('')+'<p>'+esc(Array.isArray(expected)?'核验关键值　'+expected.join('、'):expected===422?'需要澄清':'应拒绝请求')+'</p>'+
        '<p>'+esc(arms.map(arm=>labels[arm.arm]+' '+(arm.failed.includes(id)?'未通过':arm.repairs.includes(id)?'补查后通过':'通过')).join('　'))+'</p></details>';
    }).join(''));
  }
  $('teamGroup').onchange=drawCases;drawCases();
}
function reliabilityPanel(){
  const {sample,protocol,regression}=BENCH.reliability;
  const {rows,models,baseline,faults}=sample;
  const names={'deepseek-flash':'Flash','deepseek-v4-pro':'Pro'};
  const terms={status:'股数与状态',fills:'成交与价差',refund:'撤单退款',frozen:'冻结',fees:'费用',price:'限价',balance:'守恒'};
  const explain=values=>values?.map(k=>terms[k]).join('、')||'无';
  const n=protocol.tasks.length,score=x=>x+' / '+n;
  const primary=rows.filter(x=>!x.repeat);
  const passed=items=>items.filter(x=>x.pass).length;
  const summary=models.map(model=>{
    const all=rows.filter(x=>x.model===model),main=all.filter(x=>!x.repeat);
    const sorted=all.map(x=>x.ms).sort((a,b)=>a-b);
    const times=q=>f(sorted[Math.ceil(q*all.length)-1])+' ms';
    const repeats=all.filter(x=>x.repeat);
    const matches=repeats.filter(x=>x.raw.slice().sort().join()===main.find(y=>y.id===x.id).raw.slice().sort().join()).length;
    const revised=regression.rows.filter(r=>r.paired.find(p=>p.model===model).pass).length;
    return {name:names[model],raw:main.filter(x=>x.rawOK).length,single:passed(main.map(x=>x.single)),
      team:passed(main.map(x=>x.team)),revised,stable:matches+' / '+repeats.length,p50:times(.5),p95:times(.95),
      input:sum(all.map(x=>x.usage),'input'),output:sum(all.map(x=>x.usage),'output'),fee:cost(sum(all,'nano'))};
  });
  const fixed=regression.rows.filter(x=>x.rules).length;
  const delta=primary.filter(r=>!r.single.pass&&r.team.pass).length;
  const stopped=faults.filter(x=>x.team==='blocked').length;
  const repaired=faults.filter(x=>x.team==='repaired').length;
  const changed=regression.rows.filter(r=>r.paired.some(p=>p.changed)).map(r=>r.id).join('、');
  write('reliability','<div class="numbers4">'+cards([['主问题',n+' 道'],['真实模型调用',rows.length+' 次'],
    ['补齐证据后通过',delta+' 例'],['峰时估算 · 美元',cost(sum(rows,'nano'))]])+'</div>'+
    '<section class="card"><h2>独立复核多解决了哪道题？</h2>'+
    '<p>D1 要求拆解两笔订单的资金去向，并计算成交均价。两款模型都漏选了撤单退款。程序补上步骤后，单遍流程仍缺少资金守恒依据 K2。复核器补查了这条规则，金额未变，也没有再次请求模型。</p>'+
    table(['规划方式','原始规划命中','单遍回放','协作实测','修复后回放'],[
      ['纯规则','—','未测',score(passed(baseline)),score(fixed)],
      ...summary.map(s=>[s.name,score(s.raw),score(s.single),score(s.team),score(s.revised)])])+
    '<p>原始规划只考核所选步骤。完整通过还要满足答案、引用、订单范围和追问上下文要求。单遍复用同一次模型输出，关闭独立复核。</p>'+
    '<div class="finding"><strong>两道追问为什么失分？</strong> M1、M3 的金额正确，但继承了多余的订单状态。修复后仅在缺少计算目标时补默认步骤。'+
    '回放使用旧输出，'+esc(changed)+' 的模型输入已变化。最后一列没有重新调用模型。</div></section>'+
    '<section class="card"><div class="line"><h2>逐题查看规划与证据</h2><select id="reliabilityFilter" aria-label="可靠性题组">'+
    '<option value="all">全部主问题</option><option value="fail">协作未通过</option><option value="delta">复核带来变化</option><option value="M">多轮追问</option><option value="guard">拒绝与澄清</option></select></div><div id="reliabilityCases"></div></section>'+
    '<section class="card"><h2>响应时间与成本</h2>'+
    table(['模型','中位耗时','P95','输入 tokens','输出 tokens','峰时估算','重复一致'],summary.map(s=>[s.name,s.p50,s.p95,f(s.input),f(s.output),s.fee,s.stable]))+
    '<p>每款模型 12 次主测，另有 3 次重复采样。重复一致按原始步骤集合判断。耗时从本地发起问答到读取完响应，包含外部网络。每组只有 15 次，P95 等于本组最大值。估算考虑缓存命中，实际费用以账单为准。</p></section>'+
    '<section class="card"><h2>出现异常时，系统如何处理？</h2>'+
    '<p>两份 D1 计划分别注入四类故障。单遍均未复核，协作流程补齐 '+repaired+' 例缺项，拦截 '+stopped+' 例冲突。</p>'+
    table(['离线注入','处理结果'],[['缺少均价','补算一次后通过'],['释放金额相差 0.01 元','停止回答'],['过期账本或混入其他订单','停止回答'],['无效规划、服务错误或超时','规则接管，不重复请求']])+
    '<p>另有 '+sample.guards.length+' 道拒绝或澄清题在调用前拦截。模拟故障用于检查保护措施，不代表线上故障率。</p></section>'+
    '<p class="foot">'+esc(sample.started.slice(0,10))+' UTC · v1.6 实测与 v1.7 离线回放。使用自拟问题和模拟订单，不代表真实用户准确率。导出可获得题目、逐次用量和回放结果。</p>');
  function drawTrials(){
    const group=$('reliabilityFilter').value;
    if(group==='guard'){
      write('reliabilityCases',protocol.guards.map(c=>{
        const g=sample.guards.find(x=>x.id===c.id);
        return '<details class="case"><summary>'+esc(c.id+'　'+c.q)+'</summary><p>'+g.status+
          (g.status===422?' · 需要澄清':' · 拒绝请求')+'，模型调用 '+g.calls+' 次</p></details>';
      }).join(''));
      return;
    }
    const cases=protocol.tasks.filter(c=>group==='all'||group==='M'&&c.prior||primary.some(x=>x.id===c.id&&
      (group==='fail'&&!x.team.pass||group==='delta'&&x.single.pass!==x.team.pass)));
    write('reliabilityCases',cases.map((c,i)=>{
      const rev=regression.rows.find(x=>x.id===c.id);
      const lead=c.prior?'上一问　'+c.prior+(c.change==='fill'?'　随后按 10 元追加成交 5 股':c.change?'　随后撤销剩余委托':''):'';
      const results=primary.filter(x=>x.id===c.id);
      const label=results.some(x=>!x.team.pass)?'范围偏差':results.some(x=>!x.single.pass)?'补查通过':'通过';
      return '<details class="case" '+(!i?'open':'')+'><summary><span>'+label+'</span>'+esc(c.id+'　'+c.q)+'</summary>'+
        (lead?'<p>'+esc(lead)+'</p>':'')+'<p>预期步骤　'+esc(explain(c.plan.split(' ')))+'<br>核对内容　'+esc(c.facts.join(' · '))+'</p>'+
        table(['模型','原始规划','程序修正后','单遍','复核结果','修复后规划'],results.map(x=>[
          names[x.model],explain(x.raw),explain(x.team.plan),x.single.pass?'通过':x.single.refs.length?'缺 '+x.single.refs.join('、'):'范围偏差',
          x.team.pass?(x.team.rounds===2?'补查通过':'通过'):'范围偏差',explain(rev.paired.find(p=>p.model===x.model).plan)]))+'</details>';
    }).join(''));
  }
  $('reliabilityFilter').onchange=drawTrials;drawTrials();
}
const routeName={'deepseek-flash':'Flash','deepseek-v4-pro':'Pro',rules:'规则'};
const routePolicy={rules:'仅规则',fixed:'固定 Flash',auto:'按需 Flash',adaptive:'允许 Pro'};
function routingPanel(){
  const {cases,report}=BENCH.routing;
  const {summary,samples,tasks}=report;
  const base=summary.find(x=>x.policy==='fixed');
  const pct=x=>((base.nano-x.nano)/base.nano*100).toFixed(1)+'%';
  const plan=x=>x.map(v=>({fills:'成交支出与价差',status:'股数与状态',frozen:'冻结',refund:'撤单退款',price:'限价',fees:'费用',balance:'账户守恒'})[v]).join('、');
  const routes={explicit:'规则已识别主题',repeat:'沿用前一问的核验项',compute:'按账本直接计算',implicit:'单问，主题待识别',compound:'多个问句，主题待识别'};
  write('routing','<section class="card"><div class="line"><h2>哪些问题值得调用模型？</h2>'+
    '<select id="routeChoice" aria-label="对照规划方式">'+summary.map(x=>'<option value="'+x.policy+'" '+(x.policy==='auto'?'selected':'')+'>'+routePolicy[x.policy]+'</option>').join('')+'</select></div>'+
    '<p>同样的 12 道模拟订单题，选择一种规划方式，与每题都用 Flash 比较。切换选项只读取报告。</p>'+
    '<div class="numbers4" id="routeStats"></div><div id="routePath"></div></section>'+
    '<section class="card"><h2>四种方式的取舍</h2><div class="routeGrid">'+summary.map(x=>
      '<div><strong>'+routePolicy[x.policy]+'</strong><p>'+x.passed+' / '+tasks.length+' 题通过</p><div class="routeBar"><i style="width:'+100*x.nano/base.nano+'%"></i></div>'+
      '<small>峰时估算 '+cost(x.nano)+'</small><small>'+f(x.tokens)+' tokens · '+x.calls+' 次请求</small></div>').join('')+'</div>'+
    '<p>固定 Flash 和按需 Flash 都漏答了 P2 的成交支出。允许 Pro 后，3 道复合口语题中多通过 1 道。纯规则在这道题上也答对了。样本很少，无法据此推断线上节省比例。</p></section>'+
    '<section class="card"><div class="line"><h2>逐题检查</h2><select id="routeGroup" aria-label="筛选路由样本">'+
    '<option value="all">全部题目</option><option value="change">与固定 Flash 得分不同</option><option value="paid">使用模型</option><option value="local">仅用规则</option></select></div>'+
    '<div id="routeCases"></div></section>'+
    '<p class="foot">'+esc(report.started.slice(0,10))+' UTC · 本地 Worker，隔离账本。真实请求共 '+samples.length+' 次，包含 Flash 12 次和 Pro 3 次。'+
    '四组按同一批规划结果回放，费用按缓存命中和峰时价格估算。各组数据有重叠，不能相加。<a href="/">返回工作台试用</a></p>');
  function update(){
    const key=$('routeChoice').value,filter=$('routeGroup').value,x=summary.find(v=>v.policy===key);
    const diff=x.passed-base.passed;
    write('routeStats',cards([['完整通过',x.passed+' / '+tasks.length],['模型调用',x.calls+' 次'],['峰时估算',cost(x.nano)],['费用降幅',pct(x)]]));
    write('routePath','<strong>'+routePolicy[key]+'</strong>　规则 '+(tasks.length-x.calls)+' 题 · Flash '+(x.calls-x.pro)+' 题 · Pro '+x.pro+
      ' 题<p>相对固定 Flash，'+(diff===0?'通过数相同':(diff>0?'多':'少')+'通过 '+Math.abs(diff)+' 题')+'，减少 '+(base.calls-x.calls)+' 次请求。</p>');
    const selected=tasks.filter(t=>filter==='all'||(filter==='change'?t[key].ok!==t.fixed.ok:filter==='paid'?t[key].actual!=='rules':t[key].actual==='rules'));
    write('routeCases',selected.map((t,i)=>{
      const c=cases.cases.find(z=>z.id===t.id),pick=t[key],sample=samples.find(s=>s.id===t.id&&s.model===pick.actual);
      const detail=sample?'原始步骤　'+plan(sample.raw)+' · '+(sample.usage.input+sample.usage.output)+' tokens · '+cost(sample.nano):'本题未调用模型';
      return '<details class="case" '+((filter==='all'?t.id==='P2':i===0)?'open':'')+'><summary><b class="'+(pick.ok?'pass':'warn')+'">'+routeName[pick.actual]+' · '+(pick.ok?'通过':'未通过')+'</b>'+esc(t.id+'　'+c.q)+'</summary>'+
        (c.prior?'<p>上一问　'+esc(c.prior)+' 随后按 10 元追加成交 5 股。</p>':'')+
        '<p>'+esc(routes[pick.code])+'。'+esc(detail)+'</p><p>预期步骤　'+esc(plan(c.plan.split(' ')))+'<br>实际步骤　'+esc(plan(pick.plan))+'<br>固定 Flash　'+esc(plan(t.fixed.plan))+'</p>'+
        '<p>'+esc('核验内容　'+c.need.join(' · '))+'</p>'+
        (pick.misses.length?'<p class="warn">漏答　'+esc(pick.misses.join(' · '))+'</p>':'')+'</details>';
    }).join('')||'<p>这组没有符合筛选条件的题目。</p>');
  }
  $('routeChoice').onchange=update;$('routeGroup').onchange=update;update();
}
function change(){
  stopFeed();
  tab=/^#live(?:\/|$)/.test(location.hash)?'live':['load','models','retrieval','team','reliability','routing','holdout','composite','react','memory','recovery','workflow','queue'].includes(location.hash.slice(1))?location.hash.slice(1):'mine';
  for(const name of ['live','mine','load','models','retrieval','team','reliability','routing','holdout','composite','react','memory','recovery','workflow','queue'])$(name).hidden=tab!==name;
  for(const link of document.querySelectorAll('.switch a'))link.setAttribute('aria-current',link.hash==='#'+tab?'page':'false');
  $('scope').textContent={queue:'后台调度 · 并发、租约接管与故障回放',workflow:'任务续跑 · 检查点、局部重算与安全停止',recovery:'纠错评测 · 对比检测后停止和局部修复的结果',memory:'记忆评测 · 多轮对话、偏好与账户隔离',react:'多步规划 · 同题换单与故障恢复实验',composite:'复合规划 · 首测结果与修复回放',holdout:'泛化评测 · 合成留出集与修复回放',live:'Agent 追踪 · 模型调用、独立复核与异常定位',routing:'按需规划 · 费用估算与逐题对照',reliability:'DeepSeek 双模型对照 · 查看和导出免费',team:'五个角色协作 · 合并核算、补查与异常拦截',retrieval:'规则检索实验 · 观察模型接收了哪些依据',mine:'当前模拟账户 · 最近 24 小时的操作记录',load:'本地隔离压测 · 独立模拟账户，不含公网流量',models:'真实 API 实验 · 固定样本，浏览报告不消耗额度'}[tab];
  $('notice').hidden=true;$('refresh').hidden=!['mine','live'].includes(tab);
  document.querySelector('footer a[href*="/docs/"]').href='https://github.com/renjh76/order-agent-lab/blob/main/docs/'+
    (tab==='queue'?'Queue-v1.16.md':tab==='workflow'?'Workflow-v1.15.md':tab==='recovery'?'Recovery-v1.14.md':tab==='memory'?'Memory-v1.13.md':tab==='react'?'React-v1.12.md':tab==='composite'?'Composite-v1.11.md':tab==='holdout'?'Holdout-v1.10.md':tab==='live'||tab==='mine'?'Observability-v1.9.md':tab==='routing'?'Routing-v1.8.md':tab==='reliability'?'Reliability-v1.7.md':tab==='team'?'Team-v1.6.md':tab==='retrieval'?'Retrieval-v1.5.md':'Operations-v1.4.md');
  if(tab==='mine')refresh();else{serial++;$('save').disabled=false;if(tab==='live')startFeed()}
}
for(const btn of document.querySelectorAll('[data-op]'))btn.onclick=()=>{filter=btn.dataset.op;draw()};
$('unusual').onchange=draw;$('refresh').onclick=()=>tab==='live'?updateFeed():refresh;$('save').onclick=save;
window.addEventListener('hashchange',()=>{change();window.scrollTo(0,0)});
window.addEventListener('load',()=>requestAnimationFrame(()=>window.scrollTo(0,0)));
bindFeed();panels();retrievalPanel();teamPanel();reliabilityPanel();routingPanel();holdoutPanel();compositePanel();reactPanel();memoryPanel();recoveryPanel();workflowPanel();queuePanel();change();
