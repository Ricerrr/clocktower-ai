'use strict';
// 账号与权限测试：说书人密码登录、玩家座位账号（名字+数字密码）、令牌严格隔离、机器人添加与视角
// 注意：说书人密码保护默认关闭；本测试会自己启动一台 BOTC_REQUIRE_AUTH=1 的独立服务（随机端口 + 独立数据目录）来验证密码保护
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'botc-auth-'));
process.env.BOTC_DATA_DIR = TMP;
const E = require('./engine');

const assert = (c, m) => { if (!c) throw new Error('断言失败: ' + m); };
let passed = 0;
const ok = m => { passed++; console.log('  ✓ ' + m); };
function expectThrow(fn, re, msg) {
  let err = '';
  try { fn(); } catch (e) { err = e.message; }
  assert(re.test(err), `${msg}（实际错误：${err || '无'}）`);
}

// ---------- 引擎：玩家座位账号（名字 + 数字密码） ----------
{
  const g = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 5, roomName: '账号测试房' });
  expectThrow(() => E.joinRoom(g, { name: '阿岚' }), /4-8 位数字密码/, '不设置密码不能入座');
  expectThrow(() => E.joinRoom(g, { name: '阿岚', pin: '12' }), /4-8 位数字密码/, '密码不足 4 位应拒绝');
  expectThrow(() => E.joinRoom(g, { name: '阿岚', pin: 'abcd' }), /4-8 位数字密码/, '密码必须为数字');

  const a = E.joinRoom(g, { name: '阿岚', pin: '1234' });
  const b = E.joinRoom(g, { name: '小满', pin: '5678' });
  assert(a.seat === 1 && b.seat === 2 && a.token !== b.token, '首次加入按顺序落座并发放独立令牌');
  ok('joinRoom：首次加入需设置 4-8 位数字密码，按空位落座、独立令牌');

  expectThrow(() => E.joinRoom(g, { name: '阿岚', pin: '9999' }), /密码不正确/, '同名但密码错误不能进入他人座位');
  expectThrow(() => E.joinRoom(g, { name: '阿岚', pin: '1' }), /4-8 位数字密码/, '登录也需完整数字密码');
  ok('账号识别：同名不同密码不能进入别人的座位');

  const a2 = E.joinRoom(g, { name: '阿岚', pin: '1234' });
  assert(a2.existed && a2.relogin && a2.player.id === a.player.id && a2.seat === 1, '名字+密码正确应回到原座位');
  assert(a2.token !== a.token && g.playerTokens[a.player.id] === a2.token, '重新登录应换发新令牌，旧令牌作废');
  ok('账号登录：名字+密码正确回到原座位，旧令牌立即作废');

  // 视图与持久化视图不得包含密码哈希
  const sv = E.getStorytellerView(g), pv = E.getPlayerView(g, a.player.id);
  assert(!JSON.stringify(sv).includes('pinHash') && !JSON.stringify(pv).includes('pinHash'), '说书人/玩家视图都不得下发密码哈希');
  assert(sv.grimoire.every(p => p.isBot === false), '真人玩家 isBot 应为 false');
  ok('视图隔离：任何视图都不含密码哈希');
}

