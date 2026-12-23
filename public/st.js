'use strict';
const STRENGTHS = ['信息','发言','伪装','搅局','保护','主动','抗刀'];
const state = {
  scripts: [], selected: null, setupPlayers: [],
  gameId: localStorage.getItem('ct_st_game') || '',
  stKey: localStorage.getItem('ct_st_key') || '',
  view: null, roles: [], pollTimer: null, seenDawn: '',
  dmPlayer: localStorage.getItem('ct_st_dm') || '', dmSig: '',
  stream: null, streamOn: false, statusSig: '', liveOn: false
};

function difficultyDots(level) {
  return `<span class="diff-dots">${[1,2,3,4,5].map(i => `<i class="${i <= level ? 'on' : ''}"></i>`).join('')}</span>`;
}
function stars(level) {
  const n = Math.max(1, Math.min(5, Number(level) || 1));
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}
function renderScripts() {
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
  n = Math.min(s.maxPlayers, Math.max(s.minPlayers, n));
  $('playerCount').min = s.minPlayers; $('playerCount').max = s.maxPlayers; $('playerCount').value = n;
  $('roomName').value = $('roomName').value || `${s.name} · 圆桌局`;
  $('selectedScriptInfo').innerHTML = `
    <div class="sb-top"><b>${esc(s.name)}</b>${difficultyDots(s.difficultyLevel)}<span class="pill">${esc(s.difficultyLabel || '')}</span></div>
    <div class="sb-meta"><span class="pill">适合 ${s.minPlayers}–${s.maxPlayers} 人</span><span class="pill gold">推荐 ${esc(s.recommendedPlayers)}</span><span class="pill">${s.characters} 个角色</span></div>
    <div class="hint" style="margin:5px 0 0">${esc(s.description || '')}<br>${esc(s.source || '')}${s.category ? ' · ' + esc(s.category) : ''}</div>`;
  generateSetupPlayers();
  renderScripts();
}
function traitSummary(p) {
  const parts = (p.profile.strengths || []).slice();
  if (p.profile.prefersEvil) parts.push('想玩邪恶');
  return parts.length ? `特点：${parts.join('·')}` : '特点：未设置';
}
function generateSetupPlayers() {
  const n = Math.min(Number($('playerCount').value) || 9, 15);
  const names = ['阿岚','小满','老K','青禾','子墨','南风','柚子','阿哲','白鸦','暮色','星野','铃兰','北辰','糖霜','silent'];
  state.setupPlayers = Array.from({ length: n }, (_, i) => ({
    id: 'P' + (i + 1), name: names[i] || `玩家${i + 1}`,
    profile: { level: i < 2 ? 'newbie' : 'veteran', strengths: [], prefersEvil: false }
  }));
  renderSetupPlayers();
}
function renderSetupPlayers() {
  $('setupPlayers').innerHTML = state.setupPlayers.map((p, i) => `
    <div class="player-line">
      <span class="pill gold seq">${i + 1}</span>
      <input class="input pname" data-i="${i}" value="${esc(p.name)}" placeholder="玩家名">
      <select class="input plevel" data-i="${i}"><option value="newbie" ${p.profile.level==='newbie'?'selected':''}>新人</option><option value="veteran" ${p.profile.level==='veteran'?'selected':''}>老手</option></select>
      <details class="trait-dd">
        <summary class="trait-summary">${esc(traitSummary(p))}</summary>
        <div class="trait-menu">
          <div class="trait-menu-title">个人特点（可多选）</div>
          <div class="trait-chips">
            ${STRENGTHS.map(t => `<label class="${p.profile.strengths.includes(t) ? 'on' : ''}"><input type="checkbox" data-i="${i}" data-t="${t}" ${p.profile.strengths.includes(t) ? 'checked' : ''}>${t}</label>`).join('')}
            <label class="evil ${p.profile.prefersEvil ? 'on' : ''}"><input type="checkbox" data-i="${i}" data-evil="1" ${p.profile.prefersEvil ? 'checked' : ''}>想玩邪恶</label>
          </div>
        </div>
      </details>
    </div>`).join('');
}
$('setupPlayers').addEventListener('input', e => {
  const el = e.target;
  if (el.classList.contains('pname')) state.setupPlayers[+el.dataset.i].name = el.value;
});
$('setupPlayers').addEventListener('change', e => {
  const el = e.target, i = +el.dataset.i, p = state.setupPlayers[i];
  if (!p) return;
  if (el.classList.contains('plevel')) { p.profile.level = el.value; return; }
  if (el.dataset.t) {
    const t = el.dataset.t;
    p.profile.strengths = el.checked
      ? (p.profile.strengths.includes(t) ? p.profile.strengths : [...p.profile.strengths, t])
      : p.profile.strengths.filter(x => x !== t);
  } else if (el.dataset.evil) {
    p.profile.prefersEvil = el.checked;
  } else return;
  // 只更新当前行的样式和摘要，不重绘整个列表，避免下拉面板被关闭
  const label = el.closest('label'); if (label) label.classList.toggle('on', el.checked);
  const dd = el.closest('.trait-dd'); if (dd) dd.querySelector('summary').textContent = traitSummary(p);
});
$('setupPlayers').addEventListener('toggle', e => {
  if (e.target.classList?.contains('trait-dd') && e.target.open) {
    $('setupPlayers').querySelectorAll('details.trait-dd[open]').forEach(d => { if (d !== e.target) d.open = false; });
  }
}, true);
$('scriptSelect').onchange = e => selectScript(e.target.value);
$('playerCount').onchange = () => { if (state.selected) { const n = Number($('playerCount').value); if (n < state.selected.minPlayers || n > state.selected.maxPlayers) toast(`本板适合 ${state.selected.minPlayers}–${state.selected.maxPlayers} 人`); } generateSetupPlayers(); };
$('genNames').onclick = generateSetupPlayers;
$('addName').onclick = () => { state.setupPlayers.push({ id:'P'+Date.now(), name:'玩家'+(state.setupPlayers.length+1), profile:{level:'veteran',strengths:[],prefersEvil:false} }); $('playerCount').value = state.setupPlayers.length; renderSetupPlayers(); };
$('previewBtn').onclick = async () => {
  try {
    const j = await api('/api/assign/preview', 'POST', { scriptId: state.selected.id, players: state.setupPlayers });
    const r = j.report;
    $('setupReport').innerHTML = `<b style="color:var(--gold)">配角预览</b>：${esc(r.balance)}｜评分 ${r.score}` +
      (r.warnings?.length ? `<br>提醒：${r.warnings.map(esc).join('；')}` : '');
    toast('配角预览完成');
  } catch (e) { toast(e.message); }
};
$('startBtn').onclick = async () => {
  try {
    const j = await api('/api/games', 'POST', {
      scriptId: state.selected.id, roomName: $('roomName').value || undefined,
      players: state.setupPlayers, settings: { reviewMode: $('reviewMode').value }
    });
    state.gameId = j.gameId; state.stKey = j.stKey;
    localStorage.setItem('ct_st_game', j.gameId); localStorage.setItem('ct_st_key', j.stKey);
    if (state.stream) { state.stream.close(); state.stream = null; }
    state.statusSig = ''; state.dmSig = ''; state.dmPlayer = '';
    enterDesk();
    toast('对局已创建，请把下方链接发给对应座位的玩家手机');
  } catch (e) { toast(e.message); }
};
$('backLobby').onclick = () => { $('desk').classList.add('hidden'); $('lobby').classList.remove('hidden'); };

