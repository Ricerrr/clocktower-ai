'use strict';

const express = require('express');
const http = require('http');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const E = require('./engine');
const AI = require('./storyteller_ai');
const PARSER = require('./script_parser');
const AUTH = require('./auth');
const LOG = require('./logger');

const app = express();
app.use(express.json({ limit: '8mb' }));
// 慢请求 / 5xx 记录到 data/logs/slow.log，方便定位卡顿来源
app.use((req, res, next) => {
  const t = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - t;
    if (res.statusCode >= 500 || ms > 600) LOG.access({ method: req.method, url: req.path, status: res.statusCode, ms });
  });
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

const ok = (res, data) => res.json({ ok: true, ...data });
// 业务校验错误（普通 Error / 显式业务码）返回 4xx，只有真正的程序异常（TypeError 等）才算 500 并写入 error.log
const statusFor = (e, code = 400) => {
  const c = e && e.code;
  if (c === 'ST_AUTH') return 401;
  if (c === 'PLAYER_AUTH' || c === 'FORBIDDEN') return 403;
  if (c === 'ROOM_CLOSED') return 404;
  const biz = e && e.constructor === Error; // 纯 Error 为业务校验提示；子类（TypeError/ReferenceError...）为程序异常
  return code >= 500 && biz ? 400 : code;
};
const fail = (res, e, code = 400) => {
  const c = e && e.code;
  res.status(statusFor(e, code)).json({ ok: false, error: e.message || String(e), ...(c ? { code: c } : {}) });
};
const wrap = fn => (req, res) => {
  const onErr = e => {
    const st = statusFor(e, 500);
    if (st >= 500) { try { LOG.error(`${req.method} ${req.path}`, e, { ip: req.ip, status: st }); } catch (_) {} }
    if (!res.headersSent) fail(res, e, 500);
  };
  try { Promise.resolve(fn(req, res)).catch(onErr); }
  catch (e) { onErr(e); }
};
const requireGame = id => {
  const g = E.getGame(id);
  if (!g) { const e = new Error('房间不存在或已被说书人关闭'); e.code = 'ROOM_CLOSED'; throw e; }
  return g;
};
const requireST = (g, key) => { if (key !== g.stKey) throw new Error('说书人密钥错误'); };
// 玩家操作统一严格校验令牌：必须有令牌、令牌必须属于该玩家；声明了 playerId 时也必须一致
const pid = (g, body) => {
  const b = body || {};
  if (!b.token) { const e = new Error('玩家身份校验失败：缺少登录令牌'); e.code = 'PLAYER_AUTH'; throw e; }
  const id = E.resolvePlayer(g, b);
  if (!id) { const e = new Error('玩家身份校验失败：登录令牌无效或已在其他设备重新登录'); e.code = 'PLAYER_AUTH'; throw e; }
  return id;
};

// ---------------- 说书人密码登录（进入控制台 / 创建房间都必须先登录） ----------------
const sessionOf = req => req.headers['x-st-session'] || (req.body && req.body.session) || (req.query && req.query.session) || '';
function requireSTAuth(req) {
  if (!AUTH.authRequired()) return; // 未启用密码保护时直接放行（打开 /st.html 免密进入）
  if (!AUTH.checkSession(sessionOf(req))) {
    const e = new Error('说书人控制台未登录或登录已过期，请先输入说书人密码');
    e.code = 'ST_AUTH';
    throw e;
  }
}
const loginGuard = new Map(); // ip -> { count, until }
function loginLocked(ip) {
  const x = loginGuard.get(ip);
  if (!x || !x.until) return 0;
  const left = x.until - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}
const joinFails = new Map(); // ip -> { count, until }
const joinLocked = ip => { const x = joinFails.get(ip); const left = (x && x.until ? x.until - Date.now() : 0); return left > 0 ? Math.ceil(left / 1000) : 0; };
function recordJoinFail(ip) {
  const x = joinFails.get(ip) || { count: 0, until: 0 };
  if (x.until && x.until < Date.now()) { x.count = 0; x.until = 0; }
  x.count++;
  if (x.count >= 10) { x.until = Date.now() + 60000; x.count = 0; }
  joinFails.set(ip, x);
}

function lanIPs() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const x of list || []) {
      if (x.family === 'IPv4' && !x.internal && !/^(169\.254|192\.168\.56|26\.)/.test(x.address)) out.push(x.address);
    }
  }
  // 虚拟网卡常为 192.168.x.1 网关地址；优先真实 WiFi/以太网主机地址
  const score = ip => {
    const last = Number(ip.split('.').pop());
    let s = 0;
    if (last === 1) s -= 10;
    if (/^192\.168\.(88|155|56|137)\./.test(ip)) s -= 5;
    if (/^192\.168\./.test(ip)) s += 3;
    if (/^10\./.test(ip)) s += 2;
    return s;
  };
  return out.sort((a, b) => score(b) - score(a) || a.localeCompare(b));
}
const PORT = process.env.PORT || 3456;
const HOST = process.env.BOTC_HOST || '0.0.0.0';

app.get('/api/config', wrap((req, res) => ok(res, {
  host: HOST, port: PORT, lans: lanIPs(),
  visionEnabled: !!process.env.BOTC_VISION_API_KEY,
  llmEnabled: !!process.env.BOTC_LLM_API_KEY,
  stPasswordProtected: AUTH.authRequired(),
  authRequired: AUTH.authRequired()
})));

