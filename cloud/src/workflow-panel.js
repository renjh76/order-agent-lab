function workflowPanel(){
  const {rows,external}=BENCH.workflow;
  const groups={changes:'账本变化',resume:'暂停与恢复',safety:'中断与隔离'};
  const titles={corrupt:'进度已隔离',completed:'核验完成',blocked:'停止作答',cancelled:'任务已取消',reset:'重置后失效',expired:'已过期'};
  const notes={
    fill:'第二单多成交 5 股。保留第一单的订单、明细和退款，重新核对两单资金。合并均价从 10.20 变为 10.18 元。',
    third:'只有第三单发生变化。两笔目标订单未变，保留均价等 11 项，重新核对两项账户资金。',
    condition:'原先没有成交，只查冻结。新增成交后重新选择分支，改为计算成交均价 4.70 元。',
    cancelled:'第二单撤销剩余委托，合计释放金额变为 988.00 元。',
    refresh:'丢弃客户端状态，重新读取服务端进度。已完成的明细等步骤未重复调用。',
    pair:'两笔订单共成交 60 股，支出 612 元，最终复核均价为 10.20 元。',
    retry:'第二单成交明细模拟超时。保留第一单明细，下一批改用第二单的快照，再独立复核。',
    empty:'没有成交，均价留空，不将其解释为零元。',fixed:'保留费用和冻结核验，跳过成交明细。',
    duplicate:'同一请求重发返回原检查点，变更请求内容则拒绝。最终只有一条新回答。',
    race:'两个请求可能都发生计算，只有一份结果能提交。另一个窗口需刷新，不能覆盖新进度。',
    blocked:'同一项改查快照仍失败，停止执行。未完成的任务不会生成历史答案。',
    cancel:'取消时清除中间输出，旧的推进指令失效。',expiry:'模拟超过 30 分钟，旧进度不可恢复。',
    reset:'重置账户同时清除检查点。',fields:'服务端拒绝注入中间值和改用付费模型。原任务仍可继续。',
    checksum:'模拟进度损坏。拒绝旧步骤，仍然可以查看订单并新建任务。',
    reviewRace:'在最后一批保存前插入一条成交，旧回答未写入历史。按新账本重算，均价更新为 10.18 元。',
    budget:'多个明细读取同时超时。单任务最多安排两次重试，超限停止作答。',
    isolation:'不同模拟账户看不到对方的检查点，也不能据此推进任务。'
  };
  const completed=rows.filter(r=>r.outcome==='completed').length;
  write('workflow','<section class="card"><div class="line"><h2>中断后，从哪一步继续？</h2><a href="/#workflow">在工作台分步核验 →</a></div>'+
    '<div class="numbers4">'+cards([['固定场景',rows.length],['完成核验',completed],['按预期停止',rows.length-completed],['外部请求',external+' 次']])+'</div>'+
    '<p>每批只执行前置结果已齐的步骤。刷新后从上次保存的位置继续，账本变更时先暂停，确认后只重算受影响的部分。</p></section>'+
    '<section class="card"><div class="line"><h2>执行记录</h2><small>隔离回放 · 使用模拟订单</small></div>'+
    '<div id="wfFilters" role="group" aria-label="场景类型"></div><div class="fixLayout"><div id="wfCases" role="group" aria-label="核验样例"></div>'+
    '<div id="wfStory" aria-live="polite"></div></div></section>'+
    '<p class="foot">执行次数统计复核前的节点尝试，包含重试和并发冲突。检查点包含创建计划。这里验证的是规则执行逻辑，不能推算线上成功率或模型节费比例。</p>');
  function option(id,title,fn){
    const b=document.createElement('button');b.textContent=title;
    b.onclick=()=>{for(const item of $(id).children)item.setAttribute('aria-pressed',String(item===b));fn()};
    $(id).append(b);
  }
  for(const [group,title] of Object.entries(groups))option('wfFilters',title,()=>{
    $('wfCases').replaceChildren();
    for(const r of rows.filter(x=>x.group===group))option('wfCases',r.label,()=>{
      write('wfStory','<h3>'+esc(r.label)+'</h3><p>'+esc(notes[r.id])+'</p><div class="fixCompare">'+
        cards([['最终状态',titles[r.outcome]],['检查点',r.steps],['跨版本复用',r.retained+' 项'],['累计失效',r.invalidated+' 项']])+
        '</div><p>计划 '+r.nodes+' 个节点（含最终复核） · 执行 '+r.executed+' 次 · 安排重试 '+r.retries+' 次</p>');
    });
    $('wfCases').firstChild.click();
  });
  $('wfFilters').firstChild.click();
}
