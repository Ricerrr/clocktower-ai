'use strict';
// 规则闭环回归测试：对照官方规则验证 提名/投票/待定区/处决/胜利判定/中毒醉酒/信息隔离
const assert = require('assert');
const E = require('./engine');

function gameWithRoles(roles) {
  const players = roles.map((r, i) => ({ id: 'P' + (i + 1), name: 'P' + (i + 1), profile: { level: 'veteran', strengths: [], prefersEvil: false } }));
  const g = E.createGame({ scriptId: 'trouble_brewing', players });
  g.players.forEach(p => {
    p.roleId = roles[Number(p.id.slice(1)) - 1]; // createGame 会洗牌，必须按玩家 ID 指定角色
    p.statuses=[]; p.alive = true; p.poisoned = false; p.drunk = false; p.displayedRoleId = null;
    p.protected = false; p.ghostVote = true; p.abilityUsed = false; p.masterId = null; p.promotedFrom = null;
  });
  g.phase = 'night'; g.day = 1; g.winner = null; g.winnerReason = '';
  g.night = { stepIndex: 0, steps: [], awaiting: null, events: [], killedTonight: [], executedToday: null };
  g.dayState = { mode: 'free', speechOrder: [], speechIndex: -1, speechEndsAt: null, speeches: [],
    nominations: [], currentNomination: null, executed: null, usedSlayer: false, publicActions: [],
    onBlock: null, tieFloor: null };
  g.storytellerCards = [];
  g.messages.public.length = 0;
  return g;
}
const toDay = g => { g.phase = 'day'; g.day = 2; g.dayState.mode = 'free'; };
const ROLES8 = ['mayor', 'imp', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'slayer'];

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('  ✓ ' + name); };

// 1. 票数门槛与待定区：达半数（向上取整）且唯一最高
t('8 人局 3 票不过半、4 票达门槛进入待定区（提名者默认赞成）', () => {
  const g = gameWithRoles(ROLES8); toDay(g);
  E.startNominationPhase(g);
  const n1 = E.nominate(g, 'P1', 'P2');
  assert.deepStrictEqual(Object.keys(n1.nomination.votes), ['P1'], '提名者应默认投赞成票');
  E.castVote(g, 'P3', 'P2', true); E.castVote(g, 'P4', 'P2', true);
  let s = E.settleVote(g);
  assert.strictEqual(s.yea, 3);
  assert.strictEqual(s.threshold, 4);
  assert.strictEqual(s.passed, false);
  assert.strictEqual(g.dayState.onBlock, null);

  const n2 = E.nominate(g, 'P3', 'P4');
  E.castVote(g, 'P1', 'P4', true); E.castVote(g, 'P2', 'P4', true); E.castVote(g, 'P5', 'P4', true);
  s = E.settleVote(g);
  assert.strictEqual(s.yea, 4, 'P3 自动赞成 + P1/P2/P5 赞成 = 4');
  assert.strictEqual(s.passed, true);
  assert.strictEqual(s.onBlock, true);
  assert.strictEqual(g.dayState.onBlock.nomineeId, 'P4');
});

t('同票平票 → 两人都不处决；之后必须超过平票票数才能待定', () => {
  const g = gameWithRoles(ROLES8); toDay(g);
  E.startNominationPhase(g);
  E.nominate(g, 'P1', 'P2');
  E.castVote(g, 'P3', 'P2', true); E.castVote(g, 'P4', 'P2', true); E.castVote(g, 'P5', 'P2', true);
  E.settleVote(g);
  assert.strictEqual(g.dayState.onBlock.nomineeId, 'P2'); // 4 票

  E.nominate(g, 'P2', 'P3');
  E.castVote(g, 'P1', 'P3', true); E.castVote(g, 'P4', 'P3', true); E.castVote(g, 'P5', 'P3', true);
  E.settleVote(g); // 同为 4 票
  assert.strictEqual(g.dayState.onBlock, null, '平票应清空待定区');
  assert.strictEqual(g.dayState.tieFloor, 4);

  E.nominate(g, 'P3', 'P4');
  E.castVote(g, 'P1', 'P4', true); E.castVote(g, 'P2', 'P4', true); E.castVote(g, 'P4', 'P4', true);
  E.settleVote(g); // 仍是 4 票，不应待定
  assert.strictEqual(g.dayState.onBlock, null, '未超过平票票数不得待定');

  E.nominate(g, 'P4', 'P5');
  E.castVote(g, 'P1', 'P5', true); E.castVote(g, 'P2', 'P5', true); E.castVote(g, 'P3', 'P5', true); E.castVote(g, 'P5', 'P5', true);
  const s = E.settleVote(g); // 5 票
  assert.strictEqual(s.onBlock, true);
  assert.strictEqual(g.dayState.onBlock.nomineeId, 'P5');
});

