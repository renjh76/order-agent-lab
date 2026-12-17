// Build the Worker in cloud/ first. This verifier runs in a separate process with no network.
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import worker from '../cloud/dist/server/index.js';
import {localDB} from '../cloud/sqlite.mjs';

const keys=['status','fills','refund','fees','price','frozen','balance','average','released','allocation'];
const states=[['SUBMITTED',0,false],['FILLED_PART',40,false],['FILLED_ALL',100,false],
  ['CANCELLED_PART',40,true],['CANCELLED_ALL',0,true]];
const end=2**keys.length,perAccount=20;
let calls=0;
console.info=()=>{};
globalThis.fetch=()=>{calls++;throw Error('offline only')};

// Independent of the worker's task compiler, including transitive prerequisites.
function expected(subset){
  const need=new Set(subset);
  if(need.has('allocation')){need.add('frozen');need.add('released')}
  if(need.has('released')){need.add('fills');need.add('refund')}
  if(need.has('average'))need.add('fills');
  return [...need].sort();
}

async function batch(state,quantity,cancel,start){
  const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'stub'};
  const headers={'X-Lab-Key':randomUUID().replaceAll('-','').repeat(2),'Content-Type':'application/json'};
  let revision=0;
  async function call(op,data){
    const response=await worker.fetch(new Request('https://fixture.test/api/'+op,{method:'POST',headers,
      body:JSON.stringify({...data,revision,request_id:randomUUID()})}),env);
    const value=await response.json();
    assert.equal(response.status,200,state+' '+op+' '+JSON.stringify(data.preference?.keys)+' '+(value.error||''));
    if(op!=='ask')revision++;
    return value;
  }
  try{
    const {order_id}=await call('submit',{symbol:'ABC',quantity:100,limit_price:'10.00'});
    if(quantity)await call('fill',{order_id,price:'9.80',quantity});
    if(cancel)await call('cancel',{order_id});
    for(let mask=start;mask<Math.min(start+perAccount,end);mask++){
      const subset=keys.filter((_,i)=>mask&(1<<i));
      const {record}=await call('ask',{order_id,question:'按我的偏好核对',live:true,routing:'react',
        preference:{v:1,keys:subset,savedAt:Date.now()}});
      const r=record.result;
      assert.equal(r.evidence.order.status,state);
      assert.equal(r.context.memory.origin,'preference');
      assert.equal(r.collaboration.approved,true);
      assert.equal(r.metrics.external_calls,0);
      assert.deepEqual(r.execution.tasks.map(x=>x.key).sort(),expected(subset),state+' mask '+mask);
      if(subset.includes('average'))assert.equal(r.derived.average.price,quantity?'9.80':null);
      if(subset.includes('allocation'))assert.equal(r.derived.allocation.reserved,cancel?'0.00':((100-quantity)*10).toFixed(2));
    }
  }finally{db.raw.close()}
}

for(const [state,qty,cancel] of states){
  for(let i=1;i<end;i+=perAccount)await batch(state,qty,cancel,i);
  assert.equal(calls,0);
  console.log('PASS',state,end-1,'preference combinations, no model calls');
}
console.log('PASS',states.length*(end-1),'total combinations');
