import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
export function localDB(){
 const raw=new DatabaseSync(':memory:');
 const journal=JSON.parse(readFileSync(new URL('./drizzle/meta/_journal.json',import.meta.url),'utf8'));
 for(const {tag} of journal.entries)raw.exec(readFileSync(new URL('./drizzle/'+tag+'.sql',import.meta.url),'utf8'));
 const prepare=s=>{
   const q=raw.prepare(s);
   function bind(...args){
     return {bind,first:async()=>q.get(...args)||null,sync:()=>({meta:q.run(...args)}),run:async()=>({meta:q.run(...args)}),all:async()=>({results:q.all(...args)})}
   }return bind();
 };
 return {prepare,raw,async batch(stmts){
   raw.exec('BEGIN');
   try{const results=[];for(const s of stmts)results.push(s.sync());raw.exec('COMMIT');return results}
   catch(e){raw.exec('ROLLBACK');throw e}
 }};
}
