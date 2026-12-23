'use strict';
// 机器人测试台：说书人端与机器人端都直接内嵌真实的手机页面（/st.html 与 /player.html），
// 展示、通知、操作逻辑与正常游戏完全一致；两端各自通过 SSE + 热刷新实时同步。
// 本页只负责：创建测试房间、添加机器人、把每台机器人以独立令牌嵌进玩家手机框。

const T = {
  session: localStorage.getItem('ct_st_session') || '',
  scripts: [], script: null, count: 5,
  gameId: localStorage.getItem('ct_test_room') || '',
  stKey: localStorage.getItem('ct_test_key') || '',
  stView: null,
  botFrames: {}, // botId -> { token, wrap, iframe }
  polling: false, pollingOn: false, auto: null
};

const $id = id => document.getElementById(id);

function setScreens() {
  $id('tLogin').classList.toggle('hidden', !!T.session);
  $id('tSetup').classList.toggle('hidden', !T.session || !!T.gameId);
  $id('tGame').classList.toggle('hidden', !(T.session && T.gameId && T.stView));
  $id('authState').textContent = T.session ? '说书人已登录' : '说书人未登录';
  $id('logoutBtn').classList.toggle('hidden', !T.session);
}

function showLogin(msg) {
  stopPolling();
  teardownStage();
  T.session = ''; T.stView = null;
  localStorage.removeItem('ct_st_session');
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
  const btn = $id('tLoginBtn'); btn.disabled = true;
  try {
    const j = await api('/api/auth/st/login', 'POST', { password: pw });
    T.session = j.token; localStorage.setItem('ct_st_session', j.token);
    $id('tPw').value = ''; $id('tLoginErr').textContent = '';
    teardownStage(); // 让内嵌说书人手机页用新会话重新加载
    await enterApp();
  } catch (e) { $id('tLoginErr').textContent = e.message; }
  finally { btn.disabled = false; }
};
$id('tPw').onkeydown = e => { if (e.key === 'Enter') $id('tLoginBtn').click(); };
$id('logoutBtn').onclick = async () => {
  try { await api('/api/auth/st/logout', 'POST', {}); } catch (e) {}
  showLogin('已退出登录');
};

/* ---------------- 创建房间表单 ---------------- */
async function loadScripts() {
  const j = await api('/api/scripts');
  T.scripts = j.scripts;
  $id('tScript').innerHTML = T.scripts.map(s =>
    `<option value="${esc(s.id)}">${'★'.repeat(Math.max(1, Math.min(5, Number(s.difficultyLevel) || 1)))} ${esc(s.name)} · ${s.minPlayers}–${s.maxPlayers} 人</option>`).join('');
  const cur = T.scripts.find(s => s.id === 'trouble_brewing') || T.scripts[0];
  if (cur) { T.script = cur; $id('tScript').value = cur.id; T.count = Math.min(cur.maxPlayers, Math.max(cur.minPlayers, 5)); }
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
  T.count = Math.min(s.maxPlayers, Math.max(s.minPlayers, 5));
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
    T.gameId = j.gameId; T.stKey = j.stKey; T.stView = j.view;
    localStorage.setItem('ct_test_room', T.gameId); localStorage.setItem('ct_test_key', T.stKey);
    teardownStage();
    enterGame();
    startPolling();
    toast('测试房间已创建');
  } catch (e) {
    if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message);
  } finally { btn.disabled = false; }
};

async function enterApp() {
  await loadScripts();
  if (T.gameId && T.stKey) {
    try {
      const j = await api(`/api/games/${T.gameId}/st?key=${encodeURIComponent(T.stKey)}`);
      T.stView = j.view;
      enterGame(); startPolling(); return;
    } catch (e) {
      T.gameId = ''; T.stKey = ''; T.stView = null;
      localStorage.removeItem('ct_test_room'); localStorage.removeItem('ct_test_key');
      if (e.code === 'ST_AUTH') { showLogin(e.message); return; }
    }
  }
  setScreens(); renderScript();
  if (!$id('tLogin').classList.contains('hidden')) setTimeout(() => $id('tPw').focus(), 60);
}

