'use strict';
const fs=require('fs'), path=require('path');
const file=path.join(process.env.BOTC_DATA_DIR||path.join(__dirname,'data'),'dealer.json');
let pauseUntil=0;
const providers={Bailian:['https://dashscope.aliyuncs.com/compatible-mode/v1','qwen3.7-plus'],OpenAI:['https://api.openai.com/v1','gpt-4.1-mini'],DeepSeek:['https://api.deepseek.com','deepseek-flash']};
const env=process.env;
const preferred=/deepseek/i.test(env.BOTC_LLM_BASE_URL||'')||env.DEEPSEEK_API_KEY&&!env.OPENAI_API_KEY?'DeepSeek':'OpenAI';
let config=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{
 provider:preferred,model:env.BOTC_LLM_MODEL||providers[preferred][1],
 key:env.BOTC_LLM_API_KEY||env[preferred.toUpperCase()+'_API_KEY']||'',enabled:false};
const pending=new WeakSet(),prepared=new WeakMap();
function status(){return {provider:config.provider,model:config.model,enabled:config.enabled&&process.env.BOTC_OFFLINE!=='1',configured:!!config.key}}
function options(b){
 if(!Object.hasOwn(providers,b.provider)||!/^[-a-zA-Z0-9._]{1,96}$/.test(b.model))throw Error('请检查服务和模型名称');
 const key=b.key||(b.provider===config.provider?config.key:'');
 if(typeof key!=='string'||!/^\S{8,512}$/.test(key))throw Error('请输入该服务的 API 密钥');
 return {provider:b.provider,model:b.model,key,enabled:true};
}
async function request(c,content){
 if(process.env.BOTC_OFFLINE==='1'||(c===config&&Date.now()<pauseUntil))throw Error('模型暂不可用');
 const res=await fetch(providers[c.provider][0]+'/chat/completions',{method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
 headers:{Authorization:'Bearer '+c.key,'Content-Type':'application/json'},
 body:JSON.stringify({model:c.model,...(c.provider==='Bailian'?{enable_thinking:false,enable_search:false,response_format:{type:'json_object'},max_tokens:320}:{}),messages:[{role:'user',content}]})});
 if(!res.ok){
 if([402,403,429].includes(res.status))pauseUntil=Date.now()+300000;
 throw Error('模型接口 HTTP '+res.status);
 }
 const answer=(await res.json()).choices?.[0]?.message?.content;
 if(!answer)throw Error('模型未返回内容');
 return JSON.parse(answer.trim().replace(/^\x60{3}(json)?\s*|\x60{3}$/gi,''));
}
async function settings(b){
 if(b.action==='status')return status();
 let next;
 if(b.action==='disable')next={...config,key:'',enabled:false};
 else{
  if(b.action!=='enable')throw Error('操作无效');
  next=options(b);
  try{if((await request(next,'仅输出 JSON {"plan":0}')).plan!==0)throw Error()}
  catch(e){throw Error(e.message.startsWith('模型接口')?e.message:'连接或 JSON 校验失败，请检查网络、模型和密钥')}
 }
 fs.writeFileSync(file+'.tmp',JSON.stringify(next),{mode:0o600});fs.renameSync(file+'.tmp',file);
 config=next;pauseUntil=0;return status();
}
function shuffle(a){
 a=a.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a;
}
function candidate(g){
 const E=require('./engine'),chars=g.script.characters;
 const players=g.players.slice().sort((a,b)=>a.seat-b.seat);
 const deal=E.assignRoles(players,g.script,{locked:g.settings.locked,excluded:g.settings.excluded,avoid:g.lastRoles});
 const role=p=>deal.assignment[p.id];
 const absent=Object.keys(chars).filter(id=>chars[id].alignment==='good'&&!Object.values(deal.assignment).includes(id)&&id!==deal.drunkBluff);
 const bluffs=shuffle(absent).slice(0,3);
 const red=shuffle(players.filter(p=>chars[role(p)].alignment==='good'))[0];
 const pairs={},clues={};
 for(const [step,type] of Object.entries({washerwoman:'townsfolk',librarian:'outsider',investigator:'minion'})){
  const actor=players.find(p=>role(p)===step||role(p)==='drunk'&&deal.drunkBluff===step);
  if(!actor)continue;
  const hit=shuffle(players.filter(p=>p!==actor&&chars[role(p)].type===type))[0];
  if(!hit)continue;
  const other=shuffle(players.filter(p=>p!==actor&&p!==hit))[0];
  pairs[step]=[hit.id,other.id];
  clues[step]=[hit.seat,other.seat];
 }
 return {deal,info:{pairs,red:red.id,bluffs:bluffs.map(id=>chars[id].name)},
 summary:{roles:players.map(p=>[p.seat,role(p)]),drunkMask:deal.drunkBluff,clues,bluffs,red:red.seat,score:deal.report.score}};
}
function signature(g){return JSON.stringify([g.phase,g.roundNo,g.players.map(p=>[p.id,p.seat]),g.settings.locked,g.settings.excluded])}
async function plan(g){
 if(!config.enabled||g.scriptId!=='trouble_brewing')return;
 if(pending.has(g))throw Error('正在配板，请稍候');
 if(!['waiting','ended'].includes(g.phase)||g.players.length<g.script.minPlayers)return;
 const sig=signature(g),c=config;
 pending.add(g);
 try{
  const list=Array.from({length:3},()=>candidate(g));
  let index=0,source='本地兜底';
  try{
   const answer=await request(c,'你是暗流涌动说书人。选一套平衡的配板与首夜信息方案。兼顾信息、干扰、推理空间，避免线索过度集中或直接锁定邪恶阵营。roles 是座号与身份，clues 是真实目标和干扰座，red 是占卜师干扰座。只返回 JSON {"plan":0}，plan 可为 0、1、2。'+JSON.stringify({规则:Object.values(g.script.characters).filter(r=>['洗衣妇','图书管理员','调查员','占卜师'].includes(r.name)).map(r=>r.name+r.ability),方案:list.map(x=>x.summary)}));
   if(Number.isInteger(answer?.plan)&&answer.plan>=0&&answer.plan<3){index=answer.plan;source=c.provider+' / '+c.model}
  }catch{}
  if(signature(g)===sig&&config===c)prepared.set(g,{...list[index],source});
 }finally{pending.delete(g)}
}
function take(g){const x=prepared.get(g);prepared.delete(g);return x}
module.exports={ask:content=>config.enabled?request(config,content):Promise.resolve(null),settings,status,plan,take,pending};
