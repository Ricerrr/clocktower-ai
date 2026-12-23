'use strict';
// 机器人测试台：登录说书人 → 创建测试房间 → 添加机器人 → 观察每个机器人的真实玩家视角并替它们行动

const T = {
  session: localStorage.getItem('ct_st_session') || '',
  scripts: [], script: null, count: 5,
  gameId: localStorage.getItem('ct_test_room') || '',
  stKey: localStorage.getItem('ct_test_key') || '',
  stView: null, stSig: '', stBarSig: '',
  botViews: {}, cardSig: {},
  polling: false, pollingOn: false, timer: null, auto: null,
  draft: {} // botId -> 正在输入的内容
};

const $id = id => document.getElementById(id);
const KIND_LABEL = {
  role: '角色', night: '夜晚', answer: '说书人', storyteller: '说书人', info: '信息', ask: '提问', system: '系统',
  public: '公开', dawn: '天亮', execution: '处决', death: '死亡', speech: '发言', nomination: '提名', vote: '投票', ability: '能力', evil: '密语'
};
function msgLabel(k) { return KIND_LABEL[k] || k || '消息'; }
function setScreens() {
  const logged = !!T.session && (T.stView || T.showSetup);
  $id('tLogin').classList.toggle('hidden', !!T.session);
  $id('tSetup').classList.toggle('hidden', !T.session || !!T.gameId);
  $id('tGame').classList.toggle('hidden', !(T.session && T.gameId && T.stView));
  $id('authState').textContent = T.session ? '说书人已登录' : '说书人未登录';
  $id('logoutBtn').classList.toggle('hidden', !T.session);
}
function showLogin(msg) {
  T.session = ''; localStorage.removeItem('ct_st_session');
  setScreens();
  $id('tLoginErr').textContent = msg || '';
  setTimeout(() => $id('tPw').focus(), 50);
}

/* ---------------- 登录 ---------------- */
async function ensureAuth() {
  if (!T.session) return false;
  try { const j = await api('/api/auth/st/session'); if (j.valid) return true; } catch (e) {}
  T.session = ''; localStorage.removeItem('ct_st_session');
  return false;
}
$id('tLoginBtn').onclick = async () => {
  const pw = $id('tPw').value;
  if (!pw) { $id('tLoginErr').textContent = '请输入说书人密码'; return; }
  try {
    const j = await api('/api/auth/st/login', 'POST', { password: pw });
    T.session = j.token; localStorage.setItem('ct_st_session', j.token);
    $id('tPw').value = ''; $id('tLoginErr').textContent = '';
    await enterApp();
  } catch (e) { $id('tLoginErr').textContent = e.message; }
};
$id('tPw').onkeydown = e => { if (e.key === 'Enter') $id('tLoginBtn').click(); };
$id('logoutBtn').onclick = async () => {
  try { await api('/api/auth/st/logout', 'POST', {}); } catch (e) {}
  stopPolling(); T.stView = null; showLogin('已退出登录');
};

