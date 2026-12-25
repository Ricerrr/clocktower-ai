'use strict';
// 实时联机与房间生命周期测试：
// 1) 角色分配随机化（不固定几个人、尽量不连续同角色）
// 2) 本局总流程时间线 gameTimeline
// 3) 一键关闭房间 closeRoom / POST /api/games/:id/close
// 4) WebSocket 一发多广播：14 玩家 + 说书人 = 15 条连接同时在线，一次操作全员收到各自视图、视图互相隔离
// 5) 错误日志接口 /api/logs 与前端报错上报 /api/client-error
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_DATA = path.join(os.tmpdir(), 'botc-test-realtime-' + Date.now());
fs.mkdirSync(TMP_DATA, { recursive: true });
process.env.BOTC_DATA_DIR = TMP_DATA;

const E = require('./engine');

const assert = (c, m) => { if (!c) throw new Error('断言失败: ' + m); };
let passed = 0;
const ok = m => { passed++; console.log('  ✓ ' + m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 引擎：角色随机化 ----------
{
  const combos = new Set();
  let repeats = 0, total = 0, lastRoles = {};
  for (let round = 0; round < 12; round++) {
    const g = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 7, roomName: '随机测试' });
    for (let i = 0; i < 7; i++) E.addBot(g);
    E.startGame(g);
    const set = g.players.map(p => p.roleId).sort().join(',');
    combos.add(set);
    for (const p of g.players) {
      if (lastRoles[p.id] === p.roleId) repeats++;
      total++;
    }
    lastRoles = {};
    for (const p of g.players) lastRoles[p.id] = p.roleId;
    E.closeRoom(g);
  }
  assert(combos.size >= 10, `12 局应有足够多的不同角色组合（实际 ${combos.size} 种）`);
  ok(`角色随机组合：12 局出现 ${combos.size} 种不同组合`);
  assert(repeats <= 4, `连续同角色次数应受控制（实际 ${repeats}/${total}）`);
  ok(`避免固定角色：连续同角色 ${repeats}/${total} 次`);
}

// ---------- 引擎：玩家 id 唯一性与角色完整性（同一毫秒连续加入多个机器人） ----------
{
  let badIds = 0, badRoles = 0, badReason = '';
  for (let r = 0; r < 40; r++) {
    const g = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 7, roomName: '唯一性测试' });
    for (let i = 0; i < 7; i++) E.addBot(g);
    if (new Set(g.players.map(p => p.id)).size !== 7) badIds++;
    E.startGame(g);
    const roles = g.players.map(p => p.roleId);
    const hasDemon = roles.some(id => g.script.characters[id]?.type === 'demon');
    const hasMinion = roles.some(id => g.script.characters[id]?.type === 'minion');
    if (new Set(roles).size !== roles.length || !hasDemon || !hasMinion) {
      badRoles++;
      if (!badReason) badReason = `roles=${roles.join(',')} demon=${hasDemon} minion=${hasMinion}`;
    }
    E.closeRoom(g);
  }
  assert(badIds === 0, `连续加入玩家 id 不应重复（${badIds}/40 局重复）`);
  assert(badRoles === 0, `开局角色不应重复或缺失恶魔/爪牙（${badRoles}/40 局异常：${badReason}）`);
  ok('角色完整性：同一毫秒连续加入不撞 id，40 局均无重复角色且恶魔/爪牙齐备');
}