app.post('/api/auth/st/login', wrap((req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || '';
  const locked = loginLocked(ip);
  if (locked) throw new Error(`密码错误次数过多，请 ${locked} 秒后再试`);
  const pw = String(req.body?.password || '');
  if (!AUTH.checkPassword(pw)) {
    const x = loginGuard.get(ip) || { count: 0, until: 0 };
    if (!x.until || x.until < Date.now()) { x.count++; if (x.count >= 8) { x.until = Date.now() + 60000; x.count = 0; } }
    loginGuard.set(ip, x);
    throw new Error('说书人密码不正确');
  }
  loginGuard.delete(ip);
  const s = AUTH.createSession();
  ok(res, { token: s.token, expiresAt: s.expiresAt });
}));
app.get('/api/auth/st/session', wrap((req, res) => ok(res, {
  valid: AUTH.authRequired() ? AUTH.checkSession(sessionOf(req)) : true,
  authRequired: AUTH.authRequired()
})));
app.post('/api/auth/st/logout', wrap((req, res) => { AUTH.destroySession(sessionOf(req)); ok(res, { loggedOut: true }); }));
app.post('/api/auth/st/password', wrap((req, res) => {
  requireSTAuth(req);
  AUTH.changePassword(String(req.body?.oldPassword || ''), String(req.body?.newPassword || ''));
  // 修改密码后旧会话全部失效，需要重新登录（当前会话也清掉）
  AUTH.destroySession(sessionOf(req));
  ok(res, { changed: true });
}));
// 一键切换「说书人是否需要密码」：说书人本地自用时关掉即可免密进入控制台与测试台。
// 开启后可用当前会话继续操作；关闭后立即生效（不再需要登录）。
app.post('/api/auth/st/require-auth', wrap((req, res) => {
  requireSTAuth(req);
  const on = !!req.body?.required;
  const now = AUTH.setRequireAuth(on);
  // 开启密码保护时为当前调用者签发会话，避免刚开启就被自己的新规则挡在门外
  if (now && !AUTH.checkSession(sessionOf(req))) {
    const s = AUTH.createSession();
    ok(res, { authRequired: now, password: AUTH.getPassword(), session: s.token });
    return;
  }
  ok(res, { authRequired: now, password: now ? AUTH.getPassword() : null });
}));

// 客户端脚本报错上报（页面异常 / 未捕获 Promise 等），写入 data/logs/error.log
const clientErrHits = new Map();
app.post('/api/client-error', (req, res) => {
  try {
    const ip = req.ip || req.socket?.remoteAddress || '';
    const now = Date.now();
    const x = clientErrHits.get(ip) || { n: 0, t: now };
    if (now - x.t > 60000) { x.n = 0; x.t = now; }
    x.n++; clientErrHits.set(ip, x);
    if (x.n <= 60) LOG.client(req.body || {}, { ip });
  } catch (e) {}
  res.json({ ok: true });
});
app.get('/api/logs', wrap((req, res) => {
  requireSTAuth(req);
  const n = Math.min(300, Math.max(1, Number(req.query.limit) || 120));
  ok(res, { lines: LOG.recentLines(n), entries: LOG.recentEntries(n) });
}));

// 说书人一键关闭房间：玩家端会立刻收到 closed 推送并断开，房间号与加入链接作废
app.get('/api/rooms',wrap((req,res)=>{
  requireSTAuth(req);
  res.set('Cache-Control','no-store');
  ok(res,{rooms:E.roomList()});
}));
app.post('/api/games/:id/close', wrap((req, res) => {
  const g = requireGame(req.params.id);
  if (req.body && req.body.stKey) requireST(g, req.body.stKey); else requireSTAuth(req);
  E.closeRoom(g);
  closeRoomClients(g.id);
  ok(res, { closed: true, gameId: g.id });
}));

app.get('/api/scripts', wrap((req, res) => ok(res, { scripts: E.listScripts() })));
app.get('/api/scripts/:id', wrap((req, res) => ok(res, { script: E.getScript(req.params.id) })));
app.post('/api/scripts', wrap((req, res) => {
  requireSTAuth(req);
  const s = E.saveScript(req.body);
  E.persist();
  ok(res, { script: s });
}));

app.post('/api/assign/preview', wrap((req, res) => {
  const { scriptId, players, locked, excluded } = req.body;
  const script = E.getScript(scriptId);
  const roster = (players || []).map((p, i) => ({ ...p, id: p.id || 'P' + (i + 1) }));
  const r = E.assignRoles(roster, script, { locked, excluded });
  const map = {};
  for (const p of roster) map[p.id] = { name: p.name, roleId: r.assignment[p.id], roleName: script.characters[r.assignment[p.id]]?.name };
  ok(res, { ...r, map });
}));

app.post('/api/games', wrap((req, res) => {
  requireSTAuth(req);
  const g = E.createGame(req.body);
  ok(res, {
    gameId: g.id, stKey: g.stKey,
    players: g.players.slice().sort((a, b) => a.seat - b.seat).map(p => ({
      id: p.id, name: p.name, seat: p.seat, token: g.playerTokens[p.id],
      joinPath: `/player.html?room=${g.id}&seat=${p.seat}&token=${encodeURIComponent(g.playerTokens[p.id])}`
    })),
    view: E.getStorytellerView(g)
  });
}));

