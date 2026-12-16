// Telemetry is deliberately separate from the order store. No text, bearer IDs or amounts.
const metricLimit=120;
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
  const external=sample.external||0;
  return {op:sample.op,...(sample.route?{route:sample.route}:{}),http:status,ms:Math.max(0,Date.now()-sample.start),
    reason:classifyFailure(status)||sample.failure||'',fallback:!!sample.failure,
    replay:!!sample.replay,external,tools:sample.tools||0,retries:sample.retries||0,
    adjusted:!!sample.adjusted,usage:external?usageSummary(sample.usage,sample.usage?.model||MODEL):null};
}
async function observe(db,sample,status){
  if(!sample.op)return;
  const event=metricEvent(sample,status);
  // A metrics write can fail without turning a committed order into a failed response.
  try{
    await sql(db,'INSERT INTO observations(lab,at,event) VALUES(?,?,?)',
      sample.visitor,sample.start,JSON.stringify(event)).run();
    if(sample.clean)await sql(db,'DELETE FROM observations WHERE seq IN (SELECT seq FROM observations WHERE at<=? LIMIT 200)',sample.start-TTL).run();
  }catch{console.warn('metrics_write_unavailable')}
  if(event.reason)console.info(JSON.stringify({type:'orderlab.event',version:VERSION,...event}));
}
async function readMetrics(ctx){
  const {db,id,now}=ctx;
  const {results}=await sql(db,'SELECT at,event FROM observations WHERE lab=? AND at>? ORDER BY seq DESC LIMIT ?',
    id,now-TTL,metricLimit+1).all();
  const records=results.slice(0,metricLimit).map(r=>({at:r.at,...JSON.parse(r.event)}));
  return json({version:VERSION,now,window_hours:24,limit:metricLimit,truncated:results.length>metricLimit,
    rates_as_of:RATES.asOf,records});
}
async function handleRequest(req,env){
  const sample={start:Date.now()};
  let response;
  try{response=await serve(req,env,sample)}
  catch(e){
    if(e instanceof Problem)response=json({error:e.message,options:e.options},e.status);
    else{
      console.error('orderlab_unavailable',String(e?.message||'').includes('no such table')?'schema':'runtime');
      response=json({error:'服务暂时不可用，请稍后刷新。'},503);
    }
  }
  await observe(env.DB,sample,response.status);
  return response;
}
