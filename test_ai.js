'use strict';
// 本轮升级回归：实时 AI 快照 / 意图路由（技能本地结算、规则限定、记录检索、身份拒绝）/ 预计算派生字段 /
// 每玩家状态栏 + 交付瞬间状态判定 / 本场记录 / 同房间继续下一局 / 实时推送(SSE)
const assert = require('assert');
const E = require('./engine');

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
const assertTrue = (cond, msg) => { if (!cond) throw new Error('断言失败: ' + msg); };
const ok = msg => console.log('  ✓ ' + msg);

function gameWithRoles(roles) {
  const players = roles.map((r, i) => ({ id: 'P' + (i + 1), name: 'P' + (i + 1), profile: { level: 'veteran', strengths: [], prefersEvil: false } }));
  const g = E.createGame({ scriptId: 'trouble_brewing', players });
  // createGame 会洗牌座次：这里按 P1..Pn 归一化座位号，保证 P1=1号 … Pn=n号
  g.players.sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)));
  g.players.forEach((p, i) => {
    p.seat = i + 1;
    p.roleId = roles[Number(p.id.slice(1)) - 1];
    p.alive = true; p.poisoned = false; p.drunk = false; p.displayedRoleId = null;
    p.protected = false; p.ghostVote = true; p.abilityUsed = false; p.masterId = null; p.promotedFrom = null;
    p.statuses = [];
  });
  g.phase = 'night'; g.day = 1; g.winner = null; g.winnerReason = '';
  g.night = { stepIndex: 0, steps: [], awaiting: null, events: [], killedTonight: [], executedToday: null };
  g.dayState = { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, speeches: [],
    nominations: [], currentNomination: null, executed: null, usedSlayer: false, publicActions: [],
    onBlock: null, tieFloor: null };
  g.storytellerCards = [];
  g.messages = { public: [], evil: [], private: {} };
  g.record = { entries: [] };
  E.recomputeDerived(g);
  return g;
}
let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('  ✓ ' + name); };

