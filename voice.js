'use strict';
const crypto=require('node:crypto');
const clips=new Map();
let bytes=0;
module.exports=function install({app,wrap,requireGame,pid,E,ok}){
 app.post('/api/games/:id/voice',wrap((req,res)=>{
  const g=requireGame(req.params.id),b=req.body,id=pid(g,b);
  const evil=()=>g.script.characters[g.players.find(x=>x.id===id)?.roleId]?.alignment==='evil';
  if(b.clip){
   const c=clips.get(b.clip);
   if(!c||c.room!==g.id||c.round!==(g.roundNo||1)||Date.now()-c.at>3600000)throw Error('语音已过期');
   if(c.to==='evil'?!evil():c.to!=='all'&&c.to!==id&&c.from!==id)throw Error('无权播放');
   res.set('Cache-Control','no-store');return ok(res,{audio:c.audio});
  }
  const {audio,to}=b;
  if(typeof audio!=='string'||audio.length>1400000||!/^data:audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|aac|3gpp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(audio))throw Error('仅支持 1 MB 以内的音频');
  if(typeof to!=='string'||!to)throw Error('未选择会话');
  const clip=crypto.randomUUID(),text='[语音留言]';
  if(to==='evil'){
   if(!evil())throw Error('仅邪恶阵营可发送');
   E.pushEvil(g,id,text);g.messages.evil.at(-1).clip=clip;
  }else{
   E.playerChat(g,id,text,to);
   if(to==='all')g.messages.public.at(-1).clip=clip;
   else for(const user of [id,to])g.messages.private[user].at(-1).clip=clip;
  }
  clips.set(clip,{room:g.id,round:g.roundNo||1,from:id,to,audio,at:Date.now()});
  bytes+=audio.length;
  for(const [key,c] of clips){
   if(bytes<=32000000&&Date.now()-c.at<=3600000)break;
   clips.delete(key);bytes-=c.audio.length;
  }
  E.persist();ok(res,{clip});
 }));
};
