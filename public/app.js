'use strict';

const $ = id => document.getElementById(id);
const STRENGTHS = ['信息', '发言', '伪装', '搅局', '保护', '主动', '抗刀'];
const state = {
  scripts: [], script: null, players: [], preview: null,
  gameId: localStorage.getItem('ct_game') || '',
  stKey: localStorage.getItem('ct_stkey') || '',
  identity: localStorage.getItem('ct_identity') || '',
  view: null, isST: false, seenDawn: '', pollTimer: null,
  kb: { roles: [], scripts: [] }, aiStats: null
};

async function api(path, method = 'GET', body) {
  const r = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || '请求失败');
  return j;
}
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), 2600); }
function showModal(title, html) { $('modalTitle').textContent = title; $('modalBody').innerHTML = html; $('modal').classList.remove('hidden'); }
function closeModal() { $('modal').classList.add('hidden'); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function typeLabel(t) { return { townsfolk: '村民', outsider: '外来者', minion: '爪牙', demon: '恶魔' }[t] || t; }
function phaseLabel(v) {
  if (v.phase === 'ended') return '对局结束';
  if (v.phase === 'night') return `第 ${v.day} 夜 · ${v.night.stepLabel || '准备中'}`;
  return `第 ${v.day} 天 · ${({ free: '自由发言', speech: '轮流发言', nomination: '提名投票' })[v.dayState.mode] || '白天'}`;
}

// ---------------- 标签切换 ----------------
document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => {
  document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  btn.classList.add('active');
  $('tab-' + btn.dataset.tab).classList.add('active');
  if (btn.dataset.tab === 'room') refreshView();
}));
$('modalClose').onclick = closeModal;
$('modal').onclick = e => { if (e.target === $('modal')) closeModal(); };

