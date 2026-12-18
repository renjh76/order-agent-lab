import {coverage} from './coverage.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const get=name=>JSON.parse(readFileSync(new URL(name+'.json',import.meta.url),'utf8'));
const matrix=get('matrix-results'),performanceRun=get('load-results');
const scenarios=get('scenarios'),extra=get('variants');
const tests=[...scenarios.cases.slice(0,16).map(([id,q,target])=>[id,q,target]),...extra];
assert.equal(matrix.sha,createHash('sha256').update(JSON.stringify([scenarios,extra])).digest('hex'));
assert.ok(matrix.mode==='live'&&matrix.rows.length===96&&tests.length===32);
assert.equal(performanceRun.levels.length,12);
const percentile=(arr,q)=>arr.toSorted((a,b)=>a-b)[Math.ceil(arr.length*q)-1];
const sum=(rows,key)=>rows.reduce((a,x)=>a+x[key],0);
const load=[1,8,32,64].map(level=>{
  const rows=performanceRun.levels.filter(x=>x.concurrency===level);
  assert.ok(rows.length===3&&rows.every(x=>x.n===384&&x.p95<=x.p99));
  const median=key=>percentile(rows.map(x=>x[key]),.5);
  return {level,n:sum(rows,'n'),rps:median('rps'),p50:median('p50'),p95:median('p95'),p99:median('p99')};
});
const arms=matrix.configs.map(([name,model,policy])=>{
  const rows=matrix.rows.filter(x=>x.arm===name);
  assert.equal(rows.length,32);
  return {name,model,policy,raw:rows.filter(x=>x.rawOK).length,passed:rows.filter(x=>x.pass).length,
    cash:rows.filter(x=>x.cash&&x.valid).length,p95:percentile(rows.map(x=>x.ms),.95),
    tokens:rows.reduce((s,x)=>s+x.usage.prompt_tokens+x.usage.completion_tokens,0),nano:sum(rows,'nano')};
});
const examples=tests.map(([id,q,target])=>({id,q,target,choices:arms.map(a=>{
  const x=matrix.rows.find(y=>y.arm===a.name&&y.id===id);
  assert.ok(x&&x.http===200);
  return {raw:x.raw,plan:x.plan,correct:x.rawOK,passed:x.pass};
})}));
const collaboration=get('team-results'),tasks=get('team-cases');
assert.equal(collaboration.sha,createHash('sha256').update(JSON.stringify(tasks)).digest('hex'));
assert.ok(collaboration.summary.length===3&&collaboration.rounds===5&&tasks.cases.length===24);
const reliability={sample:get('reliability-results'),protocol:get('reliability-cases'),regression:get('reliability-regression')};
const fingerprint=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
assert.equal(reliability.sample.sha,fingerprint(reliability.protocol));
assert.equal(reliability.regression.source,fingerprint(reliability.sample));
assert.ok(reliability.sample.mode==='live'&&reliability.sample.rows.length===30&&reliability.regression.calls===0);
const routing={cases:get('route-cases'),report:get('route-results')};
assert.equal(routing.report.sha,fingerprint(routing.cases));
assert.ok(routing.report.mode==='live'&&routing.report.samples.length===15&&routing.report.tasks.length===12);
const holdout={deck:get('holdout-deck'),source:get('holdout-questions'),first:get('holdout-results'),replay:get('holdout-regression')};
assert.equal(fingerprint(holdout.deck),holdout.first.deck);
assert.equal(fingerprint(holdout.source),holdout.first.questions);
assert.equal(fingerprint(holdout.first),holdout.replay.source);
assert.equal(holdout.first.tasks.length,32);
assert.equal(holdout.replay.newCalls,0);
const composite={deck:get('composite-deck'),source:get('composite-questions'),old:get('composite-baseline'),
  first:get('composite-results'),replay:get('composite-regression'),current:get('holdout-current').summary};
for(const result of [composite.old,composite.first,composite.replay]){
  assert.equal(result.source,fingerprint(composite.source));
  assert.equal(result.deck,fingerprint(composite.deck));
  assert.deepEqual(result.rows.map(r=>r.id),composite.deck.cards.map(c=>c[0]));
  assert.equal(result.pass,result.rows.filter(r=>r.ok).length);
}
const react={deck:get('react-deck'),report:get('react-results')};
assert.equal(fingerprint(react.deck),react.report.deck);
assert.equal(react.report.mode,'live');
const memory=get('memory-results');
assert.equal(memory.version,'1.13.0');
assert.equal(new Set(memory.rows.map(x=>x.id)).size,memory.rows.length);
const recovery=get('recovery-results');
assert.equal(recovery.version,'1.14.0');
assert.equal(new Set(recovery.rows.map(x=>x.id)).size,recovery.rows.length);
const workflow=get('workflow-results');
assert.equal(workflow.version,'1.15.0');
assert.equal(new Set(workflow.rows.map(x=>x.id)).size,workflow.rows.length);
const queue=get('queue-results');
assert.equal(queue.version,'1.16.0');
assert.equal(new Set(queue.rows.map(x=>x.id)).size,queue.rows.length);
export const publicBench={queue,workflow,recovery,memory,react,composite,holdout,traceDemo:get('trace-demo'),routing,reliability,collaboration:{...collaboration,tasks},coverage,load,arms,examples,runAt:performanceRun.runAt,started:matrix.start,
  rateDate:matrix.rates.asOf,node:performanceRun.node,races:performanceRun.races};
