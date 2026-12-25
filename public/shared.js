'use strict';

const $ = id => document.getElementById(id);
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function toast(msg) { const t = $('toast'); if (!t) return; t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2800); }
function fmtTime(ts) { const d = new Date(ts || Date.now()); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
function showModal(title, html) { $('modalTitle').textContent = title; $('modalBody').innerHTML = html; $('modal').classList.remove('hidden'); }
function closeModal() { $('modal').classList.add('hidden'); }
function typeLabel(t) { return { townsfolk: '镇民', outsider: '外来者', minion: '爪牙', demon: '恶魔' }[t] || t; }
function phaseLabel(v) {
  if (!v) return '未开局';
  if (v.phase === 'waiting') return `等待加入 ${v.waiting?.joined ?? 0}/${v.waiting?.capacity ?? '?'}`;
  if (v.phase === 'ended') return '对局结束';
  if (v.phase === 'night') {
    const step = v.night?.stepLabel || v.night?.steps?.[v.night?.stepIndex]?.label || (v.night?.stepIndex >= (v.night?.steps?.length || 0) ? '等待进入黎明' : '准备中');
    return `第 ${v.day} 夜 · ${step}`;
  }
  const ds = v.dayState || {};
  const mode = ds.mode === 'speech' ? '轮流发言' : ds.mode === 'nomination' ? '提名投票' : (ds.freeEndsAt ? '自由发言' : '自由交流');
  return `第 ${v.day} 天 · ${mode}`;
}

// 顶部通知栏：有信息时从上方滑入（天亮了、私信、轮到你发言、投票…）
let __notifTimer = null;
function notify(title, body, kind = '') {
  const bar = document.getElementById('notif');
  if (!bar) { toast([title, body].filter(Boolean).join(' · ')); return; }
  clearTimeout(__notifTimer);
  bar.innerHTML = `<span class="notif-ico"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 8a6 6 0 10-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg></span>
    <span class="notif-text"><span class="notif-title">${esc(title || '')}</span>${body ? `<span class="notif-body">${esc(body)}</span>` : ''}</span>`;
  bar.className = 'notif show ' + (kind || '');
  clearTimeout(notify._t);
  notify._t = setTimeout(() => { bar.classList.remove('show'); }, 4200);
}
function fmtCountdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function stSession() {
  try { return localStorage.getItem('ct_st_session') || ''; } catch (e) { return ''; }
}
async function api(path, method = 'GET', body) {
  const headers = { 'Content-Type': 'application/json' };
  const s = stSession();
  if (s) headers['x-st-session'] = s;
  let r;
  try { r = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined }); }
  catch (e) { const err = new Error('无法连接服务器，请检查局域网连接'); err.code = 'NETWORK'; throw err; }
  let j;
  try { j = await r.json(); } catch (e) { throw new Error('服务无响应（HTTP ' + r.status + '）'); }
  if (!j.ok) {
    const err = new Error(j.error || '请求失败');
    err.code = j.code || ''; err.status = r.status;
    throw err;
  }
  return j;
}
let CONFIG = null;
async function loadConfig() { CONFIG = await api('/api/config'); return CONFIG; }
function shareBase() {
  if (!CONFIG) return location.origin;
  const lans = CONFIG.lans || [];
  // 若说书人端本身是通过局域网地址打开的，直接沿用该地址，避免二维码指向另一块网卡
  if (lans.includes(location.hostname)) return location.origin;
  return lans[0] ? `http://${lans[0]}:${CONFIG.port}` : location.origin;
}
function qrImg(url) {
  return `<img class="qr" src="https://api.qrserver.com/v1/create-qr-code/?size=150x150&margin=6&data=${encodeURIComponent(url)}" alt="二维码" onerror="this.style.display='none';this.nextElementSibling.style.display='block'"><div class="qr-fallback" style="display:none">离线时请直接复制下方链接</div>`;
}

