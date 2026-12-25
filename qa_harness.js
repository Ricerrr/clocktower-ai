'use strict';
// 可复用的问答/技能接口封装：所有演示与测试共用同一组 HTTP 接口函数，避免重复拼装请求
class QAClient {
  constructor(base = process.env.BOTC_BASE || 'http://127.0.0.1:3456') { this.base = base.replace(/\/$/, ''); }
  async post(p, b = {}) {
    const r = await fetch(this.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
    const j = await r.json();
    if (!r.ok) throw new Error(`${p} HTTP ${r.status} ${j.error || ''}`);
    return j;
  }
  async get(p) {
    const r = await fetch(this.base + p);
    const j = await r.json();
    if (!r.ok) throw new Error(`${p} HTTP ${r.status} ${j.error || ''}`);
    return j;
  }
  // 建 7 人（或指定人数）房间 → 补机器人 → 分配角色 → 确认开局，返回含 token 的完整座位表
  async createRoom({ scriptId = 'trouble_brewing', playerCount = 7, reviewMode = 'human_review', roomName = '问答演示房', locked = [] } = {}) {
    const c = await this.post('/api/rooms', { scriptId, playerCount, roomName, settings: { reviewMode, ...(locked.length ? { locked } : {}) } });
    const gid = c.gameId, stKey = c.stKey;
    const tokens = {};
    for (let i = 0; i < playerCount; i++) {
      const b = await this.post(`/api/games/${gid}/bots`, { stKey });
      tokens[b.bot.id] = b.bot.token;
    }
    const deal = await this.post(`/api/games/${gid}/deal`, { stKey });
    const started = await this.post(`/api/games/${gid}/start`, { stKey });
    const room = {
      gid, stKey, preview: deal.preview, view: started.view,
      players: started.view.grimoire.map(p => ({ ...p, token: tokens[p.id] }))
    };
    room.bySeat = seat => room.players.find(p => p.seat === seat);
    room.byType = type => room.players.find(p => p.type === type);
    room.byAlignment = a => room.players.find(p => (p.alignment === 'evil') === (a === 'evil'));
    return room;
  }
  ask(room, player, question) {
    return this.post(`/api/games/${room.gid}/ai/ask`, { playerId: player.id, token: player.token, question });
  }
  skill(room, player) {
    return this.post(`/api/games/${room.gid}/skill/query`, { playerId: player.id, token: player.token });
  }
  propose(room, player, question, kind = 'ask') {
    return this.post(`/api/games/${room.gid}/approvals/propose`, { playerId: player.id, token: player.token, kind, question });
  }
  decide(room, approvalId, action = 'approve', text) {
    return this.post(`/api/games/${room.gid}/approvals/decide`, { stKey: room.stKey, approvalId, action, text });
  }
  stAsk(room, question) {
    return this.post(`/api/games/${room.gid}/ai/ask`, { stKey: room.stKey, question });
  }
  // 说书人裁定工具：施加 / 解除玩家状态（中毒 / 醉酒 / 守护）
  setStatus(room, player, type, action = 'add') {
    return this.post(`/api/games/${room.gid}/st/status`, { stKey: room.stKey, playerId: player.id, type, action });
  }
  close(room) {
    return this.post(`/api/games/${room.gid}/close`, { stKey: room.stKey });
  }
}
const describePlayer = p => `${p.seat}号 ${p.name}（${p.roleName} / ${p.alignment === 'evil' ? 'evil' : 'good'}）`;
const clip = (s, n = 380) => {
  const t = String(s || '').replace(/\r/g, '').trim();
  return t.length > n ? t.slice(0, n) + ' …（略）' : t;
};
const flagsOf = r => {
  const f = [`route=${r.route || '-'}`, `source=${r.source || '-'}`];
  f.push(r.direct ? '直接送达' : r.pending ? '待说书人核对' : '草稿');
  if (r.blocked) f.push('安全拦截:' + r.reason);
  if (r.needsAI) f.push('needsAI');
  return f.join(' | ');
};
const badgeClass = f => f.includes('安全拦截') ? 'badge-red' : f.includes('待说书人核对') ? 'badge-amber' : 'badge-green';
function htmlReport({ title, meta, grimoireLine, cases, bonus }) {
  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const cards = cases.map(c => `
    <article class="card">
      <div class="card-head"><span class="num">${String(c.i).padStart(2, '0')}</span><h3>${esc(c.title)}</h3><span class="badge ${badgeClass(c.flags)}">${esc(c.flags)}</span></div>
      <div class="who">提问人：${esc(c.who)}</div>
      <div class="q"><b>问：</b>${esc(c.question)}</div>
      <div class="a"><b>说书人回答：</b><pre>${esc(c.answer)}</pre></div>
      ${c.followUps && c.followUps.length ? `<div class="follow"><b>后续 / 说书人裁定：</b><pre>${esc(c.followUps.join('\n'))}</pre></div>` : ''}
    </article>`).join('\n');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{--bg:#0f1420;--card:#171e2e;--border:#2a3448;--text:#e6ecf7;--muted:#93a1bb;--accent:#d9a441;--green:#39b98a;--amber:#e0a33a;--red:#e26b6b}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;padding:24px}
.wrap{max-width:980px;margin:0 auto}h1{margin:0 0 6px;font-size:24px;color:var(--accent)}.meta{color:var(--muted);font-size:13px;margin-bottom:8px}
.grimoire{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:12px 16px;margin:16px 0 22px;font-size:13px;color:var(--muted)}
.grimoire b{color:var(--text)}.card{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:14px 16px;margin-bottom:12px}
.card-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.num{background:var(--accent);color:#161b26;font-weight:700;border-radius:6px;padding:1px 8px;font-size:13px}
.card-head h3{margin:0;font-size:16px;flex:1}.badge{font-size:12px;padding:2px 8px;border-radius:99px;white-space:nowrap}
.badge-green{background:rgba(57,185,138,.16);color:#6ee0b5}.badge-amber{background:rgba(224,163,58,.16);color:#f0c271}.badge-red{background:rgba(226,107,107,.18);color:#f39b9b}
.who{color:var(--muted);font-size:13px;margin-top:6px}.q{margin-top:6px}.a{margin-top:6px}.follow{margin-top:8px;padding-top:8px;border-top:1px dashed var(--border);color:#c7d4ea}
pre{margin:4px 0 0;white-space:pre-wrap;word-break:break-word;font:13px/1.55 inherit;background:rgba(0,0,0,.22);padding:8px 10px;border-radius:6px}
.foot{color:var(--muted);font-size:12px;margin-top:24px;text-align:center}
</style></head><body><div class="wrap">
<h1>${esc(title)}</h1>
<div class="meta">${esc(meta)}</div>
<div class="grimoire"><b>本局魔典（仅报告展示，玩家不可见他人角色）：</b>${esc(grimoireLine)}</div>
${cards}
${bonus ? `<article class="card"><div class="card-head"><span class="num">附</span><h3>${esc(bonus.title)}</h3><span class="badge badge-green">${esc(bonus.flags)}</span></div><div class="q"><b>问：</b>${esc(bonus.question)}</div><div class="a"><b>回答：</b><pre>${esc(bonus.answer)}</pre></div></article>` : ''}
<div class="foot">由 qa_harness.js 接口封装驱动，房间已关闭。</div>
</div></body></html>`;
}
module.exports = { QAClient, describePlayer, clip, flagsOf, badgeClass, htmlReport };
