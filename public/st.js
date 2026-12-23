'use strict';
// 两种直达模式：
// - embed=1：被测试台手机框内嵌，不读写浏览器里的房间存档、只走热刷新
// - room=&key=：从测试台点「进入说书人端」独立打开该房间（走正常 SSE，不改写本机存档，多个房间可并存）
const ST_QS = new URLSearchParams(location.search);
const EMBED = ST_QS.has('embed');
const SOLO = !EMBED && !!ST_QS.get('room') && !!ST_QS.get('key');
const STRENGTHS = ['信息', '发言', '伪装', '搅局', '保护', '主动', '抗刀'];
const state = {
  scripts: [], selected: null, count: 9,
  gameId: EMBED || SOLO ? (ST_QS.get('room') || '') : (localStorage.getItem('ct_st_game') || ''),
  stKey: EMBED || SOLO ? (ST_QS.get('key') || '') : (localStorage.getItem('ct_st_key') || ''),
  session: localStorage.getItem('ct_st_session') || '',
  view: null, roles: [],
  tab: 'grim', chatTab: 'dm', moreTab: 'sheet',
  dmPlayer: (EMBED || SOLO) ? '' : (localStorage.getItem('ct_st_dm') || ''), dmSig: '', dmThreadsSig: '', dmAiBusy: false,
  statusSig: '', sheetSig: '', stream: null, streamOn: false, viewSig: '', hot: null, lastRefreshToast: 0
};

/* ---------------- 基础渲染工具 ---------------- */
function stars(level) {
  const n = Math.max(1, Math.min(5, Number(level) || 1));
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}
function difficultyDots(level) {
  return `<span class="diff-dots">${[1, 2, 3, 4, 5].map(i => `<i class="${i <= level ? 'on' : ''}"></i>`).join('')}</span>`;
}
function copyText(t) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(t).then(() => toast('已复制'), () => toast('复制失败，请长按选择'));
  toast('请长按链接复制');
}
function v() { return state.view; }
function fillLog(box, html, sig) {
  if (!box) return;
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.innerHTML = html;
  box.scrollTop = box.scrollHeight;
}
function showScreen(name) {
  const map = { login: 'screenLogin', lobby: 'screenLobby', wait: 'screenWait', desk: 'screenDesk' };
  Object.entries(map).forEach(([k, id]) => $(id).classList.toggle('hidden', k !== name));
}
function setLive(ok) {
  ['liveDot', 'waitLiveDot'].forEach(id => { const el = $(id); if (el) el.classList.toggle('on', !!ok); });
}

/* ---------------- 开局大厅：选板子 → 选人数 → 创建房间 ---------------- */
function renderScriptOptions() {
  $('scriptCount').textContent = `${state.scripts.length} 个板子`;
  $('scriptSelect').innerHTML = state.scripts.map(s =>
    `<option value="${esc(s.id)}">${stars(s.difficultyLevel)} ${esc(s.name)} · 适合 ${s.minPlayers}–${s.maxPlayers} 人（推荐 ${esc(s.recommendedPlayers)}）</option>`).join('');
  if (state.selected) $('scriptSelect').value = state.selected.id;
}
function selectScript(id) {
  const s = state.scripts.find(x => x.id === id);
  if (!s) return;
  state.selected = s;
  const m = String(s.recommendedPlayers || '').match(/\d+/);
  let n = m ? Number(m[0]) : Math.round((s.minPlayers + s.maxPlayers) / 2);
  state.count = Math.min(s.maxPlayers, Math.max(s.minPlayers, n));
  $('roomName').value = $('roomName').value || `${s.name} · 圆桌局`;
  $('selectedScriptInfo').innerHTML = `
    <div class="sb-top"><b>${esc(s.name)}</b>${difficultyDots(s.difficultyLevel)}<span class="pill">${esc(s.difficultyLabel || '')}</span></div>
    <div class="sb-meta"><span class="pill">适合 ${s.minPlayers}–${s.maxPlayers} 人</span><span class="pill gold">推荐 ${esc(s.recommendedPlayers)}</span><span class="pill">${s.characters} 个角色</span></div>
    <div class="hint" style="margin:5px 0 0">${esc(s.description || '')}<br>${esc(s.source || '')}${s.category ? ' · ' + esc(s.category) : ''}</div>`;
  renderScriptOptions();
  renderCount();
}
function renderCount() {
  if (!state.selected) return;
  const s = state.selected;
  state.count = Math.min(s.maxPlayers, Math.max(s.minPlayers, state.count));
  $('playerCount').textContent = state.count;
  $('countRange').textContent = `本板适合 ${s.minPlayers}–${s.maxPlayers} 人 · 推荐 ${s.recommendedPlayers}`;
  $('cntMinus').disabled = state.count <= s.minPlayers;
  $('cntPlus').disabled = state.count >= s.maxPlayers;
}
$('scriptSelect').onchange = e => selectScript(e.target.value);
$('cntMinus').onclick = () => { state.count--; renderCount(); };
$('cntPlus').onclick = () => { state.count++; renderCount(); };
$('createRoomBtn').onclick = async () => {
  if (!state.selected) return toast('先选择一个板子');
  const btn = $('createRoomBtn'); btn.disabled = true;
  try {
    const j = await api('/api/rooms', 'POST', {
      scriptId: state.selected.id, roomName: $('roomName').value.trim() || undefined,
      playerCount: state.count, settings: { reviewMode: $('reviewMode').value }
    });
    closeStream();
    state.gameId = j.gameId; state.stKey = j.stKey;
    if (!EMBED && !SOLO) { localStorage.setItem('ct_st_game', j.gameId); localStorage.setItem('ct_st_key', j.stKey); }
    state.dmPlayer = ''; state.dmSig = ''; state.dmThreadsSig = ''; state.statusSig = ''; state.sheetSig = '';
    applyView(j.view);
    startStream();
    toast('房间已创建，把链接发给玩家吧');
  } catch (e) {
    if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message);
  } finally { btn.disabled = false; }
};

