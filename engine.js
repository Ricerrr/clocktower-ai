'use strict';

const fs = require('fs');
const path = require('path');

const SCRIPTS_DIR = path.join(__dirname, 'scripts');
const KNOWLEDGE_DIR = path.join(__dirname, 'knowledge');
const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const GAMES_FILE = path.join(DATA_DIR, 'games.json');

const games = new Map();
function loadGames() {
  if (!fs.existsSync(GAMES_FILE)) return;
  try {
    const obj = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8'));
    for (const [k, v] of Object.entries(obj)) games.set(k, v);
  } catch (e) { console.error('loadGames failed', e.message); }
}
function saveGames() {
  const obj = {};
  for (const [k, v] of games.entries()) obj[k] = v;
  fs.writeFileSync(GAMES_FILE, JSON.stringify(obj, null, 2), 'utf8');
}
loadGames();

// ---------------- 剧本加载与校验 ----------------
function listScripts() {
  return fs.readdirSync(SCRIPTS_DIR).filter(f => f.endsWith('.json')).map(f => {
    const s = JSON.parse(fs.readFileSync(path.join(SCRIPTS_DIR, f), 'utf8'));
    return { id: s.id, name: s.name, en: s.en, difficulty: s.difficulty, difficultyLevel: s.difficultyLevel || 1,
      difficultyLabel: s.difficultyLabel || s.difficulty, recommendedPlayers: s.recommendedPlayers || `${s.minPlayers}-${s.maxPlayers} 人`,
      source: s.source || '', category: s.category || '', description: s.description,
      minPlayers: s.minPlayers, maxPlayers: s.maxPlayers, characters: Object.keys(s.characters).length };
  }).sort((a, b) => (b.difficultyLevel - a.difficultyLevel) || a.name.localeCompare(b.name, 'zh'));
}
function getScript(id) {
  const file = path.join(SCRIPTS_DIR, `${id}.json`);
  if (!fs.existsSync(file)) throw new Error('找不到剧本: ' + id);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function saveScript(raw) {
  let s = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const errs = validateScript(s);
  if (errs.length) throw new Error('剧本校验失败: ' + errs.join('; '));
  fs.writeFileSync(path.join(SCRIPTS_DIR, `${s.id}.json`), JSON.stringify(s, null, 2), 'utf8');
  return s;
}
function validateScript(s) {
  const errs = [];
  if (!s.id || !/^[a-z0-9_]+$/.test(s.id)) errs.push('id 需为小写字母/数字/下划线');
  if (!s.name) errs.push('缺少 name');
  if (!s.setup || typeof s.setup !== 'object') errs.push('缺少 setup 人数配置表');
  if (!s.characters || typeof s.characters !== 'object') errs.push('缺少 characters');
  if (!s.nightOrder || !Array.isArray(s.nightOrder.first) || !Array.isArray(s.nightOrder.other))
    errs.push('nightOrder 需包含 first 与 other 两个步骤数组');
  if (s.characters) {
    for (const [id, c] of Object.entries(s.characters)) {
      if (!c.name || !c.type || !c.alignment || !c.ability) errs.push(`角色 ${id} 缺少 name/type/alignment/ability`);
    }
  }
  return errs;
}

// ---------------- 知识库加载 ----------------
function loadJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(KNOWLEDGE_DIR, file), 'utf8')); }
  catch (e) { return fallback; }
}
const ROLE_KB = loadJSON('roles.json', { roles: [] });
const RULES_KB = loadJSON('storyteller_rules.json', {});
const ROLE_INDEX = {};
for (const r of ROLE_KB.roles) ROLE_INDEX[r.id] = r;
const HIGH_THREAT = ['monk','fortune_teller','empath','undertaker','slayer','virgin','ravenkeeper','mayor','soldier','exorcist','innkeeper','courtier','professor','minstrel','tea_lady','philosopher','artist','sage','mathematician','snake_charmer'];
function searchKnowledge(query) {
  const q = (query || '').trim().toLowerCase();
  if (!q) return [];
  const hits = [];
  for (const r of ROLE_KB.roles) {
    const text = [r.name, r.en, r.ability, r.notes, r.misinfoFormat, ...(r.functions||[])].join(' ').toLowerCase();
    if (text.includes(q) || q.split(/\s+/).some(t => t.length > 1 && text.includes(t))) {
      const nameBonus = r.name.toLowerCase().includes(q) ? 10 : 0;
      const funcBonus = (r.functions || []).some(f => q.includes(f)) ? 5 : 1;
      hits.push({ kind:'role', score: nameBonus + funcBonus, data:r });
    }
  }
  const ruleHits = (RULES_KB.setupPrinciples||[]).filter(x => x.toLowerCase().includes(q)).map(x => ({kind:'rule',score:2,data:x}));
  const conductHits = (RULES_KB.conduct||[]).filter(x => x.toLowerCase().includes(q)).map(x => ({kind:'conduct',score:2,data:x}));
  return [...hits, ...ruleHits, ...conductHits].sort((a,b)=>b.score-a.score).slice(0,8);
}
function getKnowledge() { return { roles: ROLE_KB, rules: RULES_KB }; }

// ---------------- 工具函数 ----------------
const rand = n => Math.floor(Math.random() * n);
const shuffle = arr => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const pick = arr => arr[rand(arr.length)];
const charOf = (g, p) => g.script.characters[p.roleId] || { name: '未知', type: 'townsfolk', alignment: 'good', ability: '' };
const seatNeighbors = (g, p) => {
  const alive = g.players.filter(x => x.alive).sort((a, b) => a.seat - b.seat);
  const i = alive.findIndex(x => x.id === p.id);
  if (i < 0 || alive.length < 2) return [];
  return [alive[(i - 1 + alive.length) % alive.length], alive[(i + 1) % alive.length]];
};
function pushPublic(g, text, kind = 'system', extra = {}) {
  g.messages.public.push({ id: 'm' + Date.now() + rand(99999), at: Date.now(), kind, text, ...extra });
}
function pushPrivate(g, playerId, text, kind = 'whisper', extra = {}) {
  if (!g.messages.private[playerId]) g.messages.private[playerId] = [];
  g.messages.private[playerId].push({ at: Date.now(), kind, text, ...extra });
}
function pushEvil(g, playerId, text) {
  g.messages.evil.push({ at: Date.now(), playerId, name: g.players.find(p => p.id === playerId)?.name || '系统', text });
}
function broadcastStatus(g, text, kind = 'system') { pushPublic(g, text, kind); }
// 中毒/醉酒的「一致性假信息账本」：同一玩家同一能力维度只生成一次假信息，整局复用
function misinfo(g, p, key, alternatives) {
  if (!g.misinfoLedger) g.misinfoLedger = {};
  if (!g.misinfoLedger[p.id]) g.misinfoLedger[p.id] = {};
  const k = p.roleId + ':' + key;
  if (g.misinfoLedger[p.id][k] === undefined) {
    const v = typeof alternatives === 'function' ? alternatives() : pick(alternatives);
    g.misinfoLedger[p.id][k] = v;
  }
  return g.misinfoLedger[p.id][k];
}
function findDemon(g) { return g.players.find(p => p.alive && charOf(g, p).type === 'demon'); }

// ---------------- 配角器 ----------------
function buildCharacterPool(script, count, locked = [], excluded = []) {
  const base = script.setup[String(count)];
  if (!base) throw new Error(`剧本「${script.name}」不支持 ${count} 人局`);
  const target = { townsfolk: base.townsfolk, outsider: base.outsider, minion: base.minion, demon: base.demon };
  const byType = t => Object.entries(script.characters).filter(([, c]) => c.type === t && !excluded.includes(c.id));
  const chosen = [];
  // 先放入锁定角色，并应用其设置调整
  for (const id of locked) {
    const c = script.characters[id];
    if (!c) continue;
    chosen.push(id);
    if (c.setupModifier) for (const [t, delta] of Object.entries(c.setupModifier)) target[t] += delta;
  }
  const countByType = t => chosen.filter(id => script.characters[id]?.type === t).length;
  for (const t of ['townsfolk', 'outsider', 'minion', 'demon']) {
    const need = target[t] - countByType(t);
    const pool = shuffle(byType(t).map(([id]) => id).filter(id => !chosen.includes(id)));
    if (need > pool.length) throw new Error(`${t} 角色不足，需 ${need} 个，池内仅 ${pool.length} 个`);
    for (let i = 0; i < need; i++) chosen.push(pool[i]);
    // 若锁定后超额，移除同类型非锁定角色
    if (need < 0) {
      const removable = chosen.filter(id => script.characters[id]?.type === t && !locked.includes(id));
      for (let i = 0; i < -need && i < removable.length; i++) chosen.splice(chosen.indexOf(removable[i]), 1);
    }
  }
  return { chosen, target };
}

function funcsOf(c) { return [...new Set([...(c.tags || []), ...(c.functions || [])])]; }
function scoreMatch(player, char) {
  let s = 0;
  const strengths = player.profile?.strengths || [];
  const tags = funcsOf(char);
  const tagWeight = { '信息':2,'主动':2,'公开':2,'发言':2,'伪装':2,'搅局':2,'干扰':2,'保护':1,'击杀':1,'进攻':1,'抗刀':1,'每夜':1,'首夜':1,'设置调整':1,'中毒':1,'醉酒':1,'疯狂':1 };
  for (const t of tags) if (strengths.includes(t)) s += (tagWeight[t] || 1) * 1.5;
  if (player.profile?.level === 'newbie') {
    s += char.newbieSafe ? 4 : -6;
    s -= (char.difficulty || 1) * 1.5;
    if (['drunk','butler','saint','poisoner','spy','imp','mayor','lunatic','goon','pit_hag','cerenovus'].includes(char.id)) s -= 4;
  } else {
    s += (char.difficulty || 1) * 0.8;
    if (player.profile?.prefersEvil && char.alignment === 'evil') s += 4;
    if (!player.profile?.prefersEvil && char.alignment === 'evil') s -= 1;
  }
  return s;
}