/* ---------------- 创建房间表单 ---------------- */
async function loadScripts() {
  const j = await api('/api/scripts');
  T.scripts = j.scripts;
  $id('tScript').innerHTML = T.scripts.map(s =>
    `<option value="${esc(s.id)}">${'★'.repeat(Math.max(1, Math.min(5, Number(s.difficultyLevel) || 1)))} ${esc(s.name)} · ${s.minPlayers}–${s.maxPlayers} 人</option>`).join('');
  renderScript();
}
function renderScript() {
  const s = T.script; if (!s) return;
  T.count = Math.min(s.maxPlayers, Math.max(s.minPlayers, T.count));
  $id('tCount').textContent = T.count;
  $id('tMinus').disabled = T.count <= s.minPlayers;
  $id('tPlus').disabled = T.count >= s.maxPlayers;
  $id('tScriptHint').textContent = `${s.name}：适合 ${s.minPlayers}–${s.maxPlayers} 人（推荐 ${s.recommendedPlayers || '—'}），${Object.keys(s.characters || {}).length} 个角色。${s.description || ''}`;
}
$id('tScript').onchange = () => {
  const s = T.scripts.find(x => x.id === $id('tScript').value);
  if (!s) return;
  T.script = s;
  const m = String(s.recommendedPlayers || '').match(/\d+/);
  T.count = m ? Number(m[0]) : Math.round((s.minPlayers + s.maxPlayers) / 2);
  renderScript();
};
$id('tMinus').onclick = () => { T.count--; renderScript(); };
$id('tPlus').onclick = () => { T.count++; renderScript(); };
$id('tCreate').onclick = async () => {
  if (!T.script) return toast('先选择板子');
  const btn = $id('tCreate'); btn.disabled = true;
  try {
    const j = await api('/api/rooms', 'POST', {
      scriptId: T.script.id, playerCount: T.count, roomName: $id('tRoomName').value.trim() || undefined
    });
    T.gameId = j.gameId; T.stKey = j.stKey;
    localStorage.setItem('ct_test_room', T.gameId); localStorage.setItem('ct_test_key', T.stKey);
    resetBotsUI();
    T.stView = j.view; T.stSig = '';
    enterGame();
    startPolling();
    toast('测试房间已创建');
  } catch (e) {
    if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message);
  } finally { btn.disabled = false; }
};

function resetBotsUI() {
  T.botViews = {}; T.cardSig = {}; T.draft = {}; T.stBarSig = ''; T.stSig = '';
  $id('tBots').innerHTML = ''; $id('tStBar').innerHTML = ''; $id('tLobby').innerHTML = '';
}

async function enterApp() {
  await loadScripts();
  if (T.gameId && T.stKey) {
    try {
      const j = await api(`/api/games/${T.gameId}/st?key=${encodeURIComponent(T.stKey)}`);
      T.stView = j.view; T.stSig = ''; enterGame(); startPolling(); return;
    } catch (e) {
      T.gameId = ''; T.stKey = ''; T.stView = null;
      localStorage.removeItem('ct_test_room'); localStorage.removeItem('ct_test_key');
      if (e.code === 'ST_AUTH') { showLogin(e.message); return; }
    }
  }
  setScreens();
  renderScript();
  if (!$id('tPw').classList.contains('hidden')) $id('tPw').focus();
}
function enterGame() {
  setScreens();
  renderST();
}

