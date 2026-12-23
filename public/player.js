'use strict';
// 三种打开方式：
// - 普通邀请链接：本机存档登录
// - ?embed=1&room=GID&token=...：测试台手机框内嵌，只用地址栏令牌、不读写本机存档、只走热刷新
// - ?room=GID&token=...：从测试台点某个玩家独立打开该座位（正常页面 + SSE 实时同步，不改写本机存档，多标签不串号）
const PL_QS = new URLSearchParams(location.search);
const EMBED = PL_QS.has('embed');
const SOLO = !EMBED && !!PL_QS.get('room') && !!PL_QS.get('token');
const state = {
  gameId: '', playerId: '', seat: 0, token: '', view: null, script: null, scriptId: '',
  tab: 'table', chatTab: 'public',
  hot: null, stream: null, streamOn: false, refreshing: false, viewSig: '', lastRefreshToast: 0,
  round: 0, skillSig: '', nightSig: '', sheetSig: '', seenDawn: '',
  unreadSeen: { priv: 0, wh: 0, ev: 0 }
};
const auth = () => ({ playerId: state.playerId, token: state.token });
const v = () => state.view;

function showScreen(name) {
  const map = { join: 'screenJoin', wait: 'screenWait', game: 'screenGame' };
  Object.entries(map).forEach(([k, id]) => $(id).classList.toggle('hidden', k !== name));
}
function setLive(ok) {
  ['liveDot', 'waitLiveDot'].forEach(id => { const el = $(id); if (el) el.classList.toggle('on', !!ok); });
}
function copyText(t) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(t).then(() => toast('已复制'));
  toast('请长按复制');
}
function fillLog(box, html, sig) {
  if (!box) return;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = html;
  box.scrollTop = box.scrollHeight;
}
function timerHTML({ title, sub, endsAt, total, cls }) {
  return `<div class="timer-bar ${cls || ''}" data-ends="${endsAt}" data-total="${total}">
    <div class="tb-clock">${fmtCountdown(endsAt - Date.now())}</div>
    <div class="tb-main"><div class="tb-title">${title}</div><div class="tb-sub">${sub}</div><div class="progress"><i style="width:100%"></i></div></div>
  </div>`;
}
function tickTimers() {
  document.querySelectorAll('.timer-bar[data-ends]').forEach(el => {
    const ends = Number(el.dataset.ends), total = Number(el.dataset.total) || 1;
    const left = ends - Date.now();
    const c = el.querySelector('.tb-clock'); if (c) c.textContent = fmtCountdown(left);
    const i = el.querySelector('.progress i'); if (i) i.style.width = Math.max(0, Math.min(100, left / total * 100)) + '%';
  });
}
setInterval(tickTimers, 250);

/* ---------------- 底部三键 / 聊天子页 ---------------- */
function setPage(tab) {
  state.tab = tab;
  const ids = { chat: 'pageP4Chat', table: 'pageP4Table', board: 'pageP4Board' };
  Object.entries(ids).forEach(([k, id]) => $(id).classList.toggle('active', k === tab));
  document.querySelectorAll('.m-tabbar [data-ppage]').forEach(el => el.classList.toggle('active', el.dataset.ppage === tab));
  if (tab === 'chat') { markChatSeen(); updateBadges(); }
  if (tab === 'board') renderBoard();
}
document.querySelectorAll('.m-tabbar [data-ppage]').forEach(el => { el.onclick = () => setPage(el.dataset.ppage); });
function setChatTab(t) {
  const view = state.view;
  if (t === 'evil' && !(view && view.evilChat)) t = 'public';
  state.chatTab = t;
  $('pChatTabs').querySelectorAll('.chat-tab').forEach(x => x.classList.toggle('active', x.dataset.pctab === t));
  const ids = { public: 'pcPublic', whisper: 'pcWhisper', st: 'pcSt', evil: 'pcEvil' };
  Object.entries(ids).forEach(([k, id]) => $(id).classList.toggle('hidden', k !== t));
  markChatSeen(); updateBadges();
}
$('pChatTabs').querySelectorAll('.chat-tab').forEach(el => { el.onclick = () => setChatTab(el.dataset.pctab); });
function markChatSeen() {
  const view = state.view; if (!view) return;
  const priv = (view.storyMessages || []).filter(m => ['answer', 'storyteller', 'info'].includes(m.kind)).length;
  state.unreadSeen = { priv, wh: (view.whispers || []).length, ev: (view.evilChat || []).length };
}
function updateBadges() {
  const view = state.view; if (!view) return;
  const priv = (view.storyMessages || []).filter(m => ['answer', 'storyteller', 'info'].includes(m.kind)).length;
  const total = Math.max(0, priv - state.unreadSeen.priv)
    + Math.max(0, (view.whispers || []).length - state.unreadSeen.wh)
    + Math.max(0, (view.evilChat || []).length - state.unreadSeen.ev);
  const b = $('pChatBadge');
  if (state.tab === 'chat') { b.classList.add('hidden'); return; }
  b.textContent = total > 99 ? '99+' : total;
  b.classList.toggle('hidden', !total);
}