function enterDesk() {
  $('lobby').classList.add('hidden'); $('desk').classList.remove('hidden');
  refreshView();
  startStream();
}
function applyView(view) {
  state.view = view;
  renderDesk();
}
function startStream() {
  if (state.stream || !state.gameId || !state.stKey) return;
  state.stream = connectStream(
    `/api/games/${state.gameId}/stream?role=st&key=${encodeURIComponent(state.stKey)}`,
    view => { state.liveOn = true; applyView(view); },
    ok => { state.streamOn = !!ok; $('liveBadge').textContent = ok ? '实时同步中' : '重连中…'; }
  );
}
async function refreshView() {
  if (!state.gameId) return;
  try {
    const j = await api(`/api/games/${state.gameId}/st?key=${encodeURIComponent(state.stKey)}`);
    state.view = j.view;
    renderDesk();
  } catch (e) {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    toast('房间连接失败：' + e.message);
  }
}
function renderDesk() {
  const v = state.view; if (!v) return;
  $('deskTitle').textContent = `第 ${v.round || 1} 局 · ${v.roomName} · ${v.script.name} · 圆桌座位按现实位置排序`;
  $('phaseBadge').textContent = phaseLabel(v);
  $('misinfoBadge').textContent = `假信息账本 ${v.misinfoCount || 0} 条`;
  renderShareArea();
  renderRoundTable();
  renderActions();
  renderDM();
  renderApprovals();
  renderPublicLog();
  renderStatusBoard();
  renderNightAndGrimoire();
  renderEvilMonitor();
}
// ---------------- 玩家状态栏 + 预计算派生字段 + 本场记录（实时） ----------------
function renderStatusBoard() {
  const v = state.view; if (!v) return;
  const rows = (v.grimoire || []).slice().sort((a, b) => a.seat - b.seat);
  const sig = JSON.stringify([
    rows.map(p => [p.id, p.seat, p.alive, p.poisoned, p.drunk, p.protected, p.abilityUsed, p.ghostVote, p.masterId || '', p.roleName,
      (p.statuses || []).map(s => s.type).join('+'), p.derived?.leftName, p.derived?.rightName, p.derived?.leftEvil, p.derived?.rightEvil,
      p.derived?.neighborEvilCount, p.derived?.nearestEvil?.distance, p.derived?.nearestEvil?.name]),
    v.derived?.version, v.derived?.at, v.record?.total, (v.record?.entries || []).slice(-14).map(e => e.seq).join(','),
    v.record?.entries?.slice(-1)[0]?.text || ''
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
    const d = p.derived;
    const derivedText = d
      ? `邻座：左 ${esc(d.leftName || '-')}（${d.leftEvil ? '恶' : '善'}）· 右 ${esc(d.rightName || '-')}（${d.rightEvil ? '恶' : '善'}）｜邻座邪恶数 ${d.neighborEvilCount}｜距最近邪恶 ${d.nearestEvil ? d.nearestEvil.distance + ' 座（' + esc(d.nearestEvil.name) + '）' : '—'}`
      : '派生字段计算中…';
    return `<div class="sb-row ${p.alive ? '' : 'dead'}">
      <div class="sb-seat">${p.seat}<small>号</small></div>
      <div class="sb-main">
        <div class="sb-name">${esc(p.name)} <span class="sb-role ${p.alignment === 'evil' ? 'ev' : 'gd'}">${esc(p.roleName)}</span>${p.displayedRoleName ? `<span class="sb-bluff">伪装：${esc(p.displayedRoleName)}</span>` : ''}</div>
        <div class="sb-pills">${pills.join('')}</div>
        <div class="sb-derived">${derivedText}</div>
      </div>
    </div>`;
  }).join('');
  const dv = v.derived;
  $('derivedBox').innerHTML = dv
    ? `<div class="hint" style="margin:6px 0 0">派生字段 v${dv.version} · 存活 ${dv.aliveCount}/${dv.total} · 邪恶存活 ${dv.aliveEvilCount}/${dv.evilCount}｜邪恶座次距离：${dv.evilPairs?.length ? dv.evilPairs.map(x => `${x.aSeat}号↔${x.bSeat}号 ${x.distance} 座${x.adjacent ? '（相邻）' : ''}`).join('；') : '场上不足两名邪恶'}</div>`
    : '<span class="hint">尚未计算派生字段</span>';
  const entries = (v.record?.entries || []).slice(-14).reverse();
  $('recordBox').innerHTML = entries.length
    ? entries.map(e => `<div class="rec-row ${e.secret ? 'secret' : ''}"><span class="rec-meta">${e.day}${e.phase === 'night' ? '夜' : '天'}${e.secret ? ' · 私密' : ''}</span> ${e.actorName ? `<b>${esc(e.actorName)}</b> ` : ''}${esc(e.text)}</div>`).join('')
    : '<span class="hint">本局暂无记录</span>';
}
// ---------------- 玩家私信：与说书人实时对话 ----------------
function renderDM() {
  const v = state.view; if (!v) return;
  const threads = v.privateThreads || [];
  const needReply = t => t.pending || (t.messages.length && t.messages[t.messages.length - 1].kind === 'ask');
  $('dmPending').textContent = `待回复 ${threads.filter(needReply).length}`;
  if (!threads.some(t => t.playerId === state.dmPlayer)) {
    const first = threads.find(t => needReply(t)) || threads.find(t => t.messages.length) || threads[0];
    state.dmPlayer = first ? first.playerId : '';
    state.dmSig = '';
  }
  $('dmThreads').innerHTML = threads.map(t => {
    const last = t.messages[t.messages.length - 1];
    const prev = last ? `${last.kind === 'ask' ? '玩家：' : (last.kind === 'system' ? '' : '你：')}${last.text}` : '可以发起对话';
    return `<button class="dm-thread ${t.playerId === state.dmPlayer ? 'active' : ''} ${t.alive ? '' : 'dead'}" data-pid="${esc(t.playerId)}">
      <span class="dm-name"><span>${t.seat}号 ${esc(t.name)}</span>${needReply(t) ? '<i class="dm-dot">待回</i>' : ''}</span>
      <span class="dm-prev">${esc(prev.slice(0, 28))}</span>
    </button>`;
  }).join('');
  $('dmThreads').querySelectorAll('.dm-thread').forEach(el => el.onclick = () => {
    state.dmPlayer = el.dataset.pid;
    localStorage.setItem('ct_st_dm', state.dmPlayer);
    state.dmSig = '';
    renderDM();
    $('dmInput').focus();
  });
  const t = threads.find(x => x.playerId === state.dmPlayer);
  if (!t) { $('dmLog').innerHTML = '<div class="hint">暂无玩家</div>'; return; }
  const sig = state.dmPlayer + '|' + t.messages.length + '|' + (t.messages[t.messages.length - 1]?.at || 0) + '|' + (needReply(t) ? 1 : 0);
  if (state.dmSig === sig) return;
  state.dmSig = sig;
  const rows = t.messages.map(m => {
    if (m.kind === 'ask') return `<div class="dm-msg from-player"><span class="dm-who">${t.seat}号 ${esc(t.name)}</span>${esc(m.text)}</div>`;
    if (m.kind === 'answer' || m.kind === 'storyteller') return `<div class="dm-msg from-st"><span class="dm-who">说书人</span>${esc(m.text)}</div>`;
    return `<div class="dm-msg sys">${esc(m.text)}</div>`;
  }).join('');
  $('dmLog').innerHTML = rows || `<div class="hint">与 ${t.seat}号 ${esc(t.name)} 还没有对话，直接在下方输入消息即可发起私聊。</div>`;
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
    state.dmSig = '';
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
function joinUrl(p) { return `${shareBase()}/player.html?room=${state.gameId}&seat=${p.seat}&token=${encodeURIComponent(v().playerTokens[p.id] || '')}`; }
function v() { return state.view; }

function renderShareArea() {
  const v = state.view;
  const general = `${shareBase()}/player.html?room=${state.gameId}`;
  $('shareArea').innerHTML = `
    <div class="row" style="justify-content:space-between"><h3>玩家手机加入链接</h3><span class="pill gold">房间号 ${v.id}</span></div>
    <div class="qr-box">
      ${qrImg(general)}
      <div style="flex:1;min-width:240px">
        <div class="hint">同一 WiFi / 局域网下，玩家手机打开下方链接即可进入各自角色；每个座位链接已绑定专属令牌，互不串号。</div>
        <div class="join-link" id="genLink">${esc(general)}</div>
        <div class="row"><button class="btn btn-ghost btn-sm" id="copyGen">复制通用链接</button><button class="btn btn-ghost btn-sm" id="copySt">复制说书人密钥</button></div>
      </div>
    </div>
    <div class="seat-links" style="margin-top:10px">${v.grimoire.slice().sort((a,b)=>a.seat-b.seat).map(p => `
      <div class="seat-link"><span class="pill gold">${p.seat}</span><span style="flex:1">${esc(p.name)}</span>
        <button class="btn btn-ghost btn-sm copy-seat" data-id="${p.id}">复制链接</button>
        <a class="btn btn-ghost btn-sm" href="${esc(joinUrl(p))}" target="_blank">打开</a></div>`).join('')}</div>`;
  $('copyGen').onclick = () => navigator.clipboard?.writeText(general).then(()=>toast('已复制通用链接'));
  $('copySt').onclick = () => navigator.clipboard?.writeText(state.stKey).then(()=>toast('已复制说书人密钥'));
  $('shareArea').querySelectorAll('.copy-seat').forEach(el => el.onclick = () => {
    const p = v.grimoire.find(x => x.id === el.dataset.id);
    navigator.clipboard?.writeText(joinUrl(p)).then(()=>toast(`已复制 ${p.seat}号 ${p.name} 的专属链接`));
  });
}
function renderRoundTable() {
  const v = state.view;
  $('roundTable').outerHTML = roundTable(v.grimoire, { showRole: true, showAlignment: true, size: 66, minHeight: 380, centerLabel: '城镇广场' }).replace('<div class="round-table"', '<div id="roundTable" class="round-table"');
  $('roundTable').querySelectorAll('.round-seat').forEach(el => el.onclick = () => openSeatModal(el.dataset.seatId));
}
function openSeatModal(playerId) {
  const v = state.view, p = v.grimoire.find(x => x.id === playerId);
  const s = v.grimoire.slice().sort((a,b)=>a.seat-b.seat);
  const i = s.findIndex(x => x.id === playerId);
  showModal(`${p.seat}号 ${p.name} · ${p.roleName}`, `
    <p class="hint">真实角色：${esc(p.roleName)}（${p.alignment==='evil'?'邪恶':'善良'} · ${typeLabel(p.type)}）｜${p.alive?'存活':'死亡'}</p>
    <div class="row"><button class="btn btn-ghost" id="seatLeft" ${i<=0?'disabled':''}>← 逆时针前移一位</button>
      <button class="btn btn-ghost" id="seatRight" ${i>=s.length-1?'disabled':''}>顺时针后移一位 →</button></div>
    <p class="hint">按你们现实围坐的顺序调整，保存后全体玩家圆桌同步更新。</p>
    <div class="join-link">${esc(joinUrl(p))}</div>
    <div class="row"><button class="btn btn-accent btn-sm" id="copyThis">复制专属链接</button></div>`);
  $('copyThis').onclick = () => navigator.clipboard?.writeText(joinUrl(p)).then(()=>toast('已复制专属链接'));
  const move = delta => {
    const order = s.map(x => x.id);
    const j = i + delta;
    [order[i], order[j]] = [order[j], order[i]];
    api(`/api/games/${state.gameId}/seats/reorder`, 'POST', { stKey: state.stKey, order })
      .then(() => { closeModal(); refreshView(); toast('圆桌座次已更新'); }).catch(e => toast(e.message));
  };
  if ($('seatLeft')) $('seatLeft').onclick = () => move(-1);
  if ($('seatRight')) $('seatRight').onclick = () => move(1);
}
function renderActions() {
  const v = state.view; let html = '';
  if (v.phase === 'ended') {
    html = `<span class="pill gold">${esc(v.winnerReason || '本局结束')}</span>`
      + `<button class="btn btn-accent" id="stContinue">同一房间继续下一局 →</button>`
      + `<span class="hint" style="margin:0">保留房间号、玩家、座次与手机加入链接；重新配角、清空上一局对话记录，直接进入新一局首夜。</span>`;
  } else if (v.phase === 'night') {
    const done = v.night.stepIndex >= v.night.steps.length && !v.night.awaiting;
    html = `<button class="btn btn-accent" id="stNext" ${done ? 'disabled' : ''}>执行下一夜序步骤</button>`
      + `<button class="btn btn-primary" id="stFinish" ${done ? '' : 'disabled'}>进入黎明</button>`
      + (done ? '' : `<span class="hint">夜序必须从前往后全部执行完才能进入黎明（剩余 ${v.night.steps.length - v.night.stepIndex} 步）</span>`);
  } else if (v.phase === 'day') {
    const mode = v.dayState?.mode, cn = v.dayState?.currentNomination, block = v.dayState?.onBlock;
    if (mode === 'speech') html += `<button class="btn btn-ghost" id="stSkipSpeech">结束当前发言 / 下一位</button>`;
    if (mode !== 'speech' && mode !== 'nomination') html += `<button class="btn btn-ghost" id="stSpeech">开始轮流发言</button>`;
    if (mode !== 'nomination') html += `<button class="btn btn-ghost" id="stNom">进入提名投票</button>`;
    if (mode === 'nomination') {
      if (cn && !cn.settled) {
        html += `<button class="btn btn-accent" id="stSettle">结算当前投票</button>`;
      } else if (block) {
        const bn = v.grimoire.find(p => p.id === block.nomineeId)?.name || '';
        html += `<button class="btn btn-danger" id="stFinishNom">结束提名并处决 ${esc(bn)}（${block.votes} 票）</button>`;
      } else {
        html += `<button class="btn btn-primary" id="stFinishNom">结束提名（今日无处决）→ 入夜</button>`;
      }
    } else {
      html += `<button class="btn btn-primary" id="stEndDay">结束白天 → 入夜</button>`;
    }
  }
  $('actionBar').innerHTML = html;
  const bind = (id, path, body = {}) => {
    const el = $(id); if (!el) return;
    el.onclick = () => api(`/api/games/${state.gameId}/${path}`, 'POST', { stKey: state.stKey, ...body })
      .then(j => { if (j?.result?.executed) toast(`已处决 ${j.result.executed}，白天结束并进入夜晚`); refreshView(); })
      .catch(e => toast(e.message));
  };
  bind('stNext','night/advance'); bind('stFinish','night/finish'); bind('stSpeech','day/speech/start');
  bind('stNom','day/nomination/start'); bind('stSettle','day/vote/settle'); bind('stEndDay','day/end');
  bind('stFinishNom','day/nominations/finish');
  if ($('stContinue')) $('stContinue').onclick = () => {
    if (!confirm('开启下一局？将保留玩家、座次与手机链接，重新分配角色并清空上一局对话记录。')) return;
    api(`/api/games/${state.gameId}/continue`, 'POST', { stKey: state.stKey })
      .then(j => {
        state.dmSig = ''; state.statusSig = '';
        toast(`第 ${j.view.round} 局已开始，已重新分配角色`);
        applyView(j.view);
      })
      .catch(e => toast(e.message));
  };
  if ($('stSkipSpeech')) $('stSkipSpeech').onclick = () => api(`/api/games/${state.gameId}/day/speech/finish`, 'POST', { stKey: state.stKey })
    .then(refreshView).catch(e => toast(e.message));
}
function renderApprovals() {
  const list = (state.view.approvals || []).filter(a => a.status === 'pending');
  $('pendingCount').textContent = `待核对 ${list.length}`;
  const box = $('approvalList');
  const sig = list.map(a => [a.id, a.blocked ? 1 : 0, a.kind, a.question, a.draft].join('¦')).join('∥');
  if (box.dataset.sig === sig) return; // 队列未变时不重绘，避免打断正在改写的草稿
  // 保留说书人已经手动改写但尚未发送的草稿
  const drafts = {};
  box.querySelectorAll('.ap-draft').forEach(el => { drafts[el.dataset.aid] = el.value; });
  box.dataset.sig = sig;
  box.innerHTML = list.length ? list.map(a => `
    <div class="approval ${a.blocked?'blocked':''}" data-aid="${a.id}">
      <div class="ap-head"><span>${a.seat}号 ${esc(a.playerName)} · ${a.kind==='ability'?'能力声明':'提问'} ${a.blocked?'· 已拦截':''}${a.route ? ` · <small>${esc(a.route)}</small>` : ''}</span><span class="pill">${new Date(a.createdAt).toLocaleTimeString()}</span></div>
      <div class="ap-q">玩家内容：${esc(a.question)}</div>
      <label class="field-label">AI / 引擎草稿（可直接修改后发送）</label>
      <textarea class="ap-draft" data-aid="${a.id}" id="draft_${a.id}">${esc(drafts[a.id] !== undefined ? drafts[a.id] : a.draft)}</textarea>
      <div class="row"><button class="btn btn-accent btn-sm ap-send" data-aid="${a.id}">确认发送</button>
        <button class="btn btn-ghost btn-sm ap-reject" data-aid="${a.id}">驳回</button></div>
    </div>`).join('') : '<p class="hint">暂无待核对请求。玩家提问或使用能力时，AI 草稿会先出现在这里。</p>';
  box.querySelectorAll('.ap-draft').forEach(el => { el.oninput = () => { drafts[el.dataset.aid] = el.value; }; });
  box.querySelectorAll('.ap-send').forEach(el => el.onclick = () => decide(el.dataset.aid, 'approve'));
  box.querySelectorAll('.ap-reject').forEach(el => el.onclick = () => decide(el.dataset.aid, 'reject'));
}
function decide(aid, action) {
  const text = $('draft_' + aid)?.value;
  api(`/api/games/${state.gameId}/approvals/decide`, 'POST', { stKey: state.stKey, approvalId: aid, action, text })
    .then(() => { toast(action==='approve'?'已确认发送给玩家':'已驳回'); refreshView(); }).catch(e => toast(e.message));
}
function renderPublicLog() {
  $('publicLog').innerHTML = (state.view.publicMessages || []).map(m => `<div class="msg ${m.kind||'system'}">${m.name?`<span class="who">${m.seat}号 ${esc(m.name)}：</span>`:''}${esc(m.text)}</div>`).join('');
  const log = $('publicLog'); log.scrollTop = log.scrollHeight;
}
function renderNightAndGrimoire() {
  const v = state.view;
  const stepsHtml = v.phase === 'night' ? (v.night.steps || []).map((s,i) => `<div class="st-step ${i<v.night.stepIndex?'done':i===v.night.stepIndex?'now':''}">${i<v.night.stepIndex?'✓':i===v.night.stepIndex?'▶':'·'} ${esc(s.label)}</div>`).join('') : '<span class="hint">白天阶段，夜晚顺序已隐藏</span>';
  if ($('nightSteps').dataset.sig !== stepsHtml) { $('nightSteps').dataset.sig = stepsHtml; $('nightSteps').innerHTML = stepsHtml; }
  $('cardsBox').innerHTML = (v.storytellerCards || []).slice(-2).map(c => `<div class="hint" style="color:var(--gold)">裁定卡 · ${esc(c.step)}：${esc(c.guidance)}</div>`).join('');
  const gbox = $('grimoireBox');
  const gsig = (v.grimoire || []).map(p => [p.seat, p.name, p.roleName, p.alive, p.poisoned, p.drunk, p.protected, p.abilityUsed, p.ghostVote, p.masterId || ''].join('/')).join('|');
  if (gbox.dataset.sig === gsig) return;
  const wasOpen = !!gbox.querySelector('details')?.open;
  gbox.dataset.sig = gsig;
  gbox.innerHTML = `<details ${wasOpen ? 'open' : ''}><summary style="cursor:pointer;color:var(--gold);font-size:12px">展开魔典（真实角色与状态）</summary>
    <table class="grimoire-table"><thead><tr><th>座</th><th>玩家</th><th>真实角色</th><th>状态</th><th>标记</th></tr></thead><tbody>
    ${v.grimoire.map(p => `<tr><td>${p.seat}</td><td>${esc(p.name)}</td><td class="${p.alignment==='evil'?'ev':'gd'}">${esc(p.roleName)}</td><td>${p.alive?'存活':'死亡'}</td><td>${[p.poisoned?'毒':'',p.drunk?'醉':'',p.protected?'护':'',p.abilityUsed?'已用':'',p.ghostVote?'':'幽灵票已用'].filter(Boolean).join('/')}</td></tr>`).join('')}
    </tbody></table></details>`;
}
function renderEvilMonitor() {
  const v = state.view;
  $('evilViewToggle').checked = !!v.settings?.stCanViewEvilChat;
  $('evilMonitor').innerHTML = v.evilChatVisible
    ? (v.evilChatVisible.length ? v.evilChatVisible.map(m => `<div class="evil-msg"><b>${esc(m.name)}：</b>${esc(m.text)}</div>`).join('') : '<div class="hint">密语室暂无消息</div>')
    : `<div class="hint">密语室 ${v.evilChatOpen ? '已开启' : '未开启'}。内容默认对说书人不可见，符合官方规则；需要线下核对时可开启上方开关。</div>`;
}
$('evilViewToggle').onchange = e => api(`/api/games/${state.gameId}/st/evil-visibility`, 'POST', { stKey: state.stKey, visible: e.target.checked }).then(refreshView).catch(err=>toast(err.message));
$('aiAskBtn').onclick = async () => {
  const q = $('aiInput').value.trim(); if (!q) return;
  const log = $('aiLog'); if (log.querySelector('.hint')) log.innerHTML = '';
  log.insertAdjacentHTML('beforeend', `<div class="ai-msg q">你：${esc(q)}</div>`); $('aiInput').value = '';
  try {
    const j = await api(`/api/games/${state.gameId}/ai/ask`, 'POST', { stKey: state.stKey, question: q });
    log.insertAdjacentHTML('beforeend', `<div class="ai-msg ${j.blocked?'blocked':''}">${j.blocked?'【已拦截】':''}${esc(j.answer)}</div>`);
    $('aiMeta').textContent = `知识命中 ${j.knowledgeHits ?? 0} 条 · 短期记忆 ${j.memory?.shortTermCount ?? 0} 轮`;
    log.scrollTop = log.scrollHeight;
  } catch (e) { toast(e.message); }
};
$('showSheetBtn').onclick = () => {
  const roles = Object.values(state.view.script.characters);
  showModal('本板全部角色能力', roleSheet(roles, state.view.script.name));
};

// ---------------- 拍照 / 粘贴识别板子 ----------------
$('detectBtn').onclick = () => {
  showModal('拍照 / 粘贴识别板子', `
    <p class="hint">把官方 A4 板子照片拍下来，或粘贴角色名清单 / 标准剧本 JSON。常见板子为「镇民 / 外来者 / 爪牙 / 恶魔」四栏角色表（正面能力，背面人数表）。</p>
    <label class="field-label">上传板子照片</label>
    <input id="photoInput" type="file" accept="image/*" class="input">
    <label class="field-label">或粘贴角色名 / 剧本 JSON / 板面代码</label>
    <textarea id="pasteInput" class="input" style="min-height:110px" placeholder="例如：洗衣妇、图书管理员、调查员、厨师、共情者、占卜师、小恶魔、投毒者…"></textarea>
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
        $('parseResult').innerHTML = `<b style="color:var(--evil)">${esc(j.hint)}</b><br>` + j.commonFormats.map(x=>`· ${esc(x)}`).join('<br>');
        return;
      }
      if (j.error) { $('parseResult').textContent = j.error; return; }
      $('parseResult').innerHTML = `<b style="color:var(--gold)">识别到 ${j.matched.length} 个角色</b>（镇民 ${j.counts.townsfolk} / 外来者 ${j.counts.outsider} / 爪牙 ${j.counts.minion} / 恶魔 ${j.counts.demon}）` +
        (j.unmatched.length ? `<br>未匹配：${esc(j.unmatched.join('、'))}` : '') +
        `<div class="hint">${j.matched.map(r=>esc(r.name)).join('、')}</div>
         <div class="row"><button class="btn btn-accent btn-sm" id="saveParsed">保存为可用板子并开局</button></div>`;
      $('saveParsed').onclick = async () => {
        const s = { ...j.script, id: 'imported_' + Date.now().toString(36) };
        await api('/api/scripts', 'POST', s);
        closeModal();
        await loadScripts(); selectScript(s.id);
        toast('板子已保存，可配角开局');
      };
    } catch (e) { $('parseResult').textContent = '识别失败：' + e.message; }
  };
};

async function loadScripts() {
  const j = await api('/api/scripts');
  state.scripts = j.scripts;
  $('scriptCount').textContent = `${j.scripts.length} 个板子`;
}
async function loadRoles() {
  const j = await api('/api/knowledge/roles');
  state.roles = j.roles;
}
bindModal();
(async function init() {
  try {
    await Promise.all([loadConfig(), loadScripts(), loadRoles()]);
    $('lanInfo').textContent = `局域网：${shareBase()}`;
    selectScript(state.scripts.find(s => s.id === 'trouble_brewing')?.id || state.scripts[0]?.id);
    if (state.gameId && state.stKey) enterDesk();
    // SSE 实时推送为主；轮询仅作兜底（例如 SSE 被代理/浏览器禁用时）
    state.pollTimer = setInterval(() => {
      if (!$('desk').classList.contains('hidden') && state.gameId && !state.streamOn && document.visibilityState !== 'hidden') refreshView();
    }, 4000);
  } catch (e) { toast('初始化失败：' + e.message); }
})();
