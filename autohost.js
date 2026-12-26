'use strict';
const E = require('./engine');
const pick = list => list[Math.floor(Math.random()*list.length)];
// 玩家自建房：真人未到齐时的最长等待时间，超时后由 AI 补位直接开局，避免房间永久挂起
const humanWaitMs = () => Math.max(1000, Number(process.env.AUTO_HUMAN_WAIT_MS) || 90 * 1000);
function create({seats, humans, fast, name, pin}) {
  if (!Number.isInteger(seats)||seats<5||seats>15||!Number.isInteger(humans)||humans<1||humans>seats) throw Error('请检查总席位和真人数');
  if (!String(name||'').trim()||!/^\d{4,8}$/.test(pin)) throw Error('请填写昵称和 4–8 位数字密码');
  const g=E.createRoom({scriptId:'trouble_brewing',roomName:'暗流涌动 · 自动主持',playerCount:seats,
    settings:{reviewMode:"auto",speechSeconds:fast?10:60,freeSpeechSeconds:fast?5:45,skillChoiceSeconds:fast?15:35}});
  try {
    const seat=E.joinRoom(g,{name,pin});
    g.director={humans,seats,fast:!!fast,until:0,label:'等待真人入座'};
    E.persist();
    return {gameId:g.id,token:seat.token};
  } catch(e){ E.closeRoom(g); throw e; }
}
function announce(g,label,seconds,now){
  Object.assign(g.director,{label,until:now+seconds*1000});
  E.pushPublic(g,'【钟楼】'+label+' · '+seconds+' 秒','system');
  E.persist();
}
function targets(g,a){
  const pool=g.players.filter(p=>p.alive&&(a.count===2||p.id!==a.playerId));
  const result=[];
  while(pool.length&&result.length<(a.count||1)){
    const p=pick(pool); result.push(p.id);pool.splice(pool.indexOf(p),1);
  }
  return result;
}
function step(g,now=Date.now()){
  const h=g.director;
  if(!h)return;
  if(g.winner)return;
  if(g.phase==='waiting'){
    const ready=()=>!h.readyMode||(g.players.length===h.seats&&g.players.every(p=>p.isBot||p.ready));
    const humans=g.players.filter(p=>!p.isBot).length;
    if(!h.readyMode&&humans<h.humans){
      // 真人不满：给出邀请倒计时，超时后 AI 补位开局，房间不会无限期等待
      if(!h.waitDeadline) h.waitDeadline=now+humanWaitMs();
      const left=Math.max(0,h.waitDeadline-now);
      h.label='等待真人 '+humans+'/'+h.humans+(left>0?('（'+Math.ceil(left/1000)+' 秒后 AI 补位开局）'):'（AI 正在补位开局）');
      if(now<h.waitDeadline){E.persist();return;}
      h.waitDeadline=0;
      h.humans=humans; // 超时后不再要求补足真人
    }
    if(!ready()||(!h.readyMode&&g.players.filter(p=>!p.isBot).length<h.humans))return;
    while(g.players.length<h.seats)E.addBot(g);
    const dealer=require('./dealer');
    if(dealer.status().enabled){
      if(!dealer.pending.has(g)) dealer.plan(g).catch(()=>{}).then(()=>{
        if(ready()&&g.phase==='waiting'&&E.getGame(g.id)===g)E.startGame(g);
      });
    }else E.startGame(g);
    return;
  }
  for(const a of g.approvals||[])if(a.status==='pending'){
    const text=a.kind==='ability'?'请通过白天的公开能力按钮选择目标，文字申请不会执行技能。':E.askStoryteller(g,a.playerId,a.question,true);
    E.decideApproval(g,a.id,'approve',text);
  }
  if(g.phase==='night'){
    require('./director_choices').prepare(g);
    const a=g.night.awaiting;
    if(a){
      const actor=g.players.find(p=>p.id===a.playerId);
      if(actor?.isBot){
        const ids=targets(g,a);
        if(ids.length===(a.count||1))E.submitNightAction(g,actor.id,ids);
        else E.skipNightAction(g,actor.id);
      }else E.tickGame(g,now);
    }else if(g.night.stepIndex<g.night.steps.length)E.nightAutoRun(g);
    else{
      E.finishNight(g);
      if(!g.winner){
        const alive=g.players.filter(p=>p.alive).length;
        E.pushPublic(g,'【说书人】'+(alive===3?'现在只剩三人存活。请先核对之前的提名、投票和各自的说法，再决定今天是否处决。':g.day===1?'第一次发言可以分享线索，也可以暂时保密。请把规则问题私信给我。':h.question||'请梳理昨天的投票和今天的新线索。'),'system');
        E.startSpeechPhase(g);E.persist();
      }
    }
    return;
  }
  if(g.phase!=='day')return;
  const d=g.dayState;
  if(d.mode==='speech'){
    const p=g.players.find(x=>x.id===d.speechOrder[d.speechIndex]);
    if(p?.isBot){

      const other=pick(g.players.filter(x=>x.alive&&x!==p));
      if(p.alive&&other)E.speak(g,p.id,pick([
        '我想听听'+other.seat+'号的线索，尤其是最早收到的消息。',
        '先把时间对上，昨夜的信息和之前有冲突吗？',
        '我先保留身份。'+other.seat+'号，你今天更怀疑谁？'
      ]));
      E.finishSpeech(g,p.id);E.persist();
    }else E.tickGame(g,now);
    return;
  }
  if(d.mode==='free'){E.tickGame(g,now);return;}
  const n=d.currentNomination;
  if(n&&!n.settled){
    if(!n.autoEnd){
      const seconds=h.fast?10:35;
      n.autoEnd=now+seconds*1000;
      const seat=g.players.find(p=>p.id===n.nomineeId).seat;
      const threshold=Math.ceil(g.players.filter(p=>p.alive).length/2);
      const high=d.onBlock?.votes||d.tieFloor||0;
      const needed=Math.max(threshold,high+1);
      announce(g,'现在对 '+seat+' 号投票。'+(high?'当前最高 '+high+' 票。':'')+needed+' 票可暂列处决首位。提名者也请投票，超时视为弃权',seconds,now);
    }
    if(now<n.autoEnd)return;
    for(const p of g.players.filter(x=>x.isBot&&x.alive).sort((a,b)=>Number(!!a.masterId)-Number(!!b.masterId))){
      if(n.votes[p.id]!==undefined)continue;
      const vote=p.masterId?n.votes[p.masterId]:p.id===n.nominatorId||(p.id!==n.nomineeId&&Math.random()<0.65);
      if(vote!==undefined)E.castVote(g,p.id,n.nomineeId,vote);
    }
    E.settleVote(g);
    d.autoEnd=null;
    E.persist();return;
  }
  if(!d.autoEnd){
    const seconds=h.fast?8:35;
    d.autoEnd=now+seconds*1000;
    const block=d.onBlock;
    const lead=block?g.players.find(p=>p.id===block.nomineeId).seat+' 号以 '+block.votes+' 票暂待处决。':d.tieFloor?'最高票持平，暂时无人待处决。':'';
    announce(g,lead+(d.nominations.length?'还有新的提名吗？':'请点击座位提名。只有达到存活人数一半且独占最高票，才会被处决。'),seconds,now);
    return;
  }
  if(now<d.autoEnd){
    if(!h.fast&&d.autoEnd-now<=8000&&d.lastCall!==d.autoEnd){
      d.lastCall=d.autoEnd;
      E.pushPublic(g,'【说书人】最后一次征询提名。'+(d.onBlock?'若无人再提名，将处决 '+g.players.find(p=>p.id===d.onBlock.nomineeId).seat+' 号。':d.nominations.length?'若无人再提名，今天将不处决。':'还有谁要提名？'),'system');
    }
    return;
  }
  if(!d.nominations.length){
    const bot=pick(g.players.filter(p=>p.isBot&&p.alive));
    const others=g.players.filter(x=>x.alive&&x!==bot);
    if(bot&&others.length){E.nominate(g,bot.id,pick(others).id);E.persist();return;}
  }
  E.finishNominations(g);
  E.persist();
}
function info(g){
  if(!g.director)return null;
  const {humans,seats,fast,label,until}=g.director;
  const d=g.dayState;
  const humansNow=g.players.filter(p=>!p.isBot).length;
  const waiting=g.phase==='waiting';
  const status=g.winner?'已结算':waiting?(require('./dealer').pending.has(g)?'说书人正在配板':'等待真人 '+humansNow+'/'+humans):
    g.phase==='night'?'夜间行动中':d.mode==='speech'?'轮流发言':d.mode==='free'?'自由讨论':label;
  return {
    readyMode:!!g.director.readyMode,humans,seats,fast,status,
    humansNow,
    roomId:g.id,
    until: waiting?(g.director.waitDeadline||0):g.phase!=='day'?0:d.mode==='speech'?d.speechEndsAt:d.mode==='free'?d.freeEndsAt:until
  };
}
module.exports={create,step,info};
