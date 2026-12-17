// Only explicit, enumerated local preferences survive a page reload.
const prefLabels={average:'成交均价',fees:'手续费',status:'成交股数',frozen:'剩余冻结',fills:'成交支出',refund:'撤单退款',
  price:'限价',balance:'账户余额',released:'合计释放',allocation:'资金去向'};
const prefLifetime=30*86400000;
let prefStore,expirationTimer,turnTimer;
function memoryNote(c){
  const m=c?.memory;
  if(!m)return c?.inherited?'沿用原话题并重新核验':'';
  const name={direct:'',switch:'已切换话题，仅核对本次问题',repeat:'沿用原话题',append:'在上一问的基础上追加',
    recall:'回看前 '+m.offset+' 轮的提问',preference:'使用本机核验偏好'}[m.origin];
  if(!name)return '';
  return name+({only:' · 仅看指定项',add:' · 临时增加项目',remove:' · 临时排除项目'}[m.edit]||'')+
    (c.revision_changed?' · 已按新的账本重新核验':' · 已重新核验');
}
function readPreference(){
  if(!prefStore)return null;
  try{
    const p=JSON.parse(localStorage.getItem(prefStore));
    if(p?.v===1&&Object.keys(p).sort().join()==='keys,savedAt,v'&&Number.isSafeInteger(p.savedAt)&&
       p.savedAt<=Date.now()+300000&&Date.now()-p.savedAt<prefLifetime&&Array.isArray(p.keys)&&p.keys.length&&
       new Set(p.keys).size===p.keys.length&&p.keys.every(k=>typeof k==='string'&&Object.hasOwn(prefLabels,k)))return p;
  }catch{}
  localStorage.removeItem(prefStore);
  return null;
}
function prefView(msg=''){
  const p=readPreference();
  clearTimeout(expirationTimer);
  const inputs=$('prefList').querySelectorAll('input');
  for(const el of inputs)el.checked=!!p?.keys.includes(el.value);
  $('forgetPref').hidden=!p;$('usePref').disabled=!p;
  if(p)expirationTimer=setTimeout(()=>prefView(),Math.min(2147483647,Math.max(10,p.savedAt+prefLifetime-Date.now()+1)));
  txt('prefState',msg||(p?'已保存 '+p.keys.length+' 项，有效至 '+new Date(p.savedAt+prefLifetime).toLocaleDateString('zh-CN')+'。':'未保存偏好，普通提问不受影响。'));
  showThread(answer);
}
function clearPreference(){
  localStorage.removeItem(prefStore);
  prefView('偏好已清除。');
}
function showThread(record){
  clearTimeout(turnTimer);
  const now=Date.now(),p=readPreference();
  const frames=(record?.result.context?.memory?.frames||[]).filter(x=>x.at+300000>now);
  const box=$('turnList');box.replaceChildren();
  txt('memSummary',frames.length+' / 4 轮 · '+(p?p.keys.length+' 项偏好':'未存偏好'));
  if(!frames.length)box.append(mk('p',chosen?'先提出一个具体问题。':'先提交委托，或运行撤单示例。'));
  else turnTimer=setTimeout(()=>showThread(answer),Math.max(100,frames.at(-1).at+300001-now));
  frames.forEach((frame,i)=>{
    const b=mk('button','');b.type='button';
    const name=['上一问','上上问','前三轮','前四轮'][i];
    b.append(mk('b',name),mk('span',frame.when?'按条件重新判断':frame.keys.map(k=>prefLabels[k]).join('、')),
      mk('small','版本 '+frame.revision));
    b.onclick=()=>choosePrompt('回到'+name);
    box.append(b);
  });
}
function openMemory(){
  $('memBox').open=true;
  if(!chosen){
    $('example').scrollIntoView({block:'center'});
    toast('先运行撤单示例，再选择要记住的核验项。');
  }else $('memBox').scrollIntoView({block:'center'});
}
async function bindMemory(){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('pref.'+session));
  prefStore='ol.pref.'+[...new Uint8Array(digest).slice(0,12)].map(v=>v.toString(16).padStart(2,'0')).join('');
  for(const [key,label] of Object.entries(prefLabels)){
    const el=document.createElement('input');el.type='checkbox';el.value=key;
    const box=document.createElement('label');box.append(el,label);$('prefList').append(box);
  }
  $('prefList').onchange=()=>{
    $('usePref').disabled=true;
    txt('prefState','更改尚未保存。保存后可按偏好填入。');
  };
  $('savePref').onclick=()=>{
    const keys=[...$('prefList').querySelectorAll('input:checked')].map(e=>e.value);
    if(!keys.length){txt('prefState','请至少选择一项，或点击清除偏好。');return}
    try{localStorage.setItem(prefStore,JSON.stringify({v:1,keys,savedAt:Date.now()}));prefView()}
    catch{txt('prefState','浏览器存储不可用，偏好未保存。')}
  };
  $('forgetPref').onclick=clearPreference;
  $('usePref').onclick=()=>{if(readPreference())choosePrompt('按我的偏好核对');else prefView()};
  addEventListener('storage',e=>{if(e.key===prefStore||e.key===null)prefView()});
  prefView();
}
