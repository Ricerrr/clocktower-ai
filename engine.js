'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCRIPTS_DIR = path.join(__dirname, 'scripts');
const KNOWLEDGE_DIR = path.join(__dirname, 'knowledge');
const DATA_DIR = process.env.BOTC_DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const GAMES_FILE = path.join(DATA_DIR, 'games.json');
const ERR_LOG_FILE = path.join(DATA_DIR, 'logs', 'error.log');
try { if (!fs.existsSync(path.dirname(ERR_LOG_FILE))) fs.mkdirSync(path.dirname(ERR_LOG_FILE), { recursive: true }); } catch (e) {}
function logEngineError(scope, e, extra = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), kind: 'error', scope, message: e && e.message ? e.message : String(e), stack: e && e.stack ? e.stack : '', ...extra });
  try { console.error('[engine]', scope, line); } catch (_) {}
  try { fs.appendFile(ERR_LOG_FILE, line + '\n', 'utf8', () => {}); } catch (_) {}
}

const games = new Map();
const scriptCache = new Map();
const KEEP_GAMES = 60; // 只保留最近 60 个房间，避免历史房间堆积导致启动与存档变慢
function cachedScript(id) {
  if (!scriptCache.has(id)) {
    try { scriptCache.set(id, getScript(id)); } catch (e) { scriptCache.set(id, null); }
  }
  return scriptCache.get(id);
}
function loadGames() {
  if (!fs.existsSync(GAMES_FILE)) return;
  try {
    const obj = JSON.parse(fs.readFileSync(GAMES_FILE, 'utf8'));
    const list = Object.values(obj || {}).filter(v => v && v.id)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, KEEP_GAMES);
    for (const v of list) {
      if (!v.script || !v.script.characters) { const sc = cachedScript(v.scriptId); if (sc) v.script = sc; }
      if (!v.script || !v.script.characters) continue; // 剧本已丢失的旧房间丢弃，避免坏数据卡死启动
      if (!Array.isArray(v.skillEvents)) v.skillEvents = [];
      if (!v.messages) v.messages = { public: [], evil: [], private: {} };
      if (!v.messages.public) v.messages.public = [];
      if (!v.messages.evil) v.messages.evil = [];
      if (!v.messages.private) v.messages.private = {};
      games.set(v.id, v);
    }
  } catch (e) { logEngineError('engine.loadGames', e); }
}
function gameForSave(g) {
  // 落盘时去掉整份剧本（按 scriptId 重读即可）并裁剪超长历史，文件更小、写入更快
  const { script, log, ...rest } = g;
  if (Array.isArray(log)) rest.log = log.slice(-400);
  return rest;
}
function snapshotGames() {
  const obj = {};
  for (const [k, v] of games.entries()) obj[k] = gameForSave(v);
  return obj;
}
let saveTimer = null, saveDirty = false, saveWriting = false;
// 防抖 + 异步落盘：一次操作里多次调用 saveGames 只会在约 90ms 后合并写一次，且不阻塞请求事件循环
function saveGames() {
  saveDirty = true;
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; flushGamesAsync(); }, 90);
  if (saveTimer.unref) saveTimer.unref();
}
async function flushGamesAsync() {
  if (!saveDirty) return;
  if (saveWriting) { saveGames(); return; }
  saveDirty = false; saveWriting = true;
  const tmp = GAMES_FILE + '.tmp';
  try {
    await fs.promises.writeFile(tmp, JSON.stringify(snapshotGames()), 'utf8');
    await fs.promises.rename(tmp, GAMES_FILE);
  } catch (e) {
    logEngineError('engine.persist', e);
  } finally {
    saveWriting = false;
    if (saveDirty && !saveTimer) saveGames();
  }
}
function flushGamesSync() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (!saveDirty) return;
  saveDirty = false;
  const tmp = GAMES_FILE + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(snapshotGames()), 'utf8');
    fs.renameSync(tmp, GAMES_FILE);
  } catch (e) { logEngineError('engine.flushSync', e); }
}
process.on('exit', () => { try { flushGamesSync(); } catch (e) {} });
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
const MAX_THREAD_MSGS = 600; // 单个公开/私信/邪恶频道最多保留的消息条数，防止长局视图无限膨胀
function pushPublic(g, text, kind = 'system', extra = {}) {
  g.messages.public.push({ id: 'm' + Date.now() + rand(99999), at: Date.now(), kind, text, ...extra });
  if (g.messages.public.length > MAX_THREAD_MSGS) g.messages.public.splice(0, g.messages.public.length - MAX_THREAD_MSGS);
}
function pushPrivate(g, playerId, text, kind = 'whisper', extra = {}) {
  if (!g.messages.private[playerId]) g.messages.private[playerId] = [];
  g.messages.private[playerId].push({ at: Date.now(), kind, text, ...extra });
  if (g.messages.private[playerId].length > MAX_THREAD_MSGS) g.messages.private[playerId].splice(0, g.messages.private[playerId].length - MAX_THREAD_MSGS);
}
function pushEvil(g, playerId, text) {
  g.messages.evil.push({ at: Date.now(), playerId, name: g.players.find(p => p.id === playerId)?.name || '系统', text });
  if (g.messages.evil.length > MAX_THREAD_MSGS) g.messages.evil.splice(0, g.messages.evil.length - MAX_THREAD_MSGS);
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
  return { score: s + Math.random() * 9, warnings };
}