// 依据官方配牌规律评估角色组合本身是否合理
function combinationScore(chosen, script, n) {
  const chars = chosen.map(id => script.characters[id]);
  const has = id => chosen.includes(id);
  const cnt = fn => chars.filter(c => funcsOf(c).includes(fn)).length;
  const info = cnt('信息'), firstNight = cnt('首夜'), protect = cnt('保护');
  const high = chosen.filter(id => HIGH_THREAT.includes(id)).length;
  const idealInfo = script.id === 'sects_and_violets' ? 5 : script.id === 'bad_moon_rising' ? 3 : 4;
  let s = -Math.abs(info - idealInfo) * 2;
  const warnings = [];
  if (firstNight > 3) { s -= (firstNight - 3) * 4; warnings.push(`首夜一次性信息位 ${firstNight} 个偏多，善良方开局容易拼出真相`); }
  if (protect < 1) { s -= 4; warnings.push('缺少保护位，善良方容错较低'); }
  if (script.id === 'bad_moon_rising' && protect < 2) { s -= 3; warnings.push('黯月初升死亡数高，建议至少 2 个保护位'); }
  const highCap = Math.ceil(n / 3) + 1;
  if (high > highCap) { s -= (high - highCap) * 3; warnings.push(`高威胁关键角色 ${high} 个偏多，恶魔压力过大`); }
  if (has('fortune_teller') && has('empath')) { s -= 6; warnings.push('占卜师与共情者同场：建议用隐士/错误信息对冲，或避免二者同在'); }
  if (['investigator','chef','empath'].filter(has).length >= 3) { s -= 5; warnings.push('调查员+厨师+共情者同时场，邪恶开局极难平衡'); }
  const evil = chars.filter(c => c.alignment === 'evil');
  if (!evil.some(c => funcsOf(c).some(f => ['扰乱','中毒','进攻','信息误导','疯狂','阵营转变'].includes(f))))
    { s -= 4; warnings.push('邪恶阵营缺少扰乱/进攻位，建议替换一名爪牙'); }
  return { score: s + Math.random() * 3, warnings };
}

function assignRoles(players, script, options = {}) {
  const locked = options.locked || [];
  const excluded = options.excluded || [];
  // 先按配牌规律挑选最均衡的角色组合
  let pool = null;
  for (let i = 0; i < 50; i++) {
    try {
      const cand = buildCharacterPool(script, players.length, locked, excluded);
      const ev = combinationScore(cand.chosen, script, players.length);
      if (!pool || ev.score > pool.ev.score) pool = { ...cand, ev };
    } catch (e) { if (!pool) throw e; }
  }
  if (!pool) pool = { ...buildCharacterPool(script, players.length, locked, excluded), ev: { score: 0, warnings: [] } };
  const { chosen, target, ev } = pool;
  // 再做玩家画像匹配：随机采样 + 本地交换优化
  let best = null;
  for (let iter = 0; iter < 60; iter++) {
    const order = shuffle(chosen);
    const assign = players.map((p, i) => ({ p, c: order[i] }));
    let total = assign.reduce((acc, x) => acc + scoreMatch(x.p, script.characters[x.c]) + Math.random() * 2, 0);
    for (let pass = 0; pass < 12; pass++) {
      const i = rand(players.length), j = rand(players.length);
      if (i === j) continue;
      const before = scoreMatch(assign[i].p, script.characters[assign[i].c]) + scoreMatch(assign[j].p, script.characters[assign[j].c]);
      const after = scoreMatch(assign[i].p, script.characters[assign[j].c]) + scoreMatch(assign[j].p, script.characters[assign[i].c]);
      if (after > before) { [assign[i].c, assign[j].c] = [assign[j].c, assign[i].c]; total += after - before; }
    }
    if (!best || total > best.total) best = { total, assign };
  }
  const result = {};
  for (const x of best.assign) result[x.p.id] = x.c;
  // 酒鬼：分配一个不在场的村民身份作为其「以为的身份」
  const drunkEntry = best.assign.find(x => x.c === 'drunk');
  let drunkBluff = null;
  if (drunkEntry) {
    const inPlay = new Set(chosen);
    const avail = Object.entries(script.characters)
      .filter(([id, c]) => c.type === 'townsfolk' && !inPlay.has(id))
      .map(([id]) => id);
    drunkBluff = avail.length ? pick(avail) : null;
  }
  const infoRoles = chosen.filter(id => funcsOf(script.characters[id]).includes('信息')).length;
  const protectRoles = chosen.filter(id => funcsOf(script.characters[id]).includes('保护')).length;
  const attackRoles = chosen.filter(id => funcsOf(script.characters[id]).some(f => ['进攻','击杀','额外死亡'].includes(f))).length;
  const disruptRoles = chosen.filter(id => funcsOf(script.characters[id]).some(f => ['扰乱','中毒','醉酒','疯狂','干扰','信息误导'].includes(f))).length;
  const evilCount = chosen.filter(id => script.characters[id].alignment === 'evil').length;
  const newbieCount = players.filter(p => p.profile?.level === 'newbie').length;
  const newbieGood = best.assign.filter(x => x.p.profile?.level === 'newbie' && script.characters[x.c].newbieSafe).length;
  const seating = [];
  const empath = best.assign.find(x => x.c === 'empath');
  if (empath) seating.push(`${empath.p.name}(共情者) 的左右两侧尽量不要安排邪恶玩家`);
  const teaLady = best.assign.find(x => x.c === 'tea_lady');
  if (teaLady) seating.push(`${teaLady.p.name}(茶艺师) 的邻座若为善良可获免死，建议相邻安排善良玩家`);
  const noDashii = best.assign.find(x => x.c === 'no_dashii');
  if (noDashii) seating.push(`${noDashii.p.name}(诺-达鲺) 的两侧镇民会中毒，注意座次与信息解释`);
  return {
    assignment: result,
    drunkBluff,
    report: {
      counts: target, infoRoles, protectRoles, attackRoles, disruptRoles,
      evilCount, newbieCount, newbieSafeAssignments: newbieGood,
      warnings: ev.warnings, seatingAdvice: seating,
      balance: `${infoRoles} 信息 / ${protectRoles} 保护 / ${attackRoles} 进攻 / ${disruptRoles} 扰乱，${evilCount} 名邪恶；${newbieCount} 名新人中 ${newbieGood} 人获得新手友好角色`,
      score: Math.round((best.total + ev.score) * 10) / 10
    }
  };
}

// ---------------- 房间与开局 ----------------
function createGame({ scriptId, roomName, players, settings = {}, hostName = '说书人' }) {
  const script = getScript(scriptId);
  const n = players.length;
  if (n < script.minPlayers || n > script.maxPlayers) throw new Error(`人数需为 ${script.minPlayers}-${script.maxPlayers}`);
  const roster = players.map((p, i) => ({ ...p, id: p.id || 'P' + (i + 1) + '_' + Date.now().toString(36) }));
  const assign = assignRoles(roster, script, { locked: settings.locked, excluded: settings.excluded });
  const id = 'G' + Date.now().toString(36) + rand(999).toString(36);
  const g = {
    id, roomName: roomName || `${script.name} · ${n}人局`,
    scriptId: script.id, script,
    createdAt: Date.now(), hostName,
    phase: 'night', day: 0,
    players: shuffle(roster.map((p, i) => ({
      id: p.id,
      name: p.name || `玩家${i + 1}`,
      seat: i + 1,
      profile: p.profile || { level: 'veteran', strengths: [], prefersEvil: false },
      roleId: assign.assignment[p.id],
      displayedRoleId: null,
      alive: true, poisoned: false, drunk: false, protected: false,
      ghostVote: true, abilityUsed: false, masterId: null,
      demonRedeemed: false
    }))).map((p, i) => ({ ...p, seat: i + 1 })),
    assignmentReport: assign.report,
    night: { stepIndex: 0, steps: [], awaiting: null, events: [], killedTonight: [], executedToday: null },
    dayState: { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, speeches: [],
      nominations: [], currentNomination: null, executed: null, usedSlayer: false, publicActions: [],
      onBlock: null, tieFloor: null },
    messages: { public: [], evil: [], private: {} },
    settings: { speechSeconds: 90, discussionSeconds: 600, reviewMode: 'human_review', stCanViewEvilChat: false, ...settings },
    winner: null, winnerReason: '',
    stKey: 'ST' + rand(100000) + '_' + Date.now().toString(36),
    playerTokens: {},
    approvals: [], approvedLog: [],
    fortuneTellerRedHerring: null,
    misinfoLedger: {},
    storytellerCards: [],
    log: []
  };
  for (const p of g.players) g.playerTokens[p.id] = 'T' + rand(1e9).toString(36) + '_' + Date.now().toString(36).slice(-4);
  // 酒鬼处理
  if (assign.drunkBluff) {
    const drunk = g.players.find(p => p.roleId === 'drunk');
    if (drunk) { drunk.drunk = true; drunk.displayedRoleId = assign.drunkBluff; }
  }
  // 占卜师固定「被视为恶魔」的善良玩家
  const goodPlayers = g.players.filter(p => charOf(g, p).alignment === 'good');
  g.fortuneTellerRedHerring = goodPlayers.length ? pick(goodPlayers).id : null;
  // 首夜信息：每个玩家先拿到自己的角色卡说明
  for (const p of g.players) {
    const shown = p.drunk && p.displayedRoleId ? script.characters[p.displayedRoleId] : charOf(g, p);
    const teamHint = `（阵营：${shown.alignment === 'good' ? '善良' : '邪恶'}）`;
    pushPrivate(g, p.id, `【你的角色】${shown.name} ${teamHint}\n${shown.ability}`, 'role');
  }
  pushPublic(g, `【${script.name} · ${n}人局】夜幕降临，请所有人闭眼。说书人开始依序主持首夜。`, 'system');
  g.log.push({ at: Date.now(), text: `开局：${script.name}，${n}人，配角完成` });
  beginNight(g, true);
  games.set(id, g);
  saveGames();
  return g;
}

