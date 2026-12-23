'use strict';
// 生成 10 个板子（难度从高到低）+ 扩充角色知识库
// 数据来源：官方剧本 JSON（钟楼剧本博物馆）、集石钟楼百科、botcscripts.com 社区剧本库
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const KNOWLEDGE = path.join(ROOT, 'knowledge');
const MUSEUM = path.join(ROOT, 'data', 'museum');

const kb = JSON.parse(fs.readFileSync(path.join(KNOWLEDGE, 'roles.json'), 'utf8'));
const roleMap = {};
for (const r of kb.roles) roleMap[r.id] = { ...r };

const TEAM = { townsfolk: ['townsfolk', 'good'], outsider: ['outsider', 'good'], minion: ['minion', 'evil'], demon: ['demon', 'evil'] };

// 从官方中文剧本 JSON 合并角色能力
function mergeMuseum(file) {
  const p = path.join(MUSEUM, file);
  if (!fs.existsSync(p)) return;
  const arr = JSON.parse(fs.readFileSync(p, 'utf8'));
  for (const c of arr) {
    if (c.id === '_meta' || !c.name_id) continue;
    const [type, alignment] = TEAM[c.team] || ['townsfolk', 'good'];
    const old = roleMap[c.name_id];
    roleMap[c.name_id] = {
      id: c.name_id, name: c.name, en: c.en || old?.en || c.name_id,
      type, alignment, ability: c.ability || old?.ability || '',
      functions: old?.functions || inferFunctions(c.ability || '', type),
      difficulty: old?.difficulty ?? 3,
      newbieSafe: old?.newbieSafe ?? (type === 'townsfolk' && (c.firstNight || 0) > 0),
      misinfoFormat: old?.misinfoFormat || '无',
      notes: old?.notes || (`首夜序号 ${c.firstNight || 0} / 其他夜序号 ${c.otherNight || 0}；${c.firstNightReminder || c.otherNightReminder || '依能力裁定'}`),
      setupModifier: old?.setupModifier || null, publicAbility: old?.publicAbility || null,
      script: old?.script || '官方剧本'
    };
  }
}
function inferFunctions(ability, type) {
  const f = [];
  if (/得知|知道|查验|猜对|询问/.test(ability)) f.push('信息');
  if (/保护|免疫|不死|复活|免死/.test(ability)) f.push('保护');
  if (/杀死|死亡|处决|获胜/.test(ability)) f.push('进攻');
  if (/中毒|醉酒/.test(ability)) f.push('中毒');
  if (/公开|声明|宣布/.test(ability)) f.push('公开');
  if (/疯狂/.test(ability)) f.push('疯狂');
  if (/[+＋]\d|额外/.test(ability)) f.push('设置调整');
  if (type === 'outsider') f.push('外来者');
  return f.length ? f : ['能力'];
}

mergeMuseum('728642099589677077.json'); // 窃窃私语
mergeMuseum('728652098275639313.json'); // 无上愉悦