/* ---------------- 说书人视图轮询 ---------------- */
async function refreshST() {
  if (!T.gameId || !T.stKey) return;
  try {
    const j = await api(`/api/games/${T.gameId}/st?key=${encodeURIComponent(T.stKey)}`);
    T.stView = j.view; T.stSig = '';
    renderST();
  } catch (e) {
    if (e.code === 'ST_AUTH') { showLogin(e.message); return; }
    if (/房间不存在/.test(e.message)) {
      T.gameId = ''; T.stKey = ''; T.stView = null; stopPolling();
      localStorage.removeItem('ct_test_room'); localStorage.removeItem('ct_test_key');
      resetBotsUI(); setScreens(); toast('房间已不存在，请重新创建');
    }
  }
}
function stBarActions(view) {
  if (view.phase === 'waiting') {
    return [{ key: 'copyInvite', label: '复制玩家邀请链接', ghost: true }];
  }
  if (view.phase === 'night') {
    return [
      { key: 'advance', label: '夜晚推进下一步' },
      { key: 'finishNight', label: '结束夜晚 → 天亮入昼' }
    ];
  }
  if (view.phase === 'day') {
    const mode = view.dayState?.mode;
    const out = [];
    if (mode === 'speech') {
      out.push({ key: 'skipSpeech', label: '跳过当前发言（下一位）' });
      out.push({ key: 'startNom', label: '立即进入提名阶段', ghost: true });
    } else if (mode === 'nomination') {
      out.push({ key: 'settle', label: '结算当前投票' });
      out.push({ key: 'finishNom', label: '结束提名（处决待定者 / 入夜）' });
    } else {
      out.push({ key: 'startSpeech', label: '开始轮流发言（1 号起顺时针）' });
      out.push({ key: 'startNom', label: '进入提名阶段' });
    }
    out.push({ key: 'endDay', label: '直接结束白天 → 入夜', ghost: true });
    return out;
  }
  if (view.phase === 'ended') return [{ key: 'continue', label: '同房间继续下一局' }];
  return [];
}
const ST_ACTIONS = {
  advance: v => [`/api/games/${v.id}/night/advance`, { stKey: T.stKey }],
  finishNight: v => [`/api/games/${v.id}/night/finish`, { stKey: T.stKey }],
  startSpeech: v => [`/api/games/${v.id}/day/speech/start`, { stKey: T.stKey }],
  skipSpeech: v => [`/api/games/${v.id}/day/speech/finish`, { stKey: T.stKey }],
  startNom: v => [`/api/games/${v.id}/day/nomination/start`, { stKey: T.stKey }],
  settle: v => [`/api/games/${v.id}/day/vote/settle`, { stKey: T.stKey }],
  finishNom: v => [`/api/games/${v.id}/day/nominations/finish`, { stKey: T.stKey }],
  endDay: v => [`/api/games/${v.id}/day/end`, { stKey: T.stKey }],
  continue: v => [`/api/games/${v.id}/continue`, { stKey: T.stKey }]
};
$id('tStBar').onclick = async e => {
  const btn = e.target.closest('[data-st]'); if (!btn) return;
  const key = btn.dataset.st; const view = T.stView; if (!view) return;
  if (key === 'copyInvite') {
    const base = shareBase();
    const link = `${base}/player.html?room=${encodeURIComponent(view.id)}`;
    try { await navigator.clipboard.writeText(link); toast('已复制邀请链接：' + link); } catch (err) { toast(link); }
    return;
  }
  const fn = ST_ACTIONS[key]; if (!fn) return;
  const [path, body] = fn(view);
  btn.disabled = true;
  try {
    const j = await api(path, 'POST', body);
    if (j.view) { T.stView = j.view; renderST(); }
    await refreshST(); await pollBots();
  } catch (err) {
    if (err.code === 'ST_AUTH') showLogin(err.message); else toast(err.message);
  } finally { btn.disabled = false; }
};

function renderST() {
  const view = T.stView;
  setScreens();
  if (!view) return;
  const sig = JSON.stringify([view.phase, view.day, view.round, view.winner, view.waiting?.joined, view.waiting?.capacity,
    (view.grimoire || []).map(g => [g.id, g.seat, g.name, g.isBot, g.alive]),
    view.night?.stepIndex, view.night?.awaiting?.playerId, view.night?.awaiting?.step, view.dayState?.mode, view.winnerReason]);
  if (T.stSig !== sig) {
    T.stSig = sig;
    $id('tRoomTitle').textContent = view.roomName || '测试房间';
    $id('tPhase').textContent = phaseLabel(view);
    $id('tRoomMeta').textContent = `房间 ${view.id} · 第 ${view.round || 1} 局 · ${view.script?.name || ''}`;
    const waiting = view.phase === 'waiting';
    $id('tAddBot').classList.toggle('hidden', !waiting);
    $id('tFillBots').classList.toggle('hidden', !waiting);
    $id('tStart').classList.toggle('hidden', !waiting);
    $id('tStart').disabled = !(waiting && view.waiting?.canStart);
    $id('tStart').textContent = waiting && !view.waiting?.canStart ? `开始游戏（需 ${view.waiting?.minPlayers ?? view.script?.minPlayers} 人）` : '开始游戏';
    renderLobby(view);
    renderStBar(view);
  }
  syncBotCards();
}

