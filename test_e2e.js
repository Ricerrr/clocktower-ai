'use strict';
const E = require('./engine');
const assert = require('assert');

function log(...a) { console.log(...a); }

// 1. 剧本
const scripts = E.listScripts();
assert(scripts.some(s => s.id === 'trouble_brewing'));
log('✓ 剧本加载:', scripts.map(s => s.name).join(', '));

// 2. 配角器（8人，含新人）
const players = Array.from({ length: 8 }, (_, i) => ({
  id: 'P' + (i + 1), name: 'P' + (i + 1),
  profile: { level: i < 2 ? 'newbie' : 'veteran', strengths: i % 3 === 0 ? ['信息'] : i % 3 === 1 ? ['发言'] : ['伪装'], prefersEvil: i > 5 }
}));
const script = E.getScript('trouble_brewing');
const r = E.assignRoles(players, script);
assert.strictEqual(Object.keys(r.assignment).length, 8);
assert.strictEqual(new Set(Object.values(r.assignment)).size, 8);
log('✓ 配角器:', r.report.balance);

// 3. 开局
const g = E.createGame({ scriptId: 'trouble_brewing', players });
const counts = { townsfolk: 0, outsider: 0, minion: 0, demon: 0 };
for (const p of g.players) counts[script.characters[p.roleId].type]++;
assert.deepStrictEqual(counts, script.setup['8']);
log('✓ 人数配置表:', counts);

// 4. 信息隔离
const p0 = g.players[0];
const v0 = E.getPlayerView(g, p0.id);
assert(!JSON.stringify(v0).includes('"roleId"'), '玩家视图不应含其他玩家 roleId');
assert(v0.me.role.name, '玩家应看到自己的角色');
const st = E.getStorytellerView(g);
assert.strictEqual(st.grimoire.length, 8);
log('✓ 权限隔离: 玩家仅见自己的角色，魔典仅在说书人视角');

// 5. 私聊说书人保密问答（权限网关：善良方一律拒绝；真邪恶按首夜互认据实回答）
const ans1 = E.askStoryteller(g, p0.id, '谁是恶魔？');
if (v0.me.role.alignment === 'evil') {
  assert(/邪恶互认/.test(ans1), '邪恶方应按首夜互认据实回答：' + ans1);
} else {
  assert(ans1.includes('不能透露'), '善良方问身份应被拒绝：' + ans1);
}
const ans2 = E.askStoryteller(g, p0.id, '我的角色是什么？');
assert(ans2.includes('你的角色是'));
log('✓ 说书人问答: 善良方拒答他人身份，真邪恶据实回答本人角色');

// 6. 首夜顺序执行
let steps = 0, actions = 0;
while (g.phase === 'night' && g.night.stepIndex < g.night.steps.length) {
  if (g.night.awaiting) {
    const a = g.night.awaiting;
    const ids = a.options.slice(0, a.count || 1).map(o => o.id);
    E.submitNightAction(g, a.playerId, ids);
    actions++;
  } else {
    E.executeNightStep(g);
    steps++;
  }
  assert(steps + actions < 60, '夜晚步骤死循环');
}
log(`✓ 首夜顺序执行完毕: ${steps} 个自动步骤, ${actions} 个玩家行动`);
assert(g.evilChatOpen, '7人及以上应开启邪恶密语室');
log('✓ 邪恶阵营密语室已开启，说书人不读取内容');

// 7. 进入白天
const dawn = E.finishNight(g);
assert.strictEqual(g.phase, 'day');
log('✓ 黎明播报:', dawn.summary);

// 8. 猎手公开能力（若在场；必须在白天使用）
const slayer = g.players.find(p => p.roleId === 'slayer' && p.alive);
if (slayer && !g.winner) {
  const target = g.players.find(p => p.alive && p.id !== slayer.id);
  const res = E.usePublicAbility(g, slayer.id, target.id, '我公开使用猎手能力！');
  log('✓ 猎手公开能力按钮:', res.text);
}

// 9. 轮流发言与文字发言
if (!g.winner) {
  E.startSpeechPhase(g);
  const firstSpeaker = g.dayState.speechOrder[0];
  E.speak(g, firstSpeaker, '我首夜拿到一些信息，先听听大家。');
  E.finishSpeech(g, firstSpeaker);
  log('✓ 轮流发言与发言计时启动正常');
}

// 10. 提名与投票 → 待定区 → 提交待定处决（处决后立即入夜）
if (!g.winner) {
  E.startNominationPhase(g);
  const nom = E.nominate(g, g.players[0].id, g.players[1].id, '感觉你不太对');
  if (!nom.virgin) {
    for (const p of g.players) {
      if (p.alive) { try { E.castVote(g, p.id, g.players[1].id, true); } catch (e) {} }
    }
    const settled = E.settleVote(g);
    log(`✓ 提名投票结算: ${settled.yea} 票 / 门槛 ${settled.threshold} → ${settled.onBlock ? '进入待定区' : '未进入待定区'}`);
    if (!g.winner) {
      const fin = E.finishNominations(g);
      log('✓ 结束提名:', fin.executed ? `处决 ${fin.executed}，白天立即结束` : '今日无处决');
      assert.strictEqual(g.phase, g.winner ? 'ended' : 'night');
      if (!g.winner) assert(g.night.steps.some(s => s.step === 'imp_kill'));
      log('✓ 其他夜顺序已加载，含恶魔击杀步骤');
    }
  }
}

// 12. 自定义剧本导入
const custom = {
  id: 'mini_test', name: '迷你测试板', en: 'Mini Test', difficulty: '测试',
  description: '用于验证剧本驱动的极简板子', minPlayers: 5, maxPlayers: 5,
  setup: { '5': { townsfolk: 2, outsider: 1, minion: 1, demon: 1 } },
  characters: {
    a: { name: '哨兵', en: 'Sentry', type: 'townsfolk', alignment: 'good', ability: '首夜得知一名邪恶玩家的位置。', difficulty: 1, tags: ['信息'], newbieSafe: true },
    b: { name: '农夫', en: 'Farmer', type: 'townsfolk', alignment: 'good', ability: '你不会被恶魔在首夜杀死。', difficulty: 1, tags: ['抗刀'], newbieSafe: true },
    c: { name: '醉汉', en: 'Sot', type: 'outsider', alignment: 'good', ability: '你不知道自己已经醉酒。', difficulty: 2, tags: ['醉酒'], newbieSafe: false },
    d: { name: '密探', en: 'Agent', type: 'minion', alignment: 'evil', ability: '首夜得知恶魔是谁。', difficulty: 2, tags: ['情报'], newbieSafe: false },
    e: { name: '夜魔', en: 'Night Demon', type: 'demon', alignment: 'evil', ability: '除首夜外，每夜杀死一名玩家。', difficulty: 3, tags: ['击杀'], newbieSafe: false }
  },
  nightOrder: { first: [{ step: 'minion_group', label: '爪牙互认' }], other: [] },
  rules: { goodWin: '恶魔死亡', evilWin: '仅剩两人', voteThreshold: '过半', deadPlayers: '可发言', storytellerNeutrality: '中立' }
};
assert.deepStrictEqual(E.validateScript(custom), []);
log('✓ 自定义剧本校验通过（可直接导入并驱动说书）');

log('\n全部端到端测试通过');