// 手机流程：创建等待房间（选板子 → 选人数）→ 玩家凭通用链接自行加入 → 说书人备注/排座 → 开始
const Director=require('./autohost');
const Dealer=require('./dealer');
app.post('/api/dealer',wrap(async(req,res)=>{
  const addr=req.socket.remoteAddress;
  if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(addr)||!['localhost:'+PORT,'127.0.0.1:'+PORT].includes(req.headers.host)||!req.is('application/json'))throw Error('仅限本机控制台');
  if(!AUTH.authRequired())throw Error('请用 start-auto.cmd 启用说书人登录');
  requireSTAuth(req);
  ok(res,await Dealer.settings(req.body));
}));
app.post('/api/auto',wrap((req,res)=>ok(res,Director.create(req.body))));
// 玩家自助开房：说书人角色全部交给 AI 主持（Director 自动推进夜晚、白天、提名、投票与技能申请）。
// 不需要说书人密码 —— 任何玩家都能开一局并立刻入座；说书人（真人）若想介入可再开一个房间。
const playerRoomGuard = new Map(); // ip -> { count, until }
function playerRoomLimited(ip) {
  const x = playerRoomGuard.get(ip);
  if (!x) return false;
  if (x.until && x.until > Date.now()) return x.count >= 5; // 每分钟最多开 5 局
  playerRoomGuard.delete(ip);
  return false;
}
app.post('/api/player/rooms', wrap((req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || '';
  if (playerRoomLimited(ip)) throw new Error('开房过于频繁，请稍后再试');
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const pin = String(b.pin || '').trim();
  if (!name) throw new Error('请填写昵称');
  if (!/^\d{4,8}$/.test(pin)) throw new Error('请填写 4-8 位数字座位密码');
  const seats = Math.max(5, Math.min(15, Number(b.seats) || 9));
  const humans = Math.max(1, Math.min(seats, Number(b.humans) || 1));
  const scriptId = String(b.scriptId || 'trouble_brewing');
  if (scriptId !== 'trouble_brewing') throw new Error('AI 主持目前仅支持「暗流涌动」');
  const r = Director.create({ seats, humans, fast: !!b.fast, name, pin, scriptId });
  const g = E.getGame(r.gameId);
  if (g) { g.roomName = `AI 主持 · ${name}`; E.persist(); }
  const prev = playerRoomGuard.get(ip);
  playerRoomGuard.set(ip, { count: (prev?.count || 0) + 1, until: prev?.until && prev.until > Date.now() ? prev.until : Date.now() + 60000 });
  ok(res, { ...r, seats, humans, scriptId, roomName: g ? g.roomName : `AI 主持 · ${name}` });
}));
setInterval(()=>{
 for(const g of E.automatedGames()){
  try{Director.step(g)}catch(e){LOG.error('director',e)}
 }
},500).unref();
// AI 测试队友：只驱动自己的夜间行动/发言/投票，不替真人说书人推进流程
const AITeammate = require('./ai_teammate');
setInterval(()=>{
 for(const g of E.aiTeammateGames()){
  Promise.resolve(AITeammate.step(g)).catch(e=>LOG.error('ai_teammate',e));
 }
},500).unref();
app.post('/api/rooms', wrap((req, res) => {
  requireSTAuth(req);
  const ai=req.body?.hostMode==='ai';
  if(ai&&req.body.scriptId!=='trouble_brewing')throw Error('纯 AI 目前支持暗流涌动');
  const g = E.createRoom(ai?{...req.body,settings:{reviewMode:'auto',speechSeconds:60,freeSpeechSeconds:45,skillChoiceSeconds:35}}:req.body||{});
  if(ai){
    g.director={readyMode:true,seats:g.waiting.capacity,humans:g.waiting.capacity,fast:false,until:0,label:'等待准备'};
    E.persist();
  }
  // AI 测试队友：仅测试用，创建房间时按指定数量补位（不超过房间容量）
  const aiBots = Math.max(0, Math.min(Number(req.body?.aiBots) || 0, (g.waiting?.capacity || g.script.maxPlayers) - g.players.length));
  if (aiBots > 0) {
    g.aiTeammates = true;
    for (let i = 0; i < aiBots; i++) E.addBot(g, { aiTeammate: true });
    E.persist();
  }
  ok(res, { gameId: g.id, stKey: g.stKey, view: E.getStorytellerView(g) });
}));
// 玩家用「名字 + 数字密码」加入 / 登录自己的座位（密码错误连续 10 次锁定 1 分钟）
app.post('/api/games/:id/join', wrap((req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || '';
  const locked = joinLocked(ip);
  if (locked) throw new Error(`尝试次数过多，请 ${locked} 秒后再试`);
  const g = requireGame(req.params.id);
  let r;
  try {
    r = E.joinRoom(g, { name: req.body?.name, pin: req.body?.pin, token: req.body?.token });
  } catch (e) {
    if (/密码|昵称/.test(e.message)) recordJoinFail(ip);
    throw e;
  }
  ok(res, {
    playerId: r.player.id, seat: r.player.seat, name: r.player.name, token: r.token, existed: r.existed, relogin: !!r.relogin,
    view: E.getPlayerView(g, r.player.id)
  });
}));
// 测试台：添加机器人（等待期；需要说书人会话或该房间 stKey）
app.post('/api/games/:id/ready',wrap((req,res)=>{
  const g=requireGame(req.params.id);
  const id=pid(g,req.body);
  const p=g.players.find(x=>x.id===id);
  if(!g.director?.readyMode||g.phase!=='waiting'||!p||p.isBot||typeof req.body.ready!=='boolean')throw Error('当前无法更改准备状态');
  p.ready=req.body.ready;
  E.persist();
  ok(res,{ready:p.ready});
}));
app.post('/api/games/:id/bots', wrap((req, res) => {
  const g = requireGame(req.params.id);
  if (req.body?.stKey) requireST(g, req.body.stKey); else requireSTAuth(req);
  const r = E.addBot(g, { name: req.body?.name });
  ok(res, {
    bot: { id: r.player.id, name: r.player.name, seat: r.seat, token: r.token },
    view: E.getStorytellerView(g), tokens: g.playerTokens
  });
}));
app.post('/api/games/:id/lobby/player', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  E.updatePlayerMeta(g, req.body.playerId, { remark: req.body.remark, seat: req.body.seat, profile: req.body.profile });
  ok(res, { view: E.getStorytellerView(g) });
}));
app.post('/api/games/:id/lobby/remove', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  E.removeWaitingPlayer(g, req.body.playerId);
  ok(res, { view: E.getStorytellerView(g) });
}));
// 说书人「移除玩家」：等待期移出房间、对局中按离席处理（座位释放、令牌作废、重判胜负）
app.post('/api/games/:id/st/remove-player', wrap((req, res) => {
  const g = requireGame(req.params.id);
  if (req.body?.stKey) requireST(g, req.body.stKey); else requireSTAuth(req);
  const r = E.removePlayer(g, req.body.playerId);
  ok(res, { result: r, view: E.getStorytellerView(g) });
}));
// 开局第一步：先分配角色（只生成预览，不改变阶段、不下发角色给玩家），由说书人确认后再调用 /start
app.post('/api/games/:id/deal', wrap(async (req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  if (g.director?.readyMode) throw Error('纯 AI 房间由全员准备触发分配与开局');
  await Dealer.plan(g);
  const preview = E.prepareDeal(g);
  ok(res, { preview, view: E.getStorytellerView(g) });
}));
app.post('/api/games/:id/start', wrap(async (req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  if(g.director?.readyMode)throw Error('纯 AI 房间由全员准备触发开局');
  if (!g.pendingDeal) throw Error('请先分配角色，确认配角方案后再开始游戏');
  E.startGame(g);
  // 开局即按夜序自动执行：自动信息步骤依次结算，遇到玩家技能则自动私信提问并等待（超时默认不用）
  E.nightAutoRun(g);
  E.persist();
  ok(res, { view: E.getStorytellerView(g) });
}));

