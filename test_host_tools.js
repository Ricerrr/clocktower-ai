'use strict';
// 说书人工具箱测试：移除玩家（等待期 / 对局中）、玩家自助开 AI 主持房间
// 覆盖「状态异常生成或消失」与「玩家端开房后说书人操作全部交给 AI」两条主线
const assert = require('assert');
const E = require('./engine');

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('  ✓ ' + name); };

// 造一个已开局的房间（指定角色），用于验证对局中的移除
function startedGame(roles, scriptId = 'trouble_brewing') {
  const players = roles.map((r, i) => ({ id: 'P' + (i + 1), name: 'P' + (i + 1), profile: { level: 'veteran', strengths: [], prefersEvil: false } }));
  const g = E.createGame({ scriptId, players });
  g.players.slice().sort((a, b) => a.seat - b.seat).forEach((p, i) => {
    p.roleId = roles[i];
    p.statuses = []; p.alive = true; p.poisoned = false; p.drunk = false; p.displayedRoleId = null;
    p.protected = false; p.ghostVote = true; p.abilityUsed = false; p.masterId = null; p.promotedFrom = null;
  });
  g.phase = 'night'; g.day = 1; g.winner = null; g.winnerReason = '';
  g.night = { stepIndex: 0, steps: [], awaiting: null, events: [], killedTonight: [], executedToday: null };
  g.dayState = { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, freeEndsAt: null, speeches: [],
    nominations: [], currentNomination: null, executed: null, executedDied: null, usedSlayer: false, publicActions: [],
    onBlock: null, tieFloor: null };
  g.messages.public.length = 0;
  g.messages.private = {};
  g.messages.evil.length = 0;
  E.recomputeDerived(g);
  return g;
}
const atSeat = (g, seat) => g.players.find(p => p.seat === seat);

// ---------------------------------------------------------------- 等待期移除
t('等待期移除玩家：座位释放、令牌作废、可以重新入座', () => {
  const g = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 6 });
  const a = E.joinRoom(g, { name: '甲', pin: '1111' });
  const b = E.joinRoom(g, { name: '乙', pin: '2222' });
  assert.strictEqual(g.players.length, 2);
  const oldToken = a.token;

  const r = E.removePlayer(g, a.player.id);
  assert.strictEqual(r.phase, 'waiting');
  assert.strictEqual(r.removed.name, '甲');
  assert.strictEqual(g.players.length, 1, '移除后玩家表只剩 1 人');
  assert.strictEqual(g.players.find(p => p.id === b.player.id).seat, 2, '乙的座位不受影响');
  assert(!g.playerTokens[a.player.id], '被移除玩家的令牌应作废');
  assert(!E.resolvePlayer(g, oldToken), '旧令牌不得再解析出玩家');

  // 重新入座：同名同密码可以再次进入，且拿到新令牌
  const again = E.joinRoom(g, { name: '甲', pin: '1111' });
  assert.strictEqual(again.existed, false, '被移除后应作为新玩家入座');
  assert.notStrictEqual(again.token, oldToken, '重新入座应换发新令牌');
  assert.strictEqual(g.players.length, 2);
});

t('等待期移除玩家后不留空座位缺口（开局时仍归一化为 1..n）', () => {
  const g = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 8 });
  const ids = [];
  for (let i = 0; i < 7; i++) ids.push(E.joinRoom(g, { name: 'P' + i, pin: String(1000 + i) }).player.id);
  E.removePlayer(g, ids[1]);               // 移掉 2 号
  E.removePlayer(g, ids[2]);               // 再移掉 3 号
  assert.strictEqual(g.players.length, 5);
  assert.deepStrictEqual(g.players.map(p => p.seat), [1, 4, 5, 6, 7], '等待期座位号保持原样（开局时才会归一化）');
  E.startGame(g);
  assert.deepStrictEqual(g.players.map(p => p.seat), [1, 2, 3, 4, 5], '开局归一化后座号连续');
});

