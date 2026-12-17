// Optional, paid, one-shot construction. Does not import the planner or any evaluation output.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const deck=JSON.parse(readFileSync('bench/composite-deck.json','utf8'));
const rate=JSON.parse(readFileSync('src/rates.json','utf8')).peakUSDPerMillion['deepseek-v4-pro'];
const payload={model:'deepseek-v4-pro',thinking:{type:'disabled'},temperature:0.8,max_tokens:1950,
  response_format:{type:'json_object'},stream:false,messages:[
    {role:'system',content:'你是模拟订单软件的中文用户。针对每条意图写一条自然的中文提问或要求。每条完全保留原意，不能新增话题、假设、数字或搭配答案。不要逐字照抄意图。适当口语化但不要强行使用俚语。不要报出意图编号，涉及指代必须保持指代。每条不超过55个汉字。只输出 JSON 对象，键为给定的意图编号，值为该问题字符串。'},
    {role:'user',content:JSON.stringify(Object.fromEntries(deck.cards.map(([id,,intent])=>[id,intent])))}
  ]};
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const prompt=hash(payload);
if(process.argv[2]!=='--generate'){
  const sealed=JSON.parse(readFileSync('bench/composite-questions.json','utf8'));
  assert.equal(prompt,sealed.prompt);
  assert.deepEqual(Object.keys(sealed.questions).sort(),deck.cards.map(x=>x[0]).sort());
  assert.equal(new Set(Object.values(sealed.questions)).size,24);
  console.log('Author prompt and 24 question IDs verified offline');
}else{
  const tag=process.argv[3];assert.match(tag||'',/^[a-z0-9-]{1,24}$/);
  assert.ok(process.argv.length===4&&process.env.DEEPSEEK_API_KEY?.trim().startsWith('sk-'));
  const dir='artifacts/author-'+tag;
  const body=JSON.stringify(payload);
  assert.ok((Buffer.byteLength(body)+256)*rate.miss+payload.max_tokens*rate.out<20000);
  mkdirSync(dir,{recursive:true});
  writeFileSync(dir+'/started.json',JSON.stringify({prompt,started:new Date().toISOString()}),{flag:'wx'});
  const res=await fetch('https://api.deepseek.com/chat/completions',{method:'POST',body,
    redirect:'manual',signal:AbortSignal.timeout(90000),headers:{'Content-Type':'application/json',
    'User-Agent':'OrderLab/1.10',Authorization:'Bearer '+process.env.DEEPSEEK_API_KEY.trim()}});
  if(!res.ok)throw Error('author HTTP '+res.status);
  const result=await res.json(),u=result.usage;
  const {prompt_tokens:input,completion_tokens:output,prompt_cache_hit_tokens:hit}=u;
  assert.ok([input,output,hit].every(x=>Number.isSafeInteger(x)&&x>=0)&&hit<=input);
  const nano=Math.round(1000*(hit*rate.hit+(input-hit)*rate.miss+output*rate.out));
  const questions=JSON.parse(result.choices[0].message.content);
  const item={prompt,at:new Date().toISOString(),model:payload.model,usage:{input,output,hit,nano},questions};
  writeFileSync(dir+'/questions.json',JSON.stringify(item,null,2)+'\n',{flag:'wx'});
  console.log('Author responses',Object.keys(questions).length,'tokens',input+output,'nano-USD',nano);
}
