import worker from './dist/server/index.js';
import {localDB} from './sqlite.mjs';
import {createServer} from 'node:http';
const env={DB:localDB()};
// Same watchdog entry point as a scheduled Worker, using the isolated local database.
setInterval(()=>worker.scheduled({},env).catch(()=>console.warn('queue sweep deferred')),5000).unref();
const server=createServer(async(req,res)=>{
  const url='http://127.0.0.1:'+server.address().port+req.url;
  const options={method:req.method,headers:req.headers};
  if(req.method==='POST'){options.body=req;options.duplex='half'}
  const response=await worker.fetch(new Request(url,options),env,{waitUntil(task){task.catch(()=>console.warn("local task failed"))}});
  res.writeHead(response.status,Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
});
server.listen(0,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+server.address().port));