// ---------------- 开局与配角 ----------------
async function loadScripts() {
  const j = await api('/api/scripts');
  state.scripts = j.scripts;
  $('scriptSelect').innerHTML = j.scripts.map(s => `<option value="${s.id}">${esc(s.name)}（${s.en} · ${s.difficulty} · ${s.minPlayers}-${s.maxPlayers}人）</option>`).join('');
  $('editScriptSelect').innerHTML = j.scripts.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
  await selectScript(j.scripts[0]?.id);
}
async function selectScript(id) {
  const j = await api('/api/scripts/' + id);
  state.script = j.script;
  $('scriptDesc').textContent = j.script.description || '';
  const n = Number($('playerCount').value);
  $('playerCount').min = j.script.minPlayers;
  $('playerCount').max = j.script.maxPlayers;
  if (n < j.script.minPlayers || n > j.script.maxPlayers) $('playerCount').value = j.script.minPlayers + 2;
  renderSetupChart();
  generatePlayers();
}
function renderSetupChart() {
  const n = Number($('playerCount').value);
  const row = state.script?.setup?.[String(n)];
  if (!row) { $('setupChart').innerHTML = '<p class="hint">该人数不在官方配置表内</p>'; return; }
  $('setupChart').innerHTML = [
    ['村民', row.townsfolk], ['外来者', row.outsider], ['爪牙', row.minion], ['恶魔', row.demon]
  ].map(([k, v]) => `<div class="chart-cell"><b>${v}</b><span>${k}</span></div>`).join('');
}
function generatePlayers() {
  const n = Math.min(Number($('playerCount').value) || 8, 15);
  const names = ['阿岚', '小满', '老K', '青禾', '子墨', '南风', '柚子', '阿哲', '白鸦', '暮色', '星野', '铃兰', '北辰', '糖霜', 'silent'];
  state.players = Array.from({ length: n }, (_, i) => ({
    id: 'P' + (i + 1), name: names[i] || `玩家${i + 1}`,
    profile: { level: i < 2 ? 'newbie' : 'veteran', strengths: [], prefersEvil: false }
  }));
  renderPlayers();
}
function appTraitSummary(p) {
  const parts = (p.profile.strengths || []).slice();
  if (p.profile.prefersEvil) parts.push('想玩邪恶');
  return parts.length ? `特点：${parts.join('·')}` : '特点：未设置';
}
function renderPlayers() {
  $('playerList').innerHTML = state.players.map((p, i) => `
    <div class="player-row">
      <div class="idx">${i + 1}</div>
      <input class="input p-name" data-i="${i}" value="${esc(p.name)}">
      <select class="input p-level" data-i="${i}">
        <option value="newbie" ${p.profile.level === 'newbie' ? 'selected' : ''}>新人</option>
        <option value="veteran" ${p.profile.level === 'veteran' ? 'selected' : ''}>老手</option>
      </select>
      <details class="trait-dd">
        <summary class="trait-summary">${esc(appTraitSummary(p))}</summary>
        <div class="trait-menu">
          <div class="trait-menu-title">个人特点（可多选）</div>
          <div class="trait-chips">
            ${STRENGTHS.map(t => `<label class="${p.profile.strengths.includes(t) ? 'on' : ''}"><input type="checkbox" data-i="${i}" data-tag="${t}" ${p.profile.strengths.includes(t) ? 'checked' : ''}>${t}</label>`).join('')}
            <label class="evil ${p.profile.prefersEvil ? 'on' : ''}"><input type="checkbox" data-i="${i}" data-evil="1" ${p.profile.prefersEvil ? 'checked' : ''}>想玩邪恶</label>
          </div>
        </div>
      </details>
      <button class="btn btn-ghost btn-sm p-del" data-i="${i}" title="移除">×</button>
    </div>`).join('');
  $('playerList').querySelectorAll('.p-name').forEach(el => el.oninput = () => state.players[+el.dataset.i].name = el.value);
  $('playerList').querySelectorAll('.p-level').forEach(el => el.onchange = () => state.players[+el.dataset.i].profile.level = el.value);
  $('playerList').querySelectorAll('.trait-chips input').forEach(el => el.onchange = () => {
    const p = state.players[+el.dataset.i];
    if (el.dataset.tag) {
      const t = el.dataset.tag;
      p.profile.strengths = el.checked
        ? (p.profile.strengths.includes(t) ? p.profile.strengths : [...p.profile.strengths, t])
        : p.profile.strengths.filter(x => x !== t);
    } else if (el.dataset.evil) p.profile.prefersEvil = el.checked;
    el.closest('label').classList.toggle('on', el.checked);
    el.closest('.trait-dd').querySelector('summary').textContent = appTraitSummary(p);
  });
  $('playerList').querySelectorAll('.p-del').forEach(el => el.onclick = () => {
    if (state.players.length <= state.script.minPlayers) return toast('人数不能低于剧本下限');
    state.players.splice(+el.dataset.i, 1); $('playerCount').value = state.players.length; renderPlayers(); renderSetupChart();
  });
}
$('playerCount').onchange = () => { renderSetupChart(); generatePlayers(); };
$('scriptSelect').onchange = e => selectScript(e.target.value);
$('genPlayers').onclick = generatePlayers;
$('addPlayer').onclick = () => {
  state.players.push({ id: 'P' + Date.now(), name: '玩家' + (state.players.length + 1), profile: { level: 'veteran', strengths: [], prefersEvil: false } });
  $('playerCount').value = state.players.length; renderPlayers(); renderSetupChart();
};
async function previewAssign() {
  const j = await api('/api/assign/preview', 'POST', { scriptId: state.script.id, players: state.players });
  state.preview = j;
  $('assignResult').classList.remove('hidden');
  const r = j.report;
  $('balanceReport').innerHTML = `
    <div class="metric"><b>${r.counts.townsfolk} / ${r.counts.outsider} / ${r.counts.minion} / ${r.counts.demon}</b><span>村民 / 外来者 / 爪牙 / 恶魔</span></div>
    <div class="metric"><b>${r.infoRoles} / ${r.protectRoles} / ${r.attackRoles} / ${r.disruptRoles}</b><span>信息 / 保护 / 进攻 / 扰乱</span></div>
    <div class="metric"><b>${r.evilCount}</b><span>邪恶阵营人数</span></div>
    <div class="metric"><b>${r.newbieSafeAssignments}/${r.newbieCount}</b><span>新人获得友好角色</span></div>
    <div class="metric"><b>${r.score}</b><span>组合与画像总分</span></div>` +
    (r.warnings?.length ? `<div class="metric" style="border-color:var(--evil);width:100%"><b style="color:var(--evil)">配牌提醒</b><span>${r.warnings.map(esc).join('；')}</span></div>` : '') +
    (r.seatingAdvice?.length ? `<div class="metric" style="border-color:var(--gold);width:100%"><b>座次建议</b><span>${r.seatingAdvice.map(esc).join('；')}</span></div>` : '');
  const chars = state.script.characters;
  $('assignTable').innerHTML = state.players.map(p => {
    const c = chars[j.assignment[p.id]];
    return `<div class="assign-cell ${c.alignment}">
      <div class="nm">${esc(p.name)} · ${p.profile.level === 'newbie' ? '新人' : '老手'}</div>
      <div class="rl">${esc(c.name)} <span style="font-size:11px;font-weight:400;color:var(--muted)">${typeLabel(c.type)}</span></div>
      <div class="ab">${esc(c.ability)}</div>
    </div>`;
  }).join('');
  toast('配角完成，已评估双方平衡');
}
$('previewAssign').onclick = () => previewAssign().catch(e => toast(e.message));
$('rerollAssign').onclick = () => previewAssign().catch(e => toast(e.message));
$('startGame').onclick = async () => {
  try {
    const j = await api('/api/games', 'POST', {
      scriptId: state.script.id, roomName: $('roomName').value || undefined,
      players: state.players, settings: { speechSeconds: Number($('speechSeconds').value) || 90 }
    });
    state.gameId = j.gameId; state.stKey = j.stKey; state.identity = 'ST'; state.isST = true;
    localStorage.setItem('ct_game', j.gameId);
    localStorage.setItem('ct_stkey', j.stKey);
    localStorage.setItem('ct_identity', 'ST');
    document.querySelector('.tab[data-tab="room"]').click();
    toast('对局已创建，请切到各玩家视角查看私有身份');
  } catch (e) { toast(e.message); }
};