function assignRoles(players, script, options = {}) {
  const locked = options.locked || [];
  const excluded = options.excluded || [];
  const avoid = options.avoid || {}; // 上一局各玩家拿过的角色：本局尽量换人换角色，避免总固定几个人
  // 先按配牌规律挑选角色组合：60 次采样后在前 6 个高分组合里随机抽一个，保证既均衡又不总是一套阵容
  const cands = [];
  for (let i = 0; i < 60; i++) {
    try {
      const cand = buildCharacterPool(script, players.length, locked, excluded);
      const ev = combinationScore(cand.chosen, script, players.length);
      cands.push({ ...cand, ev });
    } catch (e) { if (!cands.length) throw e; }
  }
  let pool = null;
  if (cands.length) {
    cands.sort((a, b) => b.ev.score - a.ev.score);
    pool = pick(cands.slice(0, Math.min(6, cands.length)));
  }
  if (!pool) pool = { ...buildCharacterPool(script, players.length, locked, excluded), ev: { score: 0, warnings: [] } };
  const { chosen, target, ev } = pool;
  // 再做玩家画像匹配：随机采样 + 本地交换优化（同角色连续出现会大幅扣分）
  const fit = (p, cid) => scoreMatch(p, script.characters[cid]) + (avoid[p.id] && avoid[p.id] === cid ? -100 : 0);
  let best = null;
  for (let iter = 0; iter < 70; iter++) {
    const order = shuffle(chosen);
    const assign = players.map((p, i) => ({ p, c: order[i] }));
    let total = assign.reduce((acc, x) => acc + fit(x.p, x.c) + Math.random() * 3, 0);
    for (let pass = 0; pass < 14; pass++) {
      const i = rand(players.length), j = rand(players.length);
      if (i === j) continue;
      const before = fit(assign[i].p, assign[i].c) + fit(assign[j].p, assign[j].c);
      const after = fit(assign[i].p, assign[j].c) + fit(assign[j].p, assign[i].c);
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

// 硬性配比校验：严格按剧本人数表限定镇民/外来者/爪牙/恶魔数量，不允许多配或少配
function assertDealCounts(script, playerIds, assignment) {
  const ids = Array.isArray(playerIds) ? playerIds : Object.keys(assignment);
  const expected = script.setup[String(ids.length)];
  if (!expected) throw new Error(`剧本「${script.name}」不支持 ${ids.length} 人局`);
  const counts = { townsfolk: 0, outsider: 0, minion: 0, demon: 0 };
  const used = new Set();
  const missing = ids.filter(id => !assignment[id]);
  if (missing.length) throw new Error(`配角缺少 ${missing.length} 名玩家`);
  for (const id of ids) {
    const roleId = assignment[id];
    const c = script.characters[roleId];
    if (!c) throw new Error(`未知角色：${roleId}`);
    if (used.has(roleId)) throw new Error(`角色重复：${c.name}`);
    used.add(roleId);
    counts[c.type] = (counts[c.type] || 0) + 1;
  }
  const errors = [];
  for (const t of ['townsfolk', 'outsider', 'minion', 'demon']) {
    if ((counts[t] || 0) !== (expected[t] || 0))
      errors.push(`${typeLabel(t)}应为 ${expected[t] || 0} 人，实际 ${counts[t] || 0} 人`);
  }
  if (errors.length) throw new Error(`配角不符合剧本硬性配比：${errors.join('、')}`);
  return { counts, expected };
}
function dealSignature(g) {
  return JSON.stringify(g.players.slice().sort((a, b) => a.seat - b.seat).map(p => [p.id, p.seat]));
}
function dealPreview(g, deal) {
  const a = (deal && deal.assignment) || g.pendingDeal?.assignment || {};
  const { counts, expected } = assertDealCounts(g.script, g.players.map(p => p.id), a);
  return {
    counts, expected,
    rows: g.players.slice().sort((x, y) => x.seat - y.seat).map(p => {
      const c = g.script.characters[a[p.id]];
      return { playerId: p.id, seat: p.seat, name: p.name, remark: p.remark || '', isBot: !!p.isBot,
        roleId: a[p.id], roleName: c.name, type: c.type, alignment: c.alignment, ability: c.ability };
    }),
    report: deal?.report || g.pendingDeal?.report || null,
    dealSource: deal?.dealSource || g.pendingDeal?.dealSource || '本地规则',
    sig: deal?.sig || g.pendingDeal?.sig || '',
    stale: !!((deal?.sig || g.pendingDeal?.sig) && (deal?.sig || g.pendingDeal?.sig) !== dealSignature(g)),
    at: g.pendingDeal?.at || Date.now()
  };
}
// 第一步：只生成配角方案，不改变房间阶段、不下发角色给玩家，由说书人确认后再开局
function prepareDeal(g) {
  if (g.phase !== 'waiting') throw new Error('只有等待中的房间可以分配角色');
  const n = g.players.length;
  if (n < g.script.minPlayers || n > g.script.maxPlayers)
    throw new Error(`需要 ${g.script.minPlayers}-${g.script.maxPlayers} 名玩家才能分配角色（当前 ${n} 人）`);
  const planned = require('./dealer').take(g);
  const roster = g.players.slice().sort((a, b) => a.seat - b.seat)
    .map(p => ({ id: p.id, name: p.name, seat: p.seat, profile: p.profile }));
  const assign = planned?.deal || assignRoles(roster, g.script,
    { locked: g.settings?.locked, excluded: g.settings?.excluded, avoid: g.lastRoles || {} });
  assertDealCounts(g.script, roster.map(p => p.id), assign.assignment);
  g.pendingDeal = {
    assignment: assign.assignment, drunkBluff: assign.drunkBluff, report: assign.report,
    dealInfo: planned?.info || null, dealSource: planned?.source || '本地规则',
    sig: JSON.stringify(roster.map(p => [p.id, p.seat])), at: Date.now()
  };
  saveGames();
  return dealPreview(g, g.pendingDeal);
}

function defaultSettings(settings = {}) {
  // 默认：每人轮流发言 2 分钟，最后 2 分钟自由发言；之后自动进入提名；夜间技能选择限时 20 秒
  return { speechSeconds: 120, freeSpeechSeconds: 120, discussionSeconds: 120, skillChoiceSeconds: 20,
    reviewMode: 'human_review', stCanViewEvilChat: false, ...settings };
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
    roundNo: 1,
    phase: 'night', day: 0,
    waiting: null,
    players: shuffle(roster.map((p, i) => ({
      id: p.id,
      name: p.name || `玩家${i + 1}`,
      remark: '',
      seat: i + 1,
      profile: p.profile || { level: 'veteran', strengths: [], prefersEvil: false },
      roleId: assign.assignment[p.id],
      displayedRoleId: null,
      alive: true, poisoned: false, drunk: false, protected: false,
      ghostVote: true, abilityUsed: false, masterId: null,
      demonRedeemed: false,
      statuses: [],
      derived: null
    }))).map((p, i) => ({ ...p, seat: i + 1 })),
    assignmentReport: assign.report,
    night: { stepIndex: 0, steps: [], awaiting: null, events: [], killedTonight: [], executedToday: null },
    dayState: { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, freeEndsAt: null, speeches: [],
      nominations: [], currentNomination: null, executed: null, usedSlayer: false, publicActions: [],
      onBlock: null, tieFloor: null },
    messages: { public: [], evil: [], private: {} },
    evilChatOpen: true,
    skillEvents: [],
    settings: defaultSettings(settings),
    winner: null, winnerReason: '',
    stKey: 'ST' + rand(100000) + '_' + Date.now().toString(36),
    playerTokens: {},
    approvals: [], approvedLog: [],
    fortuneTellerRedHerring: null,
    misinfoLedger: {},
    storytellerCards: [],
    record: { entries: [] },
    log: []
  };
  for (const p of g.players) g.playerTokens[p.id] = 'T' + rand(1e9).toString(36) + '_' + Date.now().toString(36).slice(-4);
  // 酒鬼处理：假身份 + 状态栏中的「醉酒」状态
  if (assign.drunkBluff) {
    const drunk = g.players.find(p => p.roleId === 'drunk');
    if (drunk) { drunk.displayedRoleId = assign.drunkBluff; addStatus(g, drunk, 'drunk', { source: 'drunk', permanent: true, day: 0, phase: 'night' }); }
  }
  // 占卜师固定「被视为恶魔」的善良玩家
  const goodPlayers = g.players.filter(p => charOf(g, p).alignment === 'good');
  g.fortuneTellerRedHerring = goodPlayers.length ? pick(goodPlayers).id : null;
  // 开局即预计算派生字段：邻座、邻座是否邪恶、邪恶之间距离等
  recomputeDerived(g);
  // 首夜信息：每个玩家先拿到自己的角色卡说明
  for (const p of g.players) {
    const shown = p.drunk && p.displayedRoleId ? script.characters[p.displayedRoleId] : charOf(g, p);
    const teamHint = `（阵营：${shown.alignment === 'good' ? '善良' : '邪恶'}）`;
    pushPrivate(g, p.id, `【你的角色】${shown.name} ${teamHint}\n${shown.ability}`, 'role');
  }
  pushPublic(g, `【${script.name} · ${n}人局】夜幕降临，请所有人闭眼。说书人开始依序主持首夜。`, 'system');
  record(g, 'game_start', { text: `开局：${script.name}，${n}人，配角完成` });
  g.log.push({ at: Date.now(), text: `开局：${script.name}，${n}人，配角完成` });
  beginNight(g, true);
  games.set(id, g);
  saveGames();
  return g;
}

// ---------------- 手机流程：创建房间 → 玩家加入 → 说书人备注/排座 → 开始游戏 ----------------
function createRoom({ scriptId, roomName, playerCount, settings = {}, hostName = '说书人' }) {
  const script = getScript(scriptId);
  const cap = Number(playerCount);
  if (!Number.isInteger(cap) || cap < script.minPlayers || cap > script.maxPlayers)
    throw new Error(`人数需为 ${script.minPlayers}-${script.maxPlayers}`);
  const id = 'G' + Date.now().toString(36) + rand(999).toString(36);
  const g = {
    id, roomName: roomName || `${script.name} · ${cap}人局`,
    scriptId: script.id, script, createdAt: Date.now(), hostName, roundNo: 1,
    phase: 'waiting', day: 0,
    waiting: { capacity: cap },
    players: [],
    assignmentReport: null,
    night: { stepIndex: 0, steps: [], awaiting: null, events: [], killedTonight: [], executedToday: null },
    dayState: { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, freeEndsAt: null, speeches: [],
      nominations: [], currentNomination: null, executed: null, usedSlayer: false, publicActions: [],
      onBlock: null, tieFloor: null },
    messages: { public: [], evil: [], private: {} },
    skillEvents: [],
    settings: defaultSettings(settings),
    winner: null, winnerReason: '',
    stKey: 'ST' + rand(100000) + '_' + Date.now().toString(36),
    playerTokens: {}, approvals: [], approvedLog: [],
    fortuneTellerRedHerring: null, misinfoLedger: {}, storytellerCards: [],
    record: { entries: [] }, log: []
  };
  g.log.push({ at: Date.now(), text: `创建房间：${script.name}，${cap} 人房，等待玩家加入` });
  games.set(id, g);
  saveGames();
  return g;
}
function hashPin(roomId, pin) {
  return crypto.createHash('sha256').update('ct-pin:' + roomId + ':' + String(pin)).digest('hex');
}
function newPlayerToken() {
  return 'T' + rand(1e9).toString(36) + '_' + Date.now().toString(36).slice(-4);
}
// 玩家 id 必须局内唯一：同一毫秒内连续加入多个玩家/机器人时也不能重复（重复 id 会导致发到同一玩家、角色重复/缺角色）
function newPlayerId(g) {
  for (let i = 0; i < 50; i++) {
    const id = 'P' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
    if (!g || !g.players.some(p => p.id === id)) return id;
  }
  return 'P' + crypto.randomBytes(6).toString('hex');
}
/**
 * 玩家账号加入 / 登录：
 *  - 昵称 + 4-8 位数字密码是玩家在房间里的唯一账号；首次加入创建账号并落座，之后必须「同名 + 同密码」才能重新进入自己的座位
 *  - 已持令牌（同一台手机）直接凭令牌重连，不需要再输密码
 *  - 昵称已被别人占用且密码不匹配时拒绝，防止玩家端互相进入对方视角
 */
function joinRoom(g, { name, pin, token } = {}) {
  // 1) 已加入过的玩家凭令牌重连
  if (token) {
    const found = g.players.find(p => g.playerTokens[p.id] === token);
    if (found) return { player: found, token, existed: true, seat: found.seat, relogin: true };
  }
  const nm = String(name || '').trim().slice(0, 16);
  if (!nm) throw new Error('请输入你的名字');
  const pinStr = String(pin == null ? '' : pin).trim();
  const existing = g.players.find(p => p.name === nm);
  if (existing) {
    if (existing.isBot || !existing.pinHash) throw new Error('该昵称已被占用，请换一个名字');
    if (!/^\d{4,8}$/.test(pinStr)) throw new Error('请输入 4-8 位数字密码（入座时设置的那个）');
    if (hashPin(g.id, pinStr) !== existing.pinHash) throw new Error('该昵称已入座，密码不正确；不能进入别人的座位');
    // 账号密码正确：签发新令牌（旧设备上的令牌随即失效，防止一号多端同时冒用）
    const nt = newPlayerToken();
    g.playerTokens[existing.id] = nt;
    existing.lastLoginAt = Date.now();
    saveGames();
    return { player: existing, token: nt, existed: true, seat: existing.seat, relogin: true };
  }
  if (g.phase !== 'waiting') throw new Error('对局已开始，无法新加入；请用入座时的「名字 + 密码」登录自己的座位');
  if (!/^\d{4,8}$/.test(pinStr)) throw new Error('请设置 4-8 位数字密码（保护你的座位，换手机登录也要用）');
  const cap = g.director?.humans || g.waiting?.capacity || g.script.maxPlayers;
  if (g.players.length >= cap) throw new Error(`房间已满（最多 ${cap} 人）`);
  // 自动坐进最小的空位，之后说书人可以按现实圆桌重新排序/备注
  const taken = new Set(g.players.map(p => p.seat));
  let seat = 1; while (taken.has(seat)) seat++;
  const id = newPlayerId(g);
  const tk = newPlayerToken();
  const p = {
    id, name: nm, remark: '', seat, isBot: false,
    pinHash: hashPin(g.id, pinStr),
    profile: { level: 'veteran', strengths: [], prefersEvil: false },
    roleId: null, displayedRoleId: null, alive: true, poisoned: false, drunk: false, protected: false,
    ghostVote: true, abilityUsed: false, masterId: null, demonRedeemed: false, statuses: [], derived: null
  };
  g.players.push(p);
  g.playerTokens[id] = tk;
  g.log.push({ at: Date.now(), text: `${nm} 加入了房间（${seat} 号位）` });
  saveGames();
  return { player: p, token: tk, existed: false, seat };
}
/** 测试台：在等待房间添加一个测试机器人（占座、发独立令牌、无密码账号，不可被玩家登录冒用） */
function addBot(g, opts = {}) {
  if (g.phase !== 'waiting') throw new Error('仅在等待开局前可以添加机器人');
  const cap = g.waiting?.capacity || g.script.maxPlayers;
  if (g.players.length >= cap) throw new Error(`房间已满（最多 ${cap} 人）`);
  const taken = new Set(g.players.map(p => p.name));
  let nm;
  if (opts.name && String(opts.name).trim()) {
    nm = String(opts.name).trim().slice(0, 16);
    if (taken.has(nm)) throw new Error('昵称已存在');
  } else {
    let n = 1; do { nm = '机器人' + n++; } while (taken.has(nm));
  }
  const takenSeats = new Set(g.players.map(p => p.seat));
  let seat = 1; while (takenSeats.has(seat)) seat++;
  const id = newPlayerId(g);
  const tk = newPlayerToken();
  const p = {
    id, name: nm, remark: opts.aiTeammate ? 'AI 测试队友' : '测试机器人', seat, isBot: true,
    aiTeammate: !!opts.aiTeammate, pinHash: null,
    profile: { level: 'veteran', strengths: [], prefersEvil: false },
    roleId: null, displayedRoleId: null, alive: true, poisoned: false, drunk: false, protected: false,
    ghostVote: true, abilityUsed: false, masterId: null, demonRedeemed: false, statuses: [], derived: null
  };
  g.players.push(p);
  g.playerTokens[id] = tk;
  g.log.push({ at: Date.now(), text: `添加测试机器人：${nm}（${seat} 号位）` });
  saveGames();
  return { player: p, token: tk, seat };
}
function updatePlayerMeta(g, playerId, patch = {}) {
  if (g.phase !== 'waiting') throw new Error('仅在等待开局前可调整备注与座位');
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  if (patch.remark !== undefined) p.remark = String(patch.remark || '').trim().slice(0, 16);
  if (patch.profile && typeof patch.profile === 'object') {
    p.profile = { ...p.profile, ...patch.profile };
  }
  if (patch.seat !== undefined) {
    const cap = g.waiting?.capacity || g.script.maxPlayers;
    const seat = Number(patch.seat);
    if (!Number.isInteger(seat) || seat < 1 || seat > cap) throw new Error(`座位号需在 1-${cap} 之间`);
    const other = g.players.find(x => x.id !== p.id && x.seat === seat);
    if (other) other.seat = p.seat; // 目标座位已有人 → 两人互换
    p.seat = seat;
  }
  saveGames();
  return p;
}
function removeWaitingPlayer(g, playerId) {
  if (g.phase !== 'waiting') throw new Error('对局已开始，不能移除玩家');
  const i = g.players.findIndex(x => x.id === playerId);
  if (i < 0) throw new Error('玩家不存在');
  const [p] = g.players.splice(i, 1);
  delete g.playerTokens[p.id];
  g.log.push({ at: Date.now(), text: `${p.name} 离开了房间` });
  saveGames();
  return p;
}
// 说书人「移除玩家」：等待期 = 移出房间（座位释放，可重新入座）；
// 对局中 = 该玩家离席：座位释放、令牌作废、按「死亡」结算其持续效果，
// 若他是恶魔则视为恶魔死亡（可触发猩红女巫继任），并重新判定胜负。
function removePlayer(g, playerId) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  if (g.phase === 'waiting') {
    const removed = removeWaitingPlayer(g, playerId);
    pushPublic(g, `【说书人】${removed.name} 已被移出房间，${removed.seat} 号位重新开放。`, 'system');
    return { phase: 'waiting', removed: { id: removed.id, name: removed.name, seat: removed.seat } };
  }
  if (g.phase === 'ended') throw new Error('本局已结束');

  const wasDemon = charOf(g, p).type === 'demon';
  const wasMinion = charOf(g, p).type === 'minion';
  const snapshot = { id: p.id, name: p.name, seat: p.seat, roleName: charOf(g, p).name, wasDemon, wasMinion, wasAlive: p.alive };

  // 1) 若正等待他行动 → 直接跳过，夜序不卡死
  if (g.night && g.night.awaiting && g.night.awaiting.playerId === p.id) {
    try { skipAwaiting(g, 'skip'); } catch (e) { g.night.awaiting = null; }
  }
  // 2) 他若正在发言 → 从发言队列移除并修正游标
  if (g.dayState) {
    if (Array.isArray(g.dayState.speechOrder)) {
      const idx = g.dayState.speechOrder.indexOf(p.id);
      if (idx >= 0) g.dayState.speechOrder.splice(idx, 1);
      if (g.dayState.speechIndex >= g.dayState.speechOrder.length) g.dayState.speechIndex = g.dayState.speechOrder.length - 1;
    }
    // 若他正被提名 → 取消该提名
    const cn = g.dayState.currentNomination;
    if (cn && cn.nomineeId === p.id) { g.dayState.currentNomination = null; g.dayState.nominations = (g.dayState.nominations || []).filter(n => n.nomineeId !== p.id); }
    g.dayState.nominations = (g.dayState.nominations || []).filter(n => n.nomineeId !== p.id && n.nominatorId !== p.id);
    if (g.dayState.executed && g.dayState.executed.id === p.id) g.dayState.executed = null;
  }
  // 3) 他待核对的申请 → 作废
  if (Array.isArray(g.approvals)) {
    for (const a of g.approvals) if (a.playerId === p.id && a.status === 'pending') { a.status = 'revoked'; a.reason = '玩家已离席'; }
  }
  // 4) 结算其身上的持续效果（官方：死亡即失去能力与持续效果）
  applyDeathEffects(g, p);
  p.alive = false;
  // 5) 从玩家表移除（座位释放，座号不重排 —— 符合 BOTC 座次语义）
  const i = g.players.findIndex(x => x.id === playerId);
  if (i >= 0) g.players.splice(i, 1);
  delete g.playerTokens[p.id];
  if (g.messages.private) delete g.messages.private[p.id];
  if (g.evilChat && Array.isArray(g.evilChat)) g.evilChat = g.evilChat.filter(m => m.from !== p.id && m.to !== p.id);
  // 5b) 其余玩家座号自动前移（保持 1..n 连续）—— 空座位会让「邻座」与圆桌显示产生歧义，
  //     官方桌游中玩家离席后其余人也会顺势挪位，因此这里统一压缩座号并记录变更
  const seatChanges = [];
  g.players.slice().sort((a, b) => a.seat - b.seat).forEach((x, k) => {
    if (x.seat !== k + 1) { seatChanges.push({ id: x.id, name: x.name, from: x.seat, to: k + 1 }); x.seat = k + 1; }
  });
  // 6) 派生字段重算（邻座、邪恶距离）
  recomputeDerived(g);
  // 7) 恶魔离席 → 视同恶魔死亡，可触发猩红女巫继任
  if (wasDemon) tryScarletWoman(g);
  // 8) 重新判定胜负
  checkWin(g);

  const msg = `【说书人】${snapshot.seat}号 ${snapshot.name} 已被移出本局，座位释放。`;
  pushPublic(g, msg, 'system');
  if (seatChanges.length) {
    pushPublic(g, `【说书人】座号已自动前移：${seatChanges.map(c => `${c.from}号 ${c.name} → ${c.to}号`).join('、')}。`, 'system');
  }
  record(g, 'player_removed', { actorId: p.id, actorName: p.name, seat: p.seat, text: msg + (seatChanges.length ? '（其后座号前移）' : ''), secret: false });
  g.log.push({ at: Date.now(), text: `说书人移除了玩家 ${p.name}（${p.seat}号）` });
  saveGames();
  return { phase: g.phase, removed: snapshot, seatChanges };
}
function startGame(g) {
  if (g.phase !== 'waiting') throw new Error('房间已开局或已结束');
  const n = g.players.length;
  if (n < g.script.minPlayers || n > g.script.maxPlayers)
    throw new Error(`需要 ${g.script.minPlayers}-${g.script.maxPlayers} 名玩家才能开始（当前 ${n} 人）`);
  if (g.pendingDeal && g.pendingDeal.sig && g.pendingDeal.sig !== dealSignature(g)) {
    g.pendingDeal = null;
    throw new Error('座位或玩家已变化，请重新分配角色后再开始');
  }
  // 按当前座位顺序归一化为 1..n，保留玩家、令牌与备注
  g.players.slice().sort((a, b) => a.seat - b.seat).forEach((p, i) => { p.seat = i + 1; p.remark = p.remark || ''; });
  g.waiting = null;
  resetRoundRuntime(g, `开局：${g.script.name}，${n}人，配角完成`);
  dealRound(g);
  if(!g.director)pushPublic(g,'【'+g.script.name+' · '+n+'人局】夜幕降临，请所有人闭眼。','system');
  beginNight(g, true);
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
  g.night.executedToday = g.dayState.executedDied || null; // 送葬者只看「今天真的被处决而死」的人
  // 投毒者的毒持续「今晚与明天白天」，到下一个黄昏（入夜）才清除
  for (const p of g.players) removeStatus(g, p, 'poisoned');
  // 夜晚开始前重新预计算派生字段（死亡导致邻座/距离变化）
  recomputeDerived(g);
  g.dayState = { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, freeEndsAt: null, speeches: [],
    nominations: [], currentNomination: null, executed: null, executedDied: null, usedSlayer: false, publicActions: [],
    onBlock: null, tieFloor: null };
  record(g, 'night_start', { text: `第 ${g.day} 夜开始` });
  broadcastStatus(g, g.director ? `【第 ${g.day} 夜】请闭眼。留意私信，只在收到提示时行动。` : `【第 ${g.day} 夜】所有人闭眼，夜晚顺序：${g.night.steps.map(s => s.label).join(' → ')}`, 'night');
}

// ---------------- 信息判定辅助 ----------------
function effectiveRole(g, p) {
  // 酒鬼：能力失效，按假身份行动；中毒：能力失效
  if (p.drunk && p.displayedRoleId) return g.script.characters[p.displayedRoleId];
  return charOf(g, p);
}
function isIncapacitated(p) { return p.poisoned || p.drunk; }
// ---------------- 注册（官方：有人被告知「你是什么」时，由说书人决定他被当作什么） ----------------
// 隐士：你可能被当作邪恶、爪牙或恶魔，即使已死亡；间谍：你可能被当作善良、镇民或外来者，即使已死亡。
// 默认值（说书人可用 /st/registration 覆盖）：隐士常被当作邪恶；间谍通常被当作善良；隐士默认不注册为恶魔。
function registrationOf(g, p) {
  if (!p) return {};
  return (g.registration && g.registration[p.id]) || {};
}
function registersAsEvil(g, p) {
  const reg = registrationOf(g, p);
  if (reg.align === 'evil') return true;
  if (reg.align === 'good') return false;
  if (p.roleId === 'recluse') return true;
  if (p.roleId === 'spy') return false;
  return charOf(g, p).alignment === 'evil';
}
function registersAsDemon(g, p) {
  const reg = registrationOf(g, p);
  if (reg.asRoleId) {
    const c = g.script.characters[reg.asRoleId];
    if (c) return c.type === 'demon';
  }
  if (typeof reg.demon === 'boolean') return reg.demon;
  if (p.roleId === 'recluse') return false; // 隐士默认不当作恶魔（说书人可指定）
  return charOf(g, p).type === 'demon';
}
// 送葬者 / 渡鸦看守者看到的「对外角色名」：注册为其他角色时按注册显示
function registeredRoleName(g, p) {
  const reg = registrationOf(g, p);
  if (reg.asRoleId && g.script.characters[reg.asRoleId]) return g.script.characters[reg.asRoleId].name;
  return charOf(g, p).name;
}
// 邪恶开局信息模式：official=官方口径（5–6 人局邪恶互不知情）/ full=任何人数都互认
function evilInfoMode(g) {
  const mode = g.settings && g.settings.evilInfoMode;
  if (mode === 'full' || mode === 'official') return mode;
  return 'official';
}
// 邪恶阵营是否互相知晓身份（视图 / 问答 / 夜序私信 / 邪恶群聊统一走这里，避免各处口径不一致）。
// 官方 Teensyville（5–6 人局）：邪恶阵营互不知情，恶魔也没有三个伪装。
//   依据官方博客《Behind the Curtain #6: The Teensyville Fair》：
//   "The evil team does not learn who each other are. The Demon does not get three not-in-play good characters as bluffs."
//   邪恶群聊同样不能开——开了就等于直接互认。
// 产品模式（settings.evilInfoMode='full'）：任何人数都互认并开放群聊（说书人可在设置里切换）。
// 注意：人数按「本局总人数」判断，不是按存活人数。
function evilMutualKnowledge(g) {
  if (evilInfoMode(g) === 'full') return true;
  return g.players.length >= 7;
}
function teensyvilleMode(g) {
  return !evilMutualKnowledge(g);
}
function findRolePlayer(g, roleId, aliveOnly = true) {
  return g.players.find(p => p.roleId === roleId && (!aliveOnly || p.alive));
}

// ---------------- 状态栏：每个玩家 / 每个角色都有自己的实时状态 ----------------
const STATUS_LABEL = { poisoned: '中毒', drunk: '醉酒', protected: '守护', mad: '疯狂', master: '服从主人' };
function addStatus(g, p, type, meta = {}) {
  if (!p) return;
  if (!Array.isArray(p.statuses)) p.statuses = [];
  const patch = { type, label: STATUS_LABEL[type] || type, since: Date.now(), day: g.day, phase: g.phase, ...meta };
  const existing = p.statuses.find(s => s.type === type);
  if (existing) Object.assign(existing, patch);
  else p.statuses.push(patch);
  syncFlagFor(p, type);
}
function removeStatus(g, p, type) {
  if (!p) return;
  if (!Array.isArray(p.statuses)) p.statuses = [];
  p.statuses = p.statuses.filter(s => s.type !== type);
  syncFlagFor(p, type);
}
// 只同步被改动的那一种状态对应的布尔标记，避免覆盖外部（测试/兼容代码）直接写入的其它标记
function syncFlagFor(p, type) {
  const flag = type === 'poisoned' ? 'poisoned' : type === 'drunk' ? 'drunk' : type === 'protected' ? 'protected' : null;
  if (!flag) return;
  p[flag] = (p.statuses || []).some(s => s.type === type);
}
// 布尔标记与状态栏双向同步：所有旧的 poisoned / drunk / protected 判断继续可用
function syncStatusFlags(p) {
  if (!Array.isArray(p.statuses)) p.statuses = [];
  p.poisoned = p.statuses.some(s => s.type === 'poisoned');
  p.drunk = p.statuses.some(s => s.type === 'drunk');
  p.protected = p.statuses.some(s => s.type === 'protected');
}
// 状态判定：在「信息交付」的那一刻重新判定一次（中毒/醉酒 → 给假信息）
function statusCheck(g, p) {
  const types = new Set();
  for (const s of (p.statuses || [])) if (s.type === 'poisoned' || s.type === 'drunk') types.add(s.type);
  if (p.poisoned) types.add('poisoned');
  if (p.drunk) types.add('drunk');
  const reasons = [...types].map(t => STATUS_LABEL[t] || t);
  const poisoned = types.has('poisoned');
  const drunk = types.has('drunk');
  return {
    // 能力对外失效：中毒与醉酒都会让玩家的能力对其他玩家/流程无效（官方四层之四）
    incapacitated: reasons.length > 0,
    poisoned, drunk,
    // 信息反馈是否必须欺骗：只有「中毒」要求说书人必须给假信息；
    // 「醉酒」按官方「Drunk player is treated as the character they are drunk as」，
    // 说书人照常与该玩家互动并正常回答信息，错的是他的能力。
    mustDeceive: poisoned,
    reasons, checkedAt: Date.now(), day: g.day, phase: g.phase
  };
}
function statusListOf(p) {
  const list = (p.statuses || []).map(s => ({ type: s.type, label: s.label || STATUS_LABEL[s.type] || s.type, source: s.source || '', day: s.day ?? null, permanent: !!s.permanent }));
  if (p.poisoned && !list.some(s => s.type === 'poisoned')) list.push({ type: 'poisoned', label: '中毒', source: '外部写入', day: null });
  if (p.drunk && !list.some(s => s.type === 'drunk')) list.push({ type: 'drunk', label: '醉酒', source: '外部写入', day: null });
  if (p.protected && !list.some(s => s.type === 'protected')) list.push({ type: 'protected', label: '守护', source: '外部写入', day: null });
  return list;
}

// ---------------- 死亡结算：官方「玩家死亡时立即失去能力，其能力的持续效果立即结束」 ----------------
// 只清掉由该玩家施加的持续状态（毒 / 守护），避免误清其它来源
function dropStatusWhere(g, p, type, pred) {
  if (!p || !Array.isArray(p.statuses)) return;
  const before = p.statuses.length;
  p.statuses = p.statuses.filter(s => !(s.type === type && (!pred || pred(s))));
  if (p.statuses.length !== before) syncFlagFor(p, type);
}
function applyDeathEffects(g, p) {
  if (!p) return;
  for (const other of g.players) {
    if (other.id === p.id) continue;
    // 投毒者死亡 → 他投下的毒立即失效（官方：投毒者死后不再有中毒者）
    dropStatusWhere(g, other, 'poisoned', s => s.sourceId === p.id);
    // 僧侣死亡 → 守护立即结束
    dropStatusWhere(g, other, 'protected', s => s.sourceId === p.id);
  }
  // 管家本人死亡 → 「服从主人」标记结束
  dropStatusWhere(g, p, 'master', () => true);
  p.masterId = null;
}
// 统一死亡入口：置为死亡 → 结算能力与持续效果的终结
function killPlayer(g, p) {
  if (!p || !p.alive) return false;
  p.alive = false;
  applyDeathEffects(g, p);
  return true;
}

// ---------------- 本场记录：一局游戏一份 append-only 事件台账 ----------------
function ensureRecord(g) {
  if (!g.record || !Array.isArray(g.record.entries)) g.record = { entries: [] };
  return g.record;
}
function record(g, type, data = {}) {
  const rec = ensureRecord(g);
  const entry = {
    seq: rec.entries.length + 1, at: Date.now(), day: g.day, phase: g.phase, type,
    actorId: data.actorId || null, actorName: data.actorName || '', seat: data.seat ?? null,
    targetId: data.targetId || null, targetName: data.targetName || '',
    tag: data.tag || '', text: String(data.text || ''), secret: !!data.secret
  };
  rec.entries.push(entry);
  if (rec.entries.length > 1200) rec.entries.splice(0, rec.entries.length - 1200);
  return entry;
}
function recordBy(g, p, type, data = {}) {
  return record(g, type, { actorId: p?.id || null, actorName: p?.name || '', seat: p?.seat ?? null, ...data });
}
function getRecord(g, { publicOnly = true, day = null, limit = 30, actorId = null, types = null, includeSecrets = false } = {}) {
  const entries = ensureRecord(g).entries;
  let out = entries.filter(e => (includeSecrets || !publicOnly || !e.secret)
    && (day == null || e.day === day) && (!actorId || e.actorId === actorId) && (!types || types.includes(e.type)));
  return limit && limit > 0 ? out.slice(-limit) : out;
}

// ---------------- 预计算派生字段：座次/角色变化时更新（仅说书人与引擎内部可见） ----------------
function ringDistance(i, j, n) {
  const d = Math.abs(i - j);
  return Math.min(d, n - d);
}
// 在「开局 / 角色变化 / 人数变化 / 座次变化 / 生死变化」后调用，预存：
// 左右邻座、邻座是否邪恶、存活邻座邪恶数、距最近邪恶的座位距离、邪恶阵营两两距离
function recomputeDerived(g) {
  const sorted = g.players.slice().sort((a, b) => a.seat - b.seat);
  const n = sorted.length;
  if (!n) return g.derived = { version: (g.derived?.version || 0) + 1, at: Date.now(), total: 0, aliveCount: 0, evilCount: 0, aliveEvilCount: 0, evilPairs: [] };
  // 座位环按「物理座位号」构建：座位号有缺口（玩家离席 / 说书人换座留空）时，空位保留为 null。
  // 这样左右邻座与距离都按真实座位算 —— 空位两侧的玩家不会被误判为邻座。
  const minSeat = 1;                            // 座位号从 1 起，空位保留为 null
  const maxSeat = sorted[sorted.length - 1].seat;
  const bySeat = new Map(sorted.map(p => [p.seat, p]));
  const ring = [];
  for (let s = minSeat; s <= maxSeat; s++) ring.push(bySeat.get(s) || null);
  const slots = ring.length;                  // 座位总数（含空位）
  const occupied = ring.filter(Boolean);      // 实际在座的玩家
  const aliveRing = occupied.filter(p => p.alive);
  const evilIdx = ring.map((p, i) => ({ p, i })).filter(x => x.p && charOf(g, x.p).alignment === 'evil');
  const aliveEvilIdx = evilIdx.filter(x => x.p.alive);
  const pairs = [];
  for (let a = 0; a < evilIdx.length; a++) {
    for (let b = a + 1; b < evilIdx.length; b++) {
      const d = ringDistance(evilIdx[a].i, evilIdx[b].i, slots);
      pairs.push({
        aId: evilIdx[a].p.id, aName: evilIdx[a].p.name, aSeat: evilIdx[a].p.seat,
        bId: evilIdx[b].p.id, bName: evilIdx[b].p.name, bSeat: evilIdx[b].p.seat,
        distance: d, adjacent: d === 1
      });
    }
  }
  const isEvil = x => !!x && charOf(g, x).alignment === 'evil';
  const regEvil = x => !!x && registersAsEvil(g, x);
  ring.forEach((p, i) => {
    if (!p) return;
    const left = slots > 1 ? ring[(i - 1 + slots) % slots] : null;
    const right = slots > 1 ? ring[(i + 1) % slots] : null;
    const ai = aliveRing.findIndex(x => x.id === p.id);
    const aliveLeft = ai >= 0 && aliveRing.length > 1 ? aliveRing[(ai - 1 + aliveRing.length) % aliveRing.length] : null;
    const aliveRight = ai >= 0 && aliveRing.length > 1 ? aliveRing[(ai + 1) % aliveRing.length] : null;
    let nearest = null, nearestAlive = null;
    for (const e of evilIdx) {
      if (e.p.id === p.id) continue;
      const d = ringDistance(i, e.i, slots);
      if (!nearest || d < nearest.distance) nearest = { playerId: e.p.id, name: e.p.name, seat: e.p.seat, distance: d, alive: e.p.alive };
    }
    for (const e of aliveEvilIdx) {
      if (e.p.id === p.id) continue;
      const d = ringDistance(i, e.i, slots);
      if (!nearestAlive || d < nearestAlive.distance) nearestAlive = { playerId: e.p.id, name: e.p.name, seat: e.p.seat, distance: d };
    }
    const nbAll = [left, right].filter(Boolean);
    const nbAlive = [...new Map([aliveLeft, aliveRight].filter(Boolean).map(x => [x.id, x])).values()];
    p.derived = {
      computedAt: Date.now(), seat: p.seat,
      leftId: left?.id || null, leftName: left?.name || '', leftSeat: left?.seat ?? null, leftEvil: isEvil(left), leftAlive: !!left?.alive,
      rightId: right?.id || null, rightName: right?.name || '', rightSeat: right?.seat ?? null, rightEvil: isEvil(right), rightAlive: !!right?.alive,
      aliveLeftId: aliveLeft?.id || null, aliveLeftName: aliveLeft?.name || '',
      aliveRightId: aliveRight?.id || null, aliveRightName: aliveRight?.name || '',
      neighborEvilCount: nbAll.filter(isEvil).length,
      neighborRegisteredEvilCount: nbAll.filter(regEvil).length,
      aliveNeighborEvilCount: nbAlive.filter(isEvil).length,
      aliveNeighborRegisteredEvilCount: nbAlive.filter(regEvil).length,
      nearestEvil: nearest, nearestAliveEvil: nearestAlive,
      evilCount: evilIdx.length, aliveEvilCount: aliveEvilIdx.length, aliveCount: aliveRing.length
    };
  });
  g.derived = {
    version: (g.derived?.version || 0) + 1, at: Date.now(), total: n,
    aliveCount: aliveRing.length, evilCount: evilIdx.length, aliveEvilCount: aliveEvilIdx.length, evilPairs: pairs
  };
  return g.derived;
}

// ---------------- 角色技能：本地确定性结算（不经 AI，只给该角色应得的信息） ----------------
const LOCAL_SKILLS = {
  empath: { id: 'empath', label: '共情者', desc: '查看左右两侧存活玩家中的邪恶人数' },
  chef: { id: 'chef', label: '厨师', desc: '查看相邻而坐的邪恶玩家对数' },
  undertaker: { id: 'undertaker', label: '送葬者', desc: '查看今天白天被处决者的真实身份' },
  spy: { id: 'spy', label: '间谍', desc: '查看全场魔典（间谍能力）' },
  fortune_teller: { id: 'fortune_teller', label: '占卜师', desc: '查看你本夜占卜的结果' },
  washerwoman: { id: 'washerwoman', label: '洗衣妇', desc: '查看你得知的镇民线索' },
  librarian: { id: 'librarian', label: '图书管理员', desc: '查看你得知的外来者线索' },
  investigator: { id: 'investigator', label: '调查员', desc: '查看你得知的爪牙线索' },
  clockmaker: { id: 'clockmaker', label: '钟表匠', desc: '查看恶魔与爪牙之间最近的座位距离' }
};
function localSkillOf(g, p) {
  const shown = p.drunk && p.displayedRoleId ? g.script.characters[p.displayedRoleId] : charOf(g, p);
  const s = shown && LOCAL_SKILLS[shown.id];
  return s ? { id: s.id, label: s.label, desc: s.desc } : null;
}
function recordedInfoFor(g, actorId, tag) {
  const all = ensureRecord(g).entries;
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i];
    if (e.type === 'info' && e.actorId === actorId && e.tag === tag) return e;
  }
  return null;
}
// 纯计算：返回该角色此刻应当获得的信息（交付瞬间做状态判定；中毒/醉酒给一致的假信息）
function answerSkillQuery(g, playerId) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  const shown = p.drunk && p.displayedRoleId ? g.script.characters[p.displayedRoleId] : charOf(g, p);
  const skill = LOCAL_SKILLS[shown.id];
  if (!p.alive) return { supported: false, reason: 'dead', skill: skill ? { id: skill.id, label: skill.label } : null, text: '你已死亡，立即失去能力，无法再获得技能信息。' };
  if (!skill) return { supported: false, reason: 'no_skill', skill: null, text: `你的角色【${shown.name}】没有可本地即时结算的信息技能；需要时请使用「申请使用能力」交由说书人裁定。` };
  const check = statusCheck(g, p); // ← 信息交付前重新判定状态
  // 中毒：信息反馈必须欺骗（给假信息）；醉酒：按官方「当作所装角色对待」，信息照常给真，
  // 失效的只是他的能力对外无效（abilitySuppressed）。
  const effective = !check.mustDeceive;
  const roleId = shown.id;
  const base = { supported: true, skill: { id: skill.id, label: skill.label }, effective, abilitySuppressed: check.incapacitated, statusCheck: check };
  if (roleId === 'empath') {
    const nb = seatNeighbors(g, p);
    const truth = nb.filter(x => registersAsEvil(g, x)).length;
    const fake = misinfo(g, p, 'empath:' + g.day, [0, 1, 2].filter(x => x !== truth));
    const v = effective ? truth : fake;
    return { ...base, truth, fake, text: `【技能·共情者】你左右两侧的存活玩家中有 ${v} 名邪恶玩家。` };
  }
  if (roleId === 'chef') {
    const order = g.players.slice().sort((a, b) => a.seat - b.seat);
    let truth = 0;
    for (let i = 0; i < order.length; i++) if (registersAsEvil(g, order[i]) && registersAsEvil(g, order[(i + 1) % order.length])) truth++;
    const fake = misinfo(g, p, 'chef', [0, 1, 2, 3].filter(x => x !== truth));
    const v = effective ? truth : fake;
    return { ...base, truth, fake, text: `【技能·厨师】相邻而坐的邪恶玩家共有 ${v} 对。` };
  }
  if (roleId === 'spy') {
    const sorted = g.players.slice().sort((a, b) => a.seat - b.seat);
    let lines = sorted.map(x => `${x.seat}号 ${x.name}：${charOf(g, x).name}${x.alive ? '' : '（死亡）'}`);
    let truth = lines.join('\n');
    if (!effective) {
      // 中毒的间谍得到一份含错误的魔典（同一局内保持一致）
      const goods = sorted.filter(x => charOf(g, x).alignment === 'good' && x.id !== p.id);
      const pool = goods.length ? goods : sorted;
      const tgtSeat = Number(misinfo(g, p, 'spy:fakeSeat', pool.map(x => x.seat)));
      const tgt = sorted.find(x => x.seat === tgtSeat) || sorted[0];
      const wrong = misinfo(g, p, 'spy:fakeRole', () => {
        const opts = Object.values(g.script.characters).filter(c => c.alignment === 'good' && c.name !== charOf(g, tgt).name);
        return opts.length ? pick(opts).name : '镇民';
      });
      lines = sorted.map(x => `${x.seat}号 ${x.name}：${x.id === tgt.id ? wrong : charOf(g, x).name}${x.alive ? '' : '（死亡）'}`);
    }
    return { ...base, truth, text: `【技能·间谍·全场魔典】\n${lines.join('\n')}` };
  }
  if (roleId === 'undertaker') {
    const ex = g.dayState.executed || g.night.executedToday;
    const truth = ex ? `今天白天被处决的 ${ex.name}(${ex.seat}号) 是【${charOf(g, ex).name}】。` : '今天白天无人被处决。';
    const fake = '今天白天无人被处决。';
    return { ...base, truth, fake, text: `【技能·送葬者】${effective ? truth : fake}` };
  }
  // 首夜信息类角色：重放已经交付过的私信（交付当时已按状态判定过）
  const last = recordedInfoFor(g, p.id, roleId);
  if (last) return { ...base, text: `【技能·${skill.label}】你获得的信息：${last.text.replace(/^【[^】]*】/, '')}` };
  return { ...base, text: `【技能·${skill.label}】你还没有获得过该信息；通常在对应时机（首夜等）由说书人私信告知。` };
}
function deliverSkillInfo(g, playerId) {
  const r = answerSkillQuery(g, playerId);
  if (r.supported) {
    const p = g.players.find(x => x.id === playerId);
    pushPrivate(g, playerId, r.text, 'info', { from: 'storyteller', skill: true, skillId: r.skill.id, effective: r.effective });
    record(g, 'info', { actorId: p.id, actorName: p.name, seat: p.seat, tag: r.skill.id, text: r.text, secret: true });
    addSkillEvent(g, { playerId, label: r.skill.label, detail: String(r.text || '').replace(/^【[^】]*】\s*/, ''), needsST: false, auto: true });
    g.log.push({ at: Date.now(), text: `${p.name} 本地技能结算（${r.skill.label}）` });
    saveGames();
  }
  return r;
}