/* ---------------- 双端手机页面（真实 /st.html + /player.html） ---------------- */
function enterGame() {
  setScreens();
  mountStage();
  renderHeader();
  syncBots();
}

function mountStage() {
  const f = $id('stFrame'); if (!f || !T.gameId || !T.stKey) return;
  const url = `st.html?embed=1&room=${encodeURIComponent(T.gameId)}&key=${encodeURIComponent(T.stKey)}`;
  if (f.dataset.src !== url) { f.dataset.src = url; f.src = url; }
}

function teardownStage() {
  const f = $id('stFrame');
  if (f) { f.dataset.src = ''; f.src = 'about:blank'; }
  Object.values(T.botFrames).forEach(x => x.wrap.remove());
  T.botFrames = {};
  if ($id('tBots')) $id('tBots').innerHTML = '';
}

function renderHeader() {
  const view = T.stView; if (!view) return;
  const waiting = view.phase === 'waiting';
  $id('tRoomTitle').textContent = view.roomName || '测试房间';
  $id('tPhase').textContent = phaseLabel(view);
  $id('tRoomMeta').textContent = `房间 ${view.id} · 第 ${view.round || 1} 局 · ${view.script?.name || ''}`;
  $id('tAddBot').classList.toggle('hidden', !waiting);
  $id('tFillBots').classList.toggle('hidden', !waiting);
  $id('tStart').classList.toggle('hidden', !waiting);
  $id('tStart').disabled = !(waiting && view.waiting?.canStart);
  $id('tStart').textContent = waiting && !view.waiting?.canStart
    ? `开始游戏（需 ${view.waiting?.minPlayers ?? view.script?.minPlayers} 人）`
    : '开始游戏';
}

// 为每个机器人挂一个真实的玩家端手机框（独立令牌，多个机器人互不串号）
function syncBots() {
  const view = T.stView, box = $id('tBots');
  if (!view || !box) return;
  const tokens = view.playerTokens || {};
  const bots = (view.grimoire || []).filter(p => p.isBot).sort((a, b) => a.seat - b.seat);
  const ids = new Set(bots.map(b => b.id));
  // 已离开房间的机器人：移除手机框
  for (const [id, f] of Object.entries(T.botFrames)) {
    if (!ids.has(id)) { f.wrap.remove(); delete T.botFrames[id]; }
  }
  for (const b of bots) {
    const token = tokens[b.id] || '';
    let f = T.botFrames[b.id];
    if (f && f.token !== token) { f.wrap.remove(); delete T.botFrames[b.id]; f = null; }
    if (!f) {
      const wrap = document.createElement('div');
      wrap.className = 't-bot-frame';
      wrap.dataset.bid = b.id;
      wrap.dataset.seat = b.seat;
      wrap.innerHTML = `<div class="t-bot-frame-head"><span class="t-bot-seat"></span><b class="t-bot-name"></b><span class="t-bot-remark"></span></div>
        <div class="t-phone"><iframe class="t-frame" title="机器人玩家端"></iframe></div>`;
      const iframe = wrap.querySelector('iframe');
      iframe.src = token ? `player.html?embed=1&room=${encodeURIComponent(T.gameId)}&token=${encodeURIComponent(token)}` : 'about:blank';
      box.appendChild(wrap);
      f = T.botFrames[b.id] = { token, wrap, iframe };
    }
    f.wrap.dataset.seat = b.seat;
    f.wrap.querySelector('.t-bot-seat').textContent = b.seat + '号';
    f.wrap.querySelector('.t-bot-name').textContent = b.name;
    f.wrap.querySelector('.t-bot-remark').textContent = b.remark && b.remark !== '测试机器人' ? '备注：' + b.remark : '';
  }
  // 按座号排序
  [...box.children].sort((a, c) => Number(a.dataset.seat) - Number(c.dataset.seat)).forEach(el => box.appendChild(el));
  $id('tBotsEmpty').classList.toggle('hidden', bots.length > 0);
}