function beginNight(g, isFirst = false) {
  g.phase = 'night';
  g.day = isFirst ? 1 : g.day + 1;
  g.night.stepIndex = 0;
  g.night.steps = isFirst ? g.script.nightOrder.first.slice() : g.script.nightOrder.other.slice();
  g.night.awaiting = null;
  g.night.events = [];
  g.night.killedTonight = [];
  g.night.executedToday = g.dayState.executed;
  // 投毒者的毒持续「今晚与明天白天」，到下一个黄昏（入夜）才清除
  for (const p of g.players) p.poisoned = false;
  g.dayState = { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, speeches: [],
    nominations: [], currentNomination: null, executed: null, usedSlayer: false, publicActions: [],
    onBlock: null, tieFloor: null };
  broadcastStatus(g, `【第 ${g.day} 夜】所有人闭眼，夜晚顺序：${g.night.steps.map(s => s.label).join(' → ')}`, 'night');
}

// ---------------- 信息判定辅助 ----------------
function effectiveRole(g, p) {
  // 酒鬼：能力失效，按假身份行动；中毒：能力失效
  if (p.drunk && p.displayedRoleId) return g.script.characters[p.displayedRoleId];
  return charOf(g, p);
}
function isIncapacitated(p) { return p.poisoned || p.drunk; }
function registersAsEvil(g, p) {
  if (p.roleId === 'recluse') return true;
  if (p.roleId === 'spy') return false;
  return charOf(g, p).alignment === 'evil';
}
function registersAsDemon(g, p) {
  if (p.roleId === 'recluse') return true;
  return charOf(g, p).type === 'demon';
}
function findRolePlayer(g, roleId, aliveOnly = true) {
  return g.players.find(p => p.roleId === roleId && (!aliveOnly || p.alive));
}

// ---------------- 夜晚步骤执行 ----------------
function nightStepRequiresInput(step) {
  return ['poison', 'fortune_teller', 'monk', 'imp_kill', 'scarlet_woman_kill', 'ravenkeeper', 'butler'].includes(step);
}
const AUTO_STEPS = new Set(['minion_group','poison','imp_info','washerwoman','librarian','investigator','chef','empath',
  'fortune_teller','butler','spy','monk','imp_kill','scarlet_woman','ravenkeeper','undertaker']);
// 夜序步骤 → 角色映射（剧本 JSON 可省略 character 字段，引擎按步骤名自动定位）
const STEP_ROLE = {
  poisoner:'poisoner', imp_info:'imp', imp_kill:'imp', scarlet_woman_kill:'imp', demon_info:'imp',
  washerwoman:'washerwoman', librarian:'librarian', investigator:'investigator', chef:'chef',
  empath:'empath', fortune_teller:'fortune_teller', butler:'butler', spy:'spy', monk:'monk',
  scarlet_woman:'scarlet_woman', ravenkeeper:'ravenkeeper', undertaker:'undertaker',
  lunatic_info:'lunatic', sailor:'sailor', courtier:'courtier', godfather:'godfather',
  grandmother:'grandmother', innkeeper:'innkeeper', gambler:'gambler', devils_advocate:'devils_advocate',
  exorcist:'exorcist', tinker:'tinker', chambermaid:'chambermaid', professor:'professor',
  minstrel:'minstrel', clockmaker:'clockmaker', philosopher:'philosopher', snake_charmer:'snake_charmer',
  dreamer:'dreamer', flowergirl:'flowergirl', town_crier:'town_crier', oracle:'oracle',
  seamstress:'seamstress', witch:'witch', cerenovus:'cerenovus', pit_hag:'pit_hag',
  sage:'sage', mathematician:'mathematician', judge:'judge'
};
function resolveActor(g, step) {
  const s = step.step;
  if (step.character) return findRolePlayer(g, step.character);
  if (s === 'imp_kill' || s === 'scarlet_woman_kill' || s === 'demon_info') return findDemon(g);
  if (s === 'poison') return findRolePlayer(g,'poisoner') || findRolePlayer(g,'pukka') || findRolePlayer(g,'no_dashii') || findRolePlayer(g,'vigormortis') || findRolePlayer(g,'feral_poisoner');
  if (s === 'lunatic_info') return findRolePlayer(g,'lunatic');
  if (s === 'ravenkeeper') return g.players.find(p => p.roleId === 'ravenkeeper');
  return findRolePlayer(g, STEP_ROLE[s] || s);
}
function buildGuideCard(g, step) {
  const actor = resolveActor(g, step);
  const roleId = step.character || actor?.roleId || STEP_ROLE[step.step] || null;
  const role = roleId ? g.script.characters[roleId] : null;
  const mis = role ? (RULES_KB.poisoningAndDrunkenness?.formatExamples || {})[role.name] : null;
  const tips = (RULES_KB.setupPrinciples || []).slice(0, 1).join('');
  return {
    day: g.day, step: step.label,
    awake: role ? `${role.name}（${typeLabel(role.type)} · ${role.alignment==='good'?'善良':'邪恶'}）` : '按官方夜序表确认该步骤唤醒对象',
    ability: role?.ability || '依剧本规则与魔典状态裁定本步骤',
    misinfoFormat: mis || '若该玩家醉酒/中毒，给出符合其能力格式的错误信息，且与已记录账本保持一致',
    guidance: step.step === 'guide'
      ? '黎明播报：只宣布黄昏与现在生死状态发生变化的玩家，不说明死因，不公开角色。'
      : `按夜序唤醒对应玩家，完成能力结算；${mis ? '错误信息格式：'+mis+'。' : ''}${role?.notes ? '注意：'+role.notes+'。' : ''}`
  };
}
function executeNightStep(g) {
  if (g.phase !== 'night') throw new Error('当前不是夜晚');
  if (g.night.awaiting) throw new Error('正在等待玩家行动');
  if (g.night.stepIndex >= g.night.steps.length) throw new Error('夜晚步骤已全部执行完毕');
  const step = g.night.steps[g.night.stepIndex];
  const s = step.step;
  // 未实现自动化的剧本步骤 → 生成说书人裁定卡，按序引导而不泄露具体身份
  if (step.guide || !AUTO_STEPS.has(s)) {
    const card = buildGuideCard(g, step);
    if (!g.storytellerCards) g.storytellerCards = [];
    g.storytellerCards.push(card);
    pushPublic(g, `【说书人】按夜序进行：${step.label}`, 'system');
    g.night.stepIndex++;
    return { label: step.label, card, done: true };
  }
  let actor = resolveActor(g, step);
  // 酒鬼：以为自己是某个镇民身份；该身份不在场时，说书人仍要唤醒来「假演」并给错误信息
  if (!actor && STEP_ROLE[s]) {
    const fake = g.players.find(p => p.alive && p.drunk && p.displayedRoleId === STEP_ROLE[s]);
    if (fake) actor = fake;
  }
  // 死亡会让玩家立即失去能力；但中毒/醉酒玩家仍要照常被唤醒并「表演」，只是能力无效（说书人不能暴露其状态）
  const allowed = p => p && p.alive;
  const targetOptions = () => g.players.filter(p => p.alive).map(p => ({ id: p.id, name: p.name, seat: p.seat }));

  // 若步骤指定了角色且该角色不在场或已死亡，自动跳过
  if (step.character && !allowed(actor)) { g.night.stepIndex++; return { skipped: true, label: step.label }; }
  // 自动步骤若对应角色不在场或已死亡，安全跳过（例如厨师/恶魔不在场或已被猎手击杀）
  if (s !== 'minion_group' && AUTO_STEPS.has(s) && !actor) {
    g.night.stepIndex++; return { skipped: true, label: step.label };
  }
  // 公共能力不依赖角色的特殊步骤单独判断
  if (s === 'minion_group') {
    const evil = g.players.filter(p => charOf(g, p).alignment === 'evil');
    const demon = evil.find(p => charOf(g, p).type === 'demon');
    const minions = evil.filter(p => charOf(g, p).type === 'minion');
    if (g.players.length >= 7) {
      for (const m of minions) {
        pushPrivate(g, m.id, `【首夜·邪恶阵营】你的恶魔是：${demon ? demon.name + '(' + demon.seat + '号)' : '未知'}\n你的邪恶队友：${minions.filter(x => x.id !== m.id).map(x => x.name + '(' + x.seat + '号)').join('、') || '无'}`, 'night');
      }
      if (demon) pushPrivate(g, demon.id, `【首夜·邪恶阵营】你的爪牙：${minions.map(x => x.name + '(' + x.seat + '号)').join('、') || '无'}`, 'night');
      g.night.events.push('邪恶阵营已互认（7人及以上）');
    } else {
      for (const e of evil) pushPrivate(g, e.id, '【首夜·邪恶阵营】本局不足 7 人，按官方规则邪恶阵营互不相识。', 'night');
      g.night.events.push('5-6人局：邪恶阵营不互认');
    }
    g.evilChatOpen = g.players.length >= 7;
    g.night.stepIndex++;
    return { label: step.label, done: true };
  }
  if (s === 'imp_info') {
    const notInPlay = Object.entries(g.script.characters)
      .filter(([id, c]) => c.alignment === 'good' && !g.players.some(p => p.roleId === id))
      .map(([, c]) => c.name);
    pushPrivate(g, actor.id, `【首夜·恶魔情报】不在场的善良角色：${shuffle(notInPlay).slice(0, 3).join('、')}`, 'night');
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'washerwoman') {
    const towns = shuffle(g.players.filter(p => charOf(g, p).type === 'townsfolk'));
    const others = shuffle(g.players.filter(p => p.id !== towns[0]?.id));
    if (towns[0] && others[0]) {
      const truth = `【首夜·洗衣妇】${towns[0].name}(${towns[0].seat}号) 与 ${others[0].name}(${others[0].seat}号) 中，有一位是【${charOf(g, towns[0]).name}】。`;
      const lieRole = misinfo(g, actor, 'washerwoman', () => {
        const wrong = Object.values(g.script.characters).filter(c => c.type === 'townsfolk' && c.name !== charOf(g, towns[0]).name);
        return pick(wrong).name;
      });
      const lie = `【首夜·洗衣妇】${towns[0].name}(${towns[0].seat}号) 与 ${others[0].name}(${others[0].seat}号) 中，有一位是【${lieRole}】。`;
      pushPrivate(g, actor.id, isIncapacitated(actor) ? lie : truth, 'night');
    }
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'librarian') {
    const outs = shuffle(g.players.filter(p => charOf(g, p).type === 'outsider'));
    const others = shuffle(g.players.filter(p => p.id !== outs[0]?.id));
    if (!outs[0]) pushPrivate(g, actor.id, '【首夜·图书管理员】本局没有外来者。', 'night');
    else {
      const text = `【首夜·图书管理员】${outs[0].name}(${outs[0].seat}号) 与 ${others[0].name}(${others[0].seat}号) 中，有一位是外来者【${charOf(g, outs[0]).name}】。`;
      pushPrivate(g, actor.id, isIncapacitated(actor) ? '【首夜·图书管理员】本局没有外来者。' : text, 'night');
    }
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'investigator') {
    const mins = shuffle(g.players.filter(p => charOf(g, p).type === 'minion'));
    const others = shuffle(g.players.filter(p => p.id !== mins[0]?.id));
    if (mins[0] && others[0]) {
      const text = `【首夜·调查员】${mins[0].name}(${mins[0].seat}号) 与 ${others[0].name}(${others[0].seat}号) 中，有一位是爪牙【${charOf(g, mins[0]).name}】。`;
      pushPrivate(g, actor.id, isIncapacitated(actor) ? '【首夜·调查员】本局没有爪牙。' : text, 'night');
    }
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'chef') {
    const order = g.players.slice().sort((a, b) => a.seat - b.seat);
    let pairs = 0;
    for (let i = 0; i < order.length; i++) if (registersAsEvil(g, order[i]) && registersAsEvil(g, order[(i + 1) % order.length])) pairs++;
    const fakePairs = misinfo(g, actor, 'chef', [0,1,2,3].filter(x => x !== pairs));
    pushPrivate(g, actor.id, `【首夜·厨师】相邻而坐的邪恶玩家共有 ${isIncapacitated(actor) ? fakePairs : pairs} 对。`, 'night');
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'empath') {
    const nb = seatNeighbors(g, actor);
    const count = nb.filter(p => registersAsEvil(g, p)).length;
    const fakeCount = misinfo(g, actor, 'empath:' + g.day, [0,1,2].filter(x => x !== count));
    pushPrivate(g, actor.id, `【第${g.day}夜·共情者】你左右两侧存活玩家中有 ${isIncapacitated(actor) ? fakeCount : count} 名邪恶玩家。`, 'night');
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'undertaker') {
    const ex = g.night.executedToday;
    const text = ex ? `【第${g.day}夜·送葬者】今天白天被处决的 ${ex.name} 是【${charOf(g, ex).name}】。` : `【第${g.day}夜·送葬者】今天白天无人被处决。`;
    pushPrivate(g, actor.id, isIncapacitated(actor) ? `【第${g.day}夜·送葬者】今天白天无人被处决。` : text, 'night');
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'spy') {
    const roster = g.players.slice().sort((a, b) => a.seat - b.seat).map(p => `${p.seat}号 ${p.name}：${charOf(g, p).name}${p.alive ? '' : '（死亡）'}`).join('\n');
    pushPrivate(g, actor.id, `【第${g.day}夜·间谍·全场魔典】\n${roster}\n\n今夜已发生：${g.night.events.join('；') || '无'}`, 'night');
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'scarlet_woman') {
    // 恶魔今夜死亡时，满足条件则猩红女巫继任；新恶魔当夜不再额外击杀
    const promoted = tryScarletWoman(g);
    g.night.stepIndex++;
    return promoted ? { label: step.label, promoted: true } : { skipped: true, label: step.label };
  }
  if (s === 'ravenkeeper') {
    const rk = g.players.find(p => p.roleId === 'ravenkeeper');
    if (rk && !rk.alive && g.night.killedTonight.includes(rk.id) && !isIncapacitated(rk)) {
      g.night.awaiting = { step: s, label: step.label, playerId: rk.id,
        prompt: '你在夜晚死去，请选择一名玩家得知其真实身份', options: targetOptions() };
      return { awaiting: rk.id, label: step.label };
    }
    g.night.stepIndex++; return { skipped: true, label: step.label };
  }
  // 需要玩家行动的步骤
  if (nightStepRequiresInput(s)) {
    let prompt = step.label;
    let opts = targetOptions();
    let pid = actor.id;
    if (s === 'poison') prompt = '选择一名玩家，使其中毒至下次入夜';
    if (s === 'fortune_teller') { prompt = '选择两名玩家，得知其中是否有恶魔'; opts = opts.filter(o => o.id !== actor.id); }
    if (s === 'monk') { prompt = '选择除自己以外的一名玩家保护，今晚恶魔能力对他无效'; opts = opts.filter(o => o.id !== actor.id); }
    if (s === 'imp_kill') prompt = '选择一名玩家杀死（选择自己将传给一名爪牙）';
    if (s === 'scarlet_woman_kill') { prompt = '你已成为新恶魔，选择一名玩家杀死'; pid = actor.id; }
    if (s === 'butler') { prompt = '选择除自己以外的一名玩家作为主人'; opts = opts.filter(o => o.id !== actor.id); }
    g.night.awaiting = { step: s, label: step.label, playerId: pid, prompt, options: opts, count: s === 'fortune_teller' ? 2 : 1 };
    return { awaiting: pid, label: step.label, prompt };
  }
  g.night.stepIndex++;
  return { skipped: true, label: step.label };
}