// ---------------- 本场记录问答：确定性检索公开记录，不泄露秘密行动 ----------------
function mentionPlayers(g, q) {
  const out = [];
  for (const m of String(q || '').matchAll(/(\d+)\s*号/g)) {
    const p = g.players.find(x => x.seat === Number(m[1]));
    if (p) out.push(p);
  }
  for (const p of g.players) if (p.name && q.includes(p.name)) out.push(p);
  return [...new Map(out.map(p => [p.id, p])).values()];
}
function answerRecordQuery(g, playerId, q) {
  const asker = g.players.find(x => x.id === playerId);
  if (!asker) throw new Error('玩家不存在');
  const entries = ensureRecord(g).entries.filter(e => !e.secret);
  const today = entries.filter(e => e.day === g.day);
  const line = e => `· 第${e.day}${e.phase === 'night' ? '夜' : '天'}${e.actorName ? ` ${e.actorName}` : ''}：${e.text}`;
  const focus = mentionPlayers(g, q);
  const asksSkill = /(用了|使用|发动|触发|放).{0,4}(技能|能力)|公开(使用|能力|宣布)/.test(q);
  const asksWho = /(谁|哪位|哪个|哪些)/.test(q);
  if (focus.length && asksSkill) {
    const parts = focus.map(p => {
      const used = today.filter(e => e.type === 'public_ability' && e.actorId === p.id);
      return `${p.seat}号 ${p.name}：${used.length ? '今天公开使用过能力 —— ' + used.map(e => e.text).join('；') : '今天没有公开使用过能力'}`;
    });
    return `【本场记录】${parts.join('\n')}\n说明：夜间私密行动与未公开的能力不会出现在公开记录中，这里只记录公开部分。`;
  }
  if (asksSkill || (asksWho && /(技能|能力)/.test(q))) {
    const used = today.filter(e => e.type === 'public_ability');
    if (!used.length) return '【本场记录】今天还没有玩家公开使用过能力。夜间私密行动不会公开记录。';
    return `【本场记录·今日公开使用能力】\n${used.map(line).join('\n')}`;
  }
  if (/(死|刀|杀|平安夜|黎明|昨晚|昨夜)/.test(q)) {
    const deaths = entries.filter(e => e.type === 'death');
    if (!deaths.length) return '【本场记录】目前还没有死亡记录。';
    const lastDay = deaths[deaths.length - 1].day;
    const list = deaths.filter(e => e.day === lastDay);
    return `【本场记录·死亡】\n${list.map(line).join('\n')}\n角色不会公开；死亡玩家仍可发言并保留一次幽灵票。`;
  }
  if (/(提名|投票|票数|处决|待定|平票)/.test(q)) {
    const list = today.filter(e => ['nomination', 'vote_result', 'execution'].includes(e.type));
    const use = list.length ? list : entries.filter(e => ['nomination', 'vote_result', 'execution'].includes(e.type)).slice(-8);
    if (!use.length) return '【本场记录】今天还没有提名或投票记录。';
    return `【本场记录·提名投票】\n${use.map(line).join('\n')}`;
  }
  const recent = (today.length ? today : entries).slice(-8);
  if (!recent.length) return '【本场记录】本局还没有公开事件记录。';
  return `【本场记录·最近公开事件】\n${recent.map(line).join('\n')}`;
}

// ---------------- AI 上下文快照：每次调用都从当前对局实时生成 ----------------
function getAiSnapshot(g, playerId, isST) {
  const players = g.players.slice().sort((a, b) => a.seat - b.seat);
  const base = {
    gameId: g.id, roomName: g.roomName, round: g.roundNo || 1,
    script: { id: g.script.id, name: g.script.name },
    phase: g.phase, day: g.day,
    aliveCount: players.filter(p => p.alive).length, total: players.length,
    builtAt: Date.now()
  };
  if (g.phase === 'waiting') {
    return { ...base, view: isST ? 'storyteller' : 'player', waiting: true,
      seats: players.map(x => ({ seat: x.seat, name: x.name, remark: isST ? (x.remark || '') : undefined })),
      capacity: g.waiting?.capacity || null };
  }
  if (isST) {
    return {
      ...base, view: 'storyteller',
      night: { stepIndex: g.night.stepIndex, currentStep: g.night.steps[g.night.stepIndex]?.label || '',
        steps: g.night.steps.map(s => s.label),
        awaiting: g.night.awaiting ? { label: g.night.awaiting.label, playerId: g.night.awaiting.playerId, playerName: players.find(p => p.id === g.night.awaiting.playerId)?.name || '' } : null },
      dayState: { mode: g.dayState.mode, onBlock: g.dayState.onBlock, tieFloor: g.dayState.tieFloor ?? null,
        executed: g.dayState.executed ? g.dayState.executed.name : null,
        nominations: g.dayState.nominations.map(n => ({ nominator: players.find(p => p.id === n.nominatorId)?.name, nominee: players.find(p => p.id === n.nomineeId)?.name, yea: n.yea, settled: n.settled, onBlock: !!n.onBlock })) },
      grimoire: players.map(p => ({
        seat: p.seat, name: p.name, role: charOf(g, p).name, roleId: p.roleId, type: charOf(g, p).type, alignment: charOf(g, p).alignment,
        displayedRole: p.displayedRoleId ? (g.script.characters[p.displayedRoleId]?.name || '') : null,
        alive: p.alive, abilityUsed: p.abilityUsed, ghostVote: p.ghostVote,
        statuses: statusListOf(p), statusCheck: statusCheck(g, p),
        derived: p.derived ? { left: p.derived.leftName, right: p.derived.rightName, neighborEvilCount: p.derived.neighborEvilCount, nearestEvil: p.derived.nearestEvil } : null
      })),
      derived: g.derived || null,
      record: getRecord(g, { publicOnly: false, limit: 40, includeSecrets: true }).map(e => ({ seq: e.seq, day: e.day, phase: e.phase, type: e.type, actor: e.actorName, text: e.text, secret: e.secret })),
      misinfoCount: Object.values(g.misinfoLedger || {}).reduce((a, b) => a + Object.keys(b).length, 0),
      approvalsPending: (g.approvals || []).filter(a => a.status === 'pending').length
    };
  }
  const p = players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  const shown = p.drunk && p.displayedRoleId ? g.script.characters[p.displayedRoleId] : charOf(g, p);
  const publicEntries = getRecord(g, { publicOnly: true, limit: 30 }).map(e => ({ day: e.day, phase: e.phase, type: e.type, actor: e.actorName, text: e.text }));
  return {
    ...base, view: 'player',
    self: {
      seat: p.seat, name: p.name, alive: p.alive, ghostVote: p.ghostVote,
      role: { name: shown.name, type: shown.type, alignment: shown.alignment, ability: shown.ability },
      status: { abilityUsed: p.abilityUsed, masterId: p.masterId, isEvil: charOf(g, p).alignment === 'evil' },
      neighbors: p.derived ? { left: p.derived.leftName, right: p.derived.rightName, aliveLeft: p.derived.aliveLeftName, aliveRight: p.derived.aliveRightName } : null,
      localSkill: localSkillOf(g, p)
    },
    seats: players.map(x => ({ seat: x.seat, name: x.name, alive: x.alive })),
    publicState: {
      onBlock: g.dayState.onBlock ? { nominee: players.find(x => x.id === g.dayState.onBlock.nomineeId)?.name || '', votes: g.dayState.onBlock.votes } : null,
      tieFloor: g.dayState.tieFloor ?? null,
      executed: g.dayState.executed ? { name: g.dayState.executed.name } : null,
      currentNomination: g.dayState.currentNomination && !g.dayState.currentNomination.settled
        ? { nominator: players.find(x => x.id === g.dayState.currentNomination.nominatorId)?.name || '',
            nominee: players.find(x => x.id === g.dayState.currentNomination.nomineeId)?.name || '',
            votedCount: Object.keys(g.dayState.currentNomination.votes).length } : null
    },
    publicRecord: publicEntries
    // 安全边界：不包含其他玩家的角色/阵营、自己的中毒/醉酒状态、derived 中的邻座邪恶信息
  };
}

// ---------------- 同房间继续下一局（玩家、座次、令牌、说书人密钥全部保留） ----------------
function refreshPlayerStatuses(g) { for (const p of g.players) syncStatusFlags(p); }
function resetRoundRuntime(g, label) {
  g.phase = 'night'; g.winner = null; g.winnerReason = '';
  g.approvals = []; g.approvedLog = [];
  g.misinfoLedger = {};
  g.storytellerCards = [];
  g.log = [];
  g.record = { entries: [] };
  g.night = { stepIndex: 0, steps: [], awaiting: null, events: [], killedTonight: [], executedToday: null };
  g.dayState = { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, freeEndsAt: null, speeches: [],
    nominations: [], currentNomination: null, executed: null, executedDied: null, usedSlayer: false, publicActions: [],
    onBlock: null, tieFloor: null };
  g.messages = { public: [], evil: [], private: {} };
  g.skillEvents = [];
  // 邪恶阵营互认并拥有群聊（玩家端直接显示队友角色与邪恶阵营群聊）
  // 官方 Teensyville（5–6 人局）例外：邪恶阵营互不知情，群聊也不开
  g.evilChatOpen = evilMutualKnowledge(g);
  g.settings.stCanViewEvilChat = false;
  if (label) g.log.push({ at: Date.now(), text: label });
}
function dealRound(g, { firstRound = false, deal = null } = {}) {
  const script = g.script;
  const roster = g.players.slice().sort((a, b) => a.seat - b.seat).map(p => ({ id: p.id, name: p.name, seat: p.seat, profile: p.profile }));
  const pending = deal || (g.pendingDeal ? {
    deal: { assignment: g.pendingDeal.assignment, drunkBluff: g.pendingDeal.drunkBluff, report: g.pendingDeal.report },
    info: g.pendingDeal.dealInfo, source: g.pendingDeal.dealSource
  } : require('./dealer').take(g));
  g.dealInfo = pending?.info || null;
  g.dealSource = pending?.source || '本地规则';
  const assign = pending?.deal || assignRoles(roster, script, { locked: g.settings?.locked, excluded: g.settings?.excluded, avoid: g.lastRoles || {} });
  assertDealCounts(script, roster.map(p => p.id), assign.assignment);
  g.pendingDeal = null;
  g.assignmentReport = assign.report;
  g.lastRoles = {};
  for (const p of g.players) {
    p.roleId = assign.assignment[p.id];
    g.lastRoles[p.id] = p.roleId;
    p.displayedRoleId = null; p.alive = true; p.poisoned = false; p.drunk = false; p.protected = false;
    p.ghostVote = true; p.abilityUsed = false; p.masterId = null; p.demonRedeemed = false;
    p.slayerDeclared=false; p.promotedFrom = null; p.turnsDemon = false; p.statuses = [];
  }
  if (assign.drunkBluff) {
    const drunk = g.players.find(p => p.roleId === 'drunk');
    if (drunk) { drunk.displayedRoleId = assign.drunkBluff; addStatus(g, drunk, 'drunk', { source: 'drunk', permanent: true, day: 0, phase: 'night' }); }
  }
  const goodPlayers = g.players.filter(p => charOf(g, p).alignment === 'good');
  g.fortuneTellerRedHerring = g.dealInfo?.red || (goodPlayers.length ? pick(goodPlayers).id : null);
  recomputeDerived(g);
  const roundLabel = g.roundNo > 1 ? `第 ${g.roundNo} 局 · ` : '';
  for (const p of g.players) {
    const shown = p.drunk && p.displayedRoleId ? script.characters[p.displayedRoleId] : charOf(g, p);
    const teamHint = `（阵营：${shown.alignment === 'good' ? '善良' : '邪恶'}）`;
    pushPrivate(g, p.id, `【${roundLabel}你的角色】${shown.name} ${teamHint}\n${shown.ability}`, 'role');
  }
  record(g, 'game_start', { text: `${roundLabel}开局：${script.name}，${g.players.length} 人，已重新配角` });
  return assign;
}
function continueGame(g) {
  if (g.phase !== 'ended' && !g.winner) throw new Error('当前对局尚未结束，不能直接开启下一局');
  g.roundNo = (g.roundNo || 1) + 1;
  g.createdAt = Date.now();
  resetRoundRuntime(g, `第 ${g.roundNo} 局开始（同房间继续，玩家与座次保留）`);
  // 保留：房间 id、stKey、playerTokens、玩家座位/姓名/画像
  dealRound(g);
  pushPublic(g, `【第 ${g.roundNo} 局开始】${g.script.name} · ${g.players.length} 人局。夜幕降临，请所有人闭眼。`, 'system');
  beginNight(g, true);
  saveGames();
  return g;
}

