'use strict';
// 手机端新流程测试：等待房间（邀请/加入/备注/排座/开始）+ 发言计时（1 号位顺时针 · 每人 2 分钟 · 自由发言 2 分钟）+ 圆桌方向
const fs = require('fs');
const vm = require('vm');
const E = require('./engine');

const assert = (c, m) => { if (!c) throw new Error('断言失败: ' + m); };
let passed = 0;
const ok = m => { passed++; console.log('  ✓ ' + m); };

// ---------- 引擎：等待房间 ----------
function newRoom(cap = 5, scriptId = 'trouble_brewing') {
  return E.createRoom({ scriptId, playerCount: cap, roomName: '测试房' });
}
{
  const g = newRoom(5);
  assert(g.phase === 'waiting' && g.players.length === 0 && g.waiting.capacity === 5, 'createRoom 应进入 waiting 且无人');
  ok('createRoom：先选板子 + 人数，创建等待房间');

  const a = E.joinRoom(g, { name: '阿岚', pin: '1234' });
  const b = E.joinRoom(g, { name: '小满', pin: '2468' });
  assert(a.seat === 1 && b.seat === 2 && a.token && a.token !== b.token, '加入应按顺序给座与独立令牌');
  const again = E.joinRoom(g, { name: '随便', token: a.token });
  assert(again.existed && again.player.id === a.player.id, '凭令牌重连应回到原座位');
  ok('joinRoom：玩家自行加入、按空位落座、令牌重连');

  const before = g.players.find(p => p.id === a.player.id).seat;
  const other = g.players.find(p => p.id === b.player.id).seat;
  E.updatePlayerMeta(g, a.player.id, { seat: other, remark: '阿杰的朋友' });
  const pa = g.players.find(p => p.id === a.player.id), pb = g.players.find(p => p.id === b.player.id);
  assert(pa.seat === other && pb.seat === before && pa.remark === '阿杰的朋友', '改座位应互换、备注应保存');
  ok('updatePlayerMeta：说书人备注 + 改圆桌序号（座位互换）');

  const pv = E.getPlayerView(g, a.player.id);
  assert(pv.phase === 'waiting' && pv.me.role === null && pv.players.length === 2 && !pv.grimoire, '等待期玩家视图不得含角色/魔典');
  assert(!JSON.stringify(pv).includes('"roleId"'), '等待期玩家视图不得泄露 roleId 字段');
  const sv = E.getStorytellerView(g);
  assert(sv.phase === 'waiting' && sv.grimoire.every(p => p.roleId === null) && sv.grimoire.some(p => p.remark === '阿杰的朋友'), '说书人等待视图应显示备注且尚未分配角色');
  ok('等待期视图隔离：玩家只有座位/名字，说书人有备注，均无角色');

  let err = '';
  try { E.startGame(g); } catch (e) { err = e.message; }
  assert(/需要 5-15 名玩家/.test(err), '人数不足不能开始');
  for (const n of ['老K', '青禾', '子墨']) E.joinRoom(g, { name: n, pin: '1357' });
  let err2 = '';
  try { E.joinRoom(g, { name: '第七人', pin: '2468' }); } catch (e) { err2 = e.message; }
  assert(/房间已满/.test(err2), '超过房间人数上限应拒绝加入');
  ok('startGame 人数校验 + 房间容量限制');

  const tokensBefore = { ...g.playerTokens };
  E.startGame(g);
  assert(g.phase === 'night' && g.day === 1 && g.waiting === null, 'startGame 应分配角色并进入首夜');
  assert(g.players.length === 5 && g.players.every(p => p.roleId), '所有玩家应获得角色');
  assert(g.players.every(p => g.playerTokens[p.id] === tokensBefore[p.id]), '开始后令牌保持不变（手机无需重新扫码）');
  const pv2 = E.getPlayerView(g, a.player.id);
  assert(pv2.phase === 'night' && pv2.me.role && pv2.me.role.name, '开始后玩家视图应有自己的角色');
  assert((g.messages.private[a.player.id] || []).some(m => m.kind === 'role'), '开始后应下发角色私信');
  let err3 = '';
  try { E.joinRoom(g, { name: '迟到的人', pin: '9999' }); } catch (e) { err3 = e.message; }
  assert(/无法新加入/.test(err3), '开局后不接受新玩家加入');
  ok('startGame：配角、保留令牌、下发角色、拒绝迟到加入');
}