function submitNightAction(g, playerId, targetIds) {
  if (!g.night.awaiting) throw new Error('当前没有待执行的行动');
  if (g.night.awaiting.playerId !== playerId) throw new Error('还不是你行动');
  const a = g.night.awaiting;
  const ids = Array.isArray(targetIds) ? targetIds : [targetIds];
  const expect = a.count || 1;
  if (ids.length !== expect) throw new Error(`需选择 ${expect} 名玩家`);
  const targets = ids.map(id => g.players.find(p => p.id === id));
  if (targets.some(t => !t || !t.alive)) throw new Error('目标必须是存活玩家');
  const actor = g.players.find(p => p.id === playerId);
  if ((a.step === 'monk' || a.step === 'butler') && targets[0].id === actor.id)
    throw new Error('该能力不能选择自己');
  if (a.step === 'fortune_teller' && targets[0].id === targets[1].id)
    throw new Error('占卜师需选择两名不同的玩家');
  const incap = isIncapacitated(actor);
  if (a.step === 'poison') {
    if (!incap) targets[0].poisoned = true;
    g.night.events.push(incap ? `投毒者选择了 ${targets[0].name}（能力未生效）` : `投毒者毒了 ${targets[0].name}`);
    pushPrivate(g, actor.id, `【投毒者】你已对 ${targets[0].name}(${targets[0].seat}号) 下毒。`, 'night');
  } else if (a.step === 'fortune_teller') {
    const yes = targets.some(t => registersAsDemon(g, t)) || targets.some(t => t.id === g.fortuneTellerRedHerring);
    pushPrivate(g, actor.id, `【第${g.day}夜·占卜师】你选择了 ${targets.map(t => t.name + '(' + t.seat + '号)').join(' 与 ')}，结果是：${incap ? (yes ? '否' : '是') : (yes ? '是' : '否')}。`, 'night');
    g.night.events.push(`占卜师查验了 ${targets.map(t => t.name).join('、')}`);
  } else if (a.step === 'monk') {
    if (!incap) targets[0].protected = true;
    g.night.events.push(incap ? `僧侣选择了 ${targets[0].name}（能力未生效）` : `僧侣守护了 ${targets[0].name}`);
    pushPrivate(g, actor.id, `【僧侣】今夜你守护了 ${targets[0].name}(${targets[0].seat}号)。`, 'night');
  } else if (a.step === 'imp_kill' || a.step === 'scarlet_woman_kill') {
    resolveDemonKill(g, actor, targets[0]);
  } else if (a.step === 'ravenkeeper') {
    pushPrivate(g, actor.id, `【渡鸦看守者】${targets[0].name}(${targets[0].seat}号) 的真实身份是【${charOf(g, targets[0]).name}】。`, 'night');
  } else if (a.step === 'butler') {
    actor.masterId = targets[0].id;
    pushPrivate(g, actor.id, `【管家】你的主人是 ${targets[0].name}(${targets[0].seat}号)。`, 'night');
  }
  g.night.awaiting = null;
  g.night.stepIndex++;
  saveGames();
  return { ok: true };
}

