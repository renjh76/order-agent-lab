// Paired comparison. Each trial creates its own ledger, never a live model connection.
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {oracle,judge} from './holdout-score.mjs';
import {localDB} from '../sqlite.mjs';
import worker from '../dist/server/index.js';
const path=name=>new URL('composite-'+name+'.json',import.meta.url);
const read=name=>JSON.parse(readFileSync(path(name),'utf8'));
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const deck=read('deck'),source=read('questions'),mode=process.argv[2]||'--check';
assert.equal(hash(deck),'c7546ee39baf8f61a6c446e357db62ee5404043465adbab20fadd824996f03ab');
assert.equal(hash(source),'5fa2955967f7e4ca3deef91964c55ed6f9cc5f2ce11d35099c954662abeaf56f');
assert.ok(['--check','--baseline','--record-regression'].includes(mode));
const cash=v=>(v/100).toFixed(2);
async function trial(card){
  const [id,scope,,,,,previous]=card,db=localDB(),ids={};
  const headers={'X-Lab-Key':randomUUID().replaceAll('-','').repeat(2),'Content-Type':'application/json'};
  let revision=0;
  async function invoke(op,body,inspect=false){
    const r=await worker.fetch(new Request('https://fixture.test/api/'+op,{method:body?'POST':'GET',headers,
      body:body?JSON.stringify({request_id:randomUUID(),revision,...body}):undefined}),{DB:db});
    const data=await r.json();
    if(inspect)return [r.status,data];
    assert.equal(r.status,200,id+' '+op);
    if(body&&op!=='ask')revision++;
    return data;
  }
  try{
    assert.equal((await invoke('ready')).version,mode==='--baseline'?'1.10.0':'1.11.0');
    for(const [k,[symbol,quantity,p,fills,cancel]] of Object.entries(deck.fixtures)){
      const {order_id}=await invoke('submit',{symbol,quantity,limit_price:cash(p)});
      ids[k]=order_id;
      for(const [quantity,v] of fills)await invoke('fill',{order_id,quantity,price:cash(v)});
      if(cancel)await invoke('cancel',{order_id});
    }
    const pair={order_id:ids[scope[0]],compare_order_id:ids[scope[1]],live:false};
    if(previous){
      pair.previous_run_id=(await invoke('ask',{...pair,question:previous})).record.run_id;
      await invoke('fill',{order_id:ids.B,quantity:deck.followFill[0],price:cash(deck.followFill[1])});
    }
    const before=await invoke('state');
    const [status,body]=await invoke('ask',{...pair,question:source.questions[id]},true);
    assert.ok(status<500,id);
    const after=await invoke('state');
    for(const key of ['ledger','orders','account','left'])assert.deepEqual(before[key],after[key]);
    const score=judge(oracle(deck,card),status,body,{revision,ids:[...scope].map(k=>ids[k]),inherit:!!previous});
    assert.ok(!score.issues.some(x=>['numeric','evidence','review'].includes(x)),id+' integrity failure');
    return {id,...score};
  }finally{db.raw.close()}
}
const save=(name,object)=>writeFileSync(path(name),JSON.stringify(object,null,2)+'\n',{flag:'wx'});
const info=console.info,send=globalThis.fetch;
let attempts=0;
try{
  globalThis.fetch=()=>{attempts++;throw Error('offline')};
  console.info=()=>{};
  const rows=[];
  for(const card of deck.cards)rows.push(await trial(card));
  assert.equal(attempts,0);
  const result={deck:hash(deck),source:hash(source),rows,pass:rows.filter(r=>r.ok).length,total:rows.length};
  if(mode==='--baseline')save('baseline',result);
  else{
    const prior=read('baseline');
    assert.equal(hash(prior),'175a82a949aa6b776c42bfe72c1c7fb2f9bf87f1317de516b260800c3e966ff2');
    result.previous=hash(prior);
    result.gained=rows.filter((r,i)=>r.ok&&!prior.rows[i].ok).map(r=>r.id);
    result.lost=rows.filter((r,i)=>!r.ok&&prior.rows[i].ok).map(r=>r.id);
    const first=read('results');
    assert.equal(hash(first),'aa4149641916749096140ef4f8e5dcd1df405d1e6cf0e8eca348a9a056974521');
    assert.equal(first.previous,hash(prior));
    assert.equal(first.source,result.source);
    assert.equal(first.deck,result.deck);
    assert.equal(result.lost.length,0);
    assert.equal(result.pass,deck.cards.length);
    if(mode==='--record-regression')save('regression',result);
    else assert.deepEqual(result,read('regression'));
    console.log('Paired',prior.pass,'->',first.pass,'of',rows.length,'after repairs',result.pass,'no model requests');
  }
}finally{console.info=info;globalThis.fetch=send}