// ---------- 引擎：测试机器人与视角 ----------
{
  const g = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 5, roomName: '机器人测试房' });
  E.joinRoom(g, { name: '真人甲', pin: '1234' });
  E.joinRoom(g, { name: '真人乙', pin: '5678' });
  const b1 = E.addBot(g), b2 = E.addBot(g);
  assert(b1.player.isBot === true && b1.player.name === '机器人1' && b1.seat === 3 && b1.token, 'addBot 应占空位并发放独立令牌');
  assert(b2.player.name === '机器人2' && b2.player.remark === '测试机器人', '机器人自动编号并标记备注');
  const svw = E.getStorytellerView(g);
  assert(svw.grimoire.filter(p => p.isBot).length === 2, '说书人视图应标记机器人');
  const bv = E.getPlayerView(g, b1.player.id);
  assert(bv.phase === 'waiting' && bv.me.role === null && !JSON.stringify(bv).includes('"roleId"'), '等待期机器人视角与真人隔离一致（无角色）');
  expectThrow(() => E.joinRoom(g, { name: '机器人1', pin: '1234' }), /昵称已被占用/, '玩家不能冒充机器人昵称登录');
  E.removeWaitingPlayer(g, b2.player.id);
  assert(!g.players.some(p => p.id === b2.player.id), '等待期可移除机器人');
  const b3 = E.addBot(g);
  assert(b3.player.name === '机器人2' && b3.seat === 4, '移除后新增机器人补空位并复用可用编号');
  const b4 = E.addBot(g);
  expectThrow(() => E.addBot(g), /房间已满/, '机器人也受房间容量限制');
  ok('addBot：等待期占座、独立令牌、固定备注、可移除、容量限制');

  E.startGame(g);
  const bv2 = E.getPlayerView(g, b1.player.id);
  assert(bv2.me.role && bv2.me.role.name && bv2.me.role.ability, '开局后每个机器人拿到自己的角色与能力');
  assert(!JSON.stringify(bv2).includes('"roleId"') && !JSON.stringify(bv2).includes('pinHash'), '机器人视角同样不泄露身份字段');
  const sv2 = E.getStorytellerView(g);
  assert(sv2.grimoire.filter(p => p.isBot).length === 3 && sv2.grimoire.every(p => p.roleId), '说书人可见机器人的座位与角色');
  expectThrow(() => E.addBot(g), /仅在等待开局前/, '开局后不能再加机器人');
  for (const p of g.players.filter(x => x.isBot)) {
    const v = E.getPlayerView(g, p.id);
    assert(Object.keys(v).every(k => k !== 'assignmentReport' && k !== 'pinHash'), '机器人视角同样不含配角报告/密码');
    assert(!JSON.stringify(v).includes('"poisoned"') && !JSON.stringify(v).includes('"drunk"'), '机器人视角不暴露中毒/醉酒');
  }
  ok('机器人视角：与真人玩家走同一套信息隔离视图，开局拿到自己的角色');
}

// ---------- HTTP：登录 / 房间 / 机器人 / 账号隔离 ----------
// 启动一台启用说书人密码保护的独立服务（默认服务免密，这里显式 BOTC_REQUIRE_AUTH=1 验证密码保护逻辑）
const SRV_DIR = path.join(TMP, 'srv');
const PORT = 3700 + Math.floor(Math.random() * 250);
const BASE = process.env.BOTC_BASE || `http://127.0.0.1:${PORT}`;
let child = null;
if (!process.env.BOTC_BASE) {
  child = spawn(process.execPath, ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), BOTC_HOST: '127.0.0.1', BOTC_REQUIRE_AUTH: '1', BOTC_DATA_DIR: SRV_DIR },
    stdio: 'ignore'
  });
}
let SESSION = '';
async function api(path, body, method, extraHeaders) {
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  if (extraHeaders) Object.assign(headers, extraHeaders);
  else if (SESSION) headers['x-st-session'] = SESSION;
  const r = await fetch(BASE + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) {
    const e = new Error(`${path} -> HTTP ${r.status}: ${j.error || JSON.stringify(j)}`);
    e.status = r.status; e.code = j.code || '';
    throw e;
  }
  return j;
}
const raw = (path, opts) => fetch(/^https?:/.test(path) ? path : BASE + path, opts);