function resolveDemonKill(g, demon, target) {
  let killed = null;
  if (isIncapacitated(demon)) {
    // 恶魔中毒/醉酒：今晚的击杀不生效，但对外不解释原因
    g.night.events.push(`${demon.name} 的攻击未造成死亡`);
    return;
  }
  if (target.protected) {
    g.night.events.push(`${demon.name} 攻击 ${target.name}，但被僧侣守护`);
  } else if (target.roleId === 'soldier' && !isIncapacitated(target)) {
    g.night.events.push(`${demon.name} 攻击 ${target.name}，但士兵免疫`);
  } else if (target.roleId === 'mayor' && !isIncapacitated(target)) {
    // 镇长：夜晚将死时可改由另一名玩家代死（说书人可选择不触发；此处采用「有替代者则转移」策略）
    const alt = g.players.filter(p => p.alive && p.id !== target.id && p.id !== demon.id);
    if (alt.length) {
      const sub = pick(alt);
      sub.alive = false; killed = sub;
      g.night.events.push(`${demon.name} 攻击镇长，${sub.name} 替镇长死去`);
    } else {
      target.alive = false; killed = target;
      g.night.events.push(`${demon.name} 杀死了 ${target.name}`);
    }
  } else {
    target.alive = false; killed = target;
    g.night.events.push(`${demon.name} 杀死了 ${target.name}`);
  }
  if (killed) g.night.killedTonight.push(killed.id);
  // 小恶魔自杀 → 5 人及以上时优先由健康的猩红女巫继任，否则任一健康爪牙继任
  if (demon.roleId === 'imp' && target.id === demon.id && killed) {
    const aliveMinions = g.players.filter(p => p.alive && charOf(g, p).type === 'minion' && !isIncapacitated(p));
    const sw = aliveMinions.find(p => p.roleId === 'scarlet_woman');
    const minion = (sw && g.players.filter(p => p.alive).length >= 5) ? sw : aliveMinions[0];
    if (minion) {
      minion.roleId = 'imp';
      minion.turnsDemon = true;
      pushPrivate(g, minion.id, '【小恶魔继任】原小恶魔自杀，你成为新的小恶魔！', 'night');
      pushPrivate(g, minion.id, `【你的角色】小恶魔（邪恶阵营）\n${g.script.characters.imp.ability}`, 'role');
      broadcastStatus(g, '【说书人】镇上传来一声惊呼，邪恶的力量转移了……', 'system');
    }
  }
}

function finishNight(g) {
  if (g.phase !== 'night') throw new Error('当前不是夜晚');
  if (g.night.awaiting) throw new Error('仍有玩家未完成夜晚行动');
  if (g.night.stepIndex < g.night.steps.length)
    throw new Error(`夜晚顺序尚未执行完毕，还剩 ${g.night.steps.length - g.night.stepIndex} 步`);
  const alive = g.players.filter(p => p.alive);
  const dead = g.night.killedTonight.map(id => g.players.find(p => p.id === id)).filter(Boolean);
  let summary;
  if (dead.length) summary = `【第 ${g.day} 夜 · 黎明】昨夜死亡：${dead.map(p => p.name + '(' + p.seat + '号)').join('、')}。死者角色不公开。`;
  else summary = `【第 ${g.day} 夜 · 黎明】昨夜是平安夜，无人死亡。`;
  broadcastStatus(g, summary, 'dawn');
  // 只在黎明清除僧侣守护；中毒持续到下一个黄昏（入夜）才失效
  for (const p of g.players) {
    p.protected = false;
    if (p.roleId === 'gossip') p.abilityUsed = false;
  }
  g.phase = 'day';
  g.dayState = { mode: 'free', speechOrder: g.players.filter(p => p.alive).sort((a, b) => a.seat - b.seat).map(p => p.id),
    speechIndex: -1, speechEndsAt: null, speeches: [], nominations: [], currentNomination: null,
    executed: null, usedSlayer: false, publicActions: [], onBlock: null, tieFloor: null };
  g.log.push({ at: Date.now(), text: summary });
  tryScarletWoman(g);
  checkWin(g);
  saveGames();
  return { summary, dead: dead.map(p => ({ id: p.id, name: p.name, seat: p.seat })) };
}

// ---------------- 白天流程 ----------------
function startSpeechPhase(g) {
  if (g.phase !== 'day') throw new Error('只有白天可以进行轮流发言');
  g.dayState.mode = 'speech';
  // 死亡玩家仍可发言：按当前圆桌座次给所有人一轮发言机会
  g.dayState.speechOrder = g.players.slice().sort((a, b) => a.seat - b.seat).map(p => p.id);
  g.dayState.speechIndex = 0;
  g.dayState.speeches = [];
  nextSpeech(g);
}
function nextSpeech(g) {
  const order = g.dayState.speechOrder;
  if (g.dayState.speechIndex < 0) g.dayState.speechIndex = 0;
  if (g.dayState.speechIndex >= order.length) {
    g.dayState.mode = 'free';
    g.dayState.speechEndsAt = null;
    broadcastStatus(g, '【轮流发言结束】现在进入自由发言与提名阶段。', 'system');
    return;
  }
  const cur = g.players.find(p => p.id === order[g.dayState.speechIndex]);
  if (!cur) { g.dayState.speechIndex++; return nextSpeech(g); }
  g.dayState.speechEndsAt = Date.now() + g.settings.speechSeconds * 1000;
  broadcastStatus(g, `【轮流发言】现在由 ${cur.name}(${cur.seat}号${cur.alive ? '' : '·已死亡'}）发言，限时 ${g.settings.speechSeconds} 秒。`, 'speech');
}
function finishSpeech(g, playerId) {
  const curId = g.dayState.speechOrder[g.dayState.speechIndex];
  if (curId !== playerId) throw new Error('当前不是你的发言轮次');
  g.dayState.speechIndex++;
  nextSpeech(g);
}
function speak(g, playerId, text) {
  const p = g.players.find(x => x.id === playerId);
  if (g.phase === 'night') throw new Error('夜晚请保持安静，不要讨论与当晚有关的内容；有问题可私聊说书人');
  if (!text || !text.trim()) throw new Error('发言内容不能为空');
  pushPublic(g, text.trim(), 'speech', { playerId, name: p.name, seat: p.seat, alive: p.alive });
}
function startNominationPhase(g) {
  g.dayState.mode = 'nomination';
  broadcastStatus(g, '【提名阶段】每人每天可提名一次、被提名一次。可提名自己或已死亡玩家。', 'system');
}
function nominate(g, nominatorId, nomineeId, reason = '') {
  if (g.phase !== 'day') throw new Error('只有白天可以发起提名');
  if (g.dayState.currentNomination && !g.dayState.currentNomination.settled)
    throw new Error('上一项提名的投票尚未结束，同一时间只能有一名玩家被提名');
  const nom = g.players.find(p => p.id === nominatorId);
  const target = g.players.find(p => p.id === nomineeId);
  if (!nom) throw new Error('提名者不存在');
  if (!nom.alive) throw new Error('死亡玩家不能发起提名');
  if (!target) throw new Error('目标不存在');
  if (g.dayState.nominations.some(n => n.nominatorId === nominatorId)) throw new Error('今天你已提名过一次');
  if (g.dayState.nominations.some(n => n.nomineeId === nomineeId)) throw new Error('该玩家今天已被提名过');
  // 贞洁者：首次被提名且提名者是镇民 → 提名者立即处决，白天立刻结束（死亡玩家失去能力，不触发）
  if (target.alive && target.roleId === 'virgin' && !target.abilityUsed && !isIncapacitated(target) && charOf(g, nom).type === 'townsfolk') {
    target.abilityUsed = true;
    pushPublic(g, `【公开能力】${target.name}(${target.seat}号) 亮出【贞洁者】！提名者 ${nom.name}(${nom.seat}号) 立即被处决，今日白天结束。`, 'public');
    nom.alive = false;
    g.dayState.executed = nom;
    g.dayState.publicActions.push({ type: 'virgin', actorId: target.id, targetId: nom.id });
    g.night.executedToday = nom;
    checkWin(g);
    if (!g.winner) beginNight(g, false);
    return { virgin: true, executed: nom.name };
  }
  // 官方规则：提名者默认投出赞成票
  const obj = { nominatorId, nomineeId, reason, votes: { [nominatorId]: true }, settled: false };
  g.dayState.nominations.push(obj);
  g.dayState.currentNomination = obj;
  pushPublic(g, `【提名】${nom.name}(${nom.seat}号) 提名 ${target.name}(${target.seat}号)${reason ? '：' + reason : ''}。提名者默认赞成；请被提名人辩护，随后开始投票。`, 'nomination');
  return { nomination: obj };
}
function castVote(g, voterId, nomineeId, vote) {
  if (g.phase !== 'day') throw new Error('只有白天可以投票');
  const n = g.dayState.currentNomination;
  if (!n || n.settled) throw new Error('当前没有进行中的投票');
  if (n.nomineeId !== nomineeId) throw new Error('投票目标不匹配');
  const v = g.players.find(p => p.id === voterId);
  if (!v) throw new Error('投票者不存在');
  if (voterId === n.nominatorId && vote === false) throw new Error('提名者默认投赞成票');
  if (!v.alive) {
    if (!v.ghostVote) throw new Error('你的幽灵票已用完');
    if (vote) v.ghostVote = false;
  }
  const butler = g.players.find(p => p.roleId === 'butler' && p.alive && !isIncapacitated(p));
  if (butler && butler.id === voterId && butler.masterId) {
    const masterVote = n.votes[butler.masterId];
    if (masterVote === undefined) throw new Error('需等主人投票后，管家才能投票');
    if (masterVote !== vote) throw new Error('管家必须与主人投同一方向');
  }
  n.votes[voterId] = !!vote;
  return { votes: Object.keys(n.votes).length };
}
function settleVote(g) {
  if (g.phase !== 'day') throw new Error('只有白天可以结算投票');
  const n = g.dayState.currentNomination;
  if (!n || n.settled) throw new Error('没有待结算的投票');
  const yea = Object.values(n.votes).filter(Boolean).length;
  const alive = g.players.filter(p => p.alive).length;
  const threshold = Math.ceil(alive / 2);
  n.settled = true;
  n.yea = yea;
  n.threshold = threshold;
  const target = g.players.find(p => p.id === n.nomineeId);
  if (!g.dayState.onBlock) g.dayState.onBlock = null;
  if (g.dayState.tieFloor === undefined) g.dayState.tieFloor = null;
  let verdict = '';
  if (yea < threshold) {
    n.passed = false;
    verdict = `未达门槛（需 ≥ ${threshold} 票），不进入待定区。`;
  } else {
    n.passed = true;
    const cur = g.dayState.onBlock;
    if (cur) {
      const curName = g.players.find(p => p.id === cur.nomineeId)?.name || '待定玩家';
      if (yea > cur.votes) {
        n.onBlock = true;
        g.dayState.onBlock = { nominationId: n.nomineeId, nomineeId: n.nomineeId, votes: yea };
        verdict = `超过当前待定玩家 ${curName} 的 ${cur.votes} 票 → ${target.name} 成为新的唯一待处决人选。`;
      } else if (yea === cur.votes) {
        n.onBlock = false;
        g.dayState.tieFloor = yea;
        g.dayState.onBlock = null;
        verdict = `与当前待定玩家 ${curName} 同为 ${yea} 票 → 平票，两人均不处决；之后需超过 ${yea} 票才能待定。`;
      } else {
        n.onBlock = false;
        verdict = `低于当前待定玩家 ${curName} 的 ${cur.votes} 票 → 不改变待定人选。`;
      }
    } else if (g.dayState.tieFloor !== null && yea <= g.dayState.tieFloor) {
      n.onBlock = false;
      verdict = `未超过此前平票的 ${g.dayState.tieFloor} 票 → 不进入待定区。`;
    } else {
      n.onBlock = true;
      g.dayState.tieFloor = null;
      g.dayState.onBlock = { nominationId: n.nomineeId, nomineeId: n.nomineeId, votes: yea };
      verdict = `达门槛且为当前最高票 → 进入待定区，成为唯一待处决人选。`;
    }
  }
  n.onBlock = !!n.onBlock;
  pushPublic(g, `【投票结果】关于 ${target.name}：${yea} 票赞成 / ${alive} 人存活，门槛 ${threshold} 票 → ${verdict}`, 'vote');
  return n;
}
// 猩红女巫：恶魔以任何方式死亡时（处决/猎手/夜晚），若场上存活 5 人及以上且女巫健康，则她成为新恶魔
function tryScarletWoman(g) {
  if (g.players.some(p => p.alive && charOf(g, p).type === 'demon')) return false;
  const sw = g.players.find(p => p.alive && p.roleId === 'scarlet_woman' && !isIncapacitated(p));
  if (!sw || g.players.filter(p => p.alive).length < 5) return false;
  const impEntry = Object.entries(g.script.characters).find(([id]) => id === 'imp')
    || Object.entries(g.script.characters).find(([, c]) => c.type === 'demon');
  if (!impEntry) return false;
  sw.roleId = impEntry[0];
  sw.promotedFrom = 'scarlet_woman';
  pushPrivate(g, sw.id, '【猩红女巫】恶魔已死，你成为新的恶魔（小恶魔）！', 'night');
  pushPrivate(g, sw.id, `【你的角色】小恶魔（邪恶阵营）\n${impEntry[1].ability}`, 'role');
  broadcastStatus(g, '【说书人】镇上的邪恶仍在延续……', 'system');
  g.log.push({ at: Date.now(), text: '说书人：猩红女巫继任成为新的恶魔' });
  return true;
}