// 扩充角色（官方测试剧本 / 实验性角色，中文能力依据集石百科与官方译名整理）
const EXTRA_ROLES = [
  // 无名之墓 / 游园惊梦 / 凶宅魅影
  ['farmer', '农夫', 'Farmer', 'townsfolk', 'good', '如果你在夜晚死亡，一名存活的善良玩家会变成农夫。', ['死亡触发', '阵营增益'], 3, true, '无', '死亡后仍会转化善良玩家，注意记录转化对象'],
  ['alchemist', '炼金术士', 'Alchemist', 'townsfolk', 'good', '你拥有一个不在场的爪牙角色的能力。', ['获得能力', '信息'], 4, false, '无', '需为其指定一个不在场爪牙并監督其能力，注意中毒影响'],
  ['pixie', '小精灵', 'Pixie', 'townsfolk', 'good', '在你的首个夜晚，你会得知一个在场的镇民角色。如果你"疯狂"地证明你是该角色，当他死亡时你获得该角色的能力。', ['疯狂', '获得能力', '首夜'], 4, false, '一个在场的镇民角色', '疯狂判定由说书人把控，获得能力后按该角色规则结算'],
  ['bountyhunter', '赏金猎人', 'Bounty Hunter', 'townsfolk', 'good', '在你的首个夜晚，你会得知一名邪恶玩家。每当你得知的玩家死亡，你会在当晚得知另一名邪恶玩家。[会有一名镇民转变为邪恶阵营]', ['信息', '首夜', '设置调整'], 4, false, '一名邪恶玩家与一名被转变的善良玩家', '须在设置时选定一名镇民转变为邪恶阵营'],
  ['lycanthrope', '半兽人', 'Lycanthrope', 'townsfolk', 'good', '每个夜晚*，你要选择一名存活的玩家：如果他是善良的，他死亡，并且当晚不会再有其他玩家死亡。', ['进攻', '每夜', '保护'], 4, false, '无', '可阻断当晚其他死亡，是强力的主动善良角色'],
  ['golem', '魔像', 'Golem', 'outsider', 'good', '每局游戏你只能发起提名一次。当你发起提名时，如果被你提名的玩家不是恶魔，他死亡。', ['进攻', '公开'], 3, false, '无', '提名风险极高，注意座次与公开声明'],
  ['psychopath', '精神病患者', 'Psychopath', 'outsider', 'good', '每个白天，你可以公开选择一名玩家：如果他不是恶魔，他死亡。', ['进攻', '公开'], 4, false, '无', '公开选择机制，任何玩家都可伪装其发言'],
  ['fearmonger', '恐惧之灵', 'Fearmonger', 'minion', 'evil', '每个夜晚*，你要选择一名玩家：如果明天白天该玩家被处决，邪恶阵营获胜。', ['胜利条件', '每夜'], 3, false, '无', '公开威胁型爪牙，会极大改变白天处决博弈'],
  ['boomdandy', '炸弹人', 'Boomdandy', 'minion', 'evil', '如果你在被提名后公开声明自己是炸弹人且在那个白天被处决，所有玩家死亡，邪恶阵营获胜。', ['胜利条件', '公开', '死亡触发'], 4, false, '无', '必须公开声明，说书人须配合表演'],
  ['vizier', '维齐尔', 'Vizier', 'minion', 'evil', '所有玩家都知道你在场。当三名或更多玩家投票时，你可以选择立即处决该提名，无视票数。', ['进攻', '公开'], 4, false, '无', '与恐惧之灵、麻脸巫婆等有相克规则'],
  ['alhadikhia', '哈迪寂亚', 'Al-Hadikhia', 'demon', 'evil', '每个夜晚*，你可以选择三名玩家（所有玩家都会得知你选了谁）：他们分别秘密决定自己的生死，然后如果他们都存活则都死亡。', ['击杀', '每夜', '公开'], 5, false, '无', '高风险高博弈恶魔，需说书人逐人私下确认'],
  ['king', '国王', 'King', 'townsfolk', 'good', '每个夜晚，如果死亡的玩家数量大于或等于存活的玩家数量，你会得知一个存活的角色。恶魔知道你是国王。', ['信息', '每夜', '暴露'], 4, false, '一个存活的角色', '恶魔知国王身份，伪装与保护博弈激烈'],
  ['choirboy', '唱诗男孩', 'Choirboy', 'townsfolk', 'good', '如果恶魔杀死了国王，你会得知哪名玩家是恶魔。', ['死亡触发', '信息'], 3, true, '哪名玩家是恶魔', '须与国王同时在场'],
  ['magician', '魔术师', 'Magician', 'townsfolk', 'good', '恶魔认为你是爪牙，爪牙认为你是恶魔。', ['认知覆盖', '信息误导'], 4, false, '无', '首夜邪恶互认时须做认知覆盖'],
  ['poppy_grower', '罂粟种植者', 'Poppy Grower', 'townsfolk', 'good', '爪牙和恶魔互相不认识。如果你死亡，当晚他们会互相认识。', ['设置调整', '信息误导'], 4, false, '无', '改变邪恶阵营互认时机'],
  ['ranger', '巡山人', 'Ranger', 'townsfolk', 'good', '每局游戏限一次，在夜晚时，你可以选择一名存活的玩家：如果你选中了落难少女，她会变成一个不在场的镇民角色。[+落难少女]', ['设置调整', '阵营增益'], 4, false, '无', '与落难少女强绑定'],
  ['heretic', '异端分子', 'Heretic', 'outsider', 'good', '无论哪一方获胜，只要你存活，另一方获胜。', ['胜利条件'], 5, false, '无', '官方测试角色，能力以实体卡为准'],
  ['politician', '政客', 'Politician', 'outsider', 'good', '如果你在投票时被处决，邪恶阵营获胜。', ['胜利条件'], 4, false, '无', '被提名时须谨慎提示'],
  ['damsel', '落难少女', 'Damsel', 'townsfolk', 'good', '所有玩家都知道你在场。每局游戏限一次，在白天时，你可以私下告知说书人一名玩家：如果他是恶魔，你与善良阵营获胜。', ['胜利条件', '公开'], 5, false, '无', '与巡山人、间諜/寡妇等有相克规则'],
  ['legion', '军团', 'Legion', 'demon', 'evil', '每个夜晚*，你要选择一名玩家：他死亡。所有玩家都是爪牙，但你互不相识。只有你死亡时邪恶阵营才会落败。', ['击杀', '认知覆盖', '胜利条件'], 5, false, '无', '极端认知覆盖，几乎所有玩家都自称邪恶'],
  ['beekeeper', '养蜂人', 'Beekeeper', 'townsfolk', 'good', '如果恶魔杀死了你，当晚你会被唤醒并选择一名玩家：该玩家中毒。', ['死亡触发', '中毒'], 4, false, '无', '死后仍可施加中毒'],
  ['scholar', '学者', 'Scholar', 'townsfolk', 'good', '每个夜晚，你会得知一名说书人认为你最应该与其交流的玩家。', ['信息', '每夜'], 3, false, '一名说书人选择的玩家', '不等于善良或邪恶，只是值得交流'],
  ['hwisp', '低语者', 'Hwisp', 'demon', 'evil', '每个夜晚*，你要选择一名玩家：若他是善良玩家，他中毒直到你死亡。', ['中毒', '每夜'], 5, false, '无', '官方测试角色，能力以实体卡为准'],
  ['atheist', '无神论者', 'Atheist', 'townsfolk', 'good', '说书人可以打破游戏规则。如果说书人被处决，善良阵营获胜，即使你已死亡。[无邪恶角色在场]', ['设置调整', '胜利条件'], 5, false, '无', '极少使用，需全体玩家同意'],
  ['cult_leader', '异教领袖', 'Cult Leader', 'townsfolk', 'good', '每个夜晚，你会转变为与你邻近的一名存活的玩家的阵营。每个白天，你可以提议所有玩家加入你的教派，如果所有善良玩家同意加入，你的阵营获胜。', ['阵营转变', '胜利条件'], 5, false, '无', '阵营随座次变化动态结算'],
  ['highpriestess', '女祭司', 'High Priestess', 'townsfolk', 'good', '每个夜晚，你会得知一名说书人认为你最应该与其交流的玩家。', ['信息', '每夜'], 3, false, '一名玩家', '与学者机制接近'],
  ['villageidiot', '村夫', 'Village Idiot', 'townsfolk', 'good', '每个夜晚，你要选择一名玩家：你会得知他的阵营。[+0~2村夫，复数村夫中有一人醉酒]', ['信息', '每夜', '设置调整'], 3, false, '善良或邪恶', '复数村夫中有一人醉酒'],
  ['acrobat', '杂技演员', 'Acrobat', 'townsfolk', 'good', '每个夜晚*，你要选择除自己以外的一名玩家：如果他是邪恶的，你死亡。', ['信息', '每夜', '死亡触发'], 3, false, '无', '主动试探型角色'],
  ['puzzlemaster', '谜语大师', 'Puzzle Master', 'townsfolk', 'good', '每个夜晚，你会得知一个数字：这是场上与你宣称的阵营不同的玩家数量。', ['信息', '每夜'], 4, false, '一个数字', '依赖玩家宣称，说书人需记录声明'],
  ['knight', '骑士', 'Knight', 'townsfolk', 'good', '在你的首个夜晚，你会得知两名非恶魔玩家。', ['信息', '首夜'], 2, true, '两名非恶魔玩家', '适合新人信息位'],
  ['steward', '事务官', 'Steward', 'townsfolk', 'good', '在你的首个夜晚，你会得知一名善良玩家。', ['信息', '首夜'], 2, true, '一名善良玩家', '适合新人信息位'],
  ['grandma', '祖母', 'Grandmother', 'townsfolk', 'good', '在你的首个夜晚，你会得知一名善良玩家和他的角色。如果恶魔杀死了那名玩家，你会一同死去。', ['信息', '首夜', '死亡触发'], 3, true, '一名善良玩家及角色', '绑定死亡'],
  ['gambler', '赌徒', 'Gambler', 'townsfolk', 'good', '每个夜晚*，你要选择一名玩家并猜测他的角色：如果你猜错，你死亡。', ['信息', '每夜', '死亡触发'], 3, false, '无', '高风险信息位'],
  ['innkeeper', '旅店老板', 'Innkeeper', 'townsfolk', 'good', '每个夜晚*，你要选择两名玩家：其中一人被保护免受恶魔杀害，另一人醉酒到下一个黄昏。', ['保护', '醉酒', '每夜'], 3, true, '无', '保护与醉酒并存'],
  ['courtier', '侍臣', 'Courtier', 'townsfolk', 'good', '每局游戏限一次，在夜晚时，你可以选择一个角色：如果那个角色在场，其对应玩家醉酒三天三夜。', ['醉酒', '信息干扰'], 3, false, '无', '按角色名而非玩家选择'],
  ['exorcist', '驱魔人', 'Exorcist', 'townsfolk', 'good', '每个夜晚*，你要选择一名玩家（不能与昨夜相同）：如果他是恶魔，他当晚的能力失效。', ['保护', '每夜', '信息'], 3, false, '无', '重复选人无效'],
  ['professor', '教授', 'Professor', 'townsfolk', 'good', '每局游戏限一次，在夜晚时*，你可以选择一名死亡的玩家：如果他是镇民，你会将他起死回生。', ['复活', '保护'], 3, true, '无', '仅能复活镇民'],
  ['minstrel', '吟游诗人', 'Minstrel', 'townsfolk', 'good', '如果爪牙死于处决，除吟游诗人外所有玩家醉酒直到下个黄昏。', ['醉酒', '死亡触发'], 4, false, '无', '处决爪牙的连锁效果'],
  ['peacekeeper', '和平主义者', 'Peacekeeper', 'townsfolk', 'good', '如果白天无人被处决，所有玩家中毒直到下个黄昏。', ['中毒'], 3, false, '无', '处决压力来源'],
  ['tealady', '茶艺师', 'Tea Lady', 'townsfolk', 'good', '如果你的两名邻座玩家都是善良阵营，其中一人不会死于恶魔能力。', ['保护', '座次'], 2, true, '无', '座次安排影响强度'],
  ['devilsadvocate', '魔鬼代言人', "Devil's Advocate", 'minion', 'evil', '每个夜晚*，你要选择一名玩家：明天白天他被处决时不会死亡。', ['保护', '每夜'], 3, false, '无', '可保护恶魔或自己'],
  ['assassin', '刺客', 'Assassin', 'minion', 'evil', '每局游戏限一次，在夜晚时，你可以选择一名玩家：他死亡，即使他受到保护。', ['击杀', '进攻'], 3, false, '无', '无视守护'],
  ['mastermind', '幕后主谋', 'Mastermind', 'minion', 'evil', '如果恶魔被处决，但本局游戏没有因此结束，邪恶阵营获胜。', ['胜利条件', '死亡触发'], 4, false, '无', '与红唇女郎配合极强'],
  ['pukka', '普卡', 'Pukka', 'demon', 'evil', '每个夜晚*，你要选择一名玩家：他中毒。上一名被你下毒的玩家死亡。', ['击杀', '中毒', '每夜'], 3, false, '无', '中毒延时结算'],
  ['shabaloth', '沙巴洛斯', 'Shabaloth', 'demon', 'evil', '每个夜晚*，你要选择两名玩家：他们死亡。上一夜被你杀死的一名玩家可以起死回生。', ['击杀', '复活', '每夜'], 4, false, '无', '吃尸体的机制需记录'],
  ['po', '珀', 'Po', 'demon', 'evil', '每个夜晚*，你要选择一名玩家：他死亡，并且他以为自己是善良阵营且拥有一个善良角色能力（由说书人给出）。', ['击杀', '认知覆盖', '每夜'], 4, false, '一个善良角色', '死者仍以为自己存活并善良'],
  ['fanggu', '方古', 'Fang Gu', 'demon', 'evil', '每个夜晚*，你要选择一名玩家：他死亡。如果你以此方式杀死了一名外来者，一名不在场的爪牙变成方古（你死亡）。[+1 外来者]', ['击杀', '阵营转变', '每夜'], 4, false, '无', '跳脸外来者会换恶魔'],
  ['vigormortis', '亡骨魔', 'Vigormortis', 'demon', 'evil', '每个夜晚*，你要选择一名玩家：他死亡。被你杀死的爪牙保留能力，且与他邻近的两名镇民之一中毒。[-1 外来者]', ['击杀', '中毒', '每夜'], 4, false, '无', '杀爪牙保留能力并毒镇民'],
  ['ojo', '大恶灵', 'Ojo', 'demon', 'evil', '每个夜晚*，你要选择三名角色：如果其中一名角色在场，该角色对应的玩家死亡。', ['击杀', '每夜'], 4, false, '无', '按角色名而非玩家选择'],
  ['no_dashii', '诺-达鲺', 'No Dashii', 'demon', 'evil', '每个夜晚*，你要选择一名玩家：他死亡。你的两名邻座镇民中毒。', ['击杀', '中毒', '每夜'], 4, false, '无', '座次影响中毒范围'],
  ['vortox', '涡流', 'Vortox', 'demon', 'evil', '每个夜晚*，你要选择一名玩家：他死亡。善良玩家获得的所有信息都必须是错误的。', ['击杀', '信息误导', '每夜'], 5, false, '无', '全局信息反转'],
  ['cerenovus', '洗脑师', 'Cerenovus', 'minion', 'evil', '每个夜晚*，你要选择一名玩家及一个善良角色：他必须"疯狂"地证明自己是该角色，否则可能被处决。', ['疯狂', '每夜'], 4, false, '无', '疯狂失败由说书人裁定处决'],
  ['pit_hag', '麻脸巫婆', 'Pit-Hag', 'minion', 'evil', '每个夜晚*，你要选择一名玩家和一个角色：如果该角色不在场，该玩家变成该角色。', ['阵营转变', '每夜'], 5, false, '无', '可改变阵营，须更新魔典'],
  ['widow', '寡妇', 'Widow', 'minion', 'evil', '在你的首个夜晚，你能查看魔典并选择一名玩家：他中毒。随后，始终会有一名善良玩家知道寡妇在场。', ['信息', '中毒', '首夜'], 3, false, '无', '首夜看魔典'],
  ['goblin', '哥布林', 'Goblin', 'minion', 'evil', '如果你在被提名后公开声明自己是哥布林且在那个白天被处决，你的阵营获胜。', ['胜利条件', '公开'], 3, false, '无', '公开声明可伪装'],
  ['balloonist', '气球驾驶员', 'Balloonist', 'townsfolk', 'good', '每个夜晚，你会得知一名不同角色类型的玩家，直到场上所有的角色类型你都得知过一次。[+1 外来者]', ['信息', '每夜', '设置调整'], 3, false, '一名对应类型的玩家', '按类型逐一揭示'],
  ['amnesiac', '失忆者', 'Amnesiac', 'townsfolk', 'good', '你不知道你的能力是什么。每个白天你可以找说书人猜测一次，你会得知你的猜测有多准确。', ['信息', '自定能力'], 5, false, '由说书人设定', '需说书人设计专属能力'],
  ['fisherman', '渔夫', 'Fisherman', 'townsfolk', 'good', '每局游戏限一次，在白天时，你可以让说书人给你一些能帮助你的阵营获胜的建议。', ['信息', '策略建议'], 2, true, '无', '官方允许给建议的少数角色'],
  ['cannibal', '食人族', 'Cannibal', 'townsfolk', 'good', '你拥有上个死于处决的玩家的能力。如果该玩家属于邪恶阵营，你中毒直到下个善良玩家死于处决。', ['获得能力', '中毒', '死亡触发'], 4, false, '无', '继承被处决者能力'],
  ['savant', '博学者', 'Savant', 'townsfolk', 'good', '每个白天，你可以私下询问说书人以得知两条信息：一个是正确的，一个是错误的。', ['信息'], 3, false, '一真一假两条信息', '中毒/醉酒时两条皆错或皆真'],
  ['artist', '艺术家', 'Artist', 'townsfolk', 'good', '每局游戏限一次，在白天时，你可以私下询问说书人一个是非问题，你会得知该问题的答案。', ['信息'], 2, true, '是 / 否', '是问答，不是身份查询']
];

