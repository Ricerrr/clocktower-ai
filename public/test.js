'use strict';
// 机器人测试台：只做「房间入口列表」。
// 点说书人端 / 任一机器人端 → 新标签页打开真实手机页面（st.html?room=&key= / player.html?room=&token=），
// 页面本身走正常 SSE 实时同步；本页只定时校准控制条与入口列表，内容没变就不重绘、不闪。

const T = {
  session: localStorage.getItem('ct_st_session') || '',
  authOff: false,
  scripts: [], script: null, count: 5,
  gameId: localStorage.getItem('ct_test_room') || '',
  stKey: localStorage.getItem('ct_test_key') || '',
  stView: null,
  entriesSig: '', headerSig: '', stLink: '',
  polling: false, pollingOn: false, auto: null
};

const $id = id => document.getElementById(id);
function setText(id, text) { const el = $id(id); if (el && el.textContent !== text) el.textContent = text; }

function setScreens() {
  const okAuth = !!T.session || T.authOff;
  $id('roomPanel').classList.toggle('hidden',!okAuth);
  if(okAuth) loadRooms();
  else {roomVersion++; $id('roomList').replaceChildren();}
  $id('tLogin').classList.toggle('hidden', okAuth);
  $id('tSetup').classList.toggle('hidden', !okAuth || !!T.gameId);
  $id('tGame').classList.toggle('hidden', !(okAuth && T.gameId && T.stView));
  setText('authState', T.authOff ? '免密模式（未启用说书人密码）' : (T.session ? '说书人已登录' : '说书人未登录'));
  $id('logoutBtn').classList.toggle('hidden', !T.session || T.authOff);
  const tg = $id('tAuthToggle');
  if (tg) {
    const on = !(CONFIG && CONFIG.authRequired === false);
    tg.textContent = on ? '说书人密码：已启用' : '说书人密码：免密';
    tg.classList.toggle('btn-accent', on);
    tg.classList.toggle('btn-ghost', !on);
    tg.title = on ? '点击关闭密码保护：打开 /st.html 直接进入控制台，无需输入密码' : '点击启用密码保护：/st.html 需先输入说书人密码';
  }
}

function showLogin(msg) {
  stopPolling();
  T.session = ''; T.stView = null; T.entriesSig = ''; T.headerSig = '';
  localStorage.removeItem('ct_st_session');
  setScreens();
  $id('tLoginErr').textContent = msg || '';
  setTimeout(() => $id('tPw').focus(), 50);
}