function executeNominee(g, nomineeId) {
  if (g.winner) throw new Error('对局已结束');
  if (g.phase !== 'day') throw new Error('只有白天可以处决');
  const block = g.dayState.onBlock;
  if (!block || block.nomineeId !== nomineeId)
    throw new Error('只能处决当前待定区中唯一最高票的玩家');
  const target = g.players.find(p => p.id === nomineeId);
  if (!target) throw new Error('目标不存在');
  // 记录今日处决者（送葬者需要）；被提名的玩家可能是已死亡玩家
  g.dayState.executed = target;
  g.night.executedToday = target;
  let diedNow = false;
  if (target.alive) {
    target.alive = false;
    diedNow = true;
    pushPublic(g, `【处决】${target.name}(${target.seat}号) 被处决死亡。角色不公开，仍可发言并保留一次幽灵票。`, 'execution');
    // 圣徒被处决（且能力生效）→ 邪恶立刻获胜
    if (target.roleId === 'saint' && !isIncapacitated(target)) {
      return { executed: target.name, winner: finishGame(g, 'evil', '圣徒被处决，邪恶阵营获胜'), phase: g.phase };
    }
  } else {
    pushPublic(g, `【处决】${target.name}(${target.seat}号) 早已死亡，本次处决不再产生新的死亡。`, 'execution');
  }
  // 若处决的是恶魔，先看猩红女巫是否继任，再判定胜负
  if (diedNow) tryScarletWoman(g);
  checkWin(g);
  // 官方：处决结束后，白天立即结束，直接进入夜晚
  if (!g.winner) beginNight(g, false);
  else saveGames();
  return { executed: target.name, winner: g.winner, phase: g.phase };
}

// 提名阶段结束：待定区有人则必须处决；无人待定（全未过半或最高票平票）则今日无人处决并入夜
function finishNominations(g) {
  if (g.winner) throw new Error('对局已结束');
  if (g.phase !== 'day') throw new Error('只有白天可以结束提名');
  const cn = g.dayState.currentNomination;
  if (cn && !cn.settled) throw new Error('当前提名的投票尚未结算');
  const block = g.dayState.onBlock;
  if (block) return executeNominee(g, block.nomineeId);
  pushPublic(g, '【提名结束】今日无人进入待定区（均未过半或最高票平票），无人被处决，白天结束进入夜晚。', 'system');
  endDay(g);
  return { executed: null, winner: g.winner, phase: g.phase };
}

function endDay(g) {
  if (g.winner) return;
  if (g.phase !== 'day') throw new Error('当前不是白天');
  // 镇长：白天结束时若恰有 3 名玩家存活且今天无人被处决，善良阵营获胜（须在白天结束而非黎明判定）
  if (!g.dayState.executed) {
    const alive = g.players.filter(p => p.alive);
    const mayor = alive.find(p => p.roleId === 'mayor');
    if (mayor && !isIncapacitated(mayor) && alive.length === 3) {
      finishGame(g, 'good', '镇长达成胜利条件（仅剩 3 名存活玩家且今日无人被处决）');
      return;
    }
  }
  beginNight(g, false);
}
function usePublicAbility(g, playerId, targetId, declaration = '', options = {}) {
  if (g.phase !== 'day') throw new Error('公开能力只能在白天使用');
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  if (!p.alive) throw new Error('死亡玩家已失去能力');
  // 酒鬼会以为自己拥有假身份的公开能力；说书人必须配合演出
  const shown = p.drunk && p.displayedRoleId ? g.script.characters[p.displayedRoleId] : charOf(g, p);
  const ability = shown.publicAbility;
  if (!ability) throw new Error('你没有可用的白天公开能力');
  const action = ability.action;
  if (action !== 'gossip' && p.abilityUsed) throw new Error('本局能力已使用');
  const incap = isIncapacitated(p); // 中毒/醉酒：照常公开宣布，但能力不生效，绝不能报错暴露状态
  if (action === 'slayer') {
    const t = g.players.find(x => x.id === targetId);
    if (!t) throw new Error('请选择一名目标');
    p.abilityUsed = true;
    const isDemon = !incap && t.alive && registersAsDemon(g, t);
    if (isDemon) {
      t.alive = false;
      pushPublic(g, `【公开能力·猎手】${p.name}(${p.seat}号) 公开宣布使用猎手能力，选择了 ${t.name}(${t.seat}号)！${t.name} 是恶魔，立即死亡！`, 'public');
      tryScarletWoman(g);
    } else pushPublic(g, `【公开能力·猎手】${p.name}(${p.seat}号) 公开宣布使用猎手能力，选择了 ${t.name}(${t.seat}号)……无事发生。`, 'public');
    if (declaration) speak(g, playerId, declaration);
    g.dayState.publicActions.push({ type:'slayer', actorId:p.id, targetId:t.id, hit:isDemon });
    checkWin(g);
    return { hit:isDemon, text: isDemon ? '命中恶魔！' : '无事发生' };
  }
  if (action === 'gossip') {
    const claim = String(declaration || '').trim();
    if (!claim) throw new Error('请填写公开声明');
    speak(g, playerId, `【造谣者声明】${claim}`);
    pushPublic(g, `【公开能力·造谣者】${p.name}(${p.seat}号) 公开声明：「${claim}」。声明真伪由说书人裁定；若正确且能力生效，今晚将有一名玩家死亡。`, 'public');
    g.dayState.publicActions.push({ type:'gossip', actorId:p.id, declaration:claim, incap });
    return { text:'声明已公开，请说书人裁定真伪' };
  }
  if (action === 'juggler') {
    const claim = String(declaration || '').trim();
    if (!claim) throw new Error('请填写公开猜测（最多五项，如：3号占卜师、5号士兵）');
    p.abilityUsed = true;
    speak(g, playerId, `【公开能力·杂耍艺人猜测】${claim}`);
    pushPublic(g, `【公开能力·杂耍艺人】${p.name}(${p.seat}号) 公开猜测：「${claim}」。说书人将在今晚告知猜对数量。`, 'public');
    g.dayState.publicActions.push({ type:'juggler', actorId:p.id, declaration:claim, incap });
    return { text:'猜测已公开，今晚将告知猜对数量' };
  }
  const label = shown.name;
  speak(g, playerId, `【公开能力·${label}】${declaration || '我公开使用能力'}`);
  pushPublic(g, `【公开能力·${label}】${p.name}(${p.seat}号) 公开宣布使用能力：${declaration || '请见公开频道'}`, 'public');
  g.dayState.publicActions.push({ type: action, actorId: p.id, declaration, incap });
  return { text:'已公开宣布' };
}

