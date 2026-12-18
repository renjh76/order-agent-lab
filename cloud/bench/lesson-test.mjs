import {readFile} from 'node:fs/promises';
import {strict as assert} from 'node:assert';
import {examples,lessonCase} from './lesson.mjs';
const core=await readFile(new URL('../src/learn-core.js',import.meta.url),'utf8');
const {parseTrial,receiptCode,summarize}=await import('data:text/javascript;base64,'+
  Buffer.from(core+'\nexport {parseTrial,receiptCode,summarize}').toString('base64'));
assert.deepEqual(examples.map(c=>[c.original,c.paid,c.diff,c.refund]),
  [[100000,39200,800,60000],[160000,58500,1500,100000]]);
assert.throws(()=>lessonCase(80,'20.00',30,'21.50'));
const a='OL1-abcdef0123456789-0tc20',b='OL1-0123456789abcdef-1cu10';
assert.equal(receiptCode(parseTrial(a)),a);
assert.equal(summarize('').n,0);
assert.equal(summarize(a+'\n'+a.replace('tc','fc')).conflicts,1);
assert.equal(summarize(a+'\n'+a.replace('tc','fc')).n,0);
assert.equal(summarize(a).rows[3][2],0);
const mixed=summarize([a,b,'',a,'<script>',b.replace('0123','7654').replace('10','11')].join('\r\n'));
assert.deepEqual([mixed.n,mixed.invalid,mixed.duplicates,mixed.repeats],[2,1,1,1]);
assert.deepEqual(mixed.rows.slice(0,4).map(r=>r.slice(1)),[[1,2],[1,2],[1,1],[1,1]]);
for(const first of [0,1])for(const x of 'ctfu')for(const y of 'ctfu')for(let feedback=0;feedback<5;feedback++){
  const state={id:'ff00001122334455',first,answers:[x,y],feedback,repeat:false};
  const code=receiptCode(state);
  assert.deepEqual(parseTrial(code),state);
  const {rows}=summarize(code);
  assert.equal(rows[2][1],Number(x!=='c'&&y==='c'));
  assert.equal(rows[3][1],Number(x==='c'&&y!=='c'));
  assert.equal(rows[7+feedback][1],1);
}
console.log('Lesson tests passed: 2 audited cases, 160 answer combinations, validation, duplicate, conflict and retry handling');