(async () => {
  try {
  let up = false;
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/config'); if (r.ok) { up = true; break; } } catch (e) {}
    await sleep(100);
  }
  assert(up, '启用密码保护的测试服务应在 8 秒内启动');
  const OLD_PW = JSON.parse(fs.readFileSync(path.join(SRV_DIR, 'auth.json'), 'utf8')).password;
  // 1) 说书人密码
  const cfg = await api('/api/config');
  assert(cfg.stPasswordProtected === true, '配置应声明说书人密码保护');
  assert(!JSON.stringify(cfg).includes('password'), '/api/config 不得泄露密码');
  await (async () => {
    try { SESSION = ''; await api('/api/rooms', { scriptId: 'trouble_brewing', playerCount: 5 }); assert(false, '无会话创建房间应失败'); }
    catch (e) { assert(e.status === 401 && e.code === 'ST_AUTH', '未登录创建房间应返回 401 ST_AUTH'); }
    try { await api('/api/games', { scriptId: 'trouble_brewing', players: [{ name: 'a' }] }); assert(false, '无会话创建旧版房间应失败'); }
    catch (e) { assert(e.status === 401 && e.code === 'ST_AUTH', '未登录创建旧版房间也应 401'); }
    try { await api('/api/auth/st/login', { password: 'definitely-wrong' }); assert(false, '错误密码应失败'); }
    catch (e) { assert(/密码不正确/.test(e.message), '错误密码提示不正确'); }
  })();
  ok('说书人密码：未登录不能创建房间，错误密码被拒绝');

  SESSION = (await api('/api/auth/st/login', { password: OLD_PW })).token;
  assert((await api('/api/auth/st/session')).valid === true, '登录后会话有效');
  ok('说书人登录：正确密码换会话令牌，会话校验通过');

  // 2) 等待房间 + 机器人
  const created = await api('/api/rooms', { scriptId: 'trouble_brewing', playerCount: 5, roomName: 'HTTP权限测试' });
  const gid = created.gameId, stKey = created.stKey;
  const bots = [];
  for (let i = 0; i < 5; i++) {
    const r = await api(`/api/games/${gid}/bots`, { stKey });
    bots.push(r.bot);
  }
  assert(bots.map(b => b.seat).join(',') === '1,2,3,4,5', '机器人应依次坐满 1-5 号位');
  try { await api(`/api/games/${gid}/bots`, { stKey }); assert(false, '满员后加机器人应失败'); }
  catch (e) { assert(/房间已满/.test(e.message), '满员加机器人应提示房间已满'); }
  const stv = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;
  assert(stv.grimoire.every(p => p.isBot) && !JSON.stringify(stv).includes('pinHash'), '说书人视图标记机器人且不含密码哈希');
  const botA = bots[0], botB = bots[1];
  const bvA = (await api(`/api/games/${gid}/player/${botA.id}?token=${encodeURIComponent(botA.token)}`)).view;
  assert(bvA.phase === 'waiting' && bvA.me.role === null && !JSON.stringify(bvA).includes('"roleId"'), '机器人等待期视角无角色');
  ok('HTTP：测试台添加机器人（占位 1-5）、满员拒绝、说书人视图与机器人视角');

  // 3) 玩家端严格令牌隔离
  const noTok = await raw(`${BASE}/api/games/${gid}/player/${botA.id}`);
  assert(noTok.status === 403, '不带令牌查看玩家视图应 403');
  const otherTok = await raw(`${BASE}/api/games/${gid}/player/${botA.id}?token=${encodeURIComponent(botB.token)}`);
  assert(otherTok.status === 403, '用别人的令牌查看该玩家视图应 403');
  const noStream = await raw(`${BASE}/api/games/${gid}/stream?role=player&playerId=${botA.id}`);
  assert(noStream.status === 403, '不带令牌订阅玩家 SSE 应 403');
  try { await api(`/api/games/${gid}/resolve?seat=1`); assert(false, '按座位号解析令牌应失败'); }
  catch (e) { assert(/缺少玩家令牌/.test(e.message), 'resolve 不再允许按座位号取令牌'); }
  const resolved = await api(`/api/games/${gid}/resolve?token=${encodeURIComponent(botA.token)}`);
  assert(resolved.playerId === botA.id && resolved.seat === 1, '凭自己的令牌可解析自己');
  try {
    await api(`/api/games/${gid}/chat`, { playerId: botB.id, token: botA.token, text: '我冒充别人', targetId: 'all' });
    assert(false, '用 A 的令牌操作 B 的座位应失败');
  } catch (e) { assert(/身份不匹配|不能操作他人/.test(e.message), '跨座位操作应被拒绝'); }
  const chatNoTok = await raw(`${BASE}/api/games/${gid}/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ playerId: botA.id, text: '无令牌', targetId: 'all' }) });
  assert(chatNoTok.status === 401 || chatNoTok.status === 403, '无令牌玩家操作应被拒绝');
  ok('玩家端隔离：无令牌/他人令牌均不能查看、订阅或在他人座位操作');

  // 4) 先分配角色、说书人确认后再开始，机器人视角可见自己的角色
  await api(`/api/games/${gid}/deal`, { stKey });
  await api(`/api/games/${gid}/start`, { stKey });
  const bvA2 = (await api(`/api/games/${gid}/player/${botA.id}?token=${encodeURIComponent(botA.token)}`)).view;
  assert(bvA2.me.role && bvA2.me.role.name && bvA2.phase === 'night', '开始后机器人拿到自己的角色');
  assert(!JSON.stringify(bvA2).includes('"roleId"') && !JSON.stringify(bvA2).includes('"assignmentReport"'), '开始后玩家视角仍不泄露身份字段');
  const bvB2 = (await api(`/api/games/${gid}/player/${botB.id}?token=${encodeURIComponent(botB.token)}`)).view;
  assert(bvA2.me.role.name !== undefined && bvB2.me.role.name !== undefined, '每个机器人各自可读自己的视角');
  ok('HTTP：开始游戏 → 每个机器人可读取自己的实时视角（角色可见、他人身份不可见）');

  // 5) 真人玩家：名字 + 数字密码账号
  const room2 = await api('/api/rooms', { scriptId: 'trouble_brewing', playerCount: 5, roomName: '账号流程测试' });
  const gid2 = room2.gameId;
  try { await api(`/api/games/${gid2}/join`, { name: '阿岚' }); assert(false, '不设密码加入应失败'); }
  catch (e) { assert(/4-8 位数字密码/.test(e.message), '加入必须设置数字密码'); }
  const j1 = await api(`/api/games/${gid2}/join`, { name: '阿岚', pin: '1234' });
  assert(j1.seat === 1 && j1.token, '设置名字+密码后入座');
  try { await api(`/api/games/${gid2}/join`, { name: '阿岚', pin: '0000' }); assert(false, '同名密码错误应失败'); }
  catch (e) { assert(/密码不正确/.test(e.message), '同名但密码错误应拒绝（玩家间不能互进）'); }
  const j2 = await api(`/api/games/${gid2}/join`, { name: '阿岚', pin: '1234' });
  assert(j2.playerId === j1.playerId && j2.relogin === true && j2.token !== j1.token, '名字+密码正确重新登录同一座位并换发新令牌');
  const oldView = await raw(`${BASE}/api/games/${gid2}/player/${j1.playerId}?token=${encodeURIComponent(j1.token)}`);
  assert(oldView.status === 403, '重新登录后旧设备令牌立即失效');
  const newView = await api(`/api/games/${gid2}/player/${j2.playerId}?token=${encodeURIComponent(j2.token)}`);
  assert(newView.view.me.seat === 1 && newView.view.me.name === '阿岚', '新令牌可正常进入自己的视角');
  ok('真人玩家账号：名字+数字密码入座/登录，密码错误不能互进，重登后旧令牌作废');

  // 6) 测试网页
  const html = await (await raw(`${BASE}/test.html`)).text();
  assert(html.includes('id="tLogin"') && html.includes('id="tAddBot"') && html.includes('id="tBots"') && html.includes('id="tOpenST"') && html.includes('target="_blank"') && html.includes('test.js'), '测试台页面应包含登录、添加机器人、玩家入口列表与打开说书人端链接');
  const testJs = await (await raw(`${BASE}/test.js`)).text();
  assert(testJs.includes('st.html?room=') && testJs.includes('player.html?room=') && !testJs.includes('iframe'), '测试台应通过链接跳转到真实端页面，而不是同屏内嵌 iframe 反复刷新');
  for (const p of ['/test.js', '/test.css']) {
    const r = await raw(BASE + p);
    assert(r.ok, `测试台资源 ${p} 应可访问`);
  }
  ok('测试台页面 /test.html 与脚本样式可访问，含登录、添加机器人、入口列表与跳转链接');

  // 7) 修改说书人密码（改完再改回，避免影响其他测试）
  try { await api('/api/auth/st/password', { oldPassword: 'wrong-old', newPassword: 'newpass123' }); assert(false, '原密码错误应失败'); }
  catch (e) { assert(/原密码不正确/.test(e.message), '改密需校验原密码'); }
  const NEW_PW = 'newpass' + Date.now().toString(36).slice(-4);
  await api('/api/auth/st/password', { oldPassword: OLD_PW, newPassword: NEW_PW });
  assert((await raw(`${BASE}/api/auth/st/session`, { headers: { 'x-st-session': SESSION } }).then(r => r.json())).valid === false, '改密后旧会话应立即失效');
  try { await api('/api/auth/st/login', { password: OLD_PW }); assert(false, '旧密码登录应失败'); }
  catch (e) { assert(/密码不正确/.test(e.message), '旧密码不能再登录'); }
  SESSION = (await api('/api/auth/st/login', { password: NEW_PW })).token;
  await api('/api/auth/st/password', { oldPassword: NEW_PW, newPassword: OLD_PW });
  SESSION = (await api('/api/auth/st/login', { password: OLD_PW })).token;
  ok('HTTP：修改说书人密码（校验原密码、旧会话失效、新密码生效、已恢复原密码）');

  // 8) 一键开关说书人密码保护（页面可切换，持久化在 data/auth.json）
  //    注意：本测试服务以 BOTC_REQUIRE_AUTH=1 启动，环境变量优先级高于页面开关，
  //    因此这里验证接口在「已启用」状态下可用、且返回当前密码；免密切换由下一段独立服务覆盖。
  const cfgOn = await raw(`${BASE}/api/config`).then(r => r.json());
  assert(cfgOn.authRequired === true, '环境变量 BOTC_REQUIRE_AUTH=1 时应保持密码保护开启');
  const sw = await api('/api/auth/st/require-auth', { required: true });
  assert(sw.ok && sw.authRequired === true && typeof sw.password === 'string' && sw.password.length > 0,
    '开启密码保护时应返回当前说书人密码');
  ok('HTTP：/api/auth/st/require-auth 可读取并维持密码保护状态（返回当前密码）');

  // 9) 免密默认服务上验证开关的两个方向（另起一台「免密」服务）
  {
    const FREE_DIR = path.join(TMP, 'free');
    const FREE_PORT = PORT + 1 + Math.floor(Math.random() * 100);
    const freeChild = spawn(process.execPath, ['server.js'], {
      cwd: __dirname,
      env: { ...process.env, PORT: String(FREE_PORT), BOTC_HOST: '127.0.0.1', BOTC_DATA_DIR: FREE_DIR },
      stdio: 'ignore',
    });
    const freeBase = `http://127.0.0.1:${FREE_PORT}`;
    let freeSession = '';
    const freeApi = async (p, body, method) => {
      const headers = body ? { 'Content-Type': 'application/json' } : {};
      if (freeSession) headers['x-st-session'] = freeSession;
      const r = await fetch(freeBase + p, {
        method: method || (body ? 'POST' : 'GET'),
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) throw new Error(`${p} -> ${r.status}: ${j.error || ''}`);
      return j;
    };
    try {
      let up = false;
      for (let i = 0; i < 60 && !up; i++) {
        await sleep(150);
        try { await freeApi('/api/config', null, 'GET'); up = true; } catch (e) {}
      }
      assert(up, '免密服务应能启动');

      const c0 = await freeApi('/api/config', null, 'GET');
      assert(c0.authRequired === false, '默认应为免密：authRequired=false');
      const r0 = await freeApi('/api/rooms', { scriptId: 'trouble_brewing', playerCount: 5, roomName: '免密开关测试' });
      assert(r0.ok && r0.gameId, '免密模式下应能免登录创建房间');

      const on = await freeApi('/api/auth/st/require-auth', { required: true });
      assert(on.authRequired === true && typeof on.password === 'string' && on.password.length > 0, '开启后应返回当前密码');
      assert(typeof on.session === 'string' && on.session.length > 0, '开启时应顺带签发会话，避免把用户挡在门外');
      freeSession = on.session;
      const c1 = await freeApi('/api/config', null, 'GET');
      assert(c1.authRequired === true, '开启后 /api/config 应报告需要密码');
      let denied = false;
      try {
        const r = await fetch(freeBase + '/api/rooms');
        const j2 = await r.json().catch(() => ({}));
        denied = r.status === 401 || j2.code === 'ST_AUTH';
      } catch (e) { denied = true; }
      assert(denied, '开启后未登录访问受保护接口应被拒绝');
      ok('免密开关：默认免密 → 开启后未登录访问被拒（并返回当前密码与新会话）');

      const off = await freeApi('/api/auth/st/require-auth', { required: false });
      assert(off.authRequired === false, '关闭后应立即免密');
      const c2 = await freeApi('/api/config', null, 'GET');
      assert(c2.authRequired === false, '关闭后 /api/config 应报告免密');
      const r2 = await freeApi('/api/rooms', null, 'GET');
      assert(r2.ok && Array.isArray(r2.rooms), '关闭后应能免登录读取房间列表');
      ok('免密开关：关闭后立即恢复免密访问');

      const saved = JSON.parse(fs.readFileSync(path.join(FREE_DIR, 'auth.json'), 'utf8'));
      assert(saved.requireAuth === false, '开关状态应持久化在 data/auth.json 的 requireAuth 字段');
      ok('免密开关：状态持久化在 data/auth.json');
    } finally {
      try { freeChild.kill(); } catch (e) {}
    }
  }

  console.log(`\n账号与权限测试全部通过：${passed} 项`);
  } finally {
    if (child) { try { child.kill(); } catch (e) {} }
    await sleep(300);
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(e => { console.error('\n测试失败：' + e.message + '\n' + (e.stack || '')); process.exit(1); });
