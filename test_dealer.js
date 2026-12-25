'use strict';
const fs=require('fs'),assert=require('assert');
fs.mkdirSync('data',{recursive:true});
process.env.BOTC_DATA_DIR=fs.mkdtempSync('data/test-dealer-');
const E=require('./engine'),D=require('./dealer'),H=require('./autohost');
let chosen,invalid=false;
global.fetch=async(url,{body})=>{
 const q=JSON.parse(body).messages[0].content;
 assert(!q.includes('不应上传'));
 if(q.includes('[{'))chosen=JSON.parse(q.slice(q.indexOf('{"规则"'))).方案[1];
 return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({plan:invalid?10:chosen?1:0})}}]})};
};
(async()=>{
 let n=0;
 for(const provider of ['OpenAI','DeepSeek','Bailian']){
 chosen=null;
 await D.settings({action:'enable',provider,model:'test',key:'mock-key-123'});
 for(let i=0;i<12;i++){
 invalid=i===11;
 const {gameId}=H.create({seats:5+i%11,humans:1,name:'不应上传',pin:'1234'});
 const g=E.getGame(gameId);
 H.step(g);await new Promise(r=>setImmediate(r));
 assert.equal(g.phase,'night');
 if(invalid)assert.equal(g.dealSource,'本地兜底');
 else{
 assert(g.dealSource.startsWith(provider));
 assert.deepEqual(g.players.map(x=>[x.seat,x.roleId]),chosen.roles);
 assert.equal(g.players.find(x=>x.id===g.fortuneTellerRedHerring).seat,chosen.red);
 }
 invalid=false;
 while(g.phase==='night'){
  E.nightAutoRun(g);
  if(g.night.awaiting)E.skipNightAction(g,g.night.awaiting.playerId);
  else E.finishNight(g);
 }
 for(const x of g.players){
  const v=E.getPlayerView(g,x.id);
  assert(!v.dealInfo&&!v.assignmentReport&&!v.dealSource);
  const info=v.privateMessages.filter(m=>m.text.includes('恶魔情报'));
  if(info.length){assert.equal(x.roleId,'imp');for(const name of g.dealInfo.bluffs)assert(info[0].text.includes(name))}
  const pair=g.dealInfo.pairs[x.roleId];
  if(pair){
   for(const id of pair)assert(v.privateMessages.some(m=>m.text.includes('('+g.players.find(p=>p.id===id).seat+'号)')));
   n++;
  }
 }
 E.closeRoom(g);
 }
 }
 assert(n>0);console.log('PASS 36 games, pair clues:',n);
})().catch(e=>{console.error(e);process.exitCode=1});