/* ---------------- 等待房间：邀请 / 备注 / 排座 ---------------- */
function renderWaiting() {
  const view = state.view;
  if (!view || view.phase !== 'waiting') return;
  const ws = view.waiting || {};
  const cap = ws.capacity || view.script.maxPlayers || 0;
  const minP = ws.minPlayers || view.script.minPlayers;
  const maxP = ws.maxPlayers || view.script.maxPlayers;
  $('waitTitle').textContent = `${view.script.name} · 等待玩家加入`;
  $('waitSub').textContent = `房间号 ${view.id} · ${view.round || 1} 局准备中`;
  $('waitCount').textContent = `${view.grimoire.length}/${cap}`;

  const link = `${shareBase()}/player.html?room=${view.id}`;
  if ($('inviteBox').dataset.sig !== link) {
    $('inviteBox').dataset.sig = link;
    $('inviteBox').innerHTML = `
      <div class="invite-qr">${qrImg(link)}</div>
      <div class="invite-info">
        <div class="invite-code">房间号 <b>${esc(view.id)}</b></div>
        <div class="hint" style="margin:4px 0">同一 WiFi 下打开链接或扫码，输入名字即可进房。</div>
        <div class="join-link">${esc(link)}</div>
        <div class="row" style="margin:6px 0 0"><button class="btn btn-accent btn-sm" id="copyInvite">复制加入链接</button></div>
      </div>`;
    $('copyInvite').onclick = () => copyText(link);
  }

  // 玩家列表：内容没变不重建（避免每次轮询/别人的消息导致输入框失焦、页面闪动）
  const players = view.grimoire.slice().sort((a, b) => a.seat - b.seat);
  const listSig = cap + '|' + players.map(p => {
    const pr = p.profile || {};
    return [p.id, p.name, p.seat, p.remark || '', pr.level || '', (pr.strengths || []).join('+'), pr.prefersEvil ? 1 : 0].join('/');
  }).join('|');
  const listBox = $('waitList');
  if (listBox.dataset.sig !== listSig) {
    // 保留正在输入的备注草稿与焦点
    const active = document.activeElement && listBox.contains(document.activeElement) ? document.activeElement : null;
    const activePid = active?.dataset.pid || '', activeCls = active?.className || '';
    const selStart = active && 'selectionStart' in active ? active.selectionStart : null;
    const drafts = {};
    listBox.querySelectorAll('.wl-remark').forEach(el => { if (el.value !== (players.find(x => x.id === el.dataset.pid)?.remark || '')) drafts[el.dataset.pid] = el.value; });
    listBox.dataset.sig = listSig;
    listBox.innerHTML = players.map(p => {
      const pr = p.profile || {};
      return `<div class="wl-row" data-pid="${esc(p.id)}">
        <select class="input wl-seat" data-pid="${esc(p.id)}" aria-label="圆桌位置">${Array.from({ length: cap }, (_, i) => `<option value="${i + 1}" ${p.seat === i + 1 ? 'selected' : ''}>${i + 1} 号位</option>`).join('')}</select>
        <div class="wl-mid">
          <div class="wl-name" data-pid="${esc(p.id)}" title="点这里设置熟练度与个人特点">${esc(p.name)}
            <span class="pill ${pr.level === 'newbie' ? 'gold' : ''}">${pr.level === 'newbie' ? '新人' : '老手'}</span>
            ${p.remark ? `<small style="color:var(--muted);font-weight:400">备注：${esc(p.remark)}</small>` : ''}
          </div>
          <input class="input wl-remark" data-pid="${esc(p.id)}" value="${esc(drafts[p.id] ?? p.remark ?? '')}" placeholder="说书人备注（如：阿杰 / 第一次玩）" maxlength="16">
        </div>
        <button class="wl-del" data-pid="${esc(p.id)}" aria-label="移出房间">×</button>
      </div>`;
    }).join('');
    listBox.querySelectorAll('.wl-seat').forEach(el => el.onchange = () => postPlayerMeta(el.dataset.pid, { seat: Number(el.value) }));
    listBox.querySelectorAll('.wl-remark').forEach(el => el.onchange = () => postPlayerMeta(el.dataset.pid, { remark: el.value }));
    listBox.querySelectorAll('.wl-name').forEach(el => el.onclick = () => openProfileModal(el.dataset.pid));
    listBox.querySelectorAll('.wl-del').forEach(el => el.onclick = () => {
      const p = view.grimoire.find(x => x.id === el.dataset.pid);
      if (!p || !confirm(`把 ${p.name} 移出房间？`)) return;
      api(`/api/games/${state.gameId}/lobby/remove`, 'POST', { stKey: state.stKey, playerId: p.id })
        .then(j => { applyView(j.view); toast('已移出房间'); }).catch(e => toast(e.message));
    });
    if (activePid) {
      const again = [...listBox.querySelectorAll('.wl-remark, .wl-seat')].find(el => el.dataset.pid === activePid && el.className.includes(activeCls.split(' ')[0]));
      if (again) { again.focus(); if (selStart !== null && 'setSelectionRange' in again) { try { again.setSelectionRange(selStart, selStart); } catch (e) {} } }
    }
  }
  $('waitEmpty').textContent = players.length ? '' : '还没有人加入，把上面的链接 / 二维码发给玩家吧。';

  const occupied = new Map(players.map(p => [p.seat, p]));
  const seatSig = cap + '|' + players.map(p => `${p.seat}:${p.remark || p.name}`).join('|');
  if ($('waitSeats').dataset.sig !== seatSig) {
    $('waitSeats').dataset.sig = seatSig;
    $('waitSeats').innerHTML = Array.from({ length: cap }, (_, i) => {
      const s = i + 1, p = occupied.get(s);
      return `<span class="wait-seat-tag" style="${p ? 'border-style:solid;border-color:var(--gold);color:var(--gold)' : ''}">${s}号位 ${p ? esc(p.remark || p.name) : '空'}</span>`;
    }).join('');
  }

  const can = !!ws.canStart;
  const btn = $('startGameBtn');
  btn.disabled = !can;
  btn.textContent = can ? `开始游戏 · 分配角色（${players.length} 人）`
    : (players.length < minP ? `还差 ${minP - players.length} 人可开始（需 ${minP}-${maxP} 人）` : `人数超出上限（最多 ${maxP} 人）`);
}
async function postPlayerMeta(playerId, patch) {
  try {
    const j = await api(`/api/games/${state.gameId}/lobby/player`, 'POST', { stKey: state.stKey, playerId, ...patch });
    applyView(j.view);
    toast(patch.seat !== undefined ? '圆桌位置已更新' : '备注已保存');
  } catch (e) { toast(e.message); renderWaiting(); }
}
function openProfileModal(playerId) {
  const p = state.view.grimoire.find(x => x.id === playerId);
  if (!p) return;
  const pr = p.profile || { level: 'veteran', strengths: [], prefersEvil: false };
  showModal(`${p.seat}号 ${esc(p.name)} · 玩家画像`, `
    <p class="hint">用于 AI 配角时平衡阵营与角色适配（新人会被分到更省心的角色）。</p>
    <label class="field-label">熟练度</label>
    <select id="pmLevel" class="input">
      <option value="newbie" ${pr.level === 'newbie' ? 'selected' : ''}>新人</option>
      <option value="veteran" ${pr.level === 'veteran' ? 'selected' : ''}>老手</option>
    </select>
    <label class="field-label">个人特点（可多选）</label>
    <div class="trait-chips" id="pmTraits">
      ${STRENGTHS.map(t => `<label class="${(pr.strengths || []).includes(t) ? 'on' : ''}"><input type="checkbox" value="${t}" ${(pr.strengths || []).includes(t) ? 'checked' : ''}>${t}</label>`).join('')}
      <label class="evil ${pr.prefersEvil ? 'on' : ''}"><input type="checkbox" id="pmEvil" ${pr.prefersEvil ? 'checked' : ''}>想玩邪恶</label>
    </div>
    <div class="row"><button class="btn btn-accent" id="pmSave">保存画像</button></div>`);
  document.querySelectorAll('#pmTraits input').forEach(el => { el.onchange = () => el.closest('label').classList.toggle('on', el.checked); });
  $('pmSave').onclick = async () => {
    const strengths = [...document.querySelectorAll('#pmTraits input[type=checkbox]:checked')].map(x => x.value).filter(x => STRENGTHS.includes(x));
    try {
      const j = await api(`/api/games/${state.gameId}/lobby/player`, 'POST', {
        stKey: state.stKey, playerId,
        profile: { level: $('pmLevel').value, strengths, prefersEvil: $('pmEvil').checked }
      });
      closeModal(); applyView(j.view); toast('画像已保存');
    } catch (e) { toast(e.message); }
  };
}
$('startGameBtn').onclick = async () => {
  const btn = $('startGameBtn');
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const j = await api(`/api/games/${state.gameId}/start`, 'POST', { stKey: state.stKey });
    setTab('grim'); applyView(j.view); toast('已分配角色，进入首夜');
  } catch (e) { toast(e.message); renderWaiting(); }
};
$('waitBack').onclick = exitRoom;
$('backLobby').onclick = exitRoom;
function exitRoom() {
  if (!confirm('退出当前房间？房间会保留在服务端，但需要房间号和密钥才能回来。')) return;
  closeStream();
  state.gameId = ''; state.stKey = ''; state.view = null; state.viewSig = '';
  state.dmSig = ''; state.dmThreadsSig = ''; state.statusSig = ''; state.sheetSig = '';
  if (!EMBED && !SOLO) { localStorage.removeItem('ct_st_game'); localStorage.removeItem('ct_st_key'); }
  showScreen('lobby');
}

