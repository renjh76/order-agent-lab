let taskFeed=null,queueTimer,queueRequest=0,queueNotice='';
const jobNames={queued:'排队中',running:'执行中',completed:'已完成',cancelled:'已取消',failed:'执行失败',blocked:'核验停止',stale:'账本已变',paused:'已暂停',corrupt:'进度损坏',timeout:'已超时'};
const jobReasons={backoff:'等待重试',capacity:'问答容量已满',takeovers:'接管超限',execution:'执行异常',checksum:'进度损坏',retries:'重试超限',review:'未通过复核',limit:'步骤超限',yield:'等待调度'};
function queueControls(){
  const busy=locked||!!pending;
  $('queueRefresh').disabled=busy;
  $('queueWake').disabled=busy;
  const count=taskFeed?.jobs.filter(j=>['queued','running','stale','paused'].includes(j.phase)).length||0;
  $('queueAdd').disabled=busy||!chosen||count>=4;
  $('queueBatch').disabled=busy||!chosen||count>1;
  for(const btn of $('queueList').querySelectorAll('button'))btn.disabled=busy;
}
function renderQueue(feed){
  taskFeed=feed;
  const jobs=feed.jobs,active=jobs.filter(j=>['queued','running'].includes(j.phase));
  const finished=jobs.filter(j=>j.phase==='completed').length;
  const stuck=active.some(j=>j.reclaimable||j.phase==='queued'&&feed.now-j.ready>8000);
  $('queueWake').hidden=!stuck;
  txt('queueCount',jobs.length?' · 进行中 '+active.length+' / 完成 '+finished:'');
  txt('queueSummary',queueNotice||(stuck?'有任务等待接管，可恢复调度。':jobs.length?'运行 '+active.filter(j=>j.phase==='running').length+' / '+feed.slots+'　排队 '+active.filter(j=>j.phase==='queued').length:'暂无后台任务'));
  const list=$('queueList');list.replaceChildren();
  for(const j of jobs){
    const card=mk('div','');card.className='jobRow';card.dataset.phase=j.phase;
    const top=mk('div','');top.className='jobHead';
    top.append(mk('strong',j.question||'无法读取任务'),mk('b',jobNames[j.phase]));
    const p=j.progress;
    const line=[j.priority?'优先':'普通',j.order_ids?.join(' / '),'v'+j.revision,p&&p.done+'/'+p.total+' 项',
      j.finished!=null?((j.finished-j.created)/1000).toFixed(2)+' 秒':'',
      j.retries?'重试 '+j.retries+' 次':'',j.takeovers?'接管 '+j.takeovers+' 次':'',jobReasons[j.cause]];
    card.append(top,mk('small',line.filter(Boolean).join(' · ')));
    const actions=mk('div','');actions.className='jobBar';
    const button=(label,action)=>{
      const b=mk('button',label);b.className='link';
      b.onclick=()=>run(async()=>{
        if(action==='result'){
          const rec=(await api('queue?run='+encodeURIComponent(j.run))).record;
          localStorage.setItem('ol.selected',rec.order_id);
          sessionStorage.setItem('ol.peer',rec.compare_order_id||'');
          await load();show(rec);$('answer').scrollIntoView({block:'center'});
        }else await queueAction(action,{run:j.run,control:j.control});
      });
      actions.append(b);
    };
    if(j.phase==='completed')button('查看结果','result');
    if(j.phase==='stale')button('按新账本重规划','rebase');
    if(j.phase==='paused')button('继续执行','resume');
    if(['queued','running'].includes(j.phase))button('暂停','pause');
    if(['queued','running','stale','paused'].includes(j.phase))button('取消任务','cancel');
    if(actions.childElementCount)card.append(actions);
    list.append(card);
  }
  queueControls();clearTimeout(queueTimer);
  if(active.length&&!document.hidden)queueTimer=setTimeout(refreshJobs,1600);
}
async function refreshJobs(){
  if(!db)return;
  const n=++queueRequest;
  try{
    const feed=await api('queue');
    if(n!==queueRequest)return;
    queueNotice='';renderQueue(feed);
  }catch{
    if(n===queueRequest)txt('queueSummary','暂时无法读取进度，请点刷新。');
  }
}
async function queueAction(action,fields={}){
  clearTimeout(queueTimer);queueRequest++;
  try{
    if(action!=='enqueue'&&taskFeed?.revision!==db.revision)await load();
    const body={action,request_id:crypto.randomUUID(),revision:db.revision,...fields};
    let res;
    try{res=await api('queue',body)}
    catch(e){
      // An interrupted response may hide a committed batch. Reuse its ticket.
      if(action!=='enqueue'||e.known)throw e;
      res=await api('queue',body);
    }
    queueRequest++;
    queueNotice=action==='enqueue'?'已保存 '+res.runs.length+' 项后台任务，可关闭页面。':'';
    renderQueue(res);
    if(action==='enqueue')$('queueList').scrollTop=0;
  }catch(e){await refreshJobs();throw e}
}
function bindQueue(){
  $('queueRefresh').onclick=()=>run(refreshJobs);
  $('queueWake').onclick=()=>run(()=>queueAction('wake'));
  $('queueAdd').onclick=()=>run(async()=>{
    const question=$('question').value.trim();
    if(!question){$('question').focus();toast('请先在上方填写本次要核验的问题');return}
    await queueAction('enqueue',{items:[{order_id:oid,compare_order_id:peer||undefined,question,priority:Number($('queueHigh').checked)}]});
  });
  $('queueBatch').onclick=()=>run(()=>queueAction('enqueue',{items:
    ['初始冻结怎么分解？','成交均价是多少？','合计释放多少？'].map((question,i)=>({
      order_id:oid,compare_order_id:peer||undefined,question,priority:i===2?1:0
    }))}));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&db)refreshJobs()});
}
function openQueue(){
  $('queueBox').open=true;
  if(chosen||taskFeed?.jobs.length){
    if(chosen&&!$('question').value)$('question').value='初始冻结怎么分解？再算一下成交均价。';
    $('queueBox').scrollIntoView({block:'center'});
  }else{
    $('examplePair').scrollIntoView({block:'center'});
    toast('先试试双单示例，再点击“提交三项核验”。');
  }
}
