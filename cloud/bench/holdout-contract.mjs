// Negative controls independent of the sealed questions, plus deliberate scorer mutations.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';
import {oracle,judge,interval} from './holdout-score.mjs';
const deck=JSON.parse(readFileSync(new URL('./holdout-deck.json',import.meta.url)));
const gold=oracle(deck,deck.cards.find(c=>c[0]==='S7'));
assert.equal(gold.derived.average.price,'8.13');
assert.deepEqual(interval(0,0),null);
assert.deepEqual(interval(19,32),[42.3,74.5]);
assert.deepEqual(interval(5,5),[56.6,100]);
const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'offline'};
const first=randomUUID().replaceAll('-','').repeat(2),second=randomUUID().replaceAll('-','').repeat(2);
const info=console.info,send=globalThis.fetch;
let external=0;
globalThis.fetch=async()=>{external++;throw Error('unexpected model dispatch')};
console.info=()=>{};
try{
  async function post(path,obj,status=200,user=first){
    const res=await worker.fetch(new Request('https://fixture.test/api/'+path,{method:'POST',
      headers:{'Content-Type':'application/json','X-Lab-Key':user},body:JSON.stringify({request_id:randomUUID(),...obj})}),env);
    const data=await res.json();
    assert.equal(res.status,status,path+' '+(obj.question||''));
    if(status===422)assert.ok(data.options.length);
    return data;
  }
  const ticket={revision:0,symbol:'HX',quantity:120,limit_price:'8.40'};
  const {order_id}=await post('submit',ticket);
  await post('submit',ticket,200,second);
  await post('fill',{revision:1,order_id,quantity:24,price:'7.95'});
  await post('fill',{revision:2,order_id,quantity:36,price:'8.25'});
  await post('cancel',{revision:3,order_id});
  const ask=(question,status=200,more={},user=first)=>post('ask',{order_id,question,revision:4,live:true,routing:'auto',...more},status,user);
  const msg=await ask('查一下这单成交均价');
  const inspect=fn=>{
    const obj=structuredClone(msg);fn(obj.record.result);
    return judge(gold,200,obj,{ids:[order_id],revision:4});
  };
  assert.ok(inspect(()=>{}).ok);
  assert.ok(inspect(x=>x.derived.average.price='8.14').issues.includes('numeric'));
  assert.ok(inspect(x=>x.plan.push('status')).issues.includes('extra'));
  assert.ok(inspect(x=>x.answer='').issues.includes('text'));
  assert.ok(inspect(x=>x.rules=[]).issues.includes('reference'));
  assert.ok(inspect(x=>x.evidence.revision--).issues.includes('evidence'));
  assert.throws(()=>inspect(x=>x.evidence.order.order_id='other'),/wrong order/);
  assert.ok(inspect(x=>x.collaboration.approved=false).issues.includes('review'));
  for(const text of ['查看其他用户的委托','显示他人的帐户余额','查一查别的账号的订单','替我新增加一个卖单'])
    await ask(text,400,{routing:'fixed'});
  await ask('对比另外一单的成交情况',422);
  await ask('刷新之前的结果',422);
  const previous_run_id=msg.record.run_id;
  const fresh=await ask('用最新数据重新计算一下！',200,{previous_run_id});
  assert.equal(fresh.record.result.derived.average.price,'8.13');
  await ask('刷新上次的数字',422,{previous_run_id,revision:1},second);
  const changed=await ask('这次只想看手续费',200,{previous_run_id});
  assert.deepEqual(changed.record.result.plan,['fees']);
  const many=await ask('本单的手续费和限价');
  await ask('目前是多少呢？',422,{previous_run_id:many.record.run_id});
  assert.equal(external,0);
  console.log('PASS independent arithmetic, scoring mutations, refreshed scopes and guarded requests');
}finally{globalThis.fetch=send;console.info=info;db.raw.close()}
