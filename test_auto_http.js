'use strict';
const {spawn}=require('child_process'),fs=require('fs'),assert=require('assert');
const port=18931,base='http://127.0.0.1:'+port;
fs.mkdirSync('data',{recursive:true});
const child=spawn(process.execPath,['server.js'],{windowsHide:true,stdio:'ignore',env:{...process.env,PORT:String(port),BOTC_HOST:'127.0.0.1',BOTC_DATA_DIR:fs.mkdtempSync('data/auto-http-'),BOTC_REQUIRE_AUTH:'1',BOTC_AUTO_MODEL:'0'}});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path,body){
 const res=await fetch(base+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
 const j=await res.json();assert(j.ok,j.error||path);return j;
}
(async()=>{
 await sleep(1200);
 const r=await api('/api/auto',{seats:5,humans:5,name:'P0',pin:'1456',fast:true});
 assert(!r.stKey);
 const path='/api/games/'+r.gameId,people=[];
 for(let i=0;i<5;i++){
 const {token,playerId}=await api(path+'/join',i?{name:'P'+i,pin:'1456'}:{token:r.token});
 people.push({token,playerId});
 }
 let nominated=false;
 for(let i=0;i<320;i++){
 await sleep(300);
 const views=await Promise.all(people.map(async p=>(await api(path+'/player/'+p.playerId+'?token='+p.token)).view));
 const v=views[0],d=v.dayState;
 assert(v.auto&&!v.stKey);
 if(v.winner){assert.equal(v.winner,'good');console.log('PASS',v.winnerReason);return}
 if(v.phase==='night'){
 const active=views.findIndex(x=>x.night.awaiting);
 if(active>=0)await api(path+'/night/action',{...people[active],skip:true});
 }else if(v.phase==='day'&&d.mode==='speech'){
 await api(path+'/day/speech/finish',people.find(p=>p.playerId===d.currentSpeakerId));
 }else if(v.phase==='day'&&d.mode==='nomination'&&nominated!==v.day){
 const targetId=views.find(x=>x.me.alive&&x.me.role.type==='demon').me.id;
 await api(path+'/day/nominate',{...people[views.findIndex(x=>x.me.alive)],targetId});
 for(const p of people.filter((_,i)=>views[i].me.alive).slice(1))await api(path+'/day/vote',{...p,nomineeId:targetId,vote:true});
 nominated=v.day;
 }
 }
 throw Error('no winner');
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>child.kill());
