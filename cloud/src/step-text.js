function stepText(t){
  const name={status:'状态与股数',fills:'成交与价差',refund:'撤单退回',fees:'费用',frozen:'冻结金额',
    balance:'账户守恒',price:'限价',average:'成交均价',allocation:'资金去向',released:'合计释放'};
  if(t.action==='probe'){
    const source=t.source==='order'?'查订单':'改查流水';
    const test={filled:'有成交',held:'有冻结',cancelled:'已撤单'}[t.test];
    const outcome=t.value==='unavailable'?'暂不可用':t.value?'是':'否';
    return (t.actor==='model'?'模型选择':'本地选择')+source+' · '+test+'？'+outcome;
  }
  const items=t.items.map(k=>name[k]||k).join('、');
  return (t.action==='finish'?'模型提议':t.adjusted?'本地调整并核验':'本地核验')+' · '+items;
}

function recoveryText(actions){
  const labels={missing_read:'工具没有返回结果，改查同版快照',timeout:'工具超时，改查同版快照',
    missing_rule:'补查缺失的规则',missing_fact:'按成交明细补算缺项',calculation:'派生值与流水不符，按原始成交和订单数量重算',
    missing_output:'根据已核验的结果补全回答',scope:'模型选项与提问范围不符，已重新规划',probe:'订单条件不可读，改查流水',
    provider:'模型计划不可用，改用本地规则',review_limit:'第二轮仍不一致，停止回答',
    read_limit:'已改查一次，再次缺失时停止回答',source_conflict:'原始证据冲突，停止回答',
    tool_conflict:'工具输出与快照不符，停止回答',delivery_conflict:'输出内容与证据不符，停止回答',
    no_source:'缺少备用证据，停止回答',repair_failed:'修复未通过，停止回答',stale:'核验期间订单或会话已变化，请刷新后重查'};
  const names={lookup_order:'订单',lookup_rule:'规则',list_fills:'成交明细',reconcile_cash:'资金核对',check_refund:'撤单退款',compare_orders:'双单比较'};
  return actions.map(x=>(names[x.tool]?names[x.tool]+' · ':'')+(labels[x.issue]||'停止回答')).join('。');
}
