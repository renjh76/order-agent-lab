import {readFile,writeFile,mkdir,copyFile,rm} from 'node:fs/promises';
import {reportHtml} from './bench/report.mjs';
const read=p=>readFile(p,'utf8');
await mkdir('dist/server',{recursive:true});
await mkdir('dist/.openai',{recursive:true});
const config=JSON.parse(await read('.openai/hosting.json').catch(()=> '{"d1":"DB"}'));
if(config.static || config.d1!=='DB') throw Error('Worker requires DB binding');
await writeFile('dist/.openai/hosting.json',JSON.stringify(config));
const files={'/':'index.html','/app.js':'app.js','/style.css':'style.css','/replay':'replay.html'};
const assets={};
for(const [path,f] of Object.entries(files))assets[path]=await read('src/'+f);
assets['/evaluation']=reportHtml(assets['/']);
const rules=JSON.parse(await read('src/rulebook.json'));
const signals=JSON.parse(await read('src/intent_signals.json'));
const code=['const SIGNALS='+JSON.stringify(signals)+';', 'const ASSETS='+JSON.stringify(assets)+';', 'const RULES='+JSON.stringify(rules)+';',
  ...await Promise.all(['ledger','search','hybrid','agent','worker'].map(x=>read('src/'+x+'.js')))].join('\n');
await writeFile('dist/server/index.js',code);
await rm('dist/index.html',{force:true});
await import('./scripts/validate-artifact.mjs');