// ---------------------------------------------------------------- 对局中移除
t('对局中移除玩家：座位释放、座号自动前移、令牌作废', () => {
  const g = startedGame(['imp', 'poisoner', 'chef', 'empath', 'washerwoman', 'monk']);
  const victim = g.players.find(p => p.seat === 3);   // 坐 3 号的那位
  const victimId = victim.id;

  const r = E.removePlayer(g, victimId);
  assert.strictEqual(r.phase, 'night');
  assert.strictEqual(r.removed.id, victimId);
  assert.strictEqual(g.players.length, 5, '玩家表少一人');
  assert(!g.playerTokens[victimId], '令牌作废');
  assert.deepStrictEqual(g.players.map(p => p.seat), [1, 2, 3, 4, 5], '其余玩家座号自动前移，保持连续');
  assert.strictEqual(r.seatChanges.length, 3, '座号变更应有 3 人（原 4/5/6 号前移）');
  // 令牌表不能残留已移除玩家
  assert(!Object.keys(g.playerTokens).includes(victimId));
  // 派生字段已按新座次重算
  assert.strictEqual(g.derived.total, 5);
});

t('对局中移除玩家会结算其持续效果（毒/守护不再生效）', () => {
  const g = startedGame(['imp', 'poisoner', 'chef', 'empath', 'washerwoman', 'monk']);
  const poisoner = atSeat(g, 2);
  const victim = atSeat(g, 3);
  const monk = atSeat(g, 6);
  const victimId = victim.id;
  // 投毒者给 3 号下毒
  E.addStatus(g, victim, 'poisoned', { sourceId: poisoner.id });
  // 僧侣守护 3 号
  E.addStatus(g, victim, 'protected', { sourceId: monk.id });
  assert(victim.poisoned && victim.protected);

  E.removePlayer(g, poisoner.id);
  const v1 = g.players.find(p => p.id === victimId);
  // 投毒者离席 → 其毒立即失效
  assert(!v1.poisoned, '投毒者离席后其毒应失效');
  // 僧侣仍在，守护保留
  assert(v1.protected, '僧侣未离席，守护应保留');

  E.removePlayer(g, monk.id);
  const v2 = g.players.find(p => p.id === victimId);
  assert(!v2.protected, '僧侣离席后守护应结束');
});

t('对局中移除恶魔 → 善良阵营直接胜利', () => {
  const g = startedGame(['imp', 'poisoner', 'chef', 'empath', 'washerwoman', 'monk']);
  const demon = atSeat(g, 1);
  assert.strictEqual(demon.roleId, 'imp', '1 号应为恶魔');
  const r = E.removePlayer(g, demon.id);
  assert.strictEqual(r.removed.wasDemon, true);
  assert.strictEqual(g.winner, 'good', '恶魔离席等同恶魔死亡 → 善良阵营获胜');
  assert(/恶魔/.test(g.winnerReason || ''));
});

t('对局中移除爪牙 → 不影响胜负判定', () => {
  const g = startedGame(['imp', 'poisoner', 'chef', 'empath', 'washerwoman', 'monk']);
  const minion = atSeat(g, 2);
  E.removePlayer(g, minion.id);
  assert.strictEqual(g.winner, null, '移除爪牙不直接决定胜负');
  assert.strictEqual(g.players.length, 5);
});

t('对局中移除正在等待行动的玩家 → 夜序不卡死', () => {
  const g = startedGame(['imp', 'poisoner', 'chef', 'empath', 'washerwoman', 'monk']);
  g.night.steps = [{ step: 'poison', label: '投毒' }];
  g.night.stepIndex = 0;
  const poisoner = atSeat(g, 2);
  g.night.awaiting = { playerId: poisoner.id, stage: 'select', label: '投毒', options: [{ id: atSeat(g, 3).id }], deadline: Date.now() + 20000 };
  E.removePlayer(g, poisoner.id);
  assert.strictEqual(g.night.awaiting, null, '被移除玩家的待行动应被清空，夜序继续');
});