for (const row of EXTRA_ROLES) {
  const [id, name, en, type, alignment, ability, functions, difficulty, newbieSafe, misinfoFormat, notes] = row;
  if (!roleMap[id]) roleMap[id] = { id, name, en, type, alignment, ability, functions, difficulty, newbieSafe, misinfoFormat, notes, setupModifier: null, publicAbility: null, script: '扩充角色库' };
  else {
    // 以更权威的官方 JSON 能力为准，仅补齐字段
    roleMap[id].functions = roleMap[id].functions?.length ? roleMap[id].functions : functions;
    roleMap[id].notes = roleMap[id].notes || notes;
  }
}
// 猩红女巫在无上愉悦中译作「红唇女郎」，记录别名
if (roleMap.scarlet_woman) roleMap.scarlet_woman.alias = '红唇女郎';

// 输出扩充角色知识库
kb.roles = Object.values(roleMap).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, 'zh') : ['townsfolk','outsider','minion','demon'].indexOf(a.type) - ['townsfolk','outsider','minion','demon'].indexOf(b.type)));
kb.count = kb.roles.length;
kb.version = '2.0-ten-scripts';
kb.source = 'The Pandemonium Institute 官方剧本、钟楼剧本博物馆、集石钟楼百科、botcscripts.com';
fs.writeFileSync(path.join(KNOWLEDGE, 'roles.json'), JSON.stringify(kb, null, 2), 'utf8');

