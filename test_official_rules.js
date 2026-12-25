'use strict';
// 官方规则合规测试：逐条对照官方 wiki（Blood on the Clocktower Wiki / 钟楼百科）校验
// 渡鸦看守者 / 幽灵票 / 造谣者 / 死亡与持续效果 / 注册 / 恶魔情报 / 送葬者 / 占卜师 / 镇长 / 夜序 / 猩红女巫
const assert = require('assert');
const E = require('./engine');

function gameWithRoles(roles, scriptId = 'trouble_brewing') {
  const players = roles.map((r, i) => ({ id: 'P' + (i + 1), name: 'P' + (i + 1), profile: { level: 'veteran', strengths: [], prefersEvil: false } }));
  const g = E.createGame({ scriptId, players });
  g.players.forEach(p => {
    p.roleId = roles[Number(p.id.slice(1)) - 1];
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
  return g;
}
const toDay = g => { g.phase = 'day'; g.day = 2; g.dayState.mode = 'free'; };
const nightStep = (g, step, label) => {
  g.phase = 'night';
  g.night = { stepIndex: 0, steps: [{ step, label: label || step }], awaiting: null, events: [], killedTonight: [], executedToday: null };
  return E.executeNightStep(g);
};
// 需要指定「今夜死亡名单」的步骤（如渡鸦看守者）
const nightStepWithDeaths = (g, step, killedIds, label) => {
  g.phase = 'night';
  g.night = { stepIndex: 0, steps: [{ step, label: label || step }], awaiting: null, events: [], killedTonight: killedIds.slice(), executedToday: null };
  return E.executeNightStep(g);
};
const privText = (g, pid) => (g.messages.private[pid] || []).map(m => m.text).join('\n');

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log('  ✓ ' + name); };

// ---------------------------------------------------------------- 渡鸦看守者
t('渡鸦看守者：夜晚死亡即被唤醒（中毒/醉酒也要唤醒），且可以选择死者', () => {
  const g = gameWithRoles(['imp', 'ravenkeeper', 'chef', 'empath', 'monk', 'soldier', 'slayer', 'mayor']);
  const rk = g.players.find(p => p.id === 'P2');
  rk.alive = false;
  // 中毒也不影响唤醒
  E.addStatus(g, rk, 'poisoned', { source: 'poisoner' });
  const r = nightStepWithDeaths(g, 'ravenkeeper', [rk.id], '渡鸦看守者');
  assert.strictEqual(r.awaiting, rk.id, '渡鸦看守者夜晚死亡应被唤醒');
  const opts = g.night.awaiting.options.map(o => o.id);
  assert(opts.includes('P3'), '渡鸦看守者可以选择死者');
  assert(opts.includes('P1'), '渡鸦看守者可以选择存活玩家');
});

t('渡鸦看守者：中毒时信息为假身份，健康时为真实身份', () => {
  const mk = poisoned => {
    const g = gameWithRoles(['imp', 'ravenkeeper', 'chef', 'empath', 'monk', 'soldier', 'slayer', 'mayor']);
    const rk = g.players.find(p => p.id === 'P2');
    rk.alive = false;
    if (poisoned) E.addStatus(g, rk, 'poisoned', { source: 'poisoner' });
    nightStepWithDeaths(g, 'ravenkeeper', [rk.id], '渡鸦看守者');
    E.submitNightAction(g, rk.id, ['P3']);
    return privText(g, rk.id);
  };
  const good = mk(false);
  assert(/渡鸦看守者/.test(good) && /厨师/.test(good), '健康时应得到真实身份：' + good);
  const bad = mk(true);
  assert(/真实身份是【/.test(bad) && !/【厨师】/.test(bad), '中毒时必须给假身份：' + bad);
});

// ---------------------------------------------------------------- 幽灵票
t('幽灵票：举手即消耗（投反对票同样失去投票机会）', () => {
  const g = gameWithRoles(['imp', 'chef', 'empath', 'monk', 'soldier', 'slayer', 'mayor', 'washerwoman']);
  toDay(g);
  g.players.find(p => p.id === 'P6').alive = false;
  E.startNominationPhase(g);
  E.nominate(g, 'P1', 'P6');
  E.castVote(g, 'P6', 'P6', false);
  assert.strictEqual(g.players.find(p => p.id === 'P6').ghostVote, false, '举手投票即消耗幽灵票');
  assert.throws(() => E.castVote(g, 'P6', 'P6', true), /幽灵票已用完/);
});

// ---------------------------------------------------------------- 造谣者
t('造谣者：每天只能声明一次（跨天可再用）', () => {
  // 造谣者在「墓园无名」剧本（bad_moon_rising / tomb_of_unnamed）
  const g = gameWithRoles(['gossip', 'empath', 'soldier', 'fisherman', 'cannibal', 'psychopath', 'po'], 'tomb_of_unnamed');
  toDay(g);
  E.usePublicAbility(g, 'P1', '', '3号是恶魔');
  assert.throws(() => E.usePublicAbility(g, 'P1', '', '4号是恶魔'), /今天你已经用过造谣者/);
  g.day = 3;
  assert.doesNotThrow(() => E.usePublicAbility(g, 'P1', '', '4号是恶魔'), '换一天可再次声明');
});

// ---------------------------------------------------------------- 死亡与持续效果
t('投毒者死亡 → 其投下的毒立即失效；僧侣死亡 → 守护立即结束', () => {
  const g = gameWithRoles(['imp', 'poisoner', 'monk', 'chef', 'empath', 'soldier', 'slayer', 'mayor']);
  const victim = g.players.find(p => p.id === 'P4');
  const monk = g.players.find(p => p.id === 'P3');
  E.addStatus(g, victim, 'poisoned', { source: 'poisoner', sourceId: 'P2' });
  E.addStatus(g, victim, 'protected', { source: 'monk', sourceId: 'P3' });
  assert.strictEqual(victim.poisoned, true);
  E.killPlayer(g, g.players.find(p => p.id === 'P2')); // 投毒者死亡
  assert.strictEqual(victim.poisoned, false, '投毒者死后毒立即失效');
  E.killPlayer(g, monk); // 僧侣死亡
  assert.strictEqual(victim.protected, false, '僧侣死后守护立即结束');
});

t('状态到期：守护在黎明清除，中毒到下一个黄昏才清除', () => {
  const g = gameWithRoles(['imp', 'poisoner', 'monk', 'chef', 'empath', 'soldier', 'slayer', 'mayor']);
  E.addStatus(g, g.players[3], 'poisoned', { source: 'poisoner', sourceId: 'P2' });
  E.addStatus(g, g.players[3], 'protected', { source: 'monk', sourceId: 'P3' });
  g.phase = 'night';
  g.night.steps = []; g.night.stepIndex = 0;
  E.finishNight(g);
  assert.strictEqual(g.players[3].protected, false, '守护黎明结束');
  assert.strictEqual(g.players[3].poisoned, true, '中毒持续到下一个黄昏');
  E.beginNight(g, false);
  assert.strictEqual(g.players[3].poisoned, false, '入夜（黄昏）时毒失效');
});

// ---------------------------------------------------------------- 注册
t('隐士 / 间谍的注册由说书人裁定（默认：隐士算邪恶、间谍算善良、隐士不算恶魔）', () => {
  const g = gameWithRoles(['imp', 'recluse', 'spy', 'chef', 'empath', 'monk', 'soldier', 'slayer']);
  const rec = g.players.find(p => p.id === 'P2');
  const spy = g.players.find(p => p.id === 'P3');
  assert.strictEqual(E.registersAsEvil(g, rec), true, '隐士默认被当作邪恶');
  assert.strictEqual(E.registersAsDemon(g, rec), false, '隐士默认不算恶魔（可由说书人指定）');
  assert.strictEqual(E.registersAsEvil(g, spy), false, '间谍默认被当作善良');
  // 说书人裁定：把间谍登记为邪恶爪牙、把隐士登记为恶魔
  E.setRegistration(g, spy.id, { align: 'evil' });
  E.setRegistration(g, rec.id, { demon: true });
  assert.strictEqual(E.registersAsEvil(g, spy), true);
  assert.strictEqual(E.registersAsDemon(g, rec), true);
  E.setRegistration(g, spy.id, null);
  assert.strictEqual(E.registersAsEvil(g, spy), false, '清除注册后回到默认');
});

// ---------------------------------------------------------------- 恶魔情报 / 小人数局
// 官方依据：Behind the Curtain #6: The Teensyville Fair
//   "The evil team does not learn who each other are. The Demon does not get three not-in-play good characters as bluffs."
t('5–6 人局（Teensyville）：邪恶阵营互不知情，恶魔没有伪装', () => {
  const small = gameWithRoles(['imp', 'poisoner', 'chef', 'empath', 'washerwoman']);
  small.night.steps = [{ step: 'minion_group', label: '互认' }, { step: 'imp_info', label: '恶魔情报' }];
  small.night.stepIndex = 0;
  E.executeNightStep(small);
  E.executeNightStep(small);
  // 互认步骤不发任何互认私信
  assert.strictEqual(privText(small, 'P1'), '', '小人数局恶魔不应收到互认私信：' + privText(small, 'P1'));
  assert.strictEqual(privText(small, 'P2'), '', '小人数局爪牙不应收到互认私信：' + privText(small, 'P2'));
  // 恶魔没有三个伪装
  assert(!/【首夜·恶魔情报】/.test(privText(small, 'P1')), '不足 7 人不给恶魔伪装');
  // 邪恶群聊不开（开了等于直接互认）
  assert.strictEqual(small.evilChatOpen, false, '小人数局邪恶群聊应关闭');
  // 视图层同步：玩家看不到队友与群聊
  const demonView = E.getPlayerView(small, 'P1');
  assert.strictEqual(demonView.evilMembers, null, '小人数局玩家视图不应下发队友');
  assert.strictEqual(demonView.evilChat, null, '小人数局玩家视图不应下发邪恶群聊');

  // 7 人及以上：正常互认
  const big = gameWithRoles(['imp', 'poisoner', 'chef', 'empath', 'washerwoman', 'soldier', 'slayer']);
  big.night.steps = [{ step: 'minion_group', label: '互认' }, { step: 'imp_info', label: '恶魔情报' }];
  big.night.stepIndex = 0;
  E.executeNightStep(big);
  E.executeNightStep(big);
  const bigPriv = privText(big, 'P1');
  assert(/【首夜·恶魔情报】/.test(bigPriv), '7 人及以上给恶魔伪装');
  assert(/你的爪牙：/.test(bigPriv), '7 人及以上恶魔知道爪牙是谁');
  assert(/你的恶魔是/.test(privText(big, 'P2')), '7 人及以上爪牙知道恶魔是谁');
  assert.strictEqual(big.evilChatOpen, true, '7 人及以上邪恶群聊应开启');
  assert.ok(E.getPlayerView(big, 'P1').evilMembers, '7 人及以上玩家视图应下发队友');
});

t('5–6 人局：问答层不确认也不否认「谁是爪牙 / 谁是恶魔」（官方口径：你不知道）', () => {
  const g = gameWithRoles(['imp', 'poisoner', 'chef', 'empath', 'washerwoman']);
  const demonAsk = E.answerIdentityQuestion(g, 'P1', '谁是爪牙');
  assert(demonAsk.handled, '恶魔问谁是爪牙应由本地处理');
  assert(/不足 7 人/.test(demonAsk.answer) && /互不知情/.test(demonAsk.answer),
    '恶魔应得到「官方规则下你不知道」的回答：' + demonAsk.answer);
  assert(!/不是爪牙/.test(demonAsk.answer), '不能对邪恶队友说「那不是爪牙」：' + demonAsk.answer);
  const minionAsk = E.answerIdentityQuestion(g, 'P2', '谁是恶魔');
  assert(/互不知情/.test(minionAsk.answer), '爪牙应得到「官方规则下你不知道」的回答：' + minionAsk.answer);
  assert(!/不是恶魔/.test(minionAsk.answer), '不能对邪恶队友说「那不是恶魔」：' + minionAsk.answer);
});

t('邪恶开局信息模式可切到「全人数互认」（产品模式）', () => {
  const g = gameWithRoles(['imp', 'poisoner', 'chef', 'empath', 'washerwoman']);
  g.settings.evilInfoMode = 'full';
  g.night.steps = [{ step: 'minion_group', label: '互认' }];
  g.night.stepIndex = 0;
  E.executeNightStep(g);
  const demonPriv = privText(g, 'P1');
  assert(/你的爪牙：/.test(demonPriv), '产品模式下恶魔知道爪牙：' + demonPriv);
  const minionPriv = privText(g, 'P2');
  assert(/你的恶魔是/.test(minionPriv), '产品模式下爪牙知道恶魔：' + minionPriv);
  assert.strictEqual(g.evilChatOpen, true, '产品模式下邪恶群聊应开启');
  assert.ok(E.getPlayerView(g, 'P1').evilMembers, '产品模式下玩家视图应下发队友');
  // 切换接口
  const r = E.setEvilInfoMode(g, 'official');
  assert.strictEqual(r.evilInfoMode, 'official');
  assert.strictEqual(r.mutualKnowledge, false);
  assert.strictEqual(g.evilChatOpen, false, '切回官方口径后群聊应关闭');
});

t('两条提问路径口径一致（/ask 与 /ai/ask 都走权限网关）', () => {
  const small = gameWithRoles(['imp', 'poisoner', 'chef', 'empath', 'washerwoman']);
  // 官方口径：小人数局恶魔问「谁是爪牙」→ 回答「你不知道」，而不是「不是爪牙」
  const a1 = E.askStoryteller(small, 'P1', '谁是爪牙？', true);
  assert(/互不知情/.test(a1), 'askStoryteller 应走权限网关给出官方口径回答：' + a1);
  assert(!/不是爪牙/.test(a1), '不能对邪恶队友说「那不是爪牙」：' + a1);
  // 善良方同样被拒绝，但文案来自权限网关
  const a2 = E.askStoryteller(small, 'P3', '谁是恶魔？', true);
  assert(/隐藏信息|不能透露/.test(a2), '善良方应被拒绝：' + a2);
  // 产品口径：恶魔能问到爪牙是谁
  const full = gameWithRoles(['imp', 'poisoner', 'chef', 'empath', 'washerwoman']);
  full.settings.evilInfoMode = 'full';
  full.night.steps = [{ step: 'minion_group', label: '互认' }];
  full.night.stepIndex = 0;
  E.executeNightStep(full);
  const a3 = E.askStoryteller(full, 'P1', '谁是爪牙？', true);
  assert(/爪牙是/.test(a3) && /P2/.test(a3), '产品模式下 askStoryteller 也应能答出爪牙：' + a3);
});

// ---------------------------------------------------------------- 送葬者
t('送葬者：只学「今天真的被处决而死」的人；处决早已死亡者不算', () => {
  const g = gameWithRoles(['imp', 'undertaker', 'chef', 'empath', 'monk', 'soldier', 'slayer', 'mayor']);
  toDay(g);
  E.startNominationPhase(g);
  E.nominate(g, 'P1', 'P6'); // P6 早已死亡
  g.players.find(p => p.id === 'P6').alive = false;
  E.castVote(g, 'P2', 'P6', true); E.castVote(g, 'P3', 'P6', true); E.castVote(g, 'P4', 'P6', true);
  E.settleVote(g);
  E.finishNominations(g);
  g.phase = 'night';
  g.night.steps = [{ step: 'undertaker', label: '送葬者' }]; g.night.stepIndex = 0;
  E.executeNightStep(g);
  const txt = privText(g, 'P2');
  assert(/无人被处决/.test(txt), '处决早已死亡者 → 送葬者学不到任何人：' + txt);
});

// ---------------------------------------------------------------- 占卜师
t('占卜师：可以两次选同一人', () => {
  const g = gameWithRoles(['imp', 'fortune_teller', 'chef', 'empath', 'monk', 'soldier', 'slayer', 'mayor']);
  nightStep(g, 'fortune_teller', '占卜师');
  assert.doesNotThrow(() => E.submitNightAction(g, 'P2', ['P3', 'P3']));
  assert(/P3/.test(privText(g, 'P2')));
});

// ---------------------------------------------------------------- 恶魔攻击死者 / 镇长代死
t('恶魔可以攻击已死亡的玩家——今晚无人死亡', () => {
  const g = gameWithRoles(['imp', 'chef', 'empath', 'monk', 'soldier', 'slayer', 'mayor', 'washerwoman']);
  const dead = g.players.find(p => p.id === 'P3');
  dead.alive = false;
  nightStep(g, 'imp_kill', '小恶魔');
  E.submitNightAction(g, 'P1', ['P3']);
  assert.strictEqual(g.night.killedTonight.length, 0, '攻击死者不产生死亡');
  assert(/无人死亡/.test(g.night.events.join('|')), g.night.events.join('|'));
});

t('镇长夜里将死：由说书人裁定代死；默认由他人代死，指定后按指定执行', () => {
  const mk = () => gameWithRoles(['imp', 'mayor', 'chef', 'empath', 'monk', 'soldier', 'slayer', 'washerwoman']);
  // 默认：镇长存活，由一名合法玩家代死
  let g = mk();
  nightStep(g, 'imp_kill', '小恶魔');
  E.submitNightAction(g, 'P1', ['P2']);
  assert.strictEqual(g.players.find(p => p.id === 'P2').alive, true, '默认镇长不死');
  assert.strictEqual(g.night.killedTonight.length, 1, '由他人代死');
  // 说书人裁定：镇长本人死亡
  g = mk();
  nightStep(g, 'imp_kill', '小恶魔');
  E.setMayorChoice(g, { mayorDies: true });
  E.submitNightAction(g, 'P1', ['P2']);
  assert.strictEqual(g.players.find(p => p.id === 'P2').alive, false, '指定后镇长死亡');
  // 说书人裁定：指定某玩家代死
  g = mk();
  nightStep(g, 'imp_kill', '小恶魔');
  E.setMayorChoice(g, { targetId: 'P5' });
  E.submitNightAction(g, 'P1', ['P2']);
  assert.strictEqual(g.players.find(p => p.id === 'P2').alive, true);
  assert.strictEqual(g.players.find(p => p.id === 'P5').alive, false, '指定的人代死');
});

// ---------------------------------------------------------------- 猩红女巫 / 夜序
t('猩红女巫：恶魔死后存活 ≥4 人（即死前 ≥5 人）才继任', () => {
  const g = gameWithRoles(['imp', 'scarlet_woman', 'chef', 'empath', 'monk', 'soldier', 'slayer', 'mayor']);
  // 只剩 4 人存活：恶魔死 → 死后存活 3 → 不继任，善良获胜
  g.players.filter(p => !['P1', 'P2', 'P3', 'P4'].includes(p.id)).forEach(p => { p.alive = false; });
  const ok = E.tryScarletWoman(g);
  assert.strictEqual(ok, false, '恶魔死时存活不足 5 人 → 猩红女巫不继任');
  assert.strictEqual(g.players.find(p => p.id === 'P2').roleId, 'scarlet_woman');
});

t('夜序：首夜 互认→恶魔情报→投毒→洗衣妇…；其它夜 投毒→僧侣→猩红女巫→小恶魔', () => {
  const script = E.getScript('trouble_brewing');
  const first = script.nightOrder.first.map(s => s.step);
  assert.deepStrictEqual(first, ['minion_group', 'imp_info', 'poison', 'washerwoman', 'librarian', 'investigator',
    'chef', 'empath', 'fortune_teller', 'butler', 'spy'], '首夜顺序不符官方');
  const other = script.nightOrder.other.map(s => s.step);
  assert.deepStrictEqual(other, ['poison', 'monk', 'scarlet_woman', 'imp_kill', 'ravenkeeper', 'undertaker',
    'empath', 'fortune_teller', 'butler', 'spy'], '其它夜顺序不符官方');
});

t('胜负：仅剩 2 名存活且恶魔存活 → 邪恶获胜；3 人时游戏继续', () => {
  const g = gameWithRoles(['imp', 'chef', 'empath', 'monk', 'soldier', 'slayer', 'mayor', 'washerwoman']);
  g.players.filter(p => !['P1', 'P2', 'P3'].includes(p.id)).forEach(p => { p.alive = false; });
  assert.strictEqual(E.checkWin(g), null, '3 人存活时游戏继续');
  g.players.find(p => p.id === 'P3').alive = false;
  assert.strictEqual(E.checkWin(g), 'evil', '仅剩 2 人时邪恶获胜');
});

console.log(`\n官方规则合规测试通过：${passed} 项`);
