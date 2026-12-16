// Node-only parity tests. Evaluate local source in isolation, never execute fixture text.
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const get=p=>JSON.parse(read(p+'.json'));
const db=get('bench/blind'),other=get('bench/stress'),paired=get('bench/paired'),sealed=get('bench/sealed');
assert.equal(createHash('sha256').update(JSON.stringify(sealed)).digest('hex'),db.sealed);
assert.equal(paired.sealed,db.sealed);
const rank=runInNewContext(['search','hybrid'].map(x=>read('src/'+x+'.js')).join('\n')+
  '\n({retrieve,hybrid,expandQuestion})',{RULES:get("src/rulebook"),SIGNALS:get("src/intent_signals"),TERMS:get("src/query_terms")});
const challenge=[];
for(const [set,methods] of Object.entries({blind:db.methods,...other})){
  for(const [i,row] of methods.rerank.rows.entries()){
    if(set==='blind')assert.deepEqual([row.question,row.expected],sealed.queries[i]);
    const q=row.question;
    for(const [k,rows] of Object.entries({tfidf:rank.retrieve(q),mix:rank.hybrid(q,false),rerank:rank.hybrid(q)})){
      assert.deepEqual(Array.from(rows,r=>r.id),methods[k].rows[i].predicted,k+' / '+q);
    }
    if(set==='stress'){
      const expanded=rank.expandQuestion(q);
      const after=expanded?Array.from(rank.hybrid(expanded),h=>h.id):[];
      const ok=after.slice().sort().join()===row.expected.slice().sort().join();
      challenge.push({...row,after,ok});
    }
  }
}
if(process.argv[2]==='--record')writeFileSync(new URL('recheck.json',import.meta.url),JSON.stringify(challenge,null,2)+'\n');
else assert.deepEqual(challenge,get('bench/recheck'));
console.log('Parity: 88 x 3 retrieval checks. Post-hoc',challenge.filter(x=>x.ok).length,'/',challenge.length);