function renderLobby(view) {
  const box = $id('tLobby');
  if (!box) return;
  if (view.phase !== 'waiting') { box.innerHTML = ''; return; }
  const cap = view.waiting?.capacity || 0;
  const bySeat = {};
  for (const p of view.grimoire || []) bySeat[p.seat] = p;
  let html = '';
  for (let s = 1; s <= cap; s++) {
    const p = bySeat[s];
    if (p) html += `<span class="t-seat-chip ${p.isBot ? 'bot' : ''}">${s}号 ${esc(p.name)}${p.isBot ? ' · 机器人' : ''}${p.remark ? ' · ' + esc(p.remark) : ''}${p.isBot ? `<button class="x" data-rm="${p.id}" title="移除">✕</button>` : ''}</span>`;
    else html += `<span class="t-seat-chip empty">${s}号 空位</span>`;
  }
  html += `<span class="hint" style="margin:0">共 ${view.grimoire.length}/${cap} 人 · 最少 ${view.waiting.minPlayers} 人可开局</span>`;
  box.innerHTML = html;
}
$id('tLobby').onclick = async e => {
  const btn = e.target.closest('[data-rm]'); if (!btn) return;
  try {
    const j = await api(`/api/games/${T.gameId}/lobby/remove`, 'POST', { stKey: T.stKey, playerId: btn.dataset.rm });
    T.stView = j.view; T.stSig = ''; renderST(); await pollBots();
  } catch (err) { toast(err.message); }
};

function renderStBar(view) {
  const bar = $id('tStBar');
  const sig = JSON.stringify([view.phase, view.day, view.dayState?.mode, view.dayState?.freeEndsAt, view.night?.stepIndex, view.night?.awaiting?.playerId, view.night?.awaiting?.step, view.winner, view.winnerReason, view.dayState?.executed?.id]);
  if (T.stBarSig === sig) return;
  T.stBarSig = sig;
  const actions = stBarActions(view);
  let tip = '';
  if (view.phase === 'waiting') {
    tip = '等待房间：添加机器人（或让真人扫码 / 打开邀请链接）→ 人数满足后开始游戏。';
  } else if (view.phase === 'night') {
    const steps = view.night?.steps || [];
    const aw = view.night?.awaiting;
    if (aw) {
      const who = (view.grimoire || []).find(g => g.id === aw.playerId);
      tip = `夜间第 ${view.night.stepIndex + 1}/${steps.length} 步 · 等待 ${who ? who.seat + '号 ' + who.name : aw.playerId} 行动：${aw.prompt || aw.label}`;
    } else {
      tip = `夜间第 ${view.night.stepIndex + 1}/${steps.length} 步 · 下一步：${steps[view.night.stepIndex]?.label || '等待进入黎明'}`;
    }
  } else if (view.phase === 'day') {
    const ds = view.dayState || {};
    if (ds.mode === 'speech') tip = `轮流发言中（每人 ${ds.speechSeconds || 120} 秒，从 1 号位起顺时针）`;
    else if (ds.mode === 'nomination') tip = '提名投票阶段';
    else if (ds.freeEndsAt) tip = `自由发言中（${ds.freeSpeechSeconds || 120} 秒，结束后自动进入提名）`;
    else tip = '白天 · 自由交流';
    if (view.winner) tip += ' · 已分出胜负';
  } else if (view.phase === 'ended') {
    tip = `对局结束：${view.winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利'}（${view.winnerReason || ''}）`;
  }
  bar.innerHTML = `<span class="st-tip">${esc(tip)}</span>` + actions.map(a =>
    `<button class="btn btn-sm ${a.ghost ? 'btn-ghost' : 'btn-accent'}" data-st="${a.key}">${esc(a.label)}</button>`).join('');
}

/* ---------------- 机器人卡片与视角 ---------------- */
function botList() {
  return (T.stView?.grimoire || []).filter(p => p.isBot).sort((a, b) => a.seat - b.seat);
}
function syncBotCards() {
  const bots = botList();
  const grid = $id('tBots');
  const ids = new Set(bots.map(b => b.id));
  // 移除已不在房间里的机器人卡片
  for (const el of Array.from(grid.children)) {
    if (!ids.has(el.dataset.bid)) { el.remove(); delete T.botViews[el.dataset.bid]; delete T.cardSig[el.dataset.bid]; }
  }
  for (const b of bots) {
    if (grid.querySelector(`[data-bid="${b.id}"]`)) continue;
    const card = document.createElement('article');
    card.className = 'bot-card';
    card.dataset.bid = b.id;
    card.innerHTML = `
      <header>
        <div class="bot-name"><span class="bot-seat" data-f="seat"></span><b data-f="name"></b></div>
        <span class="pill" data-f="phase"></span>
      </header>
      <div class="bot-role" data-f="role"></div>
      <div class="bot-tags" data-f="tags"></div>
      <div class="bot-act" data-f="act"></div>
      <div class="bot-feed" data-f="feed"></div>
      <div class="bot-chat"><input data-f="chat" placeholder="替它公聊一句…"><button class="btn btn-sm" data-bcmd="chat">发送</button></div>
      <details class="bot-json"><summary>原始视角 JSON（调试）</summary><pre data-f="json"></pre></details>`;
    grid.appendChild(card);
  }
  $id('tBotsEmpty').classList.toggle('hidden', bots.length > 0);
}