// 圆桌座位：按现实围坐顺序环形排布，绝不使用 list 形式
// opts.selfId：玩家端传入自己，把自己放在最下方（6 点钟方向），其余玩家保持顺时针真实相对顺序
// 说书人端不在圆桌里：不传 selfId，1 号位固定在最上方
function roundTable(players, opts = {}) {
  const list = players.slice().sort((a, b) => a.seat - b.seat);
  const n = list.length || 1;
  const radius = opts.radius || 38; // 百分比半径
  const center = 50;
  const size = opts.size || 64;
  const selected = opts.selected || '';
  const selfIdx = opts.selfId ? list.findIndex(p => p.id === opts.selfId) : -1;
  const html = list.map((p, i) => {
    const deg = selfIdx >= 0 ? 90 + (i - selfIdx) * 360 / n : (-90 + i * 360 / n);
    const angle = deg * Math.PI / 180;
    const x = center + radius * Math.cos(angle);
    const y = center + radius * Math.sin(angle);
    const isSelf = selfIdx >= 0 && i === selfIdx;
    const cls = ['round-seat', p.alive === false ? 'dead' : '', selected === p.id ? 'selected' : '',
      opts.speakerId === p.id ? 'speaking' : '', isSelf ? 'self' : '',
      p.alignment === 'evil' && opts.showAlignment ? 'evil' : ''].filter(Boolean).join(' ');
    // 说书人端 showRole 显示真实角色；玩家端只有邪恶队友会带 roleName（直接显示队友角色），其余显示座号/状态
    const sub = opts.showRole ? (p.roleName || '')
      : (p.roleName ? p.roleName : (p.alive === false ? '死亡' : (isSelf ? '你' : '')));
    const title = [p.name, p.remark ? `备注：${p.remark}` : ''].filter(Boolean).join(' · ');
    return `<button class="${cls}" data-seat-id="${esc(p.id)}" style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%;width:${size}px;height:${size}px" title="${esc(title)}">
      <span class="rs-num">${p.seat}</span>
      <span class="rs-name">${esc(p.name)}</span>
      ${sub ? `<span class="rs-sub">${esc(sub)}</span>` : ''}
    </button>`;
  }).join('');
  return `<div class="round-table" style="min-height:${opts.minHeight || 360}px">
    <div class="round-ring"></div>
    <div class="round-center">${opts.centerLabel || '城镇广场'}</div>
    ${html}
  </div>`;
}

// 实体板子样式：四栏角色能力表
function roleSheet(roles, scriptName) {
  const groups = ['townsfolk', 'outsider', 'minion', 'demon'];
  return `<div class="sheet-title">${esc(scriptName || '本局板子')} · 全部角色能力</div>
    <div class="sheet-grid">${groups.map(t => {
      const list = roles.filter(r => r.type === t);
      return `<div class="sheet-col ${t}">
        <div class="sheet-col-head">${typeLabel(t)} <span>${list.length}</span></div>
        ${list.map(r => `<div class="sheet-role"><div class="sr-name">${esc(r.name)} <small>${esc(r.en || '')}</small></div><div class="sr-ab">${esc(r.ability)}</div>${r.functions?.length ? `<div class="sr-tags">${r.functions.slice(0,4).map(f => `<span>${esc(f)}</span>`).join('')}</div>` : ''}</div>`).join('')}
      </div>`;
    }).join('')}</div>`;
}

function bindModal() {
  const m = $('modal');
  if (!m) return;
  $('modalClose').onclick = closeModal;
  m.onclick = e => { if (e.target === m) closeModal(); };
}

// 实时推送（SSE）：服务端状态签名变化即推送当前视图；断线自动重连，页面另有轮询兜底
function connectStream(path, onView, onStatus) {
  if (typeof EventSource === 'undefined') return { close() {} };
  let es = null, closed = false;
  const open = () => {
    if (closed) return;
    try { es = new EventSource(path); } catch (e) { return; }
    es.addEventListener('update', ev => {
      try { const d = JSON.parse(ev.data); if (d && d.view) onView(d.view, d); } catch (e) {}
    });
    es.onopen = () => { if (onStatus) onStatus(true); };
    es.onerror = () => {
      if (onStatus) onStatus(false);
      if (es) { try { es.close(); } catch (e) {} es = null; }
      if (!closed) setTimeout(open, 2500);
    };
  };
  open();
  return { close() { closed = true; if (es) { try { es.close(); } catch (e) {} es = null; } } };
}