// ---------- 引擎：夜晚技能顺序提问 + 20 秒超时默认不使用 ----------
{
  const players = Array.from({ length: 5 }, (_, i) => ({ id: 'P' + (i + 1), name: '玩家' + (i + 1) }));
  const g = E.createGame({ scriptId: 'trouble_brewing', players });
  const setRole = (id, role) => { g.players.find(p => p.id === id).roleId = role; };
  setRole('P1', 'chef'); setRole('P2', 'poisoner'); setRole('P3', 'monk');
  setRole('P4', 'imp'); setRole('P5', 'soldier');
  g.phase = 'night'; g.day = 1;
  g.night = { stepIndex: 0, steps: [
    { step: 'poison', label: '投毒者下毒' }, { step: 'monk', label: '僧侣守护' }, { step: 'imp_kill', label: '小恶魔击杀' }
  ], awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.nightAutoRun(g);
  assert(g.night.awaiting && g.night.awaiting.playerId === 'P2', '应自动轮到投毒者并等待其选择');
  assert(g.night.awaiting.deadline > Date.now() && g.night.awaiting.seconds === 20, '技能选择限时 20 秒');
  const askMsg = (g.messages.private.P2 || []).find(m => m.skillAsk);
  assert(askMsg && /20 秒/.test(askMsg.text), '说书人应自动私信提问要选谁');
  // 超时：默认不使用技能，自动轮到下一位
  E.tickGame(g, Date.now() + 21000);
  assert(g.night.awaiting && g.night.awaiting.playerId === 'P3', '超时默认不使用技能并自动轮到下一位（僧侣）');
  const skipMsg = (g.messages.private.P2 || []).find(m => m.skillSkip);
  assert(skipMsg && /视为未使用技能/.test(skipMsg.text), '超时后应告知玩家本次技能未使用');
  // 主动放弃：同样自动轮到下一位
  E.skipNightAction(g, 'P3'); E.nightAutoRun(g);
  assert(g.night.awaiting && g.night.awaiting.playerId === 'P4', '放弃后自动轮到恶魔行动');
  E.submitNightAction(g, 'P4', ['P1']); E.nightAutoRun(g);
  assert(g.night.stepIndex === g.night.steps.length, '每人完成/放弃后按顺序推进，夜序全部完成');
  ok('夜晚技能顺序：说书人自动私信提问 → 完成后轮到下一位；20 秒不选默认不使用');
}

// ---------- 引擎：发言计时（1 号位顺时针 · 每人 2 分钟 · 最后 2 分钟自由发言） ----------
{
  const players = Array.from({ length: 5 }, (_, i) => ({ id: 'P' + (i + 1), name: '玩家' + (i + 1) }));
  const g = E.createGame({ scriptId: 'trouble_brewing', players });
  g.phase = 'day'; g.day = 2; g.winner = null;
  g.dayState = { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, freeEndsAt: null, speeches: [],
    nominations: [], currentNomination: null, executed: null, usedSlayer: false, publicActions: [], onBlock: null, tieFloor: null };
  g.settings.speechSeconds = 120; g.settings.freeSpeechSeconds = 120;
  // 打乱座位，验证按座号顺序而不是数组顺序
  g.players[0].seat = 3; g.players[1].seat = 1; g.players[2].seat = 5; g.players[3].seat = 2; g.players[4].seat = 4;
  E.startSpeechPhase(g);
  const order = g.dayState.speechOrder.map(id => g.players.find(p => p.id === id).seat);
  assert(JSON.stringify(order) === JSON.stringify([1, 2, 3, 4, 5]), '发言顺序应为 1→2→3→4→5 座号顺时针');
  assert(g.dayState.mode === 'speech' && g.dayState.speechEndsAt, '开始轮流发言应进入 speech 并设置倒计时');
  const total = g.dayState.speechEndsAt - Date.now();
  assert(total > 115000 && total <= 121000, '每人发言默认 2 分钟（120 秒）');
  ok('轮流发言：按 1 号位开始顺时针，每人默认 2 分钟');

  const firstId = g.dayState.speechOrder[0];
  const t0 = g.dayState.speechEndsAt;
  assert(E.tickGame(g, t0 - 1000) === false && g.dayState.speechOrder[g.dayState.speechIndex] === firstId, '未到时间不得自动换人');
  assert(E.tickGame(g, t0 + 1) === true && g.dayState.speechOrder[g.dayState.speechIndex] !== firstId, '时间到应自动切到下一位');
  // 走完所有发言人
  let guard = 0;
  while (g.dayState.mode === 'speech' && guard++ < 20) {
    g.dayState.speechEndsAt = Date.now() - 1;
    E.tickGame(g);
  }
  assert(g.dayState.mode === 'free' && g.dayState.freeEndsAt && !g.dayState.speechEndsAt, '全部发言完毕应进入最后自由发言并计时');
  const freeTotal = g.dayState.freeEndsAt - Date.now();
  assert(freeTotal > 115000 && freeTotal <= 121000, '自由发言默认 2 分钟');
  assert(g.messages.public.some(m => /自由发言/.test(m.text)), '应公开播报进入自由发言');
  ok('超时自动换人；全部说完进入 2 分钟自由发言');

  g.dayState.freeEndsAt = Date.now() - 1;
  assert(E.tickGame(g) === true && g.dayState.mode === 'nomination', '自由发言超时应自动进入提名阶段');
  ok('自由发言超时自动进入提名阶段');
}

// ---------- 圆桌旋转：自己永远在最下方，相对顺序（顺时针）不变 ----------
{
  const code = fs.readFileSync(require('path').join(__dirname, 'public/shared.js'), 'utf8');
  const ctx = { document: { getElementById: () => null }, location: { origin: 'http://x' }, console };
  vm.createContext(ctx);
  vm.runInContext(code + '\nthis.__roundTable = roundTable;', ctx);
  const players = [1, 2, 3, 4, 5, 6].map(s => ({ id: 'P' + s, seat: s, name: 'P' + s, alive: true }));
  const pos = html => Object.fromEntries([...html.matchAll(/data-seat-id="(P\d)"[^>]*style="left:([\d.]+)%;top:([\d.]+)%/g)].map(m => [m[1], { x: +m[2], y: +m[3] }]));
  const base = pos(ctx.__roundTable(players, {}));
  // 说书人端：1 号位在正上方
  assert(Math.abs(base.P1.x - 50) < 0.01 && base.P1.y < 50, '说书人圆桌：1 号位在正上方');
  for (const self of ['P1', 'P2', 'P4', 'P6']) {
    const p = pos(ctx.__roundTable(players, { selfId: self }));
    assert(Math.abs(p[self].x - 50) < 0.01 && p[self].y > 80, `${self} 应位于最下方`);
    // 以自己为起点，顺时针相对顺序应与座号顺序一致（P1→P2→…→P6）
    const selfSeat = Number(self.slice(1));
    for (let k = 1; k < 6; k++) {
      const a = 'P' + (((selfSeat - 1 + k) % 6) + 1);
      const b = 'P' + (((selfSeat - 1 + k + 1) % 6) + 1);
      const angA = Math.atan2(p[a].y - 50, p[a].x - 50);
      const angB = Math.atan2(p[b].y - 50, p[b].x - 50);
      let d = angB - angA;
      if (d <= 0) d += Math.PI * 2;
      assert(d < Math.PI, `座位相对顺序应顺时针（${self} 视角 ${a}→${b}）`);
    }
  }
  ok('圆桌旋转：每个玩家自己都在最下方，顺时针相对位置保持真实座次');
}

// ---------- HTTP：真实服务上的手机端流程 ----------
const BASE = process.env.BOTC_BASE || 'http://127.0.0.1:3456';
const AUTH = require('./auth');
let SESSION = '';
async function api(path, body, method) {
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  if (SESSION) headers['x-st-session'] = SESSION;
  const r = await fetch(BASE + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) throw new Error(`${path} -> HTTP ${r.status}: ${j.error || JSON.stringify(j)}`);
  return j;
}
(async () => {
  // 静态页面检查
  for (const p of ['/st.html', '/player.html', '/mobile.css', '/st.js', '/player.js']) {
    const r = await fetch(BASE + p);
    assert(r.ok, `静态资源 ${p} 应可访问`);
  }
  const stHtml = await (await fetch(BASE + '/st.html')).text();
  const plHtml = await (await fetch(BASE + '/player.html')).text();
  assert(stHtml.includes('id="screenWait"') && stHtml.includes('m-tabbar') && stHtml.includes('id="centerBtn"'), '说书人端应包含等待房间、底部三键与中间圆形魔典按钮');
  assert(plHtml.includes('id="screenWait"') && plHtml.includes('waitSheetBtn') && plHtml.includes('id="pCenterBtn"'), '玩家端应包含等待页（看板子）与圆形圆桌按钮');
  ok('HTTP：手机端静态页面与三键布局标记齐全');

  const { scripts } = await api('/api/scripts');
  const tb = scripts.find(s => s.id === 'trouble_brewing');
  SESSION = (await api('/api/auth/st/login', { password: AUTH.getPassword() })).token;
  const created = await api('/api/rooms', { scriptId: 'trouble_brewing', playerCount: 5, roomName: '手机流程测试' });
  const gid = created.gameId, stKey = created.stKey;
  assert(created.view.phase === 'waiting' && created.view.waiting.capacity === 5, 'POST /api/rooms 应创建等待房间');
  ok('HTTP：创建等待房间（板子 + 人数）');

  const joined = [];
  const pins = ['1111', '2222', '3333', '4444', '5555'];
  const names = ['小明', '小红', '小刚', '小美', '小强'];
  for (let i = 0; i < names.length; i++) {
    const j = await api(`/api/games/${gid}/join`, { name: names[i], pin: pins[i] });
    joined.push(j);
    assert(j.token && j.view.phase === 'waiting' && j.view.me.role === null, '加入后返回令牌与等待视图');
  }
  assert(joined.map(j => j.seat).join(',') === '1,2,3,4,5', '应依次落座 1-5 号位');
  const rejoin = await api(`/api/games/${gid}/join`, { name: '', token: joined[0].token });
  assert(rejoin.existed && rejoin.playerId === joined[0].playerId, '带令牌重连返回原座位');
  ok('HTTP：五名玩家通过通用链接自行加入，可凭令牌重连');

  const r1 = await api(`/api/games/${gid}/lobby/player`, { stKey, playerId: joined[0].playerId, remark: '小明（第一次玩）' });
  const g0 = r1.view.grimoire.find(p => p.id === joined[0].playerId);
  assert(g0.remark === '小明（第一次玩）', '说书人可给玩家加备注');
  const r2 = await api(`/api/games/${gid}/lobby/player`, { stKey, playerId: joined[0].playerId, seat: 3 });
  const s0 = r2.view.grimoire.find(p => p.id === joined[0].playerId).seat;
  const s2 = r2.view.grimoire.find(p => p.id === joined[2].playerId).seat;
  assert(s0 === 3 && s2 === 1, '改座位应与目标座位玩家互换，形成真实圆桌序号');
  ok('HTTP：说书人备注 + 调整圆桌序号（互换）');

  const dealt = await api(`/api/games/${gid}/deal`, { stKey });
  assert(dealt.preview && dealt.preview.rows.length === joined.length, '先分配角色生成预览，人数与座位一致');
  const started = await api(`/api/games/${gid}/start`, { stKey });
  assert(started.view.phase === 'night' && started.view.grimoire.every(p => p.roleId), '确认配角后进入首夜并下发角色');
  for (const j of joined) {
    const pv = (await api(`/api/games/${gid}/player/${j.playerId}?token=${encodeURIComponent(j.token)}`)).view;
    assert(pv.phase === 'night' && pv.me.role && pv.me.role.name, '开局后玩家应看到自己的角色');
    assert(!JSON.stringify(pv).includes('"roleId"'), '玩家视图不得出现 roleId/他人角色');
    assert(!JSON.stringify(pv).includes('poisoned') && !JSON.stringify(pv).includes('"drunk"'), '玩家视图不得出现中毒/醉酒');
  }
  ok('HTTP：开始游戏 → 全部玩家拿到自己的角色，且视图不泄露身份');
  assert(tb.minPlayers <= 5, '暗流涌动应支持 5 人局');

  // 玩家端等待页板子接口
  const scr = await api('/api/scripts/trouble_brewing');
  assert(scr.script && Object.keys(scr.script.characters).length >= 20, '玩家等待页可获取本局板子角色能力');
  ok('HTTP：等待页可查看本局板子全部角色能力');

  console.log(`\n手机端新流程与计时测试通过：${passed} 项`);
})().catch(e => { console.error('\n测试失败：' + e.message + '\n' + (e.stack || '')); process.exit(1); });
