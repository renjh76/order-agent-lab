// Read Order Lab events from stdin. Output aggregate counts only, even for untrusted input.
import {createInterface} from 'node:readline';
import {agentHealth} from '../src/health.js';
const gate=process.argv.includes('--check'),seen=new Set(),rows=[];
let skipped=0,duplicates=0;
const integer=x=>Number.isSafeInteger(x)&&x>=0;
for await(const line of createInterface({input:process.stdin})){
  try{
    const x=JSON.parse(line);
    if(x.type!=='orderlab.event'||x.op!=='ask'||x.schema!==2||
       !/^[0-9a-f-]{36}$/.test(x.trace_id)||!integer(x.at)||!integer(x.ms)||
       !Array.isArray(x.spans)||x.spans.some(s=>!integer(s.ms))||
       ![0,1,2,3].includes(x.external)||
       ((x.external>1||x.model_calls!==undefined)&&(!Array.isArray(x.model_calls)||x.model_calls.length!==x.external||
         x.model_calls.some(a=>typeof a.valid!=='boolean'||(a.usage!==null&&![a.usage.nano,a.usage.input,a.usage.output].every(integer)))))||!['completed','degraded','replay','rejected','conflict','clarify','error'].includes(x.outcome)||
       (x.route&&!['rules','deepseek-flash','deepseek-v4-pro'].includes(x.route.selected))||
       (x.usage&&![x.usage.nano,x.usage.input,x.usage.output].every(integer))){skipped++;continue}
    if(seen.has(x.trace_id)){duplicates++;continue}
    if(rows.length>=10000){console.error('Read at most 10000 unique traces per batch');process.exit(2)}
    seen.add(x.trace_id);rows.push(x);
  }catch{skipped++}
}
const summary=agentHealth(rows);
console.log(JSON.stringify({skipped,duplicates,summary},null,2));
if(gate)process.exitCode=rows.length?(summary.alerts.length?1:0):2;