/* ---------------- 视图路由 + 通知栏 ---------------- */
function applyView(view) {
  if (!view) return;
  state.viewSig = viewSignature(view);
  const prev = state.view && view && state.view.id === view.id ? state.view : null;
  state.view = view;
  detectNotifs(prev, view);
  if (view.phase === 'waiting') { showScreen('wait'); renderWaiting(); return; }
  showScreen('desk'); renderDesk();
}
// 热刷新/SSE 共用：视图没变就跳过重绘
function applyViewIfChanged(view) {
  if (!view) return false;
  if (state.view && viewSignature(view) === state.viewSig) return false;
  applyView(view); return true;
}
function detectNotifs(prev, view) {
  if (!prev || !view || prev.id !== view.id) return;
  if (prev.phase === 'waiting' && view.phase === 'waiting') {
    if (view.grimoire.length > prev.grimoire.length) {
      const old = new Set(prev.grimoire.map(p => p.id));
      const np = view.grimoire.find(p => !old.has(p.id));
      if (np) notify('玩家加入', `${np.seat}号 ${np.name} 进入了房间（${view.grimoire.length}/${view.waiting?.capacity || ''}）`);
    } else if (view.grimoire.length < prev.grimoire.length) {
      const ids = new Set(view.grimoire.map(p => p.id));
      const gone = prev.grimoire.find(p => !ids.has(p.id));
      if (gone) notify('玩家离开', `${gone.seat}号 ${gone.name} 离开了房间`);
    }
    return;
  }
  if (prev.phase === 'waiting' && view.phase !== 'waiting') {
    notify('游戏开始', `${view.script.name} · ${view.grimoire.length} 人，已分配角色并进入首夜`, 'good');
    return;
  }
  if (prev.phase === 'night' && view.phase === 'day') {
    const newPub = (view.publicMessages || []).slice((prev.publicMessages || []).length);
    const dawn = [...newPub].reverse().find(m => m.kind === 'dawn');
    notify('天亮了', dawn ? dawn.text.replace(/^【[^】]*】\s*/, '') : `第 ${view.day} 天开始`);
  } else if (prev.phase === 'day' && view.phase === 'night') {
    notify('夜幕降临', `第 ${view.day} 夜 · 请所有人闭眼`);
  }
  if (view.phase === 'ended' && prev.phase !== 'ended') {
    notify(view.winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利', view.winnerReason || '对局结束', 'good');
  }
  // 新待核对
  const prevPending = new Set((prev.approvals || []).filter(a => a.status === 'pending').map(a => a.id));
  const np = (view.approvals || []).find(a => a.status === 'pending' && !prevPending.has(a.id));
  if (np) notify(np.kind === 'ability' ? '能力请求待核对' : '玩家提问待核对', `${np.seat}号 ${np.playerName}：${String(np.question || '').slice(0, 36)}`);
  // 玩家私信
  for (const t of view.privateThreads || []) {
    const pt = (prev.privateThreads || []).find(x => x.playerId === t.playerId);
    const pc = pt ? pt.messages.length : 0;
    if (t.messages.length > pc) {
      const last = t.messages[t.messages.length - 1];
      if (last.kind === 'ask') notify('玩家私信', `${t.seat}号 ${t.name}：${String(last.text).slice(0, 36)}`);
    }
  }
  // 夜间等待行动
  const aw = view.night?.awaiting, paw = prev.night?.awaiting;
  if (aw && (!paw || paw.playerId !== aw.playerId || paw.label !== aw.label)) {
    const who = (view.grimoire || []).find(p => p.id === aw.playerId);
    notify('夜晚行动', `${who ? who.seat + '号 ' + who.name : '玩家'} 等待行动：${aw.label || ''}`);
  }
}

/* ---------------- 实时连接 + 热刷新 ---------------- */
function startHotRefresh() {
  if (state.hot || !state.gameId) return;
  state.hot = startAutoRefresh(() => refreshView(true), { intervalMs: 1500 });
}
function stopHotRefresh() {
  if (state.hot) { state.hot.stop(); state.hot = null; }
}
function startStream() {
  startHotRefresh(); // 无论 SSE 是否可用，都定时自动刷新兜底
  // 测试台内嵌多个手机框时，只走热刷新：浏览器同域最多约 6 条长连接，多个 SSE 会互相占满导致卡住
  if (EMBED) return;
  if (state.stream || !state.gameId || !state.stKey) return;
  state.stream = connectStream(
    `/api/games/${state.gameId}/stream?role=st&key=${encodeURIComponent(state.stKey)}`,
    view => { state.streamOn = true; setLive(true); applyViewIfChanged(view); },
    ok => {
      state.streamOn = !!ok; setLive(!!ok);
      if (ok && state.hot) state.hot.kick(); // 推送重连后立刻校准一次
    }
  );
}
function closeStream() {
  stopHotRefresh();
  if (state.stream) { state.stream.close(); state.stream = null; }
  state.streamOn = false; setLive(false);
}
async function refreshView(silent) {
  if (!state.gameId || !state.stKey) return;
  try {
    const j = await api(`/api/games/${state.gameId}/st?key=${encodeURIComponent(state.stKey)}`);
    applyViewIfChanged(j.view);
  } catch (e) {
    if (e.code === 'ST_AUTH') { showLogin(e.message); return; }
    if (!silent && Date.now() - state.lastRefreshToast > 6000) {
      state.lastRefreshToast = Date.now();
      toast('房间连接失败：' + e.message);
    }
  }
}

/* ---------------- 房间主界面（三键） ---------------- */
function setTab(tab) {
  state.tab = tab;
  const ids = { chat: 'pageChat', grim: 'pageGrim', more: 'pageMore' };
  Object.entries(ids).forEach(([k, id]) => $(id).classList.toggle('active', k === tab));
  document.querySelectorAll('.m-tabbar [data-page]').forEach(el => el.classList.toggle('active', el.dataset.page === tab));
}
document.querySelectorAll('.m-tabbar [data-page]').forEach(el => { el.onclick = () => setTab(el.dataset.page); });
$('pageChat').querySelectorAll('.chat-tab').forEach(el => {
  el.onclick = () => {
    const t = el.dataset.ctab;
    state.chatTab = t;
    $('pageChat').querySelectorAll('.chat-tab').forEach(x => x.classList.toggle('active', x === el));
    $('ctabDm').classList.toggle('hidden', t !== 'dm');
    $('ctabApprove').classList.toggle('hidden', t !== 'approve');
    if (t === 'approve') renderApprovals(true);
  };
});
$('moreTabs').querySelectorAll('.chat-tab').forEach(el => {
  el.onclick = () => {
    const t = el.dataset.mtab;
    state.moreTab = t;
    $('moreTabs').querySelectorAll('.chat-tab').forEach(x => x.classList.toggle('active', x === el));
    ['sheet', 'status', 'record', 'ai', 'evil'].forEach(k => {
      const box = $('mtab' + k.charAt(0).toUpperCase() + k.slice(1));
      if (box) box.classList.toggle('active', k === t);
    });
  };
});

function renderDesk() {
  const view = state.view;
  if (!view) return;
  if (view.phase === 'waiting') { showScreen('wait'); renderWaiting(); return; }
  showScreen('desk');
  $('deskTitle').textContent = view.roomName;
  $('phaseBadge').textContent = phaseLabel(view);
  $('roundBadge').textContent = `第 ${view.round || 1} 局`;
  $('aliveBadge').textContent = `存活 ${(view.grimoire || []).filter(p => p.alive).length}/${(view.grimoire || []).length}`;
  $('misinfoBadge').textContent = `假信息 ${view.misinfoCount || 0} 条`;
  const ds = view.dayState || {};
  $('modeBadge').textContent = view.phase === 'night' ? '夜晚' : view.phase === 'ended' ? '已结束'
    : ds.mode === 'speech' ? '轮流发言' : ds.mode === 'nomination' ? '提名投票' : ds.freeEndsAt ? '自由发言' : '自由交流';
  renderRoundTable();
  renderTimerBar();
  renderActions();
  renderNightInfo();
  renderGrimoireTable();
  renderDM();
  renderApprovals();
  renderMorePage();
  updateBadges();
}

function renderRoundTable() {
  const view = state.view, box = $('roundTable');
  if (!box) return;
  const ds = view.dayState || {};
  const spk = ds.mode === 'speech' ? (ds.speechOrder?.[ds.speechIndex] || null) : null;
  const sig = JSON.stringify([
    view.phase, view.day, view.round, spk,
    (view.grimoire || []).map(p => [p.id, p.name, p.remark || '', p.seat, p.alive, p.roleName, p.alignment, p.displayedRoleName || '']),
  ]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.outerHTML = roundTable(view.grimoire, { showRole: true, showAlignment: true, size: 54, minHeight: 330, centerLabel: '城镇广场', speakerId: spk })
    .replace('<div class="round-table"', `<div id="roundTable" class="round-table" data-sig="${esc(sig)}"`);
  $('roundTable').querySelectorAll('.round-seat').forEach(el => { el.onclick = () => openSeatModal(el.dataset.seatId); });
}
function openSeatModal(playerId) {
  const view = state.view;
  const p = (view.grimoire || []).find(x => x.id === playerId);
  if (!p) return;
  const sorted = view.grimoire.slice().sort((a, b) => a.seat - b.seat);
  const i = sorted.findIndex(x => x.id === playerId);
  const token = view.playerTokens?.[p.id] || '';
  const link = `${shareBase()}/player.html?room=${view.id}&seat=${p.seat}&token=${encodeURIComponent(token)}`;
  showModal(`${p.seat}号 ${p.name}${p.remark ? '（' + p.remark + '）' : ''} · ${p.roleName}`, `
    <p class="hint">真实角色：<b class="${p.alignment === 'evil' ? 'ev' : 'gd'}" style="color:${p.alignment === 'evil' ? 'var(--evil)' : 'var(--good)'};padding:0">${esc(p.roleName)}</b>
      （${p.alignment === 'evil' ? '邪恶' : '善良'} · ${typeLabel(p.type)}）｜${p.alive ? '存活' : '死亡'}
      ${p.displayedRoleName ? `｜伪装：${esc(p.displayedRoleName)}` : ''}</p>
    <div class="row"><button class="btn btn-ghost" id="seatLeft" ${i <= 0 ? 'disabled' : ''}>← 逆时针前移一位</button>
      <button class="btn btn-ghost" id="seatRight" ${i >= sorted.length - 1 ? 'disabled' : ''}>顺时针后移一位 →</button></div>
    <p class="hint">按现实围坐顺序调整，保存后所有玩家手机上的圆桌同步更新（相对位置不变，只是座号互换）。</p>
    <div class="join-link">${esc(link)}</div>
    <div class="row"><button class="btn btn-accent btn-sm" id="copyThis">复制该座位专属链接</button></div>`);
  $('copyThis').onclick = () => copyText(link);
  const move = delta => {
    const order = sorted.map(x => x.id);
    const j = i + delta;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    api(`/api/games/${state.gameId}/seats/reorder`, 'POST', { stKey: state.stKey, order })
      .then(j2 => { closeModal(); applyView(j2.view); toast('圆桌座次已更新'); }).catch(e => toast(e.message));
  };
  if ($('seatLeft')) $('seatLeft').onclick = () => move(-1);
  if ($('seatRight')) $('seatRight').onclick = () => move(1);
}

/* ---------------- 计时条（发言 2 分钟 / 自由发言 2 分钟） ---------------- */
function timerHTML({ title, sub, endsAt, total, cls }) {
  return `<div class="timer-bar ${cls || ''}" data-ends="${endsAt}" data-total="${total}">
    <div class="tb-clock">${fmtCountdown(endsAt - Date.now())}</div>
    <div class="tb-main"><div class="tb-title">${title}</div><div class="tb-sub">${sub}</div><div class="progress"><i style="width:100%"></i></div></div>
  </div>`;
}
function renderTimerBar() {
  const view = state.view, ds = view.dayState || {}, el = $('timerBar');
  if (!el) return;
  const sp = view.phase === 'day' && ds.mode === 'speech'
    ? (view.grimoire || []).find(p => p.id === ds.speechOrder?.[ds.speechIndex]) : null;
  const sig = [view.phase, ds.mode, ds.speechEndsAt || 0, ds.freeEndsAt || 0, sp?.id || '', sp?.seat || '', sp?.name || ''].join('|');
  if (el.dataset.sig === sig) { tickTimers(); return; }
  el.dataset.sig = sig;
  if (view.phase === 'day' && ds.mode === 'speech' && ds.speechEndsAt) {
    const sec = view.settings?.speechSeconds || 120;
    el.innerHTML = timerHTML({
      title: `${sp ? sp.seat + '号 ' + esc(sp.name) : '玩家'} 发言中`,
      sub: `轮流发言 · 从 1 号位顺时针 · 每人 ${Math.round(sec / 6) / 10} 分钟`,
      endsAt: ds.speechEndsAt, total: sec * 1000, cls: 'mine'
    });
  } else if (view.phase === 'day' && ds.mode === 'free' && ds.freeEndsAt) {
    const sec = view.settings?.freeSpeechSeconds || 120;
    el.innerHTML = timerHTML({
      title: '自由发言（最后 2 分钟）',
      sub: '时间到后自动进入提名阶段',
      endsAt: ds.freeEndsAt, total: sec * 1000, cls: 'free'
    });
  } else el.innerHTML = '';
  tickTimers();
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

/* ---------------- 当前流程操作 ---------------- */
function renderActions() {
  const view = state.view, bar = $('actionBar');
  if (!bar) return;
  const ds = view.dayState || {};
  const actSig = JSON.stringify([
    view.phase, view.day, view.round, view.winner, view.winnerReason, ds.mode, ds.speechIndex,
    ds.freeEndsAt || 0, ds.currentNomination ? [ds.currentNomination.nomineeId, ds.currentNomination.settled, Object.keys(ds.currentNomination.votes || {}).length] : null,
    ds.onBlock ? [ds.onBlock.nomineeId, ds.onBlock.votes] : null,
    view.night?.stepIndex, view.night?.steps?.length || 0, view.night?.awaiting?.playerId || '',
    (view.grimoire || []).filter(p => p.alive || p.ghostVote).length,
  ]);
  if (bar.dataset.sig === actSig) return;
  bar.dataset.sig = actSig;
  let html = '';
  if (view.phase === 'ended') {
    html = `<span class="pill gold">${esc(view.winnerReason || '本局结束')}</span>`
      + `<button class="btn btn-accent" id="stContinue">同一房间继续下一局 →</button>`
      + `<span class="hint" style="margin:0">保留房间号、玩家、座次与手机加入链接；清空上一局对话与记录，重新分配角色。</span>`;
  } else if (view.phase === 'night') {
    const done = view.night.stepIndex >= view.night.steps.length && !view.night.awaiting;
    html = `<button class="btn btn-accent" id="stNext" ${done ? 'disabled' : ''}>执行下一夜序步骤</button>`
      + `<button class="btn btn-primary" id="stFinish" ${done ? '' : 'disabled'}>进入黎明</button>`
      + (done ? '' : `<span class="hint" style="margin:0">夜序必须从前往后全部执行完才能进入黎明（剩余 ${view.night.steps.length - view.night.stepIndex} 步）</span>`);
  } else if (view.phase === 'day') {
    const ds = view.dayState || {}, mode = ds.mode, cn = ds.currentNomination, block = ds.onBlock;
    if (mode === 'speech') html += `<button class="btn btn-ghost" id="stSkipSpeech">结束当前发言 / 下一位</button>`;
    if (mode === 'free') {
      if (ds.freeEndsAt) html += `<button class="btn btn-ghost" id="stSkipFree">跳过自由发言 → 直接提名</button>`;
      else html += `<button class="btn btn-ghost" id="stSpeech">开始轮流发言（1 号位顺时针）</button>`;
    }
    if (mode !== 'nomination') html += `<button class="btn btn-ghost" id="stNom">进入提名投票</button>`;
    if (mode === 'nomination') {
      if (cn && !cn.settled) html += `<button class="btn btn-accent" id="stSettle">结算当前投票</button>`;
      else if (block) {
        const bn = (view.grimoire || []).find(p => p.id === block.nomineeId)?.name || '';
        html += `<button class="btn btn-danger" id="stFinishNom">结束提名并处决 ${esc(bn)}（${block.votes} 票）</button>`;
      } else html += `<button class="btn btn-primary" id="stFinishNom">结束提名（今日无处决）→ 入夜</button>`;
    } else if (mode === 'speech' || (mode === 'free' && ds.freeEndsAt)) {
      html += `<span class="hint" style="margin:0">发言阶段进行中…</span>`;
    } else {
      html += `<button class="btn btn-primary" id="stEndDay">结束白天 → 入夜</button>`;
    }
  }
  bar.innerHTML = html;
  const post = (path, body = {}) => api(`/api/games/${state.gameId}/${path}`, 'POST', { stKey: state.stKey, ...body });
  const bind = (id, path) => {
    const el = $(id); if (!el) return;
    el.onclick = () => post(path)
      .then(j => { if (j?.result?.executed) toast(`已处决 ${j.result.executed}，白天结束进入夜晚`); applyView(j.view); })
      .catch(e => toast(e.message));
  };
  bind('stNext', 'night/advance'); bind('stFinish', 'night/finish'); bind('stSpeech', 'day/speech/start');
  bind('stNom', 'day/nomination/start'); bind('stSettle', 'day/vote/settle'); bind('stEndDay', 'day/end');
  bind('stFinishNom', 'day/nominations/finish');
  if ($('stSkipSpeech')) $('stSkipSpeech').onclick = () => post('day/speech/finish').then(j => applyView(j.view)).catch(e => toast(e.message));
  if ($('stSkipFree')) $('stSkipFree').onclick = () => post('day/nomination/start').then(j => applyView(j.view)).catch(e => toast(e.message));
  if ($('stContinue')) $('stContinue').onclick = () => {
    if (!confirm('开启下一局？保留玩家、座次与手机加入链接，重新分配角色并清空上一局对话与记录。')) return;
    post('continue').then(j => {
      state.dmSig = ''; state.dmThreadsSig = ''; state.statusSig = ''; state.sheetSig = '';
      setTab('grim'); applyView(j.view); toast(`第 ${j.view.round} 局已开始，已重新分配角色`);
    }).catch(e => toast(e.message));
  };
}
function renderNightInfo() {
  const view = state.view, el = $('nightInfo');
  if (!el) return;
  const sig = JSON.stringify([view.phase, view.day, view.night?.stepIndex, view.night?.steps?.length || 0,
    view.night?.awaiting ? [view.night.awaiting.playerId, view.night.awaiting.label] : null,
    (view.night?.events || []).slice(-2), (view.storytellerCards || []).slice(-1)]);
  if (el.dataset.sig === sig) return;
  el.dataset.sig = sig;
  if (view.phase === 'night') {
    const steps = (view.night.steps || []).map((s, i) => `<div class="st-step ${i < view.night.stepIndex ? 'done' : i === view.night.stepIndex ? 'now' : ''}">${i < view.night.stepIndex ? '✓' : i === view.night.stepIndex ? '▶' : '·'} ${esc(s.label)}</div>`).join('');
    let aw = '';
    if (view.night.awaiting) {
      const who = (view.grimoire || []).find(p => p.id === view.night.awaiting.playerId);
      aw = `<div class="await-card"><b>等待行动：${who ? who.seat + '号 ' + esc(who.name) : '玩家'}</b>${esc(view.night.awaiting.label || '')} · 已自动私信提问，${view.night.awaiting.seconds || 20} 秒内未选择视为不使用技能</div>`;
    } else if (view.night.events?.length) {
      aw = `<div class="hint" style="margin:6px 0 0">${esc(view.night.events.slice(-2).join('；'))}</div>`;
    }
    el.innerHTML = `<div class="st-steps">${steps}</div>${aw}`;
  } else if (view.phase === 'day') {
    el.innerHTML = (view.storytellerCards || []).slice(-1).map(c => `<div class="hint" style="color:var(--gold)">裁定卡 · ${esc(c.step)}：${esc(c.guidance)}</div>`).join('');
  } else el.innerHTML = '';
}
function renderGrimoireTable() {
  const view = state.view, box = $('grimoireBox');
  if (!box) return;
  const sig = (view.grimoire || []).map(p => [p.seat, p.name, p.remark || '', p.roleName, p.alive, p.poisoned, p.drunk, p.protected, p.abilityUsed, p.ghostVote, p.masterId || ''].join('/')).join('|');
  if (box.dataset.sig === sig) return;
  const wasOpen = box.querySelector('details') ? box.querySelector('details').open : true;
  box.dataset.sig = sig;
  box.innerHTML = `<details class="grim-details" ${wasOpen ? 'open' : ''}><summary>展开 / 收起魔典表（真实角色与状态）</summary>
    <table class="grimoire-table"><thead><tr><th>座</th><th>玩家</th><th>真实角色</th><th>状态</th><th>标记</th></tr></thead><tbody>
    ${(view.grimoire || []).map(p => `<tr>
      <td>${p.seat}</td><td>${esc(p.remark || p.name)}</td>
      <td class="${p.alignment === 'evil' ? 'ev' : 'gd'}">${esc(p.roleName)}${p.displayedRoleName ? `<small>（伪装 ${esc(p.displayedRoleName)}）</small>` : ''}</td>
      <td>${p.alive ? '存活' : '死亡'}</td>
      <td>${[p.poisoned ? '毒' : '', p.drunk ? '醉' : '', p.protected ? '护' : '', p.abilityUsed ? '已用' : '', p.ghostVote ? '' : '幽灵票已用'].filter(Boolean).join('/')}</td>
    </tr>`).join('')}
    </tbody></table></details>`;
}

/* ---------------- 说书人私信 ---------------- */
function needReply(t) { return t.pending || (t.messages.length && t.messages[t.messages.length - 1].kind === 'ask'); }
function renderDM() {
  const view = state.view;
  if (!view || view.phase === 'waiting') return;
  const threads = view.privateThreads || [];
  const need = threads.filter(needReply).length;
  $('dmPending').textContent = need;
  $('dmPending').style.display = need ? '' : 'none';
  if (!threads.some(t => t.playerId === state.dmPlayer)) {
    const first = threads.find(needReply) || threads.find(t => t.messages.length) || threads[0];
    state.dmPlayer = first ? first.playerId : '';
    state.dmSig = ''; state.dmThreadsSig = '';
  }
  const tsig = threads.map(t => [t.playerId, t.seat, t.name, t.remark || '', t.alive, needReply(t) ? 1 : 0, t.messages.length, t.messages[t.messages.length - 1]?.at || ''].join('¦')).join('∥') + '|' + state.dmPlayer;
  if (state.dmThreadsSig !== tsig) {
    state.dmThreadsSig = tsig;
    $('dmThreads').innerHTML = threads.map(t => {
      const last = t.messages[t.messages.length - 1];
      const prev = last ? `${last.kind === 'ask' ? '玩家：' : last.kind === 'system' ? '' : '你：'}${last.text}` : '点我开始私聊';
      return `<button class="dm-chip ${t.playerId === state.dmPlayer ? 'active' : ''} ${t.alive ? '' : 'dead'}" data-pid="${esc(t.playerId)}">
        <b>${t.seat}号 ${esc(t.name)}${t.remark ? `（${esc(t.remark)}）` : ''}</b>
        <small>${esc(prev.slice(0, 24))}</small>${needReply(t) ? '<i class="dot">待回</i>' : ''}</button>`;
    }).join('');
    $('dmThreads').querySelectorAll('.dm-chip').forEach(el => {
      el.onclick = () => {
        state.dmPlayer = el.dataset.pid;
        if (!EMBED && !SOLO) localStorage.setItem('ct_st_dm', state.dmPlayer);
        state.dmSig = ''; state.dmThreadsSig = '';
        renderDM(); $('dmInput').focus();
      };
    });
  }
  const t = threads.find(x => x.playerId === state.dmPlayer);
  if (!t) { fillLog($('dmLog'), '<div class="hint">暂无玩家</div>', 'none'); return; }
  const sig = state.dmPlayer + '|' + t.messages.length + '|' + (t.messages[t.messages.length - 1]?.at || 0) + '|' + (needReply(t) ? 1 : 0);
  if (state.dmSig === sig) return;
  state.dmSig = sig;
  const rows = t.messages.map(m => {
    const time = m.at ? `<span class="bubble-time">${fmtTime(m.at)}</span>` : '';
    if (m.kind === 'ask') return `<div class="bubble me"><b>${t.seat}号 ${esc(t.name)}</b>${esc(m.text)}${time}</div>`;
    if (m.kind === 'answer' || m.kind === 'storyteller') return `<div class="bubble st"><b>说书人</b>${esc(m.text)}${time}</div>`;
    return `<div class="bubble sys">${esc(m.text)}</div>`;
  }).join('');
  $('dmLog').innerHTML = rows || `<div class="hint">与 ${t.seat}号 ${esc(t.name)} 还没有对话，在下方输入即可私聊他。</div>`;
  $('dmLog').scrollTop = $('dmLog').scrollHeight;
}
async function sendDM() {
  const text = $('dmInput').value.trim();
  if (!text) return toast('请输入要回复的内容');
  if (!state.dmPlayer) return toast('先选择一位玩家');
  const btn = $('dmSend'); btn.disabled = true;
  try {
    await api(`/api/games/${state.gameId}/st/reply`, 'POST', { stKey: state.stKey, playerId: state.dmPlayer, text });
    $('dmInput').value = '';
    state.dmSig = ''; state.dmThreadsSig = '';
    await refreshView();
    toast('已发送给玩家');
  } catch (e) { toast(e.message); } finally { btn.disabled = false; }
}
$('dmSend').onclick = sendDM;
$('dmInput').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendDM(); } };
$('dmAiDraft').onclick = async () => {
  const t = (state.view?.privateThreads || []).find(x => x.playerId === state.dmPlayer);
  if (!t) return toast('先选择一位玩家');
  const lastAsk = [...t.messages].reverse().find(m => m.kind === 'ask');
  const typed = $('dmInput').value.trim();
  const question = typed
    ? `玩家 ${t.seat}号 ${t.name} 发来消息：${typed}。请以说书人身份起草一条可直接回复给该玩家的简短答复（不透露其他玩家身份或隐私，遵守规则）。`
    : (lastAsk ? `玩家 ${t.seat}号 ${t.name} 问：${lastAsk.text}。请以说书人身份起草一条可直接回复给该玩家的简短答复（不透露其他玩家身份或隐私，遵守规则）。` : '');
  if (!question) return toast('该玩家还没有提问，请先输入你想回复的内容');
  const btn = $('dmAiDraft'); btn.disabled = true;
  try {
    const j = await api(`/api/games/${state.gameId}/ai/ask`, 'POST', { stKey: state.stKey, question });
    $('dmInput').value = j.answer || '';
    $('dmInput').focus();
    toast('AI 建议已填入，请核对后发送');
  } catch (e) { toast(e.message); } finally { btn.disabled = false; }
};

/* ---------------- 待核对（AI 草稿 → 真人确认） ---------------- */
function renderApprovals(force = false) {
  const view = state.view;
  if (!view || view.phase === 'waiting') return;
  const list = (view.approvals || []).filter(a => a.status === 'pending');
  $('pendingCount').textContent = list.length;
  $('pendingCount').style.display = list.length ? '' : 'none';
  const box = $('approvalList');
  const sig = list.map(a => [a.id, a.blocked ? 1 : 0, a.kind, a.question, a.draft].join('¦')).join('∥');
  if (!force && box.dataset.sig === sig) return;
  const drafts = {};
  box.querySelectorAll('.ap-draft').forEach(el => { drafts[el.dataset.aid] = el.value; });
  box.dataset.sig = sig;
  box.innerHTML = list.length ? list.map(a => `
    <div class="approval ${a.blocked ? 'blocked' : ''}" data-aid="${a.id}">
      <div class="ap-head"><span>${a.seat}号 ${esc(a.playerName)} · ${a.kind === 'ability' ? '能力声明' : '提问'}${a.blocked ? ' · 已拦截' : ''}</span><span class="pill">${fmtTime(a.createdAt)}</span></div>
      <div class="ap-q">玩家内容：${esc(a.question)}</div>
      <label class="field-label">AI / 引擎草稿（可直接修改后发送）</label>
      <textarea class="ap-draft" data-aid="${a.id}" id="draft_${a.id}">${esc(drafts[a.id] !== undefined ? drafts[a.id] : a.draft)}</textarea>
      <div class="row">
        <button class="btn btn-accent btn-sm ap-send" data-aid="${a.id}">确认发送</button>
        <button class="btn btn-ghost btn-sm ap-reject" data-aid="${a.id}">驳回</button>
      </div>
    </div>`).join('') : '<p class="hint" style="text-align:center">暂无待核对请求。玩家提问或使用能力时，AI 草稿会先出现在这里。</p>';
  box.querySelectorAll('.ap-send').forEach(el => { el.onclick = () => decide(el.dataset.aid, 'approve'); });
  box.querySelectorAll('.ap-reject').forEach(el => { el.onclick = () => decide(el.dataset.aid, 'reject'); });
}
function decide(aid, action) {
  const text = $('draft_' + aid)?.value;
  api(`/api/games/${state.gameId}/approvals/decide`, 'POST', { stKey: state.stKey, approvalId: aid, action, text })
    .then(() => { toast(action === 'approve' ? '已确认发送给玩家' : '已驳回'); return refreshView(); })
    .catch(e => toast(e.message));
}
function updateBadges() {
  const view = state.view;
  if (!view) return;
  const pending = (view.approvals || []).filter(a => a.status === 'pending').length;
  const ask = (view.privateThreads || []).filter(needReply).length;
  const total = Math.max(pending, ask);
  const badge = $('tabChatBadge');
  badge.textContent = total;
  badge.classList.toggle('hidden', !total);
}

/* ---------------- 右侧：板子技能 / 状态栏 / 本场记录 / AI / 邪恶密语 ---------------- */
function renderMorePage() {
  const view = state.view;
  if (!view || view.phase === 'waiting') return;
  if (state.sheetSig !== view.script.id) {
    state.sheetSig = view.script.id;
    $('mtabSheet').innerHTML = roleSheet(Object.values(view.script.characters), view.script.name);
  }
  renderStatusBoard();
  renderEvilMonitor();
}
function renderStatusBoard() {
  const view = state.view;
  const rows = (view.grimoire || []).slice().sort((a, b) => a.seat - b.seat);
  const sig = JSON.stringify([
    rows.map(p => [p.id, p.seat, p.alive, p.poisoned, p.drunk, p.protected, p.abilityUsed, p.ghostVote, p.masterId || '', p.roleName,
      (p.statuses || []).map(s => s.type).join('+'), p.derived?.leftName, p.derived?.rightName, p.derived?.leftEvil, p.derived?.rightEvil,
      p.derived?.neighborEvilCount, p.derived?.nearestEvil?.distance, p.derived?.nearestEvil?.name]),
    view.derived?.version, view.derived?.at, view.record?.total, (view.record?.entries || []).slice(-14).map(e => e.seq).join(','),
    view.record?.entries?.slice(-1)[0]?.text || ''
  ]);
  if (state.statusSig === sig) return;
  state.statusSig = sig;
  $('statusGrid').innerHTML = rows.map(p => {
    const pills = [];
    pills.push(p.alive ? '<span class="sb-pill ok">存活</span>' : '<span class="sb-pill dead">死亡</span>');
    (p.statuses || []).forEach(s => pills.push(`<span class="sb-pill ${s.type === 'protected' ? 'good' : 'bad'}">${esc(s.label || s.type)}</span>`));
    if (!p.alive) pills.push(`<span class="sb-pill">${p.ghostVote ? '幽灵票可用' : '幽灵票已用'}</span>`);
    if (p.abilityUsed) pills.push('<span class="sb-pill">能力已用</span>');
    if (p.masterId) pills.push('<span class="sb-pill">服从主人</span>');
    if (p.poisoned || p.drunk || p.protected) pills.push(`<span class="sb-pill ${p.protected ? 'good' : 'bad'}">失能判定：${p.protected && !p.poisoned && !p.drunk ? '仅守护' : '能力无效'}</span>`);
    const d = p.derived;
    const derivedText = d
      ? `邻座：左 ${esc(d.leftName || '-')}（${d.leftEvil ? '恶' : '善'}）· 右 ${esc(d.rightName || '-')}（${d.rightEvil ? '恶' : '善'}）｜邻座邪恶数 ${d.neighborEvilCount}｜距最近邪恶 ${d.nearestEvil ? d.nearestEvil.distance + ' 座（' + esc(d.nearestEvil.name) + '）' : '—'}`
      : '派生字段计算中…';
    return `<div class="sb-row ${p.alive ? '' : 'dead'}">
      <div class="sb-seat">${p.seat}<small>号</small></div>
      <div class="sb-main">
        <div class="sb-name">${esc(p.remark || p.name)}${p.remark ? ` <small style="color:var(--muted);font-weight:400">${esc(p.name)}</small>` : ''} <span class="sb-role ${p.alignment === 'evil' ? 'ev' : 'gd'}">${esc(p.roleName)}</span>${p.displayedRoleName ? `<span class="sb-bluff">伪装：${esc(p.displayedRoleName)}</span>` : ''}</div>
        <div class="sb-pills">${pills.join('')}</div>
        <div class="sb-derived">${derivedText}</div>
      </div>
    </div>`;
  }).join('');
  const dv = view.derived;
  $('derivedBox').innerHTML = dv
    ? `<div class="hint" style="margin:6px 0 0">派生字段 v${dv.version} · 存活 ${dv.aliveCount}/${dv.total} · 邪恶存活 ${dv.aliveEvilCount}/${dv.evilCount}｜邪恶座次距离：${dv.evilPairs?.length ? dv.evilPairs.map(x => `${x.aSeat}号↔${x.bSeat}号 ${x.distance} 座${x.adjacent ? '（相邻）' : ''}`).join('；') : '场上不足两名邪恶'}</div>`
    : '<span class="hint">尚未计算派生字段</span>';
  const entries = (view.record?.entries || []).slice(-30).reverse();
  $('recordBox').innerHTML = entries.length
    ? entries.map(e => `<div class="rec-row ${e.secret ? 'secret' : ''}"><span class="rec-meta">${e.day}${e.phase === 'night' ? '夜' : '天'}${e.secret ? ' · 私密' : ''}</span> ${e.actorName ? `<b>${esc(e.actorName)}</b> ` : ''}${esc(e.text)}</div>`).join('')
    : '<span class="hint">本局暂无记录</span>';
}
function renderEvilMonitor() {
  const view = state.view;
  if (!view) return;
  const toggle = $('evilViewToggle');
  if (toggle) toggle.checked = !!view.settings?.stCanViewEvilChat;
  const list = view.evilChatVisible || null;
  const sig = [!!view.settings?.stCanViewEvilChat, view.evilChatOpen ? 1 : 0, list ? list.length + '|' + (list[list.length - 1]?.at || '') : 'hidden'].join('|');
  if (state.evilSig === sig) return;
  state.evilSig = sig;
  $('evilMonitor').innerHTML = list
    ? (list.length ? list.map(m => `<div class="evil-msg"><b>${esc(m.name)}：</b>${esc(m.text)}</div>`).join('') : '<div class="hint">密语室暂无消息</div>')
    : `<div class="hint">密语室${view.evilChatOpen ? '已开启' : '未开启'}。内容默认对说书人不可见，符合官方规则；需要线下核对时可打开上方开关。</div>`;
}
$('evilViewToggle').onchange = e => api(`/api/games/${state.gameId}/st/evil-visibility`, 'POST', { stKey: state.stKey, visible: e.target.checked })
  .then(() => refreshView()).catch(err => toast(err.message));
$('aiAskBtn').onclick = async () => {
  const q = $('aiInput').value.trim(); if (!q) return;
  const log = $('aiLog'); if (log.querySelector('.hint')) log.innerHTML = '';
  log.insertAdjacentHTML('beforeend', `<div class="ai-msg q">你：${esc(q)}</div>`); $('aiInput').value = '';
  try {
    const j = await api(`/api/games/${state.gameId}/ai/ask`, 'POST', { stKey: state.stKey, question: q });
    log.insertAdjacentHTML('beforeend', `<div class="ai-msg ${j.blocked ? 'blocked' : ''}">${j.blocked ? '【已拦截】' : ''}${esc(j.answer)}</div>`);
    $('aiMeta').textContent = `知识命中 ${j.knowledgeHits ?? 0} 条 · 短期记忆 ${j.memory?.shortTermCount ?? 0} 轮`;
    log.scrollTop = log.scrollHeight;
  } catch (e) { toast(e.message); }
};
$('aiInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('aiAskBtn').click(); } };

/* ---------------- 拍照 / 粘贴识别板子 ---------------- */
$('detectBtn').onclick = () => {
  showModal('拍照 / 粘贴识别板子', `
    <p class="hint">官方 A4 板子为「镇民 / 外来者 / 爪牙 / 恶魔」四栏角色表；拍照或粘贴角色名清单 / 剧本 JSON 均可识别。</p>
    <label class="field-label">上传板子照片</label>
    <input id="photoInput" type="file" accept="image/*" class="input">
    <label class="field-label">或粘贴角色名 / 剧本 JSON / 板面代码</label>
    <textarea id="pasteInput" class="input" style="min-height:100px" placeholder="例如：洗衣妇、图书管理员、调查员、厨师、共情者、占卜师、小恶魔、投毒者…"></textarea>
    <label class="field-label">板子名称（可选）</label>
    <input id="parseTitle" class="input" placeholder="例如：朋友发的周末板子">
    <div class="row"><button class="btn btn-accent" id="parseBtn">识别板子</button></div>
    <div id="parseResult" class="hint"></div>`);
  $('parseBtn').onclick = async () => {
    try {
      const file = $('photoInput').files?.[0];
      let image = null;
      if (file) image = await new Promise((resolve, reject) => { const fr = new FileReader(); fr.onload = () => resolve(fr.result); fr.onerror = reject; fr.readAsDataURL(file); });
      const j = await api('/api/script/parse', 'POST', { image, text: $('pasteInput').value, title: $('parseTitle').value });
      if (j.needsVisionKey) {
        $('parseResult').innerHTML = `<b style="color:var(--evil)">${esc(j.hint)}</b><br>` + j.commonFormats.map(x => `· ${esc(x)}`).join('<br>');
        return;
      }
      if (j.error) { $('parseResult').textContent = j.error; return; }
      $('parseResult').innerHTML = `<b style="color:var(--gold)">识别到 ${j.matched.length} 个角色</b>（镇民 ${j.counts.townsfolk} / 外来者 ${j.counts.outsider} / 爪牙 ${j.counts.minion} / 恶魔 ${j.counts.demon}）` +
        (j.unmatched.length ? `<br>未匹配：${esc(j.unmatched.join('、'))}` : '') +
        `<div class="hint">${j.matched.map(r => esc(r.name)).join('、')}</div>
         <div class="row"><button class="btn btn-accent btn-sm" id="saveParsed">保存为可用板子</button></div>`;
      $('saveParsed').onclick = async () => {
        const s = { ...j.script, id: 'imported_' + Date.now().toString(36) };
        await api('/api/scripts', 'POST', s);
        closeModal();
        await loadScripts();
        selectScript(s.id);
        toast('板子已保存，可创建房间');
      };
    } catch (e) { $('parseResult').textContent = '识别失败：' + e.message; }
  };
};

/* ---------------- 说书人密码登录 ---------------- */
function showLogin(msg) {
  try { closeStream(); } catch (e) {}
  showScreen('login');
  const err = $('loginErr'); if (err) err.textContent = msg || '';
  setTimeout(() => { const el = $('stPw'); if (el) el.focus(); }, 60);
}
async function ensureStAuth() {
  if (!state.session) return false;
  try { const j = await api('/api/auth/st/session'); if (j.valid) return true; } catch (e) {}
  state.session = ''; localStorage.removeItem('ct_st_session');
  return false;
}
async function bootMain() {
  if (EMBED) ['changePwBtn', 'stLogoutBtn', 'waitBack', 'backLobby'].forEach(id => { const el = $(id); if (el) el.style.display = 'none'; });
  $('lanInfo').textContent = `局域网：${shareBase()}`;
  const defaultId = state.scripts.find(s => s.id === 'trouble_brewing')?.id || state.scripts[0]?.id;
  if (defaultId && !state.selected) selectScript(defaultId);
  if (state.gameId && state.stKey) {
    try {
      const j = await api(`/api/games/${state.gameId}/st?key=${encodeURIComponent(state.stKey)}`);
      state.view = null;
      applyView(j.view);
      startStream();
    } catch (e) {
      state.gameId = ''; state.stKey = ''; state.view = null;
      if (!EMBED && !SOLO) { localStorage.removeItem('ct_st_game'); localStorage.removeItem('ct_st_key'); }
      showScreen('lobby');
    }
  } else showScreen('lobby');
}
$('stLoginBtn').onclick = async () => {
  const pw = $('stPw').value;
  if (!pw) { $('loginErr').textContent = '请输入说书人密码'; return; }
  const btn = $('stLoginBtn'); btn.disabled = true;
  try {
    const j = await api('/api/auth/st/login', 'POST', { password: pw });
    state.session = j.token; localStorage.setItem('ct_st_session', j.token);
    $('stPw').value = ''; $('loginErr').textContent = '';
    await bootMain();
    toast('已进入说书人控制台');
  } catch (e) { $('loginErr').textContent = e.message; }
  finally { btn.disabled = false; }
};
$('stPw').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('stLoginBtn').click(); } };
$('stLogoutBtn').onclick = async () => {
  try { await api('/api/auth/st/logout', 'POST', {}); } catch (e) {}
  state.session = ''; localStorage.removeItem('ct_st_session');
  showLogin('已退出登录');
};
$('changePwBtn').onclick = () => {
  showModal('修改说书人密码', `
    <p class="hint">修改后所有已登录的说书人会话立即失效，需要用新密码重新登录。</p>
    <label class="field-label">原密码</label><input id="pwOld" type="password" class="input" autocomplete="current-password">
    <label class="field-label">新密码（4-32 位，不含空格）</label><input id="pwNew" type="password" class="input" autocomplete="new-password">
    <label class="field-label">确认新密码</label><input id="pwNew2" type="password" class="input" autocomplete="new-password">
    <div class="row"><button class="btn btn-accent btn-sm" id="pwSave">保存新密码</button></div>`);
  $('pwSave').onclick = async () => {
    const o = $('pwOld').value, n = $('pwNew').value, n2 = $('pwNew2').value;
    if (!o) return toast('请输入原密码');
    if (n.length < 4 || n.length > 32) return toast('新密码长度需为 4-32 位');
    if (n !== n2) return toast('两次输入的新密码不一致');
    try {
      await api('/api/auth/st/password', 'POST', { oldPassword: o, newPassword: n });
      closeModal();
      state.session = ''; localStorage.removeItem('ct_st_session');
      showLogin('密码已修改，请用新密码重新登录');
    } catch (e) { toast(e.message); }
  };
};

/* ---------------- 初始化 ---------------- */
async function loadScripts() {
  const j = await api('/api/scripts');
  state.scripts = j.scripts;
  renderScriptOptions();
}
async function loadRoles() {
  const j = await api('/api/knowledge/roles');
  state.roles = j.roles;
}
bindModal();
(async function init() {
  try {
    await Promise.all([loadConfig(), loadScripts(), loadRoles()]);
    if (!(await ensureStAuth())) { showLogin(); return; }
    await bootMain();
  } catch (e) { toast('初始化失败：' + e.message); }
})();