async function pollBots() {
  const bots = botList();
  if (!T.gameId || !T.stView) return;
  const tokens = T.stView.playerTokens || {};
  await Promise.all(bots.map(async b => {
    const token = tokens[b.id];
    if (!token) return;
    try {
      const j = await api(`/api/games/${encodeURIComponent(T.gameId)}/player/${encodeURIComponent(b.id)}?token=${encodeURIComponent(token)}`);
      T.botViews[b.id] = j.view;
      renderBotCard(b, j.view);
    } catch (e) {
      const card = document.querySelector(`.bot-card[data-bid="${b.id}"]`);
      if (card) { const ph = card.querySelector('[data-f="phase"]'); if (ph) ph.textContent = '视角读取失败：' + e.message; }
    }
  }));
}

function botActSig(view, b) {
  const ds = view.dayState || {};
  const aw = view.night?.awaiting;
  const cn = ds.currentNomination;
  return JSON.stringify([view.phase, view.winner, b.alive, b.seat,
    aw ? [aw.step, (aw.options || []).map(o => o.id)] : null,
    ds.mode, ds.currentSpeakerId, cn ? [cn.nomineeId, cn.votedIds] : null,
    ds.nominations?.length, ds.executed?.id]);
}

function renderBotCard(b, view) {
  const card = document.querySelector(`.bot-card[data-bid="${b.id}"]`); if (!card) return;
  const f = k => card.querySelector(`[data-f="${k}"]`);
  const me = view.me || {};
  const ds = view.dayState || {};
  const isWaiting = view.phase === 'waiting';
  const isEnded = view.phase === 'ended';
  // 头部
  f('seat').textContent = b.seat;
  f('name').textContent = b.name + (b.remark && b.remark !== '测试机器人' ? `（${b.remark}）` : '');
  f('phase').textContent = phaseLabel(view);
  const aw = view.night?.awaiting;
  const myTurn = (aw && aw.playerId === me.id) || (ds.mode === 'speech' && ds.currentSpeakerId === me.id)
    || (ds.currentNomination && ds.currentNomination.nomineeId && !(ds.currentNomination.votedIds || []).includes(me.id) && me.alive);
  card.classList.toggle('turn', !!myTurn && !isEnded && !isWaiting);
  card.classList.toggle('dead', !isWaiting && !isEnded && me.alive === false);

  // 角色（该机器人自己看到的）
  const role = me.role;
  const roleSig = JSON.stringify([isWaiting, isEnded, role?.id, me.alive, me.ghostVote, me.statusList]);
  if (T.cardSig[b.id + ':role'] !== roleSig) {
    T.cardSig[b.id + ':role'] = roleSig;
    if (isWaiting) {
      f('role').innerHTML = `<b>等待开局</b><p>说书人开始游戏前，它只看到圆桌座位和玩家名字；开局后这里显示它自己拿到的角色、阵营与能力。</p>`;
    } else if (isEnded) {
      f('role').innerHTML = `<b>${role ? esc(role.name) + ' · ' + (role.alignment === 'evil' ? '邪恶' : '善良') : '对局结束'}</b><p>${esc(view.winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利')}：${esc(view.winnerReason || '')}</p>`;
    } else if (role) {
      f('role').innerHTML = `<b>${esc(role.name)}</b> <span class="${role.alignment === 'evil' ? 'evil' : 'good'}">${role.alignment === 'evil' ? '邪恶' : '善良'} · ${typeLabel(role.type)}</span><p>${esc(role.ability || '')}</p>`;
    } else f('role').innerHTML = `<b>—</b>`;
    const tags = [];
    if (!isWaiting && !isEnded) {
      for (const s of (me.statusList || [])) tags.push(`<span class="tag${/死亡|幽灵/.test(s.label) ? ' evil' : ''}">${esc(s.label)}</span>`);
      tags.push(`<span class="tag">座号 ${me.seat}</span>`);
    }
    if (isWaiting) tags.push(`<span class="tag">等待 ${view.waiting?.joined ?? 0}/${view.waiting?.capacity ?? '?'}</span>`);
    f('tags').innerHTML = tags.join('');
  }

  // 行动区（仅在相关状态变化时重绘，避免打断下拉选择）
  const asig = botActSig(view, b);
  if (T.cardSig[b.id + ':act'] !== asig) {
    T.cardSig[b.id + ':act'] = asig;
    f('act').innerHTML = botActHTML(view, b, me, ds, aw);
  }

  // 消息流
  const feedSig = JSON.stringify([(view.privateMessages || []).length, (view.publicMessages || []).length]);
  if (T.cardSig[b.id + ':feed'] !== feedSig) {
    T.cardSig[b.id + ':feed'] = feedSig;
    f('feed').innerHTML = botFeedHTML(view);
  }
  // 原始 JSON
  f('json').textContent = JSON.stringify(view, null, 2);
}