// ---------------- 10 个板子 ----------------
const SETUP_7_15 = {
  '7':{townsfolk:5,outsider:0,minion:1,demon:1},'8':{townsfolk:5,outsider:1,minion:1,demon:1},
  '9':{townsfolk:5,outsider:2,minion:1,demon:1},'10':{townsfolk:7,outsider:0,minion:2,demon:1},
  '11':{townsfolk:7,outsider:1,minion:2,demon:1},'12':{townsfolk:7,outsider:2,minion:2,demon:1},
  '13':{townsfolk:9,outsider:0,minion:3,demon:1},'14':{townsfolk:9,outsider:1,minion:3,demon:1},
  '15':{townsfolk:9,outsider:2,minion:3,demon:1}
};
const SETUP_5_15 = { '5':{townsfolk:3,outsider:0,minion:1,demon:1}, '6':{townsfolk:3,outsider:1,minion:1,demon:1}, ...SETUP_7_15 };
const SETUP_5_6 = { '5':{townsfolk:3,outsider:0,minion:1,demon:1}, '6':{townsfolk:3,outsider:1,minion:1,demon:1} };
const SETUP_5_8 = { '5':SETUP_5_15['5'], '6':SETUP_5_15['6'], '7':SETUP_7_15['7'], '8':SETUP_7_15['8'] };

