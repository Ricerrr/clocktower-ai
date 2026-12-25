'use strict';
// AI 测试队友（仅测试用，不代入真实对局）：
//  - 占真实座位、有独立令牌，可被说书人端/玩家端真实页面打开
//  - 夜间行动、白天发言、提名投票由本地策略驱动；若配置了模型，仅用「该队友有权看到的信息」做措辞/选项
//  - 绝不向公聊泄露邪恶阵营身份或他人角色；不替说书人推进流程（发言/提名节奏由真人说书人掌控）
const E = require('./engine');
const pick = list => list[Math.floor(Math.random() * list.length)];
const LEAK = /(\d+\s*号|[\u4e00-\u9fa5]{1,6})\s*(是|就是|其实是|为)\s*(小恶魔|恶魔|投毒者|间谍|男爵|猩红女巫|爪牙|酒鬼|圣徒|管家)/;

function isTeammate(g, p) { return !!(p && p.isBot && p.aiTeammate && g.aiTeammates); }

function targetOptions(g, actor, a) {
  const count = a.count || 1;
  let pool = g.players.filter(p => p.alive && (count > 1 || p.id !== actor.id));
  if (a.step === 'monk' || a.step === 'butler') pool = pool.filter(p => p.id !== actor.id && p.alive);
  if (a.step === 'fortune_teller') pool = g.players.slice(); // 占卜师可选自己或死者
  // 不攻击自己（除小恶魔自杀传刀的极端情况，测试队友避免自杀）
  if (a.step === 'imp_kill' || a.step === 'scarlet_woman_kill') pool = pool.filter(p => p.id !== actor.id);
  return pool.sort((x, y) => x.seat - y.seat);
}

function chooseTargets(g, actor, a) {
  const pool = targetOptions(g, actor, a);
  const count = a.count || 1;
  if (pool.length < count) return [];
  if (a.step === 'poison') {
    const infoRoles = pool.filter(p => ['townsfolk', 'outsider'].includes(g.script.characters[p.roleId]?.type || ''));
    if (infoRoles.length) return [pick(infoRoles).id];
  }
  if (a.step === 'imp_kill' || a.step === 'scarlet_woman_kill') {
    const threats = pool.filter(p => ['slayer', 'mayor', 'fortune_teller', 'empath', 'monk'].includes(p.roleId));
    if (threats.length) return [pick(threats).id];
  }
  const out = pool.slice();
  const res = [];
  for (let i = 0; i < count; i++) res.push(...out.splice(Math.floor(Math.random() * out.length), 1));
  return res;
}

function speechFor(g, bot) {
  const c = g.script.characters[bot.roleId] || { name: '玩家' };
  const evil = c.alignment === 'evil';
  const alive = g.players.filter(p => p.alive && p.id !== bot.id).sort((a, b) => a.seat - b.seat);
  const other = pick(alive);
  const local = evil
    ? pick([
      `我先听听大家的线索，${other ? other.seat + ' 号' : '各位'}觉得谁的信息最可疑？`,
      '我暂时不亮身份，先把昨夜的时间线对一下。',
      '这条信息可能有干扰，别急着下结论，先看看票型。'
    ])
    : pick([
      `我是${c.name}，${other ? other.seat + ' 号' : '各位'}收到的线索和我能对上吗？`,
      '先按座号把信息摊开讲，冲突的地方再一起排查。',
      '我保留一点细节，等提名阶段再决定是否说满。'
    ]);
  if (!require('./dealer').status().enabled || process.env.BOTC_OFFLINE === '1') return local;
  // 可选模型仅用于措辞润色，只给该 AI 队友自己的角色与公开信息（ evil 仅额外给互认信息）
  const ctx = E.getAiGameContext(g, bot.id, false);
  return require('./dealer').ask(
    '你是血染钟楼玩家，用一句不超过 60 字的简体中文在白天发言。不得提及任何具体座位的真实身份或阵营，不得承认自己是邪恶阵营，不得编造未获得的信息。只输出这句话本身。' +
    '\n本地可参考的公开局面：' + JSON.stringify({ situation: ctx.situation, selfRole: ctx.snapshot.self.role, localTemplate: local }),
  ).then(text => {
    const s = typeof text === 'string' ? text.trim().slice(0, 80) : '';
    return s && !LEAK.test(s) && !/恶魔|爪牙|邪恶/.test(s.replace(local, '')) ? s : local;
  }).catch(() => local);
}

async function voteFor(g, bot, nom) {
  const c = g.script.characters[bot.roleId] || {};
  const nominee = g.players.find(p => p.id === nom.nomineeId);
  if (!nominee) return false;
  const evil = c.alignment === 'evil';
  if (evil && nominee.id === nom.nominatorId) return false; // 不投自己人
  if (g.script.characters[nominee.roleId]?.alignment === 'evil' && evil) return false;
  return Math.random() < (evil ? 0.65 : 0.55);
}

async function step(g, now = Date.now()) {
  if (!g || !g.aiTeammates || g.winner || g.director) return;
  const E_ = E;
  // 1) 夜间：轮到 AI 测试队友行动时按权限与角色策略提交目标
  if (g.phase === 'night') {
    const a = g.night?.awaiting;
    if (!a) return;
    const actor = g.players.find(p => p.id === a.playerId);
    if (!isTeammate(g, actor)) return;
    if (!a.aiAt) { a.aiAt = now + 700; return; }
    if (now < a.aiAt) return;
    try {
      if (a.stage === 'confirm') { E_.confirmNightAction(g, actor.id); return; }
      const ids = chooseTargets(g, actor, a);
      if (ids.length === (a.count || 1)) E_.submitNightAction(g, actor.id, ids);
      else E_.skipNightAction(g, actor.id);
    } catch (e) { try { E_.skipNightAction(g, actor.id); } catch (_) {} }
    return;
  }
  if (g.phase !== 'day') return;
  const d = g.dayState;
  // 2) 轮流发言：轮到 AI 测试队友时说一句并结束发言（不代说书人切换阶段，下一人由引擎自动推进）
  if (d.mode === 'speech') {
    const bot = g.players.find(x => x.id === d.speechOrder[d.speechIndex]);
    if (!isTeammate(g, bot)) return;
    if (!d.aiSpeechAt || d.aiSpeechAtFor !== bot.id) { d.aiSpeechAt = now + 600; d.aiSpeechAtFor = bot.id; return; }
    if (now < d.aiSpeechAt) return;
    try {
      const text = await speechFor(g, bot);
      E_.speak(g, bot.id, typeof text === 'string' ? text : String(text));
      E_.finishSpeech(g, bot.id);
    } catch (e) { try { E_.finishSpeech(g, bot.id); } catch (_) {} }
    return;
  }
  // 3) 提名投票：只对已发起的提名投出 AI 队友的一票
  const n = d.currentNomination;
  if (n && !n.settled) {
    if (!n.aiVoteAt) { n.aiVoteAt = now + 900; return; }
    if (now < n.aiVoteAt) return;
    for (const bot of g.players.filter(p => isTeammate(g, p) && p.alive)) {
      if (n.votes[bot.id] !== undefined) continue;
      try { if (await voteFor(g, bot, n)) E_.castVote(g, bot.id, n.nomineeId, true); } catch (_) {}
    }
  }
}

module.exports = { step, isTeammate, chooseTargets, speechFor, voteFor };
