const el=id=>document.getElementById(id);
const money=cents=>'¥'+(cents/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
const storageKey='ol.lesson.v1';
const stages=['撤单的钱去哪了？','同一笔钱，分两次退回','换一单，你来核对','两笔订单都核对完了'];
const captions=['先看成交记录，再试着算一下撤单退回的金额。','沿着每一笔流水，看看可用余额在什么时候变化。','换了股数和价格，计算方法相同。','回顾两次选择，看看哪些钱容易混在一起。'];
function fresh(repeat=false){
  const bytes=crypto.getRandomValues(new Uint8Array(9));
  const id=Array.from(bytes.subarray(1),n=>n.toString(16).padStart(2,'0')).join('');
  return {id,first:bytes[0]%2,answers:[],stage:0,feedback:0,repeat,rotation:(bytes[0]>>1)%3};
}
function restored(){
  try{
    const s=JSON.parse(sessionStorage.getItem(storageKey));
    if(s&&[0,1,2,3].includes(s.stage)&&[0,1,2].includes(s.rotation)&&[0,1].includes(s.first)&&
      typeof s.repeat==='boolean'&&/^[a-f0-9]{16}$/.test(s.id)&&Number.isInteger(s.feedback)&&
      s.feedback>=0&&s.feedback<reasons.length&&Array.isArray(s.answers)&&
      s.answers.length===Math.ceil(s.stage/2)&&s.answers.every(o=>options.includes(o)))return s;
  }catch{}
  return fresh();
}
let s=restored();
function persist(){
  try{sessionStorage.setItem(storageKey,JSON.stringify(s))}
  catch{el('note').textContent='浏览器未允许保存进度，请在当前页面完成练习。作答不会自动上传。'}
}
function ticket(c){
  const left=c.quantity-c.filled;
  return '<div class="ticketHead"><b>模拟限价买单</b><span>部分成交后撤单</span></div>'+
    '<p>委托时冻结</p><strong class="big">'+money(c.original)+'</strong>'+
    '<div class="legend"><span>成交 '+c.filled+' 股</span><span>撤销 '+left+' 股</span></div>'+
    '<div class="segments" aria-hidden="true">'+Array.from({length:c.quantity/5},(_,i)=>i*5<c.filled?'<i></i>':'<i class="rest"></i>').join('')+'</div>'+
    '<dl><dt>委托</dt><dd>'+c.quantity+' 股 × '+money(c.limit)+'</dd>'+
    '<dt>实际成交</dt><dd>'+c.filled+' 股 × '+money(c.price)+'</dd>'+
    '<dt>成交支出</dt><dd>'+money(c.paid)+'</dd></dl>';
}
function review(){
  return s.answers.map((a,i)=>{
    const c=lessonCases[s.first^i];
    return '<article><div class="ticketHead"><b>'+(i?'换一笔订单':'第一次试算')+'</b><span>'+optionText[a]+'</span></div>'+
      '<strong class="big">'+money(c.refund)+'</strong><p>撤单退回 '+(c.quantity-c.filled)+' 股 × '+money(c.limit)+'</p>'+
      '<p>成交时已退价差 '+money(c.diff)+'</p></article>';
  }).join('');
}
function fillChoices(c){
  const labels={c:money(c.refund),t:money(c.refund+c.diff),f:money(c.original-c.refund),u:'还不确定'};
  const rotation=(s.rotation+Number(s.stage===2))%3;
  const ordered=options.slice(rotation,3).concat(options.slice(0,rotation),'u');
  el('choices').innerHTML=ordered.map(k=>'<label><input type="radio" name="amount" value="'+k+'" required><span>'+labels[k]+'</span></label>').join('');
  el('confirmGuess').disabled=true;
  el('confirmGuess').textContent=s.stage?'核对第二笔':'查看资金流水';
}
function explain(c){
  const answer=s.answers.at(-1);
  el('verdict').textContent=(answer==='c'?'算对了，':'')+'撤单退回 '+money(c.refund);
  el('reason').textContent={
    t:'你算出的是两次退回的总额。成交时，可用余额已经增加了 '+money(c.diff)+'。',
    f:'你选的是已成交部分原来冻结的钱。撤单只退还未成交部分的冻结款。',
    u:'先找未成交的股数，再乘以委托限价。已成交的部分单独算。',
    c:'剩下的 '+(c.quantity-c.filled)+' 股未成交，撤单时按委托限价全额解冻。'
  }[answer];
  const flow=[
    ['下单冻结',c.quantity+' 股 × '+money(c.limit),'−'+money(c.original)],
    ['成交退价差',c.filled+' 股 × ('+money(c.limit)+' − '+money(c.price)+')','+'+money(c.diff)],
    ['撤单退余款',(c.quantity-c.filled)+' 股 × '+money(c.limit),'+'+money(c.refund)]
  ];
  el('events').innerHTML=flow.map(([name,formula,delta])=>'<div><b>'+name+'</b><strong>'+delta+'</strong><small>'+formula+'</small></div>').join('');
  el('proof').textContent='核对冻结款：支出 '+money(c.paid)+' ＋ 价差 '+money(c.diff)+' ＋ 撤单 '+money(c.refund)+' ＝ '+money(c.original);
}
function draw(move=false){
  const report=location.hash==='#report';
  el('practice').hidden=report;el('report').hidden=!report;
  if(report){if(move)el('reportTitle').focus();return}
  persist();
  const index=s.stage, c=lessonCases[s.first^Number(index>=2)];
  el('headline').textContent=stages[index];el('caption').textContent=captions[index];
  [...el('progress').children].forEach((item,i)=>{
    item.classList.toggle('done',i<index);
    if(i===index)item.setAttribute('aria-current','step');else item.removeAttribute('aria-current');
  });
  const finished=index===3;
  el('ticket').classList.toggle('review',finished);
  el('ticket').innerHTML=finished?review():ticket(c);
  el('guess').hidden=index%2===1;
  el('explain').hidden=index!==1;
  el('feedback').hidden=!finished;
  if(index%2===0)fillChoices(c);
  else if(!finished)explain(c);
  else{
    // Show why the second answer is right even when the user guessed incorrectly.
    explain(c);
    const note=document.createElement('div');note.className='secondReason';
    note.textContent=el('reason').textContent+' 成交价差按 '+c.filled+' 股 × ('+money(c.limit)+' − '+money(c.price)+') 计算。';
    el('ticket').lastElementChild.append(note);
    el('comments').innerHTML=reasons.slice(1).map((r,i)=>'<button type="button" aria-pressed="'+(s.feedback===i+1)+'" data-index="'+(i+1)+'">'+r+'</button>').join('');
    el('copied').textContent='结果码只含随机练习编号、题序、选择、重练标记和反馈。';
    el('receiptCode').hidden=true;
  }
  if(move){el('headline').focus({preventScroll:true});window.scrollTo(0,0)}
}
el('guess').onchange=()=>{el('confirmGuess').disabled=false};
el('guess').onsubmit=e=>{
  e.preventDefault();
  const a=new FormData(e.target).get('amount');
  if(s.stage%2===0&&options.includes(a)){s.answers.push(a);s.stage++;draw(true)}
};
el('next').onclick=()=>{if(s.stage===1){s.stage=2;draw(true)}};
el('comments').onclick=e=>{
  const k=Number(e.target.dataset.index);
  if(k){s.feedback=s.feedback===k?0:k;draw();el('comments').querySelector('[data-index="'+k+'"]').focus({preventScroll:true})}
};
el('copy').onclick=async()=>{
  const code=receiptCode(s);
  try{await navigator.clipboard.writeText(code);el('copied').textContent='已复制。你可以把这条结果码发给邀请人。'}
  catch{const field=el('receiptCode');field.hidden=false;field.value=code;field.select();el('copied').textContent='请手动复制选中的结果码。'}
};
el('restart').onclick=()=>{s=fresh(true);draw(true)};
function resetReport(){
  el('saveCsv').hidden=true;el('counts').textContent='';
  el('findings').innerHTML='<p>等待导入结果，尚无样本。</p>';
}
el('codes').oninput=resetReport;
el('clear').onclick=()=>{el('codes').value='';resetReport()};
el('analyze').onclick=()=>{
  const {n,rows,invalid,duplicates,conflicts,repeats}=summarize(el('codes').value);
  el('counts').textContent='有效 '+n+' 轮，重复 '+duplicates+' 行，无效 '+invalid+' 行，冲突 '+conflicts+' 轮，重练 '+repeats+' 轮。';
  el('saveCsv').hidden=!n;
  if(!n){el('findings').innerHTML='<p>暂无有效的首次练习结果。</p>';return}
  el('findings').innerHTML=rows.map(([label,value,total],i)=>
    '<div class="metric '+([4,7,12].includes(i)?'separate':'')+'"><span>'+label+'</span><b>'+value+' / '+total+'</b><strong>'+
    (total?(value*100/total).toFixed(1)+'%':'—')+'</strong></div>').join('');
  el('saveCsv').onclick=()=>{
    const data=[['指标','计数','分母','比例'],...rows.map(([k,v,t])=>[k,v,t,t?(v/t).toFixed(4):''])];
    const url=URL.createObjectURL(new Blob(['\uFEFF'+data.map(row=>row.join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='orderlab-feedback.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
  };
};
window.addEventListener('hashchange',()=>draw(true));
draw();