app.get('/api/games/:id/resolve', wrap((req, res) => {
  const g = requireGame(req.params.id);
  // 只允许「凭我自己的令牌查我是谁」；不再接受按座位号查询，避免任何人凭座位号拿到别人的令牌
  const token = String(req.query.token || '');
  if (!token) { const e = new Error('缺少玩家令牌；不能通过座位号获取他人令牌'); e.code = 'PLAYER_AUTH'; throw e; }
  const p = g.players.find(x => g.playerTokens[x.id] === token);
  if (!p) { const e = new Error('玩家令牌无效'); e.code = 'PLAYER_AUTH'; throw e; }
  ok(res, { playerId: p.id, seat: p.seat, name: p.name, token });
}));

app.get('/api/games/:id/player/:playerId', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const token = String(req.query.token || '');
  if (!token) { const e = new Error('需要玩家登录令牌：不能查看他人视角'); e.code = 'PLAYER_AUTH'; throw e; }
  if (g.playerTokens?.[req.params.playerId] !== token) {
    const e = new Error('玩家令牌无效：不能查看或操作他人座位'); e.code = 'FORBIDDEN'; throw e;
  }
  ok(res, { view: E.getPlayerView(g, req.params.playerId) });
}));

app.post('/api/rooms/:id/enter',wrap((req,res)=>{
  requireSTAuth(req);
  const g=requireGame(req.params.id);
  res.set('Cache-Control','no-store');
  ok(res,{gameId:g.id,stKey:g.stKey,view:E.getStorytellerView(g)});
}));
app.get('/api/games/:id/st', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.query.key);
  ok(res, { view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/night/advance', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const r = E.executeNightStep(g);
  // 执行完当前步骤后，自动按顺序继续结算后续自动步骤，直到下一位需要选择的玩家或引导步骤
  E.nightAutoRun(g);
  E.persist();
  ok(res, { result: r, view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/night/action', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const playerId = pid(g, req.body);
  let r;
  if (req.body.use) r = E.confirmNightAction(g, playerId); // 是否使用技能：选「是」→ 进入选目标阶段
  else if (req.body.skip) r = E.skipNightAction(g, playerId); // 选「否」/放弃 → 直接跳过
  else r = E.submitNightAction(g, playerId, req.body.targetIds);
  // 该玩家完成/放弃后，才自动轮到下一位玩家的技能提问
  if (!req.body.use) E.nightAutoRun(g);
  E.persist();
  ok(res, { result: r, view: E.getPlayerView(g, playerId) });
}));

app.post('/api/games/:id/night/finish', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const r = E.finishNight(g);
  ok(res, { result: r, view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/day/speech/start', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  E.startSpeechPhase(g); E.persist();
  ok(res, { view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/day/speech/finish', wrap((req, res) => {
  const g = requireGame(req.params.id);
  let playerId;
  if (req.body.stKey && req.body.stKey === g.stKey) {
    // 说书人可跳过当前发言人，避免玩家掉线导致发言卡死
    playerId = g.dayState.speechOrder[g.dayState.speechIndex];
    if (!playerId) throw new Error('当前没有正在发言的玩家');
  } else {
    playerId = pid(g, req.body);
  }
  E.finishSpeech(g, playerId); E.persist();
  ok(res, { view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/day/speak', wrap((req, res) => {
  const g = requireGame(req.params.id);
  E.speak(g, pid(g, req.body), req.body.text); E.persist();
  ok(res, {});
}));

app.post('/api/games/:id/day/nomination/start', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  E.startNominationPhase(g); E.persist();
  ok(res, { view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/day/nominate', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const r = E.nominate(g, pid(g, req.body), req.body.targetId, req.body.reason);
  E.persist();
  ok(res, { result: r });
}));

app.post('/api/games/:id/day/vote', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const r = E.castVote(g, pid(g, req.body), req.body.nomineeId, req.body.vote !== false);
  E.persist();
  ok(res, { result: r });
}));

app.post('/api/games/:id/day/vote/settle', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const r = E.settleVote(g); E.persist();
  ok(res, { result: r, view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/day/execute', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const r = E.executeNominee(g, req.body.targetId); E.persist();
  ok(res, { result: r });
}));

app.post('/api/games/:id/day/end', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  E.endDay(g); E.persist();
  ok(res, { view: E.getStorytellerView(g) });
}));
app.post('/api/games/:id/day/nominations/finish', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const r = E.finishNominations(g); E.persist();
  ok(res, { result: r, view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/day/public-ability', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const who = pid(g, req.body);
  if(req.body.claim&&req.body.claim!=='slayer')throw Error('无效技能');
  const r = E.usePublicAbility(g,who,req.body.targetId,String(req.body.declaration||'').trim().slice(0,160),{claim:req.body.claim});
  E.addSkillEvent(g, { playerId: who, label: '公开能力', detail: r.text || req.body.declaration || '公开使用能力', needsST: !g.director, auto: true });
  E.persist();
  ok(res, { result: r });
}));

app.post('/api/games/:id/ask', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const answer = E.askStoryteller(g, pid(g, req.body), req.body.question);
  ok(res, { answer });
}));

// 角色技能查询：本地确定性结算（不经 AI）；返回给玩家时绝不带 truth/fake 等真值字段
app.post('/api/games/:id/skill/query', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const playerId = pid(g, req.body);
  const r = E.deliverSkillInfo(g, playerId);
  ok(res, {
    result: { supported: !!r.supported, text: r.text, skill: r.skill || null, reason: r.reason || '', effectiveKnown: false },
    view: E.getPlayerView(g, playerId)
  });
}));