/* ---------------- 等待开局界面（只有圆桌 + 看板子） ---------------- */
function renderWaiting() {
  const view = state.view;
  if (!view || view.phase !== 'waiting') return;
  const ws = view.waiting || {};
  const cap = ws.capacity || view.script.maxPlayers || '?';
  $('waitRoomTitle').textContent = `${view.script.name} · ${view.roomName && view.roomName !== view.script.name ? view.roomName : '准备中'}`;
  $('waitRoomSub').textContent = `房间号 ${view.id} · 等待开始`;
  $('waitJoined').textContent = `${view.players.length}/${cap} 已加入`;
  $('waitingTitle').textContent = `等待说书人开始（${view.players.length}/${cap}）`;
  $('waitingSub').textContent = `你已入座 ${view.me.seat} 号位 · 本板 ${view.script.name}（${ws.minPlayers || view.script.minPlayers}-${ws.maxPlayers || view.script.maxPlayers} 人）`;
  const box = $('waitRoundTable');
  const rSig = JSON.stringify(['w', view.id, view.players.map(p => [p.id, p.name, p.seat])]);
  if (box.dataset.sig !== rSig) {
    box.outerHTML = roundTable(view.players, { selfId: state.playerId, size: 54, minHeight: 320, selected: state.playerId, centerLabel: '等待开始' })
      .replace('<div class="round-table"', `<div id="waitRoundTable" class="round-table" data-sig="${esc(rSig)}"`);
    $('waitRoundTable').querySelectorAll('.round-seat').forEach(el => {
      const p = (view.players || []).find(x => x.id === el.dataset.seatId);
      el.onclick = () => toast(p ? `${p.seat}号 ${p.name}${p.id === state.playerId ? '（你）' : ''}` : '');
    });
  }
}
$('waitSheetBtn').onclick = async () => {
  try {
    const view = state.view; if (!view) return;
    if (!state.script || state.script.id !== view.script.id) {
      const j = await api('/api/scripts/' + view.script.id);
      state.script = j.script;
    }
    showModal('本局板子 · 全部角色能力', roleSheet(Object.values(state.script.characters), state.script.name));
  } catch (e) { toast(e.message); }
};

