'use strict';
const state = {
  gameId: '', playerId: '', seat: 0, token: '', view: null, script: null,
  pollTimer: null, seenDawn: '', pendingApproval: false, refreshing: false,
  stream: null, streamOn: false, round: 0, skillSig: ''
};
let nightSig = '';
const auth = () => ({ playerId: state.playerId, token: state.token });

function renderMyRole() {
  const v = state.view, me = v.me;
  const evil = me.status.isEvil;
  $('myRole').className = 'my-role ' + (evil ? 'evil' : '');
  // 玩家侧状态栏：只显示玩家自己可以知道的状态（存活/幽灵票/能力是否用过/是否需服从主人），绝不含中毒/醉酒
  const pills = (me.statusList || []).map(s => `<span class="status-pill ${s.key === 'dead' ? 'dead' : s.key === 'master' ? 'bad' : ''}">${esc(s.label)}</span>`).join('');
  $('myRole').innerHTML = `<div class="row" style="justify-content:space-between"><div class="mr-name">${esc(me.role.name)} <small style="font-size:12px;color:var(--muted);font-weight:400">${esc(me.role.en || '')}</small></div>
      <span class="pill ${evil ? 'evil' : 'good'}">${evil ? '邪恶' : '善良'} · ${typeLabel(me.role.type)}</span></div>
    <div class="mr-ab">${esc(me.role.ability)}</div>
    <div class="mr-status">${me.seat}号 ${esc(me.name)}</div>
    <div class="status-pills">${pills || '<span class="status-pill">存活</span>'}</div>`;
}
// 角色技能卡：本地即时结算（不经 AI）
function renderSkillCard() {
  const v = state.view; if (!v) return;
  const card = $('skillCard'), ls = v.me?.localSkill;
  if (!ls) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  const sig = [ls.id, ls.label, v.me.alive ? 1 : 0].join('|');
  if (state.skillSig === sig) return;
  state.skillSig = sig;
  $('skillHint').innerHTML = `<b style="color:var(--gold)">${esc(ls.label)}</b>：${esc(ls.desc)}。结果由本地规则引擎即时结算（不经过 AI），只告知你的角色应得的信息。`;
  const btn = $('skillQueryBtn');
  btn.textContent = `查看我当前能获得的信息（${ls.label}）`;
  btn.disabled = false;
  btn.onclick = querySkill;
}
async function querySkill() {
  const btn = $('skillQueryBtn'); if (btn.disabled) return;
  btn.disabled = true;
  try {
    const j = await api(`/api/games/${state.gameId}/skill/query`, 'POST', auth());
    toast(j.result?.text || '已结算');
    if (j.view) applyView(j.view);
  } catch (e) { toast(e.message); } finally { btn.disabled = false; }
}
function renderRoundTable() {
  const v = state.view;
  const speakerId = v.dayState?.mode === 'speech' ? v.dayState.currentSpeakerId : null;
  $('roundTable').outerHTML = roundTable(v.players, { size: 58, minHeight: 320, selected: state.playerId,
    speakerId, centerLabel: '城镇广场' }).replace('<div class="round-table"', '<div id="roundTable" class="round-table"');
  $('roundTable').querySelectorAll('.round-seat').forEach(el => el.onclick = () => {
    const id = el.dataset.seatId;
    if (id === state.playerId) return toast('这是你的座位');
    const p = v.players.find(x => x.id === id);
    showModal(`${p.seat}号 ${esc(p.name)}`, `
      <p class="hint">${p.alive ? '存活玩家' : '已死亡，仍可发言与投幽灵票'}</p>
      <div class="row"><button class="btn btn-primary btn-sm" id="dmBtn">直接对他说话</button>
        <button class="btn btn-ghost btn-sm" id="nomBtn">发起提名</button></div>
      <label class="field-label">或直接输入内容</label>
      <input id="quickMsg" class="input" placeholder="发给他…">
      <div class="row"><button class="btn btn-accent btn-sm" id="quickSend">发送私聊</button></div>`);
    $('dmBtn').onclick = () => { $('chatTarget').value = p.id; closeModal(); $('publicInput').focus(); toast(`下条对话将直接发给 ${p.name}`); };
    $('quickSend').onclick = () => sendChat($('quickMsg').value, p.id).then(() => closeModal());
    $('nomBtn').onclick = () => api(`/api/games/${state.gameId}/day/nominate`, 'POST', { ...auth(), targetId: p.id })
      .then(() => { closeModal(); toast('提名已提交'); refreshView(); }).catch(e => toast(e.message));
  });
}
function renderChatTarget() {
  const v = state.view, el = $('chatTarget'), cur = el.value;
  const sig = v.players.map(p => p.id + ':' + p.name).join(',');
  if (el.dataset.sig === sig) { if (cur) el.value = cur; return; }
  el.dataset.sig = sig;
  el.innerHTML = `<option value="all">所有人（公聊）</option>` + v.players.filter(p => p.id !== state.playerId)
    .map(p => `<option value="${p.id}">${p.seat}号 ${esc(p.name)}（私聊）</option>`).join('');
  el.value = [...el.options].some(o => o.value === cur) ? cur : 'all';
}
function fillLog(box, html, sig) {
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = html;
  box.scrollTop = box.scrollHeight;
}
function renderPublicLog() {
  const v = state.view, box = $('publicLog');
  const msgs = v.publicMessages || [];
  const sig = String(msgs.length) + '|' + (msgs[msgs.length - 1]?.at || '');
  renderDawnTTS(msgs);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = msgs.map(m => `<div class="msg ${m.kind||'system'}">${m.name ? `<span class="who">${m.seat}号 ${esc(m.name)}：</span>` : ''}${esc(m.text)}</div>`).join('');
  box.scrollTop = box.scrollHeight;
}
function renderDawnTTS(msgs) {
  const lastDawn = [...msgs].reverse().find(m => m.kind === 'dawn');
  if (lastDawn && state.seenDawn !== lastDawn.text) {
    state.seenDawn = lastDawn.text;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(lastDawn.text); u.lang = 'zh-CN'; speechSynthesis.speak(u); } catch (e) {}
  }
}
// 与说书人的对话：包含夜间私信、玩家提问、AI/说书人回复
function renderPrivateLog() {
  const v = state.view, box = $('privateLog');
  const msgs = v.storyMessages || (v.privateMessages || []).filter(m => m.kind !== 'whisper');
  const html = msgs.map(m => {
    const t = m.at ? `<span class="bubble-time">${fmtTime(m.at)}</span>` : '';
    if (m.kind === 'ask') return `<div class="bubble me">${esc(m.text)}${t}</div>`;
    if (m.kind === 'answer' || m.kind === 'storyteller') return `<div class="bubble st"><b>说书人</b>${esc(m.text)}${t}</div>`;
    if (m.kind === 'info') return `<div class="bubble st skill"><b>${m.skill ? '技能结算' : '说书人'}</b>${esc(m.text)}${t}</div>`;
    if (m.kind === 'system') return `<div class="bubble sys">${esc(m.text)}</div>`;
    return `<div class="bubble info"><b>说书人私信</b>${esc(m.text)}${t}</div>`;
  }).join('') + (v.pendingAsk ? '<div class="bubble sys pending-b">已送达，等待说书人回复…</div>' : '');
  const sig = [msgs.length, msgs[msgs.length - 1]?.at || '', v.pendingAsk ? 1 : 0].join('|');
  fillLog(box, html || '<div class="hint">还没有对话，向说书人提问试试。</div>', sig);
}
// 玩家之间的悄悄话单独显示，不与说书人对话混在一起
function renderWhispers() {
  const list = state.view.whispers || [], card = $('whisperCard');
  card.classList.toggle('hidden', !list.length);
  if (!list.length) return;
  const html = list.map(m => `<div class="bubble ${m.from === state.playerId ? 'me' : 'st'}">${esc(m.text)}${m.at ? `<span class="bubble-time">${fmtTime(m.at)}</span>` : ''}</div>`).join('');
  fillLog($('whisperLog'), html, list.length + '|' + (list[list.length - 1]?.at || ''));
}
function renderNightAction() {
  const a = state.view.night?.awaiting, box = $('nightActionBox');
  if (!a) { box.classList.add('hidden'); nightSig = ''; return; }
  const sig = [a.playerId, a.label, (a.options || []).map(o => o.id).join(',')].join('|');
  // 轮询时不要重绘正在选择的目标，避免已选目标被重置
  if (nightSig === sig && !box.classList.contains('hidden')) return;
  nightSig = sig;
  box.classList.remove('hidden');
  box.innerHTML = `<div class="card-head"><h3>夜晚行动：${esc(a.label)}</h3></div><div class="hint">${esc(a.prompt || '')}</div>
    <div class="row" id="nightTargets"></div><button class="btn btn-accent btn-sm" id="nightSubmit">确认行动</button>`;
  let chosen = [];
  const renderOpts = () => {
    $('nightTargets').innerHTML = a.options.map(o => `<span class="pill ${chosen.includes(o.id)?'gold':''}" data-id="${o.id}" style="cursor:pointer">${o.seat}号 ${esc(o.name)}</span>`).join('');
    $('nightTargets').querySelectorAll('.pill').forEach(el => el.onclick = () => {
      const id = el.dataset.id;
      chosen = a.count === 2 ? (chosen.includes(id) ? chosen.filter(x=>x!==id) : [...chosen, id].slice(-2)) : [id];
      renderOpts();
    });
  };
  renderOpts();
  $('nightSubmit').onclick = () => api(`/api/games/${state.gameId}/night/action`, 'POST', { ...auth(), targetIds: chosen })
    .then(() => { toast('行动已提交'); refreshView(); }).catch(e => toast(e.message));
}
function renderEvil() {
  const v = state.view, box = $('evilBox');
  if (!v.evilChat) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  $('evilMembers').textContent = '队友：' + (v.evilMembers || []).map(m => `${m.seat}号 ${esc(m.name)}（${esc(m.roleName)}）`).join('、');
  const list = v.evilChat || [];
  const html = list.length ? list.map(m => `<div class="evil-msg ${m.playerId === state.playerId ? 'me' : ''}"><b>${esc(m.name)}${m.at ? ` · ${fmtTime(m.at)}` : ''}</b>${esc(m.text)}</div>`).join('')
    : '<div class="hint" style="margin:0">密语室已开启，还没有人说话。</div>';
  fillLog($('evilLog'), html, list.length + '|' + (list[list.length - 1]?.at || ''));
}
let actionSig = '';
function renderActions() {
  const v = state.view, bar = $('actionBar');
  if (v.phase === 'ended') {
    const htmlEnd = `<span class="pill gold">${esc(v.winnerReason || '本局结束')}</span><span class="hint" style="margin:0">等待说书人开启下一局：同一房间、保留座位，会自动分配新角色。</span>`;
    if (bar.dataset.sig !== 'ended|' + v.winnerReason + '|' + (v.round || 1)) {
      bar.dataset.sig = 'ended|' + v.winnerReason + '|' + (v.round || 1);
      bar.classList.remove('hidden'); bar.innerHTML = htmlEnd;
    }
    return;
  }
  let html = '';
  const m = v.me;
  if (v.phase === 'day') {
    if (v.dayState.mode === 'speech' && v.dayState.currentSpeakerId === m.id) html += `<button class="btn btn-accent btn-sm" id="finishSpeech">完成我的发言</button>`;
    if (m.publicAbility && m.publicAbility.trigger === 'day' && m.alive &&
        (m.publicAbility.action === 'gossip' || !m.status.abilityUsed)) {
      html += `<button class="btn btn-danger btn-sm" id="pubAbility">公开使用：${esc(m.publicAbility.action || '能力')}</button>`;
    }
    const cn = v.dayState.currentNomination;
    if (cn && cn.nominatorId !== m.id && (m.alive || m.ghostVote)) {
      html += `<button class="btn btn-primary btn-sm" id="voteYes">赞成处决</button><button class="btn btn-ghost btn-sm" id="voteNo">不投票</button>`
        + (m.alive ? '' : `<span class="hint">你已死亡：投赞成票将消耗唯一一次幽灵票</span>`);
    }
  }
  const sig = [v.phase, m.id, m.alive, m.ghostVote, m.status.abilityUsed, v.dayState?.mode, v.dayState?.currentSpeakerId,
    cn_id(v), (v.dayState?.currentNomination?.votedIds || []).join(','), (v.dayState?.currentNomination?.translatorId || ''),
    (v.dayState?.nominations || []).length, v.dayState?.executed?.id || ''].join('|');
  if (bar.dataset.sig === sig) return;
  bar.dataset.sig = sig;
  bar.classList.toggle('hidden', !html);
  bar.innerHTML = html;
  const bind = (id, fn) => { const el = $(id); if (el) el.onclick = () => fn().catch(e => toast(e.message)); };
  bind('finishSpeech', () => api(`/api/games/${state.gameId}/day/speech/finish`, 'POST', auth()).then(refreshView));
  bind('voteYes', () => api(`/api/games/${state.gameId}/day/vote`, 'POST', { ...auth(), nomineeId: v.dayState.currentNomination.nomineeId, vote: true }).then(refreshView));
  bind('voteNo', () => api(`/api/games/${state.gameId}/day/vote`, 'POST', { ...auth(), nomineeId: v.dayState.currentNomination.nomineeId, vote: false }).then(refreshView));
  bind('pubAbility', () => {
    const me = state.view.me;
    showModal('公开触发能力', `<p class="hint">${esc(me.role.ability)}</p>
      <label class="field-label">目标玩家（如需要）</label><select id="pubTarget" class="input"><option value="">无 / 不指定</option>${v.players.filter(p=>p.id!==me.id).map(p=>`<option value="${p.id}">${p.seat}号 ${esc(p.name)}</option>`).join('')}</select>
      <label class="field-label">公开宣告（如需要）</label><input id="pubDecl" class="input" placeholder="例如：我赌你是恶魔">
      <div class="row"><button class="btn btn-danger btn-sm" id="pubConfirm">公开宣布</button></div>`);
    $('pubConfirm').onclick = () => api(`/api/games/${state.gameId}/day/public-ability`, 'POST', { ...auth(), targetId: $('pubTarget').value || undefined, declaration: $('pubDecl').value })
      .then(j => { closeModal(); toast(j.result?.text || '已公开宣布'); refreshView(); }).catch(e => toast(e.message));
  });
}
function cn_id(v) {
  const cn = v.dayState?.currentNomination;
  return cn ? `${cn.nominatorId}>${cn.nomineeId}:${cn.settled ? 1 : 0}` : '';
}
function renderView() {
  const v = state.view; if (!v) return;
  $('topSub').textContent = `${v.roomName} · ${v.script.name} · 第${v.round || 1}局`;
  $('phaseBadge').textContent = phaseLabel(v);
  $('aliveCount').textContent = `存活 ${v.players.filter(p=>p.alive).length}/${v.players.length}`;
  $('reviewBadge').textContent = v.settings?.reviewMode === 'human_review' ? 'AI 先答 · 说书人核对' : 'AI 自动回答';
  renderMyRole(); renderSkillCard(); renderRoundTable(); renderChatTarget(); renderPublicLog();
  renderPrivateLog(); renderWhispers(); renderNightAction(); renderEvil(); renderActions();
}
function resetLocalCaches() {
  state.seenDawn = ''; state.skillSig = ''; nightSig = '';
  ['publicLog', 'privateLog', 'whisperLog', 'evilLog'].forEach(id => { const el = $(id); if (el) el.dataset.sig = ''; });
  const bar = $('actionBar'); if (bar) bar.dataset.sig = '';
}
// 应用服务端推送或拉取到的当前视图；同房间「继续下一局」时自动清空上次的本地渲染缓存
function applyView(view) {
  const prevRound = state.round;
  state.view = view;
  $('joinScreen').classList.add('hidden'); $('gameScreen').classList.remove('hidden');
  if (prevRound && (view.round || 1) !== prevRound) resetLocalCaches();
  state.round = view.round || 1;
  renderView();
  if (!state.script || state.script.id !== view.script.id) {
    api('/api/scripts/' + view.script.id).then(j => { state.script = j.script; }).catch(() => {});
  }
}
function startStream() {
  if (state.stream || !state.gameId || !state.playerId) return;
  state.stream = connectStream(
    `/api/games/${state.gameId}/stream?role=player&playerId=${encodeURIComponent(state.playerId)}&token=${encodeURIComponent(state.token || '')}`,
    view => { state.streamOn = true; applyView(view); },
    ok => { state.streamOn = !!ok; }
  );
}
function startPolling() {
  if (state.pollTimer) return;
  // SSE 实时推送为主；只有实时连接不可用时才用轮询兜底
  state.pollTimer = setInterval(() => {
    if (document.visibilityState !== 'hidden' && !state.streamOn) refreshView();
  }, 5000);
}
async function refreshView() {
  if (!state.gameId || !state.playerId) return;
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const j = await api(`/api/games/${state.gameId}/player/${encodeURIComponent(state.playerId)}?token=${encodeURIComponent(state.token)}`);
    applyView(j.view);
    startStream();
    startPolling();
  } catch (e) {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    toast('连接失败：' + e.message);
  } finally { state.refreshing = false; }
}
function v() { return state.view; }

