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
  tab: 'table', chatTo: 'public', chatSeen: {},
  hot: null, stream: null, streamOn: false, refreshing: false, viewSig: '', lastRefreshToast: 0,
  round: 0, skillSig: '', nightSig: '', sheetSig: '', seenDawn: '', roleSig: '', naExpiredSig: ''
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
  tickNightCountdown();
}
function tickNightCountdown() {
  const a = state.view?.night?.awaiting;
  const el = $('naCountdown');
  if (!a || !el) return;
  const left = Math.max(0, Math.ceil(((a.deadline || 0) - Date.now()) / 1000));
  const txt = left + 's';
  if (el.textContent !== txt) el.textContent = txt;
  if (a.deadline && Date.now() >= a.deadline) {
    const sig = a.step + '|' + (a.startedAt || a.deadline);
    if (state.naExpiredSig !== sig) {
      state.naExpiredSig = sig;
      setTimeout(() => refreshView(true), 300); // 服务端 tickGame 结算「超时默认不使用技能」并轮到下一位
    }
  }
}
setInterval(tickTimers, 250);

/* ---------------- 底部三键 / 微信式聊天 ---------------- */
function setPage(tab) {
  state.tab = tab;
  const ids = { chat: 'pageP4Chat', table: 'pageP4Table', board: 'pageP4Board' };
  Object.entries(ids).forEach(([k, id]) => $(id).classList.toggle('active', k === tab));
  document.querySelectorAll('.m-tabbar [data-ppage]').forEach(el => el.classList.toggle('active', el.dataset.ppage === tab));
  if (tab === 'chat') renderChat();
  if (tab === 'table') { renderRoundTable(); renderMyRole(); }
  if (tab === 'board') { renderBoard(); renderMyRole(); }
  updateBadges();
}
document.querySelectorAll('.m-tabbar [data-ppage]').forEach(el => { el.onclick = () => setPage(el.dataset.ppage); });

