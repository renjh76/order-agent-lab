import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const data=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url),'utf8'));
const safe=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const names={status:'状态',price:'限价',fills:'成交与价差',refund:'撤单退款',fees:'费用',balance:'资金守恒',frozen:'冻结'};
export function scenarios(home){
  const suite=data('scenarios'),report=data('planning-results');
  assert.equal(report.sha,createHash('sha256').update(JSON.stringify(suite)).digest('hex'));
  assert.equal(report.results.length,suite.cases.length);
  assert.equal(report.score,report.results.filter(r=>r.pass).length);
  const header=home.slice(home.indexOf('<header>'),home.indexOf('</header>')+9)
    .replace('class="active" href="/"','href="/"').replace('href="/evaluation"','class="active" href="/evaluation"');
  const groups=[['single','单笔拆解'],['pair','两单对比'],['clarify','需要澄清'],['refuse','拒绝越界']];
  const rows=suite.cases.map(([id,q,target,,ref,peer],i)=>{
    const item=report.results[i];
    assert.equal(item.id,id);
    const group=['clarify','refuse'].includes(target)?target:peer?'pair':'single';
    const plan=item.plan.map(k=>names[k]).join(' · ');
    return {group,html:`<details ${i===0?'open':''}><summary><small>${safe(id)}</small><strong>${safe(q)}</strong><span>${item.pass?'通过':'复查'}</span></summary>
    <div class="answers"><div><b>参考答案</b><p>${safe(ref)}</p></div><div><b>实际输出</b><p>${safe(item.actual)}</p></div></div>
    <p class="meta">${plan?plan+'　 / 　'+item.tools.length+' 次工具调用':'在调用模型前拦截'}${peer?'　 / 　已选第一单与第二单':''}</p></details>`};
  });
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>场景回归与参考答案 · Order Lab v1.3</title><link rel="stylesheet" href="/style.css"><style>
main.wrap{max-width:1020px}.fixture{padding:23px;background:#102f48;border-radius:15px;color:white}.fixture p{color:#d3e6ed;margin-top:8px;font-size:15px}
.fixture a{color:#8eead4}.fixture strong{font-size:21px}.jump{display:flex;gap:22px;flex-wrap:wrap;padding:15px 0}.jump a{font-size:14px;font-weight:600}
.card{margin:0 0 18px}h2{margin-bottom:12px}details{border-top:1px solid var(--line)}summary{display:flex;align-items:center;gap:14px;margin:0;padding:15px 0;list-style:none;color:var(--ink);font-size:16px}
summary small{min-width:28px}summary span{margin-left:auto;font-size:13px;color:var(--teal);white-space:nowrap}
summary::after{content:'＋';color:var(--teal)}details[open] summary::after{content:'－'}
.answers{display:grid;grid-template-columns:1fr 1.3fr;gap:12px}.answers div{padding:15px;background:#f1f5f7;border-radius:10px}.answers div:first-child{background:#edf7f4}
.answers p{white-space:pre-line;color:var(--ink);margin-top:7px;font-size:15px}.answers b,.meta{font-size:13px}.meta{margin:12px 0 18px}
@media(max-width:660px){.answers{grid-template-columns:1fr}.jump{gap:12px}summary{font-size:14px;gap:7px}.fixture{padding:17px}}
</style></head><body>${header}<main class="wrap"><section class="heading"><div><h1>场景回归与参考答案</h1><p>v1.3　·　模拟订单　·　离线规则核验</p></div><a href="/evaluation">查看真实模型对照 →</a></section>
<div class="fixture"><strong>${report.score} / ${rows.length} 道自拟场景通过</strong>
<p>第一单成交 40 股后撤单，支出 392 元。第二单成交 20 股，支出 220 元，仍有 360 元冻结。第三单另冻结 50 元，所以账户共冻结 410 元。工作台的双单示例只创建前两单。</p>
<p>通过条件包括所选核验项、关键数字或拦截类型。下方可以对照完整措辞。这组题由开发助手在实现前拟定，同题用于开发和回归，不代表人工盲测结果。<a href="https://github.com/renjh76/order-agent-lab/blob/main/docs/Agent-v1.3.md">查看方法</a></p></div>
<div class="jump">${groups.map(([key,title])=>'<a href="#'+key+'">'+title+' '+rows.filter(r=>r.group===key).length+'</a>').join('')}</div>
${groups.map(([key,title])=>'<section class="card" id="'+key+'"><h2>'+title+'</h2>'+rows.filter(r=>r.group===key).map(r=>r.html).join('')+'</section>').join('')}
<footer>所有样例使用模拟数据。<a href="/">返回工作台</a></footer></main></body></html>`;
}
