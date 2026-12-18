let flowRunning=false;
const flowLabels={corrupt:'进度损坏，请新建',paused:'已暂停，可继续',stale:'账本已更新',retry:'读取中断，待重试',completed:'核验完成',blocked:'核验已停止',cancelled:'已取消'};
const flowActive=w=>w&&['paused','stale','retry'].includes(w.state);
function drawFlow(){
  const w=db?.workflow,active=flowActive(w),stale=w?.state==='stale',disabled=locked||!!pending;
  $('flowNew').hidden=!!active;
  $('flowNew').disabled=disabled||!chosen;
  $('flowDemo').disabled=disabled||!chosen||!!active;
  $('flowPause').hidden=!flowRunning;
  $('flowUpdate').hidden=!stale;
  $('flowUpdate').disabled=disabled;
  $('flowStop').hidden=!active;
  $('flowStop').disabled=disabled;
  for(const id of ['flowStep','flowGo']){
    $(id).hidden=!active||stale;
    $(id).disabled=disabled;
  }
  txt('flowStep',w?.state==='retry'?'重试这一步':'下一步');
  txt('flowTitle','分步核验'+(w?'　'+(flowRunning?'推进中':flowLabels[w.state])+' · '+w.completed+'/'+w.nodes.length:''));
  $('flowSaved').hidden=!w;
  if(!w)return;
  txt('flowGoal',w.order_ids.join(' / ')+'　'+w.question);
  txt('flowCount','检查点 '+w.seq+'　账本 v'+w.revision+'　复用 '+w.retained+' 项 · 累计失效 '+w.invalidated+' 项');
  $('flowBar').hidden=!w.nodes.length;
  $('flowBar').max=w.nodes.length||1;$('flowBar').value=w.completed;
  const at=new Date(w.expires).toLocaleTimeString('zh-CN',{hour12:false});
  txt('flowNote',stale?'当前账本为 v'+db.revision+'。请重新规划，变化订单的相关步骤和账户校验会重算。':
    w.state==='corrupt'?'检查点校验失败，已隔离。原订单不受影响，可重新创建任务。':
    w.state==='blocked'?'证据冲突或读取持续失败，未写入问答历史。':
    w.state==='cancelled'?'已清除中间结果，模拟订单没有变动。':
    w.state==='completed'?'已通过复核，结果可从问答历史中导出。':
    (w.state==='retry'?'已保留成功步骤，下次改用快照核对。':'')+'进度保留至 '+at+'。刷新页面后可继续。');
  const list=$('flowNodes');list.replaceChildren();
  const names={order:'读订单',fills:'核对明细',refund:'核对退款',cash:'资金守恒',rules:'匹配规则',pair:'对比两单',released:'合计释放',allocation:'分解冻结',average:'计算均价',review:'独立复核'};
  const title=k=>names[k.replace(/[01]$/,'')]+(/[01]$/.test(k)&&w.order_ids.length>1?[' ①',' ②'][k.at(-1)]:'');
  if(w.state==='cancelled')return;
  for(const n of w.nodes){
    const reused=n.rev<w.revision;
    const status=w.state==='blocked'&&n.state!=='done'?'已停':stale?'待确认':reused?'复用':n.via==='snapshot'?'快照':({done:'完成',waiting:'等待',retry:'重试',ready:'就绪'})[n.state];
    const row=mk('li','');row.dataset.state=stale?'waiting':n.state;
    row.append(mk('span',title(n.key)),mk('b',status));
    row.append(mk('small',n.seq?'检查点 '+n.seq+' · v'+n.rev:n.key==='review'?'依赖全部前置结果':n.after.length?'依赖 '+n.after.map(title).join('、'):'可独立开始'));
    list.append(row);
  }
}
function flowDemo(){
  $('flowBox').open=true;
  choosePrompt((peer?'两笔订单的':'')+'初始冻结怎么分解？再算一下成交均价。');
  $('flowBox').scrollIntoView({block:'center'});
}
function startFlowUI(){
  if(flowActive(db.workflow)||location.hash==='#workflow')$('flowBox').open=true;
  if(location.hash!=='#workflow')return;
  if(db.workflow)$('flowBox').scrollIntoView({block:'center'});
  else if(chosen)flowDemo();
  else{
    $('examplePair').scrollIntoView({block:'center'});
    toast('先试试双单示例，再点击“创建任务”。');
  }
}
function bindFlow(){
  async function send(action){
    const w=db.workflow;
    const payload=action==='start'?{order_id:oid,compare_order_id:peer||undefined,previous:w?.run,question:$('question').value.trim()}:{run:w.run,seq:w.seq};
    const res=await api('workflow',{action,revision:db.revision,request_id:crypto.randomUUID(),...payload});
    db.workflow=res.workflow;drawFlow();
    if(res.workflow.state==='completed'){
      const done=res.workflow;
      localStorage.setItem('ol.selected',done.order_ids[0]);
      sessionStorage.setItem('ol.peer',done.order_ids[1]||'');
      await load();
      const record=db.history.find(r=>r.run_id===done.run);
      if(record){show(record);$('answer').scrollIntoView({block:'nearest'})}
    }else if(action==='start')show(null);
    return res.workflow.state;
  }
  $('flowDemo').onclick=flowDemo;
  for(const [id,action] of [['flowNew','start'],['flowStep','step'],['flowStop','cancel'],['flowUpdate','rebase']]){
    $(id).onclick=()=>run(()=>send(action));
  }
  $('flowPause').onclick=()=>{flowRunning=false;drawFlow();toast('当前批次结束后暂停')};
  $('flowGo').onclick=()=>run(async()=>{
    flowRunning=true;drawFlow();
    try{
      for(let i=0;i<12&&flowRunning;i++){
        if(await send('step')!=='paused')break;
        await new Promise(resolve=>setTimeout(resolve,300));
      }
    }finally{flowRunning=false;drawFlow()}
  });
}