t('更高票数可取代当前待定者，低票数不能取代', () => {
  const g = gameWithRoles(ROLES8); toDay(g);
  E.startNominationPhase(g);
  E.nominate(g, 'P1', 'P2');
  E.castVote(g, 'P3', 'P2', true); E.castVote(g, 'P4', 'P2', true); E.castVote(g, 'P5', 'P2', true);
  E.settleVote(g); // P2 4 票
  E.nominate(g, 'P2', 'P3');
  E.castVote(g, 'P1', 'P3', true); E.castVote(g, 'P4', 'P3', true); E.castVote(g, 'P5', 'P3', true); E.castVote(g, 'P6', 'P3', true);
  E.settleVote(g); // P3 5 票
  assert.strictEqual(g.dayState.onBlock.nomineeId, 'P3');
  E.nominate(g, 'P3', 'P4');
  E.castVote(g, 'P1', 'P4', true); E.castVote(g, 'P5', 'P4', true); E.castVote(g, 'P6', 'P4', true);
  E.settleVote(g); // P4 4 票 < 5
  assert.strictEqual(g.dayState.onBlock.nomineeId, 'P3', '低票不得取代');
});

t('每人每天只能提名一次/被提名一次；未结算前不能发起下一项提名', () => {
  const g = gameWithRoles(ROLES8); toDay(g);
  E.startNominationPhase(g);
  E.nominate(g, 'P1', 'P2');
  assert.throws(() => E.nominate(g, 'P3', 'P4'), /尚未结束/);
  E.castVote(g, 'P3', 'P2', true); E.settleVote(g);
  assert.throws(() => E.nominate(g, 'P1', 'P3'), /已提名过一次/);
  assert.throws(() => E.nominate(g, 'P3', 'P2'), /已被提名过/);
});

// 2. 处决与结束白天
t('只能处决当前待定者；处决后白天立即结束进入夜晚（送葬者记录今日处决者）', () => {
  const g = gameWithRoles(ROLES8); toDay(g);
  E.startNominationPhase(g);
  E.nominate(g, 'P1', 'P3');
  assert.throws(() => E.finishNominations(g), /投票尚未结算/, '未结算前不能结束提名');
  E.castVote(g, 'P2', 'P3', true); E.castVote(g, 'P4', 'P3', true); E.castVote(g, 'P5', 'P3', true);
  E.settleVote(g);
  assert.throws(() => E.executeNominee(g, 'P4'), /待定区/);
  const r = E.finishNominations(g);
  assert.strictEqual(r.executed, 'P3');
  assert.strictEqual(g.phase, 'night', '处决后应立即入夜');
  assert.strictEqual(g.night.executedToday.id, 'P3');
  assert.strictEqual(g.players.find(p => p.id === 'P3').alive, false);
});

t('提名阶段无待定者（无人过半/平票）→ 今日无处决并入夜', () => {
  const g = gameWithRoles(ROLES8.slice(0, 8)); toDay(g);
  E.startNominationPhase(g);
  E.nominate(g, 'P1', 'P2'); E.settleVote(g); // 只有提名者 1 票，未达 4
  const r = E.finishNominations(g);
  assert.strictEqual(r.executed, null);
  assert.strictEqual(g.phase, 'night');
});