/* ---------------- 游戏中界面 ---------------- */
function renderMyRole() {
  const view = state.view, me = view.me;
  if (!me || !me.role) return;
  const evil = me.status.isEvil;
  const sig = [me.role.id, me.role.name, me.seat, me.name, me.alive, evil, JSON.stringify(me.statusList || [])].join('|');
  if (state.roleSig === sig) return;
  state.roleSig = sig;
  const pills = (me.statusList || []).map(s => `<span class="status-pill ${s.key === 'dead' ? 'dead' : s.key === 'master' ? 'bad' : ''}">${esc(s.label)}</span>`).join('');
  const compact = $('myRoleCompact');
  compact.className = 'my-role-compact' + (evil ? ' evil' : '');
  compact.innerHTML = `<div class="mrc-left"><span class="mrc-name">${esc(me.role.name)}</span>
      <span class="mrc-seat">${me.seat}号 ${esc(me.name)} · ${me.alive ? '存活' : '死亡'}</span></div>
    <span class="mrc-go">板子 ›</span>`;
  compact.onclick = () => setPage('board');
  $('myRoleFull').innerHTML = `<div class="my-role ${evil ? 'evil' : ''}">
    <div class="mr-top">
      <div class="mr-name">${esc(me.role.name)} <small style="font-size:12px;color:var(--muted);font-weight:400">${esc(me.role.en || '')}</small></div>
      <span class="pill ${evil ? 'evil' : 'good'}">${evil ? '邪恶' : '善良'} · ${typeLabel(me.role.type)}</span>
    </div>
    <div class="mr-ab">${esc(me.role.ability)}</div>
    <div class="mr-status">${me.seat}号 ${esc(me.name)}</div>
    <div class="status-pills">${pills || '<span class="status-pill">存活</span>'}</div>
  </div>`;
}
function renderSkillCard() {
  const view = state.view; if (!view) return;
  const card = $('skillCard'), ls = view.me?.localSkill;
  if (!ls) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  const sig = [ls.id, ls.label, view.me.alive ? 1 : 0].join('|');
  if (state.skillSig === sig) return;
  state.skillSig = sig;
  $('skillHint').innerHTML = `<b style="color:var(--gold)">${esc(ls.label)}</b>：${esc(ls.desc)}。结果由本地规则引擎即时结算（不经过 AI），只告知你的角色应得的信息。`;
  const btn = $('skillQueryBtn');
  btn.textContent = `查看我当前能获得的信息（${ls.label}）`;
  btn.disabled = false;
  btn.onclick = querySkill;
}
async function querySkill() {
  const btn = $('skillQueryBtn'); if (!btn || btn.disabled) return;
  btn.disabled = true;
  try {
    const j = await api(`/api/games/${state.gameId}/skill/query`, 'POST', auth());
    toast(j.result?.text || '已结算');
    if (j.view) applyView(j.view);
  } catch (e) { toast(e.message); } finally { btn.disabled = false; }
}
function renderRoundTable() {
  const view = state.view;
  const ds = view.dayState || {};
  const speakerId = ds.mode === 'speech' ? ds.currentSpeakerId : null;
  const box = $('roundTable');
  const sig = JSON.stringify(['g', view.phase, view.day, view.round, speakerId,
    (view.players || []).map(p => [p.id, p.name, p.seat, p.alive, p.speaking])]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.outerHTML = roundTable(view.players, { selfId: state.playerId, size: 54, minHeight: 320,
    selected: state.playerId, speakerId, centerLabel: '城镇广场' })
    .replace('<div class="round-table"', `<div id="roundTable" class="round-table" data-sig="${esc(sig)}"`);
  $('roundTable').querySelectorAll('.round-seat').forEach(el => {
    el.onclick = () => {
      const id = el.dataset.seatId;
      if (id === state.playerId) return toast('这是你的座位');
      openPlayerModal(id);
    };
  });
}
function openPlayerModal(id) {
  const view = state.view, p = (view.players || []).find(x => x.id === id);
  if (!p) return;
  const nomMode = view.phase === 'day' && view.dayState?.mode === 'nomination';
  showModal(`${p.seat}号 ${esc(p.name)}`, `
    <p class="hint">${p.alive ? '存活玩家' : '已死亡，仍可发言与投幽灵票'}${p.speaking ? ' · 正在发言' : ''}</p>
    <div class="row">
      <button class="btn btn-primary btn-sm" id="dmBtn">直接私聊他</button>
      ${nomMode ? `<button class="btn btn-ghost btn-sm" id="nomBtn">发起提名</button>` : ''}
    </div>
    <label class="field-label">或直接发一条私聊</label>
    <input id="quickMsg" class="input" placeholder="发给他…">
    <div class="row"><button class="btn btn-accent btn-sm" id="quickSend">发送私聊</button></div>`);
  $('dmBtn').onclick = () => {
    setPage('chat'); setChatTab('whisper');
    const sel = $('chatTarget'); if (sel) sel.value = p.id;
    closeModal(); $('whisperInput').focus();
  };
  $('quickSend').onclick = () => sendChat($('quickMsg').value, p.id).then(() => closeModal()).catch(e => toast(e.message));
  if ($('nomBtn')) $('nomBtn').onclick = () => api(`/api/games/${state.gameId}/day/nominate`, 'POST', { ...auth(), targetId: p.id })
    .then(() => { closeModal(); toast('提名已提交'); return refreshView(); }).catch(e => toast(e.message));
}
function renderChatTarget() {
  const view = state.view, el = $('chatTarget'), cur = el.value;
  const sig = (view.players || []).map(p => p.id + ':' + p.name + ':' + p.seat).join(',');
  if (el.dataset.sig === sig) { if (cur) el.value = cur; return; }
  el.dataset.sig = sig;
  el.innerHTML = (view.players || []).filter(p => p.id !== state.playerId)
    .map(p => `<option value="${esc(p.id)}">${p.seat}号 ${esc(p.name)}${p.alive ? '' : '（死亡）'}</option>`).join('');
  if (cur && [...el.options].some(o => o.value === cur)) el.value = cur;
}
function renderPublicLog() {
  const view = state.view, box = $('publicLog');
  const msgs = view.publicMessages || [];
  const sig = msgs.length + '|' + (msgs[msgs.length - 1]?.at || '');
  renderDawnTTS(msgs);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = msgs.map(m => `<div class="msg ${m.kind || 'system'}">${m.name ? `<span class="who">${m.seat}号 ${esc(m.name)}：</span>` : ''}${esc(m.text)}</div>`).join('') || '<div class="hint">还没有人说话。</div>';
  box.scrollTop = box.scrollHeight;
}
function renderDawnTTS(msgs) {
  const lastDawn = [...msgs].reverse().find(m => m.kind === 'dawn');
  if (lastDawn && state.seenDawn !== lastDawn.text) {
    state.seenDawn = lastDawn.text;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(lastDawn.text); u.lang = 'zh-CN'; speechSynthesis.speak(u); } catch (e) {}
  }
}
function renderPrivateLog() {
  const view = state.view, box = $('privateLog');
  const msgs = view.storyMessages || [];
  const html = msgs.map(m => {
    const t = m.at ? `<span class="bubble-time">${fmtTime(m.at)}</span>` : '';
    if (m.kind === 'ask') return `<div class="bubble me">${esc(m.text)}${t}</div>`;
    if (m.kind === 'answer' || m.kind === 'storyteller') return `<div class="bubble st"><b>说书人</b>${esc(m.text)}${t}</div>`;
    if (m.kind === 'info') return `<div class="bubble st skill"><b>${m.skill ? '技能结算' : '说书人'}</b>${esc(m.text)}${t}</div>`;
    if (m.kind === 'system') return `<div class="bubble sys">${esc(m.text)}</div>`;
    return `<div class="bubble info"><b>说书人私信</b>${esc(m.text)}${t}</div>`;
  }).join('') + (view.pendingAsk ? '<div class="bubble sys pending-b">已送达，等待说书人回复…</div>' : '');
  fillLog(box, html || '<div class="hint">还没有对话，向说书人提问试试（规则 / 自己的状态 / 角色技能）。</div>',
    msgs.length + '|' + (msgs[msgs.length - 1]?.at || '') + '|' + (view.pendingAsk ? 1 : 0));
}
function renderWhispers() {
  const view = state.view, box = $('whisperLog');
  const list = view.whispers || [];
  const html = list.map(m => `<div class="bubble ${m.from === state.playerId ? 'me' : 'st'}">${esc(m.text)}${m.at ? `<span class="bubble-time">${fmtTime(m.at)}</span>` : ''}</div>`).join('')
    || '<div class="hint">选一位玩家，私下聊两句（只有你们两人能看到）。</div>';
  fillLog(box, html, list.length + '|' + (list[list.length - 1]?.at || ''));
}
function renderEvil() {
  const view = state.view;
  if (!view.evilChat) return;
  $('evilMembers').textContent = '队友：' + (view.evilMembers || []).map(m => `${m.seat}号 ${m.name}（${m.roleName}）`).join('、');
  const list = view.evilChat || [];
  const html = list.length ? list.map(m => `<div class="evil-msg ${m.playerId === state.playerId ? 'me' : ''}"><b>${esc(m.name)}${m.at ? ` · ${fmtTime(m.at)}` : ''}</b>${esc(m.text)}</div>`).join('')
    : '<div class="hint" style="margin:auto">密语室已开启，还没有人说话。</div>';
  fillLog($('evilLog'), html, list.length + '|' + (list[list.length - 1]?.at || ''));
}
function renderNightAction() {
  const a = state.view.night?.awaiting, box = $('nightActionBox');
  if (!a) { box.classList.add('hidden'); state.nightSig = ''; return; }
  const sig = [a.playerId, a.label, (a.options || []).map(o => o.id).join(',')].join('|');
  if (state.nightSig === sig && !box.classList.contains('hidden')) return;
  state.nightSig = sig;
  box.classList.remove('hidden');
  box.innerHTML = `<h3>夜晚行动：${esc(a.label)}</h3><div class="hint" style="margin:2px 0">${esc(a.prompt || '')}</div>
    <div class="na-opts" id="nightTargets"></div><button class="btn btn-accent btn-sm" id="nightSubmit">确认行动</button>`;
  let chosen = [];
  const renderOpts = () => {
    $('nightTargets').innerHTML = (a.options || []).map(o => `<span class="na-opt ${chosen.includes(o.id) ? 'on' : ''}" data-id="${esc(o.id)}">${o.seat}号 ${esc(o.name)}</span>`).join('');
    $('nightTargets').querySelectorAll('.na-opt').forEach(el => {
      el.onclick = () => {
        const id = el.dataset.id;
        chosen = a.count === 2 ? (chosen.includes(id) ? chosen.filter(x => x !== id) : [...chosen, id].slice(-2)) : [id];
        renderOpts();
      };
    });
  };
  renderOpts();
  $('nightSubmit').onclick = () => api(`/api/games/${state.gameId}/night/action`, 'POST', { ...auth(), targetIds: chosen })
    .then(() => { toast('行动已提交'); return refreshView(); }).catch(e => toast(e.message));
}
function renderTimerBar() {
  const view = state.view, ds = view.dayState || {}, el = $('timerBar');
  if (!el) return;
  const sp = view.phase === 'day' && ds.mode === 'speech' ? (view.players || []).find(p => p.id === ds.currentSpeakerId) : null;
  const sig = [view.phase, ds.mode, ds.speechEndsAt || 0, ds.freeEndsAt || 0, sp?.id || '', sp?.seat || '', sp?.name || '', ds.currentSpeakerId === state.playerId ? 1 : 0].join('|');
  if (el.dataset.sig === sig) { tickTimers(); return; }
  el.dataset.sig = sig;
  if (view.phase === 'day' && ds.mode === 'speech' && ds.speechEndsAt) {
    const sp = (view.players || []).find(p => p.id === ds.currentSpeakerId);
    const mine = ds.currentSpeakerId === state.playerId;
    const sec = ds.speechSeconds || 120;
    el.innerHTML = timerHTML({
      title: mine ? '轮到你发言' : `${sp ? sp.seat + '号 ' + esc(sp.name) : '玩家'} 发言中`,
      sub: `从 1 号位顺时针 · 每人 ${Math.round(sec / 6) / 10} 分钟`,
      endsAt: ds.speechEndsAt, total: sec * 1000, cls: mine ? 'mine' : ''
    });
  } else if (view.phase === 'day' && ds.mode === 'free' && ds.freeEndsAt) {
    const sec = ds.freeSpeechSeconds || 120;
    el.innerHTML = timerHTML({ title: '自由发言（最后 2 分钟）', sub: '时间到后自动进入提名阶段', endsAt: ds.freeEndsAt, total: sec * 1000, cls: 'free' });
  } else el.innerHTML = '';
  tickTimers();
}
function renderActions() {
  const view = state.view, bar = $('actionBar');
  if (!bar) return;
  const m = view.me, ds = view.dayState || {};
  const cn = ds.currentNomination;
  const block = ds.onBlock;
  const actSig = JSON.stringify([view.phase, view.day, view.round, view.winner, view.winnerReason,
    ds.mode, ds.currentSpeakerId, ds.speechSeconds, ds.tieFloor,
    cn ? [cn.nominatorId, cn.nomineeId, (cn.votedIds || []).join(',')] : null,
    block ? [block.nomineeId, block.votes] : null,
    m.id, m.alive, m.ghostVote, m.status?.abilityUsed, m.publicAbility?.action || '', m.publicAbility?.trigger || '']);
  if (bar.dataset.sig === actSig) return;
  bar.dataset.sig = actSig;
  if (view.phase === 'ended') {
    bar.innerHTML = `<div class="vote-card" style="border-color:var(--gold);background:rgba(217,177,106,.08)">
      <div class="vote-title" style="color:var(--gold)">${view.winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利'}</div>
      <div style="font-size:12px;color:var(--muted)">${esc(view.winnerReason || '')}</div>
      <div class="vote-note">等待说书人开启下一局：同一房间、保留座位，会自动分配新角色。</div></div>`;
    return;
  }
  if (view.phase !== 'day') { bar.innerHTML = ''; return; }
  let html = '';
  if (ds.mode === 'speech' && ds.currentSpeakerId === m.id) {
    html += `<div class="vote-card" style="border-color:var(--gold);background:rgba(217,177,106,.08)">
      <div class="vote-title">轮到你发言（${Math.round((ds.speechSeconds || 120) / 6) / 10} 分钟）</div>
      <div class="vote-bar" style="grid-template-columns:1fr"><button class="btn btn-accent" id="finishSpeech">完成我的发言</button></div>
      <div class="vote-note">按 1 号位开始顺时针轮流发言，时间到会自动轮到下一位；全部说完后还有 2 分钟自由发言。</div></div>`;
  }
  if (m.publicAbility && m.publicAbility.trigger === 'day' && m.alive &&
      (m.publicAbility.action === 'gossip' || !m.status.abilityUsed)) {
    html += `<div class="player-actions"><button class="btn btn-danger btn-sm" id="pubAbility">公开使用：${esc(m.publicAbility.action || '能力')}</button></div>`;
  }
  if (cn) {
    const nom = (view.players || []).find(p => p.id === cn.nominatorId);
    const tgt = (view.players || []).find(p => p.id === cn.nomineeId);
    if (cn.nominatorId === m.id) {
      html += `<div class="vote-card"><div class="vote-title">你提名了 ${tgt ? tgt.seat + '号 ' + esc(tgt.name) : ''}</div>
        <div class="vote-note">提名者默认投赞成票且不能更改；等待其他人投票与说书人结算。</div></div>`;
    } else if (m.alive || m.ghostVote) {
      const voted = (cn.votedIds || []).includes(m.id);
      html += `<div class="vote-card">
        <div class="vote-title">${nom ? nom.seat + '号 ' + esc(nom.name) : '有人'} 提名了 ${tgt ? tgt.seat + '号 ' + esc(tgt.name) : ''}</div>
        <div class="vote-bar">
          <button class="btn btn-primary" id="voteYes">赞成处决</button>
          <button class="btn btn-ghost" id="voteNo">不投票</button>
        </div>
        <div class="vote-note">${!m.alive ? '你已死亡：投赞成票会消耗你唯一一次幽灵票。' : '存活人数一半（向上取整）且为最高票才进入待定区。'}${voted ? ' 你已投过票，可在此重新选择。' : ''}</div>
      </div>`;
    } else {
      html += `<div class="vote-card"><div class="vote-title">${nom ? nom.seat + '号 ' + esc(nom.name) : '有人'} 提名了 ${tgt ? tgt.seat + '号 ' + esc(tgt.name) : ''}</div>
        <div class="vote-note">你已死亡且幽灵票用完，无法投票。</div></div>`;
    }
  } else if (ds.mode === 'nomination') {
    const bn = block ? (view.players || []).find(p => p.id === block.nomineeId) : null;
    html += `<div class="vote-card" style="border-color:var(--border);background:var(--surface)">
      <div class="vote-title">提名阶段</div>
      <div class="vote-note">${block ? `当前待定：${bn ? bn.seat + '号 ' + esc(bn.name) : ''}（${block.votes} 票）` : '当前无人待定'}${ds.tieFloor !== null && ds.tieFloor !== undefined ? ` · 平票线 ${ds.tieFloor} 票（需要超过才能待定）` : ''}</div>
      <div class="vote-note">在圆桌上点其他玩家可发起提名；每人每天提名一次、被提名一次。</div>
    </div>`;
  }
  bar.innerHTML = html;
  const bind = (id, fn) => { const el = $(id); if (el) el.onclick = () => fn().catch(e => toast(e.message)); };
  bind('finishSpeech', () => api(`/api/games/${state.gameId}/day/speech/finish`, 'POST', auth()).then(refreshView));
  if (cn) {
    bind('voteYes', () => api(`/api/games/${state.gameId}/day/vote`, 'POST', { ...auth(), nomineeId: cn.nomineeId, vote: true }).then(() => { toast('已投赞成票'); return refreshView(); }));
    bind('voteNo', () => api(`/api/games/${state.gameId}/day/vote`, 'POST', { ...auth(), nomineeId: cn.nomineeId, vote: false }).then(() => { toast('已记录不投票'); return refreshView(); }));
  }
  bind('pubAbility', openPublicAbilityModal);
}
function openPublicAbilityModal() {
  const view = state.view, me = view.me;
  showModal('公开触发能力', `<p class="hint">${esc(me.role.ability)}</p>
    <label class="field-label">目标玩家（如需要）</label>
    <select id="pubTarget" class="input"><option value="">无 / 不指定</option>${(view.players || []).filter(p => p.id !== me.id).map(p => `<option value="${p.id}">${p.seat}号 ${esc(p.name)}</option>`).join('')}</select>
    <label class="field-label">公开宣告（如需要）</label>
    <input id="pubDecl" class="input" placeholder="例如：我赌你是恶魔">
    <div class="row"><button class="btn btn-danger btn-sm" id="pubConfirm">公开宣布</button></div>`);
  $('pubConfirm').onclick = () => api(`/api/games/${state.gameId}/day/public-ability`, 'POST', { ...auth(), targetId: $('pubTarget').value || undefined, declaration: $('pubDecl').value })
    .then(j => { closeModal(); toast(j.result?.text || '已公开宣布'); return refreshView(); }).catch(e => toast(e.message));
}
function renderBoard() {
  const view = state.view;
  if (!view || view.phase === 'waiting') return;
  if (state.script && state.sheetSig !== state.script.id) {
    state.sheetSig = state.script.id;
    $('boardSheet').innerHTML = roleSheet(Object.values(state.script.characters), state.script.name);
  }
}
function renderReviewHint() {
  const el = $('reviewHint'); if (!el) return;
  el.textContent = state.view.reviewMode === 'human_review'
    ? 'AI 先出草稿，真人说书人确认后你才会收到答案。'
    : 'AI 自动回答模式。';
}
function renderGame() {
  const view = state.view; if (!view) return;
  $('gameTitle').textContent = view.roomName;
  $('phaseBadge').textContent = phaseLabel(view);
  $('aliveCount').textContent = `存活 ${(view.players || []).filter(p => p.alive).length}/${(view.players || []).length}`;
  $('evilTabBtn').classList.toggle('hidden', !view.evilChat);
  if (!view.evilChat && state.chatTab === 'evil') setChatTab('public');
  renderMyRole(); renderSkillCard(); renderRoundTable(); renderChatTarget();
  renderPublicLog(); renderPrivateLog(); renderWhispers(); renderEvil();
  renderNightAction(); renderActions(); renderTimerBar(); renderBoard(); renderReviewHint();
  updateBadges();
  tickTimers();
}