// 同房间继续下一局：保留房间号、说书人密钥、玩家令牌/座次/画像，清空对话记录并重新配角
app.post('/api/games/:id/continue', wrap(async (req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  await Dealer.plan(g);
  E.continueGame(g);
  E.nightAutoRun(g);
  E.persist();
  ok(res, { view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/evil-chat', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const playerId = pid(g, req.body);
  const p = g.players.find(x => x.id === playerId);
  if (!p || E.getScript(g.scriptId).characters[p.roleId]?.alignment !== 'evil')
    throw new Error('只有邪恶阵营成员可以进入群聊');
  const text = String(req.body.text || '').trim().slice(0, 500);
  if (!text) throw new Error('消息不能为空');
  if(g.director&&g.players.length<7)throw Error('不足七人时不开放邪恶群聊');
  E.pushEvil(g, p.id, text);
  E.persist();
  ok(res, {});
}));

// ---------------- 双端：座次、对话、核对队列 ----------------
app.post('/api/games/:id/seats/reorder', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const players = E.reorderSeats(g, req.body.order);
  ok(res, { players, view: E.getStorytellerView(g) });
}));

require('./voice')({app,wrap,requireGame,pid,E,ok});
app.post('/api/games/:id/chat', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const r = E.playerChat(g, pid(g, req.body), req.body.text, req.body.targetId || 'all');
  ok(res, r);
}));

app.post('/api/games/:id/approvals/propose', wrap(async (req, res) => {
  const g = requireGame(req.params.id);
  const playerId = pid(g, req.body);
  if (!g.players.some(p => p.id === playerId)) throw new Error('无效玩家身份');
  const kind = req.body.kind === 'ability' ? 'ability' : 'ask';
  const question = String(req.body.question || '').trim().slice(0, 600);
  if (!question) throw new Error('内容不能为空');
  const ai = await AI.answer({ gameId: g.id, playerId, isST: false, question });
  const p = g.players.find(x => x.id === playerId);
  const draft = kind === 'ability'
    ? `【待说书人裁定】${p.seat}号 ${p.name} 申请使用能力：${question}`
    : ai.answer;
  const item = E.proposeApproval(g, playerId, kind, question, draft, { blocked: ai.blocked, reason: ai.reason, route: ai.route });
  if (kind === 'ability') {
    E.addSkillEvent(g, { playerId, label: '申请使用能力', detail: question, needsST: true, auto: false });
    E.persist();
  }
  ok(res, { approval: item });
}));

app.post('/api/games/:id/approvals/decide', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const item = E.decideApproval(g, req.body.approvalId, req.body.action, req.body.text);
  ok(res, { approval: item });
}));

// 说书人：某位玩家简报（角色/技能/要给他的信息/当前等待行动）
app.get('/api/games/:id/st/brief/:playerId', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.query.key);
  ok(res, { briefing: E.playerBriefing(g, req.params.playerId) });
}));

// 说书人：AI 建议回复（按当前实时对局给出短答，不长篇大论）
app.post('/api/games/:id/st/suggest', wrap(async (req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const playerId = String(req.body.playerId || '');
  if (!g.players.some(p => p.id === playerId)) throw new Error('玩家不存在');
  let typed = String(req.body.question || '').trim();
  if (!typed) {
    const msgs = (g.messages.private[playerId] || []).filter(m => m.kind === 'ask');
    typed = msgs.length ? String(msgs[msgs.length - 1].text || '') : '';
  }
  const s = E.suggestReply(g, playerId, typed);
  if (s) return ok(res, { suggestion: s.text, route: s.route });
  // 本地短答未命中时再退回 AI 控制台回答，并压缩成一句话
  const ai = await AI.answer({ gameId: g.id, playerId: null, isST: true, question: typed });
  const first = String(ai.answer || '').split('\n').map(x => x.replace(/^[·•\-\s]+/, '').trim()).filter(Boolean)
    .find(x => !/^【说书人 AI/.test(x)) || '';
  const suggestion = first.replace(/^【[^】]*】\s*/, '').slice(0, 80);
  ok(res, { suggestion, route: ai.route || 'ai' });
}));

// 说书人直接私信玩家（实时对话，不经过 AI 草稿）
app.post('/api/games/:id/st/reply', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const r = E.storytellerReply(g, req.body.playerId, req.body.text);
  ok(res, { result: r, view: E.getStorytellerView(g) });
}));

// 说书人手动施加 / 解除玩家状态（中毒 / 醉酒 / 守护）——说书人裁定工具
// 官方口径：中毒 = 能力失效且信息反馈必须欺骗；醉酒 = 能力对外失效、说书人照常回答（玩家不自知）
app.post('/api/games/:id/st/status', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const playerId = String(req.body.playerId || '');
  const p = g.players.find(x => x.id === playerId);
  if (!p) throw new Error('玩家不存在');
  const type = String(req.body.type || '');
  if (!['poisoned', 'drunk', 'protected', 'mad'].includes(type)) throw new Error('不支持的状态类型');
  const action = req.body.action === 'remove' ? 'remove' : 'add';
  if (action === 'remove') E.removeStatus(g, p, type);
  else E.addStatus(g, p, type, { source: 'storyteller', day: g.day, phase: g.phase });
  E.persist(g);
  ok(res, { playerId: p.id, type, action, statuses: E.statusListOf(p) });
}));

app.post('/api/games/:id/st/evil-visibility', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  ok(res, { visible: E.setEvilChatVisibility(g, req.body.visible) });
}));

// 注册裁定：官方「隐士 / 间谍 被探查时可被当作别的阵营或角色，由说书人决定」
app.post('/api/games/:id/st/registration', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const playerId = String(req.body.playerId || '');
  const patch = req.body.patch === null ? null : (req.body.patch || {});
  ok(res, E.setRegistration(g, playerId, patch));
}));

// 镇长夜里代死裁定：官方「由说书人决定镇长是否真的死 / 是否由他人代死」
app.post('/api/games/:id/st/mayor-choice', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  ok(res, E.setMayorChoice(g, req.body.patch === null ? null : (req.body.patch || {})));
}));

// 邪恶信息模式：官方口径（5–6 人局邪恶互不知情）/ 产品口径（全人数互认）
app.post('/api/games/:id/st/evil-info-mode', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  ok(res, E.setEvilInfoMode(g, req.body.mode));
}));

