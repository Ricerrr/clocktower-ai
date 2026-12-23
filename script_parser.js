'use strict';
// 板子识别：照片（视觉模型 OCR 结果）/ 角色清单文本 / 标准 BOTC 剧本 JSON 或板面代码
const E = require('./engine');

const SETUP_7_15 = {
  '7':{townsfolk:5,outsider:0,minion:1,demon:1},'8':{townsfolk:5,outsider:1,minion:1,demon:1},
  '9':{townsfolk:5,outsider:2,minion:1,demon:1},'10':{townsfolk:7,outsider:0,minion:2,demon:1},
  '11':{townsfolk:7,outsider:1,minion:2,demon:1},'12':{townsfolk:7,outsider:2,minion:2,demon:1},
  '13':{townsfolk:9,outsider:0,minion:3,demon:1},'14':{townsfolk:9,outsider:1,minion:3,demon:1},
  '15':{townsfolk:9,outsider:2,minion:3,demon:1}
};
const SETUP_5_6 = { '5':{townsfolk:3,outsider:0,minion:1,demon:1}, '6':{townsfolk:3,outsider:1,minion:1,demon:1} };

const ROLES = E.getKnowledge().roles.roles;
const BY_NAME = new Map();
const BY_ID = new Map();
for (const r of ROLES) {
  BY_ID.set(r.id, r);
  BY_NAME.set(r.name, r);
  if (r.en) BY_NAME.set(r.en.toLowerCase(), r);
  if (r.alias) BY_NAME.set(r.alias, r);
}
// 常见译名差异兜底
const ALIASES = {
  '麻烦酿造':'trouble_brewing', '灾祸滋生':'trouble_brewing', '血月升起':'bad_moon_rising', '残月升腾':'bad_moon_rising',
  '教派紫罗兰':'sects_and_violets', '紫罗兰教派':'sects_and_violets', '占星师':'fortune_teller', '处女':'virgin',
  '杀手':'slayer', '掘墓人':'undertaker', '管理员':'librarian', '外乡人':'outsider', '红唇女郎':'scarlet_woman',
  '杂技演员':'acrobat', '笨蛋':'klutz', '入梦人':'dreamer', '花艺师':'flowergirl', '蚀魂魔':'no_dashii', '染魂':'pit_hag'
};

function matchRole(token) {
  const t = String(token || '').replace(/^[\d一二三四五六七八九十]+[.、)\s]*/, '').replace(/[（(].*?[）)]/g, '').trim();
  if (!t) return null;
  if (BY_NAME.has(t)) return BY_NAME.get(t);
  if (BY_NAME.has(t.toLowerCase())) return BY_NAME.get(t.toLowerCase());
  if (ALIASES[t]) return BY_ID.get(ALIASES[t]);
  // 模糊匹配：名称互相包含且长度至少 2
  const fuzzy = ROLES.find(r => t.length >= 2 && (r.name.includes(t) || t.includes(r.name)));
  return fuzzy || null;
}

function extractRoleTokens(text) {
  return String(text || '')
    .split(/[\n\r,，、;；|/]+/)
    .map(s => s.replace(/^[\s•·\-\*\d]+/, '').replace(/[：:].*$/, '').trim())
    .filter(Boolean);
}

function parseRoleList(text) {
  const matched = [], unmatched = [], seen = new Set();
  for (const tok of extractRoleTokens(text)) {
    const r = matchRole(tok);
    if (!r) { if (/^[\u4e00-\u9fa5A-Za-z]{2,12}$/.test(tok)) unmatched.push(tok); continue; }
    if (!seen.has(r.id)) { seen.add(r.id); matched.push(r); }
  }
  return { matched, unmatched };
}

