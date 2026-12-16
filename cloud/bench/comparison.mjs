import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const read=n=>JSON.parse(readFileSync(new URL(n+'.json',import.meta.url),'utf8'));
const experiment=read('paired'),suite=read('sealed'),blind=read('blind'),extra=read('stress'),recheck=read('recheck');
const {rows}=experiment;
const repo='https://github.com/renjh76/order-agent-lab';
const labels={refund:'撤单退款',fills:'成交与价差',fees:'费用',balance:'资金守恒',frozen:'冻结金额',status:'订单状态',price:'限价'};
const names=a=>a.map(k=>labels[k]).join('、');
const safe=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const count=(a,k)=>a.filter(r=>r[k]).length;
const usd=usage=>usage.reduce((sum,u)=>sum+(.006*u.hit+.30*(u.input-u.hit)+1.20*u.output)/1e6,0);
const all=rows.map(r=>r.usage), cost=usd(all), gen=usd(suite.stats);
assert.equal(experiment.sealed,createHash('sha256').update(JSON.stringify(suite)).digest('hex'));
assert.equal(experiment.sealed,blind.sealed);
assert.ok(experiment.mode==='--live'&&experiment.count===48&&rows.length===48&&suite.tasks.length===24);
const pairs=suite.tasks.map(c=>{
  const pair=['tfidf','hybrid'].map(method=>rows.find(x=>x.id===c.id&&x.method===method));
  for(const r of pair){
    assert.ok(r.status===200&&r.usage.model==='deepseek-flash'&&r.cash&&r.tools);
    const valid=p=>p.length===new Set(p).size&&c.need.every(k=>p.includes(k))&&p.every(k=>c.need.includes(k)||c.allow.includes(k));
    assert.equal(valid(r.raw),r.rawPass);
    assert.equal(valid(r.plan)&&r.answerOk,r.pass);
  }
  return {c,pair};
});
assert.equal(pairs.filter(({pair:[a,b]})=>a.pass!==b.pass).length,0);
assert.equal(count(rows,'pass'),42);
assert.equal(count(rows,'identical'),14);
const arm=(m,label)=>{
  const group=rows.filter(r=>r.method===m),times=group.map(r=>r.ms).sort((a,b)=>a-b);
  return `<tr><th scope="row">${label}</th><td>${group.filter(r=>r.retrieved.length).length}/24</td><td>${count(group,'rawPass')}/24</td><td>${count(group,'pass')}/24</td><td>${times[11]} ms</td><td>${times[22]} ms</td><td>$${usd(group.map(x=>x.usage)).toFixed(6)}</td></tr>`;
};
const error={
 Q02:'题面里的“费用”既可能指买入开销，也可能指手续费。两组都额外说明了手续费，按预设标注扣分。此题有歧义。',
 Q13:'题面只问撤单退回的资金，预设标注还要求解释成交价差。两组都未解释价差。这一项有标注偏差。',
 Q20:'两组在限价、成交价和实际支出之外还报告了账户余额。金额核对正确，但答复多了一项。'
};
const explain=({c,pair})=>`<details class="case"><summary><span><small>${c.id}</small> ${safe(c.q)}</span><b class="${pair[0].pass?'ok':'warn'}">${pair[0].pass?'两组通过':pair[0].reason==='missing'?'两组漏选':'两组多选'}</b></summary>
${error[c.id]?'<p class="comment">'+error[c.id]+'</p>':''}
<p>${c.prior?'上一轮问“'+safe(c.prior)+'”。':''}预设必选项为${names(c.need)}。${c.allow.length?'还可补充'+names(c.allow)+'。':''}</p>
<div class="answers">${pair.map((r,i)=>`<article><strong>${i?'混合检索与重排序':'TF-IDF'}　·　${r.ms} ms</strong>
<p>匹配规则　${r.retrieved.join('、')||'无'}<br>模型选择　${names(r.raw)}<br>最终选择　${names(r.plan)}</p><p>${safe(r.answer).replaceAll('\n','<br>')}</p></article>`).join('')}</div></details>`;
const taskList=pairPass=>pairs.filter(x=>x.pair[0].pass===pairPass).map(explain).join('');
const variants=[['tfidf','TF-IDF'],['bge','BGE 向量'],['mix','关键词 + TF-IDF'],['rerank','混合检索 + 意图重排序'],['vector','再加入 BGE 向量']];
const mark=(m)=>`<td><div class="scale"><i style="width:${100*m.correct/m.total}%"></i></div>${m.correct} / ${m.total}</td>`;
const grid=variants.map(([k,n])=>`<tr${k==='rerank'?' class="highlight"':''}><th scope="row">${n}</th>${mark(blind.methods[k])}${mark(extra.previous[k])}${mark(extra.stress[k])}</tr>`).join('');
const records=(a,showAfter=false)=>`<div class="scroll"><table><thead><tr><th>问题</th><th>预设规则</th><th>首次检索</th>${showAfter?'<th>修正后回放</th>':''}</tr></thead><tbody>${a.map(r=>`<tr><th scope="row">${safe(r.question)}</th><td>${r.expected.join(' + ')||'无'}</td><td>${r.predicted.join(' + ')||'无'}</td>${showAfter?'<td>'+(r.after.join(' + ')||'无')+'</td>':''}</tr>`).join('')}</tbody></table></div>`;
export function comparison(home){
 const nav=home.slice(home.indexOf('<header>'),home.indexOf('</header>')+9).replace('class="active" href="/"','href="/"').replace('href="/evaluation"','class="active" aria-current="page" href="/evaluation"');
 return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>模型评测 · Order Lab v1.2</title><link rel="stylesheet" href="/style.css"><style>
main.wrap{padding-bottom:30px}.heading a{font-weight:600}.intro{display:grid;gap:20px;grid-template-columns:1.5fr 1fr 1fr;padding:26px 30px;background:#102f48;border-radius:16px;color:white}
.intro div+div{padding-left:26px;border-left:1px solid #456178}.intro strong{display:block;font-size:34px;letter-spacing:-1px;line-height:1.55}.intro span{color:#bed4e3;font-size:15px}.intro small{display:block;color:#88ead3;font-size:14px}
.panel{background:#fff;border:1px solid var(--line);border-radius:15px;margin-top:18px;padding:22px 26px}.panel h2{font-size:21px;margin-bottom:8px}.panel p{line-height:1.75;font-size:16px}.panel p+p{margin-top:12px}.panel strong{color:var(--ink)}
.panel .scroll{margin:16px 0;max-height:460px;overflow:auto;border-radius:8px}.panel table{min-width:715px}.panel thead th{position:sticky;top:0;z-index:1}
.panel th,.panel td{text-align:right;padding:13px 12px;vertical-align:middle}.panel th:first-child{text-align:left}.panel tbody th{font-weight:550;color:var(--ink);font-size:15px;white-space:normal;background:white}
.panel summary{cursor:pointer;padding:15px 0;color:var(--teal);font-size:16px;line-height:1.55}.panel details{margin:0;border-top:1px solid var(--line)}.panel p+details{margin-top:16px}
details.case summary{display:flex;align-items:baseline;justify-content:space-between;gap:8px;list-style:none;color:var(--ink)}.case summary::-webkit-details-marker{display:none}
.case summary small{color:var(--sub);font:500 14px/1.6 ui-monospace,monospace;margin-right:6px}.case summary b{font-size:14px;white-space:nowrap}
.case summary b:after{content:'＋';margin-left:9px}.case[open] summary b:after{content:'−'}.ok{color:var(--teal)}.warn{color:#9d500c}.panel p.comment{background:#fff5e4;color:#754415;border-left:3px solid #dc9326;padding:10px 14px}
.answers{display:grid;grid-template-columns:1fr 1fr;gap:15px;margin:12px 0 20px}article{background:#f3f6f8;border-radius:10px;padding:17px}.panel article p{font-size:15px;margin-top:7px}.panel article p+p{border-top:1px solid var(--line);padding-top:11px}
.scale{background:#e3eaed;display:inline-block;margin-right:12px;height:9px;width:85px;border-radius:6px;overflow:hidden}.scale i{display:block;height:100%;background:#7e9cac}.highlight .scale i{background:#0c8671}.highlight td,.panel .highlight th{background:#eff9f6;color:#076854;font-weight:650}
.links{display:flex;flex-wrap:wrap;gap:10px 23px;margin:20px 0;font-weight:560}.links a:hover{text-decoration:underline}.panel details p:last-child{margin-bottom:15px}.panel details table{min-width:590px}
@media(max-width:850px){.scale{width:55px}.panel{padding:18px}.intro{gap:14px;padding:22px}.intro div+div{padding-left:18px}.intro strong{font-size:28px}}
@media(max-width:700px){.intro{grid-template-columns:1fr 1fr;padding:18px;gap:14px}.intro div:first-child{grid-column:1/-1;border-bottom:1px solid #456178;padding-bottom:12px}.intro div+div{padding:0;border:none}.intro small,.intro span{font-size:14px}.panel h2{font-size:19px}.panel{padding:16px}.answers{grid-template-columns:1fr}.heading{display:block}.heading a{display:inline-block;margin-top:7px}.panel .scroll{border:1px solid var(--line)}.panel tbody th{max-width:210px}.case summary small{display:block}.case summary b{align-self:center}.panel .scroll table{min-width:630px}.scale{width:42px}.panel td,.panel th{padding:10px 8px}}
</style></head><body>${nav}
<main class="wrap"><section class="heading"><div><h1>模型评测</h1><p>v1.2　·　${experiment.started.slice(0,10)}　·　DeepSeek Flash 同题对照</p></div><div class="links"><a href="/ops#routing">v1.8 智能路由</a><a href="/ops#reliability">v1.7 可靠性实测</a><a href="/ops#retrieval">v1.5 检索对照</a><a href="/ops#models">v1.4 模型对照</a><a href="/scenarios">v1.3 场景回归与参考答案 →</a><a href="/evaluation/v1-1">v1.1 提示词实验</a></div></section>
<section class="intro">
<div><span>订单问答 · 两组各通过</span><strong>21 / 24</strong><small>通过率均为 87.5%，没有提升</small></div>
<div><span>有匹配规则的订单题</span><strong>14 → 18</strong><small>相同的 24 道题</small></div>
<div><span>账本与工具检查</span><strong>48 / 48</strong><small>由程序复算金额</small></div></section>
<section class="panel"><h2>找到了更多规则，回答有改善吗？</h2>
<p>在相同的 24 道题上，仅切换检索方式。新方案多为 4 道题找到了规则，两组最终仍在相同的 3 道题上失分。其中 14 对请求发给模型的内容完全相同。</p>
<div class="scroll"><table><thead><tr><th>检索配置</th><th>匹配到规则</th><th>原始选择通过</th><th>最终通过</th><th>P50</th><th>P95</th><th>估算费用</th></tr></thead><tbody>${arm('tfidf','TF-IDF')}${arm('hybrid','混合检索 + 重排序')}</tbody></table></div>
<p>“匹配到规则”按进入模型上下文的非空检索结果计数。命中是否准确，见下方有预设标签的检索实验。</p>
<details><summary>查看评分、样本来源与调用成本</summary>
<p>锁定 48 道检索题与 24 道订单题后，用旧的 26 道开发题确定阈值。DeepSeek Flash 生成问题表述，其中 3 道追问使用预设短句。出题和答题使用同一模型，部分提问保留了提示中的关键词。</p>
<p>订单覆盖六种状态与成交组合。每题交替安排两种配置的先后顺序，使用同一提示词和温度 0。模型的原始选择须覆盖必选项且不超出允许范围。最终通过还要求服务端选择合规、答复包含指定数量和金额、逐笔核算一致、三项工具检查通过。每组仅 24 次，耗时是本地 Worker 通过独立 SQLite 账本访问真实模型的时间，包含网络。</p>
<p>生成题目 6 次，约 $${gen.toFixed(6)}。订单问答 48 次，约 $${cost.toFixed(6)}。按<a href="https://api-docs.deepseek.com/quick_start/pricing/">实验时记录的峰时单价</a>合计约 $${(gen+cost).toFixed(6)}，以实际账单为准。查看本页不消耗额度。</p></details></section>
<section class="panel"><h2>三道失分题</h2><p>展开对比两组的规则、原始选择和完整答复。前两题存在标注争议，报告保留实验前确定的评分。</p>
${taskList(false)}<details><summary>查看两组均通过的 21 道题</summary>${taskList(true)}</details></section>
<section class="panel"><h2>不同问法下的检索表现</h2>
<p>每次最多返回两条规则，只有预测集合和预设标签完全一致才记为命中。三列题目难度不同，适合在同一列内比较。</p>
<div class="scroll"><table><thead><tr><th>检索方式</th><th>新合成题</th><th>旧版留出题</th><th>口语压力题</th></tr></thead><tbody>${grid}</tbody></table></div>
<p>新合成题里，重排序命中全部 40 道业务题，另有 8 道正确拒答。换成事后编写的 24 道口语压力题，首次只命中 9 道。这两组结果展示了题目措辞对得分的影响。</p>
<p>补充口语词表和业务范围检查后，原压力题回放命中 ${count(recheck,'ok')}/24。这个分数仅用于回归。对“九块八拿到的，那两毛啥时能用？”这类缺少明确线索的提问，仍需进一步澄清。</p>
<details><summary>对比口语修正前后的 24 道题</summary>${records(recheck,true)}</details>
<details><summary>核查 48 道新合成题的检索结果</summary>${records(blind.methods.rerank.rows)}</details>
<details><summary>核查 16 道旧版留出题的检索结果</summary>${records(extra.previous.rerank.rows)}</details>
<div class="links"><a href="${repo}/blob/main/docs/Agent-v1.2.md">复现实验</a><a href="${repo}/tree/main/cloud/bench">逐次记录</a><a href="${repo}/blob/main/orderlab/rulebook.json">规则编号</a><a href="${repo}/actions">自动化测试</a></div></section>
<footer>Order Lab v1.2　·　合成订单数据，未接入真实交易。<a href="/">返回工作台</a></footer>
</main></body></html>`;
}
