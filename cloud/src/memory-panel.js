function memoryPanel(){
  const {rows,window:turns,days}=BENCH.memory;
  const total=rows.length,passed=rows.filter(r=>r.passed).length,success=rows.filter(r=>r.http===200).length;
  const groups={T:'多轮回看',B:'条件变化',P:'偏好管理',C:'范围冲突',I:'账户隔离',E:'过期处理'};
  write('memory','<section class="card"><div class="line"><h2>记住核验项，每次重新算账</h2><a href="/#memory">试用对话记忆</a></div>'+
    '<div class="numbers4" id="memStats">'+cards([['符合预期',passed+' / '+total],['完成核验',success+' 题'],['澄清或拒绝',total-success+' 题'],['模型请求',BENCH.memory.providerCalls+' 次']])+'</div>'+
    '<p>以同一笔模拟订单为例。先问成交均价，再问手续费。期间按每股 11.50 元成交 20 股。回到第一问时，助手会从最新流水重算。</p>'+
    '<div id="memDemo">'+rows.slice(0,3).map((r,i)=>'<div><small>'+['第一问 · 尚未成交','第二问 · 切换话题','追问 · 成交后回看'][i]+'</small><b>'+esc(r.question)+'</b><span>'+esc(r.sample)+'</span></div>').join('')+'</div></section>'+
    '<section class="card"><div class="line"><h2>逐项验证</h2><small>本地模拟时钟 · 隔离账本</small></div>'+
    '<div id="memFilters" role="group" aria-label="选择用例类型"></div><p id="memCount" class="caption" role="status"></p><div id="memRows"></div></section>'+
    '<p class="foot">每轮话题保留 5 分钟，最多回看 '+turns+' 轮。主动保存的偏好在当前浏览器内有效 '+days+' 天。这里展示固定场景的程序回归结果，不代表模型准确率或真实用户表现。</p>');
  const buttons=$('memFilters');
  function chooseGroup(g){
    const part=rows.filter(x=>x.id[0]===g);
    for(const b of buttons.children)b.setAttribute('aria-pressed',String(b.dataset.group===g));
    $('memCount').textContent=groups[g]+' · '+part.filter(r=>r.passed).length+' / '+part.length+' 个场景符合预期';
    write('memRows',part.map(r=>'<details><summary><b>'+esc(r.id)+'</b><span>'+esc(r.case)+'</span><strong>'+
      ({200:'已核验',422:'需澄清',400:'已拒绝'}[r.http])+'</strong></summary>'+
      '<p>提问　'+esc(r.question)+'</p><p>检查结果　'+esc(r.sample)+'</p><small>HTTP '+r.http+
      (r.depth?' · 摘要 '+r.depth+' 轮':'')+(r.refreshed?' · 账本已更新':'')+'</small></details>').join(''));
  }
  for(const [k,name] of Object.entries(groups)){
    const b=document.createElement('button');b.textContent=name;b.dataset.group=k;
    b.onclick=()=>chooseGroup(k);buttons.append(b);
  }
  chooseGroup('T');
}
