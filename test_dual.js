'use strict';
// 本地局域网双端联机端到端测试（通过真实 HTTP 接口）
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
const assert = (cond, msg) => { if (!cond) throw new Error('断言失败: ' + msg); };
const ok = msg => console.log('  ✓ ' + msg);

(async () => {
  console.log('=== 双端局域网联机端到端测试 ===\n');

  // 1. 配置与静态页面
  const cfg = await api('/api/config');
  assert(cfg.lans.length > 0, '应发现局域网 IP');
  ok(`服务配置：host=${cfg.host}, port=${cfg.port}, LAN=${cfg.lans.join(', ')}`);
  for (const p of ['/st.html', '/player.html', '/shared.js', '/dual.css']) {
    const r = await fetch(BASE + p);
    assert(r.ok, `静态页面 ${p} 应可访问`);
  }
  ok('说书人端 / 玩家端 / 公共样式脚本均可访问');

  // 2. 10 个板子与难度排序
  const { scripts } = await api('/api/scripts');
  assert(scripts.length === 10, `应有 10 个板子，实际 ${scripts.length}`);
  for (let i = 1; i < scripts.length; i++) assert(scripts[i - 1].difficultyLevel >= scripts[i].difficultyLevel, '难度须从高到低');
  assert(scripts.every(s => s.minPlayers && s.maxPlayers && s.recommendedPlayers && s.source), '板子须含人数与来源');
  ok(`10 个板子难度递减：${scripts.map(s => s.name + '(' + s.difficultyLevel + ')').join(' > ')}`);

  // 3. 创建房间（真人核对模式；需先说书人密码登录）
  SESSION = (await api('/api/auth/st/login', { password: AUTH.getPassword() })).token;
  const scriptId = 'trouble_brewing';
  const names = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛'];
  const created = await api('/api/games', {
    scriptId, roomName: '联机验证局',
    players: names.map(n => ({ name: n, profile: { level: 'veteran', strengths: [], prefersEvil: false } }))
  });
  const gid = created.gameId, stKey = created.stKey;
  assert(created.players.length === 8, '应生成 8 个座位');
  assert(created.players.every(p => p.token && p.joinPath.includes(p.token)), '每座位须生成专属令牌与加入链接');
  ok(`创建房间 ${gid}，生成 8 个独立玩家令牌，stKey 已下发`);
  const P = id => ({ playerId: id, token: created.players.find(x => x.id === id).token });
  const authST = { stKey };
  const [p1, p2, p3] = created.players;

  // 4. 玩家解析与权限隔离
  const resolved = await api(`/api/games/${gid}/resolve?token=${encodeURIComponent(p1.token)}`);
  assert(resolved.playerId === p1.id && resolved.seat === 1, '令牌应解析到正确座位');
  const pv1 = (await api(`/api/games/${gid}/player/${p1.id}?token=${encodeURIComponent(p1.token)}`)).view;
  assert(pv1.me.role && pv1.me.role.name && pv1.me.role.ability, '玩家须看到自己角色与能力');
  assert(pv1.players.every(x => !('roleId' in x) && !('alignment' in x)), '玩家视图绝不泄露他人角色与阵营');
  assert(!('assignmentReport' in pv1), '玩家视图不得含配角报告（会泄露座次角色建议）');
  assert(!/"poisoned"|"drunk"/.test(JSON.stringify(pv1)), '玩家视图不得暴露自己或他人的中毒/醉酒状态');
  const sv = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;
  assert(sv.grimoire.length === 8 && sv.grimoire.every(x => x.roleId && x.alignment), '说书人须持有完整魔典');
  assert(sv.approvals && Array.isArray(sv.approvals), '说书人须看到审批队列');
  assert(sv.evilChatVisible === null, '邪恶密语室默认对说书人不可见');
  ok('权限隔离验证通过：玩家只见自己角色，说书人持有魔典，密语默认隐藏');

  // 5. 本板全部角色能力（玩家端可见）
  const script = (await api(`/api/scripts/${scriptId}`)).script;
  assert(Object.keys(script.characters).length === 22, '暗流涌动应含 22 角色');
  ok('玩家端可拉取本板 22 个角色能力表');

  // 6. 说书人按现实位置重排圆桌座次，玩家端同步
  const order = created.players.map(p => p.id).reverse();
  const reordered = await api(`/api/games/${gid}/seats/reorder`, { ...authST, order });
  assert(reordered.players[0].id === order[0] && reordered.players[0].seat === 1, '座次须按传入顺序重排');
  const pv2 = (await api(`/api/games/${gid}/player/${p1.id}?token=${encodeURIComponent(p1.token)}`)).view;
  assert(pv2.players[0].id === order[0], '玩家端应同步到新圆桌顺序');
  ok('现实圆桌座次调整与双端同步通过');

  // 7. 玩家公开对话与定向私聊
  await api(`/api/games/${gid}/chat`, { ...P(p1.id), text: '大家早上好，我是圆桌一号位', targetId: 'all' });
  await api(`/api/games/${gid}/chat`, { ...P(p1.id), text: '只在你我之间的悄悄话', targetId: p2.id });
  const pvA = (await api(`/api/games/${gid}/player/${p1.id}?token=${encodeURIComponent(p1.token)}`)).view;
  const pvB = (await api(`/api/games/${gid}/player/${p2.id}?token=${encodeURIComponent(p2.token)}`)).view;
  const pvC = (await api(`/api/games/${gid}/player/${p3.id}?token=${encodeURIComponent(p3.token)}`)).view;
  assert(pvA.publicMessages.some(m => m.text.includes('大家早上好')), '公聊应出现在公开频道');
  assert(pvA.privateMessages.some(m => m.text.includes('你 →') && m.text.includes('悄悄话')), '发起方应看到私聊');
  assert(pvB.privateMessages.some(m => m.text.includes('→ 你：') && m.text.includes('悄悄话')), '接收方应看到私聊');
  assert(!pvC.privateMessages.some(m => m.text.includes('悄悄话')), '第三方绝不可见他人私聊');
  assert(pvA.storyMessages && !pvA.storyMessages.some(m => m.kind === 'whisper'), '玩家悄悄话不应混入「与说书人对话」');
  assert(pvA.whispers?.some(m => m.text.includes('悄悄话')), '玩家私信应单独列出');
  const svThreads0 = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view.privateThreads;
  assert(Array.isArray(svThreads0) && svThreads0.length === 8, '说书人应看到全部玩家的私信会话');
  assert(!svThreads0.some(t => t.messages.some(m => m.text.includes('悄悄话'))), '说书人私信面板不应包含玩家之间的悄悄话');
  ok('公聊 / 定向私聊 / 第三方隔离 + 与说书人对话分流通过');

  // 8. AI 草稿 → 真人说书人核对 → 确认发送
  const askRes = await api(`/api/games/${gid}/ai/ask`, { ...P(p1.id), question: '我的角色是什么？' });
  assert(askRes.pending === true && askRes.approval?.status === 'pending', '玩家提问须进入审批队列而非直接发送');
  const before = (await api(`/api/games/${gid}/player/${p1.id}?token=${encodeURIComponent(p1.token)}`)).view;
  assert(!before.privateMessages.some(m => m.kind === 'answer'), '说书人确认前玩家不得收到答案');
  assert(before.storyMessages.some(m => m.kind === 'ask' && m.text.includes('我的角色是什么')), '玩家应能在对话里看到自己发出的提问');
  assert(before.pendingAsk === true, '等待核对期间应标记待回复');
  const stThread1 = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view.privateThreads.find(t => t.playerId === p1.id);
  assert(stThread1.pending === true && stThread1.messages.some(m => m.kind === 'ask' && m.text.includes('我的角色是什么')), '说书人私信面板应收到玩家提问并标记待回复');
  const approved = await api(`/api/games/${gid}/approvals/decide`, {
    ...authST, approvalId: askRes.approval.id, action: 'edit', text: '【说书人核定】你的角色是「' + pv1.me.role.name + '」。'
  });
  assert(approved.approval.status === 'approved', '说书人应可编辑并确认');
  const after = (await api(`/api/games/${gid}/player/${p1.id}?token=${encodeURIComponent(p1.token)}`)).view;
  assert(after.privateMessages.some(m => m.kind === 'answer' && m.text.includes('说书人核定')), '确认后玩家才收到最终答案');
  assert(after.pendingAsk === false, '确认发送后不再显示等待中');
  ok('AI 草稿 → 真人核对编辑 → 确认发送流程通过');

  // 9. 能力申请审批流 + 驳回
  const applyRes = await api(`/api/games/${gid}/approvals/propose`, { ...P(p2.id), kind: 'ability', question: '我声明使用公开能力' });
  assert(applyRes.approval.kind === 'ability' && applyRes.approval.status === 'pending', '能力申请须进入核对队列');
  const rej = await api(`/api/games/${gid}/approvals/decide`, { ...authST, approvalId: applyRes.approval.id, action: 'reject' });
  assert(rej.approval.status === 'rejected', '说书人应可驳回');
  ok('能力申请与驳回流程通过');

  // 9.5 说书人直接私信玩家（实时对话）
  const ask2 = await api(`/api/games/${gid}/ai/ask`, { ...P(p2.id), question: '我今晚能投谁？' });
  assert(ask2.pending === true, '玩家提问应进入待核对');
  const stvBefore = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;
  assert(stvBefore.privateThreads.find(t => t.playerId === p2.id).pending === true, '说书人私信列表应标记待回复');
  const reply = await api(`/api/games/${gid}/st/reply`, { ...authST, playerId: p2.id, text: '可以投任意存活玩家，也可以不投票。' });
  assert(reply.result.resolvedPending === 1, '说书人直接回复应自动结清该玩家的待核对提问');
  const pv2After = (await api(`/api/games/${gid}/player/${p2.id}?token=${encodeURIComponent(p2.token)}`)).view;
  assert(pv2After.storyMessages.some(m => m.kind === 'storyteller' && m.text.includes('可以投任意存活玩家')), '玩家应收到说书人直接回复');
  assert(pv2After.pendingAsk === false, '直接回复后不再显示等待中');
  const stvAfter = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;
  assert(stvAfter.approvals.find(a => a.id === ask2.approval.id).status === 'answered', '待核对队列中该提问应自动结清');
  assert(stvAfter.privateThreads.find(t => t.playerId === p2.id).messages.some(m => m.kind === 'storyteller' && m.text.includes('可以投任意存活玩家')), '说书人私信面板应显示自己的回复');
  let blockedReply = false;
  try { await api(`/api/games/${gid}/st/reply`, { ...P(p2.id), playerId: p2.id, text: '冒充说书人' }); } catch (e) { blockedReply = true; }
  assert(blockedReply, '无说书人密钥不得调用直接回复接口');
  let emptyReply = false;
  try { await api(`/api/games/${gid}/st/reply`, { ...authST, playerId: p2.id, text: '   ' }); } catch (e) { emptyReply = true; }
  assert(emptyReply, '说书人回复不能为空');
  ok('说书人直接私信：实时送达、待回复标记、自动结清待核对、权限校验通过');

  // 10. 邪恶密语室展示与说书人可见开关
  const evil = sv.grimoire.find(x => x.alignment === 'evil');
  const evilP = P(evil.id);
  await api(`/api/games/${gid}/night/advance`, { ...authST });
  await api(`/api/games/${gid}/evil-chat`, { ...evilP, text: '队友，今晚我们刀谁？' });
  const evilView = (await api(`/api/games/${gid}/player/${evil.id}?token=${encodeURIComponent(evilP.token)}`)).view;
  assert(evilView.evilChat?.some(m => m.text.includes('刀谁')), '邪恶方应看到密语室消息');
  const otherEvil = sv.grimoire.find(x => x.alignment === 'evil' && x.id !== evil.id);
  if (otherEvil) {
    await api(`/api/games/${gid}/evil-chat`, { ...P(otherEvil.id), text: '我被你刀？反过来刀你。' });
    const ev2 = (await api(`/api/games/${gid}/player/${evil.id}?token=${encodeURIComponent(evilP.token)}`)).view;
    assert(ev2.evilChat?.some(m => m.playerId === otherEvil.id && m.text.includes('反过来')), '其他邪恶队友的消息应对全体邪恶可见');
  }
  // 角色随机分配：必须显式挑选一名善良玩家来验证「善良不得进入密语室」
  const goodP = sv.grimoire.find(x => x.alignment === 'good');
  let goodRejected = false;
  try { await api(`/api/games/${gid}/evil-chat`, { ...P(goodP.id), text: '好人试图偷听' }); } catch (e) { goodRejected = true; }
  assert(goodRejected, '善良阵营不得进入密语室');
  let emptyEvil = false;
  try { await api(`/api/games/${gid}/evil-chat`, { ...evilP, text: '   ' }); } catch (e) { emptyEvil = true; }
  assert(emptyEvil, '密语室空消息应被拒绝');
  const goodView10 = (await api(`/api/games/${gid}/player/${goodP.id}?token=${encodeURIComponent(P(goodP.id).token)}`)).view;
  assert(goodView10.evilChat === null, '善良玩家视图不得包含密语室');
  const stHidden = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;
  assert(stHidden.evilChatVisible === null, '默认说书人看不到密语');
  await api(`/api/games/${gid}/st/evil-visibility`, { ...authST, visible: true });
  const stShown = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;
  assert(stShown.evilChatVisible.some(m => m.text.includes('刀谁')), '打开开关后说书人可见密语');
  await api(`/api/games/${gid}/st/evil-visibility`, { ...authST, visible: false });
  ok('邪恶密语室：队友互通、非邪恶拒绝、空消息拒绝、说书人默认隐藏 / 可选查看通过');

  // 11. 板子照片文本 / JSON 解析接口
  const parsed = await api('/api/script/parse', { text: '洗菜人、 Librarian、厨师、投毒者、小恶魔、圣女、猎手、和尚' });
  assert(parsed.candidates?.length > 0 || parsed.script, '角色清单应能解析出候选板子');
  const vision = await api('/api/script/parse', { image: 'data:image/png;base64,iVBORw0KGgo=' });
  assert(vision.needsVisionKey === true && vision.commonFormats?.length >= 3, '无视觉密钥时应给出格式说明');
  ok('板子文本清单解析与照片识别降级说明通过');

  // 12. 完整跑完第一夜剩余步骤（玩家行动用各自令牌提交）→ 进入白天
  const tokenOf = id => created.players.find(x => x.id === id).token;
  let guard = 0;
  while (guard++ < 80) {
    const view = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;
    if (view.phase !== 'night') break;
    const a = view.night.awaiting;
    if (a) {
      const ids = a.options.slice(0, a.count || 1).map(o => o.id);
      await api(`/api/games/${gid}/night/action`, { token: tokenOf(a.playerId), playerId: a.playerId, targetIds: ids });
    } else if (view.night.stepIndex >= view.night.steps.length) {
      await api(`/api/games/${gid}/night/finish`, { ...authST });
    } else {
      await api(`/api/games/${gid}/night/advance`, { ...authST });
    }
  }
  const dayView = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;
  assert(dayView.phase === 'day', '首夜执行完毕后应进入白天');
  ok(`首夜按顺序全部执行完毕，进入第 ${dayView.day} 天（${dayView.publicMessages.filter(m => m.kind === 'dawn').length} 条黎明播报）`);

  // 13. 说书人跳过发言 + 白天提名投票/待定区/处决后立即入夜（HTTP 全链路）
  await api(`/api/games/${gid}/day/speech/start`, { ...authST });
  const sp1 = (await api(`/api/games/${gid}/st?key=${encodeURIComponent(stKey)}`)).view;
  const speaker1 = sp1.dayState.speechOrder[sp1.dayState.speechIndex];
  assert(sp1.dayState.mode === 'speech' && speaker1, '轮流发言应开始并指定当前发言人');
  const sp2 = await api(`/api/games/${gid}/day/speech/finish`, { ...authST });
  const speaker2 = sp2.view.dayState.speechOrder[sp2.view.dayState.speechIndex];
  assert(speaker2 !== speaker1 || sp2.view.dayState.mode === 'free', '说书人应可跳过当前发言人');
  ok('轮流发言与说书人跳过（防掉线卡死）通过');

  await api(`/api/games/${gid}/day/nomination/start`, { ...authST });
  const goodTownsfolk = dayView.grimoire.filter(x => x.alive && x.alignment === 'good' && x.type === 'townsfolk');
  assert(goodTownsfolk.length >= 2, '需要至少两名存活镇民用于提名测试');
  const nominator = goodTownsfolk[0];
  const target = goodTownsfolk.find(x => x.id !== nominator.id && x.roleId !== 'virgin') || goodTownsfolk[1];
  await api(`/api/games/${gid}/day/nominate`, { ...P(nominator.id), targetId: target.id, reason: '流程验证' });
  const nomView = (await api(`/api/games/${gid}/player/${nominator.id}?token=${encodeURIComponent(tokenOf(nominator.id))}`)).view;
  assert(nomView.dayState.currentNomination?.votedIds.includes(nominator.id), '提名者应默认投赞成票');
  let pendingVoters = dayView.grimoire.filter(x => x.alive);
  for (let pass = 0; pass < 2 && pendingVoters.length; pass++) {
    const retry = [];
    for (const p of pendingVoters) {
      try { await api(`/api/games/${gid}/day/vote`, { ...P(p.id), nomineeId: target.id, vote: true }); }
      catch (e) { if (pass === 0 && /管家/.test(e.message)) retry.push(p); else throw e; }
    }
    pendingVoters = retry; // 管家需等主人先投票，第二轮补投
  }
  const settled = await api(`/api/games/${gid}/day/vote/settle`, { ...authST });
  assert(settled.result.onBlock === true && settled.result.passed === true, '全员赞成应进入待定区');
  assert(settled.view.dayState.onBlock?.nomineeId === target.id, '待定区应记录唯一最高票者');
  const fin = await api(`/api/games/${gid}/day/nominations/finish`, { ...authST });
  assert(fin.result.executed === target.name, '结束提名应处决待定区唯一最高票者');
  assert(fin.view.phase === 'night', '处决结束后应立刻进入夜晚');
  assert(!('assignmentReport' in (await api(`/api/games/${gid}/player/${p1.id}?token=${encodeURIComponent(p1.token)}`)).view), '玩家视图不得泄露配角报告');
  ok(`提名 → 全员投票 → 待定区 → 处决 ${target.name} → 立即入夜，全链路通过`);

  console.log('\n=== 全部双端联机测试通过 ===');
})().catch(e => { console.error('\n✗ 测试失败:', e.message); process.exit(1); });
