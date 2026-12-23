'use strict';
// 说书人端新特性测试：两段式技能（是否使用 → 选目标）、技能动态与提醒、AI 短答建议、玩家简报、钟表匠自动结算
const E = require('./engine');

const assert = (c, m) => { if (!c) throw new Error('断言失败: ' + m); };
let passed = 0;
const ok = m => { passed++; console.log('  ✓ ' + m); };

function nightGame(roles) {
  const players = Object.keys(roles).map((id, i) => ({ id, name: '玩家' + (i + 1) }));
  const g = E.createGame({ scriptId: 'trouble_brewing', players });
  for (const [id, role] of Object.entries(roles)) g.players.find(p => p.id === id).roleId = role;
  g.players.forEach(p => { p.seat = Number(String(p.id).slice(1)); });
  E.recomputeDerived(g);
  g.phase = 'night'; g.day = 1;
  return g;
}
const NIGHT_STEPS = [
  { step: 'poison', label: '投毒者下毒' },
  { step: 'monk', label: '僧侣守护' },
  { step: 'imp_kill', label: '小恶魔击杀' }
];
const ROLES = { P1: 'fortune_teller', P2: 'poisoner', P3: 'monk', P4: 'imp', P5: 'soldier' };

// ---------- 两段式：先问「是否使用技能」，选「是」后再选目标 ----------
{
  const g = nightGame(ROLES);
  g.night = { stepIndex: 0, steps: NIGHT_STEPS, awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.nightAutoRun(g);
  assert(g.night.awaiting && g.night.awaiting.playerId === 'P2', '应轮到投毒者');
  assert(g.night.awaiting.stage === 'confirm', '第一段必须是「是否使用技能」');
  const before = g.night.awaiting.deadline;
  assert(before > Date.now() && before - Date.now() <= 21000, '确认阶段默认 20 秒');
  const brief0 = E.playerBriefing(g, 'P2');
  assert(brief0.kind === 'awaiting' && /是 \/ 否/.test(brief0.todoText) && brief0.awaiting.stage === 'confirm', '简报应提示说书人等待玩家选是/否');
  ok('第一段：等待玩家选择「是否使用技能（是 / 否）」，玩家简报同步提示');

  const r = E.confirmNightAction(g, 'P2');
  assert(r.stage === 'select' && g.night.awaiting.stage === 'select', '选「是」进入选择目标阶段');
  assert(g.night.awaiting.deadline > before, '选「是」后重新计时 20 秒');
  assert((g.messages.private.P2 || []).some(m => m.skillUse && /选择目标/.test(m.text)), '应私信玩家选择目标');
  const brief1 = E.playerBriefing(g, 'P2');
  assert(brief1.kind === 'awaiting' && /候选/.test(brief1.todoText) && brief1.awaiting.options.length === 5, '简报应列出候选目标（座位号 + 名字）');
  ok('选「是」→ 进入第二段选目标（候选带座位号与名字），重新倒计时');

  E.submitNightAction(g, 'P2', ['P1']);
  E.nightAutoRun(g);
  const p2 = g.players.find(p => p.id === 'P2');
  assert(p2.abilityUsed === true, '技能使用后应标记为已使用');
  const ev1 = g.skillEvents[g.skillEvents.length - 1];
  assert(ev1 && ev1.playerId === 'P2' && ev1.needsST === true && /选择 1号 玩家1/.test(ev1.detail), '技能动态应记录使用内容并标记需说书人执行');
  assert(g.night.awaiting && g.night.awaiting.playerId === 'P3' && g.night.awaiting.stage === 'confirm', '完成后自动轮到下一位（僧侣），并重新从「是否使用」开始');
  ok('选目标结算：标记技能已用、写入技能动态（需说书人执行）、按顺序轮到下一位');

  E.skipNightAction(g, 'P3');
  E.nightAutoRun(g);
  const ev2 = g.skillEvents[g.skillEvents.length - 1];
  assert(ev2 && ev2.playerId === 'P3' && ev2.needsST === false && /未使用技能/.test(ev2.detail), '选「不是」应直接跳过并记录未使用');
  assert(g.night.awaiting && g.night.awaiting.playerId === 'P4', '跳过僧侣后直接轮到恶魔');
  E.confirmNightAction(g, 'P4');
  E.submitNightAction(g, 'P4', ['P5']);
  E.nightAutoRun(g);
  assert(g.night.stepIndex === g.night.steps.length, '夜序全部完成');
  ok('选「不是」直接跳过；夜晚按先后顺序推进');

  // 超时视为不使用，并写入技能动态（无需说书人执行）
  const g2 = nightGame(ROLES);
  g2.night = { stepIndex: 0, steps: NIGHT_STEPS, awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.nightAutoRun(g2);
  E.tickGame(g2, Date.now() + 25000);
  const evT = g2.skillEvents.find(e => e.playerId === 'P2');
  assert(evT && evT.needsST === false && /未选择/.test(evT.detail) && /未使用技能/.test(evT.detail), '超时未选择应记录在技能动态且不弹说书人提醒');
  assert(g2.night.awaiting && g2.night.awaiting.playerId === 'P3', '超时后自动轮到下一位');
  ok('超时未选择：视为不使用技能并记录，自动推进');
}

// ---------- 纯信息技：自动结算、仅显示不需说书人处理 ----------
{
  const g = nightGame(ROLES);
  g.night = { stepIndex: 0, steps: [{ step: 'clockmaker', label: '钟表匠', guide: true }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  g.players.find(p => p.id === 'P1').roleId = 'clockmaker';
  E.recomputeDerived(g);
  E.nightAutoRun(g);
  assert(g.night.stepIndex === 1, '钟表匠即使带 guide 也应自动结算');
  const ev = g.skillEvents[g.skillEvents.length - 1];
  assert(ev && ev.needsST === false && /最近距离/.test(ev.detail), '钟表匠结果应显示在说书人端但不弹立即执行提醒');
  assert((g.messages.private.P1 || []).some(m => /钟表匠/.test(m.text)), '玩家应收到钟表匠信息');
  ok('钟表匠：恶魔与爪牙最近距离本地自动结算，说书人端仅显示');

  // 占卜师：选两人问其中是否有恶魔 → 本地自动结算，needsST=false，结果进技能动态
  const g2 = nightGame(ROLES);
  g2.night = { stepIndex: 0, steps: [{ step: 'fortune_teller', label: '占卜师' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.nightAutoRun(g2);
  assert(g2.night.awaiting && g2.night.awaiting.playerId === 'P1' && g2.night.awaiting.stage === 'confirm', '占卜师也应先问是否使用技能');
  E.skipNightAction(g2, 'P1'); E.nightAutoRun(g2);
  g2.night.stepIndex = 0; g2.night.awaiting = null; g2.night.events = [];
  const g3 = nightGame(ROLES);
  g3.night = { stepIndex: 0, steps: [{ step: 'fortune_teller', label: '占卜师' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.nightAutoRun(g3);
  E.confirmNightAction(g3, 'P1');
  E.submitNightAction(g3, 'P1', ['P4', 'P5']);
  const ev3 = g3.skillEvents[g3.skillEvents.length - 1];
  assert(ev3 && ev3.playerId === 'P1' && ev3.needsST === false && /结果/.test(ev3.detail), '占卜师结果自动结算仅显示（含结果）');
  assert((g3.messages.private.P1 || []).some(m => /结果是/.test(m.text)), '玩家收到占卜师结果');
  ok('占卜师：选两名玩家问其中是否有恶魔，本地直接给答案，说书人端显示');
}

// ---------- AI 建议回复：只给短答 ----------
{
  const g = nightGame(ROLES);
  g.phase = 'day'; g.day = 2;
  g.dayState = { mode: 'speech', speechOrder: ['P1', 'P2', 'P3', 'P4', 'P5'], speechIndex: 0, speeches: [], nominations: [], currentNomination: null, executed: null };
  const s1 = E.suggestReply(g, 'P1', '角色3 是不是好人');
  assert(s1 && s1.text === '是' && s1.route === 'suggest:identity', '身份是非题直接回「是」');
  const s2 = E.suggestReply(g, 'P1', '角色4是恶魔吗');
  assert(s2 && s2.text === '是', '问恶魔直接回「是」');
  const s3 = E.suggestReply(g, 'P1', '角色2是爪牙吗');
  assert(s3 && s3.text === '是', '问爪牙直接回「是」');
  const s4 = E.suggestReply(g, 'P1', '角色3和角色5之间距离几座');
  assert(s4 && s4.text === '2 座', '两人距离只回「N 座」');
  const s5 = E.suggestReply(g, 'P1', '3号距离最近的邪恶有多远');
  assert(s5 && /^距最近邪恶：\d+ 座$/.test(s5.text), '单人距最近邪恶只回距离');
  g.night = { stepIndex: 0, steps: NIGHT_STEPS, awaiting: null, events: [], killedTonight: [], executedToday: null };
  g.phase = 'night';
  E.nightAutoRun(g);
  const s6 = E.suggestReply(g, 'P1', '现在轮到谁了');
  assert(s6 && /2号 玩家2/.test(s6.text), '当前轮次直接回当前玩家');
  ok('AI 建议回复：身份是非题 / 距离 / 当前轮次均只回短答，不写依据');

  // 没有输入时自动取该玩家最后一条提问
  E.pushPrivate(g, 'P1', '角色3 是不是好人', 'ask');
  const s7 = E.suggestReply(g, 'P1', '');
  assert(s7 && s7.text === '是', '未输入时取最后一条玩家提问给短答');
  ok('AI 建议回复：说书人未输入时自动查看该玩家最后一条提问');
}

// ---------- 玩家简报：把「要给他什么」给说书人看 ----------
{
  const g = nightGame(ROLES);
  g.night = { stepIndex: 0, steps: NIGHT_STEPS, awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.nightAutoRun(g);
  const b = E.playerBriefing(g, 'P2');
  assert(b.seat === 2 && b.roleName === '投毒者' && /下毒|中毒/.test(b.ability), '简报应含角色与技能说明');
  assert(b.derived && typeof b.derived.neighborEvilCount === 'number', '简报应含邻座 / 邪恶派生字段');
  const gv = E.getStorytellerView(g);
  assert(Array.isArray(gv.skillEvents), '说书人视图应包含技能动态');
  ok('玩家简报：角色、技能、要给他的信息与派生字段齐全');
}

console.log(`\n说书人端新特性测试通过：${passed} 项`);