function botActHTML(view, b, me, ds, aw) {
  const isWaiting = view.phase === 'waiting';
  const isEnded = view.phase === 'ended';
  if (isWaiting) return `<div class="hint" style="margin:0">等待说书人开始游戏…</div>`;
  if (isEnded) return `<div class="bot-alert"><div class="al-title">对局结束</div>${esc(view.winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利')}：${esc(view.winnerReason || '')}</div>`;
  let html = '';
  if (view.phase === 'night') {
    if (aw && aw.playerId === me.id) {
      const count = Math.max(1, aw.count || 1);
      const opts = aw.options || [];
      const avoidSelf = ['monk', 'butler', 'imp_kill', 'fortune_teller'].includes(aw.step);
      const used = new Set();
      let selects = '';
      for (let i = 0; i < count; i++) {
        let cand = opts.map((o, idx) => idx).filter(idx => !used.has(idx) && (!avoidSelf || opts[idx].id !== me.id || opts.length === 1));
        if (!cand.length) cand = opts.map((o, idx) => idx).filter(idx => !used.has(idx));
        const pick = cand[0] ?? 0;
        used.add(pick);
        selects += `<select data-slot="${i}">` + opts.map((o, idx) =>
          `<option value="${esc(o.id)}" ${idx === pick ? 'selected' : ''}>${o.seat}号 ${esc(o.name)}</option>`).join('') + `</select>`;
      }
      html += `<div class="bot-alert"><div class="al-title">🌙 等待它行动：${esc(aw.label || aw.step || '')}</div>
        <div>${esc(aw.prompt || '请选择目标')}</div>
        <div class="bot-act-row">${selects}<button class="btn btn-accent btn-sm" data-bcmd="night">提交夜间行动</button></div></div>`;
    } else {
      html += `<div class="bot-alert"><div class="al-title">🌙 夜间</div>等待其他角色 / 说书人推进（当前：${esc(view.night?.stepLabel || '—')}）。</div>`;
    }
  } else if (view.phase === 'day') {
    if (ds.mode === 'speech') {
      if (ds.currentSpeakerId === me.id) {
        html += `<div class="bot-alert"><div class="al-title">🎙 轮到它发言（${ds.speechSeconds || 120} 秒倒计时自动推进）</div>
          <div class="bot-act-row"><input data-f="speech" placeholder="替它说一句…"><button class="btn btn-sm" data-bcmd="speak">发言</button><button class="btn btn-accent btn-sm" data-bcmd="finishSpeech">结束发言</button></div></div>`;
      } else {
        html += `<div class="bot-alert"><div class="al-title">🎙 轮流发言中</div>当前是 ${ds.currentSpeakerSeat ?? '?'} 号位发言（每人 ${ds.speechSeconds || 120} 秒，从 1 号顺时针）。</div>`;
      }
    } else {
      if (ds.currentNomination && ds.currentNomination.nomineeId) {
        const cn = ds.currentNomination;
        const done = (cn.votedIds || []).includes(me.id);
        const nom = (view.players || []).find(p => p.id === cn.nomineeId);
        html += `<div class="bot-alert" data-nominee="${esc(cn.nomineeId)}"><div class="al-title">🗳 正在投票：提名 ${nom ? nom.seat + '号 ' + esc(nom.name) : ''}</div>` +
          (done ? `<div>它已投票。</div>` : `<div class="bot-act-row"><button class="btn btn-accent btn-sm" data-bcmd="voteYes">投赞成</button><button class="btn btn-sm" data-bcmd="voteNo">投反对/不投</button></div>`) + `</div>`;
      }
      if (!me.alive) {
        html += `<div class="hint" style="margin:0">它已死亡：不能提名；仍可被提名，并保留 ${me.ghostVote ? '一次幽灵票（仅赞成消耗）' : '0 张幽灵票（已用）'}。</div>`;
      } else {
        const targets = (view.players || []).filter(p => p.id !== me.id && p.alive);
        html += `<div class="bot-alert"><div class="al-title">${ds.mode === 'nomination' ? '提名阶段' : '白天空闲'}</div>
          <div class="bot-act-row"><select data-f="nomTarget">${targets.map(p => `<option value="${esc(p.id)}">${p.seat}号 ${esc(p.name)}</option>`).join('')}</select><button class="btn btn-sm" data-bcmd="nominate">提名</button></div></div>`;
      }
    }
  }
  return html;
}

