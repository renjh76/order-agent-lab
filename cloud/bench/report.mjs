import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url),'utf8'));
const suite=read('cases'), report=read('results'), retrieval=read('retrieval');
const {rows,summary}=report;
const arms=summary.map(({id,prompt,temperature})=>({id,prompt,temperature}));
assert.equal(createHash('sha256').update(JSON.stringify({suite,arms})).digest('hex'),report.suiteHash);
assert.ok(report.live&&suite.length===8&&arms.length===3&&rows.length===24);
const sum=(arr,k)=>arr.reduce((v,r)=>v+Number(r[k]),0);
const status=(pass)=>pass?'通过':'多选';
const label={fills:'成交与价差',refund:'撤单退款',fees:'费用',price:'限价',status:'状态',frozen:'冻结款',balance:'资金守恒'};
const names=ids=>ids.map(k=>label[k]).join('、')||'无';
const escape=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const repo='https://github.com/renjh76/order-agent-lab';
for(const group of summary){
  const list=rows.filter(r=>r.arm===group.id);
  assert.deepEqual(list.map(r=>r.case),suite.map(c=>c.case));
  assert.equal(list.length,group.n);
  for(const k of ['rawPass','finalPass','input','output','hit','cashOk'])assert.equal(sum(list,k),group[k]);
  const sorted=list.map(r=>r.ms).sort((a,b)=>a-b);
  assert.equal(sorted[3],group.p50);assert.equal(sorted[7],group.p95);
  assert.ok(Math.abs(sum(list,'usd_peak')-group.peakUSD)<1e-9);
  for(const [i,r] of list.entries()){
    const c=suite[i];
    assert.ok(r.status===200&&r.mode==='deepseek'&&r.model===report.provider);
    const match=p=>c.need.every(k=>p.includes(k))&&p.every(k=>[...c.need,...c.allow].includes(k))&&p.length===new Set(p).size;
    assert.equal(match(r.raw),r.rawPass);
    assert.equal(match(r.final)&&r.cashOk&&r.answerOk,r.finalPass);
    if(!r.finalPass)assert.ok(c.case==='split'&&r.raw.includes('refund'));
    assert.ok(Math.abs((r.hit*.006+(r.input-r.hit)*.30+r.output*1.2)/1e6-r.usd_peak)<1e-9);
  }
}
assert.equal(sum(rows,'finalPass'),21);
const money=sum(summary,'peakUSD').toFixed(6);
const met=Object.entries(retrieval.methods);
const head=summary.map(g=>`<tr><th scope="row">${g.id}　${g.prompt==='baseline'?'原提示词':'约束提示词'} · ${g.temperature}</th><td>${g.rawPass}/8</td><td>${g.finalPass}/8</td><td>${g.p50} ms</td><td>${g.p95} ms</td><td>${g.input} / ${g.output}</td><td>$${g.peakUSD.toFixed(6)}</td></tr>`).join('');
const detail=suite.map(c=>{
  const list=summary.map(g=>rows.find(r=>r.arm===g.id&&r.case===c.case));
  const bad=list.some(r=>!r.finalPass);
  return `<details class="row ${bad?'bad':''}"><summary><span>${escape(c.q)}</span>${list.map(r=>`<b>${r.arm} · ${status(r.finalPass)}</b>`).join('')}</summary>
    ${c.prior?'<p>上一轮问的是“'+escape(c.prior)+'”。随后成交 40 股，再追问。</p>':''}
    <p>必选项为${names(c.need)}。允许附加项为${names(c.allow)}。</p>
    ${list.map(r=>`<div class="result"><b>${r.arm} 组 · ${r.ms} ms</b>　原始选择为${names(r.raw)}，最终选择为${names(r.final)}。<p>${escape(r.answer).replaceAll('\n','<br>')}</p></div>`).join('')}</details>`;
}).join('');
const methods=met.map(([k,{holdout:h}])=>`<div class="method"><strong>${({keyword:'关键词',tfidf:'TF-IDF',bge:'BGE 中文向量'})[k]}</strong><div class="meter"><i style="width:${100*h.correct/h.total}%"></i></div><b>${h.correct} / ${h.total}</b><span>F1　${h.f1.toFixed(3)}</span></div>`).join('');
const recall=met[0][1].holdout.rows.map(({question,expected},i)=>`<tr><th scope="row">${escape(question)}</th><td>${expected.join(' + ')||'无'}</td>${met.map(([,v])=>'<td>'+ (v.holdout.rows[i].predicted.join(' + ')||'无')+'</td>').join('')}</tr>`).join('');
export function reportHtml(home){
 const nav=home.slice(home.indexOf('<header>'),home.indexOf('</header>')+9).replace('class="active" href="/"','href="/"').replace('href="/evaluation"','class="active" aria-current="page" href="/evaluation"');
 return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>模型评测 · Order Lab</title><link rel="stylesheet" href="/style.css"><style>
.balance{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;padding:25px 30px}
.balance div+div{border-left:1px solid #38536a;padding-left:32px}
.balance strong{display:block;font:680 34px/1.5 system-ui;letter-spacing:-1px}
.balance span{font-size:14px;color:#c9dce8}.balance small{color:#82e3c9}
section.panel{background:white;border:1px solid var(--line);border-radius:15px;padding:22px 26px;margin:18px 0}
.panel h2{margin-bottom:9px;font-size:20px}.panel p{line-height:1.75;font-size:15px}
.matrix{overflow-x:auto;margin:14px 0}table{font-size:14px;white-space:nowrap;min-width:740px}
.panel th,.panel td{text-align:right;padding:12px 11px;border-bottom:1px solid var(--line)}
.panel th:first-child{text-align:left}.panel tbody th{background:white;color:var(--ink);font-weight:540}
.panel summary{padding:15px 0;line-height:1.5;font-size:15px;color:var(--teal);cursor:pointer}
.row{border-bottom:1px solid var(--line);margin:0}.row summary{display:grid;grid-template-columns:1fr repeat(3,86px);align-items:center;gap:8px;list-style:none}
.row summary::-webkit-details-marker{display:none}.row summary span{color:var(--ink);font-weight:520}
.row summary span:before{content:'＋';display:inline-block;margin-right:9px;color:var(--teal)}.row[open] summary span:before{content:'−'}
.row b{font-size:14px;text-align:right}.bad b{color:#96440d}
.result{margin:12px 0;padding:12px 16px;background:#f4f7fa;border-radius:9px;font-size:14px}.result p{margin-top:5px}
.note{padding:14px 18px;margin:12px 0;border-left:3px solid #d78d33;background:#fff7eb}.note p{color:#68431e}
.method{display:grid;grid-template-columns:135px auto 64px 105px;align-items:center;gap:18px;margin:17px 0;font-size:15px}
.meter{height:10px;border-radius:10px;background:#e7eff1}.meter i{height:100%;display:block;background:#118776;border-radius:10px}.method span{color:var(--sub)}
.links{display:flex;flex-wrap:wrap;gap:18px;margin-top:16px;font-size:15px}
@media(max-width:700px){.balance{padding:17px;grid-template-columns:1fr 1fr;gap:13px}.balance div+div{border:none;padding-left:0}.balance div:last-child{grid-column:span 2;border-top:1px solid #38536a;padding-top:10px}.balance strong{font-size:26px}.balance small{display:block;font-size:12px}.balance span{font-size:13px}
section.panel{padding:16px}.row summary{grid-template-columns:repeat(3,1fr)}.row summary span{grid-column:span 3}.row b{text-align:left;font-size:13px}
.method{grid-template-columns:1fr 58px 85px;gap:5px;font-size:14px}.meter{grid-column:span 3;grid-row:2}.heading{display:block}.heading .outline{display:none}.panel p{font-size:14px}}
</style></head><body>${nav}<main class="wrap">
<section class="heading"><div><h1>模型评测</h1><p>DeepSeek Flash　·　${report.start.slice(0,10)}　·　8 道模拟订单题，3 组配置</p></div><a href="/" class="outline">返回工作台 ↗</a></section>
<section class="balance">
<div><span>首次实测通过</span><strong>21 / 24</strong><small>三组均为 7 / 8</small></div>
<div><span>账本核对一致</span><strong>${sum(rows,'cashOk')} / 24</strong><small>金额由程序复算</small></div>
<div><span>模型费用估算</span><strong>$${money}</strong><small>${sum(rows,'input')} 输入 · ${sum(rows,'output')} 输出 tokens</small></div></section>
<section class="panel"><h2>提示词和温度改变了什么？</h2>
<p>A 与 B 仅改变提示词，B 与 C 仅改变温度。各组回答相同的 8 道题，每题轮换调用顺序。同一道题在三组都失分，本轮未观察到通过率提升。</p>
<div class="matrix"><table><thead><tr><th>配置 · 温度</th><th>原始选择</th><th>最终通过</th><th>P50</th><th>P95</th><th>输入 / 输出 tokens</th><th>费用估算</th></tr></thead><tbody>${head}</tbody></table></div>
<p>本地 Worker 连接真实模型，每题使用独立 SQLite 账本。耗时包含本地处理和网络，每组仅 8 次，P95 等于该组最大值。此处没有测量公网工作台响应时间。</p>
<details><summary>查看评分方式与计费依据</summary><p>模型只能选择核验项。原始选择必须包含全部必选项、无重复且无多余项。最终通过还要求服务端采用的核验项符合范围、预期金额或股数出现在答复中，以及账本校验通过。规则回退计为失败。本次 24 次请求均返回有效计划。金额来自程序，文本检查只覆盖预设字段，没有人工给整段话打分。</p>
<p>按<a href="https://api-docs.deepseek.com/quick_start/pricing/">实验时记录的 DeepSeek 峰时单价</a>估算。每百万缓存命中输入、未命中输入、输出分别为 0.006、0.30、1.20 美元，缓存命中 ${sum(rows,'hit')} tokens。实际费用以账单为准。</p></details></section>
<section class="panel"><h2>逐题查看模型选择</h2>
<div class="note"><p><strong>三次失分都来自分笔成交题。</strong>模型把“返还的差额”也理解成了撤单退款，导致多答。修正后只问成交价差时，程序会分别列出两笔支出 95 元和 297 元，说明 8 元价差何时释放。用同一批原始输出离线回放，修正后通过 24/24。此成绩仅验证修复，未计入首次实测。</p></div>
${detail}</section>
<section class="panel"><h2>规则检索能找到正确依据吗？</h2>
<p>用 26 道开发题选阈值，再用独立的 16 道题检查前两条结果。只有返回的规则集合和标注完全一致才算命中。下方同时列出按规则片段汇总的 F1。</p>
${methods}
<p>三种方法都正确拒绝了 4 道超出范围的问题。其余 12 道题里，BGE 仅完全命中 4 道。云端继续用 TF-IDF 辅助找规则，再按实际核验项补齐依据。BGE 供本地实验选用。</p>
<details><summary>展开 16 道检索题的标注与结果</summary><div class="matrix"><table><thead><tr><th>问题</th><th>标注</th><th>关键词</th><th>TF-IDF</th><th>BGE</th></tr></thead><tbody>${recall}</tbody></table></div></details>
<div class="links"><a href="${repo}/tree/main/cloud/bench">题库与实测记录 ↗</a><a href="${repo}/blob/main/orderlab/rulebook.json">规则原文 ↗</a><a href="${repo}/actions">自动化回归 ↗</a></div></section>
<footer>Order Lab v1.1　·　仅展示固定的模拟数据，查看报告不调用模型。<a href="/">打开工作台</a></footer></main></body></html>`;
}