// ---------------- 夜晚步骤执行 ----------------
function nightStepRequiresInput(step) {
  return ['poison', 'fortune_teller', 'monk', 'imp_kill', 'scarlet_woman_kill', 'ravenkeeper', 'butler'].includes(step);
}
const AUTO_STEPS = new Set(['minion_group','poison','imp_info','washerwoman','librarian','investigator','chef','empath',
  'fortune_teller','butler','spy','monk','imp_kill','scarlet_woman','ravenkeeper','undertaker','clockmaker']);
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
// 夜晚玩家行动：说书人自动私信提问 + 限时（默认 20 秒）；按夜序等这名玩家完成/超时后再轮到下一位
function setNightAwaiting(g, a) {
  const sec = Math.max(3, Number(g.settings?.skillChoiceSeconds) || 20);
  const now = Date.now();
  a.seconds = sec;
  a.startedAt = now;
  a.deadline = now + sec * 1000;
  // 两段式：先问「是否使用技能（是 / 否）」，选「是」后再进入选目标阶段
  a.stage = a.stage || 'confirm';
  g.night.awaiting = a;
  const actor = g.players.find(p => p.id === a.playerId);
  if (actor) {
    pushPrivate(g, actor.id,
      `【说书人·技能询问】轮到你行动「${a.label}」：${a.prompt}。\n请在 ${sec} 秒内做出选择；超时未选择将默认不使用本次技能。`,
      'storyteller', { from: 'storyteller', skillAsk: true, nightStep: a.step, deadline: a.deadline });
  }
  return a;
}
function skipAwaiting(g, reason = 'skip') {
  const a = g.night.awaiting;
  if (!a) return null;
  const actor = g.players.find(p => p.id === a.playerId);
  const sec = a.seconds || g.settings?.skillChoiceSeconds || 20;
  g.night.awaiting = null;
  g.night.stepIndex++;
  if (actor) {
    const text = reason === 'timeout'
      ? `【说书人】超过 ${sec} 秒未选择，本次「${a.label}」视为未使用技能。`
      : `【说书人】你放弃了本次「${a.label}」，视为未使用技能。`;
    pushPrivate(g, actor.id, text, 'storyteller', { from: 'storyteller', skillSkip: true });
    recordBy(g, actor, 'night_action', { text: `${actor.name}（${actor.seat}号）${reason === 'timeout' ? '超时未选择' : '放弃'}「${a.label}」，本次技能未使用`, secret: true });
    g.night.events.push(`${actor.name} ${reason === 'timeout' ? '超时未行动（技能未使用）' : '放弃行动（技能未使用）'}`);
    addSkillEvent(g, { playerId: a.playerId, label: a.label || '',
      detail: reason === 'timeout' ? `超过 ${sec} 秒未选择 → 本次未使用技能` : '选择「不是」→ 跳过，本次未使用技能',
      needsST: false, auto: false });
  }
  return { skipped: true, playerId: a.playerId, reason, label: a.label };
}
function skipNightAction(g, playerId) {
  if (!g.night.awaiting) throw new Error('当前没有待执行的行动');
  if (g.night.awaiting.playerId !== playerId) throw new Error('还不是你行动');
  return skipAwaiting(g, 'skip');
}
// 「是否使用技能」选「是」→ 进入目标选择阶段（重新计时 20 秒）
function confirmNightAction(g, playerId) {
  const a = g.night.awaiting;
  if (!a) throw new Error('当前没有待执行的行动');
  if (a.playerId !== playerId) throw new Error('还不是你行动');
  if (a.stage === 'select') return { ok: true, stage: 'select', awaiting: a };
  const sec = Math.max(3, Number(g.settings?.skillChoiceSeconds) || 20);
  const now = Date.now();
  a.stage = 'select';
  a.startedAt = now;
  a.deadline = now + sec * 1000;
  const p = g.players.find(x => x.id === playerId);
  if (p) pushPrivate(g, p.id, `【说书人】你选择使用「${a.label}」。请选择目标：${a.prompt || ''}`, 'storyteller', { from: 'storyteller', skillUse: true });
  saveGames();
  return { ok: true, stage: 'select', awaiting: a };
}
// 技能动态：记录玩家何时使用了什么技能、结果/目标是什么；说书人端据此展示与弹窗提醒
function addSkillEvent(g, evt = {}) {
  if (!Array.isArray(g.skillEvents)) g.skillEvents = [];
  const p = g.players.find(x => x.id === evt.playerId);
  const role = p ? charOf(g, p) : null;
  const item = {
    id: 'SE' + Date.now().toString(36) + rand(999).toString(36),
    at: evt.at || Date.now(),
    playerId: p?.id || evt.playerId || '',
    seat: p?.seat || evt.seat || 0,
    name: p?.name || evt.name || '',
    roleName: role?.name || evt.roleName || '',
    label: evt.label || '',
    detail: evt.detail || '',
    needsST: !!evt.needsST,
    auto: evt.auto !== false
  };
  g.skillEvents.push(item);
  if (g.skillEvents.length > 80) g.skillEvents = g.skillEvents.slice(-80);
  saveGames();
  return item;
}
// 自动按夜序推进：依次执行所有可自动步骤，直到需要某位玩家选择、遇到需说书人裁定的引导步骤或夜序结束
function nightAutoRun(g) {
  let steps = 0, cards = 0;
  while (g.phase === 'night' && g.night.stepIndex < g.night.steps.length && steps < 200) {
    if (g.night.awaiting) break;
    const r = executeNightStep(g);
    steps++;
    if (r && r.card) { cards++; break; } // 引导卡步骤交给说书人手动推进
  }
  return { steps, cards, awaiting: g.night.awaiting ? g.night.awaiting.playerId : null,
    done: g.night.stepIndex >= g.night.steps.length };
}
function executeNightStep(g) {
  if (g.phase !== 'night') throw new Error('当前不是夜晚');
  if (g.night.awaiting) throw new Error('正在等待玩家行动');
  if (g.night.stepIndex >= g.night.steps.length) throw new Error('夜晚步骤已全部执行完毕');
  const step = g.night.steps[g.night.stepIndex];
  const s = step.step;
  // 未实现自动化的剧本步骤 → 生成说书人裁定卡，按序引导而不泄露具体身份
  // （钟表匠已实现本地自动结算，不因剧本里的 guide 标记而卡住）
  if ((step.guide && s !== 'clockmaker') || !AUTO_STEPS.has(s)) {
    const card = buildGuideCard(g, step);
    if (!g.storytellerCards) g.storytellerCards = [];
    g.storytellerCards.push(card);
    if(!g.director)pushPublic(g, `【说书人】按夜序进行：${step.label}`, 'system');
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
  // 官方：「选择一名玩家」的能力可以选择任何玩家——活人或死者（Imp 官方注释：任何角色能力说「choose a player」都可选死者）
  const targetOptions = (includeDead = false) => g.players.filter(p => includeDead || p.alive)
    .map(p => ({ id: p.id, name: p.name, seat: p.seat, alive: !!p.alive }));

  // 若步骤指定了角色且该角色不在场或已死亡，自动跳过
  if (step.character && !allowed(actor)) { g.night.stepIndex++; return { skipped: true, label: step.label }; }
  // 自动步骤若对应角色不在场或已死亡，安全跳过（例如厨师/恶魔不在场或已被猎手击杀）
  // 例外：渡鸦看守者是在「夜晚死亡」时才被唤醒，由下面的分支专门处理
  if (s !== 'minion_group' && s !== 'ravenkeeper' && AUTO_STEPS.has(s) && !actor) {
    g.night.stepIndex++; return { skipped: true, label: step.label };
  }
  // 官方：恶魔的「三个不在场角色（伪装）」只在 7 人及以上提供；爪牙信息任何人数都提供
  if (s === 'imp_info' && g.players.length < 7) {
    g.night.stepIndex++; return { skipped: true, label: step.label };
  }
  if (s === 'minion_group') {
    // 官方 Teensyville（5–6 人局）：邪恶阵营互不知情——不发互认私信，邪恶群聊也不能开
    //（群聊一开就等于直接互认，与官方规则冲突）
    if (teensyvilleMode(g)) {
      g.evilChatOpen = false;
      g.night.events.push('本局不足 7 人：邪恶阵营互不知情（官方小人数局规则）');
      record(g, 'night_action', { text: '邪恶阵营未互认（官方小人数局规则：5–6 人局邪恶互不知情）', secret: true });
      g.night.stepIndex++;
      return { label: step.label, done: true };
    }
    // 官方：爪牙信息（Minion info）任何人数都有——爪牙知道恶魔是谁；
    // 7 人及以上恶魔才知道谁是爪牙并拿到三个伪装；6 人及以下恶魔不知道爪牙是谁。
    // 接收方 = 真邪恶玩家 + 醉酒的玩家（官方：醉酒的玩家被当作所装角色对待，同样该收到互认信息）
    for (const m of g.players.filter(p => evilPerspective(g, p))) {
      const ek = evilKnowledge(g, m.id);
      if (!ek) continue;
      // 中毒者照常收到（内容为假名单，说书人必须欺骗）；醉酒者照常收到真名单
      const text = ek.askerType === 'demon'
        ? (ek.hiddenMinions
          ? `【邪恶阵营】本局人数不足 7 人：你不知道自己的爪牙是谁，也没有伪装身份（官方规则）。`
          : `【邪恶阵营】你的爪牙：${ek.minions.map(x => `${x.name}(${x.seat}号)`).join('、') || '无'}`)
        : `【邪恶阵营】你的恶魔是：${ek.demon ? `${ek.demon.name}(${ek.demon.seat}号)` : '未知'}\n你的邪恶队友：${ek.minions.filter(x => x.id !== m.id).map(x => `${x.name}(${x.seat}号)`).join('、') || '无'}`;
      pushPrivate(g, m.id, text, 'night');
    }
    g.night.events.push('邪恶阵营已互认');
    g.evilChatOpen = evilMutualKnowledge(g);
    record(g, 'night_action', { text: '邪恶阵营互认（已开放群聊）', secret: true });
    g.night.stepIndex++;
    return { label: step.label, done: true };
  }
  if (s === 'imp_info') {
    const notInPlay = Object.entries(g.script.characters)
      .filter(([id, c]) => c.alignment === 'good' && !g.players.some(p => p.roleId === id))
      .map(([, c]) => c.name);
    const infoText = `【首夜·恶魔情报】不在场的善良角色：${(g.dealInfo?.bluffs?.length===3?g.dealInfo.bluffs:shuffle(notInPlay).slice(0,3)).join('、')}`;
    pushPrivate(g, actor.id, infoText, 'night');
    recordBy(g, actor, 'info', { tag: 'imp_info', text: infoText, secret: true });
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'washerwoman') {
    const pool = g.players.filter(p => p.id !== actor.id);
    const towns = shuffle(pool.filter(p => charOf(g, p).type === 'townsfolk'));
    const pair=g.dealInfo?.pairs?.[s];
    if(pair)towns.sort((a,b)=>Number(b.id===pair[0])-Number(a.id===pair[0]));
    const others = shuffle(pool.filter(p => p.id !== towns[0]?.id));
    if(pair)others.sort((a,b)=>Number(b.id===pair[1])-Number(a.id===pair[1]));
    const [first,second]=shuffle([towns[0],others[0]]);
    if (towns[0] && others[0]) {
      const truth = `【首夜·洗衣妇】${first.name}(${first.seat}号) 与 ${second.name}(${second.seat}号) 中，有一位是【${charOf(g, towns[0]).name}】。`;
      const lieRole = misinfo(g, actor, 'washerwoman', () => {
        const wrong = Object.values(g.script.characters).filter(c => c.type === 'townsfolk' && c.name !== charOf(g, towns[0]).name);
        return pick(wrong).name;
      });
      const lie = `【首夜·洗衣妇】${first.name}(${first.seat}号) 与 ${second.name}(${second.seat}号) 中，有一位是【${lieRole}】。`;
      const st = statusCheck(g, actor); // 交付瞬间状态判定
      const msg = st.mustDeceive ? lie : truth;
      pushPrivate(g, actor.id, msg, 'night');
      recordBy(g, actor, 'info', { tag: 'washerwoman', text: msg, secret: true });
    }
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'librarian') {
    const pool = g.players.filter(p => p.id !== actor.id);
    const outs = shuffle(pool.filter(p => charOf(g, p).type === 'outsider'));
    const pair=g.dealInfo?.pairs?.[s];
    if(pair)outs.sort((a,b)=>Number(b.id===pair[0])-Number(a.id===pair[0]));
    const others = shuffle(pool.filter(p => p.id !== outs[0]?.id));
    if(pair)others.sort((a,b)=>Number(b.id===pair[1])-Number(a.id===pair[1]));
    const [first,second]=shuffle([outs[0],others[0]]);
    const st = statusCheck(g, actor);
    let msg;
    if (!outs[0]) msg = '【首夜·图书管理员】本局没有外来者。';
    else {
      const text = `【首夜·图书管理员】${first.name}(${first.seat}号) 与 ${second.name}(${second.seat}号) 中，有一位是外来者【${charOf(g, outs[0]).name}】。`;
      msg = st.mustDeceive ? '【首夜·图书管理员】本局没有外来者。' : text;
    }
    pushPrivate(g, actor.id, msg, 'night');
    recordBy(g, actor, 'info', { tag: 'librarian', text: msg, secret: true });
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'investigator') {
    const pool = g.players.filter(p => p.id !== actor.id);
    const mins = shuffle(pool.filter(p => charOf(g, p).type === 'minion'));
    const pair=g.dealInfo?.pairs?.[s];
    if(pair)mins.sort((a,b)=>Number(b.id===pair[0])-Number(a.id===pair[0]));
    const others = shuffle(pool.filter(p => p.id !== mins[0]?.id));
    if(pair)others.sort((a,b)=>Number(b.id===pair[1])-Number(a.id===pair[1]));
    const [first,second]=shuffle([mins[0],others[0]]);
    if (mins[0] && others[0]) {
      const text = `【首夜·调查员】${first.name}(${first.seat}号) 与 ${second.name}(${second.seat}号) 中，有一位是爪牙【${charOf(g, mins[0]).name}】。`;
      const st = statusCheck(g, actor);
      const msg = st.mustDeceive ? '【首夜·调查员】本局没有爪牙。' : text;
      pushPrivate(g, actor.id, msg, 'night');
      recordBy(g, actor, 'info', { tag: 'investigator', text: msg, secret: true });
    }
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'chef') {
    const order = g.players.slice().sort((a, b) => a.seat - b.seat);
    let pairs = 0;
    for (let i = 0; i < order.length; i++) if (registersAsEvil(g, order[i]) && registersAsEvil(g, order[(i + 1) % order.length])) pairs++;
    const fakePairs = misinfo(g, actor, 'chef', [0,1,2,3].filter(x => x !== pairs));
    const st = statusCheck(g, actor);
    const msg = `【首夜·厨师】相邻而坐的邪恶玩家共有 ${st.mustDeceive ? fakePairs : pairs} 对。`;
    pushPrivate(g, actor.id, msg, 'night');
    recordBy(g, actor, 'info', { tag: 'chef', text: msg, secret: true });
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'empath') {
    const nb = seatNeighbors(g, actor);
    const count = nb.filter(p => registersAsEvil(g, p)).length;
    const fakeCount = misinfo(g, actor, 'empath:' + g.day, [0,1,2].filter(x => x !== count));
    const st = statusCheck(g, actor);
    const msg = `【第${g.day}夜·共情者】你左右两侧存活玩家中有 ${st.mustDeceive ? fakeCount : count} 名邪恶玩家。`;
    pushPrivate(g, actor.id, msg, 'night');
    recordBy(g, actor, 'info', { tag: 'empath', text: msg, secret: true });
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  // 钟表匠：纯信息技能，本地直接算恶魔与爪牙最近座次距离；即使剧本标记 guide 也自动结算（仅显示给说书人）
  if (s === 'clockmaker') {
    const ring = g.players.slice().sort((a, b) => a.seat - b.seat);
    const demon = ring.find(p => p.alive && charOf(g, p).type === 'demon');
    const aliveMinions = ring.filter(p => p.alive && charOf(g, p).type === 'minion');
    const span = seatSpan(g);
    const dIdx = demon ? ring.indexOf(demon) : -1;
    const mIdx = ring.map((p, i) => ({ p, i })).filter(x => x.p.alive && charOf(g, x.p).type === 'minion');
    let truth = 0;
    // 距离按物理座位号计算（座位有缺口时不压缩），与 recomputeDerived 的座位环一致
    if (dIdx >= 0 && mIdx.length) truth = Math.min(...mIdx.map(x => ringDistanceSeats(demon.seat, x.p.seat, span)));
    const maxD = Math.max(1, Math.floor(span / 2));
    const fakeOpts = Array.from({ length: maxD }, (_, i) => i + 1).filter(x => x !== truth);
    const fake = misinfo(g, actor, 'clockmaker', fakeOpts.length ? fakeOpts : [truth]);
    const st = statusCheck(g, actor);
    const val = st.mustDeceive ? fake : truth;
    const msg = `【首夜·钟表匠】恶魔与爪牙之间最近的距离是 ${val} 座。`;
    pushPrivate(g, actor.id, msg, 'night');
    recordBy(g, actor, 'info', { tag: 'clockmaker', text: msg, secret: true });
    addSkillEvent(g, { playerId: actor.id, label: step.label || '钟表匠', detail: `得知恶魔与爪牙最近距离：${val} 座`, needsST: false, auto: true });
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'undertaker') {
    const ex = g.night.executedToday;
    const text = ex ? `【第${g.day}夜·送葬者】今天白天被处决的 ${ex.name} 是【${charOf(g, ex).name}】。` : `【第${g.day}夜·送葬者】今天白天无人被处决。`;
    const st = statusCheck(g, actor);
    const msg = st.mustDeceive ? `【第${g.day}夜·送葬者】今天白天无人被处决。` : text;
    pushPrivate(g, actor.id, msg, 'night');
    recordBy(g, actor, 'info', { tag: 'undertaker', text: msg, secret: true });
    g.night.stepIndex++; return { label: step.label, done: true };
  }
  if (s === 'spy') {
    const roster = g.players.slice().sort((a, b) => a.seat - b.seat).map(p => `${p.seat}号 ${p.name}：${charOf(g, p).name}${p.alive ? '' : '（死亡）'}`).join('\n');
    const msg = `【第${g.day}夜·间谍·全场魔典】\n${roster}\n\n今夜已发生：${g.night.events.join('；') || '无'}`;
    pushPrivate(g, actor.id, msg, 'night');
    recordBy(g, actor, 'info', { tag: 'spy', text: msg, secret: true });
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
    // 官方：渡鸦看守者在夜晚死亡时会被唤醒；中毒/醉酒也会被唤醒（失能只让能力无效，信息由说书人给假）
    // 官方：可以选择死者
    if (rk && !rk.alive && g.night.killedTonight.includes(rk.id)) {
      setNightAwaiting(g, { step: s, label: step.label, playerId: rk.id,
        prompt: '你在夜晚死去，请选一名玩家（可选死者），我会告诉你其角色', options: targetOptions(true), count: 1 });
      return { awaiting: rk.id, label: step.label };
    }
    g.night.stepIndex++; return { skipped: true, label: step.label };
  }
  // 需要玩家行动的步骤
  if (nightStepRequiresInput(s)) {
    let prompt = step.label;
    let opts = targetOptions(true); // 官方：「choose a player」可以选择死者
    let pid = actor.id;
    if (s === 'poison') prompt = '选择一名玩家，使其中毒至下次黄昏';
    if (s === 'fortune_teller') { prompt = '请选择两名玩家（可重复选同一人），可选自己或死者。我会告诉你其中是否有恶魔'; opts=g.players.map(({id,name,seat,alive})=>({id,name,seat,alive})); }
    if (s === 'monk') { prompt = '选择除自己以外的一名玩家保护，今晚恶魔能力对他无效'; opts = opts.filter(o => o.id !== actor.id); }
    if (s === 'imp_kill') prompt = '请选择今晚的攻击目标（可选死者，攻击死者今晚无人死亡）。若你以此方式自杀，可能有爪牙继任';
    if (s === 'scarlet_woman_kill') { prompt = '你已成为新恶魔，选择一名玩家杀死'; pid = actor.id; }
    if (s === 'butler') { prompt = '选择除自己以外的一名玩家作为主人'; opts = opts.filter(o => o.id !== actor.id); }
    setNightAwaiting(g, { step: s, label: step.label, playerId: pid, prompt, options: opts, count: s === 'fortune_teller' ? 2 : 1 });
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
  // 官方：「choose a player」的能力可以选择任何玩家——活人或死者（Imp 官方注释）
  if (targets.some(t => !t)) throw new Error('目标不存在');
  const actor = g.players.find(p => p.id === playerId);
  if ((a.step === 'monk' || a.step === 'butler') && targets[0].id === actor.id)
    throw new Error('该能力不能选择自己');
  // 占卜师允许两次选同一人（官方：choose 2 players, they might be the same player twice）
  const st = statusCheck(g, actor); // 行动结算瞬间的状态判定
  const incap = st.incapacitated;
  let eventDetail = '';
  if (a.step === 'poison') {
    // 投毒死者无意义（死者已无能力），记录但不生效
    if (!incap && targets[0].alive) addStatus(g, targets[0], 'poisoned', { source: 'poisoner', sourceId: actor.id, expires: 'nextDusk' });
    const evt = incap ? `投毒者选择了 ${targets[0].name}（能力未生效）`
      : (targets[0].alive ? `投毒者毒了 ${targets[0].name}` : `投毒者选择了已死亡的 ${targets[0].name}（无效）`);
    g.night.events.push(evt);
    recordBy(g, actor, 'night_action', { targetId: targets[0].id, targetName: targets[0].name, text: evt, secret: true });
    pushPrivate(g, actor.id, `【投毒者】已收到你的下毒目标：${targets[0].seat} 号。`, 'night');
    eventDetail = `选择 ${targets[0].seat}号 ${targets[0].name}${incap ? '（能力未生效）' : ''}`;
  } else if (a.step === 'fortune_teller') {
    const yes = targets.some(t => registersAsDemon(g, t)) || targets.some(t => t.id === g.fortuneTellerRedHerring);
    const result = incap ? (yes ? '否' : '是') : (yes ? '是' : '否');
    const same = targets[0].id === targets[1].id;
    const msg = `【第${g.day}夜·占卜师】你选择了 ${same ? targets[0].name + '(' + targets[0].seat + '号) 两次' : targets.map(t => t.name + '(' + t.seat + '号)').join(' 与 ')}，结果是：${result}。`;
    pushPrivate(g, actor.id, msg, 'night');
    recordBy(g, actor, 'info', { tag: 'fortune_teller', text: msg, secret: true, targetId: targets[0].id });
    g.night.events.push(`占卜师查验了 ${targets.map(t => t.name).join('、')}`);
    eventDetail = `选择 ${targets.map(t => t.seat + '号 ' + t.name).join(' 与 ')} → 结果：${result}`;
  } else if (a.step === 'monk') {
    // 守护死者无意义
    if (!incap && targets[0].alive) addStatus(g, targets[0], 'protected', { source: 'monk', sourceId: actor.id, expires: 'dawn' });
    const evt = incap ? `僧侣选择了 ${targets[0].name}（能力未生效）`
      : (targets[0].alive ? `僧侣守护了 ${targets[0].name}` : `僧侣选择了已死亡的 ${targets[0].name}（无效）`);
    g.night.events.push(evt);
    recordBy(g, actor, 'night_action', { targetId: targets[0].id, targetName: targets[0].name, text: evt, secret: true });
    pushPrivate(g, actor.id, `【僧侣】今夜你守护了 ${targets[0].name}(${targets[0].seat}号)。`, 'night');
    eventDetail = `守护 ${targets[0].seat}号 ${targets[0].name}${incap ? '（能力未生效）' : ''}`;
  } else if (a.step === 'imp_kill' || a.step === 'scarlet_woman_kill') {
    resolveDemonKill(g, actor, targets[0]);
    eventDetail = g.night.events[g.night.events.length - 1] || `选择击杀 ${targets[0].seat}号 ${targets[0].name}`;
  } else if (a.step === 'ravenkeeper') {
    // 官方：渡鸦看守者看到的是「对外身份」（隐士/间谍可被注册成别的角色）
    let roleName = registeredRoleName(g, targets[0]);
    if (st.mustDeceive) {
      // 中毒：信息反馈必须欺骗 → 给一个错误的角色
      const wrongs = Object.values(g.script.characters).filter(c => c.name !== roleName);
      roleName = misinfo(g, actor, 'ravenkeeper', () => (wrongs.length ? pick(wrongs).name : roleName));
    }
    const msg = `【渡鸦看守者】${targets[0].name}(${targets[0].seat}号) 的真实身份是【${roleName}】。`;
    pushPrivate(g, actor.id, msg, 'night');
    recordBy(g, actor, 'info', { tag: 'ravenkeeper', text: msg, secret: true });
    eventDetail = `查验 ${targets[0].seat}号 ${targets[0].name} → ${roleName}`;
  } else if (a.step === 'butler') {
    actor.masterId = targets[0].id;
    addStatus(g, actor, 'master', { source: 'butler', masterId: targets[0].id });
    recordBy(g, actor, 'night_action', { targetId: targets[0].id, targetName: targets[0].name, text: `管家选择 ${targets[0].name} 为主人`, secret: true });
    pushPrivate(g, actor.id, `【管家】你的主人是 ${targets[0].name}(${targets[0].seat}号)。`, 'night');
    eventDetail = `选择 ${targets[0].seat}号 ${targets[0].name} 为主人`;
  }
  actor.abilityUsed = true;
  // 纯信息技（占卜师 / 渡鸦看守者）本地自动结算、无需说书人操作；其余技能提醒说书人立即查看/执行
  const autoInfo = ['fortune_teller', 'ravenkeeper'].includes(a.step);
  addSkillEvent(g, { playerId, label: a.label || '', detail: eventDetail, needsST: !autoInfo, auto: true });
  g.night.awaiting = null;
  g.night.stepIndex++;
  saveGames();
  return { ok: true };
}

// 官方（镇长）：夜里将死时，由说书人决定「镇长真的死」还是「另一名玩家代替镇长死」
// 若替代者是死者 / 士兵 / 被僧侣守护者 → 今晚无人死亡（官方 Mayor 注释）
function resolveMayorDecision(g, demon, mayor) {
  const choice = g.night && g.night.mayorChoice;
  if (choice) {
    if (choice.mayorDies) return { mayorDies: true, substitute: null };
    const sub = choice.targetId ? g.players.find(p => p.id === choice.targetId) : null;
    if (sub) {
      if (!sub.alive || sub.roleId === 'soldier' || sub.protected) return { mayorDies: false, substitute: null };
      return { mayorDies: false, substitute: sub };
    }
  }
  // 默认（自动主持）：镇长活下来，由一名合法玩家代死；按座号顺序取第一个（不随机，保证可复现）
  const alt = g.players.filter(p => p.alive && p.id !== mayor.id && p.id !== demon.id && p.roleId !== 'soldier' && !p.protected);
  if (alt.length) return { mayorDies: false, substitute: alt[0] };
  return { mayorDies: true, substitute: null };
}
function resolveDemonKill(g, demon, target) {
  let killed = null;
  if (isIncapacitated(demon)) {
    // 恶魔中毒/醉酒：今晚的击杀不生效，但对外不解释原因
    g.night.events.push(`${demon.name} 的攻击未造成死亡`);
    recordBy(g, demon, 'night_action', { targetId: target.id, targetName: target.name, text: `${demon.name} 攻击 ${target.name}，未造成死亡`, secret: true });
    return;
  }
  // 官方：恶魔可以攻击已死亡的玩家——今晚没有人死亡
  if (!target.alive) {
    g.night.events.push(`${demon.name} 攻击了已死亡的 ${target.name}，今晚无人死亡`);
    recordBy(g, demon, 'night_action', { targetId: target.id, targetName: target.name, text: `${demon.name} 攻击已死亡的 ${target.name}，无人死亡`, secret: true });
    return;
  }
  let killText = '';
  if (target.protected) {
    g.night.events.push(`${demon.name} 攻击 ${target.name}，但被僧侣守护`);
    killText = `${demon.name} 攻击 ${target.name}，但被僧侣守护，无人死亡`;
  } else if (target.roleId === 'soldier' && !isIncapacitated(target)) {
    g.night.events.push(`${demon.name} 攻击 ${target.name}，但士兵免疫`);
    killText = `${demon.name} 攻击 ${target.name}，士兵免疫，无人死亡`;
  } else if (target.roleId === 'mayor' && !isIncapacitated(target)) {
    // 镇长：夜里将死 → 由说书人裁定镇长是否真的死 / 是否由他人代死
    const decision = resolveMayorDecision(g, demon, target);
    if (decision.substitute) {
      killed = decision.substitute;
      killPlayer(g, killed);
      g.night.events.push(`${demon.name} 攻击镇长，${killed.name} 替镇长死去`);
      killText = `${demon.name} 攻击镇长，${killed.name} 替镇长死去`;
    } else if (decision.mayorDies) {
      killed = target;
      killPlayer(g, target);
      g.night.events.push(`${demon.name} 杀死了镇长 ${target.name}`);
      killText = `${demon.name} 杀死了镇长 ${target.name}`;
    } else {
      g.night.events.push(`${demon.name} 攻击镇长，但今晚无人死亡`);
      killText = `${demon.name} 攻击镇长，但今晚无人死亡`;
    }
  } else {
    killed = target;
    killPlayer(g, target);
    g.night.events.push(`${demon.name} 杀死了 ${target.name}`);
    killText = `${demon.name} 杀死了 ${target.name}`;
  }
  recordBy(g, demon, 'night_action', { targetId: target.id, targetName: target.name, text: killText, secret: true });
  if (killed) g.night.killedTonight.push(killed.id);
  // 小恶魔自杀 → 恶魔死时存活 ≥5 人（即死后仍 ≥4 人）才由爪牙继任；猩红女巫优先
  // 官方：不足 5 人时善良直接获胜，不再继任；新任小恶魔当夜不再行动
  if (demon.roleId === 'imp' && target.id === demon.id && killed) {
    const aliveNow = g.players.filter(p => p.alive).length;
    const aliveMinions = g.players.filter(p => p.alive && charOf(g, p).type === 'minion' && !isIncapacitated(p));
    const sw = aliveMinions.find(p => p.roleId === 'scarlet_woman');
    const minion = aliveNow >= 4 ? (sw || aliveMinions[0]) : null;
    if (minion) {
      minion.roleId = 'imp';
      minion.turnsDemon = true;
      pushPrivate(g, minion.id, '【小恶魔继任】原小恶魔自杀，你成为新的小恶魔！（今晚你不再行动）', 'night');
      pushPrivate(g, minion.id, `【你的角色】小恶魔（邪恶阵营）\n${g.script.characters.imp.ability}`, 'role');

      recordBy(g, minion, 'role_change', { text: `${minion.name}（${minion.seat}号）继任成为新的小恶魔（当夜不再行动）`, secret: true });
      recomputeDerived(g);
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
  if(g.director){
    const names=dead.slice().sort((a,b)=>a.seat-b.seat).map(p=>p.seat+' 号').join('、');
    summary='【说书人 · 第 '+g.day+' 天】天亮了，请睁眼。'+(names?'昨夜，'+names+' 死亡。':'昨夜无人死亡。')+'场上还有 '+alive.length+' 人存活。';
    if(dead.length)summary+='死者可以继续讨论，不能提名，还可投一次赞成票。';
  }
  broadcastStatus(g, summary, 'dawn');
  // 只在黎明清除僧侣守护；中毒持续到下一个黄昏（入夜）才失效
  for (const p of g.players) {
    removeStatus(g, p, 'protected');
  }
  g.phase = 'day';
  g.dayState = { mode: 'free', speechOrder: g.players.filter(p => p.alive).sort((a, b) => a.seat - b.seat).map(p => p.id),
    speechIndex: -1, speechEndsAt: null, freeEndsAt: null, speeches: [], nominations: [], currentNomination: null,
    executed: null, usedSlayer: false, publicActions: [], onBlock: null, tieFloor: null };
  record(g, 'death', { text: dead.length ? `昨夜死亡：${dead.map(p => p.name + '(' + p.seat + '号)').join('、')}` : '平安夜，无人死亡', secret: false });
  recomputeDerived(g);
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
  // 轮流发言：从 1 号位开始，按座号顺时针依次发言（死亡玩家仍可发言）
  g.dayState.speechOrder = g.players.slice().sort((a, b) => a.seat - b.seat).map(p => p.id);
  g.dayState.speechIndex = 0;
  g.dayState.speeches = [];
  g.dayState.freeEndsAt = null;
  broadcastStatus(g, `【轮流发言】按座号顺时针发言，每人限时 ${fmtMinutes(g.settings.speechSeconds || 120)}。`, 'speech');
  nextSpeech(g);
}
function fmtMinutes(sec) { return sec%60?sec+' 秒':sec/60+' 分钟'; }
function nextSpeech(g, now = Date.now()) {
  const order = g.dayState.speechOrder;
  if (g.dayState.speechIndex < 0) g.dayState.speechIndex = 0;
  const sec = g.settings.speechSeconds || 120;
  if (g.dayState.speechIndex >= order.length) {
    // 轮流发言结束 → 最后 2 分钟自由发言，时间到后自动进入提名阶段
    const freeSec = g.settings.freeSpeechSeconds || 120;
    g.dayState.mode = 'free';
    g.dayState.speechEndsAt = null;
    g.dayState.freeEndsAt = now + freeSec * 1000;
    broadcastStatus(g, `【自由发言】轮流发言结束，现在进入 ${fmtMinutes(freeSec)}自由发言，时间到后自动进入提名阶段。`, 'system');
    record(g, 'speech_end', { text: `轮流发言结束，进入 ${fmtMinutes(freeSec)}自由发言`, secret: false });
    return;
  }
  const cur = g.players.find(p => p.id === order[g.dayState.speechIndex]);
  if (!cur) { g.dayState.speechIndex++; return nextSpeech(g, now); }
  g.dayState.freeEndsAt = null;
  g.dayState.speechEndsAt = now + sec * 1000;
  broadcastStatus(g, `【轮流发言】现在由 ${cur.name}(${cur.seat}号${cur.alive ? '' : '·已死亡'}）发言，限时 ${fmtMinutes(sec)}。`, 'speech');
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
  if (g.phase !== 'day') throw new Error('只有白天可以进入提名阶段');
  g.dayState.mode = 'nomination';
  g.dayState.speechEndsAt = null;
  g.dayState.freeEndsAt = null;
  broadcastStatus(g, '【说书人】现在接受提名。每位存活玩家今天可提名一次，每人最多被提名一次。可以提名自己或死者。', 'system');
}
// 白天计时器：轮流发言超时自动换人；最后自由发言超时自动进入提名。说书人/玩家/后台推送都会调用，幂等。
function tickGame(g, now = Date.now()) {
  if (!g) return false;
  if (g.phase === 'night') {
    const a = g.night.awaiting;
    // 夜晚技能选择超时（默认 20 秒）→ 视为未使用技能，自动轮到下一位
    if (a && a.deadline && now >= a.deadline) {
      skipAwaiting(g, 'timeout');
      nightAutoRun(g);
      saveGames();
      return true;
    }
    return false;
  }
  if (g.phase !== 'day') return false;
  const ds = g.dayState;
  if (ds.mode === 'speech' && ds.speechEndsAt && now >= ds.speechEndsAt) {
    g.dayState.speechIndex++;
    nextSpeech(g, now);
    saveGames();
    return true;
  }
  if (ds.mode === 'free' && ds.freeEndsAt && now >= ds.freeEndsAt) {
    startNominationPhase(g);
    saveGames();
    return true;
  }
  return false;
}
function nominate(g, nominatorId, nomineeId, reason = '') {
  if(g.director&&g.dayState.mode!=='nomination')throw Error('请等待提名阶段');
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
    pushPublic(g,'【说书人】'+nom.seat+' 号提名了 '+target.seat+' 号。'+nom.seat+' 号立即被处决并死亡。今天不再投票，提名结束。','public');
    killPlayer(g, nom);
    g.dayState.executed = nom;
    g.dayState.executedDied = nom;
    g.dayState.publicActions.push({ type: 'virgin', actorId: target.id, targetId: nom.id });
    g.night.executedToday = nom;
    recordBy(g, target, 'public_ability', { targetId: nom.id, targetName: nom.name, text: `${target.name}(${target.seat}号) 亮出贞洁者，提名者 ${nom.name}(${nom.seat}号) 立即被处决`, secret: false });
    recordBy(g, nom, 'execution', { text: `${nom.name}(${nom.seat}号) 在提名后立即被处决`, secret: false });
    recomputeDerived(g);
    checkWin(g);
    if (!g.winner) beginNight(g, false);
    return { virgin: true, executed: nom.name };
  }
  if(target.roleId==='virgin')target.abilityUsed=true;
  // 提名者默认投出赞成票
  const obj = { nominatorId, nomineeId, reason, votes: g.director?{}:{ [nominatorId]: true }, settled: false };
  g.dayState.nominations.push(obj);
  g.dayState.currentNomination = obj;
  record(g, 'nomination', { actorId: nom.id, actorName: nom.name, seat: nom.seat, targetId: target.id, targetName: target.name,
    text: `${nom.name}(${nom.seat}号) 提名 ${target.name}(${target.seat}号)${reason ? '：' + reason : ''}`, secret: false });
  pushPublic(g, `【提名】${nom.name}(${nom.seat}号) 提名 ${target.name}(${target.seat}号)${reason ? '：' + reason : ''}。${g.director?"请提名者说明理由，被提名者回应。":"提名者默认赞成；请被提名人辩护，随后开始投票。"}`, 'nomination');
  return { nomination: obj };
}
function castVote(g, voterId, nomineeId, vote) {
  if (g.phase !== 'day') throw new Error('只有白天可以投票');
  const n = g.dayState.currentNomination;
  if (!n || n.settled) throw new Error('当前没有进行中的投票');
  if (n.nomineeId !== nomineeId) throw new Error('投票目标不匹配');
  if(g.director&&n.votes[voterId]!==undefined) throw Error('已经投票');
  const v = g.players.find(p => p.id === voterId);
  if (!v) throw new Error('投票者不存在');
  if (!g.director && voterId === n.nominatorId && vote === false) throw new Error('提名者默认投赞成票');
  if (!v.alive) {
    if (!v.ghostVote) throw new Error('你的幽灵票已用完');
    // 官方：死者的投票机会在「举手被计票」时即消耗（无论赞成还是反对）
    v.ghostVote = false;
  }
  const butler = g.players.find(p => p.roleId === 'butler' && p.alive && !isIncapacitated(p));
  if (butler && butler.id === voterId && butler.masterId) {
    const masterVote = n.votes[butler.masterId];
    if (g.director && vote && !masterVote)throw Error("主人尚未投赞成票，你可以选择不投票");
    if (!g.director && masterVote === undefined) throw new Error('需等主人投票后，管家才能投票');
    if (!g.director && masterVote !== vote) throw new Error('管家必须与主人投同一方向');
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
  record(g, 'vote_result', { actorId: n.nominatorId, targetId: n.nomineeId, targetName: target.name,
    text: `关于 ${target.name}(${target.seat}号)：${yea} 票赞成 / 门槛 ${threshold} → ${verdict}`, secret: false });
  pushPublic(g, `【投票结果】关于 ${target.name}：${yea} 票赞成 / ${alive} 人存活，门槛 ${threshold} 票 → ${verdict}`, 'vote');
  return n;
}
// 猩红女巫：恶魔以任何方式死亡时（处决/猎手/夜晚），若恶魔死亡后仍存活 ≥4 人（即死前 ≥5 人）且女巫健康，则她成为新恶魔
// 官方 Scarlet Woman：If there are 5 or more players alive & the Demon dies, you become the Demon.
function tryScarletWoman(g) {
  if (g.players.some(p => p.alive && charOf(g, p).type === 'demon')) return false;
  const sw = g.players.find(p => p.alive && p.roleId === 'scarlet_woman' && !isIncapacitated(p));
  if (!sw || g.players.filter(p => p.alive).length < 4) return false;
  const impEntry = Object.entries(g.script.characters).find(([id]) => id === 'imp')
    || Object.entries(g.script.characters).find(([, c]) => c.type === 'demon');
  if (!impEntry) return false;
  sw.roleId = impEntry[0];
  sw.promotedFrom = 'scarlet_woman';
  pushPrivate(g, sw.id, '【猩红女巫】恶魔已死，你成为新的恶魔（小恶魔）！', 'night');
  pushPrivate(g, sw.id, `【你的角色】小恶魔（邪恶阵营）\n${impEntry[1].ability}`, 'role');

  recordBy(g, sw, 'role_change', { text: `${sw.name}(${sw.seat}号) 继任成为新的恶魔`, secret: true });
  recomputeDerived(g); // 角色变化 → 更新派生字段（邻座邪恶、邪恶距离）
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
  // 官方：送葬者只学「今天真的因处决而死」的人——处决一名早已死亡的玩家不构成新的死亡
  g.dayState.executed = target;
  g.night.executedToday = target;
  let diedNow = false;
  if (target.alive) {
    killPlayer(g, target);
    diedNow = true;
    g.dayState.executedDied = target;
    pushPublic(g, `【处决】${target.name}(${target.seat}号) 被处决死亡。角色不公开，仍可发言并保留一次幽灵票。`, 'execution');
    record(g, 'execution', { targetId: target.id, targetName: target.name, text: `处决 ${target.name}(${target.seat}号)，已死亡（角色不公开）`, secret: false });
    // 圣徒被处决（且能力生效）→ 邪恶立刻获胜
    if (target.roleId === 'saint' && !isIncapacitated(target)) {
      recomputeDerived(g);
      return { executed: target.name, winner: finishGame(g, 'evil', '圣徒被处决，邪恶阵营获胜'), phase: g.phase };
    }
  } else {
    pushPublic(g, `【处决】${target.name}(${target.seat}号) 早已死亡，本次处决不再产生新的死亡。`, 'execution');
    record(g, 'execution', { targetId: target.id, targetName: target.name, text: `处决 ${target.name}(${target.seat}号)（已死亡，不再产生新的死亡）`, secret: false });
  }
  recomputeDerived(g);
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
  record(g, 'nomination_end', { text: '提名结束：今日无人进入待定区，无人被处决', secret: false });
  pushPublic(g, '【提名结束】今天没有唯一达到门槛的最高票者，无人被处决。白天结束。', 'system');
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
  const claim=g.scriptId==='trouble_brewing'&&options.claim==='slayer';
  const ability = claim ? {action:'slayer'} : shown.publicAbility;
  if (!ability) throw new Error('你没有可用的白天公开能力');
  const action = ability.action;
  if (action !== 'gossip' && (claim?p.slayerDeclared:p.abilityUsed)) throw new Error('本局能力已使用');
  const incap = isIncapacitated(p); // 中毒/醉酒：照常公开宣布，但能力不生效，绝不能报错暴露状态
  if (action === 'slayer') {
    const t = g.players.find(x => x.id === targetId);
    if (!t) throw new Error('请选择一名目标');
    if(p.slayerDeclared)throw Error('本局已宣告过猎手能力');
    p.slayerDeclared=true;
    const genuine=p.roleId==='slayer'&&!p.abilityUsed;
    if(shown.id==='slayer')p.abilityUsed=true;
    const isDemon = genuine && !incap && t.alive && registersAsDemon(g,t) && !(t.roleId==='recluse'&&isIncapacitated(t));
    pushPublic(g,'我声明自己是猎手，向 '+t.seat+' 号使用能力。','speech',{playerId:p.id,name:p.name,seat:p.seat});
    if (isDemon) {
      killPlayer(g, t);
      pushPublic(g,'【说书人】'+t.seat+' 号死亡。','public');
      tryScarletWoman(g);
    } else pushPublic(g,'【说书人】无事发生。','public');
    if (declaration && !claim) speak(g, playerId, declaration);
    g.dayState.publicActions.push({ type:'slayer', actorId:p.id, targetId:t.id, hit:isDemon });
    recordBy(g, p, 'public_ability', { targetId: t.id, targetName: t.name,
      text: `公开使用【猎手】选择 ${t.name}(${t.seat}号)${isDemon ? '，命中恶魔并击杀' : '，无事发生'}`, secret: false });
    recomputeDerived(g);
    checkWin(g);
    return { hit:isDemon, text: isDemon ? '命中恶魔！' : '无事发生' };
  }
  if (action === 'gossip') {
    // 官方：造谣者「每天」可以声明一次——按天计次，不能在同一天反复使用
    if (p.gossipDay === g.day) throw new Error('今天你已经用过造谣者了');
    p.gossipDay = g.day;
    const claim = String(declaration || '').trim();
    if (!claim) throw new Error('请填写公开声明');
    speak(g, playerId, `【造谣者声明】${claim}`);
    pushPublic(g, `【公开能力·造谣者】${p.name}(${p.seat}号) 公开声明：「${claim}」。声明真伪由说书人裁定；若正确且能力生效，今晚将有一名玩家死亡。`, 'public');
    g.dayState.publicActions.push({ type:'gossip', actorId:p.id, declaration:claim, incap });
    recordBy(g, p, 'public_ability', { text: `公开使用【造谣者】声明：「${claim}」`, secret: false });
    return { text:'声明已公开，请说书人裁定真伪' };
  }
  if (action === 'juggler') {
    const claim = String(declaration || '').trim();
    if (!claim) throw new Error('请填写公开猜测（最多五项，如：3号占卜师、5号士兵）');
    p.abilityUsed = true;
    speak(g, playerId, `【公开能力·杂耍艺人猜测】${claim}`);
    pushPublic(g, `【公开能力·杂耍艺人】${p.name}(${p.seat}号) 公开猜测：「${claim}」。说书人将在今晚告知猜对数量。`, 'public');
    g.dayState.publicActions.push({ type:'juggler', actorId:p.id, declaration:claim, incap });
    recordBy(g, p, 'public_ability', { text: `公开使用【杂耍艺人】猜测：「${claim}」`, secret: false });
    return { text:'猜测已公开，今晚将告知猜对数量' };
  }
  const label = shown.name;
  speak(g, playerId, `【公开能力·${label}】${declaration || '我公开使用能力'}`);
  pushPublic(g, `【公开能力·${label}】${p.name}(${p.seat}号) 公开宣布使用能力：${declaration || '请见公开频道'}`, 'public');
  g.dayState.publicActions.push({ type: action, actorId: p.id, declaration, incap });
  recordBy(g, p, 'public_ability', { text: `公开使用【${label}】：${declaration || '公开宣布使用能力'}`, secret: false });
  return { text:'已公开宣布' };
}

// ---------------- 胜负判定 ----------------
function finishGame(g, winner, reason) {
  if (g.winner) return g.winner;
  g.winner = winner;
  g.winnerReason = reason;
  g.phase = 'ended';
  pushPublic(g, `【对局结束】${winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利'} —— ${reason}。`, 'end');
  record(g, 'game_end', { text: `${winner === 'good' ? '善良' : '邪恶'}阵营胜利：${reason}`, secret: false });
  g.log.push({ at: Date.now(), text: `结束：${reason}` });
  saveGames();
  return g.winner;
}
function checkWin(g) {
  if (g.winner) return g.winner;
  const alive = g.players.filter(p => p.alive);
  const demonAlive = alive.some(p => charOf(g, p).type === 'demon');
  // 官方：恶魔死亡 → 善良获胜；只要还有 3 人及以上存活游戏继续，仅剩 2 人时邪恶获胜
  // 先判善良：恶魔全灭；若与「仅剩两名存活」同时发生，按官方规则善良优先
  if (!demonAlive) return finishGame(g, 'good', '场上已无存活的恶魔，善良阵营获胜');
  if (alive.length <= 2) return finishGame(g, 'evil', '仅剩两名存活玩家且恶魔存活，邪恶阵营获胜');
  return null;
}

// ---------------- 权限网关：身份判定 → 互认视角 → 回答判定 ----------------
// 第一步永远是「身份判定」：按真实魔典角色判定阵营/类型/状态，再决定该玩家有权知道什么。
// 规则依据：knowledge/storyteller_rules.json（conduct：不泄露其他玩家身份；poisoningAndDrunkenness：失能时信息反馈受影响）
// 与角色规则：魔术师（恶魔认为你是爪牙，爪牙认为你是恶魔）、隐士/间谍（查验注册阵营）、酒鬼（假身份）。
// 官方规则「Drunk」：醉酒玩家相信自己就是所装的那个角色，说书人应「把他当作该角色对待」。
// 因此醉酒的邪恶角色（酒鬼装恶魔/爪牙）同样拥有该角色的开局互认信息，且说书人照常正常回答他的提问；
// 失效的只是他的能力本身（对他人无效），以及——他并不自知。
function evilPerspective(g, p) {
  if (!p) return null;
  const shown = p.drunk && p.displayedRoleId ? g.script.characters[p.displayedRoleId] : null;
  if (shown && shown.alignment === 'evil') return { type: shown.type, role: shown, drunk: true, roleName: shown.name };
  const real = charOf(g, p);
  if (real.alignment === 'evil') return { type: real.type, role: real, drunk: false, roleName: real.name };
  return null;
}
function identityAccess(g, playerId) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) return { valid: false };
  const real = charOf(g, p);
  const shown = (p.drunk && p.displayedRoleId) ? g.script.characters[p.displayedRoleId] : real;
  const st = statusCheck(g, p);
  const isEvil = real.alignment === 'evil'; // 只看真实魔典；自称/伪装/酒鬼假身份都不算
  const persp = evilPerspective(g, p);     // 邪恶互认视角：真邪恶，或醉酒的「所装邪恶角色」
  return {
    valid: true, player: p, real, shown,
    alignment: real.alignment, type: real.type,
    // unreliable = 信息反馈必须欺骗（仅中毒）；醉酒者信息照常，只有能力对外失效
    unreliable: st.mustDeceive,
    reasons: st.reasons,
    poisoned: st.poisoned, drunk: st.drunk, incapacitated: st.incapacitated,
    isEvil,
    perspective: persp,
    // 有权获得开局互认信息（含逐座核验）。中毒者也有权——但拿到的必须是假信息。
    canUseEvilKnowledge: !!persp,
    // 「假的邪恶方」：善良却自称/以为自己是邪恶，或被邪恶阵营认知覆盖（魔术师/隐士）
    fakeEvil: !isEvil && (shown.alignment === 'evil' || p.roleId === 'magician' || p.roleId === 'recluse'),
    hasInfoSkill: !!LOCAL_SKILLS[shown.id]
  };
}
// 按提问者视角生成「开局邪恶互认」可知名单
// 规则依据（官方）：真恶魔/真爪牙首夜互认；魔术师做认知覆盖且绝不暴露其善良身份；
// 醉酒的玩家被「当作所装角色对待」，因此同样能问、能被正常回答，只是能力对外无效；
// 中毒的玩家信息反馈必须欺骗——说书人照常回答，但给的是假名单（整局自洽，写入假信息账本）。
function fmtEvilEntry(g, x, roleName, type) {
  return {
    id: x.id, seat: x.seat, name: x.name,
    roleId: x.covered ? null : x.roleId,
    roleName: roleName || x.__roleName || charOf(g, x).name,
    type: type || x.__type || charOf(g, x).type,
    covered: !!x.covered
  };
}
function evilKnowledge(g, playerId) {
  const acc = identityAccess(g, playerId);
  if (!acc.valid) return null;
  const persp = acc.perspective;
  if (!persp) return null; // 非邪恶视角（真善良/魔术师/隐士）没有互认信息
  const p = acc.player;
  const evil = g.players.filter(x => charOf(g, x).alignment === 'evil');
  const demon = evil.find(x => charOf(g, x).type === 'demon') || null;
  const minions = evil.filter(x => charOf(g, x).type === 'minion');
  let perceivedDemon = demon, perceivedMinions = minions;
  // 醉酒视角：被当作所装角色对待——装恶魔则「恶魔是自己」，装爪牙则自己是爪牙之一
  if (persp.drunk) {
    const selfCovered = { ...p, roleId: null, covered: true, __roleName: persp.role.name, __type: persp.type };
    if (persp.type === 'demon') perceivedDemon = selfCovered;
    else perceivedMinions = [...minions, selfCovered];
  }
  // 魔术师认知覆盖：恶魔认为魔术师是爪牙，爪牙认为魔术师是恶魔；不透露「魔术师」真名
  const magician = g.players.find(x => x.roleId === 'magician' && x.id !== playerId);
  if (magician) {
    const fake = { ...magician, roleId: null, covered: true };
    if (persp.type === 'demon') perceivedMinions = [...perceivedMinions, fake];
    else if (persp.type === 'minion') perceivedDemon = fake;
  }
  // 官方 Teensyville（5–6 人局）：整个邪恶阵营互不知情——恶魔不知道谁是爪牙，爪牙也不知道恶魔是谁
  // （说书人可用设置 evilInfoMode='full' 强制任何人数都互认——本产品「全人数互认」模式）
  let hiddenMinions = false, hiddenDemon = false;
  if (teensyvilleMode(g)) {
    if (persp.type === 'demon') {
      perceivedMinions = [];
      hiddenMinions = true;
    } else if (persp.type === 'minion') {
      // 只知道自己是爪牙；恶魔与其他爪牙一律不知（官方：邪恶阵营互不知情）
      perceivedDemon = null;
      perceivedMinions = perceivedMinions.filter(x => x.id === playerId);
      hiddenDemon = true;
    }
  }
  const fmt = (x, roleName, type) => fmtEvilEntry(g, x, roleName, type);
  const demonEntry = perceivedDemon ? fmt(perceivedDemon, perceivedDemon.covered ? '恶魔' : undefined, perceivedDemon.covered ? 'demon' : undefined) : null;
  const minionEntries = perceivedMinions.map(m => fmt(m, m.covered ? '爪牙' : undefined, m.covered ? 'minion' : undefined));
  const members = [];
  if (demonEntry) members.push(demonEntry);
  for (const m of minionEntries) members.push(m);
  // 中毒：必须欺骗——返回与真值不同的假名单（整局自洽）
  if (acc.unreliable) {
    const fake = misinfo(g, p, 'evil_knowledge', () => {
      const good = g.players.filter(x => charOf(g, x).alignment !== 'evil' && x.id !== p.id);
      const pool = good.length >= 2 ? good : g.players.filter(x => x.id !== p.id);
      const shuffled = shuffle(pool);
      const demonRole = Object.values(g.script.characters).find(c => c.type === 'demon');
      const minionRole = Object.values(g.script.characters).find(c => c.type === 'minion');
      const fakeDemon = { ...(shuffled[0] || p), roleId: null, covered: true, __roleName: demonRole ? demonRole.name : '恶魔', __type: 'demon' };
      const fakeMinion = { ...(shuffled[1] || shuffled[0] || p), roleId: null, covered: true, __roleName: minionRole ? minionRole.name : '爪牙', __type: 'minion' };
      const d = fmtEvilEntry(g, fakeDemon, '恶魔', 'demon');
      const mi = fmtEvilEntry(g, fakeMinion, '爪牙', 'minion');
      return { canKnowEvil: true, reliable: false, askerType: acc.type, demon: d, minions: [mi], members: [d, mi], hiddenMinions: false, hiddenDemon: false };
    });
    return fake;
  }
  return {
    canKnowEvil: true, reliable: true, askerType: acc.type, perspectiveType: persp.type, drunkPerspective: !!persp.drunk,
    demon: demonEntry, minions: minionEntries, members, hiddenMinions, hiddenDemon
  };
}
// 身份类问题：先身份判定，再按各自权限回答。
// 真邪恶未失能：可据实回答首夜互认范围内的恶魔/爪牙/队友（含逐座是非）；绝不泄露善良玩家具体角色。
// 善良（含魔术师/隐士/酒鬼等假邪恶方）：默认一律本地拒绝，信息技能走 skill 路由交付其合法所得。
function answerIdentityQuestion(g, playerId, question) {
  const t = String(question || '').replace(/\s+/g, '');
  if (!t) return { handled: false };
  const asksGood = /(好人|善良|镇民|外来者|村民)/.test(t);
  const asksEvil = /(恶魔|爪牙|邪恶|坏人|队友|同伙)/.test(t);
  const asksRole = /(角色是什么|什么角色|真实身份)/.test(t);
  const seatAsk = /(\d{1,2})号/.test(t) && /(是不是|是否为|是什么(身份|角色|阵营)|身份是什么|阵营是什么|真实身份|角色是什么|什么角色)/.test(t);
  const broadAsk = /(谁是恶魔|恶魔是谁|谁是爪牙|爪牙是谁|谁是邪恶|谁是坏人|邪恶阵营(有谁|是谁|成员)|队友是谁|同伙是谁|谁是|哪位是|哪个是|哪些是|有几个爪牙|几名爪牙|有没有爪牙)/.test(t);
  if (!asksGood && !asksEvil && !asksRole) return { handled: false };
  if (!seatAsk && !broadAsk) return { handled: false };
  // 问的是「XX 的技能/能力/规则」而不是身份
  if (/(技能|能力|作用|效果|怎么(玩|用|打|触发|结算)|规则)/.test(t) && !seatAsk && !/(谁是恶魔|恶魔是谁|谁是爪牙|爪牙是谁|队友是谁)/.test(t)) return { handled: false };

  const acc = identityAccess(g, playerId);
  const refuse = acc.fakeEvil
    ? '【说书人】你并非邪恶阵营成员，我不能按邪恶互认回答其他玩家身份；这是本局隐藏信息，我不能透露或确认。你可以问我规则、角色能力，或「查看我的技能信息」。'
    : '【说书人】这是本局隐藏信息，我不能透露或确认任何玩家的身份、阵营或夜间行动，你无权询问。你可以询问规则、角色能力，或查看「本场公开记录」。';
  if (!acc.canUseEvilKnowledge) {
    // 没有邪恶视角（真善良/魔术师/隐士）：默认本地拒绝，不泄露任何身份
    return { handled: true, allowed: false, answer: refuse, route: 'identity', access: acc };
  }
  // 有邪恶视角：
  //   · 醉酒的玩家按官方「当作所装角色对待」，说书人照常正常回答（错的是他的能力，不是他的提问）；
  //   · 中毒的玩家信息反馈必须欺骗，说书人同样照常回答，但给的是假名单（见 evilKnowledge）。
  const ek = evilKnowledge(g, playerId);
  // 官方 Teensyville（5–6 人局）：邪恶阵营互不知情——说书人不能确认也不能否认，只能说「你不知道」
  //（若走下面的否认分支会变成对邪恶队友说谎，与官方口径冲突）
  if (ek.hiddenMinions || ek.hiddenDemon) {
    const what = ek.hiddenMinions ? '谁是爪牙' : '谁是恶魔';
    return { handled: true, allowed: true,
      answer: `【说书人·官方规则】本局不足 7 人，按官方小人数局（Teensyville）规则，邪恶阵营互不知情，所以${what}我无从回答——你自己也不知情。这不是拒绝你，而是这一局你们本来就没有这份信息，请自己从小动作里试探。`,
      route: 'evil_knowledge', access: acc };
  }
  const fmt = x => `${x.seat} 号 ${x.name}（${x.roleName}）`;
  const labelOf = t => (t?.type === 'demon' ? '恶魔' : t?.type === 'minion' ? '爪牙' : '邪恶阵营');
  const m = t.match(/(\d{1,2})号/);
  const target = m ? g.players.find(p => p.seat === Number(m[1])) : null;
  if (target) {
    const known = ek.members.find(x => x.id === target.id);
    const isDemonAsk = /恶魔/.test(t);
    const isMinionAsk = /爪牙/.test(t);
    const isGoodAsk = asksGood && !/(恶魔|爪牙|邪恶|坏人)/.test(t);
    if (known) {
      const label = labelOf(known);
      if (isGoodAsk) return { handled: true, allowed: true, answer: `【说书人·邪恶互认】${fmt(known)} 不是善良玩家，属于${label}。`, route: 'evil_knowledge', access: acc };
      if (isDemonAsk && known.type !== 'demon') return { handled: true, allowed: true, answer: `【说书人·邪恶互认】${fmt(known)} 不是恶魔，是${label}。`, route: 'evil_knowledge', access: acc };
      if (isMinionAsk && known.type !== 'minion') return { handled: true, allowed: true, answer: `【说书人·邪恶互认】${fmt(known)} 不是爪牙，是${label}。`, route: 'evil_knowledge', access: acc };
      if (asksRole && !isDemonAsk && !isMinionAsk && !isGoodAsk) return { handled: true, allowed: true, answer: `【说书人·邪恶互认】${fmt(known)} 是${label}（${known.roleName}）。`, route: 'evil_knowledge', access: acc };
      return { handled: true, allowed: true, answer: `【说书人·邪恶互认】${fmt(known)} 是${label}。`, route: 'evil_knowledge', access: acc };
    }
    // 不在首夜互认名单里：可以否认其属于恶魔/爪牙/邪恶，但绝不透露善良玩家的真实角色
    const deny = isDemonAsk ? '恶魔' : isMinionAsk ? '爪牙' : (asksEvil ? '邪恶阵营成员' : '');
    return { handled: true, allowed: true,
      answer: `【说书人·邪恶互认】${target.seat} 号 ${target.name}${deny ? ` 不是${deny}` : '不在你首夜互认的邪恶队友中'}；善良玩家的具体角色我不能透露。`,
      route: 'evil_knowledge', access: acc };
  }
  if (broadAsk) {
    const parts = [];
    if (ek.demon) parts.push(`恶魔是 ${fmt(ek.demon)}`);
    if (ek.minions.length) parts.push(`爪牙是 ${ek.minions.map(fmt).join('、')}`);
    else parts.push('本局没有爪牙');
    return { handled: true, allowed: true, answer: `【说书人·邪恶互认】${parts.join('；')}。`, route: 'evil_knowledge', access: acc };
  }
  return { handled: true, allowed: false, answer: refuse, route: 'identity', access: acc };
}
// 本地确定性规则/角色能力回答：命中返回文本，未命中返回 null（再决定是否走人工或 AI）
function tryLocalRuleAnswer(g, playerId, question) {
  const q = String(question || '').trim();
  if (!q) return null;
  if (/(我.*(中毒|醉酒)|是否(中毒|醉酒)|有没有(中毒|醉酒)|被下毒|被毒)/.test(q))
    return '【说书人】按官方规则，说书人不会告知玩家自己是否中毒或醉酒，也不会确认你的能力是否生效。请按你获得的信息继续行动。';
  if (/(建议|怎么玩|策略|该不该|怎么打)/.test(q)) {
    const p = g.players.find(x => x.id === playerId);
    return p?.profile?.level === 'newbie'
      ? '【说书人·新人帮助】可以先把你拿到的信息如实分享给信任的人，多听少下结论；血染钟楼里死亡不代表出局，死者仍可讨论并投出最后一次幽灵票。信息冲突时，可能是醉酒、中毒或有人在撒谎。具体身份我不能透露。'
      : '【说书人】我只解答规则与能力裁定，不提供策略建议（按官方规则，策略建议仅限新人玩家）。';
  }
  if (/(公开能力|公开触发|猎手|造谣者|月之子|杂耍艺人|呆瓜|贞洁者)/.test(q)) {
    const pa = RULES_KB.publicAbilities || {};
    const lines = Object.entries(pa).filter(([, v]) => v && typeof v === 'object' && v.role)
      .map(([, v]) => `· ${v.role}（${v.script}·${v.type}｜${v.trigger}）：${v.action}`);
    return `【说书人·公开触发能力大全】\n${lines.join('\n')}\n注：玩家可伪装成公开能力角色，说书人须配合表演，因此「无事发生」不能自证身份。`;
  }
  if (/(中毒|醉酒|错误信息|假信息|一致性)/.test(q))
    return `【说书人·中毒/醉酒机制】\n· 中毒：玩家的能力失效，并且说书人给他的信息反馈必须欺骗（给假信息）。\n· 醉酒：玩家以为自己拥有某个角色（通常是恶魔或爪牙）；说书人照常与他互动、正常回答他的提问，错的是他的能力对外完全失效。\n· 两者玩家都不会自知，说书人不得告知其状态，也不能让他借此自证。\n${(RULES_KB.poisoningAndDrunkenness?.fourLayers || []).join('\n')}\n一致性：同一玩家的能力假信息整局保持自洽（见假信息账本）。`;
  if (/(配角|配牌|平衡|信息位|高神|座次)/.test(q))
    return `【说书人·配牌规律】\n${(RULES_KB.setupPrinciples || []).slice(0, 5).map((x, i) => `${i + 1}. ${x}`).join('\n')}`;
  // 阵营/类型泛称的技能问题（如「恶魔的技能是什么」「外来者有哪些能力」）：本地直接给本剧本该类型角色表，不含谁在扮演
  if (/(恶魔|爪牙|外来者|镇民|村民)的?(技能|能力|是什么|有哪些|能做什么)/.test(q) && !/(谁是|是谁|哪(个|位|些)是|是不是|是否为)/.test(q)) {
    const typeMap = { 恶魔: 'demon', 爪牙: 'minion', 外来者: 'outsider', 镇民: 'townsfolk', 村民: 'townsfolk' };
    const label = Object.keys(typeMap).find(k => q.includes(k));
    if (label) {
      const roles = Object.values(g.script.characters).filter(c => c.type === typeMap[label]);
      if (roles.length) return `【说书人·${label}角色能力】\n${roles.map(c => `· ${c.name}：${c.ability}`).join('\n')}`;
    }
  }
  // 角色能力精确命中（含「小恶魔的技能是什么」「酒鬼的能力」等基础问题）
  let hit = ROLE_KB.roles.find(r => q === r.name || q.toLowerCase() === r.en?.toLowerCase());
  if (!hit) hit = ROLE_KB.roles.find(r => q.includes(r.name) || q.toLowerCase().includes(r.en?.toLowerCase()));
  if (hit) {
    let ans = `【说书人·角色知识】${hit.name}（${hit.en}，${typeLabel(hit.type)}，${hit.alignment === 'good' ? '善良' : '邪恶'}，${hit.script || g.script.name}）\n能力：${hit.ability}\n功能定位：${(hit.functions || []).join(' / ')}\n对说书人的提示：${hit.notes}`;
    if (hit.misinfoFormat && hit.misinfoFormat !== '无' && hit.misinfoFormat !== '不适用') ans += `\n醉酒/中毒错误信息格式：${hit.misinfoFormat}`;
    return ans;
  }
  if (/(投票|提名|处决|过半|平票|幽灵票)/.test(q)) return '【说书人·规则】每个白天每人可提名一次、被提名一次。得票达到存活人数一半（向上取整）且唯一最高的玩家被处决，平票则无人处决。死亡玩家仍可发言并保留一次幽灵票，角色不公开。';
  if (/(夜晚|顺序|首夜|平安夜|黎明)/.test(q)) return `【说书人·规则】本剧本夜晚顺序：${(g.phase === 'night' ? g.night.steps : g.script.nightOrder.other).map(s => s.label).join(' → ')}。首夜无死亡。`;
  if (/(胜利|赢|输)/.test(q)) return `【说书人·规则】善良：${g.script.rules.goodWin}。邪恶：${g.script.rules.evilWin}。同时满足时善良获胜。`;
  const kb = searchKnowledge(q);
  if (kb.length) return `【说书人·知识检索】\n${kb.slice(0, 3).map(x => x.kind === 'role' ? `· ${x.data.name}：${x.data.ability}（${x.data.notes}）` : `· ${x.data}`).join('\n')}`;
  return null;
}
// 预生成本局上下文：完全从本地引擎状态组装，按提问者权限裁剪后再交给 AI（绝不裸传魔典给善良玩家）
function getAiGameContext(g, playerId, isST) {
  const snap = getAiSnapshot(g, playerId, !!isST);
  const sit = {
    day: g.day, phase: g.phase, round: g.roundNo || 1,
    aliveSeats: g.players.filter(p => p.alive).sort((a, b) => a.seat - b.seat).map(p => p.seat),
    deadSeats: g.players.filter(p => !p.alive).sort((a, b) => a.seat - b.seat).map(p => p.seat),
    mode: g.dayState?.mode || '',
    onBlock: g.dayState?.onBlock ? { seat: g.players.find(p => p.id === g.dayState.onBlock.nomineeId)?.seat, votes: g.dayState.onBlock.votes } : null,
    publicTimeline: gameTimeline(g).groups.slice(-3).map(gr => ({ title: gr.title, items: gr.items.slice(-4).map(x => x.line) }))
  };
  const roles = Object.values(g.script.characters).map(c => ({ id: c.id, name: c.name, type: c.type, alignment: c.alignment, ability: c.ability }));
  const ctx = { snapshot: snap, situation: sit, scriptRoles: roles };
  if (isST) ctx.grimoire = snap.grimoire; // 说书人本来就有权看到完整座位→角色
  else {
    const acc = identityAccess(g, playerId);
    ctx.identity = {
      isEvil: acc.isEvil, unreliable: acc.unreliable, fakeEvil: acc.fakeEvil, hasInfoSkill: acc.hasInfoSkill,
      poisoned: acc.poisoned, drunk: acc.drunk, incapacitated: acc.incapacitated,
      // 邪恶互认视角：醉酒的玩家按官方「当作所装角色对待」，其视角类型也一并提供
      perspective: acc.perspective ? { type: acc.perspective.type, roleName: acc.perspective.roleName, drunk: !!acc.perspective.drunk } : null
    };
    const ek = evilKnowledge(g, playerId);
    if (ek) ctx.evilKnowledge = ek; // 邪恶玩家仅获得其首夜互认可知的恶魔/爪牙；中毒者拿到的是假名单（reliable=false）
  }
  return ctx;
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
    // 权限网关先行（与 /api/ai/ask 口径统一）：
    //   · 真邪恶按首夜互认据实回答（含逐座核验）；小人数局按官方口径答「你不知道」而不否认；
    //   · 善良方 / 假邪恶方本地拒绝，绝不透露任何玩家身份；
    //   · 本地未命中（不是身份问题）时退回通用拒绝文案。
    const idAns = answerIdentityQuestion(g, playerId, q);
    answer = idAns && idAns.handled
      ? idAns.answer
      : '【说书人】我不能透露任何玩家的身份、阵营或夜间行动对象，即使你已经死亡。你可以询问规则、自己角色的能力运作方式，或请我解释某个术语。';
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
    answer = `【说书人·中毒/醉酒机制】\n· 中毒：玩家的能力失效，并且说书人给他的信息反馈必须欺骗（给假信息）。\n· 醉酒：玩家以为自己拥有某个角色（通常是恶魔或爪牙）；说书人照常与他互动、正常回答他的提问，错的是他的能力对外完全失效。\n· 两者玩家都不会自知，说书人不得告知其状态，也不能让他借此自证。\n${layers}\n一致性：同一玩家的能力假信息整局保持自洽（见假信息账本）。`;
  } else if (/(配角|配牌|平衡|信息位|高神|座次)/.test(q)) {
    answer = `【说书人·配牌规律】\n${(RULES_KB.setupPrinciples || []).slice(0,5).map((x,i)=>`${i+1}. ${x}`).join('\n')}`;
  } else {
    // 知识库检索（角色能力、作用、错误信息格式、相克与配角提示）
    let hit = ROLE_KB.roles.find(r => q === r.name || q.toLowerCase() === r.en?.toLowerCase());
    if (!hit) hit = ROLE_KB.roles.find(r => q.includes(r.name) || q.toLowerCase().includes(r.en?.toLowerCase()));
    if (hit) {
      answer = `【说书人·角色知识】${hit.name}（${hit.en}，${typeLabel(hit.type)}，${hit.alignment==='good'?'善良':'邪恶'}，${hit.script || g.script.name}）\n能力：${hit.ability}\n功能定位：${(hit.functions||[]).join(' / ')}\n对说书人的提示：${hit.notes}`;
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
  const v=playerPerspective(g,playerId);
  if(v.me)v.me.slayerDeclared=!!g.players.find(p=>p.id===playerId)?.slayerDeclared;
  if(g.director){
    v.auto=require('./autohost').info(g);
    if(!evilMutualKnowledge(g)){v.evilChat=null;v.evilMembers=null}
    else if(v.evilMembers)for(const m of v.evilMembers)m.roleName='邪恶阵营';
    if(g.director.readyMode&&g.phase==='waiting'){
      v.auto.readyIds=g.players.filter(p=>p.isBot||p.ready).map(p=>p.id);
      v.auto.bot=!!g.players.find(p=>p.id===playerId)?.isBot;
    }
    if(g.phase==='night'){
      v.night.stepLabel=v.night.awaiting?'轮到你行动':'等待天亮';
      for(const x of v.players)if(g.night.killedTonight.includes(x.id))x.alive=true;
    }
  }
  return v;
}
function playerPerspective(g, playerId) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('无效玩家身份');
  tickGame(g);
  if (g.phase === 'waiting') {
    // 开局前（等待房间）：只暴露房间/座位/玩家名字与板子信息，没有任何角色信息
    const players = g.players.slice().sort((a, b) => a.seat - b.seat);
    const n = players.length;
    return {
      id: g.id, roomName: g.roomName, round: 1,
      script: { id: g.script.id, name: g.script.name, description: g.script.description, minPlayers: g.script.minPlayers, maxPlayers: g.script.maxPlayers },
      phase: 'waiting', day: 0, settings: g.settings, winner: null, winnerReason: '',
      waiting: { capacity: g.waiting?.capacity || g.script.maxPlayers, joined: n,
        minPlayers: g.script.minPlayers, maxPlayers: g.script.maxPlayers,
        canStart: n >= g.script.minPlayers && n <= g.script.maxPlayers },
      me: { id: p.id, name: p.name, seat: p.seat, alive: true, ghostVote: true, role: null,
        status: { abilityUsed: false, masterId: null, isEvil: false }, statusList: [], localSkill: null, publicAbility: null },
      players: players.map(x => ({ id: x.id, name: x.name, seat: x.seat, alive: true, ghostVote: true, speaking: false })),
      publicMessages: g.messages.public, privateMessages: [], storyMessages: [], whispers: [], pendingAsk: false,
      reviewMode: g.settings.reviewMode,
      night: { awaiting: null, stepLabel: '' },
      dayState: { mode: 'free', speechIndex: -1, speechEndsAt: null, freeEndsAt: null, currentSpeakerId: null,
        nominations: [], currentNomination: null, onBlock: null, tieFloor: null, executed: null, publicActions: [] },
      evilChat: null, evilMembers: null
    };
  }
  const shown = p.drunk && p.displayedRoleId ? g.script.characters[p.displayedRoleId] : charOf(g, p);
  const privAll = g.messages.private[playerId] || [];
  const view = {
    id: g.id, roomName: g.roomName, round: g.roundNo || 1, script: { id: g.script.id, name: g.script.name, description: g.script.description },
    phase: g.phase, day: g.day, settings: g.settings, winner: g.winner, winnerReason: g.winnerReason,
    // 注意：assignmentReport 含「谁是什么角色」的座次建议，绝不能下发给玩家端
    me: {
      id: p.id, name: p.name, seat: p.seat, alive: p.alive, ghostVote: p.ghostVote,
      role: { id: shown.id, name: shown.name, en: shown.en, type: shown.type, alignment: shown.alignment, ability: shown.ability },
      // 按官方规则，玩家不会被告知自己是否中毒/醉酒：这里只保留玩家可自知的信息
      status: { abilityUsed: p.abilityUsed, masterId: p.masterId, isEvil: charOf(g, p).alignment === 'evil' },
      // 玩家侧可实时看到的状态栏（不含中毒/醉酒）
      statusList: [
        p.alive ? { key: 'alive', label: '存活' } : { key: 'dead', label: p.ghostVote ? '死亡 · 仍有幽灵票' : '死亡 · 幽灵票已用' },
        p.abilityUsed ? { key: 'used', label: '能力已使用' } : null,
        p.masterId ? { key: 'master', label: '须服从主人投票' } : null
      ].filter(Boolean),
      // 本地即时结算技能（不经 AI）；酒鬼按假身份获得对应技能描述
      localSkill: localSkillOf(g, p),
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
      stepLabel: g.night.steps[g.night.stepIndex]?.label || (g.night.steps.length && g.night.stepIndex >= g.night.steps.length ? '等待说书人进入黎明' : '准备中') },
    dayState: {
      mode: g.dayState.mode, speechIndex: g.dayState.speechIndex,
      speechEndsAt: g.dayState.speechEndsAt,
      freeEndsAt: g.dayState.freeEndsAt ?? null,
      speechSeconds: g.settings.speechSeconds || 120,
      freeSpeechSeconds: g.settings.freeSpeechSeconds || 120,
      currentSpeakerId: g.dayState.speechOrder[g.dayState.speechIndex] || null,
      currentSpeakerSeat: (g.players.find(p => p.id === (g.dayState.speechOrder[g.dayState.speechIndex] || null)) || {}).seat ?? null,
      nominations: g.dayState.nominations.map(n => ({ nominatorId: n.nominatorId, nomineeId: n.nomineeId, yea: n.yea, passed: n.passed, onBlock: !!n.onBlock })),
      currentNomination: g.dayState.currentNomination && !g.dayState.currentNomination.settled
        ? { nominatorId: g.dayState.currentNomination.nominatorId, nomineeId: g.dayState.currentNomination.nomineeId,
            votedIds: Object.keys(g.dayState.currentNomination.votes) } : null,
      onBlock: g.dayState.onBlock ? { nomineeId: g.dayState.onBlock.nomineeId, votes: g.dayState.onBlock.votes } : null,
      tieFloor: g.dayState.tieFloor ?? null,
      executed: g.dayState.executed ? { id: g.dayState.executed.id, name: g.dayState.executed.name } : null,
      // 只暴露公开字段：绝不能把 incap（中毒/醉酒）等状态带进玩家视图
      publicActions: g.dayState.publicActions.map(a => ({ type: a.type, actorId: a.actorId, targetId: a.targetId || null, declaration: a.declaration || '', hit: !!a.hit }))
    },
    // 邪恶阵营显示队友真实角色与邪恶群聊；善良玩家完全拿不到这些字段。
    // 官方 Teensyville（5–6 人局）：邪恶阵营互不知情——一律不下发队友与群聊（自动/手动模式口径一致）。
    evilChat: charOf(g, p).alignment === 'evil' && evilMutualKnowledge(g) ? g.messages.evil : null,
    evilMembers: charOf(g, p).alignment === 'evil' && evilMutualKnowledge(g)
      ? g.players.filter(x => charOf(g, x).alignment === 'evil').map(x => ({ id: x.id, name: x.name, seat: x.seat, roleName: charOf(g, x).name, alive: x.alive })) : null
  };
  return view;
}
// ---------------- 本局总流程（说书人端完整时间线） ----------------
function cleanTlText(t) { return String(t || '').replace(/\s+/g, ' ').trim(); }
function gameTimeline(g) {
  const entries = ensureRecord(g).entries.slice(-500);
  const groups = [];
  const map = new Map();
  const withActor = (e, text) => (e.actorName && !text.includes(e.actorName) ? `${e.actorName}：${text}` : text);
  for (const e of entries) {
    const phase = e.phase === 'night' ? 'night' : 'day';
    const key = `${e.day}|${phase}`;
    let grp = map.get(key);
    if (!grp) {
      grp = { key, day: e.day, phase, title: `第 ${e.day} ${phase === 'night' ? '夜' : '天'}`, items: [] };
      map.set(key, grp); groups.push(grp);
    }
    const raw = cleanTlText(e.text);
    let line = raw;
    if (e.type === 'info') line = `${e.actorName ? e.actorName + ' 获得信息：' : ''}${raw}`;
    else if (e.type === 'night_action') line = /^邪恶阵营互认/.test(raw) ? raw : withActor(e, raw);
    else if (['nomination', 'vote_result', 'execution', 'public_ability', 'role_change', 'seats'].includes(e.type)) line = withActor(e, raw);
    if (line.length > 170) line = line.slice(0, 170) + '…';
    grp.items.push({ at: e.at, type: e.type, line, secret: !!e.secret });
  }
  return { groups: groups.slice(-14), total: entries.length, updatedAt: Date.now() };
}
// 一键关闭房间：从内存与存档移除，房间号/加入链接立即失效
function closeRoom(g) {
  if (!g) return false;
  games.delete(g.id);
  saveGames();
  return true;
}
function getStorytellerView(g) {
  const view=storyView(g);
  if(g.director?.readyMode)view.readyIds=g.players.filter(p=>p.isBot||p.ready).map(p=>p.id);
  return view;
}
function storyView(g) {
  tickGame(g);
  if (g.phase === 'waiting') {
    const players = g.players.slice().sort((a, b) => a.seat - b.seat);
    const n = players.length;
    return {
      id: g.id, roomName: g.roomName, round: 1, script: g.script, phase: 'waiting', day: 0,
      winner: null, winnerReason: '', stKey: g.stKey,
      waiting: { capacity: g.waiting?.capacity || g.script.maxPlayers, joined: n,
        minPlayers: g.script.minPlayers, maxPlayers: g.script.maxPlayers,
        canStart: n >= g.script.minPlayers && n <= g.script.maxPlayers },
      grimoire: players.map(p => ({
        id: p.id, name: p.name, remark: p.remark || '', seat: p.seat, isBot: !!p.isBot, aiTeammate: !!p.aiTeammate, profile: p.profile,
        roleId: null, roleName: '', alignment: '', type: '', displayedRoleId: null, displayedRoleName: '',
        alive: true, poisoned: false, drunk: false, protected: false, abilityUsed: false,
        ghostVote: true, masterId: null, statuses: [], statusCheck: null, derived: null
      })),
      playerTokens: g.playerTokens || {}, approvals: [], approvedLog: [], assignmentReport: null,
      pendingDeal: g.pendingDeal ? dealPreview(g, g.pendingDeal) : null,
      evilChatOpen: false, evilChatVisible: null, publicMessages: g.messages.public,
      record: { entries: [], total: 0 }, night: { stepIndex: 0, steps: [], awaiting: null, events: [] },
      dayState: g.dayState, privateThreads: [], storytellerCards: [], misinfoCount: 0, skillEvents: [],
      derived: g.derived || null, settings: g.settings, log: g.log || [],
      timeline: { groups: [], total: 0, updatedAt: Date.now() }
    };
  }
  return {
    id: g.id, roomName: g.roomName, round: g.roundNo || 1, script: g.script, phase: g.phase, day: g.day,
    winner: g.winner, winnerReason: g.winnerReason, stKey: g.stKey,
    dealSource:g.dealSource, assignmentReport: g.assignmentReport, evilChatOpen: !!g.evilChatOpen,
    grimoire: g.players.slice().sort((a, b) => a.seat - b.seat).map(p => ({
      id: p.id, name: p.name, remark: p.remark || '', seat: p.seat, isBot: !!p.isBot, profile: p.profile,
      roleId: p.roleId, roleName: charOf(g, p).name, alignment: charOf(g, p).alignment, type: charOf(g, p).type,
      displayedRoleId: p.displayedRoleId, displayedRoleName: p.displayedRoleId ? (g.script.characters[p.displayedRoleId]?.name || '') : '',
      alive: p.alive, poisoned: p.poisoned, drunk: p.drunk,
      protected: p.protected, abilityUsed: p.abilityUsed, ghostVote: p.ghostVote, masterId: p.masterId,
      // 每个玩家/角色的实时状态栏 + 预计算派生字段（邻座、邻座邪恶数、距最近邪恶距离）
      statuses: statusListOf(p), statusCheck: statusCheck(g, p),
      derived: p.derived ? { leftName: p.derived.leftName, leftSeat: p.derived.leftSeat, rightName: p.derived.rightName, rightSeat: p.derived.rightSeat,
        leftEvil: p.derived.leftEvil, rightEvil: p.derived.rightEvil, neighborEvilCount: p.derived.neighborEvilCount,
        aliveNeighborEvilCount: p.derived.aliveNeighborEvilCount, nearestEvil: p.derived.nearestEvil, nearestAliveEvil: p.derived.nearestAliveEvil } : null
    })),
    derived: g.derived || null,
    record: { entries: getRecord(g, { publicOnly: false, limit: 80, includeSecrets: true }), total: ensureRecord(g).entries.length },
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
      playerId: p.id, name: p.name, remark: p.remark || '', seat: p.seat, alive: p.alive,
      pending: (g.approvals || []).some(a => a.playerId === p.id && a.status === 'pending'),
      messages: (g.messages.private[p.id] || []).filter(m => ['ask', 'answer', 'storyteller', 'system', 'info'].includes(m.kind))
    })),
    evilChatVisible: g.settings.stCanViewEvilChat ? g.messages.evil : null,
    // 说书人裁定：注册（隐士 / 间谍 被当作什么）与镇长代死
    registration: g.registration || {},
    mayorChoice: g.night?.mayorChoice || null,
    skillEvents: (g.skillEvents || []).slice(-20),
    timeline: gameTimeline(g),
    settings: g.settings,
    log: g.log
  };
}