// ---------------- 照片 / 板面代码识别 ----------------
async function visionExtract(image) {
  const apiKey = process.env.BOTC_VISION_API_KEY;
  if (!apiKey) return null;
  const baseUrl = process.env.BOTC_LLM_BASE_URL || 'https://api.openai.com/v1';
  const model = process.env.BOTC_VISION_MODEL || process.env.BOTC_LLM_MODEL || 'gpt-4o-mini';
  const r = await fetch(baseUrl.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
    body: JSON.stringify({ model, temperature: 0, messages: [{ role: 'user', content: [
      { type: 'text', text: '这是一张《血染钟楼/染·钟楼谜团》的剧本板子照片（通常是镇民/外来者/爪牙/恶魔四栏角色表）。请只输出识别到的所有角色中文名称，用顿号「、」分隔，不要输出能力描述、人数表或任何解释。' },
      { type: 'image_url', image_url: { url: image } }
    ] }] })
  });
  if (!r.ok) throw new Error('视觉模型调用失败 HTTP ' + r.status);
  const j = await r.json();
  return j.choices?.[0]?.message?.content || '';
}
app.post('/api/script/parse', wrap(async (req, res) => {
  const { text, code, image, title } = req.body || {};
  let visionText = '';
  if (image) {
    visionText = await visionExtract(image);
    if (!visionText) return ok(res, {
      needsVisionKey: true,
      hint: '本机未配置视觉模型密钥（BOTC_VISION_API_KEY），无法离线直接读照片。已支持：① 配置支持视觉的 OpenAI 兼容接口后拍照自动识别；② 直接粘贴板子上的角色名清单；③ 粘贴标准剧本 JSON / 集石板面代码。',
      commonFormats: [
        '官方 A4 板子正面：按「镇民 / 外来者 / 爪牙 / 恶魔」四栏排列，每格是「角色图标 + 名称 + 能力」，背面是人数配置表。',
        '集石/官方剧本工具导出的 JSON：包含 id、name、team、ability 等字段。',
        '玩家手抄或群公告的角色清单：用逗号、顿号或换行分隔角色名即可。'
      ]
    });
  }
  const parsed = PARSER.parseBoard({ text, code, visionText, title });
  if (parsed?.error) return ok(res, parsed);
  ok(res, parsed);
}));

// ---------------- 知识库与 AI ----------------
app.get('/api/knowledge', wrap((req, res) => {
  const kb = E.getKnowledge();
  ok(res, {
    count: kb.roles.count, scripts: kb.roles.scripts,
    abilityCategories: kb.rules.abilityCategories,
    publicAbilities: kb.rules.publicAbilities,
    poisoning: kb.rules.poisoningAndDrunkenness,
    setupPrinciples: kb.rules.setupPrinciples,
    conduct: kb.rules.conduct
  });
}));
app.get('/api/knowledge/roles', wrap((req, res) => {
  let list = E.getKnowledge().roles.roles;
  if (req.query.script) list = list.filter(r => r.script === req.query.script);
  if (req.query.function) list = list.filter(r => (r.functions || []).includes(req.query.function));
  ok(res, { roles: list });
}));
app.post('/api/games/:id/ai/ask', wrap(async (req, res) => {
  const g = requireGame(req.params.id);
  const isST = req.body.stKey && req.body.stKey === g.stKey;
  const playerId = isST ? null : pid(g, req.body);
  if (!isST && !g.players.some(p => p.id === playerId)) throw new Error('无效玩家身份');
  const question = String(req.body.question || '').trim();
  if (!question) throw new Error('问题不能为空');
  // AI 每次都从引擎读取「当前」座位号/角色/板子/状态/本场记录快照，并按意图路由
  const r = await AI.answer({ gameId: g.id, playerId, isST, question });
  if (isST) return ok(res, r);

  // 0) 本地知识库未命中：人工说书人模式交说书人核对（不走 AI）；纯 AI 模式带权限裁剪后的本局上下文直接问 AI
  if (r.needsAI) {
    if (g.settings.reviewMode === 'human_review') {
      const item = E.proposeApproval(g, playerId, 'ask', question, r.answer, { blocked: r.blocked, reason: r.reason, route: r.route, needsAI: true });
      return ok(res, { ...r, pending: true, approval: item, answer: '【已转说书人】本地知识库未命中，等待说书人确认或人工回复。' });
    }
    const aiText = await AI.answerWithGameContext(g, playerId, question);
    const finalAnswer = aiText || '【说书人】我无法确认这个问题，请改问规则、角色能力或你自己的角色；涉及其他玩家身份的内容我不能透露。';
    E.deliverPlayerAnswer(g, playerId, question, finalAnswer, { route: 'ai-context', source: 'ai-game-context', msgKind: 'answer' });
    return ok(res, { ...r, answer: finalAnswer, pending: false, direct: true, route: 'ai-context', source: 'ai-game-context', usedAI: !!aiText });
  }

  // 1) 角色技能查询（本地确定性结算）：不走 AI、不需要说书人核对，直接送达本人
  if (r.bypassApproval) {
    E.deliverPlayerAnswer(g, playerId, question, r.answer, { route: r.route, source: r.source, msgKind: r.msgKind || 'info', skill: r.skill });
    return ok(res, { ...r, pending: false, direct: true });
  }
  // 2) 真人说书人核对模式：确定性草稿进入待核对队列，由说书人确认后发送
  if (g.settings.reviewMode === 'human_review') {
    const item = E.proposeApproval(g, playerId, 'ask', question, r.answer, { blocked: r.blocked, reason: r.reason, route: r.route });
    return ok(res, { ...r, pending: true, approval: item, answer: '【AI 草稿已生成】等待真人说书人核对确认后发送。' });
  }
  // 3) 纯 AI 自动回答：把当前实时答案直接送达
  E.deliverPlayerAnswer(g, playerId, question, r.answer, { route: r.route, source: r.source, msgKind: r.msgKind || 'answer', skill: r.skill });
  return ok(res, { ...r, pending: false, direct: true });
}));
app.get('/api/ai/stats', wrap((req, res) => ok(res, { stats: AI.stats, llmEnabled: !!process.env.BOTC_LLM_API_KEY })));

