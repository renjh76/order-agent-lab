// Telemetry is deliberately separate from the order store. No text, bearer IDs or amounts.
const metricLimit=120;
// Server-generated trace IDs are not order IDs, idempotency keys or account identifiers.
// Sequential spans cover accepted ask requests, through response creation (before telemetry IO).
function span(sample,name,state='ok',until=Date.now()){
  if(!sample.spans)return;
  const end=Math.max(sample.edge,until);
  if(sample.stage)sample.spans.push({name:sample.stage,state,ms:end-sample.edge});
  sample.stage=name;
  sample.edge=end;
}
function initTrace(s){
  s.trace_id=crypto.randomUUID();
  s.spans=[];s.edge=s.start;s.stage='input';
}
function finishTrace(s,status,end){
  if(!s.spans)return {};
  const fault=status>=500||status>=400&&['audit','retrieve','ledger','critic','repair','compose'].includes(s.stage);
  const outcome=fault?'error':status===422?'clarify':status===409?'conflict':status>=400?'rejected':
    s.replay?'replay':s.failure?'degraded':'completed';
  const provider=s.external?(s.failure?'failed':s.generated?'ok':'unknown'):'none';
  span(s,null,status<400?'ok':fault?'error':'stopped',end);
  return {schema:2,trace_id:s.trace_id,spans:s.spans,outcome,provider,
    provider_reason:s.failure||null,approved:s.approved??null,rounds:s.rounds||0,
    actual:s.generated?s.route?.selected||MODEL:s.planned?'rules':null};
}
function usageSummary(usage,model){
  const rate=RATES.peakUSDPerMillion[model];
  const input=usage?.input,output=usage?.output;
  if(!rate||![input,output].every(x=>Number.isSafeInteger(x)&&x>=0))return null;
  const hit=Number.isInteger(usage.hit)&&usage.hit>=0&&usage.hit<=input?usage.hit:0;
  return {input,output,hit,nano:Math.round(1000*(hit*rate.hit+(input-hit)*rate.miss+output*rate.out))};
}
function classifyFailure(status){
  return ({400:'invalid',401:'unauthorized',403:'scope',404:'missing',409:'conflict',413:'size',
    422:'clarify',429:'limited'})[status]||(status>=500?'service':status>=400?'rejected':'');
}
function metricEvent(sample,status){
  const external=sample.external||0,end=Math.max(Date.now(),sample.edge||sample.start);
  const trace=finishTrace(sample,status,end);
  return {op:sample.op,...trace,...(sample.queue?{queue:sample.queue}:{}),...(sample.workflow?{workflow:sample.workflow}:{}),...(sample.recovery?{recovery:sample.recovery}:{}),...(sample.memory?{memory:sample.memory}:{}),...(sample.route?{route:sample.route}:{}),http:status,ms:end-sample.start,
    reason:trace.outcome==='error'&&status===409?'verification':classifyFailure(status)||sample.failure||'',fallback:!!sample.failure,
    replay:!!sample.replay,external,tools:sample.tools||0,retries:sample.retries||0,
    adjusted:!!sample.adjusted,...(sample.model_calls?{model_calls:sample.model_calls}:{}),
    usage:external&&(!sample.model_calls||sample.model_calls.some(a=>a.usage))?usageSummary(sample.usage,sample.usage?.model||MODEL):null};
}
async function observe(db,sample,status){
  if(!sample.op)return;
  let event;
  // A metrics write can fail without turning a committed order into a failed response.
  try{
    event=metricEvent(sample,status);
    await sql(db,'INSERT INTO observations(lab,at,event) VALUES(?,?,?)',
      sample.visitor,sample.start,JSON.stringify(event)).run();
    if(sample.clean)await sql(db,'DELETE FROM observations WHERE seq IN (SELECT seq FROM observations WHERE at<=? LIMIT 200)',sample.start-TTL).run();
  }catch{console.warn('metrics_write_unavailable')}
  if(event&&(event.reason||event.op==='ask')){
    // Operators can aggregate these structured records without access to the ledger.
    console.info(JSON.stringify({type:'orderlab.event',version:VERSION,at:sample.start,...event}));
  }
}
async function readMetrics(ctx){
  const {db,id,now}=ctx;
  const {results}=await sql(db,'SELECT at,event FROM observations WHERE lab=? AND at>? ORDER BY seq DESC LIMIT ?',
    id,now-TTL,metricLimit+1).all();
  const records=results.slice(0,metricLimit).map(r=>({at:r.at,...JSON.parse(r.event)}));
  return json({version:VERSION,now,window_hours:24,limit:metricLimit,truncated:results.length>metricLimit,
    rates_as_of:RATES.asOf,agent:agentHealth(records),records});
}
async function handleRequest(req,env,runtime){
  const sample={start:Date.now()};
  let response;
  try{response=await serve(req,env,sample,runtime)}
  catch(e){
    if(e instanceof Problem)response=json({error:e.message,options:e.options},e.status);
    else{
      console.error('orderlab_unavailable',String(e?.message||'').includes('no such table')?'schema':'runtime');
      response=json({error:'服务暂时不可用，请稍后刷新。'},503);
    }
  }
  if(sample.trace_id)response.headers.set('X-OrderLab-Trace',sample.trace_id);
  try{await observe(env.DB,sample,response.status)}catch{console.warn('metrics_unavailable')}
  return response;
}
