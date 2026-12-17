function holdoutPanel(){
  const {first,replay,deck,source}=BENCH.holdout;
  const groups={S:'单项',M:'复合',T:'追问',C:'澄清',X:'拒绝'};
  const words={status:'成交股数与状态',fills:'成交支出与价差',frozen:'冻结',price:'限价',fees:'费用',
    refund:'退款',balance:'账户守恒',average:'均价',released:'合计释放',allocation:'资金分解',
    clarify:'澄清',reject:'拒绝',error:'错误',answer:'回答'};
  const issue={action:'处理方式有误',would_call:'有外发风险，已由测试器拦截',missing:'漏项',extra:'多答',text:'关键文本缺失',
    reference:'缺少规则引用',fallback:'模型降级',numeric:'数值不符',review:'复核失败',evidence:'证据不符',context:'未继承最新上下文'};
  const pct=x=>(100*x.pass/x.n).toFixed(1)+'%';
  const names=keys=>keys.map(k=>words[k]||k).join('、');
  const actual=r=>r.action==='answer'?names([...r.plan,...r.goals]):words[r.action];
  const label=r=>'<span class="'+(r.ok?'match':'warn')+'">'+(r.ok?'通过':'未过')+'</span>';
  const reason=r=>[...r.issues.map(k=>issue[k]),r.reason,r.missing?.length?'少了'+names(r.missing):'',
    r.missingRefs?.length?'缺 '+r.missingRefs.join('、'):''].filter(Boolean).join(' · ');
  const change=(a,b)=>a.ok===b.ok?(b.ok?'两次通过':'仍未通过'):(b.ok?'已修复':'退化');
  const stat=first.summary,now=replay.summary;
  const fixed=first.tasks.filter((a,i)=>!a.auto.ok&&replay.tasks[i].auto.ok).length;
  const base=stat.auto;
  const breakdown=Object.entries(groups).map(([id,name])=>{
    const a=stat.groups[id],b=now.groups[id];
    return '<div class="holdRow"><strong>'+name+'</strong><div class="holdBars">'+
      [a,b].map((x,i)=>'<div><i><b style="width:'+pct(x)+'"></b></i><span>'+(i?'回放':'首测')+' '+x.pass+'/'+x.n+'</span></div>').join('')+
      '</div></div>';
  }).join('');
  const calls=first.bill.calls;
  const {eligible,identical,allCorrect}=first.stability;
  write('holdout','<section class="card"><div class="line"><h2>换一种问法，助手还答得对吗？</h2><small>32 条合成问题 · 按需 Flash</small></div>'+
    '<div class="numbers4" id="generalStats">'+cards([['首次严格通过',base.pass+' / '+base.n],['首测通过率',pct(base)],['修复后回放',now.auto.pass+' / '+now.auto.n],['仍未通过',now.failed.length+' 题']])+'</div>'+
    '<p>首测先封存题目，再运行 v1.9。v1.10 修复了 '+fixed+' 道题涉及的问题，同题回放没有新增模型请求。回放结果不能用来估计下一批新问题的表现。</p></section>'+
    '<div class="split"><section class="card"><h2>按任务对比</h2>'+breakdown+'</section>'+
    '<section class="card"><h2>首测对照</h2>'+['rules','fixed','auto'].map((k,i)=>'<div class="holdArm"><strong>'+['纯规则','固定 Flash','按需 Flash'][i]+'</strong><b>'+stat[k].pass+' / 32</b><small>模型调用 '+stat[k].calls+' 次</small></div>').join('')+
    '<p>按需 Flash 比纯规则多通过 '+stat.gained.length+' 题，退化 '+stat.lost.length+' 题。首测 95% Wilson 区间为 '+base.interval.join('% 至 ')+'%。</p><small>问题按类型选取，区间仅描述小样本的不确定性。</small></section></div>'+
    '<section class="card"><div class="line"><h2>逐题复盘</h2><div class="holdControls"><select aria-label="评测题型" id="caseKind">'+
    '<option value="">所有题型</option>'+Object.entries(groups).map(([key,title])=>'<option value="'+key+'">'+title+'</option>').join('')+'</select>'+
    '<select aria-label="评测结果" id="caseOutcome"><option value="all">全部结果</option><option value="failed">首测未过</option><option value="repaired">已修复</option><option value="open" selected>仍未通过</option><option value="repeat">每题三次</option></select></div></div>'+
    '<p id="caseCount" role="status"></p><div id="holdCases"></div></section>'+
    '<section class="card"><h2>重复稳定性</h2><p>事先指定的 '+eligible+' 道题均采样 3 次。'+identical+' 道的模型原始步骤连顺序都相同，'+allCorrect+' 道的最终回答三次均严格通过。重复返回一致，仍可能答错。</p>'+
    '<p>Flash 首轮实际请求 '+stat.fixed.calls+' 次，复测 '+(calls-stat.fixed.calls)+' 次。入口提前结束或测试器拦截时不发送，按需策略复用相同输入的采样。生成题目另用 1 次 Pro。所有查询均基于本地模拟订单。</p></section>'+
    '<p class="foot">独立模型会话按开发者设计的意图改写提问，未使用访客数据。首测与回放共用同一批题目，查看和导出免费。<a href="https://github.com/renjh76/order-agent-lab/blob/main/docs/Holdout-v1.10.md">查看实验方法与局限</a></p>');
  function update(){
    const g=$('caseKind').value,mode=$('caseOutcome').value;
    const rows=deck.cards.filter(([id],i)=>{
      const a=first.tasks[i].auto,b=replay.tasks[i].auto;
      return id.startsWith(g)&&(mode==='all'||(mode==='failed'?!a.ok:mode==='repaired'?!a.ok&&b.ok:mode==='open'?!b.ok:deck.repeat.includes(id)));
    });
    $('caseCount').textContent=rows.length?'共 '+rows.length+' 题，展开查看预期与实际结果。':'没有符合条件的问题。';
    write('holdCases',rows.map(([id,scope,,plan,goals,refs,previous],i)=>{
      const a=first.tasks.find(t=>t.id===id),b=replay.tasks.find(t=>t.id===id),x=a.auto,y=b.auto;
      const expected=names([plan,goals].filter(Boolean).join(' ').split(' '));
      const samples=first.samples.filter(t=>t.key.split('-')[0]===id);
      return '<details class="case" '+(!i?'open':'')+'><summary><b class="'+(y.ok?'match':'warn')+'">'+change(x,y)+'</b>'+
        esc(id+'　'+source.questions[id])+'</summary>'+
        (previous?'<p>上一问　'+esc(previous)+' 随后追加成交 25 股，每股 10.80 元。</p>':'')+
        '<p>预期　'+esc(expected)+(refs?' · '+esc(refs):'')+'</p>'+
        '<p>首测　'+label(x)+' '+esc(actual(x))+(reason(x)?'<br>'+esc(reason(x)):'')+'</p>'+
        '<p>回放　'+label(y)+' '+esc(actual(y))+(reason(y)?'<br>'+esc(reason(y)):'')+'</p>'+
        (y.absent?.length?'<p class="warn">仍缺少的内容　'+esc(y.absent.join(' · '))+'</p>':'')+
        '<p>首测对照　纯规则 '+label(a.rules)+' · 固定 Flash 策略 '+label(a.fixed)+'</p>'+
        (samples.length?'<small>固定 Flash 原始规划　'+samples.map(s=>esc(names(s.raw))).join(' ／ ')+'</small>':'')+'</details>';
    }).join(''));
  }
  $('caseKind').onchange=update;$('caseOutcome').onchange=update;update();
}