const RULES = {
  goodWin: '场上没有存活的恶魔（特殊角色可能改变胜负条件）',
  evilWin: '场上仅剩两名存活玩家（特殊角色可能改变胜负条件）',
  voteThreshold: '得票达到存活人数一半（向上取整）且唯一最高才会被处决，平票不处决',
  deadPlayers: '死亡玩家仍可发言、私聊与投票，但只剩一次幽灵票；死亡玩家角色不公开',
  storytellerNeutrality: '说书人不参与玩家私聊，不透露任何玩家身份，仅对新人提供基础策略建议'
};

function guideNight(first, other) {
  return {
    first: first.map(([step, label]) => ({ step, label, guide: true })),
    other: other.map(([step, label]) => ({ step, label, guide: true }))
  };
}
function makeScript(meta, roleIds, setup, nightOrder, suggested) {
  const characters = {};
  for (const id of roleIds) {
    const r = roleMap[id];
    if (!r) throw new Error(`角色缺失: ${meta.id} -> ${id}`);
    characters[id] = { id: r.id, name: r.name, en: r.en, type: r.type, alignment: r.alignment,
      ability: r.ability, functions: r.functions, difficulty: r.difficulty, newbieSafe: r.newbieSafe,
      misinfoFormat: r.misinfoFormat, notes: r.notes, setupModifier: r.setupModifier || null,
      publicAbility: r.publicAbility || null, script: meta.id };
  }
  const obj = { ...meta, setup, characters, nightOrder, suggestedSetups: suggested, rules: RULES };
  fs.writeFileSync(path.join(SCRIPTS, `${meta.id}.json`), JSON.stringify(obj, null, 2), 'utf8');
  return obj;
}