// ---------------- 胜负判定 ----------------
function finishGame(g, winner, reason) {
  if (g.winner) return g.winner;
  g.winner = winner;
  g.winnerReason = reason;
  g.phase = 'ended';
  pushPublic(g, `【对局结束】${winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利'} —— ${reason}。`, 'end');
  g.log.push({ at: Date.now(), text: `结束：${reason}` });
  saveGames();
  return g.winner;
}
function checkWin(g) {
  if (g.winner) return g.winner;
  const alive = g.players.filter(p => p.alive);
  const demonAlive = alive.some(p => charOf(g, p).type === 'demon');
  // 先判善良：恶魔全灭；若与「仅剩两名存活」同时发生，按官方规则善良优先
  if (!demonAlive) return finishGame(g, 'good', '场上已无存活的恶魔，善良阵营获胜');
  if (alive.length <= 2) return finishGame(g, 'evil', '仅剩两名存活玩家且恶魔存活，邪恶阵营获胜');
  return null;
}

// ---------------- 私聊说书人：保密问答网关 ----------------
function askStoryteller(g, playerId, question, dryRun = false) {
  const q = (question || '').trim();
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  if (!dryRun) pushPrivate(g, playerId, q, 'ask', { from: 'player' });
  let answer;
  const asksIncap = /(我.*(中毒|醉酒)|是否(中毒|醉酒)|有没有(中毒|醉酒)|被下毒|被毒)/.test(q);
  const asksAboutMe = /(我的角色|我是什么|我是谁|我的能力|我能不能投票|我的状态|我死了吗|我还活着吗)/.test(q);
  const asksOtherIdentity = /(谁是|谁是恶魔|谁是爪牙|谁是邪恶|谁是好|身份|阵营|角色是什么|是不是恶魔|是不是爪牙|是不是邪恶|谁杀了|谁刀了|今晚杀了谁|昨晚谁|队友是谁)/.test(q);
  const isSpy = p.roleId === 'spy';
  if (asksIncap) {
    // 按官方规则：说书人不会确认玩家是否中毒/醉酒，也不能让玩家借此自证
    answer = '【说书人】按官方规则，说书人不会告知玩家自己是否中毒或醉酒，也不会确认你的能力是否生效。请按你获得的信息继续行动。';
  } else if (asksAboutMe) {
    const shown = p.drunk && p.displayedRoleId ? g.script.characters[p.displayedRoleId] : charOf(g, p);
    const status = [p.alive ? '存活' : '死亡', p.abilityUsed ? '能力已使用' : ''].filter(Boolean).join(' / ');
    answer = `【说书人】你的角色是【${shown.name}】。能力：${shown.ability}。当前状态：${status}。`;
  } else if (asksOtherIdentity && !isSpy) {
    answer = '【说书人】我不能透露任何玩家的身份、阵营或夜间行动对象，即使你已经死亡。你可以询问规则、自己角色的能力运作方式，或请我解释某个术语。';
  } else if (/(建议|怎么玩|策略|该不该|怎么打)/.test(q)) {
    answer = p.profile?.level === 'newbie'
      ? '【说书人·新人帮助】可以先把你拿到的信息如实分享给信任的人，多听少下结论；血染钟楼里死亡不代表出局，死者仍可讨论并投出最后一次幽灵票。信息冲突时，可能是醉酒、中毒或有人在撒谎。具体身份我不能透露。'
      : '【说书人】我只解答规则与能力裁定，不提供策略建议（按官方规则，策略建议仅限新人玩家）。';
  } else if (/(公开能力|公开触发|猎手|造谣者|月之子|杂耍艺人|呆瓜|贞洁者)/.test(q)) {
    const pa = RULES_KB.publicAbilities || {};
    const lines = Object.entries(pa).filter(([k,v]) => v && typeof v === 'object' && v.role)
      .map(([,v]) => `· ${v.role}（${v.script}·${v.type}｜${v.trigger}）：${v.action}`);
    answer = `【说书人·公开触发能力大全】\n${lines.join('\n')}\n注：玩家可伪装成公开能力角色，说书人须配合表演，因此「无事发生」不能自证身份。`;
  } else if (/(中毒|醉酒|错误信息|假信息|一致性)/.test(q)) {
    const layers = (RULES_KB.poisoningAndDrunkenness?.fourLayers || []).join('\n');
    answer = `【说书人·中毒/醉酒机制】中毒与醉酒效果一致，仅成因不同：玩家不会自知。\n${layers}\n一致性：同一玩家的能力假信息整局保持自洽（见假信息账本）。`;
  } else if (/(配角|配牌|平衡|信息位|高神|座次)/.test(q)) {
    answer = `【说书人·配牌规律】\n${(RULES_KB.setupPrinciples || []).slice(0,5).map((x,i)=>`${i+1}. ${x}`).join('\n')}`;
  } else {
    // 知识库检索（角色能力、作用、错误信息格式、相克与配角提示）
    let hit = ROLE_KB.roles.find(r => q === r.name || q.toLowerCase() === r.en?.toLowerCase());
    if (!hit) hit = ROLE_KB.roles.find(r => q.includes(r.name) || q.toLowerCase().includes(r.en?.toLowerCase()));
    if (hit) {
      answer = `【说书人·角色知识】${hit.name}（${hit.en}，${typeLabel(hit.type)}，${hit.alignment==='good'?'善良':'邪恶'}，${hit.script}）\n能力：${hit.ability}\n功能定位：${(hit.functions||[]).join(' / ')}\n对说书人的提示：${hit.notes}`;
      if (hit.misinfoFormat && hit.misinfoFormat !== '无' && hit.misinfoFormat !== '不适用')
        answer += `\n醉酒/中毒错误信息格式：${hit.misinfoFormat}`;
    }
    else if (/(投票|提名|处决|过半|平票|幽灵票)/.test(q)) answer = '【说书人·规则】每个白天每人可提名一次、被提名一次。得票达到存活人数一半（向上取整）且唯一最高的玩家被处决，平票则无人处决。死亡玩家仍可发言并保留一次幽灵票，角色不公开。';
    else if (/(夜晚|顺序|首夜|平安夜|黎明)/.test(q)) answer = `【说书人·规则】本剧本夜晚顺序：${(g.phase === 'night' ? g.night.steps : g.script.nightOrder.other).map(s => s.label).join(' → ')}。首夜无死亡。`;
    else if (/(胜利|赢|输)/.test(q)) answer = `【说书人·规则】善良：${g.script.rules.goodWin}。邪恶：${g.script.rules.evilWin}。同时满足时善良获胜。`;
    else {
      const kb = searchKnowledge(q);
      if (kb.length) answer = `【说书人·知识检索】\n${kb.slice(0,3).map(x => x.kind === 'role' ? `· ${x.data.name}：${x.data.ability}（${x.data.notes}）` : `· ${x.data}`).join('\n')}`;
      else answer = '【说书人】我没有理解这个问题。你可以问我：某个角色的能力/作用、公开触发能力大全、中毒醉酒错误信息格式、配角规律、提名投票规则、夜晚顺序，或你自己的角色与状态。我不会回答涉及其他玩家身份的问题。';
    }
  }
  if (!dryRun) { pushPrivate(g, playerId, answer, 'answer', { from: 'storyteller' }); saveGames(); }
  return answer;
}
function typeLabel(t) { return { townsfolk: '村民', outsider: '外来者', minion: '爪牙', demon: '恶魔' }[t] || t; }

