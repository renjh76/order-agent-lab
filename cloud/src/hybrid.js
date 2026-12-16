// Search all eight public rule fragments. Keep this CPU-only path aligned with orderlab/hybrid.py.
const excludeDomain=new RegExp(TERMS.exclude);
const aliases=TERMS.aliases.map(([pattern,value,scope])=>[new RegExp(pattern),value,scope&&new RegExp(scope)]);
function expandQuestion(question){
  const compact=question.replace(/\s+/g,'');
  if(excludeDomain.test(compact))return '';
  return [question,...aliases.filter(([p,value,scope])=>p.test(compact)&&(!scope||scope.test(compact))&&
    !(value==='成交价差释放'&&features.find(([k])=>k==='F2')[1].test(compact))).map(([,value])=>value)].join(' ');
}
const outsideRule = new RegExp(SIGNALS.exclude);
const features = Object.entries(SIGNALS.rules).map(([id,list])=>[id,new RegExp(list.join('|'))]);
function hybrid(question,rerank=true,limit=2,independentRefund=false){
  const compact=question.replace(/\s+/g,'');
  if(outsideRule.test(compact))return [];
  const q=normalize(counts(question));
  const match=new Set(features.filter(([,pattern])=>pattern.test(compact)).map(([id])=>id));
  const repeated=match.has('C3')&&!/多少(钱|元)|退多少|怎么算|按什么|原始|全额|只退/.test(compact);
  const cut=SIGNALS.thresholds[rerank?'rerank':'mix'];
  return passages.map(({id,terms},i)=>{
    let cosine=0;
    for(const [term,w] of q)cosine+=w*(index[i].get(term)||0);
    const longest=Math.max(0,...terms.split(' ').filter(t=>compact.includes(t)).map(t=>t.length));
    let score=.60*cosine+.22*Math.min(1,longest/3);
    if(rerank){
      if(id==='C2'&&repeated&&!independentRefund)score=0;
      else if(match.has(id))score+=.51;
      else if(match.size)score*=.5;
    }
    return {id,score:Math.min(1,+score.toFixed(8)),signal:match.has(id)};
  }).filter(x=>x.score>=cut).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,limit);
}
