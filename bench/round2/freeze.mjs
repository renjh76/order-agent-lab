// Prepare new synthetic questions without sending any ledger, prompt, code, or credentials in the payload.
// Print only checksums and counts until evaluation. The targets are fixed by the manifest.
import assert from 'node:assert/strict';
import {mkdirSync,writeFileSync,appendFileSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const subjects={
 C1:'部分成交以后，可撤销的股数，或已成交的股票是否保留',
 C2:'取消订单时释放的冻结款怎么算，不问股数',
 C3:'反复取消相同委托是否会重复返钱',
 C4:'模拟交易中有没有佣金、手续费或税',
 F1:'限价下单后，实际买入价能否超过指定上限',
 F2:'低价成交时省下的钱何时释放，或成交支出怎么算',
 K1:'初始资产与可用、冻结、累计支出之间的加总关系',
 K2:'逐条核验资金流水和订单汇总的方法，不问余额公式',
};
const out=['提现到账时间','真实银行卡转账收费','真实股票交易所休市时间','税收优惠政策',
  '账户登录问题','预测明天涨跌','派息日期','取消机票退款进度'];
const singles=Object.keys(subjects), pairs=['C1 C2','C3 C4','F1 F2','K1 K2','C2 F2','K2 C4','C1 C3','F2 K1'];
const specs=[
 ['cancel','refund','status fills frozen','撤掉余量时解冻多少钱'],
 ['double','fills','price','分别列出两次成交的实际开销和成交价差'],
 ['full','fees','','有没有佣金和税费'],
 ['waiting','price','status','买入成交时限定的最高价格是多少'],
 ['part','status frozen','fills','还剩多少股待成交，剩余冻结资金是多少'],
 ['double','balance','frozen fills','可用余额、冻结、支出的和是否对应初始资金'],
 ['part','status frozen','fills','延续前一问题','当前订单状态与冻结的金额是多少？'],
 ['cancel','refund fills fees','status','撤单释放、成交支出和税费分别多少'],
 ['waiting','status','frozen','订单状态和待成交股数'],
 ['full','fills','price status','已经成交的实际支出和差额'],
 ['part','fees fills','price','手续费和实际成交支出分别是多少'],
 ['unfilled','refund','frozen status fills','未成交就撤单释放多少钱'],
 ['double','refund fills','status frozen balance','撤单退回的款和低价成交返还的价差各有多少'],
 ['full','price fees','fills','最高买入限价和手续费分别多少'],
 ['part','balance','frozen fills','账户资金是否守恒，金额如何相加'],
 ['waiting','frozen','status price','委托刚提交时冻结多少钱'],
 ['cancel','status','refund fills','委托的状态、实际成交和撤销各多少股'],
 ['full','status frozen','fills','全部成交后订单状态和剩余冻结'],
 ['double','balance','frozen fills','延续前一问题','核对资金是否守恒'],
 ['cancel','price fills','frozen refund','限价和成交价分别是多少、实际支出多少'],
 ['part','status','fills frozen','这笔订单的状态和已经成交的数量'],
 ['double','fees','fills','多笔成交有没有多收手续费'],
 ['unfilled','balance','frozen refund','一股都没成交就撤了，现在账户余额与初始资金是否相符'],
 ['cancel','refund fills','status frozen balance','延续前一问题','订单撤单能退多少钱？']
];
const fixed=['那么现在呢？','再查一次','重新算一下'];
const batches=Array.from({length:4},(_,i)=>singles.map(k=>[k]).concat(pairs.slice(2*i,2*i+2).map(s=>s.split(' ')),[[],[]]));
const provider='deepseek-flash',digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const base='artifacts/round2-gen';
const lock={provider,cap:6,types:batches,specs,subjects,out};
assert.ok(process.argv[2]==='--generate'&&process.argv[3]==='--cap=6'&&process.env.DEEPSEEK_API_KEY);
mkdirSync(base,{recursive:true});
writeFileSync(base+'/lock.json',JSON.stringify(lock),{flag:'wx'});
const seen=new Set();
const norm=q=>q.normalize('NFKC').replace(/[\s\p{P}]/gu,'');
for(const path of ['tools/rag_cases.json','bench/retrieval/holdout.json','cloud/bench/cases.json']){
  for(const row of JSON.parse(readFileSync(path)))seen.add(norm(row.q??row[0]));
}
const stats=[],queries=[],tasks=[];
let follow=0;
for(let i=0;i<6;i++){
  const entries=i<4?batches[i].map((ks,j)=>ks.length?ks.map(k=>subjects[k]).join('，并问'):'只问'+out[2*i+j-10]):specs.slice(12*(i-4),12*(i-3)).map(x=>x[3]);
  const guide='为中文模拟限价买单的查询助手生成恰好12句不同的口语问句，一句对应一项，严格按原顺序。每句12至38字，不提具体数字、身份或公司，不下达任何交易指令。包括且仅包括主题规定的内容。不写答案，不要序号，不复制输入。返回JSON对象，questions字段为12个字符串组成的数组。'+
    ['用直白的新手提问，少用原词。','用客服聊天中的随口短句。','换用近义词，用疑问或担心的语气。','用严谨的测试人员视角发问。','每句包含至少一个相关关键词，如订单、股、钱、限价、成交、费用、冻结、账户等，写法通俗。','每句都提到这笔订单。'][i];
  appendFileSync(base+'/usage.jsonl',JSON.stringify({reserved:i+1})+'\n');
  const r=await fetch('https://api.deepseek.com/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
    headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.DEEPSEEK_API_KEY},
    body:JSON.stringify({model:provider,messages:[{role:'system',content:guide},{role:'user',content:JSON.stringify(entries)}],thinking:{type:'disabled'},temperature:.85,response_format:{type:'json_object'},max_tokens:1350})});
  assert.equal(r.status,200);
  const body=await r.json();
  const usage={input:body.usage.prompt_tokens,hit:body.usage.prompt_cache_hit_tokens??0,output:body.usage.completion_tokens};
  appendFileSync(base+'/usage.jsonl',JSON.stringify(usage)+'\n');stats.push(usage);
  writeFileSync(base+'/batch'+i+'.json',body.choices[0].message.content);
  const qs=JSON.parse(body.choices[0].message.content).questions;
  assert.equal(qs.length,12);
  for(const [j,q0] of qs.entries()){
    assert.ok(typeof q0==='string'&&q0.length<90&&!/sk-|https?:|[<>@]|[0-9]{8}/i.test(q0));
    if(i<4){
      const q=q0;
      queries.push([q,batches[i][j]]);seen.add(norm(q));
    }else{
      const n=(i-4)*12+j,[fixture,need,allow,,prior]=specs[n];
      const q=prior?fixed[follow++]:q0;
      tasks.push({id:'Q'+String(n+1).padStart(2,'0'),fixture,q,need:need.split(' '),allow:allow?allow.split(' '):[],...(prior?{prior}:{})});
    }
  }
  console.log('batch',i+1,qs.length,usage.input,usage.output);
}
assert.equal(new Set(queries.map(x=>norm(x[0]))).size,48);
assert.equal(new Set(tasks.map(x=>norm(x.q))).size,24);
const dataset={created:new Date().toISOString(),provider,stats,queries,tasks};
writeFileSync('bench/round2/sealed.json',JSON.stringify(dataset,null,2)+'\n',{flag:'wx'});
console.log('sealed',digest(dataset),queries.length,tasks.length);
