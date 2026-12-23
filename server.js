'use strict';

const express = require('express');
const os = require('os');
const path = require('path');
const E = require('./engine');
const AI = require('./storyteller_ai');
const PARSER = require('./script_parser');

const app = express();
app.use(express.json({ limit: '8mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const ok = (res, data) => res.json({ ok: true, ...data });
const fail = (res, e, code = 400) => res.status(code).json({ ok: false, error: e.message || String(e) });
const wrap = fn => (req, res) => {
  try { Promise.resolve(fn(req, res)).catch(e => fail(res, e, 500)); }
  catch (e) { fail(res, e); }
};
const requireGame = id => { const g = E.getGame(id); if (!g) throw new Error('房间不存在'); return g; };
const requireST = (g, key) => { if (key !== g.stKey) throw new Error('说书人密钥错误'); };
const pid = (g, body) => {
  const id = E.resolvePlayer(g, body);
  if (body.token && g.playerTokens?.[id] !== body.token) throw new Error('玩家令牌无效');
  return id;
};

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
  llmEnabled: !!process.env.BOTC_LLM_API_KEY
})));

app.get('/api/scripts', wrap((req, res) => ok(res, { scripts: E.listScripts() })));
app.get('/api/scripts/:id', wrap((req, res) => ok(res, { script: E.getScript(req.params.id) })));
app.post('/api/scripts', wrap((req, res) => {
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

app.get('/api/games/:id/resolve', wrap((req, res) => {
  const g = requireGame(req.params.id);
  let p = null;
  if (req.query.token) p = g.players.find(x => g.playerTokens[x.id] === req.query.token);
  if (!p && req.query.seat) p = g.players.find(x => x.seat === Number(req.query.seat));
  if (!p) throw new Error('未找到对应座位，请核对房间号与座位号');
  ok(res, { playerId: p.id, seat: p.seat, name: p.name, token: g.playerTokens[p.id] });
}));

app.get('/api/games/:id/player/:playerId', wrap((req, res) => {
  const g = requireGame(req.params.id);
  if (req.query.token && g.playerTokens?.[req.params.playerId] !== req.query.token) throw new Error('玩家令牌无效');
  ok(res, { view: E.getPlayerView(g, req.params.playerId) });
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
  E.persist();
  ok(res, { result: r, view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/night/action', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const r = E.submitNightAction(g, pid(g, req.body), req.body.targetIds);
  ok(res, { result: r });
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
  const r = E.usePublicAbility(g, pid(g, req.body), req.body.targetId, req.body.declaration);
  E.persist();
  ok(res, { result: r });
}));

app.post('/api/games/:id/ask', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const answer = E.askStoryteller(g, pid(g, req.body), req.body.question);
  ok(res, { answer });
}));

app.post('/api/games/:id/evil-chat', wrap((req, res) => {
  const g = requireGame(req.params.id);
  const playerId = pid(g, req.body);
  const p = g.players.find(x => x.id === playerId);
  if (!g.evilChatOpen) throw new Error('邪恶密语室尚未开启（首夜邪恶互认后开放，5–6 人局不开放）');
  if (!p || E.getScript(g.scriptId).characters[p.roleId]?.alignment !== 'evil')
    throw new Error('只有邪恶阵营成员可以进入密语室');
  const text = String(req.body.text || '').trim().slice(0, 500);
  if (!text) throw new Error('消息不能为空');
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
  const ai = await AI.answer({ gameId: g.id, playerId, isST: false, question, dryRun: true });
  const item = E.proposeApproval(g, playerId, kind, question, ai.answer, { blocked: ai.blocked, reason: ai.reason });
  ok(res, { approval: item });
}));

app.post('/api/games/:id/approvals/decide', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const item = E.decideApproval(g, req.body.approvalId, req.body.action, req.body.text);
  ok(res, { approval: item });
}));

// 说书人直接私信玩家（实时对话，不经过 AI 草稿）
app.post('/api/games/:id/st/reply', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  const r = E.storytellerReply(g, req.body.playerId, req.body.text);
  ok(res, { result: r, view: E.getStorytellerView(g) });
}));

app.post('/api/games/:id/st/evil-visibility', wrap((req, res) => {
  const g = requireGame(req.params.id);
  requireST(g, req.body.stKey);
  ok(res, { visible: E.setEvilChatVisibility(g, req.body.visible) });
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
  // 真人说书人模式：AI 先出草稿，进入核对队列，不直接发给玩家
  if (!isST && g.settings.reviewMode === 'human_review') {
    const ai = await AI.answer({ gameId: g.id, playerId, isST: false, question: req.body.question, dryRun: true });
    const item = E.proposeApproval(g, playerId, 'ask', String(req.body.question || '').trim(), ai.answer,
      { blocked: ai.blocked, reason: ai.reason });
    return ok(res, { blocked: ai.blocked, reason: ai.reason, approval: item, pending: true,
      answer: '【AI 草稿已生成】等待真人说书人核对确认后发送。', memory: ai.memory, knowledgeHits: ai.knowledgeHits });
  }
  const r = await AI.answer({ gameId: g.id, playerId, isST, question: req.body.question });
  if (!isST) {
    const log = g.messages.private[playerId] || [];
    const last = [...log].reverse().find(m => m.kind === 'answer');
    if (last) last.text = r.answer;
    E.persist();
  }
  ok(res, r);
}));
app.get('/api/ai/stats', wrap((req, res) => ok(res, { stats: AI.stats, llmEnabled: !!process.env.BOTC_LLM_API_KEY })));

app.listen(PORT, HOST, () => {
  console.log(`Clocktower AI Storyteller running at http://127.0.0.1:${PORT}`);
  for (const ip of lanIPs()) console.log(`LAN: http://${ip}:${PORT}/st.html  |  http://${ip}:${PORT}/player.html`);
});
