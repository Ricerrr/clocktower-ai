'use strict';
// 配角确认流程 / 硬性人数配比 / 分层权限问答 / AI 测试队友 回归测试
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_DATA = path.join(os.tmpdir(), 'botc-test-flow-' + Date.now());
fs.mkdirSync(TMP_DATA, { recursive: true });
process.env.BOTC_DATA_DIR = TMP_DATA;

const E = require('./engine');
const assert = (c, m) => { if (!c) throw new Error('断言失败: ' + m); };
let passed = 0;
const ok = m => { passed++; console.log('  ✓ ' + m); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- 1) 硬性人数配比：所有剧本、所有支持人数严格符合 setup ----------
{
  let checked = 0;
  for (const s of E.listScripts()) {
    const sc = E.getScript(s.id);
    if (!sc.setup) continue;
    for (const [n, expected] of Object.entries(sc.setup)) {
      const players = Array.from({ length: Number(n) }, (_, i) => ({ id: 'P' + (i + 1), name: 'P' + (i + 1), seat: i + 1, profile: {} }));
      for (let k = 0; k < 4; k++) {
        const r = E.assignRoles(players, sc, {});
        const cnt = { townsfolk: 0, outsider: 0, minion: 0, demon: 0 };
        for (const id of Object.values(r.assignment)) cnt[sc.characters[id].type]++;
        assert(JSON.stringify(cnt) === JSON.stringify(expected),
          `${sc.name} ${n} 人硬性配比不符：期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(cnt)}`);
        assert(E.assertDealCounts(sc, players.map(p => p.id), r.assignment).counts.demon === expected.demon,
          '配角校验函数应验证恶魔数量');
        checked++;
      }
    }
  }
  ok(`硬性人数配比：${checked} 次配角均严格符合剧本镇民/外来者/爪牙/恶魔数量表`);
  // 手动篡改角色必须被拦截
  const sc = E.getScript('trouble_brewing');
  const players = Array.from({ length: 7 }, (_, i) => ({ id: 'P' + (i + 1), name: 'P' + (i + 1), seat: i + 1, profile: {} }));
  let blocked = false;
  try { E.assertDealCounts(sc, players.map(p => p.id), Object.fromEntries(players.map(p => [p.id, 'imp']))); }
  catch (e) { blocked = /硬性配比|角色重复/.test(e.message); }
  assert(blocked, '多配恶魔/重复角色应被硬性拦截');
  ok('配角硬性校验：超配恶魔或角色重复会直接拒绝');
}

// ---------- 2) 权限网关：本地上下文裁剪 / 邪恶互认 / 善良本地拦截 ----------
{
  const g = E.createRoom({ scriptId: 'trouble_brewing', playerCount: 7, roomName: '权限测试' });
  for (let i = 0; i < 7; i++) E.addBot(g);
  E.startGame(g);
  const demon = g.players.find(p => charType(g, p) === 'demon');
  const minion = g.players.find(p => charType(g, p) === 'minion');
  const good = g.players.find(p => charType(g, p) === 'townsfolk' || charType(g, p) === 'outsider');
  assert(demon && minion && good, '测试局应有恶魔、爪牙与善良玩家');
  const goodAsk = E.answerIdentityQuestion(g, good.id, '谁是恶魔？');
  assert(goodAsk.handled && !goodAsk.allowed && /不能透露/.test(goodAsk.answer), '善良玩家问恶魔身份必须本地拦截');
  const minionAsk = E.answerIdentityQuestion(g, minion.id, '谁是恶魔？');
  assert(minionAsk.handled && minionAsk.allowed && minionAsk.answer.includes(`${demon.seat} 号`) && minionAsk.answer.includes(`${demon.name}`),
    '爪牙问恶魔是谁应可获知恶魔座位与名字');
  const seatAsk = E.answerIdentityQuestion(g, minion.id, `${demon.seat}号是不是恶魔？`);
  assert(seatAsk.handled && seatAsk.allowed && seatAsk.answer.includes(`${demon.seat} 号`) && seatAsk.answer.includes('是恶魔'),
    '爪牙逐座核验恶魔应按首夜互认据实回答：' + seatAsk.answer);
  const seatGood = E.answerIdentityQuestion(g, minion.id, `${good.seat}号是不是恶魔？`);
  assert(seatGood.handled && seatGood.allowed && seatGood.answer.includes('不是恶魔') && !seatGood.answer.includes(good.roleId),
    '爪牙问善良座位应否认恶魔且不泄露善良角色：' + seatGood.answer);
  const goodSeatAsk = E.answerIdentityQuestion(g, good.id, `${demon.seat}号是不是恶魔？`);
  assert(goodSeatAsk.handled && !goodSeatAsk.allowed && /不能透露/.test(goodSeatAsk.answer), '善良玩家逐座身份查询仍应本地拒绝');
  const skillAsk = E.tryLocalRuleAnswer(g, good.id, '恶魔的技能是什么？');
  assert(skillAsk && /小恶魔|恶魔角色能力/.test(skillAsk), '恶魔技能应本地知识库直接命中');
  assert(!skillAsk.includes(`${demon.seat} 号`), '技能回答不得暴露谁是恶魔');
  const ctxGood = E.getAiGameContext(g, good.id, false);
  assert(!JSON.stringify(ctxGood.snapshot).includes(demon.roleId) && !ctxGood.evilKnowledge, '善良玩家的 AI 上下文不得含他人角色或邪恶互认');
  const ctxEvil = E.getAiGameContext(g, minion.id, false);
  assert(ctxEvil.evilKnowledge && ctxEvil.evilKnowledge.demon.id === demon.id, '邪恶玩家的 AI 上下文仅额外含互认信息');
  ok('权限网关：善良本地拦截、爪牙可问恶魔、基础技能本地直答、AI 上下文按权限裁剪');
  E.closeRoom(g);
}
function charType(g, p) { return g.script.characters[p.roleId]?.type; }

