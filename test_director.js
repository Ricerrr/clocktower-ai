'use strict';
process.env.BOTC_AUTO_MODEL='0';process.env.BOTC_OFFLINE='1';
const fs=require('fs'),path=require('path'),assert=require('assert');
fs.mkdirSync(path.join(__dirname,'data'),{recursive:true});
process.env.BOTC_DATA_DIR=fs.mkdtempSync(path.join(__dirname,'data','auto-test-'));
const E=require('./engine'),D=require('./autohost');
let wins={},max=0;
for(let i=0;i<110;i++){
 const seats=5+i%11;
 const {gameId,token}=D.create({name:'灯影',pin:'1212',humans:1,seats,fast:true});
 const g=E.getGame(gameId);
 const p=E.joinRoom(g,{token}).player;
 D.step(g);
 assert.equal(g.players.length,seats);
 assert(!E.getPlayerView(g,p.id).stKey);
 for(let j=0;j<1400&&!g.winner;j++){
  const a=g.night.awaiting;
  if(a?.playerId===p.id){
   const targets=g.players.filter(x=>x.alive&&(a.count===2||x!==p)).slice(0,a.count||1);
   E.submitNightAction(g,p.id,targets.map(x=>x.id));
  }
  const d=g.dayState;
  if(g.phase==='day'&&d.mode==='nomination'&&!d.nominations.length&&p.alive&&i%2===0){
   E.nominate(g,p.id,g.players.find(x=>x.alive&&x!==p).id);
  }
  const n=d.currentNomination;
  if(g.phase==='day'&&p.alive&&n&&!n.settled&&n.votes[p.id]===undefined&&!p.masterId)E.castVote(g,p.id,n.nomineeId,p.id!==n.nomineeId);
  D.step(g,Date.now()+j*200000);
 }
 assert(g.winner,JSON.stringify([g.phase,g.day,g.night.awaiting,g.dayState.mode]));
 wins[g.winner]=(wins[g.winner]||0)+1;max=Math.max(max,g.day);
 E.closeRoom(g);
}
console.log({wins,max});