// ---------------- 实时推送（SSE）：状态签名变化即推送当前视图，前端仍有轮询兜底 ----------------
const streamSubs = new Map(); // gameId -> Set<client>
const streamSigs = new Map(); // gameId -> 上次状态签名
function addSub(gid, client) {
  if (!streamSubs.has(gid)) streamSubs.set(gid, new Set());
  streamSubs.get(gid).add(client);
}
function removeSub(gid, client) {
  const set = streamSubs.get(gid);
  if (!set) return;
  set.delete(client);
  if (!set.size) { streamSubs.delete(gid); streamSigs.delete(gid); }
}
app.get('/api/games/:id/stream', (req, res) => {
  const g = E.getGame(req.params.id);
  if (!g) return res.status(404).json({ ok: false, error: '房间不存在' });
  const role = req.query.role === 'st' ? 'st' : 'player';
  if (role === 'st' && req.query.key !== g.stKey) return res.status(403).json({ ok: false, error: '说书人密钥错误' });
  let playerId = null;
  if (role === 'player') {
    playerId = String(req.query.playerId || '');
    if (!g.players.some(p => p.id === playerId)) return res.status(403).json({ ok: false, error: '无效玩家身份' });
    if (!req.query.token || g.playerTokens?.[playerId] !== req.query.token) return res.status(403).json({ ok: false, error: '玩家令牌无效：不能订阅他人视角' });
  }
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.write('retry: 2000\n\n');
  const client = { res, role, playerId };
  addSub(g.id, client);
  // 连接建立后立即推一次当前视图
  try {
    const view = role === 'st' ? E.getStorytellerView(g) : E.getPlayerView(g, playerId);
    res.write(`event: update\ndata: ${JSON.stringify({ at: Date.now(), initial: true, view })}\n\n`);
    streamSigs.set(g.id, E.stateSig(g));
  } catch (e) { /* 忽略首帧失败，后续 push 会重试 */ }
  req.on('close', () => removeSub(g.id, client));
});
const hbTimer = setInterval(() => {
  for (const set of streamSubs.values()) for (const c of set) { try { c.res.write(': hb\n\n'); } catch (e) {} }
}, 15000);
if (hbTimer.unref) hbTimer.unref();
const pushTimer = setInterval(() => {
  for (const [gid, set] of streamSubs.entries()) {
    const g = E.getGame(gid);
    if (!g) continue;
    let sig;
    try { E.tickGame(g); sig = E.stateSig(g); } catch (e) { continue; }
    if (streamSigs.get(gid) === sig) continue;
    streamSigs.set(gid, sig);
    for (const c of set) {
      try {
        const view = c.role === 'st' ? E.getStorytellerView(g) : E.getPlayerView(g, c.playerId);
        c.res.write(`event: update\ndata: ${JSON.stringify({ at: Date.now(), view })}\n\n`);
      } catch (e) { /* 单用户推送失败不影响其他人 */ }
    }
  }
}, 300);
if (pushTimer.unref) pushTimer.unref();

