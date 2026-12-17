function compositePanel(){
  const {deck,source,old,first,replay,current}=BENCH.composite;
  const names={fills:'成交支出与价差',status:'股数与状态',fees:'费用',frozen:'冻结',price:'限价',refund:'撤单退回',
    balance:'账户守恒',average:'成交均价',allocation:'资金去向',released:'合计释放',clarify:'先澄清',reject:'拒绝'};
  const describe=keys=>keys.map(k=>names[k]||k).join('、');
  const observed=x=>x.action==='answer'?describe([...x.plan,...x.goals]):names[x.action]||'无法处理';
  const tasks=deck.cards.map(([id,,,items,goals,,previous],i)=>({
    id,old:old.rows[i],first:first.rows[i],last:replay.rows[i],previous,
    expected:describe([items,goals].filter(Boolean).join(' ').split(' ')),q:source.questions[id]
  }));
  const pct=x=>(100*x.pass/x.total).toFixed(1)+'%';
  const groups=[['P','并列提问'],['D','派生计算'],['N','排除指令'],['T','追加追问'],['CX','边界处理']];
  const score=(rows,key)=>rows.filter(r=>r[key].ok).length+' / '+rows.length;
  const breakdown=groups.map(([prefix,name])=>{
    const rows=tasks.filter(x=>prefix.includes(x.id[0]));
    return '<div class="batchRow"><span>'+name+'</span><span>'+score(rows,'old')+'</span><b>'+score(rows,'first')+'</b><span>'+score(rows,'last')+'</span></div>';
  }).join('');
  write('composite','<section class="card"><div class="line"><h2>复合问题能答全吗？</h2><small>同题对照 · 规则规划 · 24 道合成题</small></div>'+
    '<div id="comboStats" class="numbers4">'+cards([['旧版通过',score(tasks,'old')],['新版首测',score(tasks,'first')],['修复后回放',score(tasks,'last')],['原通过题退化',first.lost.length+' 题']])+'</div>'+
    '<p>在首次使用的 24 道题上，严格通过率从 '+pct(old)+' 提升到 '+pct(first)+'。首测中有两题多答了已排除的内容。修复后用原题回放，单独计分。</p></section>'+
    '<div class="split"><section class="card"><h2>各类问题通过数</h2><div class="batchRow sub"><span>题型</span><span>旧版</span><span>首测</span><span>回放</span></div>'+breakdown+'</section>'+
    '<section class="card"><h2>怎样判断答全了？</h2><p>以“先算成交均价，再核对资金去向”为例，两个任务共用一份成交明细。系统核对价差和退款，算出合计释放金额后，才能拆解初始冻结款。</p>'+
    '<p>少答、多答、金额或引用不符，任意一项都会判失败。上一批 32 道旧题在当前版本回归通过 '+current.auto.pass+' 道，单独计分。</p>'+
    '<a href="/#compound">去工作台试一次</a></section></div>'+
    '<section class="card"><div class="line"><h2>逐题对照</h2><div id="comboFilters" role="group" aria-label="筛选复合问题"></div></div>'+
    '<p id="comboCount" role="status"></p><div id="comboCases"></div></section>'+
    '<p class="foot">题目由独立模型会话按开发者给定的意图改写。两个版本的答题过程均未调用模型。结果仅对应本次合成题，不代表线上准确率。<a href="#holdout">查看上一批评测</a></p>');
  const filters=[['首测失误',x=>!x.first.ok],['新增通过',x=>!x.old.ok&&x.first.ok],['全部',()=>true]];
  function choose(i){
    const rows=tasks.filter(filters[i][1]);
    [...$('comboFilters').children].forEach((button,j)=>button.setAttribute('aria-pressed',String(j===i)));
    $('comboCount').textContent='共 '+rows.length+' 题，展开查看核验范围。';
    write('comboCases',rows.map((x,j)=>{
      const difference=x.first.extra?.length?'首测多答了'+describe(x.first.extra):x.first.ok?'首测通过':'首测未过';
      const line=(title,item)=>'<p><strong>'+title+'</strong>'+esc(observed(item))+' <span class="'+(item.ok?'match':'warn')+'">'+(item.ok?'通过':'未过')+'</span></p>';
      return '<details class="case" '+(j===0?'open':'')+'><summary><b>'+esc(x.id)+'</b>'+esc(x.q)+'</summary>'+
        (x.previous?'<p>上一问　'+esc(x.previous)+'，之后追加一笔模拟成交。</p>':'')+
        '<p><strong>预期</strong>'+esc(x.expected)+'</p>'+line('旧版',x.old)+line('首测',x.first)+line('回放',x.last)+
        (!x.first.ok?'<p class="warn">'+esc(difference)+'。核对时注意“'+(x.id==='N2'?'不算手续费':'只问')+'”对范围的限定。</p>':'')+'</details>';
    }).join(''));
  }
  filters.forEach(([title],i)=>{
    const b=document.createElement('button');b.type='button';b.textContent=title;b.onclick=()=>choose(i);
    $('comboFilters').append(b);
  });
  choose(0);
}