// ---------------- 权限网关：玩家视图 ----------------
function getPlayerView(g, playerId) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('无效玩家身份');
  const shown = p.drunk && p.displayedRoleId ? g.script.characters[p.displayedRoleId] : charOf(g, p);
  const privAll = g.messages.private[playerId] || [];
  const view = {
    id: g.id, roomName: g.roomName, script: { id: g.script.id, name: g.script.name, description: g.script.description },
    phase: g.phase, day: g.day, settings: g.settings, winner: g.winner, winnerReason: g.winnerReason,
    // 注意：assignmentReport 含「谁是什么角色」的座次建议，绝不能下发给玩家端
    me: {
      id: p.id, name: p.name, seat: p.seat, alive: p.alive, ghostVote: p.ghostVote,
      role: { id: shown.id, name: shown.name, en: shown.en, type: shown.type, alignment: shown.alignment, ability: shown.ability },
      // 按官方规则，玩家不会被告知自己是否中毒/醉酒：这里只保留玩家可自知的信息
      status: { abilityUsed: p.abilityUsed, masterId: p.masterId, isEvil: charOf(g, p).alignment === 'evil' },
      publicAbility: shown.publicAbility || null
    },
    players: g.players.slice().sort((a, b) => a.seat - b.seat).map(x => ({
      id: x.id, name: x.name, seat: x.seat, alive: x.alive, ghostVote: x.ghostVote, speaking: g.dayState.speechOrder[g.dayState.speechIndex] === x.id
    })),
    publicMessages: g.messages.public,
    privateMessages: privAll,
    // 与说书人的对话（含夜间私信、提问与回答）；玩家之间的悄悄话单独放 whispers
    storyMessages: privAll.filter(m => m.kind !== 'whisper'),
    whispers: privAll.filter(m => m.kind === 'whisper'),
    pendingAsk: (g.approvals || []).some(a => a.playerId === playerId && a.status === 'pending'),
    reviewMode: g.settings.reviewMode,
    night: { awaiting: g.night.awaiting && g.night.awaiting.playerId === playerId ? g.night.awaiting : null,
      stepLabel: g.night.steps[g.night.stepIndex]?.label || '' },
    dayState: {
      mode: g.dayState.mode, speechIndex: g.dayState.speechIndex,
      speechEndsAt: g.dayState.speechEndsAt,
      currentSpeakerId: g.dayState.speechOrder[g.dayState.speechIndex] || null,
      nominations: g.dayState.nominations.map(n => ({ nominatorId: n.nominatorId, nomineeId: n.nomineeId, yea: n.yea, passed: n.passed, onBlock: !!n.onBlock })),
      currentNomination: g.dayState.currentNomination && !g.dayState.currentNomination.settled
        ? { nominatorId: g.dayState.currentNomination.nominatorId, nomineeId: g.dayState.currentNomination.nomineeId,
            votedIds: Object.keys(g.dayState.currentNomination.votes) } : null,
      onBlock: g.dayState.onBlock ? { nomineeId: g.dayState.onBlock.nomineeId, votes: g.dayState.onBlock.votes } : null,
      tieFloor: g.dayState.tieFloor ?? null,
      executed: g.dayState.executed ? { id: g.dayState.executed.id, name: g.dayState.executed.name } : null,
      publicActions: g.dayState.publicActions
    },
    evilChat: (g.evilChatOpen && charOf(g, p).alignment === 'evil') ? g.messages.evil : null,
    evilMembers: (g.evilChatOpen && charOf(g, p).alignment === 'evil')
      ? g.players.filter(x => charOf(g, x).alignment === 'evil').map(x => ({ id: x.id, name: x.name, seat: x.seat, roleName: charOf(g, x).name })) : null
  };
  return view;
}
function getStorytellerView(g) {
  return {
    id: g.id, roomName: g.roomName, script: g.script, phase: g.phase, day: g.day,
    winner: g.winner, winnerReason: g.winnerReason, stKey: g.stKey,
    assignmentReport: g.assignmentReport, evilChatOpen: !!g.evilChatOpen,
    grimoire: g.players.slice().sort((a, b) => a.seat - b.seat).map(p => ({
      id: p.id, name: p.name, seat: p.seat, profile: p.profile,
      roleId: p.roleId, roleName: charOf(g, p).name, alignment: charOf(g, p).alignment, type: charOf(g, p).type,
      displayedRoleId: p.displayedRoleId, alive: p.alive, poisoned: p.poisoned, drunk: p.drunk,
      protected: p.protected, abilityUsed: p.abilityUsed, ghostVote: p.ghostVote, masterId: p.masterId
    })),
    night: { stepIndex: g.night.stepIndex, steps: g.night.steps, awaiting: g.night.awaiting, events: g.night.events },
    dayState: g.dayState,
    publicMessages: g.messages.public,
    storytellerCards: g.storytellerCards || [],
    misinfoCount: Object.values(g.misinfoLedger || {}).reduce((a,b)=>a+Object.keys(b).length,0),
    approvals: g.approvals || [],
    approvedLog: g.approvedLog || [],
    playerTokens: g.playerTokens || {},
    // 说书人私信面板：只包含玩家与说书人之间的对话，不暴露玩家之间的悄悄话
    privateThreads: g.players.slice().sort((a, b) => a.seat - b.seat).map(p => ({
      playerId: p.id, name: p.name, seat: p.seat, alive: p.alive,
      pending: (g.approvals || []).some(a => a.playerId === p.id && a.status === 'pending'),
      messages: (g.messages.private[p.id] || []).filter(m => ['ask', 'answer', 'storyteller', 'system'].includes(m.kind))
    })),
    evilChatVisible: g.settings.stCanViewEvilChat ? g.messages.evil : null,
    settings: g.settings,
    log: g.log
  };
}

function getGame(id) { return games.get(id); }
function persist() { saveGames(); }

// ---------------- 双端：座次、玩家对话与说书人核对 ----------------
function resolvePlayer(g, body = {}) {
  if (body.token) {
    const found = g.players.find(p => g.playerTokens[p.id] === body.token);
    if (found) return found.id;
  }
  return body.playerId;
}
function reorderSeats(g, order) {
  if (!Array.isArray(order) || order.length !== g.players.length) throw new Error('座次顺序需包含全部玩家');
  const ids = new Set(g.players.map(p => p.id));
  if (new Set(order).size !== order.length || order.some(id => !ids.has(id))) throw new Error('座次顺序无效');
  order.forEach((id, i) => { const p = g.players.find(x => x.id === id); p.seat = i + 1; });
  g.log.push({ at: Date.now(), text: '说书人按现实圆桌位置调整了座次' });
  pushPublic(g, '【说书人】已按现实座位重新排定圆桌顺序。', 'system');
  saveGames();
  return g.players.slice().sort((a, b) => a.seat - b.seat).map(p => ({ id: p.id, name: p.name, seat: p.seat }));
}
function playerChat(g, fromId, text, targetId) {
  const from = g.players.find(p => p.id === fromId);
  if (!from) throw new Error('玩家不存在');
  const msg = String(text || '').trim().slice(0, 500);
  if (!msg) throw new Error('消息不能为空');
  if (targetId && targetId !== 'all') {
    const to = g.players.find(p => p.id === targetId);
    if (!to) throw new Error('目标玩家不存在');
    const entry = { at: Date.now(), kind: 'whisper', from: from.id, fromName: from.name, to: to.id, text: msg };
    if (!g.messages.private[from.id]) g.messages.private[from.id] = [];
    if (!g.messages.private[to.id]) g.messages.private[to.id] = [];
    g.messages.private[from.id].push({ ...entry, text: `你 → ${to.seat}号 ${to.name}：${msg}` });
    g.messages.private[to.id].push({ ...entry, text: `${from.seat}号 ${from.name} → 你：${msg}` });
    g.log.push({ at: Date.now(), text: `${from.name} 私聊 ${to.name}` });
  } else {
    pushPublic(g, msg, 'speech', { playerId: from.id, name: from.name, seat: from.seat });
    g.log.push({ at: Date.now(), text: `${from.name} 公聊：${msg}` });
  }
  saveGames();
  return { ok: true };
}
function proposeApproval(g, playerId, kind, question, draft, meta = {}) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  const item = {
    id: 'A' + Date.now().toString(36) + rand(999).toString(36),
    playerId, playerName: p.name, seat: p.seat, kind, question, draft,
    status: 'pending', createdAt: Date.now(), blocked: !!meta.blocked, reason: meta.reason || ''
  };
  g.approvals.push(item);
  // 让玩家与说书人双方都能在对话记录里看到这条提问（否则玩家只看到「等待核对」）
  pushPrivate(g, playerId, question, 'ask', { from: 'player', requestKind: kind });
  pushPrivate(g, playerId, `【等待说书人回复】你的${kind === 'ability' ? '能力请求' : '提问'}已提交，AI 草稿已生成，待真人说书人确认后发送。`, 'system');
  g.log.push({ at: Date.now(), text: `${p.name} 提交${kind === 'ability' ? '能力' : '提问'}待核对：${String(question).slice(0, 60)}` });
  saveGames();
  return item;
}
function decideApproval(g, approvalId, action, finalText) {
  const item = g.approvals.find(x => x.id === approvalId);
  if (!item) throw new Error('待核对项不存在');
  if (item.status !== 'pending') throw new Error('该项已处理');
  const text = String(finalText ?? item.draft ?? '').trim();
  if (action === 'approve' || action === 'edit') {
    if (!text) throw new Error('发送内容不能为空');
    item.status = 'approved';
    item.finalText = text;
    pushPrivate(g, item.playerId, text, 'answer', { from: 'storyteller', approvalId: item.id });
    if (item.kind === 'ability' && item.public !== false) pushPublic(g, `【${item.playerName}(${item.seat}号) 公开能力】${item.question}`, 'public', { playerId: item.playerId, name: item.playerName, seat: item.seat });
    g.log.push({ at: Date.now(), text: `说书人确认发送给 ${item.playerName}：${text.slice(0, 80)}` });
  } else if (action === 'reject') {
    item.status = 'rejected';
    item.finalText = '【说书人】暂不处理此请求。';
    pushPrivate(g, item.playerId, item.finalText, 'system');
    g.log.push({ at: Date.now(), text: `说书人驳回了 ${item.playerName} 的请求` });
  } else throw new Error('无效操作');
  g.approvedLog.push({ at: Date.now(), approvalId: item.id, action, playerName: item.playerName, text: item.finalText });
  saveGames();
  return item;
}
function setEvilChatVisibility(g, visible) {
  g.settings.stCanViewEvilChat = !!visible;
  saveGames();
  return !!g.settings.stCanViewEvilChat;
}
// 说书人直接在私信里回复玩家（人工实时对话，不经过 AI 草稿）
function storytellerReply(g, playerId, text) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  const msg = String(text || '').trim().slice(0, 1000);
  if (!msg) throw new Error('消息不能为空');
  pushPrivate(g, p.id, msg, 'storyteller', { from: 'storyteller' });
  // 直接回复即视为已处理该玩家的待核对提问，避免同一问题被重复发送
  let resolved = 0;
  for (const a of g.approvals || []) {
    if (a.playerId === p.id && a.status === 'pending' && a.kind === 'ask') {
      a.status = 'answered';
      a.finalText = msg;
      a.answeredAt = Date.now();
      g.approvedLog.push({ at: Date.now(), approvalId: a.id, action: 'reply', playerName: p.name, text: msg });
      resolved++;
    }
  }
  g.log.push({ at: Date.now(), text: `说书人私信 ${p.name}：${msg.slice(0, 60)}` });
  saveGames();
  return { ok: true, resolvedPending: resolved };
}

module.exports = {
  listScripts, getScript, saveScript, validateScript,
  assignRoles, createGame, getGame, getPlayerView, getStorytellerView,
  executeNightStep, submitNightAction, finishNight,
  startSpeechPhase, finishSpeech, speak, startNominationPhase, nominate, castVote, settleVote,
  executeNominee, finishNominations, endDay, usePublicAbility, askStoryteller, pushEvil, persist,
  getKnowledge, searchKnowledge, RULES_KB, ROLE_INDEX, misinfo,
  resolvePlayer, reorderSeats, playerChat, proposeApproval, decideApproval, setEvilChatVisibility, storytellerReply
};