// 3. 死亡玩家规则
t('死亡玩家不能发起提名、可被提名；幽灵票举手即消耗（无论赞成或反对）', () => {
  const g = gameWithRoles(ROLES8); toDay(g);
  g.players.find(p => p.id === 'P6').alive = false;
  E.startNominationPhase(g);
  assert.throws(() => E.nominate(g, 'P6', 'P1'), /死亡玩家不能发起提名/);
  E.nominate(g, 'P1', 'P6');
  const n = g.dayState.currentNomination;
  // 官方：死者举手投票即失去这次投票机会（无论投赞成还是反对）
  E.castVote(g, 'P6', 'P6', false);
  assert.strictEqual(g.players.find(p => p.id === 'P6').ghostVote, false, '举手投票即消耗幽灵票');
  assert.throws(() => E.castVote(g, 'P6', 'P6', true), /幽灵票已用完/);
  assert(n);
});

t('处决一个早已死亡的待定者：不产生新死亡，仍按流程结束白天入夜', () => {
  const g = gameWithRoles(ROLES8); toDay(g);
  g.players.find(p => p.id === 'P6').alive = false;
  E.startNominationPhase(g);
  E.nominate(g, 'P1', 'P6');
  E.castVote(g, 'P2', 'P6', true); E.castVote(g, 'P3', 'P6', true); E.castVote(g, 'P4', 'P6', true);
  const s = E.settleVote(g);
  assert.strictEqual(s.passed, true);
  const r = E.finishNominations(g);
  assert.strictEqual(r.executed, 'P6');
  assert.strictEqual(g.phase, 'night');
  assert.strictEqual(g.players.filter(p => !p.alive).length, 1, '不应产生新的死亡');
});

// 4. 胜负判定
t('镇长：黎明 3 人不立即获胜；白天结束且无人被处决才获胜', () => {
  const g = gameWithRoles(ROLES8); toDay(g);
  // 仅剩 镇长(P1) + 恶魔(P2) + 镇民(P3)
  g.players.forEach(p => { p.alive = ['P1', 'P2', 'P3'].includes(p.id); });
  g.phase = 'night'; g.day = 1; g.night.steps = []; g.night.stepIndex = 0; g.night.awaiting = null; g.night.killedTonight = [];
  E.finishNight(g);
  assert.strictEqual(g.phase, 'day', '黎明时不能提前判定镇长胜利');
  assert.strictEqual(g.winner, null);
  E.endDay(g);
  assert.strictEqual(g.winner, 'good');
  assert(g.winnerReason.includes('镇长'));
  assert.strictEqual(g.phase, 'ended');
});

t('镇长：白天发生过处决则不触发；镇长中毒/醉酒也不触发', () => {
  const g1 = gameWithRoles(ROLES8); toDay(g1);
  g1.players.forEach(p => { p.alive = ['P1', 'P2', 'P3'].includes(p.id); });
  g1.dayState.executed = g1.players.find(p => p.id === 'P3');
  E.endDay(g1);
  assert.strictEqual(g1.winner, null);
  assert.strictEqual(g1.phase, 'night');

  const g2 = gameWithRoles(ROLES8); toDay(g2);
  g2.players.forEach(p => { p.alive = ['P1', 'P2', 'P3'].includes(p.id); });
  g2.players.find(p => p.id === 'P1').poisoned = true;
  E.endDay(g2);
  assert.strictEqual(g2.winner, null);
  assert.strictEqual(g2.phase, 'night');
});

t('圣徒被处决 → 邪恶立即获胜并结束对局（圣徒中毒时能力失效）', () => {
  const g = gameWithRoles(['imp', 'saint', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'slayer']); toDay(g);
  E.startNominationPhase(g);
  E.nominate(g, 'P1', 'P2');
  E.castVote(g, 'P3', 'P2', true); E.castVote(g, 'P4', 'P2', true); E.castVote(g, 'P5', 'P2', true);
  E.settleVote(g);
  E.finishNominations(g);
  assert.strictEqual(g.winner, 'evil');
  assert.strictEqual(g.phase, 'ended');
  assert(g.winnerReason.includes('圣徒'));

  const g2 = gameWithRoles(['imp', 'saint', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'slayer']); toDay(g2);
  g2.players.find(p => p.id === 'P2').poisoned = true;
  E.startNominationPhase(g2);
  E.nominate(g2, 'P1', 'P2');
  E.castVote(g2, 'P3', 'P2', true); E.castVote(g2, 'P4', 'P2', true); E.castVote(g2, 'P5', 'P2', true);
  E.settleVote(g2);
  E.finishNominations(g2);
  assert.strictEqual(g2.winner, null, '中毒的圣徒不应触发邪恶胜利');
  assert.strictEqual(g2.phase, 'night');
});

