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