function cleanWhisperText(m) {
  if (m.raw) return m.raw;
  return String(m.text || '').replace(/^(?:你 → .*?：|.*? → 你：)/, '');
}
// 微信式左侧会话列表：公聊、每位玩家（私聊）、说书人、（邪恶玩家）邪恶阵营群聊
function chatSessions() {
  const view = state.view; if (!view || !view.me) return [];
  const list = [];
  const pub = view.publicMessages || [];
  const lastPub = pub[pub.length - 1];
  list.push({ key: 'public', name: '公聊', sub: '所有人可见', avatar: '群',
    preview: lastPub ? (lastPub.name ? `${lastPub.name}：` : '') + String(lastPub.text || '').slice(0, 30) : '还没有人说话',
    count: pub.length, cls: '' });
  const others = (view.players || []).filter(p => p.id !== state.playerId).slice().sort((a, b) => a.seat - b.seat);
  for (const p of others) {
    const msgs = (view.whispers || []).filter(m => m.from === p.id || m.to === p.id);
    const last = msgs[msgs.length - 1];
    list.push({ key: 'p:' + p.id, peerId: p.id, name: `${p.seat}号 ${p.name}`, sub: '私聊',
      avatar: String(p.seat), preview: last ? cleanWhisperText(last).slice(0, 30) : '点击私聊',
      count: msgs.length, cls: p.alive === false ? 'dead' : '' });
  }
  const stMsgs = view.storyMessages || [];
  const lastSt = stMsgs[stMsgs.length - 1];
  list.push({ key: 'st', name: '说书人', sub: '提问 / 私信', avatar: '书',
    preview: lastSt ? String(lastSt.text || '').slice(0, 30) : '点击问说书人',
    count: stMsgs.length + (view.pendingAsk ? 1 : 0), cls: 'st' });
  if (view.evilMembers || (!view.auto && view.me.status?.isEvil)) {
    const ev = view.evilChat || [];
    const lastEv = ev[ev.length - 1];
    list.push({ key: 'evil', name: '邪恶阵营', sub: '群聊 · 仅邪恶', avatar: '恶',
      preview: lastEv ? `${lastEv.name}：${String(lastEv.text || '').slice(0, 24)}` : '邪恶阵营群聊',
      count: ev.length, cls: 'evil' });
  }
  return list;
}
function selectChatSession(key) {
  state.chatTo = key;
  const s = chatSessions().find(x => x.key === key);
  if (s) state.chatSeen[key] = s.count;
  renderChat();
  const inp = $('chatInput'); if (inp) setTimeout(() => inp.focus(), 0);
}
function renderChat() {
  const view = state.view;
  if (!view || !view.me) return;
  const sessions = chatSessions();
  if (!sessions.some(s => s.key === state.chatTo)) state.chatTo = 'public';
  // 首次看到某个会话时先记基线，避免一开局就全是未读红点
  for (const s of sessions) if (state.chatSeen[s.key] === undefined) state.chatSeen[s.key] = s.count;
  if (state.tab === 'chat') state.chatSeen[state.chatTo] = sessions.find(s => s.key === state.chatTo).count;

  const listBox = $('chatSessions');
  if (listBox) {
    const listSig = JSON.stringify(sessions.map(s => [s.key, s.name, s.avatar, s.preview, s.cls, s.count,
      state.chatTo === s.key ? 1 : 0, state.tab === 'chat' && state.chatTo === s.key ? 0 : Math.max(0, s.count - state.chatSeen[s.key])]));
    if (listBox.dataset.sig !== listSig) {
      listBox.dataset.sig = listSig;
      listBox.innerHTML = sessions.map(s => {
        const unread = state.tab === 'chat' && state.chatTo === s.key ? 0 : Math.max(0, s.count - state.chatSeen[s.key]);
        return `<button class="wx-sess ${s.cls} ${state.chatTo === s.key ? 'active' : ''}" data-key="${esc(s.key)}">
          <span class="wx-avatar ${s.cls}">${esc(s.avatar)}</span>
          <span class="wx-sinfo"><b>${esc(s.name)}</b><small>${esc(s.preview || '')}</small></span>
          ${unread ? `<i class="wx-unread">${unread > 99 ? '99+' : unread}</i>` : ''}
        </button>`;
      }).join('');
      listBox.querySelectorAll('.wx-sess').forEach(el => { el.onclick = () => selectChatSession(el.dataset.key); });
    }
  }
  const cur = sessions.find(s => s.key === state.chatTo);
  const peer = cur && cur.peerId ? (view.players || []).find(p => p.id === cur.peerId) : null;
  setTextIfChanged('chatPeerTitle', cur ? cur.name : '公聊');
  let sub = cur ? cur.sub : '';
  if ($('talkChat')) $('talkChat').hidden=cur?.key==='st';
  if (cur && cur.key === 'st') sub = '与说书人对话（规则 / 自己的状态 / 能力裁定）';
  if (cur && cur.key === 'evil') sub = '仅邪恶阵营队友可见';
  if (peer) sub = `${peer.alive === false ? '已死亡 · ' : ''}只有你们两人能看到`;
  setTextIfChanged('chatPeerSub', sub);
  // 私聊对象可发起提名（点圆桌头像直接私聊后，无需再回圆桌页）
  const nomBtn = $('chatPeerNom');
  if (nomBtn) {
    const canNom = !!peer && view.me?.alive && view.phase === 'day' && view.dayState?.mode === 'nomination' && !view.dayState.currentNomination;
    nomBtn.classList.toggle('hidden', !canNom);
    nomBtn.onclick = () => {
      if (!peer) return;
      api(`/api/games/${state.gameId}/day/nominate`, 'POST', { ...auth(), targetId: peer.id })
        .then(() => { toast('提名已提交'); return refreshView(); }).catch(e => toast(e.message));
    };
  }
  const inp = $('chatInput');
  if (inp) {
    const ph = cur?.key === 'public' ? '对所有人说话…' : cur?.key === 'st' ? '问规则 / 自己的状态 / 能力裁定…'
      : cur?.key === 'evil' ? '在邪恶阵营群聊里说话…' : '只给这位玩家看…';
    if (inp.placeholder !== ph) inp.placeholder = ph;
  }
  renderChatThread(view, cur);
  const rh = $('reviewHint');
  if (rh) {
    const show = cur?.key === 'st';
    rh.classList.toggle('hidden', !show);
    if (show) renderReviewHint();
  }
  const em = $('evilMembers');
  if (em) {
    const show = cur?.key === 'evil' && view.evilMembers;
    em.classList.toggle('hidden', !show);
    if (show) {
      const others = (view.evilMembers || []).filter(m => m.id !== state.playerId);
      const txt = '邪恶队友：' + (others.length
        ? others.map(m => `${m.seat}号 ${m.name}（${m.roleName}）${m.alive === false ? '已死亡' : ''}`).join('、')
        : '无（你是唯一的邪恶）');
      if (em.textContent !== txt) em.textContent = txt;
    }
  }
  updateBadges();
}
function setTextIfChanged(id, text) { const el = $(id); if (el && el.textContent !== text) el.textContent = text; }
function renderChatThread(view, cur) {
  const box = $('chatLog'); if (!box || !cur) return;
  let html = '', sig = '';
  if (cur.key === 'public') {
    const msgs = view.publicMessages || [];
    sig = 'pub|' + msgs.length + '|' + (msgs[msgs.length - 1]?.at || '');
    html = msgs.map(m => {
      if (!m.playerId) return `<div class="bubble sys">${esc(m.text)}</div>`;
      const mine = m.playerId === state.playerId;
      const t = m.at ? `<span class="bubble-time">${fmtTime(m.at)}</span>` : '';
      return `<div class="bubble ${mine ? 'me' : 'them'} pub-b"><b>${mine ? '你' : `${m.seat ? m.seat + '号 ' : ''}${esc(m.name || '玩家')}`}</b>${voiceMessage(m,m.text)}${t}</div>`;
    }).join('') || '<div class="hint">还没有人说话。</div>';
  } else if (cur.key === 'st') {
    const msgs = view.storyMessages || [];
    sig = 'st|' + msgs.length + '|' + (msgs[msgs.length - 1]?.at || '') + '|' + (view.pendingAsk ? 1 : 0);
    html = msgs.map(m => {
      const t = m.at ? `<span class="bubble-time">${fmtTime(m.at)}</span>` : '';
      if (m.kind === 'ask') return `<div class="bubble me"><b>你</b>${esc(m.text)}${t}</div>`;
      if (m.kind === 'answer' || m.kind === 'storyteller') return `<div class="bubble them st-b"><b>说书人</b>${esc(m.text)}${t}</div>`;
      if (m.kind === 'info') return `<div class="bubble them skill"><b>${m.skill ? '技能结算' : '说书人'}</b>${esc(m.text)}${t}</div>`;
      if (m.kind === 'system') return `<div class="bubble sys">${esc(m.text)}</div>`;
      return `<div class="bubble them info"><b>说书人私信</b>${esc(m.text)}${t}</div>`;
    }).join('') + (view.pendingAsk ? '<div class="bubble sys pending-b">已送达，等待说书人回复…</div>' : '')
      || '<div class="hint">还没有对话，向说书人提问试试（规则 / 自己的状态 / 角色技能）。</div>';
  } else if (cur.key === 'evil') {
    const msgs = view.evilChat || [];
    sig = 'ev|' + msgs.length + '|' + (msgs[msgs.length - 1]?.at || '');
    html = msgs.length ? msgs.map(m => `<div class="evil-msg ${m.playerId === state.playerId ? 'me' : 'them'}"><b>${esc(m.name)}${m.at ? ` · ${fmtTime(m.at)}` : ''}</b>${voiceMessage(m,m.text)}</div>`).join('')
      : '<div class="hint" style="margin:auto">邪恶阵营群聊已开启，队友之间可以在这里讨论。</div>';
  } else {
    const pid = cur.key.slice(2);
    const msgs = (view.whispers || []).filter(m => m.from === pid || m.to === pid);
    sig = 'p|' + pid + '|' + msgs.length + '|' + (msgs[msgs.length - 1]?.at || '');
    html = msgs.map(m => `<div class="bubble ${m.from === state.playerId ? 'me' : 'them'}"><b>${m.from === state.playerId ? '你' : `${m.fromName || '对方'}`}</b>${voiceMessage(m,cleanWhisperText(m))}${m.at ? `<span class="bubble-time">${fmtTime(m.at)}</span>` : ''}</div>`).join('')
      || '<div class="hint">你们还没有私聊，直接发消息开始吧。</div>';
  }
  fillLog(box, html, sig);
}
function updateBadges() {
  const view = state.view; if (!view) return;
  const sessions = chatSessions(); let total = 0;
  for (const s of sessions) {
    if (state.tab === 'chat' && s.key === state.chatTo) continue;
    const seen = state.chatSeen[s.key];
    if (seen === undefined) continue;
    total += Math.max(0, s.count - seen);
  }
  const b = $('pChatBadge'); if (!b) return;
  b.textContent = total > 99 ? '99+' : String(total);
  b.classList.toggle('hidden', !total || state.tab === 'chat');
}