/* ---------------- 通知栏 ---------------- */
function nameOf(view, id) {
  const p = (view.players || []).find(x => x.id === id);
  return p ? `${p.seat}号 ${p.name}` : '玩家';
}
function detectNotifs(prev, view) {
  if (!prev || !view || prev.id !== view.id) return;
  if (prev.phase === 'waiting' && view.phase !== 'waiting') {
    notify('游戏开始', `你的角色是「${view.me?.role?.name || ''}」，点右侧板子查看能力`, 'good');
    return;
  }
  if (view.phase === 'waiting' || prev.phase === 'waiting') return;
  // 公开信息（天亮 / 处决 / 公开能力）
  const newPub = (view.publicMessages || []).slice((prev.publicMessages || []).length);
  for (const m of newPub) {
    const clean = String(m.text || '').replace(/^【[^】]*】\s*/, '');
    if (m.kind === 'dawn') notify('天亮了', clean, 'good');
    else if (m.kind === 'execution') notify('处决', clean);
    else if (m.kind === 'public') notify('公开能力', clean);
  }
  if (prev.phase === 'day' && view.phase === 'night') notify('天黑请闭眼', `第 ${view.day} 夜开始`);
  // 私信
  const newPriv = (view.privateMessages || []).slice((prev.privateMessages || []).length);
  for (const m of newPriv) {
    if (['answer', 'storyteller', 'info'].includes(m.kind)) notify('说书人给你发私信', String(m.text).slice(0, 44));
    else if (m.kind === 'whisper') notify('玩家私信', String(m.text).slice(0, 44));
  }
  // 邪恶密语
  const newEvil = (view.evilChat || []).slice((prev.evilChat || []).length).filter(m => m.playerId !== state.playerId);
  if (newEvil.length) {
    const last = newEvil[newEvil.length - 1];
    notify('邪恶密语室', `${last.name}：${String(last.text).slice(0, 36)}`, 'evil');
  }
  // 发言
  const ds = view.dayState || {}, pds = prev.dayState || {};
  if (view.phase === 'day' && ds.mode === 'speech' && ds.currentSpeakerId === state.playerId && pds.currentSpeakerId !== state.playerId) {
    notify('轮到你发言', `${Math.round((ds.speechSeconds || 120) / 6) / 10} 分钟，按顺时针依次发言`, 'good');
  }
  // 新提名
  if (ds.currentNomination && !pds.currentNomination && ds.currentNomination.nominatorId !== state.playerId) {
    if (view.me.alive || view.me.ghostVote) notify('有人提名', `${nameOf(view, ds.currentNomination.nominatorId)} 提名了 ${nameOf(view, ds.currentNomination.nomineeId)}，请投票`);
  }
  // 夜晚行动
  const aw = view.night?.awaiting, paw = prev.night?.awaiting;
  if (aw && (!paw || paw.label !== aw.label)) notify('夜晚行动', `${aw.label || '请选择目标'}`);
  // 结束
  if (view.phase === 'ended' && prev.phase !== 'ended') {
    notify(view.winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利', view.winnerReason || '', 'good');
  }
}

/* ---------------- 视图应用与实时连接 ---------------- */
function resetLocalCaches() {
  state.seenDawn = ''; state.skillSig = ''; state.nightSig = ''; state.sheetSig = '';
  ['publicLog', 'privateLog', 'whisperLog', 'evilLog'].forEach(id => { const el = $(id); if (el) el.dataset.sig = ''; });
  state.unreadSeen = { priv: 0, wh: 0, ev: 0 };
}
function applyView(view) {
  if (!view) return;
  state.viewSig = viewSignature(view);
  const prev = state.view && view && state.view.id === view.id ? state.view : null;
  const prevRound = state.round;
  state.view = view;
  detectNotifs(prev, view);
  if (prevRound && (view.round || 1) !== prevRound) resetLocalCaches();
  state.round = view.round || 1;
  if (view.phase === 'waiting') { showScreen('wait'); renderWaiting(); }
  else { showScreen('game'); renderGame(); }
  if (!state.script || state.script.id !== view.script.id) {
    state.scriptId = view.script.id;
    api('/api/scripts/' + view.script.id).then(j => {
      state.script = j.script;
      if (state.view && state.view.script.id === j.script.id && state.view.phase !== 'waiting') renderBoard();
    }).catch(() => {});
  }
}
// 热刷新/SSE 共用：视图没变就跳过重绘
function applyViewIfChanged(view) {
  if (!view) return false;
  if (state.view && viewSignature(view) === state.viewSig) return false;
  applyView(view); return true;
}
function startStream() {
  startPolling(); // 热刷新始终开启，不依赖 SSE
  // 测试台内嵌多个机器人手机框时只走热刷新，避免浏览器同域 SSE 长连接数被占满
  if (EMBED) return;
  if (state.stream || !state.gameId || !state.playerId) return;
  state.stream = connectStream(
    `/api/games/${state.gameId}/stream?role=player&playerId=${encodeURIComponent(state.playerId)}&token=${encodeURIComponent(state.token || '')}`,
    view => { state.streamOn = true; setLive(true); applyViewIfChanged(view); },
    ok => {
      state.streamOn = !!ok; setLive(!!ok);
      if (ok && state.hot) state.hot.kick(); // 推送重连后立刻校准一次
    }
  );
}
function closeStream() {
  stopPolling();
  if (state.stream) { state.stream.close(); state.stream = null; }
  state.streamOn = false; setLive(false);
}
function startPolling() {
  if (state.hot) return;
  state.hot = startAutoRefresh(() => refreshView(true), { intervalMs: 1500 });
}
function stopPolling() {
  if (state.hot) { state.hot.stop(); state.hot = null; }
}
function kickToLogin(msg) {
  closeStream(); stopPolling();
  state.token = ''; state.view = null; state.viewSig = ''; state.playerId = '';
  if (!EMBED && !SOLO) { localStorage.removeItem('ct_player_token'); localStorage.removeItem('ct_player_id'); }
  showScreen('join');
  $('inRoom').value = state.gameId || '';
  $('inName').value = EMBED ? '' : (localStorage.getItem('ct_player_name') || '');
  $('inPin').value = '';
  toast(msg || '登录已失效，请用名字+密码重新登录');
  setTimeout(() => { const el = $('inPin'); if (el) el.focus(); }, 80);
}
async function refreshView(silent) {
  if (!state.gameId || !state.playerId) return;
  if (state.refreshing) return;
  state.refreshing = true;
  try {
    const j = await api(`/api/games/${state.gameId}/player/${encodeURIComponent(state.playerId)}?token=${encodeURIComponent(state.token)}`);
    applyViewIfChanged(j.view);
  } catch (e) {
    if (e.code === 'PLAYER_AUTH' || e.code === 'FORBIDDEN') kickToLogin('登录已失效（可能已在其他设备登录）：请用名字+座位密码重新登录');
    else if (!silent && Date.now() - state.lastRefreshToast > 6000) {
      state.lastRefreshToast = Date.now();
      toast('连接失败：' + e.message);
    }
  } finally { state.refreshing = false; }
}

/* ---------------- 聊天与提问 ---------------- */
async function sendChat(text, targetId) {
  const msg = String(text || '').trim();
  if (!msg) return;
  await api(`/api/games/${state.gameId}/chat`, 'POST', { ...auth(), targetId: targetId || 'all', text: msg });
  ['publicInput', 'quickInput', 'whisperInput', 'quickMsg'].forEach(id => { const el = $(id); if (el) el.value = ''; });
  toast(targetId && targetId !== 'all' ? '已发送私聊' : '已发送');
  await refreshView();
}
$('publicSend').onclick = () => sendChat($('publicInput').value, 'all').catch(e => toast(e.message));
$('publicInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('publicSend').click(); } };
$('quickSend').onclick = () => sendChat($('quickInput').value, 'all').catch(e => toast(e.message));
$('quickInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('quickSend').click(); } };
$('whisperSend').onclick = () => sendChat($('whisperInput').value, $('chatTarget').value).catch(e => toast(e.message));
$('whisperInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('whisperSend').click(); } };
$('askBtn').onclick = async () => {
  const q = $('askInput').value.trim();
  if (!q) return toast('请输入要问说书人的内容');
  const btn = $('askBtn'); btn.disabled = true;
  try {
    const j = await api(`/api/games/${state.gameId}/ai/ask`, 'POST', { ...auth(), question: q });
    $('askInput').value = '';
    if (j.pending) toast('已发送，等待说书人确认回复');
    else if (j.direct) toast('已由规则引擎本地结算');
    else toast('已送达');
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
    .then(() => { closeModal(); toast('已提交，等待说书人核对'); return refreshView(); }).catch(e => toast(e.message));
};

/* ---------------- 加入 / 重连 ---------------- */
async function enterRoom(room, name, token, pin) {
  closeStream(); stopPolling();
  const r = await api(`/api/games/${encodeURIComponent(room)}/join`, 'POST', { name, pin: pin || undefined, token: token || undefined });
  state.gameId = room; state.playerId = r.playerId; state.seat = r.seat; state.token = r.token;
  state.round = 0; state.view = null; state.viewSig = ''; state.script = null; state.scriptId = '';
  resetLocalCaches();
  if (!EMBED && !SOLO) {
    localStorage.setItem('ct_player_room', room);
    localStorage.setItem('ct_player_id', r.playerId);
    localStorage.setItem('ct_player_token', r.token);
    if (name || r.name) localStorage.setItem('ct_player_name', name || r.name);
  }
  applyView(r.view);
  startStream(); startPolling();
  toast(r.relogin && !token ? `欢迎回来，已进入 ${r.seat} 号座位` : `已入座 ${r.seat}号`);
}
$('joinBtn').onclick = async () => {
  const room = $('inRoom').value.trim(), name = $('inName').value.trim(), pin = $('inPin').value.trim();
  if (!room) return toast('请输入房间号');
  if (!name) return toast('请输入你的名字');
  if (!/^\d{4,8}$/.test(pin)) return toast('请输入 4-8 位数字座位密码');
  try { await enterRoom(room, name, '', pin); $('inPin').value = ''; } catch (e) { toast(e.message); }
};
$('inPin').onkeydown = e => { if (e.key === 'Enter') $('joinBtn').click(); };
$('inName').onkeydown = e => { if (e.key === 'Enter') $('inPin').focus(); };
$('inRoom').onkeydown = e => { if (e.key === 'Enter') $('inName').focus(); };
bindModal();
(async function init() {
  try {
    await loadConfig();
    const q = new URLSearchParams(location.search);
    if (EMBED) {
      // 测试台手机框：直接用地址栏里的房间号 + 机器人令牌进入，不碰本机存档
      const eroom = q.get('room') || '', etoken = q.get('token') || '';
      $('inRoom').value = eroom;
      if (eroom && etoken) {
        try { await enterRoom(eroom, '', etoken); return; } catch (e) { toast('进入测试房间失败：' + e.message); }
      }
      showScreen('join');
      return;
    }
    const storedRoom = localStorage.getItem('ct_player_room') || '';
    const room = q.get('room') || storedRoom;
    const qToken = q.get('token') || '';
    const token = qToken || (room && room === storedRoom ? (localStorage.getItem('ct_player_token') || '') : '');
    const storedName = localStorage.getItem('ct_player_name') || '';
    $('inRoom').value = room || '';
    $('inName').value = storedName;
    if (room && token) {
      try { await enterRoom(room, storedName, token); return; } catch (e) { /* 令牌失效则显示登录页，用名字+密码重新登录 */ }
    }
    showScreen('join');
    if (!room) $('inRoom').focus(); else if (storedName && room === storedRoom) $('inPin').focus(); else $('inName').focus();
  } catch (e) { toast('初始化失败：' + e.message); }
})();
