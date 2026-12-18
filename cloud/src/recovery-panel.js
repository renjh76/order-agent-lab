function recoveryPanel(){
  const {rows}=BENCH.recovery;
  const groups={repair:'可修复故障',stop:'必须拦截',planner:'模型异常',clean:'正常与边界'};
  const count=fn=>rows.filter(fn).length;
  const passed=count(r=>r.status===200),before=count(r=>r.control===200);
  const safe=count(r=>r.kind==='stop'&&r.status===409);
  write('recovery','<section class="card"><div class="line"><h2>哪些错误可以重算？</h2><a href="/#recovery">在工作台试用纠错示例</a></div>'+
    '<div class="numbers4">'+cards([['对照组完成核验',before+' / '+rows.length],['启用修复后完成',passed+' / '+rows.length],
      ['应拦截且已拦截',safe+' / '+count(r=>r.kind==='stop')],['修复追加模型请求','0 次']])+'</div>'+
    '<p>同一批模拟订单跑两遍。对照组遇到读取缺失或复核失败就停，实验组可改查一次快照、修复后再复核一次。两组保留相同的模型降级策略。</p></section>'+
    '<section class="card"><div class="line"><h2>故障回放</h2><small>固定样例 · 不影响你的订单</small></div>'+
    '<div id="fixFilters" role="group" aria-label="故障类型"></div>'+
    '<div class="fixLayout"><div id="fixCases" role="group" aria-label="选择测试样例"></div>'+
    '<div id="fixStory" aria-live="polite"></div></div></section>'+
    '<p class="foot">这里只展示受控回归。模型响应用本地程序模拟，超时的用量标为未知。完成核验数包含正常问题和规则接管，不能推算线上恢复率。</p>');
  const buttons=$('fixFilters'),cases=$('fixCases');
  function button(parent,label,select){
    const b=document.createElement('button');b.textContent=label;
    b.onclick=()=>{for(const x of parent.children)x.setAttribute('aria-pressed',String(x===b));select()};
    parent.append(b);return b;
  }
  function draw(r){
    const state=n=>n===409?'停止回答':'核验通过';
    const compare=[['对照组',state(r.control)],['启用修复',state(r.status)]];
    const sample=['avg','paid','double','persist'].includes(r.id)?'两笔订单合计成交 60 股，共支出 612.00 元。正确均价是 10.20 元。':
      r.id==='total'?'成交价差释放 28.00 元，撤单退回 600.00 元。正确合计为 628.00 元。':
      r.id==='round'||r.id==='half'?'两股成交支出 2.01 元，按分四舍五入，均价应为 1.01 元。':'';
    const decision=r.status===409?'未写入成功记录。':r.kind==='clean'?'直接通过复核，无需修复。':'已按同一版账本核对，用相同请求号重放不会再次计费。';
    write('fixStory','<h3>'+esc(r.label)+'</h3><div class="fixCompare">'+compare.map(([k,v])=>'<div><small>'+k+'</small><strong>'+v+'</strong></div>').join('')+'</div>'+
      (sample?'<p>'+sample+'</p>':'')+(r.actions.length?'<ol>'+r.actions.map(a=>'<li>'+esc(recoveryText([a]))+'</li>').join('')+'</ol>':'')+
      '<p>'+decision+'</p><small>独立复核 '+r.rounds+' 轮 · 模拟请求 '+r.calls+' 次 · 用量 '+(r.tokens===null?'未知':r.tokens+' tokens')+'</small>');
  }
  for(const [key,name] of Object.entries(groups)){
    const group=rows.filter(r=>r.kind===key);
    button(buttons,name+' '+group.length,()=>{
      cases.replaceChildren();
      const list=group.map(r=>button(cases,r.label,()=>draw(r)));
      (list[group.findIndex(r=>r.id==='avg')]||list[0]).click();
    });
  }
  buttons.firstChild.click();
}