/* ---------------- 等待开局界面（只有圆桌 + 看板子） ---------------- */
function renderWaiting() {
  const view = state.view;
  if (!view || view.phase !== 'waiting') return;
  const ws = view.waiting || {};
  const ready=view.auto?.readyIds;
  const button=$('readyBtn');
  button.classList.toggle('hidden',!ready);
  if(ready){
    const mine=ready.includes(state.playerId);
    button.disabled=view.auto.bot;
    button.textContent=view.auto.bot?'机器人已准备':mine?'已准备 · 取消准备':'准备';
    button.onclick=async()=>{
      button.disabled=true;
      try{await api('/api/games/'+view.id+'/ready','POST',{...auth(),ready:!mine});await refreshView()}
      catch(e){toast(e.message)}
      finally{button.disabled=!!view.auto.bot}
    };
  }
  const cap = view.auto?.humans || ws.capacity || view.script.maxPlayers || '?';
  const autoWait = view.auto && view.phase==='waiting';
  const humansNow = view.auto?.humansNow ?? (view.players||[]).filter(p=>!p.isBot).length;
  const leftSec = autoWait && view.auto.until ? Math.max(0, Math.ceil((view.auto.until - Date.now())/1000)) : 0;
  $('waitRoomTitle').textContent = view.auto ? view.roomName : `${view.script.name} · ${view.roomName && view.roomName !== view.script.name ? view.roomName : '准备中'}`;
  $('waitRoomSub').textContent = `房间号 ${view.id} · 等待开始`;
  $('waitJoined').textContent = autoWait ? `${humansNow}/${view.auto.humans} 名真人 · 补位 ${view.auto.seats-humansNow} 人` : `${view.players.length}/${cap} 已加入`;
  $('waitingTitle').textContent = ready ? (ready.length===cap?'全员就绪，正在配板…':'纯 AI 主持 · 已准备 '+ready.length+'/'+cap)
    : autoWait ? `等待真人到齐（${humansNow}/${view.auto.humans}）· 补位 ${view.auto.seats-humansNow} 人`+(leftSec?` · ${leftSec} 秒后 AI 补位开局`:'')
    : view.auto ? `真人到齐自动开始 · 补位 ${view.auto.seats-cap} 人` : `等待说书人开始（${view.players.length}/${cap}）`;
  $('waitingSub').textContent = ready ? ('满座且全员准备后自动开局 · 你是 '+view.me.seat+' 号。'+view.players.filter(p=>!ready.includes(p.id)).map(p=>p.seat+'号未准备').join('、'))
    : autoWait ? `把房间号 ${view.id} 发给朋友即可入座 · 你已入座 ${view.me.seat} 号位 · 说书人由 AI 托管`
    : `你已入座 ${view.me.seat} 号位 · 本板 ${view.script.name}（${ws.minPlayers || view.script.minPlayers}-${ws.maxPlayers || view.script.maxPlayers} 人）`;
  const box = $('waitRoundTable');
  const rSig = JSON.stringify(['w', view.id, view.players.map(p => [p.id, p.name, p.seat])]);
  if (box.dataset.sig !== rSig) {
    box.outerHTML = roundTable(view.players, { selfId: state.playerId, size: 54, minHeight: 320, selected: state.playerId, centerLabel: '等待开始' })
      .replace('<div class="round-table"', `<div id="waitRoundTable" class="round-table" data-sig="${esc(rSig)}"`);
    $('waitRoundTable').querySelectorAll('.round-seat').forEach(el => {
      const p = (view.players || []).find(x => x.id === el.dataset.seatId);
      el.onclick = (ev) => {
        if (!p) return;
        if (ev && ev.target && ev.target.closest && ev.target.closest('.rs-name'))
          return toast(`${p.seat}号 ${p.name}${p.id === state.playerId ? '（你）' : ''}`);
        chatWithPlayer(p.id);
      };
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
  const mates = evil ? (view.evilMembers || []).filter(m => m.id !== me.id) : [];
  const sig = JSON.stringify([me.role.id, me.role.name, me.role.en, me.role.ability, me.role.type, me.seat, me.name, me.alive, evil,
    me.statusList || [], evil ? view.evilMembers || [] : []]);
  if (state.roleSig === sig) return;
  state.roleSig = sig;
  const pills = (me.statusList || []).map(s => `<span class="status-pill ${s.key === 'dead' ? 'dead' : s.key === 'master' ? 'bad' : ''}">${esc(s.label)}</span>`).join('');
  const team = evil ? '邪恶阵营' : '善良阵营';
  const compact = $('myRoleCompact');
  compact.className = 'my-role-panel' + (evil ? ' evil' : '');
  compact.innerHTML = `<details class="identity-details" ${compact.querySelector('details')?.open?'open':''}><summary class="rp-top">
      <div class="rp-main">
        <div class="rp-name">${esc(me.role.name)} <small>${esc(me.role.en || '')}</small></div>
        <div class="rp-meta">${me.seat}号 ${esc(me.name)} · ${me.alive ? '存活' : '死亡'}</div>
      </div>
      <span class="pill ${evil ? 'evil' : 'good'}">${team} · ${typeLabel(me.role.type)}</span>
    </summary>
    <div class="rp-ab"><b>角色能力</b>${esc(me.role.ability)}</div>
    <div class="rp-team"><b>你的阵容</b>
      ${evil
        ? (mates.length
          ? mates.map(m => `<span class="rp-mate">${m.seat}号 ${esc(m.name)} · <b>${esc(m.roleName)}</b>${m.alive === false ? '（已死亡）' : ''}</span>`).join('')
          : '<span class="rp-mate">本局没有其他邪恶队友</span>')
        : '<span class="rp-mate">善良阵营 · 找出邪恶并投票处决</span>'}
    </div>
    <div class="rp-foot">
      <div class="status-pills">${pills || '<span class="status-pill">存活</span>'}</div>
      <button class="rp-go" id="rpGoBoard">板子全部角色 ›</button>
    </div></details>`;
  const go = $('rpGoBoard'); if (go) go.onclick = () => setPage('board');
  $('myRoleFull').innerHTML = `<div class="my-role ${evil ? 'evil' : ''}">
    <div class="mr-top">
      <div class="mr-name">${esc(me.role.name)} <small style="font-size:12px;color:var(--muted);font-weight:400">${esc(me.role.en || '')}</small></div>
      <span class="pill ${evil ? 'evil' : 'good'}">${team} · ${typeLabel(me.role.type)}</span>
    </div>
    <div class="mr-ab">${esc(me.role.ability)}</div>
    <div class="mr-status">${me.seat}号 ${esc(me.name)}${evil && mates.length ? ' · 队友：' + mates.map(m => `${m.seat}号 ${esc(m.name)}（${esc(m.roleName)}）`).join('、') : ''}</div>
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
  // 圆桌上直接显示角色：自己的角色显示在自己名字下面；邪恶阵营还会显示每位邪恶队友的真实角色
  const evilRoles = {};
  (view.evilMembers || []).forEach(m => { if (m.id !== state.playerId) evilRoles[m.id] = m.roleName; });
  const selfRole = view.me?.role?.name || '';
  const tablePlayers = (view.players || []).map(p => {
    const rn = p.id === state.playerId ? selfRole : (evilRoles[p.id] || '');
    return rn ? { ...p, roleName: rn } : p;
  });
  const sig = JSON.stringify(['g', view.phase, view.day, view.round, speakerId,
    tablePlayers.map(p => [p.id, p.name, p.seat, p.alive, p.speaking, p.roleName || ''])]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.outerHTML = roundTable(tablePlayers, { selfId: state.playerId, size: 54, minHeight: 320,
    selected: state.playerId, speakerId, centerLabel: '第 '+view.day+(view.phase==='night'?' 夜':view.winner?' 天 · 终局':' 天') })
    .replace('<div class="round-table"', `<div id="roundTable" class="round-table" data-sig="${esc(sig)}"`);
  $('roundTable').querySelectorAll('.round-seat').forEach(el => {
    el.onclick = (ev) => {
      const id = el.dataset.seatId;
      if (id === state.playerId) return toast('这是你的座位');
      // 点头像（座位号圆圈）→ 直接私聊；点名字 → 打开详情（提名等操作）
      if (ev && ev.target && ev.target.closest && ev.target.closest('.rs-name')) return openPlayerModal(id);
      chatWithPlayer(id);
    };
  });
}
/* 点圆桌头像 → 直接进入与该玩家的私聊会话 */
function chatWithPlayer(id) {
  const view = state.view;
  const p = (view?.players || []).find(x => x.id === id);
  if (!p) return;
  if (view.phase === 'waiting') return toast('开局后即可私聊');
  setPage('chat');
  selectChatSession('p:' + p.id);
}
function openPlayerModal(id) {
  const view = state.view, p = (view.players || []).find(x => x.id === id);
  if (!p) return;
  const nomMode = view.me.alive && view.phase === 'day' && view.dayState?.mode === 'nomination'&&!view.dayState.currentNomination;
  showModal(`${p.seat}号 ${esc(p.name)}`, `
    <p class="hint">${p.alive ? '存活玩家' : '已死亡，仍可发言与投幽灵票'}${p.speaking ? ' · 正在发言' : ''}</p>
    <div class="row">
      <button class="btn btn-primary btn-sm" id="dmBtn">直接私聊他</button>
      ${nomMode ? `<button class="btn btn-ghost btn-sm" id="nomBtn">发起提名</button>` : ''}
    </div>
    <label class="field-label">或直接发一条私聊</label>
    <input id="quickMsg" class="input" placeholder="发给他…">
    <div class="row"><button class="btn btn-accent btn-sm" id="privateSend">发送私聊</button></div>`);
  $('dmBtn').onclick = () => {
    closeModal();
    setPage('chat');
    selectChatSession('p:' + p.id);
  };
  $('privateSend').onclick = () => sendChat($('quickMsg').value, p.id).then(() => closeModal()).catch(e => toast(e.message));
  if ($('nomBtn')) $('nomBtn').onclick = () => api(`/api/games/${state.gameId}/day/nominate`, 'POST', { ...auth(), targetId: p.id })
    .then(() => { closeModal(); toast('提名已提交'); return refreshView(); }).catch(e => toast(e.message));
}
function renderDawnTTS(msgs) {
  const lastDawn = [...msgs].reverse().find(m => m.kind === 'dawn');
  if (lastDawn && state.seenDawn !== lastDawn.text) {
    state.seenDawn = lastDawn.text;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(lastDawn.text); u.lang = 'zh-CN'; speechSynthesis.speak(u); } catch (e) {}
  }
}
function renderNightAction() {
  const a = state.view.night?.awaiting, box = $('nightActionBox');
  if (!a) { box.classList.add('hidden'); box.innerHTML = ''; state.nightSig = ''; state.naExpiredSig = ''; return; }
  const stage = a.stage || 'confirm';
  const sig = [a.playerId, a.label, stage, a.prompt || '', a.count || 1, a.deadline || 0, a.startedAt || 0,
    (a.options || []).map(o => o.id).join(',')].join('|');
  if (state.nightSig === sig && !box.classList.contains('hidden')) return;
  state.nightSig = sig;
  box.classList.remove('hidden');
  const left = Math.max(0, Math.ceil(((a.deadline || 0) - Date.now()) / 1000));
  if (stage === 'confirm') {
    box.innerHTML = `<h3>是否使用技能：${esc(a.label)}</h3>
      <div class="hint" style="margin:2px 0">${esc(a.prompt || '')}</div>
      <div class="na-deadline">请在 <b id="naCountdown">${left}s</b> 内选择；超时默认不使用技能</div>
      <div class="row na-confirm-row">
        <button class="btn btn-accent" id="nightUseYes">是，使用技能</button>
        <button class="btn btn-ghost" id="nightSkip">否，不使用技能</button>
      </div>`;
    $('nightUseYes').onclick = () => api(`/api/games/${state.gameId}/night/action`, 'POST', { ...auth(), use: true })
      .then(() => { toast('请选择目标'); state.nightSig = ''; return refreshView(); }).catch(e => toast(e.message));
    $('nightSkip').onclick = () => api(`/api/games/${state.gameId}/night/action`, 'POST', { ...auth(), skip: true })
      .then(() => { toast('已选择不使用技能'); state.nightSig = ''; return refreshView(); }).catch(e => toast(e.message));
    return;
  }
  const count = a.count || 1;
  box.innerHTML = `<h3>选择目标：${esc(a.label)}</h3>
    <div class="hint" style="margin:2px 0">${esc(a.prompt || '')}</div>
    <div class="na-deadline">请在 <b id="naCountdown">${left}s</b> 内选择，超时默认不使用技能</div>
    <div class="na-opts" id="nightTargets"></div>
    <div class="row">
      <button class="btn btn-accent btn-sm" id="nightSubmit">确认行动</button>
      <button class="btn btn-ghost btn-sm" id="nightSkip">不使用技能（放弃）</button>
    </div>`;
  let chosen = [];
  const renderOpts = () => {
    $('nightTargets').innerHTML = (a.options || []).map(o => `<span class="na-opt ${chosen.includes(o.id) ? 'on' : ''}" data-id="${esc(o.id)}">${o.seat}号 ${esc(o.name)}</span>`).join('');
    $('nightTargets').querySelectorAll('.na-opt').forEach(el => {
      el.onclick = () => {
        const id = el.dataset.id;
        chosen = count === 2 ? (chosen.includes(id) ? chosen.filter(x => x !== id) : [...chosen, id].slice(-2)) : [id];
        renderOpts();
      };
    });
  };
  renderOpts();
  $('nightSubmit').onclick = () => api(`/api/games/${state.gameId}/night/action`, 'POST', { ...auth(), targetIds: chosen })
    .then(() => { toast('行动已提交'); state.nightSig = ''; return refreshView(); }).catch(e => toast(e.message));
  $('nightSkip').onclick = () => api(`/api/games/${state.gameId}/night/action`, 'POST', { ...auth(), skip: true })
    .then(() => { toast('已放弃本次技能'); state.nightSig = ''; return refreshView(); }).catch(e => toast(e.message));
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
      sub: `从 1 号位顺时针 · 每人 ${sec} 秒`,
      endsAt: ds.speechEndsAt, total: sec * 1000, cls: mine ? 'mine' : ''
    });
  } else if (view.phase === 'day' && ds.mode === 'free' && ds.freeEndsAt) {
    const sec = ds.freeSpeechSeconds || 120;
    el.innerHTML = timerHTML({ title: '自由发言', sub: '时间到后自动进入提名阶段', endsAt: ds.freeEndsAt, total: sec * 1000, cls: 'free' });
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
    m.id,m.slayerDeclared, m.alive, m.ghostVote, m.status?.abilityUsed, m.publicAbility?.action || '', m.publicAbility?.trigger || '']);
  if (bar.dataset.sig === actSig) return;
  bar.dataset.sig = actSig;
  if (view.phase === 'ended') {
    bar.innerHTML = `<div class="vote-card" style="border-color:var(--gold);background:rgba(217,177,106,.08)">
      <div class="vote-title" style="color:var(--gold)">${view.winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利'}</div>
      <div style="font-size:12px;color:var(--muted)">${esc(view.winnerReason || '')}</div>
      <div class="vote-note">${view.auto?'本局已结束。退出房间后可创建新的自动主持局。':'等待说书人开启下一局。'}</div></div>`;
    return;
  }
  if (view.phase !== 'day') { bar.innerHTML = ''; return; }
  let html = '';
  if (ds.mode === 'speech' && ds.currentSpeakerId === m.id) {
    html += `<button class="btn btn-accent" id="finishSpeech">结束发言</button>`;
  }
  if(view.script.id==='trouble_brewing'&&m.alive){
    html+=`<div class="player-actions"><button class="btn btn-danger btn-sm" id="pubAbility">公开宣告 · 身份与技能</button></div>`;
  }else if (m.publicAbility && m.publicAbility.trigger === 'day' && m.alive &&
      (m.publicAbility.action === 'gossip' || !m.status.abilityUsed)) {
    html += `<div class="player-actions"><button class="btn btn-danger btn-sm" id="pubAbility">公开使用：${esc(m.publicAbility.action || '能力')}</button></div>`;
  }
  if (cn) {
    const nom = (view.players || []).find(p => p.id === cn.nominatorId);
    const tgt = (view.players || []).find(p => p.id === cn.nomineeId);
    if (!view.auto && cn.nominatorId === m.id) {
      html += `<div class="vote-card"><div class="vote-title">你提名了 ${tgt ? tgt.seat + '号 ' + esc(tgt.name) : ''}</div>
        <div class="vote-note">提名者默认投赞成票且不能更改；等待其他人投票与说书人结算。</div></div>`;
    } else if (m.alive || m.ghostVote) {
      const voted = (cn.votedIds || []).includes(m.id);
      html += `<div class="vote-card">
        <div class="vote-title">${nom ? nom.seat + '号 ' + esc(nom.name) : '有人'} 提名了 ${tgt ? tgt.seat + '号 ' + esc(tgt.name) : ''}</div>
        <div class="vote-bar">
          <button class="btn btn-primary" id="voteYes" ${view.auto&&voted?"disabled":""}>赞成处决</button>
          <button class="btn btn-ghost" id="voteNo" ${view.auto&&voted?"disabled":""}>不投票</button>
        </div>
        <div class="vote-note">${!m.alive ? '你已死亡：投赞成票会消耗你唯一一次幽灵票。' : '存活人数一半（向上取整）且为最高票才进入待定区。'}${voted ? (view.auto?' 本轮已提交，无法更改。':' 你已投过票，可在此重新选择。') : ''}</div>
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
  if(state.view.script.id==='trouble_brewing')return declareRole();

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
  $('screenGame').dataset.phase=view.phase;
  renderMyRole(); renderSkillCard(); renderRoundTable();
  const feed=$('townFeed');
  const entries=(view.publicMessages||[]).slice(-5);
  const stamp=JSON.stringify(entries);
  if(feed.dataset.stamp!==stamp){
    feed.dataset.stamp=stamp;
    feed.innerHTML=entries.map(m=>`<div><strong>${m.playerId?esc(m.name||'玩家'):'钟楼'}</strong>${voiceMessage(m,m.text)}</div>`).join('');
    feed.scrollTop=feed.scrollHeight;
  }
  renderChat(); renderDawnTTS(view.publicMessages || []);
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
    if (m.skillAsk) notify('说书人提问', String(m.text || '').replace(/^【[^】]*】\s*/, '').slice(0, 54), 'good');
    else if (m.skillSkip) notify('技能未使用', String(m.text || '').replace(/^【[^】]*】\s*/, '').slice(0, 44));
    else if (['answer', 'storyteller', 'info'].includes(m.kind)) notify('说书人给你发私信', String(m.text).slice(0, 44));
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
    notify('轮到你发言', `${ds.speechSeconds || 120} 秒，按顺时针依次发言`, 'good');
  }
  // 新提名
  if (ds.currentNomination && !pds.currentNomination && ds.currentNomination.nominatorId !== state.playerId) {
    if (view.me.alive || view.me.ghostVote) notify('有人提名', `${nameOf(view, ds.currentNomination.nominatorId)} 提名了 ${nameOf(view, ds.currentNomination.nomineeId)}，请投票`);
  }
  // 夜晚行动倒计时提示（说书人已自动私信提问，等待选择；超时视为不使用技能）
  const aw = view.night?.awaiting, paw = prev.night?.awaiting;
  if (aw && (!paw || paw.playerId !== aw.playerId || paw.step !== aw.step)) {
    notify('轮到你使用技能', `${aw.label || '请选择目标'}：${aw.prompt || ''}（${aw.seconds || 20} 秒内选择，超时默认不用）`);
  }
  // 结束
  if (view.phase === 'ended' && prev.phase !== 'ended') {
    notify(view.winner === 'good' ? '善良阵营胜利' : '邪恶阵营胜利', view.winnerReason || '', 'good');
  }
}

/* ---------------- 视图应用与实时连接 ---------------- */
function resetLocalCaches() {
  state.seenDawn = ''; state.skillSig = ''; state.nightSig = ''; state.sheetSig = ''; state.roleSig = ''; state.naExpiredSig = '';
  state.chatSeen = {}; state.chatTo = 'public';
  const log = $('chatLog'); if (log) log.dataset.sig = '';
  const cl = $('chatSessions'); if (cl) cl.dataset.sig = '';
  const rt = $('roundTable'); if (rt) rt.dataset.sig = '';
  const wa = $('waitRoundTable'); if (wa) wa.dataset.sig = '';
}
function applyView(view) {
  if (!view) return;
  state.viewSig = viewSignature(view);
  const prev = state.view && view && state.view.id === view.id ? state.view : null;
  const prevRound = state.round;
  state.view = view; clockStatus();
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
  startPolling(); // 轮询只做兜底校准（4 秒一次），实时更新走 WebSocket 广播
  if (state.stream || !state.gameId || !state.playerId) return;
  state.stream = connectWS(
    `/ws?role=player&game=${encodeURIComponent(state.gameId)}&playerId=${encodeURIComponent(state.playerId)}&token=${encodeURIComponent(state.token || '')}`,
    view => { state.streamOn = true; setLive(true); applyViewIfChanged(view); },
    ok => {
      state.streamOn = !!ok; setLive(!!ok);
      if (ok && state.hot) state.hot.kick();
    },
    () => onRoomClosed('说书人已关闭了房间')
  );
}
function closeStream() {
  stopPolling();
  if (state.stream) { state.stream.close(); state.stream = null; }
  state.streamOn = false; setLive(false);
}
function startPolling() {
  if (state.hot) return;
  state.hot = startAutoRefresh(() => refreshView(true), { intervalMs: 4000 });
}
// 说书人一键关闭房间后：停止所有连接并回到加入页提示
function onRoomClosed(msg) {
  closeStream();
  state.view = null; state.viewSig = '';
  if (!EMBED && !SOLO) {
    try { localStorage.removeItem('ct_player_room'); localStorage.removeItem('ct_player_id'); localStorage.removeItem('ct_player_token'); } catch (e) {}
  }
  showScreen('join');
  const roomEl = $('inRoom'); if (roomEl) roomEl.value = '';
  const pinEl = $('inPin'); if (pinEl) pinEl.value = '';
  showModal('房间已关闭', `<p class="hint">${esc(msg || '说书人已关闭了本房间')}，房间号与加入链接都已失效。请向说书人索取新的房间号或加入链接。</p>`);
  toast(msg || '房间已关闭');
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
    if (e.code === 'ROOM_CLOSED') { onRoomClosed(e.message || '房间已关闭'); }
    else if (e.code === 'PLAYER_AUTH' || e.code === 'FORBIDDEN') kickToLogin('登录已失效（可能已在其他设备登录）：请用名字+座位密码重新登录');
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
  const shot=msg.match(/^(?:我是|我声明我是|我宣称)?(?:猎人|猎手)[，,、：:\s]*(?:使用技能|发动技能|开枪|射击|射|打|选择|带走|杀|枪|向|对)\s*(\d{1,2})\s*号?(?:玩家)?(?:开枪|使用技能)?[！!。]?$/);
  if(targetId==='all'&&shot&&state.view.script.id==='trouble_brewing'){
    const t=state.view.players.find(p=>p.seat===Number(shot[1]));
    if(!t)throw Error('没有该座位');
    if(state.view.phase!=='day'||!state.view.me.alive)throw Error('只有存活玩家能在白天公开使用能力');
    return declareRole(t.id);
  }
  await api(`/api/games/${state.gameId}/chat`, 'POST', { ...auth(), targetId: targetId || 'all', text: msg });
  ['chatInput', 'quickInput', 'quickMsg'].forEach(id => { const el = $(id); if (el) el.value = ''; });
  toast(targetId && targetId !== 'all' ? '已发送私聊' : '已发送');
  await refreshView();
}
async function askStoryteller(text) {
  const q = String(text || '').trim();
  if (!q) return toast('请输入要问说书人的内容');
  const j = await api(`/api/games/${state.gameId}/ai/ask`, 'POST', { ...auth(), question: q });
  const el = $('chatInput'); if (el) el.value = '';
  if (j.pending) toast('本地知识库未命中，已转交说书人确认');
  else if (j.route === 'identity') toast('本局隐藏信息，已本地拒绝回答');
  else if (j.route === 'evil_knowledge') toast('已告知邪恶阵营互认信息');
  else if (j.direct) toast('已由本地规则/权限网关直接结算');
  else toast('已送达');
  await refreshView();
}
async function sendEvilText(text) {
  const msg = String(text || '').trim();
  if (!msg) return toast('消息不能为空');
  await api(`/api/games/${state.gameId}/evil-chat`, 'POST', { ...auth(), text: msg });
  const el = $('chatInput'); if (el) el.value = '';
  await refreshView();
}
async function sendChatInput() {
  const el = $('chatInput'); if (!el) return;
  const text = el.value.trim(); if (!text) return;
  try {
    if (state.chatTo === 'public') await sendChat(text, 'all');
    else if (state.chatTo.startsWith('p:')) await sendChat(text, state.chatTo.slice(2));
    else if (state.chatTo === 'st') await askStoryteller(text);
    else if (state.chatTo === 'evil') await sendEvilText(text);
  } catch (e) { toast(e.message); }
}
$('chatSend').onclick = sendChatInput;
$('chatInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); sendChatInput(); } };
$('quickSend').onclick = () => sendChat($('quickInput').value, 'all').catch(e => toast(e.message));
$('quickInput').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('quickSend').click(); } };
$('abilityApplyBtn').onclick = () => {
  const v=state.view;
  if(v?.auto&&v.script.id==='trouble_brewing'){
    if(v.phase!=='day')return toast('夜间请等待说书人的私人行动提示');
    if(!v.me.alive)return toast('死亡后无法主动宣告技能');
    return declareRole();
  }
  showModal('申请使用能力 · 说书人核对', `
    <p class="hint">描述你要使用的能力或公开声明，自动局中请用公开能力按钮执行技能。真人主持局由说书人核对申请。</p>
    <textarea id="applyText" class="input" style="min-height:90px" placeholder="例如：我是猎手，公开选择 4 号玩家，宣布他是恶魔"></textarea>
    <div class="row"><button class="btn btn-accent btn-sm" id="applySend">提交给说书人核对</button></div>`);
  $('applySend').onclick = () => api(`/api/games/${state.gameId}/approvals/propose`, 'POST', { ...auth(), kind: 'ability', question: $('applyText').value })
    .then(() => { closeModal(); toast(state.view?.auto?'申请已发送，请查看私信':'已提交，等待说书人核对'); return refreshView(); }).catch(e => toast(e.message));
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
for(let i=5;i<=15;i++)$('autoSeats').add(new Option(i+' 人',i));
$('autoSeats').onchange=()=>{
 const human=$('autoHumans'),old=+human.value||1;
 human.replaceChildren();
 for(let i=1;i<=+$('autoSeats').value;i++)human.add(new Option(i+' 名真人',i));
 human.value=Math.min(old,+$('autoSeats').value)
};
$('autoSeats').onchange();
// 模式切换：加入朋友房间 / 开一局（AI 说书人）
state.joinMode = 'join';
function setJoinMode(mode) {
  state.joinMode = mode === 'create' ? 'create' : 'join';
  const creating = state.joinMode === 'create';
  $('modeJoin').classList.toggle('active', !creating);
  $('modeCreate').classList.toggle('active', creating);
  $('modeJoin').setAttribute('aria-selected', String(!creating));
  $('modeCreate').setAttribute('aria-selected', String(creating));
  $('paneJoin').classList.toggle('hidden', creating);
  $('paneCreate').classList.toggle('hidden', !creating);
  $('joinBtn').textContent = creating ? '创建房间并入座' : '进入房间';
}
$('modeJoin').onclick = () => setJoinMode('join');
$('modeCreate').onclick = () => setJoinMode('create');
setJoinMode('join');
function clockStatus(){
 const h=state.view?.auto,bar=$('autoStatus');
 bar.hidden=!h;
 if(h&&state.view.phase==='day'&&['speech','free'].includes(state.view.dayState.mode)){bar.textContent='房间 '+state.gameId+'　·　自动主持';return}
 if(h&&state.view.phase==='day'&&(!h.until||h.until<Date.now())&&state.view.dayState.mode==='nomination'){bar.textContent='房间 '+state.gameId+'　·　'+(state.view.dayState.currentNomination?'投票中':'开放提名');return}
 if(h)bar.textContent='自动主持 · '+state.gameId+' ｜ '+h.status+(h.until?'　'+Math.max(0,Math.ceil((h.until-Date.now())/1000))+' 秒':'');
}
setInterval(clockStatus,500);
$('joinBtn').onclick = async () => {
  const room = $('inRoom').value.trim(), name = $('inName').value.trim(), pin = $('inPin').value.trim();
  if (state.joinMode === 'create') {
    // 玩家自助开房：说书人全部交给 AI 主持，创建后立即入座
    if (!name) return toast('请输入你的名字');
    if (!/^\d{4,8}$/.test(pin)) return toast('请输入 4-8 位数字座位密码');
    const btn=$('joinBtn');btn.disabled=true;
    try{
      const r=await api('/api/player/rooms','POST',{name,pin,seats:+$('autoSeats').value,humans:+$('autoHumans').value,fast:$('autoSpeed').value==='fast'});
      $('inRoom').value=r.gameId;
      await enterRoom(r.gameId,name,r.token,pin);$('inPin').value='';
      toast('房间已创建 · AI 说书人已接管');
    }catch(e){toast(e.message)}finally{btn.disabled=false}
    return;
  }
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
    if (!room) $('inRoom').blur(); else if (storedName && room === storedRoom) $('inPin').focus(); else $('inName').focus();
  } catch (e) { toast('初始化失败：' + e.message); }
})();

function declareRole(targetId){
 const v=state.view;
 const roles=Object.values((state.script||v.script).characters||{});
 if(!roles.length)return toast('剧本正在加载，请稍后重试');
 showModal('公开宣告',`
 <label class="field-label">你要声明的身份</label>
 <select class="input" id="claimRole">${roles.map(c=>`<option value="${esc(c.id)}" ${c.id==='slayer'?'selected':''}>${esc(c.name)}</option>`).join('')}</select>
 <div id="claimShot">
 <p class="hint">所有存活玩家均可宣称猎手。仅有效的猎手能力会造成死亡。每人每局可宣告开枪一次。</p>
 <select class="input" id="shotTarget"><option value="">选择开枪目标</option>${v.players.map(p=>`<option value="${esc(p.id)}">${p.seat}号 · ${esc(p.name)}</option>`).join('')}</select>
 <button id="fireShot" class="btn btn-danger m-big-btn">宣告并开枪</button></div>
 <button class="btn btn-ghost m-big-btn" id="justClaim">只公开身份声明</button>
 <p class="hint">身份声明不会验证真伪，也不会触发夜间能力。</p>`);
 $('shotTarget').value=targetId||'';
 $('claimRole').onchange=()=>{$('claimShot').hidden=$('claimRole').value!=='slayer'};
 if(v.me.slayerDeclared){$('fireShot').disabled=true;$('fireShot').textContent='本局已宣告过开枪'}
 $('justClaim').onclick=async()=>{
  const role=$('claimRole').selectedOptions[0].textContent;
  try{await sendChat('我声明自己的身份是【'+role+'】。','all');closeModal()}catch(e){toast(e.message)}
 };
 $('fireShot').onclick=async()=>{
  const t=$('shotTarget'),btn=$('fireShot');
  if(!t.value)return toast('请选择开枪目标');
  if(!confirm('向全镇宣告猎手并对 '+t.selectedOptions[0].textContent+' 开枪？'))return;
  btn.disabled=true;
  try{
   const result=await api('/api/games/'+state.gameId+'/day/public-ability','POST',{...auth(),targetId:t.value,claim:'slayer'});
   if(targetId){$('quickInput').value='';$('chatInput').value=''}
   closeModal();toast(result.result.text);await refreshView()
  }catch(e){btn.disabled=false;toast(e.message)}
 };
}
