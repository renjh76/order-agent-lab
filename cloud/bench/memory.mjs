// All fixtures use the built Worker, a synthetic clock and private in-memory databases.
import {randomUUID} from 'node:crypto';
import {strict as assert} from 'node:assert';
import {readFileSync,writeFileSync} from 'node:fs';
import worker from '../dist/server/index.js';
import {localDB} from '../sqlite.mjs';
const owner='a'.repeat(64),other='b'.repeat(64),clock=Date.now,send=globalThis.fetch,info=console.info;
const verifiedRecords=[];
const report={version:'1.13.0',focusSeconds:300,window:4,days:30,rows:[]};
let calls=0,time=1800000000000;
const pref=(keys=['average','fees'])=>({keys,v:1,savedAt:time});
const q='按我的偏好核对',cond='如果有成交，就算成交均价，否则只查当前冻结。';
const empty=['AR',60,'12.00'],fresh=['BR',50,'13.00'];
function check(label,question,output,expected){
  const {code,body}=output;
  const result=body.record?.result,mem=result?.context.memory;
  const [http,origin,topics,phrase,refresh]=expected;
  assert.equal(code,http,label+' '+(body.error||''));
  if(http===200){
    const tasks=result.execution.tasks.map(t=>t.key).sort();
    assert.deepEqual(tasks,topics.split(' ').sort(),label);
    assert.equal(mem.origin,origin,label);
    assert.ok(result.answer.includes(phrase),label+' '+result.answer);
    assert.equal(result.metrics.external_calls,0);
    verifiedRecords.push(body.record);
    assert.equal(result.collaboration.approved,true);
    assert.equal(result.context.revision_changed,!!refresh,label);
    assert.ok(mem.frames.length<=4&&mem.frames.length>0);
    assert.ok(Buffer.byteLength(JSON.stringify(mem))<=2048);
    assert.doesNotMatch(JSON.stringify(mem),/O-000|11\.50|question|symbol|spent|run_id|answer|[一-龥]/);
    for(const frame of mem.frames)assert.ok(time-frame.at<300000);
  }else{
    assert.ok(!result&&body.error);
    if(http===422)assert.ok(body.options?.length);
  }
  report.rows.push({passed:true,id:label.split(' ')[0],case:label.slice(label.indexOf(' ')+1),question,http,origin:mem?.origin??null,
    depth:mem?.frames.length??0,offset:mem?.offset??0,refreshed:!!result?.context.revision_changed,
    tasks:result?.execution.tasks.map(t=>t.key)??[],sample:phrase||body.error});
}
async function scenario(run){
  const db=localDB(),env={DB:db,DEEPSEEK_API_KEY:'stub'};
  const revisions=new Map([[owner,0],[other,0]]);
  async function api(op,input,key=owner){
    time+=10;
    const res=await worker.fetch(new Request('https://fixture.test/api/'+op,{method:input?'POST':'GET',
      headers:{'Content-Type':'application/json','X-Lab-Key':key},
      body:input?JSON.stringify({revision:revisions.get(key),request_id:randomUUID(),...input}):undefined}),env);
    const body=await res.json();
    if(!['ask','state','metrics'].includes(op)){
      assert.equal(res.status,200,body.error);
      revisions.set(key,op==='reset'?0:body.state.revision);
    }
    return {code:res.status,body};
  }
  const submit=async([symbol,quantity,limit_price]=empty,key)=>(
    await api('submit',{symbol,quantity,limit_price},key)).body.order_id;
  const id=await submit();
  let last;
  const ask=async(question,fields={},user=owner)=>{
    const state=async()=>(await api('state',null,user)).body;
    const before=await state();
    const out=await api('ask',{question,order_id:id,previous_run_id:last,live:true,routing:'auto',...fields},user);
    const after=await state();
    for(const k of ['account','ledger','orders','left'])assert.deepEqual(before[k],after[k]);
    if(out.code===200)last=out.body.record.run_id;
    return out;
  };
  const test=async(label,question,expected,fields,user)=>{
    const x=await ask(question,fields,user);
    check(label,question,x,expected);
    return x.body.record;
  };
  const fill=()=>api('fill',{order_id:id,quantity:20,price:'11.50'});
  try{
    await run({api,id,test,ask,submit,fill});
    const metrics=(await api('metrics')).body;
    assert.equal(metrics.agent.calls,0);
    assert.doesNotMatch(JSON.stringify(metrics),/O-000|成交均价|手续费|11\.50|frames|savedAt/);
  }finally{db.raw.close()}
}
try{
  Date.now=()=>time;
  console.info=()=>{};
  globalThis.fetch=()=>{calls++;throw Error('No network allowed')};
  await scenario(async({test,fill})=>{
    await test('T1 首问未成交','查询成交均价',[200,'direct','fills average','暂无成交均价']);
    await test('T2 换题不混入原均价','那手续费呢？',[200,'switch','fees','费用为 0.00']);
    await fill();
    await test('T3 隔一轮回查，按新成交重算','回到上上问',[200,'recall','fills average','11.50 元/股',true]);
    await test('T4 合并追加项','再加上手续费和成交股数',[200,'append','fills average status fees','已成交 20 股']);
    await test('T5 找到第四轮','回到前四轮',[200,'recall','fills average','11.50 元/股',true]);
    await test('T6 超出窗口拒绝猜测','回到前5轮',[422]);
    await test('T7 当前明确问题覆盖旧主题','只查剩余冻结',[200,'direct','frozen','480.00 元']);
  });
  await scenario(async({test,fill})=>{
    await test('B1 条件为假时查冻结',cond,[200,'direct','frozen','720.00 元']);
    await test('B2 插入无关问题','查手续费',[200,'direct','fees','费用为 0.00']);
    await fill();
    const r=await test('B3 重选条件分支','回到上上问',[200,'recall','fills average','11.50 元/股',true]);
    assert.equal(r.result.iteration.condition.value,true);
    await test('B4 重放条件并增加查验项','回到前三轮，再加上成交股数',[200,'recall','fills average status','已成交 20 股',true]);
  });
  await scenario(async({test,fill,submit})=>{
    await fill();
    const preference=pref(),saved={preference,live:true,routing:'react'};
    await test('P1 主动使用本机偏好',q,[200,'preference','fills average fees','11.50 元/股'],saved);
    await test('P2 临时排除手续费',q+'，不看手续费',[200,'preference','fills average','11.50 元/股'],saved);
    await test('P3 单次覆盖偏好',q+'，只看冻结',[200,'preference','frozen','480.00 元'],saved);
    await test('P4 未改写原偏好',q,[200,'preference','fills average fees','费用为 0.00'],saved);
    await test('P5 新问题不自动套用偏好','查询成交股数',[200,'direct','status','已成交 20 股'],{preference});
    const order_id=await submit(fresh);
    await test('P6 换单只复用核验项',q,[200,'preference','fills average fees','暂无成交均价'],{...saved,order_id});
    await test('P7 30 天后失效',q,[422],{preference:{...preference,savedAt:time-30*86400000}});
    await test('P8 未保存时澄清',q,[422]);
    await test('P9 不接收自定义字段',q,[400],{preference:{...preference,text:'anything'}});
    await test('P10 拒绝白名单外的动作',q,[400],{preference:pref(['cancel'])});
    await test('P11 仍然执行原始问题权限检查',q+'，帮我撤单',[400],saved);
  });
  await scenario(async({test,fill})=>{
    await fill();
    await test('C1 费用和均价并列','成交均价和手续费',[200,'direct','average fills fees','11.50 元/股']);
    await test('C2 删除一项，保留依赖','上一问去掉手续费',[200,'recall','average fills','11.50 元/股']);
    await test('C3 不可隐式删除必需依据','上一问去掉成交支出',[422]);
    await test('C4 清空全部内容时澄清','上一问去掉均价',[422]);
    await test('C5 同时增删时澄清','上一问去掉手续费，加上冻结',[422]);
    await test('C6 失败的提问不污染上下文','那现在呢？',[200,'repeat','average fills','11.50 元/股']);
  });
  await scenario(async({api,id,test,submit})=>{
    const a=await test('I1 建立单笔记录','查询剩余冻结',[200,'direct','frozen','720.00 元']);
    await submit(empty,other);
    await test('I2 跨账户同号不可继承','回到上一问',[422],{},other);
    const otherId=await submit(fresh);
    await test('I3 同户换单不可继承','回到上一问',[422],{order_id:otherId});
    await test('I4 单笔不能转成双单记忆','回到上一问',[422],{compare_order_id:otherId});
    await test('I5 建立双单对比','对比两单剩余冻结',[200,'direct','frozen','1370.00'],{compare_order_id:otherId});
    await test('I6 双单顺序反转需澄清','回到上一问',[422],{order_id:otherId,compare_order_id:id});
    await test('I7 双单原范围重算','回到上一问',[200,'recall','frozen','1370.00'],{compare_order_id:otherId});
    await api('reset',{});
    assert.equal(await submit(),id);
    await test('I8 重置后旧记录失效','回到上一问',[422],{previous_run_id:a.run_id});
  });
  await scenario(async({test})=>{
    await test('E1 开始计时','查手续费',[200,'direct','fees','费用为 0.00']);
    time+=240000;
    await test('E2 新话题保留链路','查询剩余冻结',[200,'direct','frozen','720.00']);
    time+=61000;
    await test('E3 旧轮独立过期','回到上上问',[422]);
    await test('E4 较新记录仍然可用','回到上一问',[200,'recall','frozen','720.00']);
    time+=301000;
    await test('E5 整个窗口过期','回到上一问',[422]);
  });
  report.providerCalls=calls;
  assert.equal(calls,0);
  const file=new URL('memory-results.json',import.meta.url);
  if(process.argv[2]==='--write')writeFileSync(file,JSON.stringify(report,null,2)+'\n');
  else assert.deepEqual(report,JSON.parse(readFileSync(file,'utf8')));
  if(process.argv[2]==='--export')writeFileSync(process.argv[3],JSON.stringify(verifiedRecords),{flag:'wx'});
  console.log('PASS',report.rows.length,'memory checks, replies',report.rows.filter(r=>r.http===200).length,'provider calls',calls);
}finally{console.info=info;Date.now=clock;globalThis.fetch=send}
