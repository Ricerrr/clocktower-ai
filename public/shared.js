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
  if (v.phase === 'ended') return '对局结束';
  if (v.phase === 'night') {
    const step = v.night?.stepLabel || v.night?.steps?.[v.night?.stepIndex]?.label || (v.night?.stepIndex >= (v.night?.steps?.length || 0) ? '等待进入黎明' : '准备中');
    return `第 ${v.day} 夜 · ${step}`;
  }
  return `第 ${v.day} 天 · ${({ free: '自由交流', speech: '轮流发言', nomination: '提名投票' })[v.dayState?.mode] || '白天'}`;
}

async function api(path, method = 'GET', body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || '请求失败');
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
function roundTable(players, opts = {}) {
  const n = players.length || 1;
  const radius = opts.radius || 38; // 百分比半径
  const center = 50;
  const size = opts.size || 64;
  const selected = opts.selected || '';
  const html = players.slice().sort((a, b) => a.seat - b.seat).map((p, i) => {
    const angle = (-90 + i * 360 / n) * Math.PI / 180;
    const x = center + radius * Math.cos(angle);
    const y = center + radius * Math.sin(angle);
    const cls = ['round-seat', p.alive === false ? 'dead' : '', selected === p.id ? 'selected' : '',
      opts.speakerId === p.id ? 'speaking' : '', p.alignment === 'evil' && opts.showAlignment ? 'evil' : ''].filter(Boolean).join(' ');
    const sub = opts.showRole ? (p.roleName || '') : (p.alive === false ? '死亡' : `座 ${p.seat}`);
    return `<button class="${cls}" data-seat-id="${esc(p.id)}" style="left:${x.toFixed(2)}%;top:${y.toFixed(2)}%;width:${size}px;height:${size}px" title="${esc(p.name)}">
      <span class="rs-num">${p.seat}</span>
      <span class="rs-name">${esc(p.name)}</span>
      <span class="rs-sub">${esc(sub)}</span>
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