/* ---------------- 登录 ---------------- */
async function ensureAuth() {
  // 服务端未启用说书人密码保护：免密直接进入测试台
  if (CONFIG && CONFIG.authRequired === false) { T.authOff = true; return true; }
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
    await enterApp();
  } catch (e) { $id('tLoginErr').textContent = e.message; }
  finally { btn.disabled = false; }
};
$id('tPw').onkeydown = e => { if (e.key === 'Enter') $id('tLoginBtn').click(); };
$id('logoutBtn').onclick = async () => {
  try { await api('/api/auth/st/logout', 'POST', {}); } catch (e) {}
  showLogin('已退出登录');
};
// 切换说书人密码保护：关闭后 /st.html 与测试台都免密进入（本地自用最常用）
$id('tAuthToggle').onclick = async () => {
  const nowOn = !(CONFIG && CONFIG.authRequired === false);
  const next = !nowOn;
  if (next && !confirm('启用说书人密码保护？\n之后打开 /st.html 需要先输入密码（密码可在说书人端「修改说书人密码」查看或更改）。\n从测试台用「打开说书人端」进入仍可直接用房间密钥进入。')) return;
  const btn = $id('tAuthToggle'); btn.disabled = true;
  try {
    const j = await api('/api/auth/st/require-auth', 'POST', { required: next });
    CONFIG.authRequired = j.authRequired;
    if (j.session) { T.session = j.session; localStorage.setItem('ct_st_session', j.session); }
    if (!j.authRequired) { T.authOff = true; T.session = ''; localStorage.removeItem('ct_st_session'); }
    else { T.authOff = false; if (!T.session) { await ensureAuth(); } }
    setScreens();
    toast(j.authRequired ? '已启用说书人密码保护' : '已关闭密码保护：说书人端现在免密进入');
    if (j.authRequired && j.password) toast('当前说书人密码：' + j.password);
  } catch (e) { toast(e.message); }
  finally { btn.disabled = false; }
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
  setText('tCount', String(T.count));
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
$id('hostMode').onchange=()=>{
  const ai=$id('hostMode').value==='ai';
  $id('aiHint').classList.toggle('hidden',!ai);
  $id('tScript').disabled=ai;
  if(ai&&T.script.id!=='trouble_brewing'){$id('tScript').value='trouble_brewing';$id('tScript').onchange()}
};
$id('tCreate').onclick = async () => {
  if (!T.script) return toast('先选择板子');
  const btn = $id('tCreate'); btn.disabled = true;
  try {
    const j = await api('/api/rooms', 'POST', {
      hostMode:$id('hostMode').value, scriptId: T.script.id, playerCount: T.count, roomName: $id('tRoomName').value.trim() || undefined
    });
    T.gameId = j.gameId; T.stKey = j.stKey; T.stView = j.view;
    T.entriesSig = ''; T.headerSig = '';
    localStorage.setItem('ct_test_room', T.gameId); localStorage.setItem('ct_test_key', T.stKey);
    enterGame();
    startPolling();
    toast('测试房间已创建：点入口进入说书人端或各机器人端');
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
      T.entriesSig = ''; T.headerSig = '';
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

/* ---------------- 房间入口（打开真实端页面） ---------------- */
function enterGame() {
  setScreens();
  renderHeader();
  renderEntries();
}

function renderHeader() {
  const view = T.stView; if (!view) return;
  const waiting = view.phase === 'waiting';
  const sig = [view.readyIds?.length,view.id, view.phase, view.day, view.round, view.winner || '', view.roomName || '',
    view.script?.name || '', view.waiting?.canStart ? 1 : 0, view.waiting?.minPlayers ?? '',
    (view.grimoire || []).length, waiting ? 1 : 0].join('|');
  if (T.headerSig === sig) return;
  T.headerSig = sig;
  setText('tRoomTitle', view.roomName || '测试房间');
  setText('tPhase', phaseLabel(view));
  setText('tRoomMeta', `房间 ${view.id} · 第 ${view.round || 1} 局 · ${view.script?.name || ''}`);
  $id('tAddBot').classList.toggle('hidden', !waiting);
  $id('tFillBots').classList.toggle('hidden', !waiting);
  if(view.readyIds)$id('tRoomMeta').textContent+=' · 纯 AI'+(waiting?' · 已准备 '+view.readyIds.length+'/'+view.waiting.capacity:'');
  $id('tStart').classList.toggle('hidden', !waiting||!!view.readyIds);
  $id('tStart').disabled = !(waiting && view.waiting?.canStart);
  $id('tStart').textContent = waiting && !view.waiting?.canStart
    ? `开始游戏（需 ${view.waiting?.minPlayers ?? view.script?.minPlayers} 人）`
    : '开始游戏';
}

function stUrl(view) {
  return `st.html?room=${encodeURIComponent(view.id)}&key=${encodeURIComponent(T.stKey)}`;
}
function playerUrl(view, token) {
  return `player.html?room=${encodeURIComponent(view.id)}&token=${encodeURIComponent(token)}`;
}
function copyText(t) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(t).then(() => toast('已复制链接'), () => toast('复制失败，请手动复制'));
  toast('复制失败，请手动复制');
}

function renderEntries() {
  const view = T.stView;
  if (!view) return;
  const players = (view.grimoire || []).slice().sort((a, b) => a.seat - b.seat);
  const tokens = view.playerTokens || {};
  const waiting = view.phase === 'waiting';
  const stLink = stUrl(view);
  const list = players.map(p => {
    const token = tokens[p.id] || '';
    return {
      id: p.id, seat: p.seat, name: p.name, remark: p.remark || '', isBot: !!p.isBot,
      alive: p.alive !== false, hasToken: !!token,
      sub: `${p.isBot ? '机器人' : '真人玩家'} · ${waiting ? (view.readyIds?(view.readyIds.includes(p.id)?'已准备':'未准备'):'已入座') : (p.alive === false ? '已死亡' : '存活')}${p.remark ? ' · 备注：' + p.remark : ''}`,
      href: token ? playerUrl(view, token) : ''
    };
  });
  const sig = JSON.stringify([view.id, view.phase, view.day, waiting, stLink, list]);
  if (T.entriesSig === sig) return;
  T.entriesSig = sig;
  T.stLink = stLink;
  const openST = $id('tOpenST');
  if (openST.getAttribute('href') !== stLink) openST.setAttribute('href', stLink);
  setText('tSTSub', waiting ? `等待中 · ${players.length}/${view.waiting?.capacity || '?'} 人已入座 · 邀请 / 排座 / 备注` : `魔典 / 私信 / 技能 · ${phaseLabel(view)}`);

  const box = $id('tBots');
  box.innerHTML = list.map(p => `<div class="t-bot-row ${p.alive ? '' : 'dead'}">
      <span class="t-bot-seat">${p.seat}号</span>
      <div class="t-bot-main">
        <span class="t-bot-name">${esc(p.name)}${p.isBot ? ' <small style="color:var(--muted);font-weight:400">机器人</small>' : ''}</span>
        <span class="t-bot-sub">${esc(p.sub)}</span>
      </div>
      ${p.href ? `<a class="btn btn-ghost btn-sm t-open" href="${esc(p.href)}" target="_blank" rel="noopener">打开玩家端 ↗</a>` : ''}
    </div>`).join('');
  $id('tBotsEmpty').classList.toggle('hidden', players.length > 0);
}

/* ---------------- 轻量校准：只同步控制条与入口列表，数据没变不重绘 ---------------- */
async function refreshST() {
  const requested=T.gameId;
  if (!T.gameId || !T.stKey) return;
  try {
    const j = await api(`/api/games/${T.gameId}/st?key=${encodeURIComponent(T.stKey)}`);
    if(requested!==T.gameId)return;
    const wasHidden = $id('tGame').classList.contains('hidden');
    T.stView = j.view;
    if (wasHidden && T.session) enterGame(); else { renderHeader(); renderEntries(); }
  } catch (e) {
    if (e.code === 'ST_AUTH') { showLogin(e.message); return; }
    if (/房间不存在/.test(e.message)) {
      stopPolling();
      T.gameId = ''; T.stKey = ''; T.stView = null; T.entriesSig = ''; T.headerSig = '';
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
  T.auto = startAutoRefresh(tick, { intervalMs: 1500 });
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
    toast('已添加机器人：点它的「打开玩家端」进入页面');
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
    toast('游戏已开始：点说书人端或机器人端查看各自页面');
  } catch (e) { if (e.code === 'ST_AUTH') showLogin(e.message); else toast(e.message); }
  finally { if (T.stView?.phase === 'waiting') btn.disabled = !T.stView?.waiting?.canStart; }
};
$id('tNewRoom').onclick = () => {
  if (!confirm('换一个房间？当前测试房间会留在后台（可再用房间号 + 说书人密钥打开）。')) return;
  stopPolling();
  T.gameId = ''; T.stKey = ''; T.stView = null; T.entriesSig = ''; T.headerSig = '';
  localStorage.removeItem('ct_test_room'); localStorage.removeItem('ct_test_key');
  setScreens(); renderScript();
};
$id('tCopyST').onclick = () => { if (T.stLink) copyText(new URL(T.stLink, location.href).href); };

/* ---------------- 初始化 ---------------- */
let roomVersion=0;
async function loadRooms(){
  if(!T.session&&!T.authOff)return;
  const version=++roomVersion;
  const list=$id('roomList');
  try{
    const {rooms}=await api('/api/rooms');
    if(version!==roomVersion)return;
    const sig=JSON.stringify([rooms,T.gameId]);
    if(list.dataset.sig===sig&&list.childNodes.length)return;
    list.dataset.sig=sig;
    setText('roomTotal',rooms.length);
    list.textContent=rooms.length?'':'暂无房间，创建后会显示在这里。';
    for(const r of rooms){
      const row=document.createElement('div'),info=document.createElement('div'),del=document.createElement('button');
      row.className='row';
      row.style.cssText='padding:12px 0;border-top:1px solid #b4935c40';
      info.style.cssText='flex:1;min-width:140px;overflow-wrap:anywhere;white-space:pre-line;line-height:1.7';
      info.textContent=(r.id===T.gameId?'【当前】':'')+(r.name||'未命名房间')+' · '+r.id+'\n'+(r.script||'')+' · '+(r.auto?'自动主持':'普通房间')+' · '+({waiting:'等待入座',night:'夜晚',day:'白天',ended:'已结束'}[r.phase]||r.phase)+' · '+r.joined+'/'+r.capacity+' 人';
      del.className='btn btn-danger btn-sm';del.textContent='删除房间';
      del.onclick=async()=>{
        if(!confirm('永久删除 '+(r.name||'房间')+'（'+r.id+'）？所有玩家将断开，进度无法恢复。'))return;
        del.disabled=true;
        try{
          await api('/api/games/'+encodeURIComponent(r.id)+'/close','POST',{});
          if(T.gameId===r.id){
            stopPolling();T.gameId=T.stKey=T.entriesSig=T.headerSig='';T.stView=null;
            localStorage.removeItem('ct_test_room');localStorage.removeItem('ct_test_key');
            setScreens();renderScript();
          }
          toast('房间已删除');
        }catch(e){toast(e.message)}
        finally{del.disabled=false;loadRooms()}
      };
      row.append(info,del);list.append(row);
    }
  }catch(e){
    if(version!==roomVersion)return;
    if(e.code==='ST_AUTH')return showLogin(e.message);
    list.dataset.sig='';list.textContent='房间加载失败，请刷新重试';
  }
}
$id('refreshRooms').onclick=loadRooms;
// 一键清空所有房间：逐个关闭（服务端同一套删除逻辑），保证玩家端立刻收到断开推送
$id('clearRooms').onclick=async()=>{
  const btn=$id('clearRooms');btn.disabled=true;
  try{
    const {rooms}=await api('/api/rooms');
    if(!rooms.length){toast('当前没有房间');return;}
    if(!confirm('永久删除全部 '+rooms.length+' 个房间？\n所有玩家会立刻断开，房间号与进度无法恢复。'))return;
    let ok=0,fail=0;
    for(const r of rooms){
      try{await api('/api/games/'+encodeURIComponent(r.id)+'/close','POST',{});ok++;}
      catch(e){fail++;}
    }
    stopPolling();T.gameId=T.stKey=T.entriesSig=T.headerSig='';T.stView=null;
    localStorage.removeItem('ct_test_room');localStorage.removeItem('ct_test_key');
    setScreens();renderScript();loadRooms();
    toast('已删除 '+ok+' 个房间'+(fail?'，'+fail+' 个失败':''));
  }catch(e){toast(e.message)}
  finally{btn.disabled=false}
};
setInterval(()=>{if(!document.hidden)loadRooms()},5000);
(async function init() {
  try {
    await loadConfig();
    if (await ensureAuth()) { await enterApp(); return; }
    setScreens();
    setTimeout(() => { const el = $id('tPw'); if (el && !$id('tLogin').classList.contains('hidden')) el.focus(); }, 60);
  } catch (e) { toast('初始化失败：' + e.message); }
})();