async function sendChat(text, targetId) {
  const msg = String(text || '').trim(); if (!msg) return;
  await api(`/api/games/${state.gameId}/chat`, 'POST', { ...auth(), targetId: targetId || 'all', text: msg });
  $('publicInput').value = ''; $('quickMsg') && ($('quickMsg').value = '');
  if (targetId && targetId !== 'all' && $('chatTarget')) $('chatTarget').value = 'all';
  toast(targetId && targetId !== 'all' ? '已私聊发送' : '已发送');
  await refreshView();
}
$('publicSend').onclick = () => sendChat($('publicInput').value, $('chatTarget').value).catch(e => toast(e.message));
$('publicInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('publicSend').click(); } };
$('askBtn').onclick = async () => {
  const q = $('askInput').value.trim();
  if (!q) return toast('请输入要问说书人的内容');
  const btn = $('askBtn'); btn.disabled = true;
  try {
    const j = await api(`/api/games/${state.gameId}/ai/ask`, 'POST', { ...auth(), question: q });
    $('askInput').value = '';
    toast(j.pending ? '已发送，等待说书人回复' : '说书人已回复');
    await refreshView();
  } catch (e) { toast(e.message); } finally { btn.disabled = false; }
};
$('askInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('askBtn').click(); } };
async function sendEvil() {
  const text = $('evilInput').value.trim();
  if (!text) return toast('消息不能为空');
  try {
    await api(`/api/games/${state.gameId}/evil-chat`, 'POST', { ...auth(), text });
    $('evilInput').value = '';
    await refreshView();
  } catch (e) { toast(e.message); }
}
$('evilSend').onclick = sendEvil;
$('evilInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); sendEvil(); } };
$('abilityApplyBtn').onclick = () => {
  showModal('申请使用能力 · 说书人核对', `
    <p class="hint">描述你要使用的能力或公开声明，AI 会先生成裁定草稿，真人说书人核对确认后才会发送结果。</p>
    <textarea id="applyText" class="input" style="min-height:90px" placeholder="例如：我是猎手，公开选择 4 号玩家，宣布他是恶魔"></textarea>
    <div class="row"><button class="btn btn-accent btn-sm" id="applySend">提交给说书人核对</button></div>`);
  $('applySend').onclick = () => api(`/api/games/${state.gameId}/approvals/propose`, 'POST', { ...auth(), kind: 'ability', question: $('applyText').value })
    .then(() => { closeModal(); toast('已提交，等待说书人核对'); refreshView(); }).catch(e => toast(e.message));
};
$('sheetBtn').onclick = () => {
  const script = state.script; if (!script) return toast('剧本加载中');
  showModal('本板子全部角色能力', roleSheet(Object.values(script.characters), script.name));
};
$('reloadBtn').onclick = refreshView;
$('joinBtn').onclick = () => join($('inRoom').value.trim(), $('inSeat').value.trim(), $('inName').value.trim());

async function join(room, seat, name, token) {
  try {
    if (state.stream) { state.stream.close(); state.stream = null; state.streamOn = false; }
    const qs = token ? `token=${encodeURIComponent(token)}` : `seat=${encodeURIComponent(seat)}`;
    const r = await api(`/api/games/${encodeURIComponent(room)}/resolve?${qs}`);
    state.gameId = room; state.playerId = r.playerId; state.seat = r.seat; state.token = r.token || token || '';
    state.round = 0; state.view = null;
    localStorage.setItem('ct_player_room', room); localStorage.setItem('ct_player_id', r.playerId); localStorage.setItem('ct_player_token', state.token);
    await refreshView();
    toast(`已入座 ${r.seat}号`);
  } catch (e) { toast(e.message); }
}
bindModal();
(async function init() {
  await loadConfig();
  const q = new URLSearchParams(location.search);
  const storedRoom = localStorage.getItem('ct_player_room') || '';
  const room = q.get('room') || storedRoom;
  const seat = q.get('seat') || '';
  // 只在同一房间时复用本地令牌，避免换房间后带着旧令牌入座失败
  const token = q.get('token') || (room && room === storedRoom ? (localStorage.getItem('ct_player_token') || '') : '');
  $('inRoom').value = room; $('inSeat').value = seat;
  if (room && (token || seat)) await join(room, seat, '', token);
})();