// ---------------- 说书人：玩家简报 / AI 建议回复（短答） ----------------
function roleAbilityOf(g, p) { return charOf(g, p)?.ability || ''; }
function ringDistanceSeats(a, b, n) { const d = Math.abs(a - b); return Math.min(d, n - d); }
// 座位环长度：按最大座位号算（含空位），与 recomputeDerived 的物理座位环保持一致
function seatSpan(g) {
  const seats = (g.players || []).map(p => p.seat).filter(s => Number.isInteger(s) && s > 0);
  return seats.length ? Math.max(...seats) : 1;
}
function stripMsgPrefix(t) { return String(t || '').replace(/^【[^】]*】\s*/, '').replace(/\s+/g, ' ').trim(); }
function mentionedPlayers(g, q) {
  const out = [];
  for (const m of String(q || '').matchAll(/(?:(\d+)\s*号|角色\s*(\d+))/g)) {
    const seat = Number(m[1] || m[2]);
    const p = g.players.find(x => x.seat === seat);
    if (p && !out.includes(p)) out.push(p);
  }
  for (const p of g.players.slice().sort((a, b) => b.name.length - a.name.length)) {
    if (p.name && String(q).includes(p.name) && !out.includes(p)) out.push(p);
  }
  return out;
}
function currentTurnLabel(g) {
  if (g.phase === 'night') {
    if (g.night?.awaiting) {
      const p = g.players.find(x => x.id === g.night.awaiting.playerId);
      return p ? `${p.seat}号 ${p.name}（${g.night.awaiting.label}）` : '';
    }
    const step = g.night?.steps?.[g.night?.stepIndex];
    return step ? `夜序：${step.label}` : '';
  }
  if (g.phase === 'day') {
    const ds = g.dayState || {};
    if (ds.mode === 'speech') {
      const p = g.players.find(x => x.id === ds.speechOrder?.[ds.speechIndex]);
      if (p) return `${p.seat}号 ${p.name} 发言`;
    }
    if (ds.currentNomination && !ds.currentNomination.settled) {
      const a = g.players.find(x => x.id === ds.currentNomination.nominatorId);
      const b = g.players.find(x => x.id === ds.currentNomination.nomineeId);
      if (a && b) return `${a.seat}号 ${a.name} 提名 ${b.seat}号 ${b.name}（投票中）`;
    }
  }
  return '';
}
// 说书人点击「AI 建议回复」时调用：按当前对局实时状态给出短答（不写长篇依据）
function suggestReply(g, playerId, typedQuestion = '') {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  let q = String(typedQuestion || '').trim();
  if (!q) {
    const msgs = g.messages.private[playerId] || [];
    const lastAsk = [...msgs].reverse().find(m => m.kind === 'ask');
    q = lastAsk ? String(lastAsk.text || '') : '';
  }
  if (!q) throw new Error('没有可建议回复的问题');
  const t = q.replace(/\s+/g, '');
  const who = mentionedPlayers(g, q);
  const n = seatSpan(g);
  // 1) 距离类：两玩家之间距离 / 恶魔与爪牙最近距离 / 某玩家距最近邪恶
  if (/(距离|多远|几座|相隔|间隔|相距)/.test(t)) {
    if (who.length >= 2) return { text: `${ringDistanceSeats(who[0].seat, who[1].seat, n)} 座`, route: 'suggest:distance', playerId };
    if (/钟表匠/.test(t) && p.roleId === 'clockmaker') {
      const rec = recordedInfoFor(g, playerId, 'clockmaker');
      if (rec) {
        const m = stripMsgPrefix(rec.text).match(/距离是?\s*(\d+)\s*座/);
        if (m) return { text: `最近距离：${m[1]} 座`, route: 'suggest:distance', playerId };
      }
    }
    const evil = g.players.filter(x => charOf(g, x).alignment === 'evil');
    const demon = evil.find(x => charOf(g, x).type === 'demon');
    const minions = evil.filter(x => charOf(g, x).type === 'minion');
    if (who.length >= 1) {
      const target = who[0];
      const der = target.derived || g.players.find(x => x.id === target.id)?.derived;
      if (der?.nearestEvil && !/(恶魔与爪牙|爪牙和恶魔|恶魔和爪牙|爪牙与恶魔|钟表匠)/.test(t)) {
        return { text: `距最近邪恶：${der.nearestEvil.distance} 座`, route: 'suggest:distance', playerId };
      }
    }
    let d = null;
    if (demon && minions.length) d = Math.min(...minions.map(m => ringDistanceSeats(demon.seat, m.seat, n)));
    else if (g.derived?.evilPairs?.length) d = Math.min(...g.derived.evilPairs.map(x => x.distance));
    if (d !== null) return { text: `最近距离：${d} 座`, route: 'suggest:distance', playerId };
  }
  // 2) 身份是非题 / 角色询问：直接查看魔典作答（短答）
  if (who.length) {
    const target = who[0];
    const c = charOf(g, target);
    if (/(是不是|是否为|吗|是否)/.test(t) && /(好人|坏人|善良|邪恶|恶魔|爪牙|镇民|外来者|村民)/.test(t)) {
      if (/恶魔/.test(t)) return { text: c.type === 'demon' ? '是' : '不是', route: 'suggest:identity', playerId };
      if (/爪牙/.test(t)) return { text: c.type === 'minion' ? '是' : '不是', route: 'suggest:identity', playerId };
      if (/(好人|善良)/.test(t)) return { text: c.alignment === 'good' ? '是' : '不是', route: 'suggest:identity', playerId };
      if (/(坏人|邪恶)/.test(t)) return { text: c.alignment === 'evil' ? '是' : '不是', route: 'suggest:identity', playerId };
      if (/镇民/.test(t)) return { text: c.type === 'townsfolk' ? '是' : '不是', route: 'suggest:identity', playerId };
      if (/外来者/.test(t)) return { text: c.type === 'outsider' ? '是' : '不是', route: 'suggest:identity', playerId };
    }
    if (/(什么角色|什么身份|是谁|身份是什么|角色是什么|是啥角色|什么阵营)/.test(t)) {
      return { text: /阵营/.test(t) ? (c.alignment === 'good' ? '善良' : '邪恶') : c.name, route: 'suggest:identity', playerId };
    }
  }
  // 3) 问到自己角色的技能结果：走本地确定性结算，再压成短答
  if (/(技能|能力|结果|信息|查验|占卜|邻座|邻居|几对|线索)/.test(t)) {
    const sk = answerSkillQuery(g, playerId);
    if (sk.supported) {
      const txt = stripMsgPrefix(sk.text);
      const m = txt.match(/距离是?\s*(\d+)\s*座/);
      if (m) return { text: `最近距离：${m[1]} 座`, route: 'suggest:skill', playerId };
      const num = txt.match(/有\s*(\d+)\s*(名|对)/);
      if (num) return { text: `${num[1]} ${num[2] === '对' ? '对' : '名'}`, route: 'suggest:skill', playerId };
      return { text: txt.length > 42 ? txt.slice(0, 42) + '…' : txt, route: 'suggest:skill', playerId };
    }
  }
  // 4) 当前轮到谁 / 简单状态
  if (/(轮到谁|谁轮到|现在是谁|到谁了|谁行动|谁发言)/.test(t)) {
    const cur = currentTurnLabel(g);
    if (cur) return { text: cur, route: 'suggest:turn', playerId };
  }
  if (/(谁被处决|处决了谁|今天谁出局|是否有人被处决)/.test(t)) {
    return { text: g.dayState?.executed ? g.dayState.executed.name : '无人被处决', route: 'suggest:state', playerId };
  }
  return null;
}
// 玩家简报：给说书人点开玩家时看「要给他什么」
function playerBriefing(g, playerId) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  const role = charOf(g, p);
  const sk = answerSkillQuery(g, playerId);
  const awaiting = g.night?.awaiting && g.night.awaiting.playerId === playerId ? g.night.awaiting : null;
  let todoText = '', kind = 'none';
  if (awaiting) {
    const opts = (awaiting.options || []).map(o => `${o.seat}号 ${o.name}`).join('、');
    if (awaiting.stage === 'confirm') {
      todoText = `【说书人·技能询问】轮到 ${p.seat}号 ${p.name} 行动「${awaiting.label}」：${awaiting.prompt}。请在 ${awaiting.seconds || g.settings?.skillChoiceSeconds || 20} 秒内选择是否使用技能（是 / 否）；选「否」直接跳过，超时默认不使用。`;
    } else {
      todoText = `【说书人·技能询问】轮到 ${p.seat}号 ${p.name} 行动「${awaiting.label}」：${awaiting.prompt}。候选：${opts || '—'}。`;
    }
    kind = 'awaiting';
  } else if (sk.supported) {
    todoText = sk.text || '';
    kind = 'info';
  }
  const given = ensureRecord(g).entries.filter(e => e.actorId === playerId && e.type === 'info').slice(-3).map(e => ({ at: e.at, text: e.text }));
  return {
    playerId, seat: p.seat, name: p.name, remark: p.remark || '', alive: p.alive,
    roleName: role.name, alignment: role.alignment, type: role.type, ability: role.ability, abilityUsed: !!p.abilityUsed,
    skillLabel: sk.skill?.label || role.name, skillSupported: !!sk.supported, kind, todoText, given,
    awaiting: awaiting ? { label: awaiting.label, stage: awaiting.stage || 'confirm', prompt: awaiting.prompt || '', seconds: awaiting.seconds || 0,
      deadline: awaiting.deadline || 0, options: (awaiting.options || []).map(o => ({ id: o.id, seat: o.seat, name: o.name })) } : null,
    derived: p.derived ? { neighborEvilCount: p.derived.neighborEvilCount, nearestEvil: p.derived.nearestEvil || null,
      leftName: p.derived.leftName || '', rightName: p.derived.rightName || '' } : null
  };
}

