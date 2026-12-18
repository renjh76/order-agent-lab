import {readFile,writeFile,mkdir,copyFile,rm} from 'node:fs/promises';
import {publicBench} from './bench/operations.mjs';
import {scenarios} from './bench/scenarios.mjs';
import {comparison} from './bench/comparison.mjs';
import {reportHtml} from './bench/report.mjs';
import {examples} from './bench/lesson.mjs';
const read=p=>readFile(p,'utf8');
await mkdir('dist/server',{recursive:true});
await mkdir('dist/.openai',{recursive:true});
const config=JSON.parse(await read('.openai/hosting.json').catch(()=> '{"d1":"DB"}'));
if(config.static || config.d1!=='DB') throw Error('Worker requires DB binding');
await writeFile('dist/.openai/hosting.json',JSON.stringify(config));
const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css','/replay':'replay.html'};
const assets={};
for(const [path,f] of Object.entries(files))assets[path]=await read('src/'+f);
const stepText=await read('src/step-text.js');
assets['/app.js']="'use strict';\n"+await read('src/queue-ui.js')+'\n'+await read('src/workflow-ui.js')+'\n'+await read('src/memory-ui.js')+'\n'+assets['/app.js']+'\n'+stepText;
const header=assets['/'].slice(assets['/'].indexOf('<header>'),assets['/'].indexOf('</header>')+9)
  .replace('class="active" href="/"','href="/"').replace('href="/ops"','class="active" aria-current="page" href="/ops"');
assets['/ops']=(await read('src/ops.html')).replace('<!-- NAV -->',header);
assets['/learn']=(await read('src/learn.html')).replace('<!-- NAV -->',header.replace('class="active" aria-current="page" href="/ops"','href="/ops"'));
assets['/learn.css']=await read('src/learn.css');
assets['/learn.js']="'use strict';\nconst lessonCases="+JSON.stringify(examples)+";\n"+
  await read('src/learn-core.js')+'\n'+await read('src/learn.js');
assets['/ops.css']=await read('src/ops.css');
const health=(await read('src/health.js')).replace('export function agentHealth','function agentHealth');
assets['/ops.js']="'use strict';\nconst BENCH="+JSON.stringify(publicBench)+";\n"+health+'\n'+await read('src/live.js')+'\n'+stepText+'\n'+await read('src/queue-panel.js')+'\n'+await read('src/workflow-panel.js')+'\n'+await read('src/recovery-panel.js')+'\n'+await read('src/memory-panel.js')+'\n'+await read('src/react-panel.js')+'\n'+await read('src/composite-panel.js')+'\n'+await read('src/holdout.js')+'\n'+await read('src/ops.js');
assets['/evaluation/v1-1']=reportHtml(assets['/']);
assets['/scenarios']=scenarios(assets['/']);
assets['/evaluation']=comparison(assets['/']);
const rules=JSON.parse(await read('src/rulebook.json'));
const signals=JSON.parse(await read('src/intent_signals.json'));
const terms=JSON.parse(await read('src/query_terms.json'));
const rates=JSON.parse(await read('src/rates.json'));
const code=[health,'const RATES='+JSON.stringify(rates)+';', 'const TERMS='+JSON.stringify(terms)+';', 'const SIGNALS='+JSON.stringify(signals)+';', 'const ASSETS='+JSON.stringify(assets)+';', 'const RULES='+JSON.stringify(rules)+';',
  ...await Promise.all(['ledger','search','hybrid','scope','compound','agent','planner','team','react','memory','recovery','workflow','queue','telemetry','worker'].map(x=>read('src/'+x+'.js')))].join('\n');
await writeFile('dist/server/index.js',code);
await rm('dist/index.html',{force:true});
await import('./scripts/validate-artifact.mjs');
