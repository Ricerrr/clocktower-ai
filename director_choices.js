'use strict';
const AI=require('./storyteller_ai');
// Only candidate indices can cross back into the engine. Never publish free-form model text.
function prepare(g){
 const h=g.director;
 if(!h||h.planDay===g.day)return;
 const alive=g.players.filter(x=>x.alive);
 const candidates=alive.filter(x=>!['mayor','imp','soldier'].includes(x.roleId));
 const key=h.planDay=g.day;
 const votes=g.dayState.nominations.filter(n=>n.settled).map(n=>n.yea);
 const prompts=['请按收到信息的先后顺序核对线索，区分亲自得知和他人转述。','可以回顾上一轮投票，哪些发言改变了你的判断？','请先独立给出怀疑对象和理由，再比较彼此的推理。'];
 h.question=prompts[votes.length?1:alive.length<=4?2:0];
 // Preserve unused information abilities where possible. Never redirect into an immune target.
 const used=new Set(['chef','washerwoman','librarian','investigator']);
 const preferred=candidates.find(p=>used.has(p.roleId));
 h.redirect=preferred?.id||null;
 const dealer=require('./dealer');
 if(!dealer.status().enabled&&(!process.env.BOTC_LLM_API_KEY||process.env.BOTC_AUTO_MODEL!=='1'))return;
 const choices=[null,...candidates];
 const ctx={rule:g.script.characters.mayor?.ability,day:key,alive:alive.length,previousVoteCounts:votes,prompts,
   mayorAlternatives:choices.map(p=>p?.roleId||'不转移')};
 const choose=dealer.status().enabled?async(ctx,q,sys)=>JSON.stringify(await dealer.ask(sys+q+JSON.stringify(ctx))):AI.callLLM.bind(AI);
 choose(ctx,'为明天选择一个讨论提示。若镇长遭袭，可选择一个替死选项。优先保留未使用的能力。只输出 JSON，字段 prompt 和 mayor 均为从零开始的整数索引。',
  '你是暗流涌动说书人。仅在给定选项中选择，不披露隐藏信息。').then(answer=>{
   if(g.phase!=='night'||g.day!==key||g.director!==h)return;
   const obj=JSON.parse(answer);
   if(Number.isInteger(obj?.prompt)&&prompts[obj.prompt])h.question=prompts[obj.prompt];
   if(Number.isInteger(obj?.mayor)&&obj.mayor>=0&&obj.mayor<choices.length)h.redirect=choices[obj.mayor]?.id||null;
   ESave();
 }).catch(()=>{});
}
function ESave(){require('./engine').persist()}
module.exports={prepare};