function botFeedHTML(view) {
  const items = [];
  for (const m of (view.privateMessages || [])) items.push({ at: m.at || 0, cls: m.kind === 'whisper' ? 'whisper' : (m.kind === 'night' ? 'night' : 'priv'), label: m.kind === 'whisper' ? '悄悄话' : ('私·' + msgLabel(m.kind)), text: m.text || '' });
  for (const m of (view.publicMessages || [])) items.push({ at: m.at || 0, cls: 'sys', label: '公开·' + msgLabel(m.kind), text: m.text || '' });
  items.sort((a, b) => a.at - b.at);
  const last = items.slice(-6);
  if (!last.length) return `<div class="no-msg">暂无消息</div>`;
  return last.map(m => `<div class="msg ${m.cls}"><span class="k">${esc(m.label)}</span>${esc(m.text)}</div>`).join('');
}

/* ---------------- 机器人行动（用机器人自己的令牌） ---------------- */
function botAuth(botId) {
  const token = T.stView?.playerTokens?.[botId];
  if (!token) throw new Error('找不到该机器人的令牌');
  return { playerId: botId, token };
}
async function botAct(botId, cmd, card, btn) {
  const auth = botAuth(botId);
  const gid = T.gameId;
  const view = T.botViews[botId] || {};
  const call = (path, body) => api(`/api/games/${encodeURIComponent(gid)}/${path}`, 'POST', { ...auth, ...body });
  if (cmd === 'chat') {
    const input = card.querySelector('[data-f="chat"]');
    const text = input.value.trim(); if (!text) return;
    await call('chat', { targetId: 'all', text }); input.value = '';
  } else if (cmd === 'night') {
    const ids = Array.from(card.querySelectorAll('[data-slot]')).map(s => s.value);
    await call('night/action', { targetIds: ids });
  } else if (cmd === 'finishSpeech') {
    await call('day/speech/finish', {});
  } else if (cmd === 'speak') {
    const input = card.querySelector('[data-f="speech"]');
    const text = input.value.trim(); if (!text) return toast('先输入发言内容');
    await call('day/speak', { text }); input.value = '';
  } else if (cmd === 'nominate') {
    const sel = card.querySelector('[data-f="nomTarget"]');
    await call('day/nominate', { targetId: sel.value });
  } else if (cmd === 'voteYes' || cmd === 'voteNo') {
    const cn = view.dayState?.currentNomination;
    if (!cn || !cn.nomineeId) return toast('当前没有进行中的提名');
    await call('day/vote', { nomineeId: cn.nomineeId, vote: cmd === 'voteYes' });
  }
  if (btn) btn.disabled = true;
  try { /* done in caller */ } finally { if (btn) btn.disabled = false; }
}
$id('tBots').addEventListener('click', async e => {
  const btn = e.target.closest('[data-bcmd]'); if (!btn) return;
  const card = btn.closest('.bot-card'); if (!card) return;
  const botId = card.dataset.bid;
  btn.disabled = true;
  try {
    await botAct(botId, btn.dataset.bcmd, card, btn);
    await refreshST(); await pollBots();
  } catch (err) {
    if (err.code === 'PLAYER_AUTH' || err.code === 'FORBIDDEN') toast('机器人身份校验失败：' + err.message);
    else toast(err.message);
  } finally { btn.disabled = false; }
});
$id('tBots').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const input = e.target;
  if (input.matches('[data-f="chat"]')) { e.preventDefault(); const card = input.closest('.bot-card'); card.querySelector('[data-bcmd="chat"]').click(); }
  if (input.matches('[data-f="speech"]')) { e.preventDefault(); const card = input.closest('.bot-card'); card.querySelector('[data-bcmd="speak"]').click(); }
});

