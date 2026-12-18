function queuePanel(){
  const {rows,external}=BENCH.queue;
  const groups={schedule:'并发调度',control:'任务控制',recovery:'故障接管',safety:'隔离与限制'};
  const stories={
    closed:'提交后即停止客户端请求。服务端独立完成 14 个节点，直接查库确认答案已保存，随后才读取结果。',
    priority:'同时提交三项，先运行优先项和最早一项普通任务。第三项等待空位，额外触发调度也不能突破两个执行槽。',
    capacity:'三项进行中时再交两项，整批拒绝。补交一项可成功，第五项继续被拒绝。',
    dedup:'相同请求号重复提交只生成一份答案。若问题变化，拒绝复用该请求号。',
    pause:'暂停时保留检查点 3，拒绝旧控制指令。继续后从原进度完成，不重跑已保存的步骤。',
    cancel:'在最终复核写入之前取消，迟到的执行器无法保存答案。',stale:'第二单发生新成交，旧版答案被拦下。确认重规划后复用三项，均价更新为 10.18 元。',
    reset:'在最后一步清空模拟账户。旧任务即使恢复也无法再写回。',takeover:'原执行器超时后，再次打开工作台触发接管。两个执行器先后返回，最终只保存一份答案。',
    retry:'模拟数据库暂时繁忙。首次等待 250 毫秒，从最近成功的检查点继续。',exhaust:'连续模拟存储故障。重试两次后停止，保留失败原因。',
    timeout:'模拟超过两分钟的任务期限。旧执行器即使已生成答案也不能提交。',
    rollback:'主动让历史记录写入失败。终态与历史同一事务回滚，避免任务显示完成却查不到结果。',
    scope:'其他模拟账户不能列出任务、获取答案或发起取消。',reject:'拒绝模型开关、非法优先级及客户端伪造的中间结果。',
    runtime:'运行环境缺少后台能力时明确报错，不返回已提交。',checksum:'已暂停任务的进度被修改。校验失败后拒绝继续。',
    sweep:'使用新的执行环境调用独立巡检入口。无需客户端刷新即可接管过期租约，旧进程返回后仍只有一条历史。',
    fence:'连续两次接管后仍丢失租约，停止派发，避免无限重复。',history:'模拟账户已有 60 条问答时，拒绝新增任务，原记录保持不变。'
  };
  const states={completed:'已完成',timeout:'超时停止',failed:'执行失败',cancelled:'已取消',corrupt:'进度损坏'};
  write('queue','<section class="card"><div class="line"><h2>关闭页面后，谁来完成核验？</h2><a href="/#queue">试用后台任务</a></div>'+
    '<div class="numbers4">'+cards([['隔离用例',rows.length],['写入答案',sum(rows,'answers')+' 条'],['每账户并发上限','2 项'],['外部模型请求',external+' 次']])+'</div>'+
    '<p>提交时先保存任务，再由服务端领取。执行器每保存一个检查点，就把领取有效期延长到 8 秒。超过有效期后，其他执行器可以接管。</p></section>'+
    '<section class="card"><div class="line"><h2>调度回放</h2><small>固定场景 · 模拟订单</small></div>'+
    '<div id="queueFilters" role="group" aria-label="调度分类"></div><div class="fixLayout"><div id="queueCases" role="group" aria-label="调度样例"></div>'+
    '<div id="queueStory" aria-live="polite"></div></div></section>'+
    '<p class="foot">这里展示隔离测试，包括主动取消、故障和拒绝。一次测试可提交多项，答案数不能用来计算成功率。公网依靠请求触发的后台执行与后续访问恢复，未启用常驻定时巡检。</p>');
  function option(id,title,fn){
    const b=document.createElement('button');b.textContent=title;
    b.onclick=()=>{for(const item of $(id).children)item.setAttribute('aria-pressed',String(item===b));fn()};
    $(id).append(b);
  }
  for(const [key,label] of Object.entries(groups))option('queueFilters',label,()=>{
    $('queueCases').replaceChildren();
    for(const r of rows.filter(x=>x.group===key))option('queueCases',r.label,()=>{
      const state=[...new Set(r.states)].map(k=>states[k]).join('、')||'无存留任务';
      write('queueStory','<h3>'+esc(r.label)+'</h3><p>'+esc(stories[r.id])+'</p><div class="fixCompare">'+
        cards([['最终状态',state],['写入答案',r.answers+' 条'],['调度重试',r.retries+' 次'],['租约接管',r.takeovers+' 次']])+'</div>');
    });
    $('queueCases').firstChild.click();
  });
  $('queueFilters').firstChild.click();
}