// ---------------- WebSocket 实时广播（一发多，单连接/标签页，不受浏览器 6 条 HTTP 长连接限制） ----------------
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const wsRooms = new Map(); // gameId -> Set<client>
const wsLastSig = new Map();
function wsEncode(text) {
  const payload = Buffer.from(String(text), 'utf8');
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x81, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeUInt32BE(Math.floor(len / 4294967296), 2); head.writeUInt32BE(len >>> 0, 6); }
  return Buffer.concat([head, payload]);
}
function wsSend(client, data) {
  try {
    client.socket.write(wsEncode(typeof data === 'string' ? data : JSON.stringify(data)));
    return true;
  } catch (e) { return false; }
}
// 直接发送已序列化好的 JSON 字符串（带帧头），避免重复 stringify
function wsSendText(client, text) {
  try { client.socket.write(wsEncode(text)); return true; } catch (e) { return false; }
}
function wsAuth(urlObj) {
  const g = E.getGame(urlObj.searchParams.get('game') || '');
  if (!g) return { error: '房间不存在或已被关闭' };
  const role = urlObj.searchParams.get('role') === 'st' ? 'st' : 'player';
  if (role === 'st') {
    if (urlObj.searchParams.get('key') !== g.stKey) return { error: '说书人密钥错误' };
    return { g, role, playerId: null };
  }
  const playerId = urlObj.searchParams.get('playerId') || '';
  const token = urlObj.searchParams.get('token') || '';
  if (!g.players.some(p => p.id === playerId)) return { error: '玩家不存在' };
  if (!token || g.playerTokens?.[playerId] !== token) return { error: '玩家令牌无效' };
  return { g, role, playerId };
}
function addWsClient(gid, c) {
  if (!wsRooms.has(gid)) wsRooms.set(gid, new Set());
  wsRooms.get(gid).add(c);
}
function removeWsClient(gid, c) {
  if (c.removed) return;
  c.removed = true;
  const set = wsRooms.get(gid);
  if (!set) return;
  set.delete(c);
  if (!set.size) { wsRooms.delete(gid); wsLastSig.delete(gid); }
}
function closeRoomClients(gid) {
  const set = wsRooms.get(gid);
  if (set) {
    for (const c of [...set]) {
      wsSend(c, { type: 'closed', reason: '说书人已关闭房间' });
      try { c.socket.end(Buffer.from([0x88, 0x00])); } catch (e) {}
      c.removed = true;
    }
  }
  wsRooms.delete(gid); wsLastSig.delete(gid);
  const sse = streamSubs.get(gid);
  if (sse) { for (const c of [...sse]) { try { c.res.end(); } catch (e) {} } streamSubs.delete(gid); streamSigs.delete(gid); }
}
// 广播一局的最新视图：同一局同一时刻只计算一次；某端视图没变则不重复发送
function wsPushGame(g, force = false) {
  const set = wsRooms.get(g.id);
  if (!set || !set.size) return;
  let sig;
  try { sig = E.stateSig(g); } catch (e) { LOG.error('stateSig', e, { gameId: g.id }); return; }
  if (!force && wsLastSig.get(g.id) === sig) return;
  wsLastSig.set(g.id, sig);
  let stText = '';
  const playerTexts = new Map();
  for (const c of [...set]) {
    let text = '';
    try {
      if (c.role === 'st') {
        if (!stText) stText = JSON.stringify({ type: 'view', view: E.getStorytellerView(g) });
        text = stText;
      } else {
        if (!playerTexts.has(c.playerId)) {
          const pv = E.getPlayerView(g, c.playerId);
          playerTexts.set(c.playerId, JSON.stringify({ type: 'view', view: pv }));
        }
        text = playerTexts.get(c.playerId);
      }
    } catch (e) {
      LOG.error('wsPushGame.view', e, { gameId: g.id, role: c.role, playerId: c.playerId });
      continue;
    }
    if (!text || text === c.lastSent) continue;
    if (wsSendText(c, text)) c.lastSent = text;
    else { removeWsClient(g.id, c); try { c.socket.destroy(); } catch (e) {} }
  }
}
function wsParseFrames(gid, client, chunk) {
  client.buf = client.buf && client.buf.length ? Buffer.concat([client.buf, chunk]) : chunk;
  let buf = client.buf;
  while (buf.length >= 2) {
    const op = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f, off = 2;
    if (len === 126) { if (buf.length < 4) break; len = buf.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (buf.length < 10) break; len = buf.readUInt32BE(6); off = 10; }
    let mask = null;
    if (masked) { if (buf.length < off + 4) break; mask = buf.subarray(off, off + 4); off += 4; }
    if (buf.length < off + len) break;
    let payload = Buffer.from(buf.subarray(off, off + len));
    if (masked) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    buf = buf.subarray(off + len);
    if (op === 0x8) { // close
      try { client.socket.end(Buffer.from([0x88, 0x00])); } catch (e) {}
      removeWsClient(gid, client);
      if (client.onGone) client.onGone();
      return;
    } else if (op === 0x9) { // ping → pong
      try { const p = payload.subarray(0, 120); client.socket.write(Buffer.concat([Buffer.from([0x8a, p.length]), p])); } catch (e) {}
    } else if (op === 0x1) {
      if (payload.length > 4096) continue;
      let j = null;
      try { j = JSON.parse(payload.toString('utf8')); } catch (e) {}
      if (j && j.type === 'ping') wsSend(client, { type: 'pong', at: Date.now() });
    }
  }
  client.buf = buf;
}
const httpServer = http.createServer(app);
// 不设置 maxConnections（Node 默认不限制并发连接，满足 14+ 玩家 + 说书人端同时在线；设为 0 反而会拒绝所有连接）
httpServer.keepAliveTimeout = 30000;
httpServer.headersTimeout = 40000;
httpServer.on('upgrade', (req, socket) => {
  socket.on('error', () => { try { socket.destroy(); } catch (e) {} });
  let urlObj;
  try { urlObj = new URL(req.url, 'http://localhost'); } catch (e) { try { socket.destroy(); } catch (_) {} return; }
  if (urlObj.pathname !== '/ws') { try { socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); socket.destroy(); } catch (e) {} return; }
  const auth = wsAuth(urlObj);
  const key = req.headers['sec-websocket-key'];
  if (auth.error || !key) {
    const msg = auth.error || 'WebSocket 握手失败';
    try {
      socket.write(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n${msg}`);
      socket.destroy();
    } catch (e) {}
    return;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  const gid = auth.g.id;
  const client = { socket, role: auth.role, playerId: auth.playerId, lastSent: '', buf: Buffer.alloc(0), removed: false, onGone: null };
  addWsClient(gid, client);
  client.onGone = () => removeWsClient(gid, client);
  socket.on('data', chunk => { try { wsParseFrames(gid, client, chunk); } catch (e) { LOG.error('wsParseFrames', e, { gameId: gid }); } });
  socket.on('close', () => { removeWsClient(gid, client); });
  try { wsPushGame(auth.g, true); } catch (e) { LOG.error('ws initial push', e, { gameId: gid }); }
});
// 实时循环：每 180ms 检查有 WS 客户端的房间；超时由 tickGame 结算，状态变化才广播一次
const wsTickTimer = setInterval(() => {
  for (const gid of [...wsRooms.keys()]) {
    const g = E.getGame(gid);
    if (!g) { closeRoomClients(gid); continue; }
    try {
      E.tickGame(g);
      wsPushGame(g);
    } catch (e) { LOG.error('wsTick', e, { gameId: gid }); }
  }
  // 心跳（25 秒一次 ping 帧，保持 NAT/代理不断开，同时清理半开连接）
  const now = Date.now();
  if (now - (wsTickTimer._lastPing || 0) > 25000) {
    wsTickTimer._lastPing = now;
    for (const set of wsRooms.values()) for (const c of set) { try { c.socket.write(Buffer.from([0x89, 0x00])); } catch (e) {} }
  }
}, 180);
if (wsTickTimer.unref) wsTickTimer.unref();

function shutdown() {
  try { E.flushGamesSync(); } catch (e) {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('uncaughtException', e => { LOG.error('uncaughtException', e); });
process.on('unhandledRejection', e => { LOG.error('unhandledRejection', e); });

httpServer.listen(PORT, HOST, () => {
  console.log(`Clocktower AI Storyteller running at http://127.0.0.1:${PORT}`);
  for (const ip of lanIPs()) console.log(`LAN: http://${ip}:${PORT}/st.html  |  http://${ip}:${PORT}/player.html`);
  console.log('----------------------------------------');
  if (AUTH.authRequired()) {
    console.log(`说书人控制台密码：${AUTH.getPassword()}${AUTH.usingEnvPassword() ? '（来自环境变量 BOTC_ST_PASSWORD）' : '（可在 data/auth.json 查看，登录后也可在页面修改）'}`);
  } else {
    console.log('说书人密码保护：已关闭（打开 /st.html 直接进入，无需密码；设置 BOTC_REQUIRE_AUTH=1 可启用密码登录）');
  }
  console.log(`机器人测试台：http://127.0.0.1:${PORT}/test.html`);
  console.log('----------------------------------------');
});
