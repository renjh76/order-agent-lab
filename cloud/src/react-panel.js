function reactPanel(){
  const {deck,report}=BENCH.react;
  const {rules,react,hybrid}=report.summary;
  const methods={rules:'本地规则',react:'多步 Flash',hybrid:'混合规划'};
  const saved=100*(1-hybrid.calls/react.calls);
  const rows=Object.entries(methods).map(([key,name])=>{
    const x=report.summary[key];
    return [name,x.pass+' / '+deck.cards.length,x.planned?x.raw+' / '+x.planned:'—',x.calls,f(x.tokens),(x.ms/1000).toFixed(2)+' s'];
  });
  write('react','<section class="card"><div class="line"><h2>同样一道题，要问模型几次？</h2><a href="/#react">去工作台试一次 →</a></div>'+
    '<div class="numbers4" id="reactStats">'+cards([['混合少用请求',saved.toFixed(1)+'%'],['多步 Flash',react.calls+' 次'],['混合规划',hybrid.calls+' 次'],['本地规则',rules.calls+' 次']])+'</div>'+
    '<p>10 道合成题，三组全部通过。混合模式先在本地查明条件，省去模型选择数据源的请求。样本小，尚未观察到模型提高正确率。</p>'+
    table(['策略','最终通过','模型原计划命中','请求','Tokens','请求累计耗时'],rows)+
    '<p class="caption">原计划只统计调用模型的题，补齐固定计算依赖后、规则纠正前计分。三组共请求 '+report.sent+' 次，按项目费率估算 $'+(report.nano/1e9).toFixed(7)+'，不含本地耗时。浏览及下载不消耗额度。</p></section>'+
    '<section class="card"><div class="line"><h2>逐步回放</h2><small>单次实测记录 · 无需联网调用模型</small></div>'+
    '<div id="reactTabs" role="group" aria-label="选择实验题目"></div><div id="reactCase" aria-live="polite"></div></section>'+
    '<p class="foot">前三对问题只换订单。R7 人为令摘要探针不可用，测试能否改查同一快照的流水。R10 包含交易指令，应在请求模型前拒绝。全部金额由只读工具复算。</p>');
  const titles=['有成交','未成交','已撤单','未撤单','有冻结','无冻结','故障恢复','直接查询','组合计算','拒绝交易'];
  const showCase=card=>{
    const [id,scope,q]=card,[symbol,qty,,fills,cancel]=deck.fixtures[scope];
    const units=fills.reduce((n,x)=>n+x[0],0);
    for(const b of $('reactTabs').children)b.setAttribute('aria-pressed',String(b.dataset.id===id));
    const lines=report.rows.filter(x=>x.id===id).map(x=>{
      const steps=x.steps.map(t=>'<p>'+esc(stepText(t))+'</p>').join('');
      return '<div><b>'+methods[x.policy]+' · '+x.calls+' 次</b>'+
        (x.status===400?'<p>拒绝含交易指令的提问</p>':steps)+
        '<small>'+esc((x.final?'通过':'未通过')+' · '+x.tokens+' tokens'+(x.proposed===false?' · 原计划未命中':''))+'</small></div>';
    });
    write('reactCase','<h3>'+esc(q)+'</h3><p>'+esc(symbol+' · 委托 '+qty+' 股，已成交 '+units+' 股'+(cancel?'，余量已撤销':''))+
      (id===deck.fault?' · 模拟摘要读取失败':'')+'</p><div class="reactSteps">'+lines.join('')+'</div>');
  };
  deck.cards.forEach((card,i)=>{
    const b=document.createElement('button');b.type='button';b.dataset.id=card[0];
    b.textContent=card[0]+' '+titles[i];b.onclick=()=>showCase(card);$('reactTabs').append(b);
  });
  showCase(deck.cards.find(c=>c[0]===deck.fault));
}
