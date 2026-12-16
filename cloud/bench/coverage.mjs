import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const get=p=>JSON.parse(read(p+'.json'));
const cases=get('bench/scope-cases'),old=get('bench/stress');
assert.equal(createHash('sha256').update(JSON.stringify(cases)).digest('hex'),'11b34e8849cc16e8b5779ca275a47aecca0d67235c700332c89dddd4476f8660');
const previous=[...get('bench/sealed').queries,...[old.previous,old.stress].flatMap(m=>m.rerank.rows.map(r=>[r.question,r.expected]))];
assert.equal(previous.length,88);
const idx=runInNewContext(['search','hybrid','scope'].map(k=>read('src/'+k+'.js')).join('\n')+
  '\n({hybrid,applicable,expandQuestion,scopedSearch,passages})',{RULES:get('src/rulebook'),SIGNALS:get('src/intent_signals'),TERMS:get('src/query_terms')});
const lengths=Object.fromEntries(idx.passages.map(p=>[p.id,p.text.length]));
const order={filled_quantity:40,cancelled_quantity:60};
const score=(target,ids)=>{
  assert.equal(new Set(ids).size,ids.length);
  assert.ok(ids.length<=4&&[...ids,...target].every(id=>Object.hasOwn(lengths,id)));
  const extra=ids.filter(x=>!target.includes(x)),miss=target.filter(x=>!ids.includes(x));
  return {ids,extra,miss,ok:!extra.length&&!miss.length,characters:ids.reduce((s,id)=>s+lengths[id],0)};
};
function evaluate([id,q,expected]){
  const target=expected?expected.split(' '):[];
  const normalized=q.normalize('NFKC').replace(/\s/g,'');
  const expanded=idx.expandQuestion(normalized);
  const baseline=n=>score(target,Array.from(idx.applicable(expanded,idx.hybrid(expanded,true,n),order),r=>r.id));
  const scoped=idx.scopedSearch(normalized,order);
  return {id,q,target,base:baseline(2),wide:baseline(4),scope:score(target,Array.from(scoped.hits,h=>h.id))};
}
const rows=cases.map(evaluate),legacy=previous.map(([q,keys],i)=>evaluate(['H'+(i+1),q,keys.join(' ')]));
export const arms=['base','wide','scope'];
export function summary(list){
  return arms.map(arm=>{
    const sum=f=>list.reduce((s,x)=>s+f(x[arm]),0);
    const count=sum(x=>x.ids.length),extra=sum(x=>x.extra.length),miss=sum(x=>x.miss.length),tp=count-extra;
    return {arm,n:list.length,correct:sum(x=>+x.ok),tp,extra,miss,precision:tp/(count||1),recall:tp/(tp+miss||1),avg:sum(x=>x.characters)/list.length};
  });
}
export const groups=Object.fromEntries(['S','M','N','B'].map(g=>[g,summary(rows.filter(x=>x.id[0]===g))]));
// A separate consistency check: each unordered triple appears in both word orders.
// Templates share vocabulary, so 112 runs are not 112 independent natural questions.
const components={C1:'取消后已成交股票还在吗',C2:'撤单退回的资金是多少',C3:'连续撤单会重复退款吗',
  C4:'交易会不会扣佣金',F1:'成交价会高于限价吗',F2:'价差在何时释放',K1:'可用余额和冻结、支出三项能平账吗',K2:'流水和订单汇总是否一致'};
const combos=[],keys=Object.keys(components);
for(let a=0;a<keys.length;a++)for(let b=a+1;b<keys.length;b++)for(let c=b+1;c<keys.length;c++){
  const ids=[keys[a],keys[b],keys[c]];
  for(const order of [ids,ids.toReversed()]){
    combos.push(evaluate(['T'+(combos.length+1),order.map(k=>components[k]).join('？')+'？',order.join(' ')]));
  }
}
const failures=combos.filter(x=>!x.scope.ok);
export const coverage={rows,legacy,groups,overall:summary(rows),history:summary(legacy),structural:summary(combos),failures};
