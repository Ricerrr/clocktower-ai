'use strict';
const state = {
  gameId: '', playerId: '', seat: 0, token: '', view: null, script: null,
  pollTimer: null, seenDawn: '', pendingApproval: false
};
const auth = () => ({ playerId: state.playerId, token: state.token });

function renderMyRole() {
  const v = state.view, me = v.me;
  const evil = me.status.isEvil;
  $('myRole').className = 'my-role ' + (evil ? 'evil' : '');
  const st = [
    me.alive ? '存活' : (me.ghostVote ? '死亡 · 仍有幽灵票' : '死亡 · 幽灵票已用'),
    me.status.abilityUsed ? '能力已用' : ''
  ].filter(Boolean).join(' · ');
  $('myRole').innerHTML = `<div class="row" style="justify-content:space-between"><div class="mr-name">${esc(me.role.name)} <small style="font-size:12px;color:var(--muted);font-weight:400">${esc(me.role.en || '')}</small></div>
      <span class="pill ${evil ? 'evil' : 'good'}">${evil ? '邪恶' : '善良'} · ${typeLabel(me.role.type)}</span></div>
    <div class="mr-ab">${esc(me.role.ability)}</div>
    <div class="mr-status">${me.seat}号 ${esc(me.name)} · ${st}</div>`;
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
  const v = state.view, cur = $('chatTarget').value;
  $('chatTarget').innerHTML = `<option value="all">所有人（公聊）</option>` + v.players.filter(p => p.id !== state.playerId)
    .map(p => `<option value="${p.id}">${p.seat}号 ${esc(p.name)}（私聊）</option>`).join('');
  if (cur) $('chatTarget').value = cur;
}
function renderPublicLog() {
  const v = state.view;
  $('publicLog').innerHTML = (v.publicMessages || []).map(m => `<div class="msg ${m.kind||'system'}">${m.name ? `<span class="who">${m.seat}号 ${esc(m.name)}：</span>` : ''}${esc(m.text)}</div>`).join('');
  const box = $('publicLog'); box.scrollTop = box.scrollHeight;
  const lastDawn = [...(v.publicMessages || [])].reverse().find(m => m.kind === 'dawn');
  if (lastDawn && state.seenDawn !== lastDawn.text) {
    state.seenDawn = lastDawn.text;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(lastDawn.text); u.lang = 'zh-CN'; speechSynthesis.speak(u); } catch (e) {}
  }
}
function renderPrivateLog() {
  $('privateLog').innerHTML = (state.view.privateMessages || []).map(m => `<div class="pmsg ${m.kind}">${esc(m.text)}</div>`).join('');
  const box = $('privateLog'); box.scrollTop = box.scrollHeight;
}
function renderNightAction() {
  const a = state.view.night?.awaiting, box = $('nightActionBox');
  if (!a) { box.classList.add('hidden'); return; }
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
  $('evilLog').innerHTML = (v.evilChat || []).map(m => `<div class="evil-msg"><b>${esc(m.name)}：</b>${esc(m.text)}</div>`).join('');
  $('evilLog').scrollTop = $('evilLog').scrollHeight;
}
function renderActions() {
  const v = state.view, bar = $('actionBar');
  if (v.phase === 'ended') { bar.classList.remove('hidden'); bar.innerHTML = `<span class="pill gold">${esc(v.winnerReason)}</span>`; return; }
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
function renderView() {
  const v = state.view; if (!v) return;
  $('topSub').textContent = `${v.roomName} · ${v.script.name}`;
  $('phaseBadge').textContent = phaseLabel(v);
  $('aliveCount').textContent = `存活 ${v.players.filter(p=>p.alive).length}/${v.players.length}`;
  $('reviewBadge').textContent = v.settings?.reviewMode === 'human_review' ? 'AI 先答 · 说书人核对' : 'AI 自动回答';
  renderMyRole(); renderRoundTable(); renderChatTarget(); renderPublicLog();
  renderPrivateLog(); renderNightAction(); renderEvil(); renderActions();
}
async function refreshView() {
  if (!state.gameId || !state.playerId) return;
  try {
    const j = await api(`/api/games/${state.gameId}/player/${encodeURIComponent(state.playerId)}?token=${encodeURIComponent(state.token)}`);
    state.view = j.view;
    $('joinScreen').classList.add('hidden'); $('gameScreen').classList.remove('hidden');
    renderView();
    if (!state.script || state.script.id !== v().script.id) state.script = (await api('/api/scripts/' + state.view.script.id)).script;
  } catch (e) {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    toast('连接失败：' + e.message);
  }
}
function v() { return state.view; }

async function sendChat(text, targetId) {
  const msg = String(text || '').trim(); if (!msg) return;
  await api(`/api/games/${state.gameId}/chat`, 'POST', { ...auth(), targetId: targetId || 'all', text: msg });
  $('publicInput').value = ''; $('quickMsg') && ($('quickMsg').value = '');
  toast(targetId && targetId !== 'all' ? '已私聊发送' : '已发送');
  refreshView();
}
$('publicSend').onclick = () => sendChat($('publicInput').value, $('chatTarget').value).catch(e => toast(e.message));
$('publicInput').onkeydown = e => { if (e.key === 'Enter') $('publicSend').click(); };
$('askBtn').onclick = () => api(`/api/games/${state.gameId}/ai/ask`, 'POST', { ...auth(), question: $('askInput').value })
  .then(j => { $('askInput').value = ''; toast(j.pending ? 'AI 草稿已交说书人核对，确认后发送' : '已送达'); refreshView(); })
  .catch(e => toast(e.message));
$('askInput').onkeydown = e => { if (e.key === 'Enter') $('askBtn').click(); };
$('evilSend').onclick = () => api(`/api/games/${state.gameId}/evil-chat`, 'POST', { ...auth(), text: $('evilInput').value })
  .then(() => { $('evilInput').value = ''; refreshView(); }).catch(e => toast(e.message));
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
    const qs = token ? `token=${encodeURIComponent(token)}` : `seat=${encodeURIComponent(seat)}`;
    const r = await api(`/api/games/${encodeURIComponent(room)}/resolve?${qs}`);
    state.gameId = room; state.playerId = r.playerId; state.seat = r.seat; state.token = r.token || token || '';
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