t('对局中移除正在发言的玩家 → 发言队列修正', () => {
  const g = startedGame(['imp', 'poisoner', 'chef', 'empath', 'washerwoman', 'monk']);
  g.phase = 'day';
  g.dayState.mode = 'speech';
  const ids = [1, 2, 3, 4].map(s2 => atSeat(g, s2).id);
  g.dayState.speechOrder = ids.slice();
  g.dayState.speechIndex = 1;
  E.removePlayer(g, ids[1]);
  assert.deepStrictEqual(g.dayState.speechOrder, [ids[0], ids[2], ids[3]], '发言队列应移除该玩家');
  assert(g.dayState.speechIndex <= g.dayState.speechOrder.length - 1, '发言游标不得越界');
});

t('对局已结束时不允许移除玩家', () => {
  const g = startedGame(['imp', 'poisoner', 'chef', 'empath', 'washerwoman', 'monk']);
  g.phase = 'ended'; g.winner = 'good';
  assert.throws(() => E.removePlayer(g, atSeat(g, 2).id), /已结束/, '已结束应拒绝移除');
});

t('移除不存在的玩家会报错', () => {
  const g = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 6 });
  assert.throws(() => E.removePlayer(g, 'P-nope'), /不存在/);
});

// ---------------------------------------------------------------- 座位环（含空位）
t('座位有缺口时，空位两侧的玩家不算邻座（物理座位环）', () => {
  const g = startedGame(['imp', 'poisoner', 'chef', 'empath', 'washerwoman', 'monk']);
  // 手工摆出「3 号空着」的座次：1 2 _ 4 5 6 7
  const sorted = g.players.slice().sort((a, b) => a.seat - b.seat);
  [1, 2, 4, 5, 6, 7].forEach((seat, i) => { sorted[i].seat = seat; });
  // 让 1 号（恶魔）与 4 号（爪牙）便于核对距离
  sorted[0].roleId = 'imp';
  sorted[2].roleId = 'poisoner';
  E.recomputeDerived(g);
  const s2 = g.players.find(p => p.seat === 2);
  const s4 = g.players.find(p => p.seat === 4);
  // 2 号右邻是 3 号（空位）→ 没有右邻座；4 号左邻也是 3 号（空位）
  assert.strictEqual(s2.derived.rightId, null, '2 号右邻是空座位，不应有人');
  assert.strictEqual(s4.derived.leftId, null, '4 号左邻是空座位，不应有人');
  assert.strictEqual(s2.derived.leftId, sorted[0].id, '2 号左邻仍是有人的 1 号');
  assert.strictEqual(s4.derived.rightId, sorted[3].id, '4 号右邻仍是有人的 5 号');
  // 距离按物理座位计算（不被空位压缩）：1 号 ↔ 4 号 相隔 3 座（座位环 1..7）
  const pair = g.derived.evilPairs.find(x => x.aSeat === 1 && x.bSeat === 4);
  assert(pair, '应记录 1 号与 4 号的邪恶距离');
  assert.strictEqual(pair.distance, 3, '物理座位距离应为 3 座');
});

// ---------------------------------------------------------------- 玩家自助开房
t('玩家可自助创建 AI 主持房间：房间带 director、创建者直接入座', () => {
  const Director = require('./autohost');
  const r = Director.create({ seats: 7, humans: 1, fast: true, name: '房主', pin: '1234' });
  const g = E.getGame(r.gameId);
  assert(g, '房间应已创建');
  assert(g.director, '房间应带 AI 主持标记');
  assert.strictEqual(g.director.humans, 1);
  assert.strictEqual(g.director.seats, 7);
  assert.strictEqual(g.settings.reviewMode, 'auto', 'AI 主持房间走自动裁定模式');
  assert.strictEqual(g.players.length, 1, '创建者应已入座');
  assert.strictEqual(g.players[0].name, '房主');
  assert(r.token, '应签发玩家令牌');
  E.closeRoom(g);
});

