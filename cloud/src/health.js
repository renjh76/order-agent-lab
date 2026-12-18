// Shared by the Worker, browser and operator CLI. Never return questions, account or order data.
export function agentHealth(events){
  const asks=events.filter(x=>x.op==='ask');
  const rows=asks.filter(x=>x.schema===2);
  const count=(a,fn)=>a.filter(fn).length;
  const pct=(a,q)=>{
    if(!a.length)return null;
    const v=a.slice().sort((x,y)=>x-y);
    return v[Math.ceil(v.length*q)-1];
  };
  const callsOf=x=>x.model_calls??(x.external?[{valid:x.provider==='ok',usage:x.usage}]:[]);
  const attempts=rows.flatMap(callsOf);
  const completed=rows.filter(x=>x.outcome==='completed'||x.outcome==='degraded');
  const blocked=count(rows,x=>['clarify','rejected','conflict'].includes(x.outcome));
  const failed=count(rows,x=>x.outcome==='error');
  const providerOK=count(attempts,x=>x.valid);
  const fallback=count(rows,x=>x.fallback);
  const slowMs=5000;
  const slow=count(rows,x=>x.ms>=slowMs);
  const alerts=[];
  const warn=(code,n)=>{if(n)alerts.push({code,n})};
  const byPath=['rules','deepseek-flash','deepseek-v4-pro','other'].map(path=>{
    const a=rows.filter(x=>(x.route?.selected||'other')===path);
    const calls=a.flatMap(callsOf);
    const known=calls.filter(x=>x.usage);
    return {path,n:a.length,calls:calls.length,valid:count(calls,x=>x.valid),
      approved:count(a,x=>x.approved===true),fallback:count(a,x=>x.fallback),
      p95:pct(a.map(x=>x.ms),.95),nano:known.reduce((total,x)=>total+x.usage.nano,0),
      missing:calls.length-known.length};
  }).filter(x=>x.n);
  const issues={
    processing:failed,provider:attempts.length-providerOK,
    unavailable:count(rows,x=>x.fallback&&!x.external),
    slow,missing:count(attempts,x=>!x.usage)
  };
  for(const [k,v] of Object.entries(issues))warn(k,v);
  const modelMs=rows.flatMap(r=>r.spans.filter(s=>s.name==='provider').map(s=>s.ms)).filter(Number.isFinite);
  return {requests:rows.length,legacy:asks.length-rows.length,slow_ms:slowMs,
    completed:completed.length,approved:count(completed,x=>x.approved===true),
    recovery:{recovered:count(completed,x=>x.recovery?.state==='recovered'),
      stopped:count(rows,x=>x.recovery?.state==='stopped'),
      rebuilt:count(completed,x=>x.recovery?.actions.some(a=>a.action==='recompute')),
      rerouted:count(completed,x=>x.recovery?.actions.some(a=>a.action==='snapshot'))},
    repaired:count(completed,x=>x.rounds>1&&x.approved),adjusted:count(rows,x=>x.adjusted),
    blocked,failed,replayed:count(rows,x=>x.replay),fallback,
    calls:attempts.length,valid:providerOK,unknown:issues.missing,
    tokens:attempts.reduce((s,x)=>s+(x.usage?x.usage.input+x.usage.output:0),0),
    nano:attempts.reduce((s,x)=>s+(x.usage?.nano||0),0),
    p50:pct(rows.map(x=>x.ms),.50),p95:pct(rows.map(x=>x.ms),.95),
    provider_p95:pct(modelMs,.95),paths:byPath,alerts};
}
