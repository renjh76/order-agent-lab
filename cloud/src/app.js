'use strict';
const $=s=>document.getElementById(s);
const label={SUBMITTED:'已委托',FILLED_PART:'部分成交',FILLED_ALL:'全部成交',CANCELLED_PART:'部分成交后撤单',CANCELLED_ALL:'已撤单'};
const fmt=n=>Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const txt=(id,value)=>$(id).textContent=value;
const mk=(tag,value)=>{const e=document.createElement(tag);e.textContent=value;return e};
let session,db,oid,chosen,answer,timer,locked=false,pending;
function toast(s){clearTimeout(timer);txt('toast',s);$('toast').hidden=false;timer=setTimeout(()=>$('toast').hidden=true,3300)}
function fail(msg){txt('error',msg);$('error').hidden=false;$('error').scrollIntoView({block:'nearest'})}
function disable(){
  for(const id of ['submit','fill','example','cancel','reset','newTab','fillTab','ask','retry','refresh'])$(id).disabled=locked||(!db&&!['refresh','retry'].includes(id));
  $('ask').disabled=locked||!chosen;
  $('fillTab').disabled=locked||!chosen;
  $('liveMode').disabled=locked||!db?.left;
}
function amounts(){
  txt('cost','¥'+fmt(Number($('limit').value)*Number($('qty').value)));
  txt('expense','¥'+fmt(Number($('price').value)*Number($('size').value)));
}
function tab(fill){
  $('newTab').setAttribute('aria-pressed',!fill);$('fillTab').setAttribute('aria-pressed',fill);
  $('newOrder').hidden=fill;$('fillOrder').hidden=!fill;
}
function askConfirm(title,msg,yes){
  const d=$('confirm');d.returnValue='';txt('confirmTitle',title);txt('confirmText',msg);txt('accept',yes);
  return new Promise(resolve=>{d.onclose=()=>resolve(d.returnValue==='yes');d.showModal()});
}
function choose(order){
  oid=order;localStorage.setItem('ol.selected',oid||'');render();
  tab(!!chosen?.open_quantity);
}
function show(record){
  answer=record;$('answer').hidden=!record;
  $('follow').hidden=!record;
  $('context').hidden=!record?.result.context?.inherited;
  if(record?.result.context?.inherited)txt('context',record.result.context.revision_changed?'同单追问 · 已按新的账本重新核验':'同单追问 · 沿用话题并重新核验');
  if(!record)return;
  const r=record.result,e=r.evidence,stale=e.revision!==db.revision;
  txt('source',(r.mode==='deepseek'?'DeepSeek 实时选取核验项':'规则核验')+' · 版本 '+e.revision);
  txt('reply',(stale?'历史快照，账本已更新。\n':'')+(r.reason?r.reason+'，已改用规则核验。\n':'')+r.answer);
  const list=$('evidence');list.replaceChildren();
  if(r.context?.inherited)list.append(mk('p',r.context.revision_changed?'沿用上一轮话题，已重新读取变化后的账本。':'沿用同一订单最近五分钟内的话题。'));
  if(r.retrieval?.method==='hybrid'){
    const hits=r.retrieval.candidates;
    list.append(mk('p','混合检索 · '+(r.retrieval.expanded?'已识别口语表达 · ':'')+(hits.length?'候选 '+hits.map(v=>v.id+(v.signal?'（意图匹配）':'')).join('、')+'。按订单事件筛选后引用。':'未达到阈值，本次使用核验项对应的规则。')));
  }
  if(r.rules)list.append(mk('p','依据 · '+r.rules.map(h=>h.id+(h.score==null?'（规则校验）':'（检索 '+h.score.toFixed(2)+'）')).join('、')));
  if(r.plan)list.append(mk('p','核验顺序 · '+r.plan.map(k=>({refund:'撤单',fills:'成交',status:'状态',balance:'账户守恒',fees:'费用',price:'限价',frozen:'冻结'}[k])).join(' / ')));
  for(const item of r.events){
    list.append(mk('b',item.name));
    list.append(mk('p',item.name==='lookup_order'?e.order.order_id+' · '+label[e.order.status]+' · '+e.order.filled_quantity+' / '+e.order.quantity+' 股':
      item.name==='lookup_rule'?item.output.rule_id+' · '+item.output.text:
      '支出 '+e.order.spent+' 元，剩余冻结 '+e.order.reserved+' 元，成交价差 '+e.order.price_improvement_released+' 元，撤单释放 '+e.order.cancel_released+' 元。'));
  }
  list.append(mk('small','模型请求 '+r.metrics.external_calls+' 次 · '+r.metrics.duration_ms+' ms · '+r.metrics.tokens+' tokens'));
}
function render(){
  for(const k of ['available','frozen','spent'])txt(k,fmt(db.account[k]));
  $('bar').querySelectorAll('i').forEach((el,i)=>{el.style.width=Number(db.account[['available','frozen','spent'][i]])/100+'%'});
  txt('connection','独立模拟账户 · 已连接');txt('verified','✓ 资金守恒');
  chosen=db.orders.find(o=>o.order_id===oid)||db.orders.at(-1);oid=chosen?.order_id;
  txt('total',db.orders.length+' 笔');
  const list=$('orderList');list.replaceChildren();
  if(!chosen)list.append(mk('p','提交委托后，可在这里切换订单。'));
  for(const o of [...db.orders].reverse()){
    const b=mk('button',o.symbol+' · '+o.order_id+'　'+label[o.status]);
    b.append(mk('small',o.filled_quantity+' / '+o.quantity+' 股　限价 '+o.limit_price+' 元'));
    b.setAttribute('aria-current',o===chosen);b.onclick=()=>{if(!locked){choose(o.order_id);$('detail').scrollIntoView({block:'nearest'})}};list.append(b);
  }
  $('intro').hidden=!!chosen;$('live').hidden=!chosen;
  const o=chosen;txt('orderTag',o?label[o.status]:'待委托');
  if(o){
    const q=o.open_quantity;
    txt('fillNotice',o.symbol+' · '+oid+'　'+(q?'待成交 '+q+' 股，限价 '+o.limit_price+' 元。':'已结束，可新建委托。'));
    $('openFields').hidden=!q;
    if(q){
      $('price').value=(Math.max(1,Math.round(Number(o.limit_price)*98))/100).toFixed(2);$('price').max=o.limit_price;
      $('size').value=Math.min(40,q);$('size').max=q;txt('cancel','撤销剩余 '+q+' 股');
    }
    $('ticket').replaceChildren(mk('b',o.symbol+' · '+oid),mk('span','已成交 '+o.filled_quantity+' / '+o.quantity+' 股'));
    document.querySelector('.track i').style.width=100*o.filled_quantity/o.quantity+'%';
    const rows=$('rows');rows.replaceChildren();
    for(const row of db.ledger.filter(r=>r.order_id===oid)){
      const tr=document.createElement('tr');
      const fill=db.fills.find(f=>f.id===row.id);
      const kind=fill?'成交 '+fill.quantity+' 股':row.event==='CANCEL'?'撤单释放':'委托冻结';
      const td=mk('td',kind);if(fill)td.append(mk('small','每股 '+fill.price+' 元'));tr.append(td);
      for(const val of [row.available_delta,row.frozen_delta,row.spent_delta]){
        const cell=mk('td',Number(val)>0?'+'+fmt(val):Number(val)===0?'—':fmt(val));if(Number(val)>0)cell.className='positive';tr.append(cell);
      }
      rows.append(tr);
    }
    txt('math','本单初始冻结 '+fmt(o.limit_price*o.quantity)+' 元 = 成交支出 '+fmt(o.spent)+' + 价差释放 '+fmt(o.price_improvement_released)+' + 撤单释放 '+fmt(o.cancel_released)+' + 剩余冻结 '+fmt(o.reserved));
  }
  $('prompts').firstElementChild.textContent=o?.cancelled_quantity?'为什么撤单只退了 '+Number(o.cancel_released)+' 元？':'这笔订单还冻结了多少钱？';
  txt('quota',!chosen?'请先提交委托':oid);
  txt('remain',!db.model?'（当前仅开放规则核验）':db.left?'（今日最多还可用 '+db.left+' 次）':'（额度已用完，自动使用规则）');
  if(!db.left)$('liveMode').checked=false;
  const hist=$('history');hist.replaceChildren();
  const records=db.history.filter(r=>r.order_id===oid);
  show(records[0]);
  for(const r of records){const b=mk('button',r.question);b.append(mk('small',new Date(r.completed_at).toLocaleTimeString()+' · 版本 '+r.result.evidence.revision));b.onclick=()=>show(r);hist.append(b)}
  amounts();disable();
}
async function api(path,body){
  const response=await fetch('/api/'+path,{method:body?'POST':'GET',cache:'no-store',headers:{'X-Lab-Key':session,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(24000)});
  const res=await response.json();if(!response.ok){const e=Error(res.error||'请求失败');e.known=response.status<500;throw e}return res;
}
function remember(p){
  pending=p;$('pending').hidden=!p;
  if(p)sessionStorage.setItem('ol.retry',JSON.stringify(p));else sessionStorage.removeItem('ol.retry');
}
async function load(){
  db=await api('state');oid=localStorage.getItem('ol.selected');render();tab(!!chosen?.open_quantity);
}
async function run(fn){
  if(locked)return;locked=true;$('error').hidden=true;disable();
  try{await fn()}catch(e){
    if(e.known){remember(null);try{await load()}catch{}}
    fail(e.known?e.message:'未收到完整响应。请刷新账本，或使用原请求号重试。');
    if(!db){txt('connection','账户连接中断');$('pending').hidden=false;$('retry').hidden=!pending}
  }finally{locked=false;disable()}
}
async function act(path,data={},repeat=false){
  if(pending&&!repeat)throw Object.assign(Error('请先确认上一次请求'),{known:false});
  const body=repeat?data:{...data,request_id:crypto.randomUUID(),revision:db.revision};
  if(!repeat&&path==='ask'&&answer?.order_id===data.order_id)body.previous_run_id=answer.run_id;
  const p={path,body};remember(p);
  const res=await api(path,body);remember(null);
  if(path==='reset'){localStorage.removeItem('ol.selected');await load();return}
  db=res.state;
  if(path==='ask'){render();show(res.record);$('answer').scrollIntoView({block:'nearest'});return}
  choose(res.order_id);if(res.replayed)toast('已恢复原结果，没有重复记账');
}
$('newTab').onclick=()=>tab(false);$('fillTab').onclick=()=>tab(true);
for(const field of ['qty','size','price','limit'])$(field).oninput=amounts;
$('newOrder').onsubmit=e=>{e.preventDefault();run(async()=>{await act('submit',{symbol:$('symbol').value.toUpperCase(),quantity:Number($('qty').value),limit_price:$('limit').value});toast('委托已提交，可模拟部分成交或撤单')})};
$('fillOrder').onsubmit=e=>{e.preventDefault();run(async()=>{await act('fill',{order_id:oid,quantity:Number($('size').value),price:$('price').value});toast('已记录成交，资金流水已更新')})};
$('cancel').onclick=async()=>{if(await askConfirm('确认模拟撤单？','撤销剩余 '+chosen.open_quantity+' 股，释放 '+chosen.reserved+' 元。已成交部分保留。','确认撤单'))run(async()=>{await act('cancel',{order_id:oid});toast('撤单已完成');$('detail').scrollIntoView({block:'nearest'})})};
$('reset').onclick=async()=>{if(await askConfirm('重置模拟账户？','当前浏览器的模拟订单和问答将被清空。重置不会恢复模型额度。','重置账户'))run(async()=>{await act('reset');toast('模拟账户已重置')})};
$('example').onclick=()=>run(async()=>{
  await act('submit',{symbol:'DEMO',quantity:100,limit_price:'10.00'});
  await act('fill',{order_id:oid,quantity:40,price:'9.80'});
  await act('cancel',{order_id:oid});
  $('question').value='为什么冻结 1000 元，撤单却只退回 600 元？';
  await act('ask',{question:$('question').value,order_id:oid,live:false});
  $('detail').scrollIntoView({block:'start'});toast('示例已完成，可查看流水和规则核验结果');
});
$('prompts').onclick=e=>{if(e.target.tagName==='BUTTON'){$('question').value=e.target.textContent;$('question').focus()}};
$('questionForm').onsubmit=e=>{e.preventDefault();run(async()=>{txt('ask','核验中');try{
  await act('ask',{question:$('question').value.trim(),order_id:oid,live:$('liveMode').checked});
}finally{txt('ask','查询')}})};
$('export').onclick=()=>{if(!answer)return;const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(answer,null,2)],{type:'application/json'}));a.download='orderlab-'+answer.order_id+'-'+answer.run_id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)};
$('retry').onclick=()=>run(()=>act(pending.path,pending.body,true));
$('refresh').onclick=()=>run(async()=>{await load();remember(null);toast('已刷新，请核对最新结果')});
try{
  session=localStorage.getItem('ol.key')||crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
  localStorage.setItem('ol.key',session);remember(JSON.parse(sessionStorage.getItem('ol.retry')||'null'));amounts();run(load);
}catch{fail('请允许此站点使用浏览器存储，才能创建独立的模拟账户。')}
