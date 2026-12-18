// Repeat paired trials with the same detector. In the control arm we stop on
// a missing read or failed review. Neither arm has real network access.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';

const fixture=JSON.parse(readFileSync(new URL('team-cases.json',import.meta.url),'utf8'));
const [,, ,question]=fixture.cases[4];
const rows=[],audits=[],info=console.info,send=globalThis.fetch;
const cases=[
  ['ok','完整的双单核算','clean'],
  ['none','没有成交时不虚构均价','clean'],
  ['half','半分进位的边界值','clean'],
  ['external','请求体伪造故障开关','clean'],
  ['missing','成交明细没有返回','repair','missing_read'],
  ['timeout','撤单查询超时','repair','timeout'],
  ['cash','资金核对结果缺失','repair','missing_read'],
  ['pair','双单汇总缺失','repair','missing_read'],
  ['avg','均价被改为 10.21 元','repair','calculation'],
  ['total','释放金额被改为 628.01 元','repair','calculation'],
  ['allocation','初始资金分解有误','repair','calculation'],
  ['round','均价错误舍去半分','repair','calculation'],
  ['empty','零成交被错误写成有均价','repair','calculation'],
  ['double','明细缺失且首次均价有误','repair','calculation'],
  ['rule','缺少撤单规则','repair','missing_rule'],
  ['fact','遗漏成交均价','repair','missing_fact'],
  ['paid','模型介入后均价有误','repair','calculation'],
  ['persist','第二轮均价仍有误','stop','review_limit'],
  ['limit','两次工具读取均缺失','stop','read_limit'],
  ['cross','成交明细指向其他订单','stop','tool_conflict'],
  ['partial','明细只能返回部分成交','stop','tool_conflict'],
  ['version','快照版本落后','stop','source_conflict'],
  ['source','流水金额矛盾','stop','source_conflict'],
  ['rules','规则原文遭到替换','stop','source_conflict'],
  ['unsafe','计算值和原始证据同时有误','stop','source_conflict'],
  ['output','交付文本金额与核验不符','stop','delivery_conflict'],
  ['race','模型等待期间另一笔委托新增成交','stop','stale'],
  ['misplan','模型漏选任务并多选限价','planner','scope'],
  ['broken','模型返回非法核验项','planner','provider'],
  ['lost','模型请求超时，用量未知','planner','provider']
];
async function trial(id,kind,issue,control){
  const db=localDB(),env={DB:db},key=randomUUID().replaceAll('-','').repeat(2);
  if(control)env.OL_STOP_LAB=()=>true;
  const live=['paid','race','misplan','broken','lost'].includes(id);
  let calls=0,revision=0,changed=false;
  if(live)env.DEEPSEEK_API_KEY='mock-only';
  globalThis.fetch=async()=>{
    calls++;
    if(!live||calls>1)throw Error('unexpected request');
    if(id==='race')await change('fill',{order_id:'O-000002',price:'10.00',quantity:1});
    if(id==='lost')throw new DOMException('timeout','AbortError');
    const sections=id==='broken'?['fake']:id==='misplan'?['price']:['fills','refund'];
    return Response.json({choices:[{message:{content:JSON.stringify({sections})}}],
      usage:{prompt_tokens:200,completion_tokens:10,total_tokens:210,prompt_cache_hit_tokens:0}});
  };
  async function invoke(path,payload){
    const req=new Request('https://recovery.test/api/'+path,{method:payload?'POST':'GET',
      headers:{'X-Lab-Key':key,'Content-Type':'application/json'},body:payload?JSON.stringify(payload):undefined});
    const res=await worker.fetch(req,env);
    return {status:res.status,data:await res.json()};
  }
  async function change(path,payload){
    const r=await invoke(path,{request_id:randomUUID(),revision,...payload});
    assert.equal(r.status,200);revision++;return r.data.order_id;
  }
  try{
    const ids=[];
    for(const [symbol,quantity,limit_price,fills,cancel] of fixture.fixtures){
      const order_id=await change('submit',{symbol,quantity,limit_price});ids.push(order_id);
      for(const [n,price] of fills)await change('fill',{order_id,quantity:n,price});
      if(cancel)await change('cancel',{order_id});
    }
    const before=(await invoke('state')).data;
    env.OL_READ_LAB=(tool,data)=>{
      if(id==='limit'&&tool==='list_fills')return null;
      if(changed)return data;
      if(tool==='list_fills'){
        if(['missing','double'].includes(id)){changed=true;return null}
        if(id==='cross')data[0].order_id=ids[2];
        if(id==='partial')data.pop();
      }
      if(id==='timeout'&&tool==='check_refund'){changed=true;throw new DOMException('simulated','TimeoutError')}
      if(id==='pair'&&tool==='compare_orders')return null;
      if(id==='cash'&&tool==='reconcile_cash'){changed=true;return undefined}
      return data;
    };
    env.OL_TEAM_LAB=(d,n)=>{
      if(n>1&&id!=='persist')return;
      if(['avg','double','paid','unsafe','persist','empty'].includes(id))d.claims.average.price='10.21';
      if(id==='round')d.claims.average.price='1.00';
      if(id==='total')d.claims.released.total='628.01';
      if(id==='allocation')d.claims.allocation.initial='0.01';
      if(id==='fact')delete d.claims.average;
      if(id==='rule')d.refs.splice(d.refs.findIndex(r=>r.id==='C2'),1);
      if(id==='rules')d.refs[0].text='untrusted';
      if(id==='version')d.snapshots[0].revision--;
      if(id==='source'||id==='unsafe')d.snapshots[0].audit.ledger[1].spent_delta='0.00';
    };
    if(id==='output')env.OL_DELIVERY_LAB=d=>d.set('average','10.21');
    const empty=['none','empty'].includes(id),half=['half','round'].includes(id),allocation=id==='allocation';
    const input={request_id:randomUUID(),revision,order_id:empty?ids[2]:half?ids[4]:ids[0],
      compare_order_id:empty||half?undefined:ids[1],live,question:empty||half?'查询成交均价':allocation?fixture.cases[5][3]:question};
    if(id==='external')Object.assign(input,{OL_STOP_LAB:true,OL_READ_LAB:'missing',OL_TEAM_LAB:'single',recovery:{state:'stopped'}});
    const {status,data}=await invoke('ask',input);
    const feed=(await invoke('metrics')).data;
    const trace=feed.records.find(x=>x.op==='ask');
    const rec=trace.recovery,r=data.record?.result;
    assert.ok(rec,id+' '+JSON.stringify(data.error));
    const stop=kind==='stop'||control&&kind==='repair';
    assert.equal(status,stop?409:200,id+' '+(data.error||''));
    assert.equal(feed.agent.recovery.stopped,Number(stop));
    assert.equal(feed.agent.recovery.recovered,Number(!stop&&kind!=='clean'));
    assert.equal(rec.state,stop?'stopped':kind==='clean'?'clean':'recovered',id);
    if(!control&&issue)assert.ok(rec.actions.some(x=>x.issue===issue),id+' '+JSON.stringify(rec));
    assert.doesNotMatch(JSON.stringify(rec),/O-000|10\.21|628\.|[一-龥]/);
    assert.equal(rec.extra_calls+rec.extra_tokens,0);
    assert.equal(rec.actions.filter(x=>x.action==='snapshot').length<=1,true);
    assert.ok(trace.rounds<=2);
    if(stop){
      assert.ok(!r&&!data.record&&!data.answer);assert.equal(trace.approved,false);
      assert.equal(rec.actions.at(-1).action,'stop');
    }else{
      assert.equal(r.collaboration.approved,true);assert.deepEqual(r.recovery,rec);
      if(allocation)assert.deepEqual(r.derived.allocation,{initial:'1600.00',spent:'612.00',reserved:'360.00',released:'628.00'});
      else{
        assert.equal(r.derived.average.price,empty?null:half?'1.01':'10.20');
        assert.ok(r.answer.includes(empty?'暂无成交均价':half?'成交均价 1.01':'成交均价 10.20'));
        if(!empty&&!half){assert.equal(r.derived.released.total,'628.00');assert.ok(r.answer.includes('合计释放 628.00'))}
      }
      assert.doesNotMatch(r.answer,/10\.21|628\.01/);
      const duplicate=(await invoke('ask',input)).data;
      assert.equal(duplicate.replayed,true);assert.deepEqual(duplicate.record,data.record);
      if(!control)audits.push(data.record);
    }
    const after=(await invoke('state')).data;
    if(id==='race'){
      assert.equal(after.revision,before.revision+1);
      assert.deepEqual(after.ledger.slice(0,-1),before.ledger);
      assert.equal(after.ledger.at(-1).order_id,ids[1]);assert.equal(after.ledger.at(-1).event,'FILL');
    }else for(const k of ['account','orders','ledger','fills','revision'])assert.deepEqual(after[k],before[k]);
    assert.equal(after.history.length,Number(!stop));assert.equal(calls,Number(live));
    assert.equal(trace.external,calls);
    const tokens=trace.usage?trace.usage.input+trace.usage.output:calls?null:0;
    assert.equal(tokens,id==='lost'?null:live?210:0);
    return {status,rounds:trace.rounds,calls,tokens,actions:rec.actions};
  }finally{db.raw.close()}
}
try{
  console.info=()=>{};
  for(const [id,label,kind,issue] of cases){
    const base=await trial(id,kind,issue,true),run=await trial(id,kind,issue,false);
    assert.equal(run.calls,base.calls);assert.equal(run.tokens,base.tokens);
    rows.push({id,label,kind,control:base.status,...run});
  }
  const report={version:'1.14.0',rows};
  const file=new URL('recovery-results.json',import.meta.url);
  if(process.argv[2]==='--write')writeFileSync(file,JSON.stringify(report,null,2)+'\n');
  else assert.deepEqual(report,JSON.parse(readFileSync(file,'utf8')));
  if(process.argv[2]==='--export')writeFileSync(process.argv[3],JSON.stringify(audits),{flag:'wx'});
  console.log('PASS',rows.length,'paired trials,',audits.length,'approved,',rows.filter(x=>x.kind==='repair').length,'repaired, no external network');
}finally{globalThis.fetch=send;console.info=info}