t('AI 主持房间：真人与机器人混坐，视图带 auto 标记', () => {
  const Director = require('./autohost');
  const r = Director.create({ seats: 6, humans: 2, fast: true, name: '真人A', pin: '1234' });
  const g = E.getGame(r.gameId);
  const b = E.joinRoom(g, { name: '真人B', pin: '5678' });
  assert.strictEqual(g.players.filter(p => !p.isBot).length, 2);
  const view = E.getPlayerView(g, b.player.id);
  assert(view.auto, '玩家视图应带 auto 标记');
  assert.strictEqual(view.auto.humans, 2);
  assert.strictEqual(view.auto.seats, 6);
  E.closeRoom(g);
});

// ---------------------------------------------------------------- 真人等待兜底
t('真人数不足时先等待，不擅自开局', () => {
  const Director = require('./autohost');
  const r = Director.create({ seats: 6, humans: 3, fast: true, name: '房主', pin: '1234' });
  const g = E.getGame(r.gameId);
  Director.step(g, Date.now());
  assert.strictEqual(g.phase, 'waiting', '真人不满时应继续等待');
  assert.strictEqual(g.players.length, 1, '等待期间不补机器人');
  assert(g.director.waitDeadline, '应记录等待截止时间，供玩家端显示倒计时');
  const info = Director.info(g);
  assert(/等待真人 1\/3/.test(info.status), '状态应说明当前真人数：' + info.status);
  assert.strictEqual(info.humansNow, 1);
  E.closeRoom(g);
});

t('真人等待超时后 AI 补位开局，房间不会永久挂起', () => {
  const Director = require('./autohost');
  process.env.AUTO_HUMAN_WAIT_MS = '1000';
  try {
    const r = Director.create({ seats: 6, humans: 3, fast: true, name: '房主', pin: '1234' });
    const g = E.getGame(r.gameId);
    const t0 = Date.now();
    Director.step(g, t0);
    assert.strictEqual(g.phase, 'waiting');
    Director.step(g, t0 + 500);
    assert.strictEqual(g.phase, 'waiting', '还没到截止时间不应开局');
    Director.step(g, t0 + 20000);
    assert.strictEqual(g.phase !== 'waiting', true, '超时后应自动开局，实际 phase=' + g.phase);
    assert.strictEqual(g.players.length, 6, '应补足到 6 人：' + g.players.length);
    assert.strictEqual(g.players.filter(p => !p.isBot).length, 1, '真人仍只有房主 1 人');
    assert(g.players.filter(p => p.isBot).length, '其余应由 AI 机器人补位');
    E.closeRoom(g);
  } finally {
    delete process.env.AUTO_HUMAN_WAIT_MS;
  }
});