// ---------- HTTP：自启隔离服务 ----------
const PORT = 18937 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;
const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
  env: { ...process.env, PORT: String(PORT), BOTC_HOST: '127.0.0.1', BOTC_DATA_DIR: path.join(TMP_DATA, 'srv') },
  stdio: ['ignore', 'pipe', 'pipe']
});
let srvLog = '';
child.stdout.on('data', d => { srvLog += d.toString(); });
child.stderr.on('data', d => { srvLog += d.toString(); });
const api = async (method, url, body) => {
  const r = await fetch(BASE + url, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, body: j };
};
(async () => {
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + '/api/config')).ok) { ready = true; break; } } catch (e) {}
    await sleep(100);
  }
  assert(ready, '隔离服务启动失败：' + srvLog);

  // 3) 先分配角色 → 说书人确认 → 才开局
  const c = await api('POST', '/api/rooms', { scriptId: 'trouble_brewing', playerCount: 7, settings: { reviewMode: 'human_review' } });
  assert(c.status === 200, '创建房间失败：' + JSON.stringify(c.body));
  const gid = c.body.gameId, stKey = c.body.stKey;
  for (let i = 0; i < 7; i++) assert((await api('POST', `/api/games/${gid}/bots`, { stKey })).status === 200, '加机器人失败');
  const stv0 = (await api('GET', `/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).body.view;
  const tokens = stv0.playerTokens;
  const tooEarly = await api('POST', `/api/games/${gid}/start`, { stKey });
  assert(tooEarly.status === 400 && /先分配角色/.test(tooEarly.body.error), '未分配角色直接开局必须拒绝');
  const dealt = await api('POST', `/api/games/${gid}/deal`, { stKey });
  assert(dealt.status === 200 && dealt.body.preview.rows.length === 7, '分配角色应生成 7 人预览');
  assert(JSON.stringify(dealt.body.preview.counts) === JSON.stringify(dealt.body.preview.expected), '预览中的硬性配比必须一致');
  const firstRow = dealt.body.preview.rows[0];
  const pvBefore = (await api('GET', `/api/games/${gid}/player/${firstRow.playerId}?token=${encodeURIComponent(tokens[firstRow.playerId])}`)).body.view;
  assert(pvBefore.phase === 'waiting' && pvBefore.me.role === null, '说书人确认前玩家看不到自己的角色');
  const started = await api('POST', `/api/games/${gid}/start`, { stKey });
  assert(started.status === 200 && started.body.view.phase === 'night', '确认配角后应进入首夜');
  const pvAfter = (await api('GET', `/api/games/${gid}/player/${firstRow.playerId}?token=${encodeURIComponent(tokens[firstRow.playerId])}`)).body.view;
  assert(pvAfter.me.role && pvAfter.me.role.name === firstRow.roleName, '确认后玩家角色应与预览一致');
  ok('分配角色独立流程：先预览、玩家不可见、说书人确认后才开局且角色与预览一致');

  // 4) 分层权限问答（HTTP）
  const stv = (await api('GET', `/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).body.view;
  const demon = stv.grimoire.find(p => p.alignment === 'evil' && p.type === 'demon');
  const minion = stv.grimoire.find(p => p.alignment === 'evil' && p.type === 'minion');
  const good = stv.grimoire.find(p => p.alignment === 'good');
  const ask = async (pid, question) => (await api('POST', `/api/games/${gid}/ai/ask`, { playerId: pid, token: tokens[pid], question })).body;
  const a1 = await ask(good.id, '谁是恶魔？');
  assert(a1.route === 'identity' && a1.direct === true && !a1.pending && /不能透露/.test(a1.answer), '善良玩家问恶魔身份应本地直接拒绝');
  const a2 = await ask(minion.id, '谁是恶魔？');
  assert(a2.route === 'evil_knowledge' && a2.direct === true && !a2.pending && a2.answer.includes(`${demon.seat} 号`), '爪牙问恶魔是谁应直接据实回答');
  const a3 = await ask(good.id, '恶魔的技能是什么？');
  assert(a3.route === 'rules' && a3.direct === true && !a3.pending && /能力/.test(a3.answer) && !a3.answer.includes(`${demon.seat} 号`), '基础技能问题本地直答、不走审批、不泄露身份');
  const a4 = await ask(good.id, '如果场上同时存在暗流涌动和梦殒春宵的跨剧本混合规则，我该如何裁定？');
  assert(a4.pending === true && a4.approval?.status === 'pending', '本地未命中时人工说书人模式应进入确认队列而非擅答');
  const pvNow = (await api('GET', `/api/games/${gid}/player/${good.id}?token=${encodeURIComponent(tokens[good.id])}`)).body.view;
  assert(!pvNow.storyMessages.some(m => m.kind === 'answer' && /跨剧本混合规则/.test(m.text)), '待确认草稿不得直接送达玩家');
  ok('分层权限问答：本地拦截 / 邪恶互认 / 基础直答 / 未命中交人工确认');

  // 5) 纯 AI 模式：本地未命中不进审批，直接本地安全答复或带权限裁剪上下文问 AI
  const c2 = await api('POST', '/api/rooms', { scriptId: 'trouble_brewing', playerCount: 7, settings: { reviewMode: 'auto_ai' } });
  const gid2 = c2.body.gameId, stKey2 = c2.body.stKey;
  for (let i = 0; i < 7; i++) await api('POST', `/api/games/${gid2}/bots`, { stKey: stKey2 });
  const stv2 = (await api('GET', `/api/games/${gid2}/st?key=${encodeURIComponent(stKey2)}`)).body.view;
  await api('POST', `/api/games/${gid2}/deal`, { stKey: stKey2 });
  await api('POST', `/api/games/${gid2}/start`, { stKey: stKey2 });
  const good2 = (await api('GET', `/api/games/${gid2}/st?key=${encodeURIComponent(stKey2)}`)).body.view.grimoire.find(p => p.alignment === 'good');
  const a5 = await ask2(good2.id, '如果场上同时存在暗流涌动和梦殒春宵的跨剧本混合规则，我该如何裁定？');
  assert(a5.pending === false && a5.direct === true && !/跨剧本混合规则/.test(a5.answer || ''), '纯 AI 模式本地未命中应直接安全答复，不挂审批');
  ok('纯 AI 模式：本地未命中无需说书人确认，直接按权限答复');
  async function ask2(pid, question) {
    return (await api('POST', `/api/games/${gid2}/ai/ask`, { playerId: pid, token: stv2.playerTokens[pid], question })).body;
  }

  // 6) AI 测试队友：创建时可指定数量，标记仅测试用，且能自动参与夜间行动
  const c3 = await api('POST', '/api/rooms', { scriptId: 'trouble_brewing', playerCount: 7, aiBots: 7, settings: { reviewMode: 'human_review' } });
  const gid3 = c3.body.gameId, stKey3 = c3.body.stKey;
  const stv3 = (await api('GET', `/api/games/${gid3}/st?key=${encodeURIComponent(stKey3)}`)).body.view;
  assert(stv3.grimoire.filter(p => p.aiTeammate).length === 7, '创建房间应能指定 7 名 AI 测试队友');
  assert(stv3.grimoire.every(p => p.remark === 'AI 测试队友'), 'AI 测试队友应有明确标记');
  await api('POST', `/api/games/${gid3}/deal`, { stKey: stKey3 });
  await api('POST', `/api/games/${gid3}/start`, { stKey: stKey3 });
  // 自动局/测试队友夜间行动：等待 AI 队友自动提交或引擎推进
  await sleep(1600);
  const stv3After = (await api('GET', `/api/games/${gid3}/st?key=${encodeURIComponent(stKey3)}`)).body.view;
  assert(stv3After.night?.events?.length > 0 || stv3After.night?.stepIndex > 0 || stv3After.phase === 'day',
    'AI 测试队友应自动完成夜间行动、推进夜序');
  ok('AI 测试队友：创建房间可指定人数，带测试标记并自动参与夜间行动');

  // 7) 房间清理
  for (const [id, key] of [[gid, stKey], [gid2, stKey2], [gid3, stKey3]]) {
    assert((await api('POST', `/api/games/${id}/close`, { stKey: key })).status === 200, '关闭房间失败');
  }
  ok('全部测试房间已关闭');
  console.log(`\n配角确认 / 权限问答 / AI 测试队友测试通过：${passed} 项`);
})().catch(e => { console.error('\n✗ 测试失败：' + (e && e.stack || e) + '\n' + srvLog.slice(-1200)); process.exitCode = 1; })
  .finally(() => {
    try { child.kill(); } catch (e) {}
    try { fs.rmSync(TMP_DATA, { recursive: true, force: true }); } catch (e) {}
  });