t('恶魔被处决且存活 ≥5：猩红女巫继任恶魔，游戏继续', () => {
  const g = gameWithRoles(['imp', 'scarlet_woman', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'slayer']); toDay(g);
  E.startNominationPhase(g);
  E.nominate(g, 'P3', 'P1');
  E.castVote(g, 'P4', 'P1', true); E.castVote(g, 'P5', 'P1', true); E.castVote(g, 'P6', 'P1', true);
  E.settleVote(g);
  E.finishNominations(g);
  assert.strictEqual(g.players.find(p => p.id === 'P1').alive, false);
  assert.strictEqual(g.players.find(p => p.id === 'P2').roleId, 'imp', '猩红女巫应继任为恶魔');
  assert.strictEqual(g.winner, null);
  assert.strictEqual(g.phase, 'night');
});

t('善良优先：恶魔被处决后仅剩 2 人且无继任者 → 善良获胜', () => {
  const players = Array.from({ length: 5 }, (_, i) => ({ id: 'P' + (i + 1), name: 'P' + (i + 1), profile: { level: 'veteran', strengths: [], prefersEvil: false } }));
  const g = E.createGame({ scriptId: 'trouble_brewing', players });
  const roleMap = { P1: 'imp', P2: 'scarlet_woman', P3: 'chef', P4: 'empath', P5: 'monk' };
  g.players.forEach(p => { p.roleId = roleMap[p.id]; p.alive = ['P1', 'P2', 'P3'].includes(p.id); });
  // 仅 P1(恶魔) P2(猩红女巫) P3(镇民) 存活：3 人存活 < 5，女巫不能继任
  g.phase = 'day'; g.day = 2; g.winner = null;
  g.dayState = { mode: 'nomination', speechOrder: [], speechIndex: -1, speechEndsAt: null, speeches: [], nominations: [], currentNomination: null,
    executed: null, usedSlayer: false, publicActions: [], onBlock: null, tieFloor: null };
  E.nominate(g, 'P3', 'P1');
  E.castVote(g, 'P2', 'P1', true); // P3 自动赞成 + P2 赞成 = 2 票，门槛 ceil(3/2)=2
  const s = E.settleVote(g);
  assert.strictEqual(s.passed, true);
  E.finishNominations(g);
  assert.strictEqual(g.players.find(p => p.id === 'P1').alive, false);
  assert.strictEqual(g.players.find(p => p.id === 'P2').roleId, 'scarlet_woman', '不足 5 人时不得继任');
  assert.strictEqual(g.winner, 'good', '恶魔死亡且无人继任，即使仅剩 2 人也是善良优先');
  assert.strictEqual(g.phase, 'ended');
});

// 5. 中毒/醉酒与夜晚
t('中毒持续到下一个黄昏才解除（黎明不会清除）', () => {
  const g = gameWithRoles(ROLES8);
  g.phase = 'night'; g.night.steps = []; g.night.stepIndex = 0; g.night.awaiting = null; g.night.killedTonight = [];
  g.players.find(p => p.id === 'P3').poisoned = true;
  E.finishNight(g);
  assert.strictEqual(g.players.find(p => p.id === 'P3').poisoned, true, '黎明后中毒应仍然存在');
  E.endDay(g);
  assert.strictEqual(g.players.find(p => p.id === 'P3').poisoned, false, '入夜（黄昏）应清除中毒');
});