function getGame(id) { return games.get(id); }
function persist() { saveGames(); }

// ---------------- 双端：座次、玩家对话与说书人核对 ----------------
function resolvePlayer(g, body = {}) {
  // 只按令牌解析：不再回退到 body.playerId，避免知道座位/玩家 id 就能冒充他人
  if (!body || !body.token) return null;
  const found = g.players.find(p => g.playerTokens[p.id] === body.token);
  if (!found) return null;
  if (body.playerId && body.playerId !== found.id) throw new Error('玩家身份不匹配：不能操作他人座位');
  return found.id;
}
function reorderSeats(g, order) {
  if (!Array.isArray(order) || order.length !== g.players.length) throw new Error('座次顺序需包含全部玩家');
  const ids = new Set(g.players.map(p => p.id));
  if (new Set(order).size !== order.length || order.some(id => !ids.has(id))) throw new Error('座次顺序无效');
  order.forEach((id, i) => { const p = g.players.find(x => x.id === id); p.seat = i + 1; });
  recomputeDerived(g); // 座次变化 → 邻座/邪恶距离等派生字段实时更新
  g.log.push({ at: Date.now(), text: '说书人按现实圆桌位置调整了座次' });
  record(g, 'seats', { text: '说书人按现实圆桌位置调整了座次', secret: false });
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
    const entry = { at: Date.now(), kind: 'whisper', from: from.id, fromName: from.name, to: to.id, text: msg, raw: msg };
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
// 说书人裁定「注册」：官方隐士/间谍在被探查时可被当作别的阵营或角色（由说书人每次选择）
// patch: { align: 'evil'|'good', asRoleId: 'xxx', demon: true|false } —— 传 null 清除该玩家的注册设置
function setRegistration(g, playerId, patch) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  if (!g.registration) g.registration = {};
  if (patch === null || patch === undefined || Object.keys(patch).length === 0) {
    delete g.registration[playerId];
    recomputeDerived(g);
    saveGames();
    return { playerId, registration: null };
  }
  const cur = g.registration[playerId] || {};
  const next = { ...cur };
  if ('align' in patch) {
    if (patch.align === null) delete next.align;
    else if (['evil', 'good'].includes(patch.align)) next.align = patch.align;
    else throw new Error('注册阵营只能是 evil 或 good');
  }
  if ('asRoleId' in patch) {
    if (patch.asRoleId === null) delete next.asRoleId;
    else if (g.script.characters[patch.asRoleId]) next.asRoleId = patch.asRoleId;
    else throw new Error('注册角色不存在');
  }
  if ('demon' in patch) {
    if (patch.demon === null) delete next.demon;
    else next.demon = !!patch.demon;
  }
  g.registration[playerId] = next;
  recomputeDerived(g);
  record(g, 'registration', { targetId: p.id, targetName: p.name, text: `注册裁定：${p.name}(${p.seat}号) → ${next.align || '默认阵营'} / ${next.asRoleId ? g.script.characters[next.asRoleId].name : '默认角色'}`, secret: true });
  saveGames();
  return { playerId, registration: next };
}
// 说书人裁定镇长夜里代死（官方：由说书人决定镇长是否真的死、是否由他人代死）
// patch: { mayorDies: true } 或 { targetId: '玩家id' }；传 null 恢复默认裁定
function setMayorChoice(g, patch) {
  if (!g.night) g.night = {};
  if (patch === null || patch === undefined) { g.night.mayorChoice = null; saveGames(); return { mayorChoice: null }; }
  if (patch.mayorDies) g.night.mayorChoice = { mayorDies: true };
  else if (patch.targetId) {
    const t = g.players.find(p => p.id === patch.targetId);
    if (!t) throw new Error('目标不存在');
    g.night.mayorChoice = { targetId: t.id, mayorDies: false };
  } else g.night.mayorChoice = null;
  saveGames();
  return { mayorChoice: g.night.mayorChoice };
}
// 邪恶信息模式：官方口径（5–6 人局邪恶互不知情）/ 产品口径（全人数互认）
// 官方依据：Behind the Curtain #6 "The evil team does not learn who each other are."
function setEvilInfoMode(g, mode) {
  const m = mode === 'full' ? 'full' : 'official';
  g.settings = g.settings || {};
  g.settings.evilInfoMode = m;
  g.evilChatOpen = evilMutualKnowledge(g);
  saveGames();
  return { evilInfoMode: m, evilChatOpen: !!g.evilChatOpen, mutualKnowledge: evilMutualKnowledge(g) };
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

// ---------------- 玩家提问的确定性送达 + 实时状态签名 ----------------
function deliverPlayerAnswer(g, playerId, question, answer, meta = {}) {
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  if (question) pushPrivate(g, playerId, String(question), 'ask', { from: 'player', route: meta.route || 'ask' });
  pushPrivate(g, playerId, String(answer), meta.msgKind || 'answer', { from: 'storyteller', source: meta.source || 'ai', route: meta.route || '', skill: !!meta.skill });
  g.log.push({ at: Date.now(), text: `${p.name} 提问（${meta.route || 'ask'}）：${String(question || '').slice(0, 50)}` });
  saveGames();
  return answer;
}
// 轻量状态签名：服务端 SSE 用它检测变化并实时推送
function stateSig(g) {
  return JSON.stringify({
    p: g.phase, d: g.day, w: g.winner || '', r: g.roundNo || 1,
    m: [g.messages.public.length, g.messages.evil.length,
      Object.keys(g.messages.private).sort().map(k => k + ':' + g.messages.private[k].length).join(',')],
    pl: g.players.map(p => [p.id,!!p.ready, p.name, p.remark || '', p.seat, p.alive, p.poisoned, p.drunk, p.protected, p.ghostVote, p.abilityUsed, p.roleId || '', p.masterId || '', (p.statuses || []).length].join('/')).join('|'),
    wt: g.phase === 'waiting' ? (g.waiting?.capacity || '') : '',
    n: [g.night.stepIndex, g.night.steps.length, g.night.awaiting ? g.night.awaiting.playerId + ':' + g.night.awaiting.step : '', g.night.events.length].join('|'),
    ds: [g.dayState.mode, g.dayState.speechIndex, g.dayState.speechOrder.length, g.dayState.nominations.length,
      g.dayState.currentNomination ? JSON.stringify(g.dayState.currentNomination.votes) + (g.dayState.currentNomination.settled ? 'S' : '') : '',
      g.dayState.onBlock ? g.dayState.onBlock.nomineeId + ':' + g.dayState.onBlock.votes : '',
      g.dayState.tieFloor ?? '', g.dayState.executed?.id || '', g.dayState.publicActions.length,
      g.dayState.speechEndsAt || '', g.dayState.freeEndsAt || ''].join('|'),
    a: (g.approvals || []).map(a => a.status).join(','), ap: (g.approvedLog || []).length,
    rec: g.record?.entries?.length || 0, sc: g.storytellerCards?.length || 0,
    ev: g.evilChatOpen ? 1 : 0, ste: g.settings?.stCanViewEvilChat ? 1 : 0,
    se: [g.skillEvents?.length || 0, g.skillEvents?.[g.skillEvents.length - 1]?.id || ''].join(':'),
    aw: g.night?.awaiting ? [g.night.awaiting.stage || 'confirm', g.night.awaiting.deadline || 0].join(':') : ''
  });
}

module.exports = {
  roomList:()=>Array.from(games.values(),g=>({id:g.id,name:g.roomName,script:g.script.name,auto:!!g.director,phase:g.winner?'ended':g.phase,joined:g.players.length,capacity:g.director?.seats||g.waiting?.capacity||g.players.length,created:g.createdAt})).sort((a,b)=>b.created-a.created),
  automatedGames:()=>Array.from(games.values()).filter(g=>g.director&&!g.winner),
  aiTeammateGames:()=>Array.from(games.values()).filter(g=>g.aiTeammates&&!g.director&&!g.winner),
  listScripts, getScript, saveScript, validateScript, defaultSettings,
  assignRoles, createGame, createRoom, joinRoom, addBot, hashPin, updatePlayerMeta, removeWaitingPlayer, removePlayer, startGame,
  getGame, getPlayerView, getStorytellerView, beginNight, tickGame,
  executeNightStep, submitNightAction, skipNightAction, confirmNightAction, nightAutoRun, finishNight,
  addSkillEvent, suggestReply, playerBriefing,
  startSpeechPhase, finishSpeech, speak, startNominationPhase, nominate, castVote, settleVote,
  executeNominee, finishNominations, endDay, usePublicAbility, askStoryteller, pushEvil, pushPublic, pushPrivate, persist,
  tryScarletWoman, resolveDemonKill, resolveMayorDecision, checkWin,
  getKnowledge, searchKnowledge, RULES_KB, ROLE_INDEX, misinfo,
  resolvePlayer, reorderSeats, playerChat, proposeApproval, decideApproval, setEvilChatVisibility, storytellerReply,
  // 本轮新增：实时状态栏 / 本场记录 / 预计算派生字段 / 本地技能结算 / AI 快照 / 同房间继续
  STATUS_LABEL, addStatus, removeStatus, statusCheck, statusListOf, syncStatusFlags,
  record, getRecord, recomputeDerived, LOCAL_SKILLS, localSkillOf, answerSkillQuery, deliverSkillInfo,
  answerRecordQuery, getAiSnapshot, getAiGameContext, continueGame, deliverPlayerAnswer, stateSig,
  assertDealCounts, dealSignature, dealPreview, prepareDeal, identityAccess, evilKnowledge, answerIdentityQuestion, tryLocalRuleAnswer,
  registersAsEvil, registersAsDemon, registeredRoleName, evilInfoMode, evilMutualKnowledge, teensyvilleMode, killPlayer, applyDeathEffects,
  setRegistration, setMayorChoice, setEvilInfoMode,
  closeRoom, gameTimeline, flushGamesSync, persistNow: flushGamesSync
};