function parseScriptContent(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (s.startsWith('{') || s.startsWith('[')) obj = JSON.parse(s);
    else {
      const decoded = Buffer.from(s, 'base64').toString('utf8');
      obj = decoded.trim().startsWith('[') || decoded.trim().startsWith('{') ? JSON.parse(decoded) : null;
    }
  }
  if (!obj) return null;
  if (Array.isArray(obj)) {
    const out = [], unmatched = [];
    for (const c of obj) {
      if (!c || c.id === '_meta') continue;
      const r = BY_ID.get(c.name_id || c.id) || matchRole(c.name || c.id);
      if (r) out.push(r); else unmatched.push(c.name || c.id);
    }
    return { matched: out, unmatched, title: obj.find(x => x?.id === '_meta')?.name || '' };
  }
  if (obj.characters && typeof obj.characters === 'object') {
    const out = [], unmatched = [];
    for (const [k, c] of Object.entries(obj.characters)) {
      const r = BY_ID.get(k) || matchRole(c.name || k);
      if (r) out.push(r); else unmatched.push(c.name || k);
    }
    return { matched: out, unmatched, title: obj.name || '' };
  }
  return null;
}

function buildCandidate(matched, unmatched, title, format) {
  const byType = t => matched.filter(r => r.type === t);
  const counts = { townsfolk: byType('townsfolk').length, outsider: byType('outsider').length,
    minion: byType('minion').length, demon: byType('demon').length };
  const small = counts.townsfolk <= 6 && counts.outsider <= 2 && counts.minion <= 2 && counts.demon <= 1;
  const characters = {};
  for (const r of matched) characters[r.id] = { id:r.id, name:r.name, en:r.en, type:r.type, alignment:r.alignment,
    ability:r.ability, functions:r.functions, difficulty:r.difficulty, newbieSafe:r.newbieSafe,
    misinfoFormat:r.misinfoFormat, notes:r.notes, setupModifier:r.setupModifier, publicAbility:r.publicAbility, script:'photo_import' };
  const nightOrder = {
    first: [{ step:'minion_group', label:'邪恶阵营互认', guide:true }, { step:'guide', label:'按角色夜序依序唤醒（照片导入板子）', guide:true }, { step:'guide', label:'黎明：首夜无死亡', guide:true }],
    other: [{ step:'guide', label:'按角色夜序依序唤醒', guide:true }, { step:'imp_kill', label:'恶魔执行夜间击杀', guide:true }, { step:'guide', label:'黎明：宣告死亡与复活', guide:true }]
  };
  const script = {
    id: 'photo_import', name: title || '照片识别板子', en: 'Photo Imported Script',
    difficulty: '自定义', difficultyLevel: 2, difficultyLabel: '自定义',
    minPlayers: small ? 5 : 7, maxPlayers: 15, recommendedPlayers: small ? '5–6 人' : '9–12 人',
    source: '照片/板面代码识别（待说书人确认）', category: '导入板子',
    description: `由${format}识别生成，共 ${matched.length} 个角色（镇民 ${counts.townsfolk} / 外来者 ${counts.outsider} / 爪牙 ${counts.minion} / 恶魔 ${counts.demon}）。请核对后保存使用。`,
    setup: small ? SETUP_5_6 : SETUP_7_15, characters, nightOrder,
    suggestedSetups: [], rules: E.getScript('trouble_brewing').rules
  };
  return { script, matched: matched.map(r => ({ id:r.id, name:r.name, type:r.type })), unmatched, counts, format };
}

function parseBoard({ text, code, visionText, title } = {}) {
  if (code) {
    const parsed = parseScriptContent(code);
    if (parsed) return buildCandidate(parsed.matched, parsed.unmatched, title || parsed.title, '标准剧本 JSON / 板面代码');
  }
  const source = visionText || text || '';
  const { matched, unmatched } = parseRoleList(source);
  if (!matched.length) return { error: '未识别到已知角色。可粘贴角色名清单或标准剧本 JSON，或配置视觉模型后上传照片。', unmatched };
  return buildCandidate(matched, unmatched, title, visionText ? '照片 OCR 识别' : '角色清单文本');
}

module.exports = { parseBoard, parseRoleList, matchRole };
