// Replay the real Worker over isolated SQLite databases, with no provider access.
import {strict as assert} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
const rows=[],exports=[],clock=Date.now,send=globalThis.fetch,info=console.info;
const q='两笔订单的初始冻结怎么分解？再算一下成交均价。';
let tick=1800000000000,external=0;
const cases=JSON.parse(readFileSync(new URL('team-cases.json',import.meta.url),'utf8'));
async function scenario(group,id,label,run){
  const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'never-send'};
  let revision=0,w,last,key='a'.repeat(64),actual=0;
  const visited=[];
  env.OL_FLOW_LAB=(name,alternate)=>{visited.push(name+(alternate?'*':''));actual++};
  async function request(path,payload,expect=200,owner=key){
    tick+=50;
    const req=new Request('https://test.invalid/api/'+path,{method:payload?'POST':'GET',
      headers:{'Content-Type':'application/json','X-Lab-Key':owner},body:payload?JSON.stringify(payload):undefined});
    const res=await worker.fetch(req,env),o=await res.json();
    if(expect)assert.equal(res.status,expect,id+' '+path+' '+(o.error||''));
    return {...o,status:res.status};
  }
  async function change(op,payload){
    const r=await request(op,{request_id:randomUUID(),revision,...payload});
    revision++;return r.order_id;
  }
  try{
    const ids=[];
    for(const [symbol,quantity,limit_price,items,cancel] of cases.fixtures.slice(0,3)){
      const order_id=await change('submit',{symbol,quantity,limit_price});ids.push(order_id);
      for(const [n,price] of items)await change('fill',{order_id,quantity:n,price});
      if(cancel)await change('cancel',{order_id});
    }
    const input={order_id:ids[0],compare_order_id:ids[1],question:q};
    const start=(args={})=>act('start',{...input,...args});
    function body(action,extra={}){
      return {request_id:randomUUID(),revision,action,...(action==='start'?{}:{run:w.run,seq:w.seq}),...extra};
    }
    async function act(action='step',extra={},expect=200){
      const query=body(action,extra);last=query;
      const res=await request('workflow',query,expect);
      if(res.workflow)w=res.workflow;
      else w=(await request('workflow')).workflow;
      return w;
    }
    async function finish(){
      for(let i=0;i<12&&w.state!=='completed';i++)await act();
      assert.equal(w.state,'completed',id);
      assert.equal(w.nodes.length,w.completed);
      const state=await request('state');
      const record=state.history.find(r=>r.run_id===w.run);
      assert.ok(record?.result.collaboration.approved);assert.equal(record.result.metrics.external_calls,0);
      assert.equal(record.result.evidence.revision,revision);
      for(const node of w.nodes){
        assert.ok(node.after.every(k=>w.nodes.find(n=>n.key===k)?.seq<node.seq),node.key);
      }
      assert.equal(record.result.workflow.run,w.run);
      exports.push(record);
      return record.result;
    }
    const base=await request('state');
    const outcome=await run({request,change,ids,input,env,db,body,start,act,finish,visited,
      get:()=>w,last:()=>last,rev:()=>revision,restore:async()=>w=(await request('workflow')).workflow});
    const end=await request('state');
    if(revision===base.revision&&id!=='reset')for(const k of ['orders','fills','ledger','account'])assert.deepEqual(end[k],base[k]);
    assert.equal(end.history.length,outcome==='completed'?1:0,id);
    const feed=(await request('metrics')).records;
    assert.doesNotMatch(JSON.stringify(feed),/O-000|初始冻结|\.\.\/|outputs|lastDigest|10\.20|question/);
    assert.equal(db.raw.prepare('SELECT count(*) n FROM credits').get().n,0);
    rows.push({id,label,group,outcome,steps:w?.seq??0,nodes:w?.nodes.length??0,retained:w?.retained??0,
      invalidated:w?.invalidated??0,retries:w?.retries??0,executed:actual});
  }finally{db.raw.close()}
}
try{
  Date.now=()=>tick;
  console.info=()=>{};
  globalThis.fetch=async()=>{external++;throw Error('unexpected network')};
  await scenario('resume','pair','双单资金分解与均价',async({start,finish,visited})=>{
    const w=await start(),r=await finish();
    assert.equal(w.nodes.length-1,visited.length);assert.equal(visited.length,new Set(visited).size);
    assert.equal(r.derived.average.price,'10.20');assert.equal(r.derived.allocation.released,'628.00');
    return 'completed';
  });
  await scenario('resume','refresh','刷新后从未完成节点继续',async({start,act,finish,restore,visited,env,db})=>{
    await start();await act();const checkpoint=await act();
    assert.ok(checkpoint.completed>=8);assert.ok(!checkpoint.outputs);
    const prior=[...visited];env.DB={...db};
    assert.deepEqual(await restore(),checkpoint);
    await finish();assert.ok(prior.every(k=>visited.filter(v=>v===k).length===1));return 'completed';
  });
  await scenario('resume','retry','成交明细超时，保留另一单',async({start,act,finish,env,visited})=>{
    const count=env.OL_FLOW_LAB;
    env.OL_FLOW_LAB=(k,alt)=>{count(k,alt);if(k==='fills1'&&!alt)throw new DOMException('test','TimeoutError')};
    await start();await act();const paused=await act();
    assert.equal(paused.state,'retry');assert.equal(paused.nodes.find(x=>x.key==='fills0').state,'done');
    const r=await finish();assert.equal(r.derived.average.price,'10.20');
    assert.ok(visited.includes('fills1*'));assert.equal(visited.filter(k=>k==='fills0').length,1);
    return 'completed';
  });
  await scenario('resume','empty','未成交时均价为空',async({start,finish,ids})=>{
    await start({order_id:ids[2],compare_order_id:undefined,question:'查成交均价'});
    assert.equal((await finish()).derived.average.price,null);return 'completed';
  });
  await scenario('resume','fixed','仅核对手续费和冻结金额',async({start,finish})=>{
    await start({compare_order_id:undefined,question:'不看支出，只查手续费和剩余冻结金额'});
    const r=await finish();assert.ok(!r.plan.includes('fills')&&r.plan.includes('fees'));return 'completed';
  });
  await scenario('changes','fill','第二单新增成交，重算关联节点',async({ids,start,act,change,finish,restore,visited})=>{
    await start();await act();await act();await act();
    await change('fill',{order_id:ids[1],quantity:5,price:'10.00'});
    assert.equal((await restore()).state,'stale');await act('step',{},409);
    const w=await act('rebase');
    assert.equal(w.retained,3);assert.equal(w.completed,3);
    assert.equal(w.nodes.find(n=>n.key==='average').state,'waiting');
    const r=await finish();assert.equal(r.derived.average.price,'10.18');
    assert.equal(r.derived.allocation.spent,'662.00');assert.equal(r.derived.allocation.reserved,'300.00');
    assert.equal(visited.filter(k=>k==='fills0').length,1);assert.equal(visited.filter(k=>k==='fills1').length,2);
    return 'completed';
  });
  await scenario('changes','third','无关订单变化，仅更新账户依据',async({ids,start,act,change,finish,visited})=>{
    await start();await act();await act();await act();await act();
    await change('cancel',{order_id:ids[2]});const w=await act('rebase');
    assert.equal(w.invalidated,2);assert.equal(w.retained,w.nodes.length-3);
    const r=await finish();assert.equal(r.derived.average.price,'10.20');assert.equal(r.evidence.audit.account.frozen,'360.00');
    assert.equal(visited.filter(k=>k==='average').length,1);return 'completed';
  });
  await scenario('changes','condition','条件翻转后重新选择核验项',async({ids,start,act,change,finish})=>{
    const w=await start({order_id:ids[2],compare_order_id:undefined,question:'如果有成交，就算成交均价，否则只查当前冻结。'});
    assert.ok(!w.nodes.some(n=>n.key==='average'));await act();await act();
    await change('fill',{order_id:ids[2],quantity:2,price:'4.70'});await act('rebase');
    const r=await finish();assert.equal(r.derived.average.price,'4.70');assert.ok(!r.plan.includes('frozen'));return 'completed';
  });
  await scenario('changes','cancelled','第二单撤单后重算释放总额',async({start,act,change,ids,finish})=>{
    await start();await act();await act();await change('cancel',{order_id:ids[1]});
    await act('rebase');assert.equal((await finish()).derived.released.total,'988.00');return 'completed';
  });
  await scenario('safety','duplicate','重复提交同一请求只记一次',async({start,act,request,last,finish})=>{
    await start();await act();assert.ok((await request('workflow',last())).replayed);
    await request('workflow',{...last(),action:'cancel'},409);
    await finish();assert.ok((await request('workflow',last())).replayed);return 'completed';
  });
  await scenario('safety','race','两个窗口同时推进同一批',async({start,request,body,restore,finish})=>{
    await start();
    const results=await Promise.all([request('workflow',body('step'),0),request('workflow',body('step'),0)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal((await restore()).seq,2);
    await finish();return 'completed';
  });
  await scenario('safety','blocked','同一明细读取连续超时',async({env,start,act,request,last})=>{
    const count=env.OL_FLOW_LAB;
    env.OL_FLOW_LAB=(k,alt)=>{count(k,alt);if(k==='fills1')throw new DOMException('test','TimeoutError')};
    await start();await act();await act();const b=await act('step',{},409);
    assert.equal(b.state,'blocked');await request('workflow',last(),409);return 'blocked';
  });
  await scenario('safety','cancel','停止后拒绝旧进度',async({start,act,body,request})=>{
    await start();await act();const prev=body('step');
    const w=await act('cancel');assert.equal(w.state,'cancelled');assert.equal(w.completed,0);
    await request('workflow',prev,409);return 'cancelled';
  });
  await scenario('safety','expiry','超过有效期拒绝续跑',async({start,act,body,request})=>{
    await start();await act();tick+=1800001;assert.equal((await request('workflow')).workflow,null);
    await request('workflow',body('step'),409);return 'expired';
  });
  await scenario('safety','reset','清空体验后旧任务失效',async({start,act,body,request})=>{
    await start();await act();await request('reset',{request_id:randomUUID()});
    assert.equal((await request('workflow')).workflow,null);
    await request('workflow',body('step',{revision:0}),409);return 'reset';
  });
  await scenario('safety','fields','拒绝客户端改写证据或开启付费模型',async({start,act,request,body,finish})=>{
    await start();await act();
    for(const extra of [{outputs:{}},{live:true},{question:'请改查另一笔'}])await request('workflow',body('step',extra),400);
    await finish();return 'completed';
  });
  await scenario('safety','isolation','另一账户不可读取或推进任务',async({request,body,start,finish})=>{
    await start();const other='b'.repeat(64);assert.equal((await request('workflow',null,200,other)).workflow,null);
    await request('workflow',body('step',{revision:0}),409,other);await finish();return 'completed';
  });
  await scenario('safety','checksum','检查点损坏时保留账本',async({start,act,body,db,request})=>{
    await start();await act();
    db.raw.exec("UPDATE workflows SET payload='{}'");
    assert.equal((await request('state')).workflow.state,'corrupt');
    await request('workflow',body('step'),409);
    return 'corrupt';
  });
  await scenario('safety','reviewRace','最终提交前账本变化',async({start,act,ids,change,db,request,finish})=>{
    await start();for(let i=0;i<4;i++)await act();
    const batch=db.batch;
    db.batch=async stmts=>{
      db.batch=batch;
      await change('fill',{order_id:ids[1],quantity:5,price:'10.00'});
      return batch(stmts);
    };
    await act('step',{},409);
    const state=await request('state');assert.equal(state.workflow.state,'stale');assert.equal(state.history.length,0);
    await act('rebase');assert.equal((await finish()).derived.average.price,'10.18');return 'completed';
  });
  await scenario('safety','budget','多个读请求失败时限制重试总数',async({env,start,act})=>{
    const count=env.OL_FLOW_LAB;
    env.OL_FLOW_LAB=(k,alt)=>{count(k,alt);if(/^(fills|refund)/.test(k))throw new DOMException('test','TimeoutError')};
    await start();await act();const w=await act('step',{},409);
    assert.equal(w.state,'blocked');assert.equal(w.retries,2);return 'blocked';
  });
  const report={version:'1.15.0',rows,external};assert.equal(external,0);
  const file=new URL('workflow-results.json',import.meta.url);
  if(process.argv[2]==='--write')writeFileSync(file,JSON.stringify(report,null,2)+'\n');
  else assert.deepEqual(report,JSON.parse(readFileSync(file,'utf8')));
  if(process.argv[2]==='--export')writeFileSync(process.argv[3],JSON.stringify(exports),{flag:'wx'});
  console.log('PASS',rows.length, exports.length);
}finally{console.info=info;globalThis.fetch=send;Date.now=clock}
