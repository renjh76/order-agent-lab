import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
export function localDB(){
 const raw=new DatabaseSync(':memory:');
 raw.exec(readFileSync(new URL('./drizzle/0000_sandbox.sql',import.meta.url),'utf8'));
 const prepare=s=>{
   const q=raw.prepare(s);
   function bind(...args){
     return {bind,first:async()=>q.get(...args)||null,run:async()=>({meta:q.run(...args)}),all:async()=>({results:q.all(...args)})}
   }return bind();
 };
 return {prepare,raw,async batch(stmts){
   raw.exec('BEGIN');
   try{const results=[];for(const s of stmts)results.push(await s.run());raw.exec('COMMIT');return results}
   catch(e){raw.exec('ROLLBACK');throw e}
 }};
}