// ---------------------------------------------------------------- HTTP 层
// 起一台临时服务，验证新接口的真实 HTTP 行为（权限、参数校验、限流）
(async () => {
  const { spawn } = require('child_process');
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const PORT = 39517;
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-host-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), BOTC_HOST: '127.0.0.1', BOTC_DATA_DIR: path.join(TMP, 'srv'), BOTC_REQUIRE_AUTH: '1', BOTC_ST_PASSWORD: 'testpass123' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d.toString(); });
  child.stderr.on('data', d => { log += d.toString(); });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const cleanup = async () => { try { child.kill(); } catch (e) {} await sleep(300); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {} };
  const BASE = `http://127.0.0.1:${PORT}`;
  let hp = 0;
  const ht = (name, fn) => { fn(); hp++; console.log('  ✓ ' + name); };
  const call = async (p, body, method, headers = {}) => {
    const r = await fetch(BASE + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text();
    let j = {}; try { j = JSON.parse(txt); } catch (e) { j = { error: txt.slice(0, 120) }; }
    return { status: r.status, json: j };
  };
  try {
    let up = false;
    for (let i = 0; i < 60; i++) {
      try { const r = await fetch(BASE + '/api/config'); if (r.ok) { up = true; break; } } catch (e) {}
      await sleep(250);
    }
    assert(up, '临时服务应能启动');

    // 1) 玩家自助开房：不需要说书人密码
    const c = await call('/api/player/rooms', { name: '房主', pin: '1234', seats: 7, humans: 1, fast: true });
    ht('HTTP：玩家无需说书人密码即可自助开房', () => {
      assert.strictEqual(c.status, 200, '玩家开房应成功：' + JSON.stringify(c.json));
      assert(c.json.gameId && c.json.token, '应返回房间号与玩家令牌');
      assert(/AI 主持/.test(c.json.roomName || ''), '房间名应标注 AI 主持：' + c.json.roomName);
    });
    const login = await call('/api/auth/st/login', { password: 'testpass123' });
    assert.strictEqual(login.status, 200, '说书人应能登录');
    const sess = { 'x-st-session': login.json.token };
    const rooms = (await call('/api/rooms', null, 'GET', sess)).json;
    const mine = (rooms.rooms || []).find(x => x.id === c.json.gameId);
    ht('HTTP：AI 主持房间在房间列表中标为 auto', () => {
      assert(mine && mine.auto === true, '房间应被标记为 AI 主持：' + JSON.stringify(mine));
    });

    // 2) 参数校验
    const bad1 = await call('/api/player/rooms', { name: '', pin: '1234' });
    const bad2 = await call('/api/player/rooms', { name: '甲', pin: '12' });
    const bad3 = await call('/api/player/rooms', { name: '甲', pin: '1234', scriptId: 'bad_moon_rising' });
    ht('HTTP：开房参数校验（昵称 / 座位密码 / 板子）', () => {
      assert.strictEqual(bad1.status, 400, '缺昵称应被拒');
      assert.strictEqual(bad2.status, 400, '座位密码位数不对应被拒');
      assert.strictEqual(bad3.status, 400, '非暗流涌动板子应被拒');
    });

    // 3) 移除玩家：带 stKey 可以，不带凭证应被拒（密码保护开启时）
    const room = await call('/api/rooms', { scriptId: 'trouble_brewing', playerCount: 6, roomName: 'HTTP移除' }, 'POST', sess);
    assert.strictEqual(room.status, 200, '登录后应能建房');
    const gid = room.json.gameId, stKey = room.json.stKey;
    const j1 = await call(`/api/games/${gid}/join`, { name: '甲', pin: '1111' });
    const j2 = await call(`/api/games/${gid}/join`, { name: '乙', pin: '2222' });
    assert.strictEqual(j1.status, 200);
    assert.strictEqual(j2.status, 200);
    const noCred = await call(`/api/games/${gid}/st/remove-player`, { playerId: j2.json.playerId });
    ht('HTTP：移除玩家需说书人凭证（stKey 或登录态）', () => {
      assert.strictEqual(noCred.status, 401, '无凭证应被拒：' + noCred.status);
    });
    const viaKey = await call(`/api/games/${gid}/st/remove-player`, { playerId: j1.json.playerId, stKey });
    const stv = await call(`/api/games/${gid}/st?key=${stKey}`, null, 'GET');
    ht('HTTP：带 stKey 可移除玩家，说书人视图同步更新', () => {
      assert.strictEqual(viaKey.status, 200, '带 stKey 应可移除：' + JSON.stringify(viaKey.json));
      assert.strictEqual(viaKey.json.result.removed.name, '甲');
      assert.strictEqual(stv.json.view.grimoire.length, 1, '移除后只剩 1 人');
    });
    // 登录态也能移除
    const j3 = await call(`/api/games/${gid}/join`, { name: '丙', pin: '3333' });
    const viaSess = await call(`/api/games/${gid}/st/remove-player`, { playerId: j3.json.playerId }, 'POST', sess);
    ht('HTTP：带说书人登录态同样可移除玩家', () => {
      assert.strictEqual(viaSess.status, 200, '带登录态应可移除');
    });
  } catch (e) {
    console.error('HTTP 测试失败：', e.message);
    await cleanup();
    process.exit(1);
  }
  await cleanup();
  console.log(`\n说书人工具箱测试全部通过：${passed + hp} 项（引擎 ${passed} + HTTP ${hp}）`);
})();