/* ---------------- 说书人按钮：加机器人 / 开始 / 换房 ---------------- */
$id('tAddBot').onclick = async () => {
  try {
    const j = await api(`/api/games/${T.gameId}/bots`, 'POST', { stKey: T.stKey });
    T.stView = j.view; T.stSig = ''; renderST(); await pollBots();
    toast('已添加 ' + j.bot.name + '（' + j.bot.seat + ' 号位）');
  } catch (e) { if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message); }
};
$id('tFillBots').onclick = async () => {
  try {
    const cap = T.stView?.waiting?.capacity || 0;
    let added = 0;
    while ((T.stView.grimoire || []).length < cap) {
      const j = await api(`/api/games/${T.gameId}/bots`, 'POST', { stKey: T.stKey });
      T.stView = j.view; added++;
    }
    T.stSig = ''; renderST(); await pollBots();
    toast(added ? `已补满 ${added} 个机器人` : '没有空位了');
  } catch (e) { if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message); }
};
$id('tStart').onclick = async () => {
  const btn = $id('tStart'); btn.disabled = true;
  try {
    const j = await api(`/api/games/${T.gameId}/start`, 'POST', { stKey: T.stKey });
    T.stView = j.view; T.stSig = ''; renderST(); await pollBots();
    toast('游戏已开始：全部机器人已分配角色');
  } catch (e) { if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message); }
  finally { if (T.stView?.phase === 'waiting') btn.disabled = !T.stView?.waiting?.canStart; }
};
$id('tNewRoom').onclick = () => {
  if (!confirm('换一个房间？当前测试房间会留在后台（可再用房间号 + 说书人密钥访问）。')) return;
  stopPolling();
  T.gameId = ''; T.stKey = ''; T.stView = null; T.stSig = ''; T.stBarSig = '';
  localStorage.removeItem('ct_test_room'); localStorage.removeItem('ct_test_key');
  resetBotsUI(); setScreens();
};

/* ---------------- 轮询 ---------------- */
async function tick() {
  if (T.polling || !T.pollingOn || document.visibilityState === 'hidden') return;
  T.polling = true;
  try { await refreshST(); await pollBots(); }
  finally { T.polling = false; }
}
function startPolling() {
  stopPolling();
  T.pollingOn = true;
  tick();
  // 热刷新：每 0.9s 自动拉一次说书人视图与各机器人视角；切后台暂停，回前台立刻刷新
  T.auto = startAutoRefresh(tick, { intervalMs: 900 });
}
function stopPolling() {
  T.pollingOn = false;
  if (T.auto) { T.auto.stop(); T.auto = null; }
  if (T.timer) { clearInterval(T.timer); T.timer = null; }
}

/* ---------------- 初始化 ---------------- */
(async function init() {
  try {
    await loadConfig();
    await loadScripts();
    if (await ensureAuth()) { await enterApp(); return; }
    setScreens();
    showLogin();
  } catch (e) {
    setScreens();
    $id('tLoginErr').textContent = '初始化失败：' + e.message;
  }
})();
