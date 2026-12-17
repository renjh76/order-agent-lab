import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
const send=globalThis.fetch,info=console.info;
const probe={action:'probe',test:'filled',source:'order'},ledger={...probe,source:'ledger'};
const finish=(...items)=>({action:'finish',items});
const q='如果有成交，就算成交均价，否则只查当前冻结。';
let script=[],prompts=[];
globalThis.fetch=async(url,req)=>{
  prompts.push(JSON.parse(JSON.parse(req.body).messages[1].content));
  const a=script.shift();
  if(a==='timeout')throw new DOMException('offline','TimeoutError');
  if(a===503)return new Response(null,{status:503});
  const usage=a==='missing'?undefined:{prompt_tokens:a==='huge'?3795:180,completion_tokens:12,prompt_cache_hit_tokens:2};
  return Response.json({choices:[{message:{content:JSON.stringify(a)}}],usage});
};
async function isolated(fn){
  const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'fake'};
  const headers={'X-Lab-Key':randomUUID().replaceAll('-','').repeat(2),'Content-Type':'application/json'};
  async function api(path,data,code=200){
    const res=await worker.fetch(new Request('https://fixture.test/api/'+path,{method:data?'POST':'GET',headers,
      body:data?JSON.stringify({request_id:randomUUID(),...data}):undefined}),env);
    const body=await res.json();
    assert.equal(res.status,code,JSON.stringify([path,data?.question,res.status,body.error]));
    return body;
  }
  const order={revision:0,quantity:60,limit_price:'12.00',symbol:'XYZ'};
  const {order_id}=await api('submit',order);
  prompts=[];script=[];
  const ask=(data={},code)=>api('ask',{order_id,revision:1,question:q,live:true,routing:'react',...data},code);
  const fill=()=>api('fill',{order_id,revision:1,price:'11.50',quantity:20});
  try{await fn({env,api,order,order_id,ask,fill})}finally{db.raw.close()}
}
console.info=()=>{};
try{
  await isolated(async({ask,api,fill,order})=>{
    const old=(await ask({live:false})).record;
    assert.deepEqual(old.result.plan,['frozen']);
    assert.equal(old.result.iteration.condition.value,false);
    await fill();
    const fresh=(await ask({question:'那现在呢？',revision:2,previous_run_id:old.run_id,live:false})).record.result;
    assert.equal(fresh.iteration.condition.value,true);
    assert.equal(fresh.derived.average.price,'11.50');
    assert.equal(fresh.context.revision_changed,true);
    await ask({revision:2,question:'成交支出和手续费',routing:'hybrid'});
    for(const question of ['如果有成交，就算成交均价，否则帮我撤单。','如果有成交，就看他人账户，否则查冻结。','如果有成交，就看冻结，否则查O-000002的支出。'])
      await ask({revision:2,question},400);
    for(const question of ['如果有成交，就算均价','如果已撤单，就看退款，否则如果有成交就看均价，否则查冻结。','如果有成交，就看冻结，否则不知道。'])
      await ask({revision:2,question},422);
    const other=await api('submit',{...order,revision:2});
    await ask({revision:3,compare_order_id:other.order_id},422);
    assert.equal(prompts.length,0);
  });
  await isolated(async({env,ask,fill,api,order_id})=>{
    await fill();
    const before=await api('state');
    env.OL_PROBE_LAB=()=>true;
    script=[probe,ledger,finish('average')];
    const ticket={request_id:randomUUID(),revision:2,question:q.replace('均价','均价'+order_id)};
    const x=await ask(ticket),r=x.record.result;
    assert.equal(r.iteration.stop,'complete');
    assert.equal(r.derived.average.price,'11.50');
    assert.equal(r.metrics.external_calls,3);
    assert.equal(x.state.left,2);
    assert.deepEqual(before.ledger,x.state.ledger);
    assert.deepEqual(prompts.map(x=>x.observations.map(y=>y.value)),[[],['unavailable'],['unavailable',true]]);
    assert.doesNotMatch(JSON.stringify(prompts),/XYZ|O-000|11\.50|ledger_id|order_id/);
    assert.equal((await ask(ticket)).replayed,true);
    const m=await api('metrics');
    assert.equal(m.agent.calls,3);assert.equal(m.agent.valid,3);assert.equal(m.agent.tokens,576);
    assert.doesNotMatch(JSON.stringify(m),/XYZ|O-000|11\.50|如果有成交/);
    assert.equal(prompts.length,3);
  });
  await isolated(async({ask,api})=>{
    script=Array.from({length:4},()=>finish('status')).concat(probe);
    for(let i=0;i<4;i++)await ask({question:'查订单状态'});
    const x=await ask(),r=x.record.result;
    assert.equal(x.state.left,0);assert.equal(r.routing.fallback,'quota');
    assert.equal(r.metrics.external_calls,1);assert.deepEqual(r.plan,['frozen']);
    assert.equal((await ask()).record.result.metrics.external_calls,0);
    assert.equal((await api('metrics')).agent.calls,5);
    assert.equal(prompts.length,5);
  });
  for(const [actions,code] of [
    [[ledger],'invalid_step'],[[finish('frozen')],'invalid_step'],[[probe,probe],'invalid_step'],
    [[{...probe,test:'held'}],'invalid_step'],[[{...probe,args:{}}],'evidence'],[[probe,finish('sell')],'evidence'],
    [[probe,'missing'],'usage_unknown'],[['huge'],'token_limit'],[['timeout'],'timeout'],[[503],'provider_503_provider']
  ])await isolated(async({ask,api})=>{
    const n=actions.length;script=actions;
    const x=await ask(),r=x.record.result;
    assert.equal(r.routing.fallback,code);assert.equal(prompts.length,n);
    assert.equal(r.mode,'rules');assert.deepEqual(r.plan,['frozen']);assert.equal(x.state.left,5-n);
    if(code==='usage_unknown'){
      const {agent}=await api('metrics');
      assert.equal(agent.tokens,192);assert.equal(agent.unknown,1);assert.equal(agent.valid,1);
      assert.equal(r.usage.incomplete,true);
    }
  });
  await isolated(async({ask,api,fill,order_id})=>{
    await fill();
    await api('cancel',{revision:2,order_id});
    script=[finish('refund','fills','balance')];
    const r=(await ask({routing:'hybrid',revision:3,question:'如果已撤单，就查撤单退款，否则看待成交股数。'})).record.result;
    assert.deepEqual(r.plan,['refund']);assert.equal(r.iteration.turns.at(-1).adjusted,true);
    assert.equal(prompts.length,1);assert.equal(prompts[0].observations[0].value,true);
  });
  console.log('PASS condition refresh, scope, denial, recovery, privacy, per-step credits, metering, fallback and repair');
}finally{globalThis.fetch=send;console.info=info}