// ---------------- 房间 ----------------
async function refreshView() {
  if (!state.gameId) { $('roomEmpty').classList.remove('hidden'); $('roomBody').classList.add('hidden'); return; }
  try {
    const isST = state.identity === 'ST';
    const url = isST ? `/api/games/${state.gameId}/st?key=${encodeURIComponent(state.stKey)}`
      : `/api/games/${state.gameId}/player/${encodeURIComponent(state.identity)}`;
    const j = await api(url);
    state.view = j.view; state.isST = isST;
    $('roomEmpty').classList.add('hidden'); $('roomBody').classList.remove('hidden');
    renderRoom();
  } catch (e) {
    $('roomEmpty').classList.remove('hidden'); $('roomBody').classList.add('hidden');
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }
}
function renderRoom() {
  const v = state.view;
  if (!v) return;
  const roster = v.grimoire || v.players;
  $('roomTitle').textContent = `${v.roomName} · ${v.script.name}`;
  $('roomMeta').textContent = `房间 ${v.id}　|　${phaseLabel(v)}　|　说书人密钥 ${state.stKey || '未绑定'}`;
  $('phaseBadge').textContent = phaseLabel(v);
  $('aliveCount').textContent = `存活 ${roster.filter(p => p.alive).length}/${roster.length}`;
  // 身份切换
  const sel = $('identitySelect');
  const opts = [{ id: 'ST', name: '说书人视角（魔典）' }].concat(roster.map(p => ({ id: p.id, name: `${p.seat}号 ${p.name}` })));
  sel.innerHTML = opts.map(o => `<option value="${o.id}" ${o.id === state.identity ? 'selected' : ''}>${esc(o.name)}</option>`).join('');
  // 座位
  const speakerId = !state.isST ? v.dayState?.currentSpeakerId : v.dayState?.speechOrder?.[v.dayState?.speechIndex];
  $('seatList').innerHTML = roster.slice().sort((a, b) => a.seat - b.seat).map(p => `
    <div class="seat ${p.alive ? '' : 'dead'} ${speakerId === p.id ? 'speaking' : ''}">
      <div class="num">${p.seat}</div><div>${esc(p.name)}</div>
      <div class="badge">${p.alive ? (speakerId === p.id ? '发言中' : '') : '死亡 · 幽灵票'}</div>
    </div>`).join('');
  // 公聊
  const log = $('publicLog');
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  log.innerHTML = (v.publicMessages || []).map(m => {
    const cls = m.kind || 'speech';
    return `<div class="msg ${cls}">${m.name ? `<span class="who">${m.seat}号 ${esc(m.name)}：</span>` : ''}${esc(m.text)}</div>`;
  }).join('');
  if (atBottom) log.scrollTop = log.scrollHeight;
  // 死亡播报 TTS
  const lastDawn = [...(v.publicMessages || [])].reverse().find(m => m.kind === 'dawn');
  if (lastDawn && $('ttsEnabled').checked && state.seenDawn !== lastDawn.text) {
    state.seenDawn = lastDawn.text;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(lastDawn.text); u.lang = 'zh-CN'; speechSynthesis.speak(u); } catch (e) {}
  }
  // 发言倒计时
  const timer = $('speechTimer');
  if (!state.isST && v.dayState?.mode === 'speech' && v.dayState.speechEndsAt) {
    const left = Math.max(0, Math.ceil((v.dayState.speechEndsAt - Date.now()) / 1000));
    timer.classList.remove('hidden');
    timer.textContent = v.dayState.currentSpeakerId === v.me.id ? `轮到你发言，剩余 ${left} 秒` : `当前为他人发言轮次，剩余 ${left} 秒`;
  } else timer.classList.add('hidden');
  renderActionBar();
  renderMyRole();
  renderNightAction();
  renderEvilChat();
  renderPrivateLog();
  renderSTConsole();
}
function renderActionBar() {
  const v = state.view, bar = $('actionBar');
  let html = '';
  if (v.phase === 'ended') html = `<span class="pill">${esc(v.winnerReason)}</span>`;
  else if (state.isST) {
    if (v.phase === 'night') {
      html += `<button class="btn btn-accent" id="stNextStep">执行下一夜序步骤</button>`;
      html += `<button class="btn btn-primary" id="stFinishNight">进入黎明（结束夜晚）</button>`;
    } else {
      html += `<button class="btn btn-ghost" id="stStartSpeech">开始轮流发言</button>`;
      html += `<button class="btn btn-ghost" id="stStartNom">进入提名投票</button>`;
      html += `<button class="btn btn-accent" id="stSettleVote">结算当前投票</button>`;
      html += `<button class="btn btn-primary" id="stEndDay">结束白天 → 入夜</button>`;
    }
  } else {
    const m = v.me;
    if (v.phase === 'day') {
      if (v.dayState.mode === 'speech' && v.dayState.currentSpeakerId === m.id)
        html += `<button class="btn btn-accent" id="pFinishSpeech">完成我的发言</button>`;
      if (m.publicAbility && m.publicAbility.trigger === 'day' && m.alive &&
          (m.publicAbility.action === 'gossip' || !m.status.abilityUsed)) {
        const label = { slayer:'公开使用猎手能力', gossip:'公开发表造谣者声明', juggler:'公开猜测角色' }[m.publicAbility.action] || '公开使用能力';
        html += `<button class="btn btn-danger" id="pPublic">${label}</button>`;
      }
      if (m.alive && !v.dayState.nominations.some(n => n.nominatorId === m.id))
        html += `<button class="btn btn-ghost" id="pNominate">发起提名</button>`;
      const cn = v.dayState.currentNomination;
      if (cn) {
        html += `<button class="btn btn-primary" id="pVoteYes">赞成处决 ${esc(v.players.find(p => p.id === cn.nomineeId)?.name || '')}</button>`;
        html += `<button class="btn btn-ghost" id="pVoteNo">反对</button>`;
      }
    }
  }
  bar.innerHTML = html;
  const bind = (id, fn) => { const el = $(id); if (el) el.onclick = () => fn().catch(e => toast(e.message)); };
  bind('stNextStep', () => api(`/api/games/${state.gameId}/night/advance`, 'POST', { stKey: state.stKey }).then(refreshView));
  bind('stFinishNight', () => api(`/api/games/${state.gameId}/night/finish`, 'POST', { stKey: state.stKey }).then(refreshView));
  bind('stStartSpeech', () => api(`/api/games/${state.gameId}/day/speech/start`, 'POST', { stKey: state.stKey }).then(refreshView));
  bind('stStartNom', () => api(`/api/games/${state.gameId}/day/nomination/start`, 'POST', { stKey: state.stKey }).then(refreshView));
  bind('stSettleVote', () => api(`/api/games/${state.gameId}/day/vote/settle`, 'POST', { stKey: state.stKey }).then(refreshView));
  bind('stEndDay', () => api(`/api/games/${state.gameId}/day/end`, 'POST', { stKey: state.stKey }).then(refreshView));
  bind('pFinishSpeech', () => api(`/api/games/${state.gameId}/day/speech/finish`, 'POST', { playerId: state.identity }).then(refreshView));
  bind('pVoteYes', () => api(`/api/games/${state.gameId}/day/vote`, 'POST', { playerId: state.identity, nomineeId: state.view.dayState.currentNomination.nomineeId, vote: true }).then(refreshView));
  bind('pVoteNo', () => api(`/api/games/${state.gameId}/day/vote`, 'POST', { playerId: state.identity, nomineeId: state.view.dayState.currentNomination.nomineeId, vote: false }).then(refreshView));
  bind('pNominate', openNominateModal);
  bind('pPublic', () => openPublicModal(state.view.me.publicAbility.action));
}
function renderMyRole() {
  const box = $('myRoleCard');
  if (state.isST) { box.innerHTML = '<div class="rc-name" style="font-size:15px">说书人 · 魔典视角</div><div class="hint">说书人不参与玩家聊天，不透露任何身份；密语室内容对说书人不可见。</div>'; return; }
  const m = state.view.me, r = m.role;
  const st = [m.alive ? '存活' : '死亡', m.status.abilityUsed ? '能力已用' : ''].filter(Boolean).join(' · ');
  box.innerHTML = `<div class="rc-top"><div class="rc-name">${esc(r.name)}</div><span class="rc-team ${r.alignment === 'good' ? 'team-good' : 'team-evil'}">${r.alignment === 'good' ? '善良' : '邪恶'} · ${typeLabel(r.type)}</span></div>
    <div class="rc-ability">${esc(r.ability)}</div><div class="rc-status">${st}　|　${m.seat}号 ${esc(m.name)}</div>`;
}
function renderNightAction() {
  const box = $('nightActionBox');
  const a = !state.isST && state.view.night?.awaiting;
  if (!a) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  box.innerHTML = `<h3>夜晚行动：${esc(a.label)}</h3><div class="hint">${esc(a.prompt)}</div>
    <div class="row wrap" id="nightTargets"></div><button class="btn btn-accent btn-sm" id="nightSubmit">确认行动</button>`;
  let chosen = [];
  const renderOpts = () => {
    $('nightTargets').innerHTML = a.options.map(o => `<span class="tag ${chosen.includes(o.id) ? 'on' : ''}" data-id="${o.id}">${o.seat}号 ${esc(o.name)}</span>`).join('');
    $('nightTargets').querySelectorAll('.tag').forEach(el => el.onclick = () => {
      const id = el.dataset.id;
      if (a.count === 2) chosen = chosen.includes(id) ? chosen.filter(x => x !== id) : [...chosen, id].slice(-2);
      else chosen = [id];
      renderOpts();
    });
  };
  renderOpts();
  $('nightSubmit').onclick = () => api(`/api/games/${state.gameId}/night/action`, 'POST', { playerId: state.identity, targetIds: chosen })
    .then(() => { toast('行动已提交'); refreshView(); }).catch(e => toast(e.message));
}
function renderEvilChat() {
  const box = $('evilChatBox');
  const v = state.view;
  if (state.isST || !v.evilChat) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  box.innerHTML = `<h3>邪恶阵营密语室</h3>
    <div class="hint">成员：${(v.evilMembers || []).map(m => `${m.seat}号 ${esc(m.name)}（${esc(m.roleName)}）`).join('、')}</div>
    <div class="evil-log" id="evilLog">${v.evilChat.map(m => `<div class="pmsg evil-msg"><b>${esc(m.name)}：</b>${esc(m.text)}</div>`).join('')}</div>
    <div class="row"><input id="evilInput" class="input grow" placeholder="仅邪恶队友可见…"><button id="evilSend" class="btn btn-danger btn-sm">发送</button></div>`;
  $('evilSend').onclick = () => api(`/api/games/${state.gameId}/evil-chat`, 'POST', { playerId: state.identity, text: $('evilInput').value })
    .then(() => { $('evilInput').value = ''; refreshView(); }).catch(e => toast(e.message));
}
function renderPrivateLog() {
  const msgs = state.isST ? [] : (state.view.privateMessages || []);
  $('privateLog').innerHTML = msgs.map(m => {
    const prefix = m.kind === 'ask' ? '你：' : (m.kind === 'answer' || m.kind === 'storyteller' ? '说书人：' : '');
    return `<div class="pmsg ${m.kind}">${prefix}${esc(m.text)}</div>`;
  }).join('');
  $('privateLog').scrollTop = $('privateLog').scrollHeight;
}
function renderSTConsole() {
  const box = $('stConsole');
  const aiBox = $('stAiBox');
  if (!state.isST) { box.classList.add('hidden'); aiBox.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  aiBox.classList.remove('hidden');
  $('aiStatus').textContent = state.aiStats?.llmEnabled ? '短期记忆 · 防套话 · LLM 表达层已启用' : '短期记忆 · 防套话 · 本地裁定模式';
  const v = state.view;
  const steps = (v.night.steps || []).map((s, i) => `<div class="st-step ${i < v.night.stepIndex ? 'done' : i === v.night.stepIndex ? 'now' : ''}">${i < v.night.stepIndex ? '✓' : i === v.night.stepIndex ? '▶' : '·'} ${esc(s.label)}</div>`).join('');
  const gm = v.grimoire.map(p => `<tr><td>${p.seat}</td><td>${esc(p.name)}</td><td class="${p.alignment === 'evil' ? 'ev' : 'gd'}">${esc(p.roleName)}</td><td>${p.alive ? '存活' : '死亡'}</td><td>${[p.poisoned ? '毒' : '', p.drunk ? '醉' : '', p.protected ? '护' : '', p.abilityUsed ? '已用' : ''].filter(Boolean).join('/')}</td></tr>`).join('');
  const cn = v.dayState?.currentNomination;
  let execBtn = '';
  const block = v.dayState?.onBlock;
  if (v.phase === 'day' && block && (!cn || cn.settled)) {
    execBtn = `<button class="btn btn-danger btn-sm" id="stExecute">结束提名并处决 ${esc(v.grimoire.find(p => p.id === block.nomineeId)?.name)}</button>`;
  }
  box.innerHTML = `<h3>说书人控制台 · 魔典</h3>
    ${v.phase === 'night' ? `<div class="st-steps">${steps}</div>` : ''}
    ${v.night.awaiting ? `<div class="hint" style="color:var(--gold)">等待 ${esc(v.grimoire.find(p => p.id === v.night.awaiting.playerId)?.name)} 行动：${esc(v.night.awaiting.label)}</div>` : ''}
    <div class="row">${execBtn}</div>
    <table class="grimoire-table"><thead><tr><th>座</th><th>玩家</th><th>真实角色</th><th>状态</th><th>标记</th></tr></thead><tbody>${gm}</tbody></table>`;
  const ex = $('stExecute');
  if (ex) ex.onclick = () => api(`/api/games/${state.gameId}/day/nominations/finish`, 'POST', { stKey: state.stKey })
    .then(j => toast(j.result?.executed ? `已处决 ${j.result.executed}，进入夜晚` : '今日无处决，进入夜晚')).catch(e => toast(e.message)).then(refreshView);
}
function openNominateModal() {
  const v = state.view;
  const already = new Set(v.dayState.nominations.map(n => n.nomineeId));
  const opts = v.players.filter(p => !already.has(p.id)).map(p => `<option value="${p.id}">${p.seat}号 ${esc(p.name)}${p.alive ? '' : '（死亡）'}</option>`).join('');
  showModal('发起提名', `<label class="field-label">提名目标</label><select id="nomTarget" class="input">${opts}</select>
    <label class="field-label">提名理由（可选）</label><input id="nomReason" class="input" placeholder="简短说明…">
    <div class="row"><button class="btn btn-accent" id="nomConfirm">确认提名</button></div>`);
  $('nomConfirm').onclick = () => api(`/api/games/${state.gameId}/day/nominate`, 'POST',
    { playerId: state.identity, targetId: $('nomTarget').value, reason: $('nomReason').value })
    .then(() => { closeModal(); refreshView(); }).catch(e => toast(e.message));
}
function openPublicModal(action) {
  const v = state.view;
  let body = '';
  if (action === 'slayer') {
    const opts = v.players.filter(p => p.alive && p.id !== state.identity).map(p => `<option value="${p.id}">${p.seat}号 ${esc(p.name)}</option>`).join('');
    body = `<p class="hint">每局限一次，必须向所有人公开宣布并选择一名玩家。若对方是恶魔，他立即死亡；否则无事发生。</p>
      <label class="field-label">公开宣布的目标</label><select id="pubTarget" class="input">${opts}</select>
      <label class="field-label">附带的公开宣言（可选）</label><input id="pubDecl" class="input" placeholder="例如：我赌你是恶魔！">`;
  } else if (action === 'gossip') {
    body = `<p class="hint">每个白天可公开发表一个声明。若声明正确，当晚会有一名玩家死亡；真伪由说书人裁定。</p>
      <label class="field-label">你的公开声明</label><input id="pubDecl" class="input" placeholder="例如：3号与5号中至少有一个邪恶">`;
  } else {
    body = `<p class="hint">公开猜测最多五名玩家的角色，当晚你会得知猜对的数量。</p>
      <label class="field-label">公开猜测</label><input id="pubDecl" class="input" placeholder="例如：3号占卜师、5号士兵、7号小恶魔">`;
  }
  showModal('公开触发能力', body + `<div class="row"><button class="btn btn-danger" id="pubConfirm">公开宣布</button></div>`);
  $('pubConfirm').onclick = () => api(`/api/games/${state.gameId}/day/public-ability`, 'POST',
    { playerId: state.identity, targetId: $('pubTarget')?.value, declaration: $('pubDecl')?.value })
    .then(j => { closeModal(); toast(j.result.text || '已公开'); refreshView(); }).catch(e => toast(e.message));
}

$('identitySelect').onchange = e => {
  state.identity = e.target.value; state.isST = e.target.value === 'ST';
  localStorage.setItem('ct_identity', state.identity);
  state.seenDawn = '';
  refreshView();
};
$('refreshBtn').onclick = refreshView;
$('speakBtn').onclick = () => api(`/api/games/${state.gameId}/day/speak`, 'POST', { playerId: state.identity, text: $('speakInput').value })
  .then(() => { $('speakInput').value = ''; refreshView(); }).catch(e => toast(e.message));
$('speakInput').onkeydown = e => { if (e.key === 'Enter') $('speakBtn').click(); };
$('askBtn').onclick = () => api(`/api/games/${state.gameId}/ai/ask`, 'POST', { playerId: state.identity, question: $('askInput').value })
  .then(() => { $('askInput').value = ''; refreshView(); }).catch(e => toast(e.message));
$('askInput').onkeydown = e => { if (e.key === 'Enter') $('askBtn').click(); };
$('aiAskBtn').onclick = () => aiAsk();
$('aiInput').onkeydown = e => { if (e.key === 'Enter') aiAsk(); };
async function aiAsk() {
  const q = $('aiInput').value.trim();
  if (!q) return toast('请输入问题');
  const log = $('aiLog');
  if (log.querySelector('.hint')) log.innerHTML = '';
  log.insertAdjacentHTML('beforeend', `<div class="ai-msg q">你：${esc(q)}</div>`);
  $('aiInput').value = '';
  try {
    const j = await api(`/api/games/${state.gameId}/ai/ask`, 'POST', { stKey: state.stKey, question: q });
    const badge = j.blocked ? `<span class="ai-badge">已拦截 · ${esc(j.reason)}</span>` : '';
    log.insertAdjacentHTML('beforeend', `<div class="ai-msg ${j.blocked ? 'blocked' : ''}">${badge}${esc(j.answer)}</div>`);
    $('aiMeta').textContent = `知识命中 ${j.knowledgeHits ?? 0} 条 · 短期记忆 ${j.memory?.shortTermCount ?? 0} 轮 · 累计拦截 ${state.aiStats?.stats?.blocked ?? 0} 次${j.llm ? ' · LLM 已参与' : ''}`;
    log.scrollTop = log.scrollHeight;
  } catch (e) { toast(e.message); }
}
$('joinGame').onclick = () => {
  state.gameId = $('joinGameId').value.trim(); state.identity = $('joinPlayerId').value.trim();
  state.stKey = localStorage.getItem('ct_stkey') || '';
  localStorage.setItem('ct_game', state.gameId); localStorage.setItem('ct_identity', state.identity);
  refreshView();
};

// ---------------- 剧本工坊 ----------------
$('loadScript').onclick = async () => {
  const j = await api('/api/scripts/' + $('editScriptSelect').value);
  $('scriptEditor').value = JSON.stringify(j.script, null, 2);
  $('scriptMsg').textContent = `已载入「${j.script.name}」，可修改后另存为新剧本。`;
};
$('saveScript').onclick = async () => {
  try {
    const s = await api('/api/scripts', 'POST', JSON.parse($('scriptEditor').value));
    await loadScripts();
    $('editScriptSelect').value = s.script.id;
    $('scriptMsg').textContent = `已保存剧本「${s.script.name}」，可在开局页选择使用。`;
    toast('剧本已保存');
  } catch (e) { $('scriptMsg').textContent = '保存失败：' + e.message; }
};

// ---------------- 角色知识库 ----------------
async function loadKnowledge() {
  const [k, r] = await Promise.all([api('/api/knowledge'), api('/api/knowledge/roles')]);
  state.kb.roles = r.roles;
  state.kb.scripts = k.scripts || [];
  $('kbCount').textContent = `${r.roles.length} 个角色 · ${(k.scripts || []).length} 个剧本`;
  const cur = $('kbScript').value;
  const scriptNames = (k.scripts || []).map(id => ({ id, name: state.scripts.find(x => x.id === id)?.name || id }));
  $('kbScript').innerHTML = '<option value="">全部剧本</option>' +
    scriptNames.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  $('kbScript').value = cur;
  renderKnowledge();
}
function renderKnowledge() {
  const script = $('kbScript').value, fn = $('kbFunction').value;
  const q = ($('kbSearch').value || '').trim().toLowerCase();
  const list = state.kb.roles.filter(r => {
    if (script && r.script !== script) return false;
    if (fn && !(r.functions || []).includes(fn)) return false;
    if (q) {
      const hay = [r.name, r.en, r.ability, r.notes, r.misinfoFormat, (r.functions || []).join(' '), r.setupModifier || ''].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  $('kbGrid').innerHTML = list.map(r => `
    <div class="kb-card ${r.alignment}">
      <div class="kb-name">${esc(r.name)} <span style="font-size:11px;font-weight:400;color:var(--muted)">${esc(r.en || '')}</span></div>
      <div class="kb-meta">${typeLabel(r.type)} · ${r.alignment === 'good' ? '善良' : '邪恶'} · ${esc(r.script || '')} · ${esc(r.difficulty || '')}${r.newbieSafe ? ' · 新人友好' : ''}</div>
      <div class="kb-fn">${(r.functions || []).map(f => `<span>${esc(f)}</span>`).join('')}</div>
      <div class="kb-ab">${esc(r.ability)}</div>
      ${r.notes ? `<div class="kb-extra">说书人提示：${esc(r.notes)}</div>` : ''}
      ${r.misinfoFormat && r.misinfoFormat !== '无' && r.misinfoFormat !== '不适用' ? `<div class="kb-extra">错误信息格式：${esc(r.misinfoFormat)}</div>` : ''}
      ${r.publicAbility ? `<div class="kb-extra">公开触发：${esc(typeof r.publicAbility === 'string' ? r.publicAbility : (r.publicAbility.action || r.publicAbility.trigger || ''))}</div>` : ''}
    </div>`).join('') || '<p class="hint">没有匹配的角色</p>';
}
$('kbScript').onchange = renderKnowledge;
$('kbFunction').onchange = renderKnowledge;
$('kbSearch').oninput = renderKnowledge;

// ---------------- 初始化 ----------------
(async function init() {
  try {
    await loadScripts();
    $('scriptEditor').value = JSON.stringify(state.script, null, 2);
    await loadKnowledge();
    api('/api/ai/stats').then(j => { state.aiStats = j; }).catch(() => {});
    if (state.gameId) refreshView();
    state.pollTimer = setInterval(() => { if ($('tab-room').classList.contains('active') && state.gameId) refreshView(); }, 1800);
  } catch (e) { toast('初始化失败：' + e.message); }
})();