/* ---------------- 房间轮询（只同步本页控制条与机器人列表；画面由手机页自己实时刷新） ---------------- */
async function refreshST() {
  if (!T.gameId || !T.stKey) return;
  try {
    const j = await api(`/api/games/${T.gameId}/st?key=${encodeURIComponent(T.stKey)}`);
    const wasHidden = $id('tGame').classList.contains('hidden');
    T.stView = j.view;
    if (wasHidden && T.session) enterGame(); else { renderHeader(); syncBots(); }
  } catch (e) {
    if (e.code === 'ST_AUTH') { showLogin(e.message); return; }
    if (/房间不存在/.test(e.message)) {
      stopPolling(); teardownStage();
      T.gameId = ''; T.stKey = ''; T.stView = null;
      localStorage.removeItem('ct_test_room'); localStorage.removeItem('ct_test_key');
      setScreens(); toast('房间已不存在，请重新创建');
    }
  }
}
async function tick() {
  if (T.polling || !T.pollingOn) return;
  T.polling = true;
  try { await refreshST(); } finally { T.polling = false; }
}
function startPolling() {
  stopPolling();
  T.pollingOn = true;
  tick();
  T.auto = startAutoRefresh(tick, { intervalMs: 900 });
}
function stopPolling() {
  T.pollingOn = false;
  if (T.auto) { T.auto.stop(); T.auto = null; }
}

/* ---------------- 顶部控制按钮 ---------------- */
$id('tAddBot').onclick = async () => {
  try {
    await api(`/api/games/${T.gameId}/bots`, 'POST', { stKey: T.stKey });
    await refreshST();
    toast('已添加机器人（可在说书人端等待页改备注 / 换座号）');
  } catch (e) { if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message); }
};
$id('tFillBots').onclick = async () => {
  try {
    let added = 0;
    for (let i = 0; i < 24; i++) {
      const cur = await api(`/api/games/${T.gameId}/st?key=${encodeURIComponent(T.stKey)}`);
      if (cur.view.phase !== 'waiting') break;
      const cap = cur.view.waiting?.capacity || 0;
      if (cur.view.grimoire.length >= cap) break;
      await api(`/api/games/${T.gameId}/bots`, 'POST', { stKey: T.stKey });
      added++;
    }
    await refreshST();
    toast(added ? `已补满 ${added} 个机器人` : '没有空位了');
  } catch (e) { if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message); }
};
$id('tStart').onclick = async () => {
  const btn = $id('tStart'); btn.disabled = true;
  try {
    await api(`/api/games/${T.gameId}/start`, 'POST', { stKey: T.stKey });
    await refreshST();
    toast('游戏已开始：说书人端与所有机器人端进入首夜');
  } catch (e) { if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message); }
  finally { if (T.stView?.phase === 'waiting') btn.disabled = !T.stView?.waiting?.canStart; }
};
$id('tNewRoom').onclick = () => {
  if (!confirm('换一个房间？当前测试房间会留在后台（可再用房间号 + 说书人密钥打开）。')) return;
  stopPolling(); teardownStage();
  T.gameId = ''; T.stKey = ''; T.stView = null;
  localStorage.removeItem('ct_test_room'); localStorage.removeItem('ct_test_key');
  setScreens(); renderScript();
};

/* ---------------- 初始化 ---------------- */
(async function init() {
  try {
    await loadConfig();
    if (await ensureAuth()) { await enterApp(); return; }
    setScreens();
    setTimeout(() => { const el = $id('tPw'); if (el && !$id('tLogin').classList.contains('hidden')) el.focus(); }, 60);
  } catch (e) { toast('初始化失败：' + e.message); }
})();