// ---------- 引擎：本局总流程时间线 ----------
{
  const g = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 7, roomName: '流程测试' });
  for (let i = 0; i < 7; i++) E.addBot(g);
  E.startGame(g);
  E.nightAutoRun(g);
  let guard = 0;
  while (g.phase === 'night' && guard++ < 300) {
    if (g.night.awaiting) {
      try { E.skipNightAction(g, g.night.awaiting.playerId); } catch (e) {}
      E.nightAutoRun(g);
      continue;
    }
    if (g.night.stepIndex >= g.night.steps.length) { E.finishNight(g); break; }
    E.executeNightStep(g);
    E.nightAutoRun(g);
  }
  assert(g.phase === 'day', '夜晚应能顺利推进到白天');
  const tl = E.gameTimeline(g);
  assert(Array.isArray(tl.groups) && tl.groups.length >= 1, '时间线应有分组');
  assert(tl.groups.some(x => x.phase === 'night' && x.day === 1), '应包含第 1 夜分组');
  assert(tl.groups.some(x => x.phase === 'day' && x.day === 1), '应包含第 1 天分组');
  assert(tl.groups[0].items.every(x => typeof x.line === 'string' && x.line.length > 0), '每条流程都有可读文本');
  assert(tl.total >= 2, '总条数应统计全部记录');
  const stv = E.getStorytellerView(g);
  assert(stv.timeline && stv.timeline.groups.length >= 1, '说书人视图应带时间线');
  // 等待期时间线为空
  const w = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 5, roomName: '等待测试' });
  assert(E.getStorytellerView(w).timeline.groups.length === 0, '等待房间时间线为空');
  ok('本局总流程：按第 X 夜 / 第 X 天分组，说书人视图可见');

  // 一键关闭房间：内存移除
  const id = g.id;
  E.closeRoom(g);
  assert(E.getGame(id) === undefined, '关闭后房间应从引擎移除');
  ok('closeRoom：房间立即从内存移除，房间号失效');

  // 落盘不包含整份剧本副本
  E.persistNow();
  const raw = JSON.parse(fs.readFileSync(path.join(TMP_DATA, 'games.json'), 'utf8'));
  const list = Object.values(raw);
  assert(list.every(x => !x.script), '存档中不应包含整份剧本副本');
  ok('存档裁剪：落盘去掉剧本副本，文件更小');
}

