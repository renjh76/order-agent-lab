// Memory is a list of requested topics, never instructions or cached order facts.
const focusTTL=300000,threadLimit=4;
const memoryTopics={status:'成交股数',fills:'成交支出',refund:'撤单退款',fees:'手续费',price:'限价',
  frozen:'剩余冻结',balance:'账户余额',average:'成交均价',released:'合计释放',allocation:'初始冻结款去向'};
function isTopicList(xs){
  return Array.isArray(xs)&&xs.length>0&&xs.length<=10&&new Set(xs).size===xs.length&&
    xs.every(k=>typeof k==='string'&&Object.hasOwn(memoryTopics,k));
}
const topicText=xs=>xs.map(k=>memoryTopics[k]).join('、');
function memoryCommand(q){
  const text=q.normalize('NFKC').replace(/\s/g,'').replace(/[!?。.]+$/,'');
  const m=text.match(/^(?:请)?(按(?:我(?:的)?|已保存的|常用)?偏好(?:核对|查询|核验|查一下)?|回到上上问|回到上一问|回到前([1-9一二三四五])(?:轮|问)|上一问(?=,?(?:去掉|移除|不看|只看|加上|再加上)))(.*)$/);
  if(!m){
    if(/偏好|^回到(?:上|前)|^(?:请)?(?:记住|忘记)/.test(text))clarify('请用下方的核验偏好设置，或指定最近四轮中的一问。',['按我的偏好核对','回到上上问']);
    return null;
  }
  const offset=m[1].includes('偏好')?0:m[2]?Number(m[2])||'零一二三四五'.indexOf(m[2]):m[1].includes('上上')?2:1;
  if(!m[3])return {offset,edit:'keep',keys:[]};
  const edit=m[3].match(/^,?(?:这次)?(去掉|移除|不看|只看|加上|再加上)(.+)$/);
  const aliases={...Object.fromEntries(Object.entries(memoryTopics).map(([k,v])=>[v,k])),均价:'average',股数:'status',
    冻结:'frozen',冻结金额:'frozen',费用:'fees',佣金:'fees',订单状态:'status',退款:'refund',资金去向:'allocation',成交金额:'fills'};
  const keys=edit?.[2].split(/、|和|以及|,/).map(x=>Object.hasOwn(aliases,x)?aliases[x]:null);
  if(!isTopicList(keys))clarify('一次只做一种修改，请写清要调整的核验项。',['上一问去掉手续费','回到上上问，再加上成交股数','按我的偏好核对，只看成交均价']);
  return {offset,edit:edit[1]==='只看'?'only':edit[1].endsWith('加上')?'add':'remove',keys};
}
function rootKeys(keys){
  // Do not treat a computation's supporting reads as independently requested goals.
  const deps=new Set(keys.flatMap(k=>taskOrder(needs[k]||[])));
  return keys.filter(k=>!deps.has(k));
}
async function readThread(ctx,body){
  const rid=body.previous_run_id;
  if(typeof rid!=='string'||!/^[a-zA-Z0-9-]{12,64}$/.test(rid))return [];
  const cutoff=Math.max(ctx.now-focusTTL,ctx.born-1);
  // One indexed read. Project only compact fields even if the previous answer is large.
  const row=await sql(ctx.db,"SELECT created,json_extract(outcome,'$.result.context.memory.frames') AS frames,"+
    "json_extract(outcome,'$.result.plan') AS plan,json_extract(outcome,'$.result.collaboration.goals') AS goals,"+
    "json_extract(outcome,'$.result.iteration.condition.test') AS conditional,json_extract(outcome,'$.result.evidence.revision') AS rev FROM requests WHERE lab=? AND rid=? AND created>? "+
    "AND json_extract(outcome,'$.status')='ok' AND json_extract(outcome,'$.order_id')=? "+
    "AND json_extract(outcome,'$.compare_order_id') IS ?",ctx.id,rid,cutoff,body.order_id,body.compare_order_id??null).first();
  if(!row)return [];
  ctx.last={sections:JSON.parse(row.plan||'[]'),goals:JSON.parse(row.goals||'[]'),revision:row.rev};
  if(!row.frames){
    if(row.conditional)return []; // Older records lack separate, validated arms. Never replay a stale branch.
    // One compatible topic frame from a pre-v1.13 record.
    const keys=[...JSON.parse(row.plan||'[]'),...JSON.parse(row.goals||'[]')];
    return isTopicList(keys)?[{at:row.created,revision:row.rev,keys:rootKeys(keys)}]:[];
  }
  const frames=JSON.parse(row.frames),result=[];
  for(const f of frames.slice(0,threadLimit)){
    if(!Number.isSafeInteger(f.at)||f.at<=cutoff||f.at>ctx.now||!isTopicList(f.keys))break;
    result.push(f);
  }
  return result;
}
function memorySelection(cmd,frames,body,revision,now,lab){
  const {offset,keys:changes,edit}=cmd;
  let frame=frames[offset-1],branch;
  if(offset===0){
    const pref=body.preference;
    if(!pref)clarify('当前浏览器没有可用的偏好，请先勾选核验项并保存。',['查询成交均价','查询剩余冻结']);
    requireThat(Object.keys(pref).sort().join()==='keys,savedAt,v'&&pref.v===1&&isTopicList(pref.keys)&&
      Number.isSafeInteger(pref.savedAt)&&pref.savedAt<=now+300000,'核验偏好格式有误，请重新保存。');
    if(now-pref.savedAt>=30*TTL)clarify('偏好已过期，请重新保存。',['查询成交均价','查手续费']);
    frame={keys:pref.keys};
  }else if(!frame)clarify('该轮不在当前订单的最近四轮内，或已超过五分钟。',['查询成交均价','查询成交股数']);
  let base=frame.keys;
  if(frame.when&&edit!=='only'){
    const {test,yes,no}=frame.when;
    const truth=probeFact('order',test,lab,publicOrder(selectOrder(lab,body.order_id)));
    base=truth?yes:no;
    branch={test,truth,question:body.question,chosen:topicText(base),when:frame.when};
  }
  if(edit==='remove'&&changes.some(k=>!taskOrder(base).includes(k)))
    clarify('要去掉的项目不在原范围内，请直接说明保留哪项。',['只看成交股数','只看成交均价']);
  const roots=edit==='only'?changes:edit==='add'?[...new Set([...base,...changes])]:
    edit==='remove'?base.filter(k=>!changes.includes(k)):base;
  const keys=taskOrder(roots);
  if(!keys.length||edit==='remove'&&changes.some(k=>keys.includes(k)))
    clarify('修改会清空范围或移除计算依据，请明确保留哪一项。',['只看手续费','只看成交均价','只查剩余冻结']);
  const required=keys.filter(k=>sections.includes(k)),goals=keys.filter(k=>objectives.includes(k));
  const inherited=offset>0&&edit!=='only';
  const previous=inherited?base.filter(k=>roots.includes(k)):[];
  const selected={required,goals,previous,direct:roots.filter(k=>!previous.includes(k)),roots,branch};
  return {frames,selected,edit,offset,origin:offset?'recall':'preference',resolved:topicText(roots),inherited,
    revision_changed:inherited&&frame.revision!==revision,previous:[],previousGoals:[]};
}
function saveFocus(ctx,task,plan,goals,revision){
  const c=ctx.context;
  const all=[...plan,...goals];
  const keys=c.selected?.roots??[...new Set([...rootKeys(all),...(task.direct||[]).filter(k=>all.includes(k))])];
  const frame={at:ctx.now,revision,keys};
  if(task.branch?.when&&(!c.selected||c.edit==='keep'))frame.when=task.branch.when;
  if(task.branch?.when&&c.edit==='add'){
    const {test,yes,no}=task.branch.when;
    const union=xs=>[...new Set([...xs,...task.direct])];
    frame.when={test,yes:union(yes),no:union(no)};
  }
  const origin=c.origin??(c.append?'append':c.inherited?'repeat':'direct');
  const frames=[frame,...c.frames.slice(0,threadLimit-1)];
  ctx.sample.memory={origin,depth:frames.length,refreshed:c.revision_changed};
  return {origin,offset:c.offset??(c.inherited?1:0),edit:c.edit??'keep',frames};
}