const SPECS = [
  {
    meta: { id:'haunted_manor', name:'凶宅魅影', en:'Haunted Manor (Test)', difficulty:'专家', difficultyLevel:5,
      difficultyLabel:'★★★★★ 专家', minPlayers:7, maxPlayers:15, recommendedPlayers:'10–12 人',
      source:'官方测试中 · 社区整理', category:'官方大型（测试）',
      description:'官方已知最高难度：打破规则、私下的联盟与极端虚张声势，连邪恶队友都未必可信。适合全老手与高经验说书人，依赖裁定卡与大量裁定。' },
    roles: [
      'king','choirboy','magician','poppy_grower','ranger','beekeeper','scholar','atheist','cult_leader','pixie','alchemist','bountyhunter','fisherman',
      'heretic','politician','damsel','mutant',
      'goblin','psychopath','vizier','fearmonger',
      'legion','hwisp','alhadikhia','vortox'
    ],
    setup: SETUP_7_15,
    night: guideNight(
      [['minion_group','邪恶阵营互认（依角色规则可能失效）'],['demon_info','恶魔得知爪牙与不在场善良角色'],['guide','黎明：宣告死亡与特殊胜利']],
      [['guide','按夜序唤醒：恶魔/爪牙/国王/小精灵/赏金猎人等'],['guide','处理认知覆盖、疯狂、中毒与打破规则'],['imp_kill','恶魔执行夜间击杀'],['guide','黎明：宣告死亡与特殊胜负']]
    ),
    suggested: ['国王＋唱诗男孩＋魔术师＋罂粟种植者＋异端分子＋哥布林＋军团','全老手局：允许传奇角色与旅行者，说书人依裁定卡处理']
  },
  {
    meta: { id:'whispers', name:'窃窃私语', en:'Whispers (汀西维尔)', difficulty:'高难', difficultyLevel:4,
      difficultyLabel:'★★★★☆ 高难', minPlayers:5, maxPlayers:6, recommendedPlayers:'6 人',
      source:'官方小型剧本 · 博物馆 JSON', category:'官方小型',
      description:'围绕「利维坦」设计的 5–6 人逻辑缜密小局：恶魔不杀人，但第五个白天结束或处决两名善良即获胜。对说书人平衡要求极高。' },
    roles: ['savant','artist','balloonist','amnesiac','fisherman','cannibal','lunatic','mutant','widow','goblin','leviathan'],
    setup: SETUP_5_6,
    night: guideNight(
      [['minion_group','邪恶阵营互认'],['demon_info','利维坦公开在场 · 宣布第 1 天'],['widow','寡妇查看魔典并使一人中毒'],['balloonist','气球驾驶员得知一类角色'],['guide','黎明：利维坦局首夜无死亡']],
      [['balloonist','气球驾驶员得知新一类角色'],['guide','疯子模拟恶魔行动'],['guide','利维坦天数推进与特殊胜利检查'],['guide','黎明：宣告死亡与天数']]
    ),
    suggested: ['博学者＋艺术家＋气球驾驶员＋失忆者＋渔夫＋食人族｜疯子＋畸形秀演员｜寡妇＋哥布林｜利维坦']
  },
  {
    meta: { id:'tomb_of_unnamed', name:'无名之墓', en:'Tomb of the Unnamed (Test)', difficulty:'中高', difficultyLevel:4,
      difficultyLabel:'★★★★ 中高', minPlayers:7, maxPlayers:15, recommendedPlayers:'10–12 人',
      source:'官方测试中 · 社区整理', category:'官方大型（测试）',
      description:'围绕提名与处决的剧本：镇民能力强大但信息稀少，许多邪恶角色当面自爆又有强力兜底。谁该被牺牲，是整局的核心问题。' },
    roles: [
      'cannibal','fisherman','oracle','farmer','empath','soldier','alchemist','pixie','professor','amnesiac','bountyhunter','gossip','lycanthrope',
      'golem','mutant','klutz','butler',
      'psychopath','fearmonger','boomdandy','vizier',
      'alhadikhia','vigormortis','po','shabaloth'
    ],
    setup: SETUP_7_15,
    night: guideNight(
      [['minion_group','邪恶阵营互认'],['demon_info','恶魔得知爪牙与不在场善良角色'],['alchemist','炼金术士获得不在场爪牙能力'],['bountyhunter','赏金猎人得知一名邪恶玩家'],['guide','黎明：宣告死亡与复活']],
      [['guide','按夜序唤醒：恐惧之灵/炸弹人/维齐尔/半兽人/教授/炼金术士等'],['imp_kill','恶魔执行夜间击杀'],['guide','处理处决连锁与特殊胜利'],['guide','黎明：宣告死亡与复活']]
    ),
    suggested: ['食人族＋渔夫＋神谕者＋农夫＋共情者＋士兵＋炼金术士＋小精灵＋教授＋失忆者＋赏金猎人＋造谣者＋半兽人']
  },
  {
    meta: { id:'garden_dream', name:'游园惊梦', en:'Garden Dream (Test)', difficulty:'中等', difficultyLevel:3,
      difficultyLabel:'★★★ 中等', minPlayers:7, maxPlayers:15, recommendedPlayers:'9–12 人',
      source:'官方测试中 · 社区整理', category:'官方大型（测试）',
      description:'纯逻辑与应用逻辑的中级剧本。恶魔不靠夜间屠杀，而靠固定天数与规则取胜；节奏悠闲，但多重真相的叠加对说书人创造力要求很高。' },
    roles: [
      'chef','librarian','bountyhunter','pixie','highpriestess','villageidiot','town_crier','oracle','innkeeper','slayer','philosopher','farmer','cannibal',
      'mayor','acrobat','puzzlemaster',
      'sweetheart','damsel','barber','klutz',
      'poisoner','psychopath','assassin','baron','scarlet_woman',
      'leviathan'
    ],
    setup: SETUP_7_15,
    night: guideNight(
      [['minion_group','邪恶阵营互认'],['leviathan','宣布利维坦在场 · 第 1 天'],['bountyhunter','赏金猎人得知邪恶玩家'],['guide','黎明：首夜无死亡']],
      [['guide','按夜序唤醒：投毒者/刺客/旅店老板/哲学家/城镇公告员/神谕者等'],['town_crier','城镇公告员得知爪牙是否提名'],['guide','利维坦天数推进与处决检查'],['guide','黎明：宣告死亡与天数']]
    ),
    suggested: ['厨师＋图书管理员＋赏金猎人＋小精灵＋女祭司＋村夫＋城镇公告员＋神谕者＋旅店老板＋猎手｜利维坦']
  },
  {
    meta: { id:'sects_and_violets', name:'梦殒春宵', en:'Sects & Violets', difficulty:'中等', difficultyLevel:3,
      difficultyLabel:'★★★ 中等', minPlayers:7, maxPlayers:15, recommendedPlayers:'9–12 人',
      source:'官方大型剧本', category:'官方大型',
      description:'高信息量与逻辑逆推剧本。角色身份与阵营会发生变化，存在「疯狂」机制，恶魔能让所有镇民信息全假。适合喜欢wild混搭的老手。' },
    roles: null, setup: SETUP_7_15,
    night: null,
    suggested: ['钟表匠＋神谕者＋女裁缝＋艺术家＋杂耍艺人＋呆瓜＋女巫＋诺-达鲺','舞蛇人＋筑梦师＋卖花女孩＋博学者＋理发师＋呆瓜＋麻脸巫婆＋方古']
  },
  {
    meta: { id:'bad_moon_rising', name:'黯月初升', en:'Bad Moon Rising', difficulty:'进阶', difficultyLevel:2,
      difficultyLabel:'★★☆ 进阶', minPlayers:7, maxPlayers:15, recommendedPlayers:'9–12 人',
      source:'官方大型剧本', category:'官方大型',
      description:'高死亡数剧本。恶魔与爪牙能造成额外死亡，善良方需要主动行动获取信息并辨明「谁是怎么死的」。支持裁定卡辅助带局。' },
    roles: null, setup: SETUP_7_15,
    night: null,
    suggested: ['赌徒＋教授＋吟游诗人＋和平主义者＋弄臣＋修补匠＋刺客＋沙巴洛斯','侍女＋旅店老板＋吟游诗人＋驱魔人＋弄臣＋疯子＋刺客＋普卡']
  },
  {
    meta: { id:'catfishing', name:'鲶鱼（热门混搭）', en:'Catfishing', difficulty:'进阶', difficultyLevel:2,
      difficultyLabel:'★★☆ 进阶', minPlayers:7, maxPlayers:15, recommendedPlayers:'9–12 人',
      source:'社区热门混搭 · Emily', category:'热门社区',
      description:'从前三个官方剧本中精选角色混搭的经典社区板子。信息、伪装的强度介于暗流涌动与黯月初升之间，是桌游店最常见的进阶娱乐局。' },
    roles: [
      'chef','investigator','grandmother','balloonist','snake_charmer','dreamer','fortune_teller','gambler','savant','philosopher',
      'cannibal','amnesiac','ravenkeeper',
      'lunatic','drunk','recluse','sweetheart','mutant',
      'godfather','cerenovus','pit_hag','widow',
      'imp','vigormortis','fanggu'
    ],
    setup: SETUP_7_15,
    night: guideNight(
      [['minion_group','邪恶阵营互认'],['demon_info','恶魔得知爪牙与不在场善良角色'],['grandmother','祖母得知善良玩家及角色'],['balloonist','气球驾驶员得知一类角色'],['guide','黎明：首夜无死亡']],
      [['guide','按夜序唤醒：舞蛇人/哲学家/赌徒/筑梦师/占卜师/女巫/洗脑师/麻脸巫婆等'],['imp_kill','恶魔执行夜间击杀'],['guide','处理阵营转变与中毒'],['guide','黎明：宣告死亡与复活']]
    ),
    suggested: ['厨师＋调查员＋祖母＋气球驾驶员＋舞蛇人＋筑梦师＋占卜师＋赌徒＋博学者＋哲学家＋食人族＋失忆者＋渡鸦看守者']
  },
  {
    meta: { id:'trouble_brewing', name:'暗流涌动', en:'Trouble Brewing', difficulty:'入门', difficultyLevel:1,
      difficultyLabel:'★ 入门', minPlayers:5, maxPlayers:15, recommendedPlayers:'8–12 人',
      source:'官方大型剧本', category:'官方大型',
      description:'官方推荐新手首选剧本。22 个角色、仅一名恶魔「小恶魔」，信息、误导与牺牲机制清晰，引擎可全自动主持夜晚与白天。' },
    roles: null, setup: SETUP_5_15,
    night: null,
    suggested: ['厨师、共情者、占卜师、送葬者、贞洁者、酒鬼、猩红女巫、小恶魔']
  },
  {
    meta: { id:'no_greater_joy', name:'无上愉悦', en:'No Greater Joy (汀西维尔)', difficulty:'入门', difficultyLevel:1,
      difficultyLabel:'★ 入门', minPlayers:5, maxPlayers:6, recommendedPlayers:'6 人',
      source:'官方小型剧本 · 博物馆 JSON', category:'官方小型',
      description:'官方第一个小型剧本，短时、吵闹、易理解，20 分钟左右一局。全部角色来自前三个官方剧本，适合人数少或想连开几局时。' },
    roles: ['investigator','empath','chambermaid','clockmaker','artist','sage','drunk','klutz','scarlet_woman','baron','imp'],
    setup: SETUP_5_6,
    night: guideNight(
      [['minion_group','5-6人局：邪恶阵营不互认（依规则）'],['investigator','调查员获取信息'],['empath','共情者获取信息'],['chambermaid','侍女获取信息'],['clockmaker','钟表匠获取信息'],['guide','黎明：首夜无死亡']],
      [['empath','共情者获取信息'],['chambermaid','侍女获取信息'],['imp_kill','小恶魔选择击杀目标'],['guide','黎明：宣告死亡']]
    ),
    suggested: ['调查员＋共情者＋侍女＋钟表匠＋艺术家＋贤者｜酒鬼＋呆瓜｜红唇女郎＋男爵｜小恶魔']
  },
  {
    meta: { id:'newbie_table', name:'新手教学局（精简）', en:'Newbie Table', difficulty:'入门', difficultyLevel:1,
      difficultyLabel:'☆ 教学', minPlayers:5, maxPlayers:8, recommendedPlayers:'7 人',
      source:'官方入门配置 · 教学推荐', category:'教学推荐',
      description:'5–8 人精简教学板：信息位少、抗推位多，恶魔较容易进入赛点；适合第一次接触血染钟楼的朋友熟悉夜晚与白天流程。' },
    roles: ['virgin','soldier','fortune_teller','chef','empath','investigator','mayor','slayer','undertaker','monk','drunk','butler','poisoner','imp'],
    setup: SETUP_5_8,
    night: guideNight(
      [['minion_group','5-6人局：邪恶阵营不互认'],['poison','投毒者下毒'],['investigator','调查员获取信息'],['chef','厨师获取信息'],['empath','共情者获取信息'],['fortune_teller','占卜师选择两人'],['butler','管家选择主人'],['guide','黎明：首夜无死亡']],
      [['poison','投毒者下毒'],['monk','僧侣守护'],['imp_kill','小恶魔选择击杀'],['undertaker','送葬者得知处决者身份'],['empath','共情者获取信息'],['fortune_teller','占卜师选择两人'],['butler','管家选择主人'],['guide','黎明：宣告死亡']]
    ),
    suggested: ['7人：贞洁者＋士兵＋占卜师＋小恶魔＋厨师＋市长＋投毒者']
  }
];

for (const s of SPECS) {
  if (s.roles === null) {
    const old = JSON.parse(fs.readFileSync(path.join(SCRIPTS, s.meta.id + '.json'), 'utf8'));
    old.difficultyLevel = s.meta.difficultyLevel;
    old.difficultyLabel = s.meta.difficultyLabel;
    old.recommendedPlayers = s.meta.recommendedPlayers;
    old.source = s.meta.source;
    old.category = s.meta.category;
    old.suggestedSetups = s.suggested;
    fs.writeFileSync(path.join(SCRIPTS, s.meta.id + '.json'), JSON.stringify(old, null, 2), 'utf8');
    console.log(`更新 ${s.meta.name}：难度 ${s.meta.difficultyLabel}，${Object.keys(old.characters).length} 角色`);
  } else {
    makeScript(s.meta, s.roles, s.setup, s.night, s.suggested);
    console.log(`生成 ${s.meta.name}：难度 ${s.meta.difficultyLabel}，${s.roles.length} 角色`);
  }
}
console.log(`\n完成：10 个板子，${kb.count} 个角色`);