// WebSocket 实时广播：一条连接收全房间推送（服务端一发多），不受浏览器同域 6 条 HTTP 连接限制；
// 断线自动重连；收到 {type:'closed'} 说明说书人关闭了房间，调用 onClosed 后不再重连。
function connectWS(path, onView, onStatus, onClosed) {
  if (typeof WebSocket === 'undefined') return { close() {}, send() {} };
  let ws = null, closed = false, retry = null, tries = 0;
  const schedule = () => {
    if (closed) return;
    clearTimeout(retry);
    retry = setTimeout(open, Math.min(5000, 700 + tries * 600));
    tries++;
  };
  const open = () => {
    if (closed) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    try { ws = new WebSocket(`${proto}://${location.host}${path}`); } catch (e) { schedule(); return; }
    ws.onopen = () => { tries = 0; if (onStatus) onStatus(true); };
    ws.onmessage = ev => {
      let d = null;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (!d) return;
      if (d.type === 'view' && d.view) { try { onView(d.view); } catch (e) {} }
      else if (d.type === 'closed') {
        closed = true;
        try { ws.close(); } catch (e) {}
        if (onClosed) onClosed(d);
      }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (onStatus) onStatus(false);
      ws = null;
      if (!closed) schedule();
    };
  };
  open();
  return {
    close() { closed = true; clearTimeout(retry); if (ws) { try { ws.close(); } catch (e) {} ws = null; } },
    send(obj) { try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); } catch (e) {} }
  };
}

// 视图签名：视图内容没变就不重复重绘（避免轮询/重复推送造成闪烁或打断输入）
function viewSignature(view) {
  if (!view) return '';
  try { return JSON.stringify(view); } catch (e) { return ''; }
}

// 热刷新控制器（说书人端 / 玩家端 / 测试台共用）：
// - 每隔 intervalMs 自动拉一次最新数据（与 SSE 推送互补，SSE 负责即时、热刷新负责定时校准与兜底）
// - 页面切到后台暂停，回到前台 / 窗口获得焦点 / 网络恢复 / 从缓存恢复时立刻刷新一次
// - 上一轮还没结束不会并发叠加，结束后自动补一次
function startAutoRefresh(run, opts = {}) {
  const ms = Math.max(300, Number(opts.intervalMs) || 2000);
  let timer = null, stopped = false, busy = false, queued = false;
  const arm = d => { clearTimeout(timer); if (!stopped) timer = setTimeout(fire, d); };
  const fire = async () => {
    if (stopped) return;
    if (busy) { queued = true; return; }
    if (document.hidden) { arm(ms); return; }
    busy = true;
    try { await run(); } catch (e) {}
    finally { busy = false; arm(queued ? 0 : ms); queued = false; }
  };
  const kick = () => { if (stopped || document.hidden) return; if (busy) queued = true; else arm(0); };
  const onVis = () => { if (!document.hidden) kick(); };
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('focus', kick);
  window.addEventListener('online', kick);
  window.addEventListener('pageshow', kick);
  arm(ms);
  return {
    kick,
    stop() {
      stopped = true; clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', kick);
      window.removeEventListener('online', kick);
      window.removeEventListener('pageshow', kick);
    }
  };
}

// ---------------- 前端报错日志上报（写入 data/logs/error.log，方便排查页面异常） ----------------
(function () {
  if (typeof window === 'undefined' || !window.addEventListener) return;
  const sent = {};
  const report = (message, stack) => {
    try {
      const msg = String(message || '').slice(0, 300);
      const key = msg + '|' + String(location.pathname);
      const now = Date.now();
      if (sent[key] && now - sent[key] < 8000) return; // 同一个报错 8 秒内不重复刷屏
      sent[key] = now;
      const body = JSON.stringify({
        page: location.pathname + location.search, message: msg,
        stack: String(stack || '').slice(0, 1200), at: new Date().toISOString(),
        ua: (navigator.userAgent || '').slice(0, 160)
      });
      if (navigator.sendBeacon) navigator.sendBeacon('/api/client-error', new Blob([body], { type: 'application/json' }));
      else fetch('/api/client-error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
    } catch (e) {}
  };
  window.addEventListener('error', e => { if (e && (e.message || e.error)) report(e.message || String(e.error), e.error && e.error.stack); });
  window.addEventListener('unhandledrejection', e => { const r = e && e.reason; report((r && r.message) || String(r || 'unhandledrejection'), r && r.stack); });
  window.__ctReportError = report;
})();