t('中毒的投毒者仍会被唤醒并选目标，但不生效且不暴露状态', () => {
  const g = gameWithRoles(['poisoner', 'imp', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'slayer']);
  g.phase = 'night'; g.night = { stepIndex: 0, steps: [{ step: 'poison', label: '投毒者下毒' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  g.players.find(p => p.id === 'P1').poisoned = true;
  E.executeNightStep(g);
  assert(g.night.awaiting && g.night.awaiting.playerId === 'P1', '中毒的投毒者仍须被唤醒');
  E.submitNightAction(g, 'P1', ['P3']);
  assert.strictEqual(g.players.find(p => p.id === 'P3').poisoned, false, '中毒时下毒不应生效');
  assert(g.messages.private.P1.some(m => m.kind === 'night' && m.text.includes('下毒')), '仍要假装能力生效');

  const g2 = gameWithRoles(['poisoner', 'imp', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'slayer']);
  g2.phase = 'night'; g2.night = { stepIndex: 0, steps: [{ step: 'poison', label: '投毒者下毒' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.executeNightStep(g2); E.submitNightAction(g2, 'P1', ['P3']);
  assert.strictEqual(g2.players.find(p => p.id === 'P3').poisoned, true, '健康的投毒者下毒应生效');
});

t('中毒的僧侣守护无效；健康的僧侣可挡下恶魔击杀', () => {
  const g = gameWithRoles(['imp', 'monk', 'chef', 'empath', 'washerwoman', 'soldier', 'slayer', 'mayor']);
  g.phase = 'night'; g.night = { stepIndex: 0, steps: [{ step: 'monk', label: '僧侣' }, { step: 'imp_kill', label: '小恶魔' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  g.players.find(p => p.id === 'P2').poisoned = true;
  E.executeNightStep(g); E.submitNightAction(g, 'P2', ['P3']);
  assert.strictEqual(g.players.find(p => p.id === 'P3').protected, false, '中毒僧侣不应生效');
  E.executeNightStep(g); E.submitNightAction(g, 'P1', ['P3']);
  assert.strictEqual(g.players.find(p => p.id === 'P3').alive, false, '无保护目标应死亡');

  const g2 = gameWithRoles(['imp', 'monk', 'chef', 'empath', 'washerwoman', 'soldier', 'slayer', 'mayor']);
  g2.phase = 'night'; g2.night = { stepIndex: 0, steps: [{ step: 'monk', label: '僧侣' }, { step: 'imp_kill', label: '小恶魔' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.executeNightStep(g2); E.submitNightAction(g2, 'P2', ['P3']);
  E.executeNightStep(g2); E.submitNightAction(g2, 'P1', ['P3']);
  assert.strictEqual(g2.players.find(p => p.id === 'P3').alive, true, '守护有效的目标不应死亡');
});

t('中毒的猎手可以公开宣布，结果只显示「无事发生」，不得报错暴露状态', () => {
  const g = gameWithRoles(['imp', 'slayer', 'chef', 'empath', 'washerwoman', 'soldier', 'monk', 'mayor']); toDay(g);
  g.players.find(p => p.id === 'P2').poisoned = true;
  let res;
  assert.doesNotThrow(() => { res = E.usePublicAbility(g, 'P2', 'P1', '我赌你是恶魔'); });
  assert.strictEqual(res.hit, false);
  assert.strictEqual(g.players.find(p => p.id === 'P1').alive, true);
  assert.strictEqual(g.players.find(p => p.id === 'P2').abilityUsed, true);
  assert(g.messages.public.some(m => m.text.includes('无事发生') && !m.text.includes('中毒')), '公开结果不得泄露中毒');
});

t('中毒的共情者仍获得信息，但为符合格式的错误信息且不由玩家自行发现', () => {
  const g = gameWithRoles(['empath', 'imp', 'chef', 'washerwoman', 'monk', 'soldier', 'slayer', 'mayor']);
  g.players.find(p => p.id === 'P1').poisoned = true;
  g.phase = 'night'; g.night = { stepIndex: 0, steps: [{ step: 'empath', label: '共情者' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.executeNightStep(g);
  const msg = g.messages.private.P1.filter(m => m.kind === 'night').pop().text;
  const aliveBySeat = g.players.filter(p => p.alive).sort((a, b) => a.seat - b.seat);
  const idx = aliveBySeat.findIndex(p => p.id === 'P1');
  const nb = [aliveBySeat[(idx - 1 + aliveBySeat.length) % aliveBySeat.length], aliveBySeat[(idx + 1) % aliveBySeat.length]];
  const trueCount = nb.filter(p => g.script.characters[p.roleId].alignment === 'evil').length;
  assert(msg.includes('共情者'), '仍应给出信息');
  assert(!msg.includes(`有 ${trueCount} 名邪恶玩家`), `中毒时必须给错误数字（真值 ${trueCount}）：` + msg);
});

t('夜晚未按顺序执行完不能进入黎明', () => {
  const g = gameWithRoles(ROLES8);
  g.phase = 'night'; g.night = { stepIndex: 0, steps: [{ step: 'chef', label: '厨师' }, { step: 'empath', label: '共情者' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  assert.throws(() => E.finishNight(g), /尚未执行完毕/);
});

// 6. 信息隔离与状态保密
t('玩家视图不含配角报告、不含自己/他人的中毒醉酒字段，酒鬼看到假身份', () => {
  const g = gameWithRoles(['imp', 'poisoner', 'washerwoman', 'chef', 'empath', 'monk', 'soldier', 'drunk']); toDay(g);
  const drunk = g.players.find(p => p.id === 'P8');
  drunk.drunk = true; drunk.displayedRoleId = 'chef';
  const view = E.getPlayerView(g, 'P8');
  const raw = JSON.stringify(view);
  assert.strictEqual(view.me.role.id, 'chef', '酒鬼应看到假身份');
  assert(!raw.includes('assignmentReport'), '玩家视图不得包含配角报告');
  assert(!raw.includes('seatingAdvice'), '玩家视图不得包含座次建议');
  assert(!/"poisoned"|"drunk"/.test(raw), '玩家视图不得暴露中毒/醉酒字段');
  assert(!raw.includes('"roleId"'), '玩家视图不得包含他人 roleId');
  const v2 = E.getPlayerView(g, 'P3');
  assert(!/"poisoned"|"drunk"/.test(JSON.stringify(v2)));
});

t('问答不确认玩家是否中毒/醉酒，不泄露他人身份', () => {
  const g = gameWithRoles(ROLES8); toDay(g);
  const a = E.askStoryteller(g, 'P3', '我是不是中毒了？');
  assert(a.includes('不会告知'), '不得确认玩家中毒状态：' + a);
  assert(!/你(已经)?(中毒|醉酒)/.test(a.replace('是否中毒或醉酒', '')), '回答不得断定其状态');
  const b = E.askStoryteller(g, 'P3', '3号是不是恶魔？');
  assert(b.includes('不能透露'));
});

t('邪恶阵营互认与群聊：7 人及以上正常互认；5–6 人局按官方小人数局规则互不知情', () => {
  const mk = n => {
    const players = Array.from({ length: n }, (_, i) => ({ id: 'P' + (i + 1), name: 'P' + (i + 1), profile: { level: 'veteran', strengths: [], prefersEvil: false } }));
    return E.createGame({ scriptId: 'trouble_brewing', players });
  };
  // ---- 6 人局：官方 Teensyville —— 邪恶阵营互不知情，群聊不开，视图不泄露 ----
  const g6 = mk(6);
  E.executeNightStep(g6);
  assert.strictEqual(g6.evilChatOpen, false, '5–6 人局按官方规则不开放邪恶群聊');
  const evil6 = g6.players.filter(p => g6.script.characters[p.roleId].alignment === 'evil');
  assert(!evil6.some(p => (g6.messages.private[p.id] || []).some(m => m.text.includes('邪恶阵营'))),
    '5–6 人局邪恶玩家不应收到互认信息');
  const evilView6 = E.getPlayerView(g6, evil6[0].id);
  assert(evilView6.evilMembers === null && evilView6.evilChat === null, '5–6 人局邪恶玩家视图不得包含队友角色与群聊');
  const good6 = g6.players.find(p => g6.script.characters[p.roleId].alignment === 'good');
  const goodView6 = E.getPlayerView(g6, good6.id);
  assert(goodView6.evilChat === null && goodView6.evilMembers === null, '善良玩家不得看到邪恶群聊与队友角色');

  // ---- 8 人局：正常互认 ----
  const g8 = mk(8);
  E.executeNightStep(g8);
  assert.strictEqual(g8.evilChatOpen, true);
  const evil8 = g8.players.filter(p => g8.script.characters[p.roleId].alignment === 'evil');
  assert(evil8.every(p => g8.messages.private[p.id].some(m => m.text.includes('邪恶阵营'))), '邪恶玩家应收到阵营互认信息');
  const evilView8 = E.getPlayerView(g8, evil8[0].id);
  assert(Array.isArray(evilView8.evilMembers) && evilView8.evilMembers.some(m => m.roleName), '邪恶玩家视图应直接包含队友角色');
  const demon = g8.players.find(p => g8.script.characters[p.roleId].type === 'demon');
  assert(g8.messages.private[demon.id].some(m => m.text.includes('你的爪牙')), '恶魔应得知爪牙');
});

t('酒鬼的假身份不在场时，仍会被按假身份“唤醒”并得到假信息', () => {
  const g = gameWithRoles(['imp', 'poisoner', 'washerwoman', 'empath', 'monk', 'soldier', 'slayer', 'mayor']);
  const drunk = g.players.find(p => p.id === 'P8');
  drunk.roleId = 'drunk'; drunk.drunk = true; drunk.displayedRoleId = 'chef';
  g.phase = 'night';
  g.night = { stepIndex: 0, steps: [{ step: 'chef', label: '厨师' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.executeNightStep(g);
  const msgs = g.messages.private.P8.filter(m => m.kind === 'night');
  assert(msgs.some(m => m.text.includes('厨师')), '酒鬼应按假身份收到厨师信息');
  assert.strictEqual(g.night.stepIndex, 1);
});

t('死亡玩家失去能力：已死亡的贞洁者被提名不会触发处决', () => {
  const g = gameWithRoles(['imp', 'virgin', 'chef', 'empath', 'washerwoman', 'soldier', 'monk', 'mayor']); toDay(g);
  g.players.find(p => p.id === 'P2').alive = false;
  E.startNominationPhase(g);
  const r = E.nominate(g, 'P3', 'P2');
  assert(!r.virgin, '死亡贞洁者不应触发能力');
  assert.strictEqual(g.players.find(p => p.id === 'P3').alive, true);
  assert.strictEqual(g.dayState.nominations.length, 1);
});

t('僧侣不能守护自己；占卜师允许两次选同一人（官方：可选同一人两次）', () => {
  const g = gameWithRoles(['imp', 'monk', 'chef', 'empath', 'fortune_teller', 'soldier', 'slayer', 'mayor']);
  g.phase = 'night'; g.night = { stepIndex: 0, steps: [{ step: 'monk', label: '僧侣' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.executeNightStep(g);
  assert.throws(() => E.submitNightAction(g, 'P2', ['P2']), /不能选择自己/);
  g.phase = 'night'; g.night = { stepIndex: 0, steps: [{ step: 'fortune_teller', label: '占卜师' }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  E.executeNightStep(g);
  assert.doesNotThrow(() => E.submitNightAction(g, 'P5', ['P1', 'P1']), '官方允许占卜师两次选同一人');
});

console.log(`\n规则闭环回归测试通过：${passed} 项`);

{
 const g=gameWithRoles(['slayer','imp','scarlet_woman','chef','empath']);
 g.director={}; toDay(g);
 const p=i=>g.players.find(x=>x.id==='P'+i);
 E.usePublicAbility(g,p(1).id,p(2).id,'',{claim:'slayer'});
 assert.equal(p(3).roleId,'imp');
 assert(!/继任|转移|邪恶仍在延续|猩红女巫/.test(JSON.stringify(g.messages.public)));
 assert.equal(E.getPlayerView(g,p(3).id).evilMembers,null);
}
{
 const g=gameWithRoles(ROLES8);g.director={fast:true};toDay(g);E.startNominationPhase(g);
 for(const i of [1,3]){
  const id='P'+(i+1);
  const n=E.nominate(g,'P'+i,id).nomination;
  assert.equal(Object.keys(n.votes).length,0);
  for(const v of ['P1','P2','P3','P4'])E.castVote(g,v,id,true);
  E.settleVote(g);
 }
 assert.equal(g.dayState.onBlock,null);
 E.nominate(g,'P5','P6');require('./autohost').step(g);
 assert(g.messages.public.at(-1).text.includes('5 票可暂列'));
}
console.log('PASS: private succession and tie announcement');