// ---------- 服务端实时能力（子进程起在随机端口） ----------
async function main() {
  const PORT = 3600 + Math.floor(Math.random() * 300);
  const BASE = `http://127.0.0.1:${PORT}`;
  const ST_PASSWORD = 'TestPass-1234';
  const child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), BOTC_HOST: '127.0.0.1', BOTC_DATA_DIR: path.join(TMP_DATA, 'srv'), BOTC_ST_PASSWORD: ST_PASSWORD, BOTC_REQUIRE_AUTH: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let srvLog = '';
  child.stdout.on('data', d => { srvLog += d.toString(); });
  child.stderr.on('data', d => { srvLog += d.toString(); });

  const cleanup = async () => {
    try { child.kill(); } catch (e) {}
    await sleep(350);
    try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch (e) {}
  };

  try {
    // 等待服务就绪
    let up = false;
    for (let i = 0; i < 80; i++) {
      try { const r = await fetch(BASE + '/api/config'); if (r.ok) { up = true; break; } } catch (e) {}
      await sleep(100);
    }
    assert(up, '测试服务应在 8 秒内启动\n' + srvLog);

    async function api(method, p, body, headers = {}) {
      const r = await fetch(BASE + p, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined
      });
      let j = null;
      try { j = await r.json(); } catch (e) {}
      return { status: r.status, body: j };
    }

    // 说书人登录
    const login = await api('POST', '/api/auth/st/login', { password: ST_PASSWORD });
    assert(login.status === 200 && login.body.token, '说书人密码登录应成功');
    const STH = { 'x-st-session': login.body.token };

    // 创建 14 人等待房间
    const room = await api('POST', '/api/rooms', { scriptId: 'trouble_brewing', playerCount: 14, roomName: '14人并发测试' }, STH);
    assert(room.status === 200 && room.body.gameId, '创建 14 人房间失败：' + JSON.stringify(room.body));
    const gid = room.body.gameId, stKey = room.body.stKey;
    let tokens = room.body.view.playerTokens || {};
    for (let i = 0; i < 14; i++) {
      const b = await api('POST', `/api/games/${gid}/bots`, { stKey });
      assert(b.status === 200, '添加机器人失败：' + JSON.stringify(b.body));
      tokens = b.body.tokens || tokens;
    }
    const playerIds = Object.keys(tokens);
    assert(playerIds.length === 14, '应有 14 名玩家（实际 ' + playerIds.length + '）');
    ok('创建 14 人房间并加满 14 个测试机器人');

    // 建 1 条说书人 WS + 14 条玩家 WS
    const clients = [];
    const makeClient = (label, url) => new Promise((resolve, reject) => {
      const sock = new WebSocket(url);
      const c = { label, ws: sock, views: [], closed: 0, error: null };
      const timer = setTimeout(() => reject(new Error(label + ' WS 连接超时\n' + srvLog)), 6000);
      sock.addEventListener('open', () => { clearTimeout(timer); resolve(c); });
      sock.addEventListener('error', e => { c.error = String(e.message || 'ws error'); });
      sock.addEventListener('message', ev => {
        let j = null;
        try { j = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch (e) { return; }
        if (j.type === 'view') c.views.push(j.view);
        else if (j.type === 'closed') c.closed++;
      });
      clients.push(c);
    });
    const stClient = await makeClient('st', `ws://127.0.0.1:${PORT}/ws?role=st&game=${gid}&key=${encodeURIComponent(stKey)}`);
    const playerClients = [];
    for (const pid of playerIds) {
      playerClients.push(await makeClient('p:' + pid, `ws://127.0.0.1:${PORT}/ws?role=player&game=${gid}&playerId=${encodeURIComponent(pid)}&token=${encodeURIComponent(tokens[pid])}`));
    }
    assert(clients.length === 15 && clients.every(c => !c.error), '15 条 WS 连接应全部建立');
    await sleep(300);
    assert(stClient.views.length >= 1, '说书人 WS 应收到初始视图');
    assert(playerClients.every(c => c.views.length >= 1), '每个玩家 WS 都应收到初始视图');
    ok('WebSocket：1 条说书人 + 14 条玩家同时在线，均收到初始视图');

    // 视图隔离：玩家只看到自己的身份，不含说书人密钥 / 他人令牌 / 完整剧本角色分配
    for (const c of playerClients) {
      const v = c.views[c.views.length - 1];
      const pid = c.label.slice(2);
      const text = JSON.stringify(v);
      assert(v.me && v.me.id === pid, '玩家视图 me.id 应为本人');
      assert(!text.includes(stKey), '玩家视图不得包含说书人密钥');
      assert(!text.includes('playerTokens'), '玩家视图不得包含全员令牌表');
      const others = (v.players || []).filter(p => p.id !== pid);
      assert(others.every(p => !('roleId' in p) && !('roleName' in p) && !('alignment' in p)), '玩家视图不得泄露他人角色字段');
      if (!v.me.role) {
        assert(v.evilMembers === null && v.evilChat === null, '等待房间内任何玩家都拿不到邪恶信息');
        continue;
      }
      if (v.me.role.alignment === 'evil') {
        assert(Array.isArray(v.evilMembers) && v.evilMembers.every(m => m.roleName) && v.evilMembers.some(m => m.id === pid),
          '邪恶阵营玩家应能看到队友的真实角色');
      } else {
        assert(v.evilMembers === null && v.evilChat === null, '善良玩家拿不到邪恶成员信息');
      }
    }
    ok('视图隔离：玩家端只含本人与（邪恶阵营时）队友身份，不含密钥/令牌表');

    // 先分配角色（仅说书人可见），确认后才开局 → 一次操作触发全员各收到一份最新视图（一发多）
    await api('POST', `/api/games/${gid}/deal`, { stKey });
    const before = clients.map(c => c.views.length);
    const start = await api('POST', `/api/games/${gid}/start`, { stKey });
    assert(start.status === 200, '开局失败：' + JSON.stringify(start.body));
    await sleep(600);
    assert(stClient.views.length > before[0], '开局后说书人 WS 应收到新视图');
    assert(playerClients.every((c, i) => c.views.length > before[i + 1]), '开局后每个玩家 WS 都应收到新视图（广播而非逐一请求）');
    const stLast = stClient.views[stClient.views.length - 1];
    assert(stLast.grimoire && stLast.grimoire.length === 14, '说书人视图含 14 名玩家');
    assert(stLast.timeline && Array.isArray(stLast.timeline.groups), '说书人视图带本局总流程 timeline');
    ok('一发多广播：开局一次提交，15 条连接各自收到最新视图');
    // 开局后玩家视图：本人角色非空；邪恶阵营可见队友真实角色，善良阵营仍拿不到
    let evilSeen = 0, goodChecked = 0;
    for (const c of playerClients) {
      const v = c.views[c.views.length - 1];
      assert(v.me && v.me.role && v.me.role.name, '开局后玩家应看到自己的角色');
      assert(!JSON.stringify(v).includes(stKey), '开局后的玩家视图同样不得包含说书人密钥');
      if (v.me.role.alignment === 'evil') {
        evilSeen++;
        assert(v.evilMembers && v.evilMembers.length >= 2 && v.evilMembers.every(m => m.roleName), '邪恶玩家应看到队友身份');
        assert(v.evilMembers.some(m => m.id === v.me.id && m.roleName === v.me.role.name), '邪恶玩家的队友列表应包含自己');
      } else {
        goodChecked++;
        assert(v.evilMembers === null && v.evilChat === null, '善良玩家不应拿到邪恶成员/邪恶群聊');
      }
    }
    assert(evilSeen >= 1 && goodChecked >= 1, `测试局应同时包含邪恶与善良玩家（邪恶 ${evilSeen} / 善良 ${goodChecked}）`);
    ok(`角色可见性：${evilSeen} 名邪恶玩家可见队友身份（含自己），${goodChecked} 名善良玩家不可见`);

    // 玩家操作（公屏发言）→ 说书人与其他玩家收到更新，且同一端不重复收到相同内容
    const speaker = playerIds[0];
    const beforeChat = clients.map(c => c.views.length);
    const chat = await api('POST', `/api/games/${gid}/chat`, { token: tokens[speaker], text: '大家好，我是1号' });
    assert(chat.status === 200, '发言失败：' + JSON.stringify(chat.body));
    await sleep(600);
    assert(stClient.views.length > beforeChat[0] && stClient.views[stClient.views.length - 1].publicMessages.some(m => /大家好，我是1号/.test(m.text || '')), '说书人 WS 应收到含发言的新视图');
    const othersGot = playerClients.filter((c, i) => c.views.length > beforeChat[i + 1]).length;
    assert(othersGot >= 13, `其余玩家应收到发言推送（实际 ${othersGot}/14）`);
    ok(`发言广播：${othersGot}/14 位玩家实时收到新视图`);

    // 鉴权：错误密钥 / 错误令牌不能连上
    const badWs = await new Promise(resolve => {
      const s = new WebSocket(`ws://127.0.0.1:${PORT}/ws?role=st&game=${gid}&key=wrong-key`);
      s.addEventListener('open', () => resolve('open'));
      s.addEventListener('error', () => resolve('error'));
      setTimeout(() => resolve('timeout'), 3000);
    });
    assert(badWs !== 'open', '错误密钥不应建立 WS 连接');
    ok('WS 鉴权：错误密钥/令牌握手被拒绝');

    // 前端报错上报 + 日志接口
    const ce = await api('POST', '/api/client-error', { message: '测试前端异常', source: 'test_realtime.js' });
    assert(ce.status === 200 && ce.body.ok, '客户端报错上报应返回 ok');
    const logs = await api('GET', '/api/logs?limit=50', null, STH);
    assert(logs.status === 200 && Array.isArray(logs.body.lines) && Array.isArray(logs.body.entries), '日志接口应返回 lines/entries');
    assert(logs.body.entries.some(e => /测试前端异常/.test(e.message || '')), '错误日志应记录到前端上报的异常');
    const logsNoAuth = await api('GET', '/api/logs');
    assert(logsNoAuth.status === 401, '未登录不能查看日志');
    ok('报错日志：前端异常写入 error.log，说书人可在 /api/logs 查看');

    // 一键关闭房间：所有 WS 收到 closed 并断开，房间接口返回 ROOM_CLOSED
    const close = await api('POST', `/api/games/${gid}/close`, { stKey });
    assert(close.status === 200 && close.body.closed === true, '关闭房间应成功：' + JSON.stringify(close.body));
    await sleep(500);
    assert(clients.every(c => c.closed >= 1), '15 条连接都应收到 closed 推送');
    assert(clients.every(c => c.ws.readyState === WebSocket.CLOSED || c.ws.readyState === WebSocket.CLOSING), '收到 closed 后 WS 应断开');
    const after1 = await api('GET', `/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`);
    assert(after1.status === 404 && after1.body.code === 'ROOM_CLOSED', '关闭后房间接口应返回 404 ROOM_CLOSED');
    const after2 = await api('POST', `/api/games/${gid}/chat`, { token: tokens[speaker], text: '还能说话吗' });
    assert(after2.status === 404 && after2.body.code === 'ROOM_CLOSED', '关闭后玩家操作应返回 404 ROOM_CLOSED');
    const reWs = await new Promise(resolve => {
      const s = new WebSocket(`ws://127.0.0.1:${PORT}/ws?role=player&game=${gid}&playerId=${playerIds[0]}&token=${encodeURIComponent(tokens[playerIds[0]])}`);
      s.addEventListener('open', () => resolve('open'));
      s.addEventListener('error', () => resolve('error'));
      setTimeout(() => resolve('timeout'), 3000);
    });
    assert(reWs !== 'open', '关闭后的房间不应再接受 WS 连接');
    ok('一键关闭房间：全员收到 closed 推送并断开，房间号/旧令牌全部失效');

    // 并发压测：再开一间 14 人房，反复触发 30 次状态变化，确认所有连接持续收到推送且服务端无报错
    const room2 = await api('POST', '/api/rooms', { scriptId: 'trouble_brewing', playerCount: 14, roomName: '压测' }, STH);
    const gid2 = room2.body.gameId, stKey2 = room2.body.stKey;
    let tokens2 = room2.body.view.playerTokens || {};
    for (let i = 0; i < 14; i++) {
      const b = await api('POST', `/api/games/${gid2}/bots`, { stKey: stKey2 });
      tokens2 = b.body.tokens || tokens2;
    }
    const ids2 = Object.keys(tokens2);
    const st2 = await makeClient('st2', `ws://127.0.0.1:${PORT}/ws?role=st&game=${gid2}&key=${encodeURIComponent(stKey2)}`);
    const ps2 = [];
    for (const pid of ids2) {
      ps2.push(await makeClient('p2:' + pid, `ws://127.0.0.1:${PORT}/ws?role=player&game=${gid2}&playerId=${encodeURIComponent(pid)}&token=${encodeURIComponent(tokens2[pid])}`));
    }
    await api('POST', `/api/games/${gid2}/deal`, { stKey: stKey2 });
    await api('POST', `/api/games/${gid2}/start`, { stKey: stKey2 });
    await sleep(200);
    const baseSt2 = st2.views.length;
    const basePs2 = ps2.map(c => c.views.length);
    const t0 = Date.now();
    for (let i = 0; i < 30; i++) {
      const r = await api('POST', `/api/games/${gid2}/chat`, { token: tokens2[ids2[i % ids2.length]], text: `压测消息 ${i}` });
      assert(r.status === 200, '压测发言失败：' + JSON.stringify(r.body));
    }
    const cost = Date.now() - t0;
    await sleep(700);
    assert(st2.views.length > baseSt2, '压测后说书人端应持续收到更新');
    assert(ps2.every((c, i) => c.views.length > basePs2[i]), '压测后每位玩家都应持续收到更新');
    assert(st2.views[st2.views.length - 1].publicMessages.some(m => /压测消息 29/.test(m.text || '')), '最后一次状态应送达说书人端');
    ok(`并发压测：14 人房 30 次连续操作共 ${cost}ms（平均 ${(cost / 30).toFixed(1)}ms/次），全部连接保持同步`);

    const lg2 = await api('GET', '/api/logs?limit=100', null, STH);
    const errs = (lg2.body.entries || []).filter(e => e.kind === 'error' && /wsTick|wsPushGame|stateSig|POST \/api\/games/.test(e.scope || ''));
    assert(errs.length === 0, '实时循环与接口不应产生错误日志：' + JSON.stringify(errs.slice(0, 3)));
    ok('运行期错误日志为空（wsTick / wsPushGame / 接口均无异常）');

    await api('POST', `/api/games/${gid2}/close`, { stKey: stKey2 });
    await sleep(300);
    assert([st2, ...ps2].every(c => c.closed >= 1), '压测房间关闭时所有连接也应收到 closed');
    ok('压测房间关闭广播正常');
  } finally {
    await cleanup();
  }

  console.log(`\n实时联机测试通过（${passed} 项）`);
}

main().catch(e => {
  console.error('\n✗ 测试失败：' + (e && e.stack || e));
  process.exit(1);
});