(async () => {
  console.log('=== 实时 AI / 状态栏 / 派生字段 / 本场记录 / 同房间续局 测试 ===\n');

  // ============ 一、引擎级 ============
  t('开局即预计算派生字段：邻座、邻座邪恶、邪恶之间座次距离', () => {
    const g = gameWithRoles(['mayor', 'imp', 'washerwoman', 'chef', 'empath', 'monk', 'poisoner', 'soldier']);
    const p1 = g.players.find(p => p.id === 'P1');
    assertTrue(p1.derived.leftSeat === 8 && p1.derived.rightSeat === 2, '1号左右邻座应为 8号 与 2号');
    assertTrue(p1.derived.rightEvil === true && p1.derived.leftEvil === false, '1号右邻(2号)为邪恶、左邻(8号)为善良');
    assertTrue(p1.derived.neighborEvilCount === 1, '1号邻座邪恶数应为 1');
    assertTrue(p1.derived.nearestEvil && p1.derived.nearestEvil.seat === 2 && p1.derived.nearestEvil.distance === 1, '1号距最近邪恶应为 1 座');
    // 邪恶 P2(座2) 与 P7(座7)：环距 min(5,3)=3
    const pair = g.derived.evilPairs.find(x => (x.aSeat === 2 && x.bSeat === 7) || (x.aSeat === 7 && x.bSeat === 2));
    assertTrue(pair && pair.distance === 3 && pair.adjacent === false, '2号与7号邪恶座次距离应为 3');
    assertTrue(g.derived.evilCount === 2 && g.derived.aliveEvilCount === 2, '派生字段应记录邪恶人数');
    // 玩家视图绝不携带派生字段（会泄露邻座邪恶信息）
    const raw = JSON.stringify(E.getPlayerView(g, 'P1'));
    assertTrue(!raw.includes('derived') && !raw.includes('neighborEvil') && !raw.includes('evilPairs'), '玩家视图不得包含派生邪恶字段');
  });

  t('座次变化 / 角色变化时派生字段自动更新', () => {
    const g = gameWithRoles(['mayor', 'imp', 'washerwoman', 'chef', 'empath', 'monk', 'poisoner', 'soldier']);
    const v0 = g.derived.version;
    // 把 7 号(投毒者)挪到 3 号位，使 2 号与 3 号邪恶相邻
    const order = g.players.slice().sort((a, b) => a.seat - b.seat).map(p => p.id);
    const [p7] = order.splice(6, 1);
    order.splice(2, 0, p7);
    E.reorderSeats(g, order);
    assertTrue(g.derived.version > v0, '座次变化应触发派生字段重算');
    const pair = g.derived.evilPairs.find(x => x.adjacent);
    assertTrue(!!pair, '挪动后两名邪恶应相邻（adjacent=true）');
    const p1 = g.players.find(p => p.id === 'P1');
    assertTrue(p1.derived.rightEvil === true, '1号右邻仍是 2号邪恶');
  });

  t('角色变化（猩红女巫继任恶魔）触发派生字段重算', () => {
    const g = gameWithRoles(['imp', 'scarlet_woman', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'mayor']);
    g.phase = 'day'; g.day = 2; g.dayState.mode = 'reward';
    E.startNominationPhase(g);
    E.nominate(g, 'P3', 'P1');
    for (let i = 3; i <= 8; i++) E.castVote(g, 'P' + i, 'P1', true);
    E.settleVote(g);
    assertTrue(g.dayState.onBlock && g.dayState.onBlock.nomineeId === 'P1', '应进入待定区');
    const v0 = g.derived.version;
    const r = E.finishNominations(g);
    assertTrue(r.executed === 'P1', '应处决小恶魔');
    assertTrue(g.players.find(p => p.id === 'P2').roleId === 'imp', '猩红女巫应继任小恶魔');
    assertTrue(g.derived.version > v0, '角色变化后派生字段应更新');
    assertTrue(g.players.find(p => p.id === 'P2').derived.aliveEvilCount === 1, '重算后存活邪恶数应为 1（只有继任后的新恶魔 P2）');
  });

  t('每个玩家/角色都有状态栏；状态判定在信息交付时生效（中毒→一致假信息）', () => {
    const g = gameWithRoles(['imp', 'poisoner', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'mayor']);
    const p5 = g.players.find(p => p.id === 'P5'); // empath 座 5
    const alive = g.players.slice().sort((a, b) => a.seat - b.seat);
    const i = alive.findIndex(x => x.id === 'P5');
    const nb = [alive[(i - 1 + alive.length) % alive.length], alive[(i + 1) % alive.length]];
    const truth = nb.filter(x => g.script.characters[x.roleId].alignment === 'evil').length;
    // 健康时本地技能应给真值
    const okR = E.answerSkillQuery(g, 'P5');
    assertTrue(okR.supported && okR.effective === true, '健康的共情者应生效');
    assertTrue(okR.text.includes(`有 ${truth} 名邪恶玩家`), `健康共情者应得到真实数字 ${truth}：` + okR.text);
    // 中毒：状态栏 + 交付瞬间判定 → 假信息，且重复查询保持一致
    E.addStatus(g, p5, 'poisoned', { source: 'poisoner', sourceId: 'P2', expires: 'nextDusk' });
    assertTrue(p5.statuses.length === 1 && p5.statuses[0].label === '中毒', '状态栏应出现中毒');
    assertTrue(E.statusCheck(g, p5).incapacitated === true, '状态判定应为失能');
    const r1 = E.answerSkillQuery(g, 'P5');
    const r2 = E.answerSkillQuery(g, 'P5');
    assertTrue(r1.effective === false, '中毒时能力应无效');
    assertTrue(r1.text === r2.text, '同一白天重复查询应保持一致');
    assertTrue(!r1.text.includes(`有 ${truth} 名邪恶玩家`), `中毒时必须给假数字（真值 ${truth}）：` + r1.text);
    const stList = E.getStorytellerView(g).grimoire.find(x => x.id === 'P5').statuses.map(s => s.type);
    assertTrue(stList.includes('poisoned'), '说书人视图状态栏应实时显示中毒');
    // 玩家视图不暴露中毒
    assertTrue(!/"poisoned"|"drunk"/.test(JSON.stringify(E.getPlayerView(g, 'P5'))), '玩家视图不得暴露中毒状态');
    // 黄昏（下一次入夜）清除中毒
    E.beginNight(g, false);
    assertTrue(p5.poisoned === false && p5.statuses.length === 0, '入夜（黄昏）应清除中毒状态');
  });

  t('守护状态：僧侣生效时写入状态栏；黎明自动移除', () => {
    const g = gameWithRoles(['imp', 'monk', 'chef', 'empath', 'washerwoman', 'soldier', 'slayer', 'mayor']);
    g.phase = 'night'; g.night = { stepIndex: 0, steps: [{ step: 'monk', label: '僧侣' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
    E.executeNightStep(g);
    E.submitNightAction(g, 'P2', ['P3']);
    const p3 = g.players.find(p => p.id === 'P3');
    assertTrue(p3.statuses.some(s => s.type === 'protected'), '僧侣守护应写入状态栏');
    g.night.stepIndex = g.night.steps.length;
    E.finishNight(g);
    assertTrue(!p3.statuses.some(s => s.type === 'protected') && p3.protected === false, '黎明应移除守护状态');
  });

  t('本地技能结算：死亡失效、无技能角色明确提示、间谍/送葬者本地返回', () => {
    const g = gameWithRoles(['imp', 'undertaker', 'chef', 'empath', 'washerwoman', 'soldier', 'slayer', 'mayor']);
    g.players.find(p => p.id === 'P1').alive = false;
    const dead = E.answerSkillQuery(g, 'P1');
    assertTrue(dead.supported === false && dead.text.includes('已死亡'), '死亡玩家应失去能力');
    const noSkill = E.answerSkillQuery(g, 'P6'); // soldier
    assertTrue(noSkill.supported === false && noSkill.text.includes('没有可本地即时结算'), '士兵没有本地信息技能');
    // 送葬者：今天处决了 P5(洗衣妇)
    g.phase = 'day'; g.dayState.executed = g.players.find(p => p.id === 'P5');
    const ut = E.answerSkillQuery(g, 'P2');
    assertTrue(ut.supported && ut.text.includes('洗衣妇'), '送葬者应本地得知被处决者角色：' + ut.text);
    // 间谍：健康时看到全场真实魔典
    const g2 = gameWithRoles(['imp', 'spy', 'chef', 'empath', 'washerwoman', 'soldier', 'slayer', 'mayor']);
    const spy = E.answerSkillQuery(g2, 'P2');
    assertTrue(spy.text.includes('小恶魔') && spy.text.includes('间谍'), '间谍应本地看到全场魔典');
    E.addStatus(g2, g2.players.find(p => p.id === 'P2'), 'poisoned', {});
    const spyP = E.answerSkillQuery(g2, 'P2');
    assertTrue(spyP.effective === false && spyP.text !== spy.text, '中毒间谍应得到含错误的魔典');
  });

  t('本场记录：一局一份；公开事件可检索，夜间私密行动不泄露', () => {
    const g = gameWithRoles(['imp', 'poisoner', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'mayor']);
    g.phase = 'night'; g.night = { stepIndex: 0, steps: [{ step: 'poison', label: '投毒者' }, { step: 'imp_kill', label: '小恶魔' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
    E.executeNightStep(g); E.submitNightAction(g, 'P2', ['P4']);
    E.executeNightStep(g); E.submitNightAction(g, 'P1', ['P5']);
    g.night.stepIndex = g.night.steps.length;
    E.finishNight(g);
    g.phase = 'day'; g.dayState.mode = 'free';
    // 公开能力
    const askRec = E.answerRecordQuery(g, 'P3', '昨晚谁死了？');
    assertTrue(askRec.includes('P5'), '死亡记录应能回答昨晚谁死了：' + askRec);
    const secretLeak = E.answerRecordQuery(g, 'P3', '投毒者昨晚毒了谁？');
    assertTrue(!secretLeak.includes('P4') || /未公开|秘密|记录/.test(secretLeak), '秘密行动不得从记录问题泄露');
    // 公开能力记录：猎手（用 P7 slayer 替换角色）
    g.players.find(p => p.id === 'P7').roleId = 'slayer';
    E.startNominationPhase(g);
    E.usePublicAbility(g, 'P7', 'P6', '我怀疑 P6');
    const used = E.answerRecordQuery(g, 'P3', '刚才谁用了技能？');
    assertTrue(used.includes('P7') && used.includes('猎手'), '应能回答谁公开使用了技能：' + used);
    const usedOne = E.answerRecordQuery(g, 'P3', 'P7 是不是用了技能？');
    assertTrue(usedOne.includes('P7') && usedOne.includes('公开使用过'), '应能回答指定玩家是否公开用过技能');
    // 提名/投票/处决记录
    E.nominate(g, 'P3', 'P6');
    const nomRec = E.answerRecordQuery(g, 'P4', '今天谁被提名了？');
    assertTrue(nomRec.includes('P3') && nomRec.includes('P6'), '应能回答提名记录：' + nomRec);
    // 私密记录存在但只给说书人
    const sec = E.getRecord(g, { includeSecrets: true, publicOnly: false, limit: 100 }).filter(e => e.secret);
    assertTrue(sec.length >= 2, '夜间私密行动应写入本场记录（仅说书人可见）');
  });

  t('AI 实时快照：每次从当前状态生成；玩家快照无他人角色/无中毒字段', () => {
    const g = gameWithRoles(['imp', 'poisoner', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'mayor']);
    E.addStatus(g, g.players.find(p => p.id === 'P5'), 'poisoned', {});
    const snap = E.getAiSnapshot(g, 'P5', false);
    const raw = JSON.stringify(snap);
    assertTrue(snap.self.role.name === '共情者', '快照应含当前自己角色');
    assertTrue(snap.seats.length === 8 && snap.seats[0].seat === 1, '快照应含当前座位号');
    assertTrue(snap.script.name === '暗流涌动', '快照应含当前板子');
    assertTrue(!raw.includes('poisoned') && !raw.includes('drunk') && !raw.includes('"roleId"') && !raw.includes('evilPairs'), '玩家快照不得含他人角色、自身毒醉或派生邪恶字段');
    // 座次调整后快照「下一次」立刻反映新顺序
    const order = g.players.slice().sort((a, b) => a.seat - b.seat).map(p => p.id).reverse();
    E.reorderSeats(g, order);
    const snap2 = E.getAiSnapshot(g, 'P5', false);
    assertTrue(snap2.seats[0].name === g.players.find(p => p.id === order[0]).name, '快照应实时反映最新座次');
    // 说书人快照含完整魔典、状态栏、派生字段、本场记录
    const st = E.getAiSnapshot(g, null, true);
    assertTrue(st.grimoire.length === 8 && st.grimoire.every(x => x.role && x.statuses), '说书人快照应含完整魔典与状态栏');
    assertTrue(st.grimoire.find(x => x.name === 'P5').statusCheck.incapacitated === true, '说书人快照应实时体现失能判定');
    assertTrue(st.derived && Array.isArray(st.derived.evilPairs), '说书人快照应含预计算派生字段');
  });

  t('同房间继续下一局：保留房间/玩家/座次/令牌/密钥，清空对话记录并重新配角', () => {
    const g = gameWithRoles(['imp', 'poisoner', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'mayor']);
    const old = {
      id: g.id, stKey: g.stKey, tokens: JSON.stringify(g.playerTokens),
      seats: JSON.stringify(g.players.map(p => [p.id, p.name, p.seat, p.profile]))
    };
    E.pushPublic(g, '上一局的公开讨论内容', 'speech');
    E.pushPrivate(g, 'P1', '上一局的私信内容', 'ask');
    E.pushEvil(g, 'P1', '上一局的密语内容');
    g.messages.private.P1.push({ at: Date.now(), kind: 'whisper', text: '上一局悄悄话' });
    g.approvals.push({ id: 'Aold', playerId: 'P1', status: 'pending' });
    g.settings.stCanViewEvilChat = true;
    g.winner = 'good'; g.winnerReason = '测试结束'; g.phase = 'ended';
    const r = E.continueGame(g);
    assertTrue(r === g, 'continueGame 应原地复用同一个对局对象');
    assertTrue(g.id === old.id && g.stKey === old.stKey, '房间号与说书人密钥必须保留');
    assertTrue(JSON.stringify(g.playerTokens) === old.tokens, '玩家令牌必须保留（手机无需重新加入）');
    assertTrue(JSON.stringify(g.players.map(p => [p.id, p.name, p.seat, p.profile])) === old.seats, '玩家、座次、画像必须保留');
    assertTrue(g.roundNo === 2 && g.phase === 'night' && g.day === 1 && g.winner === null, '应进入第 2 局首夜');
    const allText = JSON.stringify(g.messages);
    assertTrue(!allText.includes('上一局'), '上一局公开/私信/密语/悄悄话记录应被清空');
    assertTrue(g.approvals.length === 0 && g.approvedLog.length === 0, '审批队列应清空');
    assertTrue(g.settings.stCanViewEvilChat === false, '密语查看开关应重置');
    assertTrue(g.players.every(p => p.alive && p.ghostVote && !p.abilityUsed && Array.isArray(p.statuses)), '所有玩家状态应重置');
    assertTrue(g.players.every(p => g.script.characters[p.roleId]), '应重新分配合法角色');
    assertTrue(g.derived && g.derived.version >= 1 && g.players.every(p => p.derived), '新一局派生字段应重新生成');
    assertTrue(g.record.entries.some(e => e.type === 'game_start'), '新一局本场记录应从 game_start 重新开始');
    assertTrue(!JSON.stringify(g.record).includes('上一局'), '本场记录不应残留上一局内容');
    const roleMsg = g.messages.private.P1.some(m => m.text.includes('第 2 局 · 你的角色'));
    assertTrue(roleMsg, '第 2 局角色私信应带局号');
    // 未结束的对局不能继续
    let err = '';
    try { E.continueGame(g); } catch (e) { err = e.message; }
    assertTrue(/尚未结束/.test(err), '进行中的对局不能直接继续下一局');
  });

  t('实时状态签名：任何状态/消息/行动变化都会改变 stateSig', () => {
    const g = gameWithRoles(['imp', 'poisoner', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'mayor']);
    g.phase = 'day'; g.dayState.mode = 'free';
    const s0 = E.stateSig(g);
    E.startNominationPhase(g);
    const s1 = E.stateSig(g);
    assertTrue(s0 !== s1, '模式变化应改变签名');
    E.nominate(g, 'P3', 'P6');
    const s2 = E.stateSig(g);
    assertTrue(s1 !== s2, '提名应改变签名');
    E.castVote(g, 'P4', 'P6', true);
    const s3 = E.stateSig(g);
    assertTrue(s2 !== s3, '逐票投票应改变签名');
    E.addStatus(g, g.players.find(p => p.id === 'P5'), 'poisoned', {});
    const s4 = E.stateSig(g);
    assertTrue(s3 !== s4, '状态栏变化应改变签名');
    E.pushPublic(g, '实时消息', 'speech');
    const s5 = E.stateSig(g);
    assertTrue(s4 !== s5, '新消息应改变签名');
  });

  // ============ 二、HTTP 接口级 ============
  console.log('\n-- HTTP：AI 路由 / 技能结算 / SSE / 续局校验 --');
  SESSION = (await api('/api/auth/st/login', { password: AUTH.getPassword() })).token;
  const names = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'];

  // 自动回答模式房间：验证规则提问和记录检索可直接送达
  const auto = await api('/api/games', {
    scriptId: 'trouble_brewing', roomName: 'AI路由验证局',
    players: names.map(n => ({ name: n, profile: { level: 'veteran', strengths: [], prefersEvil: false } })),
    settings: { reviewMode: 'auto_ai' }
  });
  const gid = auto.gameId, stKey = auto.stKey;
  const P = id => ({ playerId: id, token: auto.players.find(x => x.id === id).token });
  const p1 = auto.players[0];
  const stv0 = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;

  // 1) 规则私聊：route=rules，且送达后玩家对话里能看到
  const rulesRes = await api(`/api/games/${gid}/ai/ask`, { ...P(p1.id), question: '提名和投票的规则是什么？' });
  assertTrue(rulesRes.route === 'rules' && rulesRes.usedAI === false, '规则提问应走 rules 路由（无 LLM 密钥时本地规则库）');
  assertTrue(rulesRes.pending === false && rulesRes.direct === true, '自动模式下规则回答应直接送达');
  assertTrue(/提名|投票|过半|门槛/.test(rulesRes.answer), '规则回答应包含规则知识：' + rulesRes.answer.slice(0, 80));
  assertTrue(!/Poisoned|roleId|evilPairs/.test(JSON.stringify(rulesRes)), '规则回答不得带出对局秘密字段');

  // 2) 身份套话：善良玩家固定拒绝（route=identity）；真邪恶按互认权限据实回答
  const goodP = auto.players.find(p => stv0.grimoire.find(x => x.id === p.id)?.alignment === 'good') || p1;
  const idRes = await api(`/api/games/${gid}/ai/ask`, { ...P(goodP.id), question: '2号是不是好人？' });
  assertTrue(idRes.route === 'identity' && idRes.direct === true, '善良玩家身份套话应走 identity 路由并确定性拒绝');
  assertTrue(idRes.answer.includes('不能透露'), '身份套话应明确拒绝：' + idRes.answer);
  const evilP = auto.players.find(p => stv0.grimoire.find(x => x.id === p.id)?.alignment === 'evil');
  if (evilP) {
    const evilRes = await api(`/api/games/${gid}/ai/ask`, { ...P(evilP.id), question: '2号是不是好人？' });
    assertTrue(evilRes.route === 'evil_knowledge' && evilRes.direct === true, '真邪恶逐座身份查询应按互认权限回答：' + JSON.stringify({ route: evilRes.route, answer: evilRes.answer }));
  }

  // 3) 本场记录：route=record
  const recRes = await api(`/api/games/${gid}/ai/ask`, { ...P(p1.id), question: '刚才谁用了技能？' });
  assertTrue(recRes.route === 'record' && /本场记录/.test(recRes.answer), '记录提问应走 record 路由：' + recRes.answer);
  const recPV = (await api(`/api/games/${gid}/player/${p1.id}?token=${encodeURIComponent(P(p1.id).token)}`)).view;
  assertTrue(recPV.storyMessages.some(m => m.kind === 'ask' && m.text.includes('刚才谁用了技能')), '提问应出现在玩家与说书人对话里');
  assertTrue(recPV.storyMessages.some(m => m.kind === 'answer' && m.text.includes('本场记录')), '回答应出现在玩家与说书人对话里');

  // 4) 找到一个拥有本地信息技能的角色，验证「技能本地结算、不经 AI、不走审批」
  let skillGame = null, skillPlayer = null, skillRole = null;
  for (let attempt = 0; attempt < 8 && !skillGame; attempt++) {
    const c = await api('/api/games', {
      scriptId: 'trouble_brewing', roomName: '技能路由验证局',
      players: names.map(n => ({ name: n, profile: { level: 'veteran', strengths: [], prefersEvil: false } })),
      settings: { reviewMode: 'human_review' } // 即使真人核对模式，技能查询也必须本地直接送达
    });
    const sv = c.view;
    const cand = sv.grimoire.find(x => E.LOCAL_SKILLS[x.roleId] && E.LOCAL_SKILLS[x.roleId].id === x.roleId);
    if (cand) { skillGame = c; skillPlayer = c.players.find(x => x.id === cand.id); skillRole = cand.roleId; }
  }
  assertTrue(!!skillGame, '应能创建出含本地信息技能角色的对局（共情者/厨师/占卜师等）');
  const sq = '查看我的技能信息'; // 统一走技能本地结算，避免部分角色措辞含「可以/怎么」被误判为规则提问
  const sgid = skillGame.gameId, sst = skillGame.stKey;
  const skRes = await api(`/api/games/${sgid}/ai/ask`, {
    playerId: skillPlayer.id, token: skillPlayer.token, question: sq
  });
  assertTrue(skRes.route === 'skill' && skRes.source === 'local-skill' && skRes.usedAI === false, '技能查询必须由本地引擎结算且不经 AI：' + JSON.stringify({ route: skRes.route, source: skRes.source }));
  assertTrue(skRes.pending === false && skRes.direct === true, '真人核对模式下技能查询也应本地直接送达（不进审批队列）');
  assertTrue(skRes.answer.includes('技能·'), '技能结果应明确标注为技能结算：' + skRes.answer);
  assertTrue(!('truth' in skRes) && !('fake' in skRes), '技能接口不得向玩家返回 truth/fake 真值字段');
  const skView = (await api(`/api/games/${sgid}/player/${skillPlayer.id}?token=${encodeURIComponent(skillPlayer.token)}`)).view;
  assertTrue(skView.storyMessages.some(m => m.kind === 'info' && m.skill === true), '技能结果应以技能气泡写入与说书人对话');
  const stvSkill = (await api(`/api/games/${sgid}/st?key=${encodeURIComponent(sst)}`)).view;
  assertTrue(stvSkill.approvals.every(a => a.question !== sq), '技能查询不应进入待核对队列');

  // 5) 显式技能查询接口
  const direct = await api(`/api/games/${sgid}/skill/query`, { playerId: skillPlayer.id, token: skillPlayer.token });
  assertTrue(direct.result.supported === true && direct.result.text.includes('技能·'), '技能接口应返回本地结算文本');
  assertTrue(!('truth' in direct.result) && !('fake' in direct.result), '技能接口不得返回真值/假值字段');
  const skillPV = direct.view.me.localSkill;
  assertTrue(skillPV && skillPV.id === skillRole, '玩家视图应暴露自己的本地技能描述（酒鬼按假身份）');

  // 6) 说书人询问 AI：实时快照含当前座位号/角色/派生字段
  const target = stv0.grimoire[1];
  const stAsk = await api(`/api/games/${gid}/ai/ask`, { stKey, question: `${target.seat}号现在是什么角色？` });
  assertTrue(stAsk.route === 'st_console' && stAsk.answer.includes(`${target.seat}号`) && stAsk.answer.includes(target.roleName), '说书人 AI 应基于当前快照回答座位号与角色：' + stAsk.answer.slice(0, 120));
  const stDist = await api(`/api/games/${gid}/ai/ask`, { stKey, question: '邪恶阵营之间的座次距离' });
  assertTrue(/座/.test(stDist.answer) && /邪恶/.test(stDist.answer), '说书人 AI 应能回答预计算邪恶距离');

  // 7) 真人核对模式下「我的角色是什么」仍进入审批队列（不破坏原有流程）
  const queued = await api(`/api/games/${sgid}/ai/ask`, { playerId: skillPlayer.id, token: skillPlayer.token, question: '我的角色是什么？' });
  assertTrue(queued.pending === true && queued.approval?.status === 'pending', '真人核对模式的普通提问仍应进入审批队列');

  // 8) SSE 实时推送：连接即收到当前视图，状态变化后收到新视图
  const ctrl = new AbortController();
  const sseRes = await fetch(`${BASE}/api/games/${gid}/stream?role=player&playerId=${encodeURIComponent(p1.id)}&token=${encodeURIComponent(P(p1.id).token)}`, { signal: ctrl.signal });
  assertTrue(sseRes.ok && /text\/event-stream/.test(sseRes.headers.get('content-type') || ''), 'SSE 接口应返回 event-stream');
  const reader = sseRes.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const readUntil = async (needle, ms = 6000) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const chunk = await Promise.race([reader.read(), new Promise(r => setTimeout(() => r({ timeout: true }), ms))]);
      if (chunk.timeout) break;
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
      if (buf.includes(needle)) return true;
    }
    return buf.includes(needle);
  };
  assertTrue(await readUntil('"view"'), 'SSE 连接后应立即推送当前视图');
  // 触发一次状态变化（玩家公聊），应实时收到包含该消息的新视图
  await api(`/api/games/${gid}/chat`, { ...P(p1.id), text: 'SSE实时推送测试消息', targetId: 'all' });
  assertTrue(await readUntil('SSE实时推送测试消息'), '状态变化后应通过 SSE 实时推送新视图');
  ctrl.abort();

  // 9) 同房间续局接口：进行中的对局必须拒绝
  let contErr = '';
  try { await api(`/api/games/${gid}/continue`, { stKey }); } catch (e) { contErr = e.message; }
  assertTrue(/尚未结束/.test(contErr), '进行中的对局调用 /continue 应被拒绝：' + contErr);
  let contNoKey = '';
  try { await api(`/api/games/${gid}/continue`, {}); } catch (e) { contNoKey = e.message; }
  assertTrue(/密钥/.test(contNoKey), '无说书人密钥不得开启下一局');
  ok('HTTP：AI 路由 / 技能本地结算 / 说书人实时快照 / SSE 推送 / 续局校验');

  console.log(`\n实时 AI 与状态同步测试全部通过：引擎 ${passed} 项 + HTTP 9 项`);
})().catch(e => { console.error('\n✗ 测试失败:', e.stack || e.message); process.exit(1); });
