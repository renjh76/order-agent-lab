// Codes deliberately exclude question text, timestamps, visitor IDs and account details.
// c = cancellation alone, t = total returned, f = fill notional at limit, u = unsure.
const options=['c','t','f','u'];
const reasons=['未填写','都清楚了','成交价差','撤单金额','到账时间'];
const optionText={c:'答对',t:'把两次退回相加',f:'选了成交部分原冻结额',u:'不确定'};
function receiptCode(state){
  const {id,first,answers,feedback,repeat}=state;
  return ['OL1',id,first+answers.join('')+feedback+Number(repeat)].join('-');
}
function parseTrial(code) {
  const m=/^OL1-([a-f0-9]{16})-([01])([ctfu])([ctfu])([0-4])([01])$/.exec(code);
  if(!m)return null;
  return {id:m[1],first:Number(m[2]),answers:[m[3],m[4]],feedback:Number(m[5]),repeat:m[6]==='1'};
}
function summarize(raw){
  const trials=new Map(), conflicts=new Set();
  let invalid=0,duplicates=0;
  for(const row of raw.split(/\r?\n/)){
    const code=row.trim();
    if(!code)continue;
    const trial=parseTrial(code);
    if(!trial){invalid++;continue}
    const previous=trials.get(trial.id);
    if(previous){
      if(code===receiptCode(previous))duplicates++;
      else conflicts.add(trial.id);
    }else trials.set(trial.id,trial);
  }
  const unique=[...trials.values()].filter(t=>!conflicts.has(t.id));
  const valid=unique.filter(t=>!t.repeat);
  const n=valid.length;
  const count=pred=>valid.filter(pred).length;
  const pre=count(t=>t.answers[0]==='c'), post=count(t=>t.answers[1]==='c');
  const gained=count(t=>t.answers[0]!=='c'&&t.answers[1]==='c');
  const lost=count(t=>t.answers[0]==='c'&&t.answers[1]!=='c');
  const rows=[
    ['首题答对',pre,n],['换题答对',post,n],['首题未答对，换题答对',gained,n-pre],
    ['首题答对，换题未答对',lost,pre],
    ...options.slice(1).map(o=>['换题 · '+optionText[o],count(t=>t.answers[1]===o),n]),
    ...reasons.map((reason,i)=>['反馈 · '+reason,count(t=>t.feedback===i),n]),
    ...[0,1].map(i=>['换题答对 · '+(i?'80 股在先':'100 股在先'),count(t=>t.first===i&&t.answers[1]==='c'),count(t=>t.first===i)])
  ];
  return {n,rows,invalid,duplicates,conflicts:conflicts.size,repeats:unique.length-n};
}
