'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const SCRIPTS = path.join(ROOT, 'scripts');
const KNOWLEDGE = path.join(ROOT, 'knowledge');
if (!fs.existsSync(KNOWLEDGE)) fs.mkdirSync(KNOWLEDGE, { recursive: true });

// 字段: [id, name, en, type, alignment, ability, funcs, difficulty, newbieSafe, misinfo, notes, extra]
// funcs: 功能定位标签；misinfo: 中毒/醉酒时的错误信息格式；notes: 相克/协同/配角提示
const TB = [
['washerwoman','洗衣妇','Washerwoman','townsfolk','good','在你的首个夜晚，你会得知两名玩家中某一人的具体村民身份。',['信息','首夜'],1,true,'两名玩家和一个镇民角色，这两名玩家均不是这个镇民角色','适合新手；避免与调查员/厨师同时给出可互相坐实的信息'],
['librarian','图书管理员','Librarian','townsfolk','good','在你的首个夜晚，你会得知两名玩家中某一人的具体外来者身份，或得知本局没有外来者。',['信息','首夜'],1,true,'两名玩家和一个外来者角色，这两名玩家均不是这个外来者角色','可用于清点外来者数量；间谍可能被当作外来者'],
['investigator','调查员','Investigator','townsfolk','good','在你的首个夜晚，你会得知两名玩家中某一人的具体爪牙身份。',['信息','首夜'],1,true,'本局没有爪牙','对邪恶阵营威胁极大，通常考虑给假信息或安排隐士干扰；不宜与厨师/共情者堆叠'],
['chef','厨师','Chef','townsfolk','good','在你的首个夜晚，你会得知有多少对邪恶玩家相邻而坐。',['信息','首夜'],1,true,'0~合理最大相邻邪恶对数中除正确值以外的数字','公认暗流涌动最强首夜信息位，能排除大半座位组合；配角时优先保留'],
['empath','共情者','Empath','townsfolk','good','每个夜晚，你会得知你左右两侧存活的玩家中有几名邪恶玩家。',['信息','每夜'],1,true,'0~2中除正确值以外的数字','座次关键：避免邪恶恰好坐在两侧；中后期收割能力强，恶魔优先刀；隐士可注册为邪恶'],
['fortune_teller','占卜师','Fortune Teller','townsfolk','good','每个夜晚，你选择两名玩家，得知其中是否有恶魔。会有一名善良玩家始终被你视为恶魔。',['信息','每夜','主动'],2,true,'是/否，与正确结果相反','固定一个善良玩家作为干扰项；隐士会被视为恶魔；与共情者同场对邪恶压力过大'],
['undertaker','送葬者','Undertaker','townsfolk','good','每个夜晚，你会得知今天白天被处决玩家的角色。',['信息','每夜'],1,true,'除今日处决者真实角色外的任意角色','需要活得久；酒鬼被探查时底牌是酒鬼；间谍可注册为镇民'],
['monk','僧侣','Monk','townsfolk','good','每个夜晚，选择除自己以外的一名玩家，今晚恶魔的能力对他无效。',['保护','每夜','主动'],2,true,'眠','高威胁关键角色，恶魔常优先击杀；只挡恶魔，不挡爪牙额外死亡'],
['ravenkeeper','渡鸦看守者','Ravenkeeper','townsfolk','good','如果你在夜晚死亡，你会被唤醒并选择一名玩家，得知他的真实身份。',['信息','死亡触发'],2,true,'除被选中玩家真实角色外的任意角色','中毒时触发条件仍在，但反馈可错；恶魔常避开或优先灭口'],
['virgin','贞洁者','Virgin','townsfolk','good','当你第一次被提名时，若提名者是村民，提名者立即被处决，当天白天立刻结束。',['公开','提名触发','进攻'],2,false,'无','注意间谍提名时可能被处决；老手用来验证村民身份与反制虚假提名',{publicAbility:{trigger:'on_nomination',action:'virgin'}}],
['slayer','猎手','Slayer','townsfolk','good','每局游戏限一次，你可以在白天公开选择一名玩家：如果他是恶魔，他死亡。',['公开','进攻','主动'],1,true,'无','公开触发能力，任何人都能伪装使用；选中隐士可能杀死隐士；后期命中率高',{publicAbility:{trigger:'day',action:'slayer'}}],
['soldier','士兵','Soldier','townsfolk','good','恶魔的能力对你无效。',['保护','抗刀','被动'],1,true,'无','可伪装引诱恶魔空刀；中毒后失去免疫'],
['mayor','镇长','Mayor','townsfolk','good','当只剩三名玩家存活且当天没有处决时，善良阵营获胜。若你在夜晚即将死亡，可能有其他玩家替你死亡。',['胜利条件','保护','被动'],3,false,'无','残局保险；恶魔攻击镇长时说书人可指定替死者'],
['butler','管家','Butler','outsider','good','每个夜晚，选择除自己以外的一名玩家作为主人。白天当主人投票时，你才能投票。',['限制','每夜','主动'],3,false,'无','投票受限，不适合新人；与主人形成绑定'],
['drunk','酒鬼','Drunk','outsider','good','你不知道自己是酒鬼，你会拿到一个不在场的村民身份并以为自己拥有该技能，但实际上你没有。',['认知覆盖','醉酒','信息误导'],3,false,'不适用','认知覆盖：配一个不在场的村民身份；其所有信息都应为假，但格式必须合规；给新人体验极差'],
['recluse','隐士','Recluse','outsider','good','被查验时，你会被视为一名邪恶角色，即使你已死亡。',['干扰','被动'],2,false,'无','每次查验可重新判定是否注册为邪恶；猎手可能误杀；为恶魔提供掩护'],
['saint','圣徒','Saint','outsider','good','如果你在白天被处决，你的阵营落败。',['风险','胜利条件','被动'],3,false,'无','不容许被处决，恶魔常诱导投票；配角时避开新人'],
['poisoner','投毒者','Poisoner','minion','evil','每个夜晚，选择一名玩家，他中毒直到下次入夜，能力失效且可能收到错误信息。',['中毒','扰乱','每夜','主动'],3,false,'无','核心扰乱位；首夜毒信息位效果最强；错误信息格式必须合理且整局一致'],
['spy','间谍','Spy','minion','evil','每个夜晚，你可以得知所有玩家的身份以及当晚发生了什么。被查验时你被视为善良角色。',['情报','每夜','伪装'],3,false,'不与实际魔典一致但合理的魔典','可注册为镇民/外来者；老手局常让洗衣妇给间谍发村民身份；中毒时给假魔典'],
['scarlet_woman','猩红女巫','Scarlet Woman','minion','evil','当存活玩家大于五人时，若恶魔死亡，你成为新恶魔。',['继任','保护','被动'],2,false,'无','给邪恶阵营兜底；使猎手前期开枪收益下降'],
['baron','男爵','Baron','minion','evil','本局游戏少两名村民，多两名外来者。',['设置调整','被动'],2,false,'无','[+2外来者 -2村民]；让好人无法用标准人数表清点外来者，适合老手局',{setupModifier:{townsfolk:-2,outsider:2}}],
['imp','小恶魔','Imp','demon','evil','除首夜外，每个夜晚选择一名玩家杀死。若你以此方式自杀，一名爪牙成为新恶魔。',['击杀','进攻','每夜','主动'],3,false,'无','自杀传位给爪牙；7人及以上首夜互认，5-6人不互认'],
];
const BMR = [
['grandmother','祖母','Grandmother','townsfolk','good','在你的首个夜晚，你会得知一名善良玩家和他的角色。如果恶魔杀死了他，你也会死亡。',['信息','首夜','死亡触发'],2,true,'任意善良玩家+错误角色，或邪恶玩家+任意角色','不要让祖母得知自己；孙子被恶魔杀死则祖母同死'],
['sailor','水手','Sailor','townsfolk','good','每个夜晚，你要选择一名存活的玩家：你或他之一会醉酒直到下个黄昏。你不会死亡。',['保护','醉酒','每夜','主动'],2,true,'无','自己醉酒后失去免死；可用来让他人醉酒，也是 night 行动干扰源'],
['chambermaid','侍女','Chambermaid','townsfolk','good','每个夜晚，你要选择除你以外的两名存活的玩家：你会得知他们中有几人在当晚因其自身能力而被唤醒。',['信息','每夜','主动'],2,true,'0~2中除正确值以外的数字','能抓出夜间行动者，是识破伪装的关键；中毒时给错误数字'],
['exorcist','驱魔人','Exorcist','townsfolk','good','每个夜晚*，你要选择一名玩家（与上个夜晚不同）：如果你选中了恶魔，他会得知你是驱魔人，但他当晚不会因其自身能力而被唤醒。',['保护','干扰','每夜','主动'],3,false,'恶魔得知除驱魔人外的一名玩家是驱魔人','可封住恶魔一刀；连续两晚不能选同一人'],
['innkeeper','旅店老板','Innkeeper','townsfolk','good','每个夜晚*，你要选择两名玩家：他们当晚不会死亡，但其中一人会醉酒到下个黄昏。',['保护','醉酒','每夜','主动'],2,true,'无','强保护但附带醉酒副作用；可保护自己'],
['gambler','赌徒','Gambler','townsfolk','good','每个夜晚*，你要选择一名玩家并猜测该玩家的角色：如果你猜错了，你会死亡。',['信息','主动','风险'],3,false,'无','高风险高回报；醉/毒时猜错不触发死亡'],
['gossip','造谣者','Gossip','townsfolk','good','每个白天，你可以公开发表一个声明。如果该声明正确，在当晚会有一名玩家死亡。',['公开','进攻','信息'],3,false,'无','公开触发能力；声明正确则说书人选择一名玩家死亡；伪造造谣者时同样配合表演',{publicAbility:{trigger:'day',action:'gossip'}}],
['courtier','侍臣','Courtier','townsfolk','good','每局游戏限一次，在夜晚时，你可以选择一个角色：如果该角色在场，该角色之一会从当晚开始醉酒三天三夜。',['扰乱','醉酒','限次','主动'],3,false,'无','按角色而非玩家选择；能精准废掉恶魔三晚'],
['professor','教授','Professor','townsfolk','good','每局游戏限一次，在夜晚时*，你可以选择一名死亡的玩家：如果他是镇民，你会将他起死回生。',['复活','限次','主动'],2,true,'无','复活后重新进场；是本二对抗高死亡数的关键'],
['minstrel','吟游诗人','Minstrel','townsfolk','good','当一名爪牙死于处决时，除了你和旅行者以外的所有其他玩家醉酒直到明天黄昏。',['醉酒','保护','被动'],2,true,'无','白天处决爪牙→全员醉酒→当夜恶魔无法行动；恶魔可空刀伪装'],
['tea_lady','茶艺师','Tea Lady','townsfolk','good','如果与你邻近的两名存活的玩家是善良的，他们不会死亡。',['保护','邻近','被动'],2,true,'无','座次关键；守护两侧存活善良玩家'],
['pacifist','和平主义者','Pacifist','townsfolk','good','被处决的善良玩家可能不会死亡。',['保护','处决','被动'],2,true,'无','让处决结果不确定，需与魔鬼代言人区分'],
['fool','弄臣','Fool','townsfolk','good','当你首次将要死亡时，你不会死亡。',['免死','保护','被动'],1,true,'无','首次免死且保留能力；弄臣死亡可帮助推断普卡'],
['tinker','修补匠','Tinker','outsider','good','你随时可能死亡。',['风险','额外死亡','被动'],3,false,'无','说书人可在任意时刻杀死，用于制造死因谜团；不应在最后一刀用来帮邪恶直接取胜'],
['moonchild','月之子','Moonchild','outsider','good','当你得知你死亡时，你要公开选择一名存活的玩家。如果他是善良的，在当晚他会死亡。',['公开','进攻','死亡触发'],3,false,'无','公开触发能力；被迫误杀善良，恶魔可诱导',{publicAbility:{trigger:'on_death',action:'moonchild'}}],
['goon','莽夫','Goon','outsider','good','每个夜晚，首个使用其自身能力选择了你的玩家会醉酒直到下个黄昏。你会转变为他的阵营。',['阵营转变','醉酒','干扰'],3,false,'无','阵营会变动；中毒醉酒时不可欺骗其阵营变化'],
['lunatic','疯子','Lunatic','outsider','good','你以为你是一个恶魔，但其实你不是。恶魔知道你是疯子以及你在每个夜晚选择了哪些玩家。',['认知覆盖','干扰'],3,false,'无','认知覆盖：当作恶魔唤醒并给假队友/假不在场角色；恶魔获知疯子的假行动'],
['godfather','教父','Godfather','minion','evil','在你的首个夜晚，你会得知有哪些外来者角色在场。如果有外来者在白天死亡，你会在当晚被唤醒并且你要选择一名玩家：他死亡。[-1或+1外来者]',['设置调整','进攻','首夜','死亡触发'],3,false,'所有不在场外来者','外来者白天死亡→当晚额外一刀；设置调整影响外来者数'],
['devils_advocate','魔鬼代言人','Devils Advocate','minion','evil','每个夜晚，你要选择一名存活的玩家（与上个夜晚不同）：如果明天白天他被处决，他不会死亡。',['保护','每夜','扰乱'],3,false,'无','保护可以是邪恶玩家；与和平主义者混淆'],
['assassin','刺客','Assassin','minion','evil','每局游戏限一次，在夜晚时*，你可以选择一名玩家：他死亡，即使因为任何原因让他不会死亡。',['进攻','限次','额外死亡'],3,false,'无','无视免死与保护，时机是关键'],
['mastermind','主谋','Mastermind','minion','evil','如果恶魔因为死于处决而因此导致游戏结束时，再额外进行一个夜晚和一个白天。在那个白天如果有玩家被处决，他的阵营落败。',['胜利条件','处决','被动'],3,false,'无','恶魔被处决后延续一局；需确保主谋存活且未被处决'],
['zombuul','僵怖','Zombuul','demon','evil','每个夜晚*，如果今天白天没有人死亡，你会被唤醒并要选择一名玩家：他死亡。当你首次死亡后，你仍存活，但会被当作死亡。',['免死','击杀','每夜','隐藏'],3,false,'无','首次死亡后假装死亡继续行动；白天无人死才刀；极难识破'],
['pukka','普卡','Pukka','demon','evil','每个夜晚，你要选择一名玩家：他中毒。上个因你的能力中毒的玩家会死亡并恢复健康。',['中毒','击杀','每夜'],3,false,'无','中毒与延迟死亡一体；弄臣中毒死亡可暴露普卡'],
['shabaloth','沙巴洛斯','Shabaloth','demon','evil','每个夜晚*，你要选择两名玩家：他们死亡。你上个夜晚选择过且当前死亡的玩家之一可能会被你反刍。',['击杀','复活','每夜'],3,false,'无','双刀+可能复活昨夜目标，死因与人数是重要线索'],
['po','珀','Po','demon','evil','每个夜晚*，你可以选择一名玩家：他死亡。如果你上次选择时没有选择任何玩家，当晚你要选择三名玩家：他们死亡。',['击杀','每夜'],3,false,'无','蓄力一晚后三刀；死亡数量的波动是识别珀的关键'],
];
const SNV = [
['clockmaker','钟表匠','Clockmaker','townsfolk','good','在你的首个夜晚，你会得知恶魔与爪牙之间最近的距离（邻座的玩家距离为1）。',['信息','首夜'],1,true,'1~(总人数-爪牙数+1)/2 中除正确值以外的数字','首夜即可定位邪恶抱团区间；不宜与占卜/共情类堆叠过多'],
['dreamer','筑梦师','Dreamer','townsfolk','good','每个夜晚，你要选择除你及旅行者以外的一名玩家：你会得知一个善良角色和一个邪恶角色，该玩家是其中一个角色。',['信息','每夜','主动'],2,true,'同阵营的相反角色组合','信息量大但需交叉验证；中毒时按格式给错'],
['snake_charmer','舞蛇人','Snake Charmer','townsfolk','good','每个夜晚，你要选择一名存活的玩家：如果你选中了恶魔，你和他交换角色和阵营，然后他中毒。',['阵营转变','角色变化','每夜','主动'],3,false,'无','选中恶魔则自己变恶魔；注意不能欺骗醉/毒者的阵营变化'],
['mathematician','数学家','Mathematician','townsfolk','good','每个夜晚，你会得知有多少名玩家的能力因为其他角色的能力而未正常生效。',['信息','每夜'],3,false,'0~玩家数-2 中除正确值以外的数字','能反推中毒/醉酒范围，是识破诺-达鲺与涡流的关键'],
['flowergirl','卖花女孩','Flowergirl','townsfolk','good','每个夜晚*，你会得知在今天白天时是否有恶魔投过票。',['信息','每夜','投票'],2,true,'是/否，与正确值相反','恶魔为自保常不投票；与城镇公告员互补'],
['town_crier','城镇公告员','Town Crier','townsfolk','good','每个夜晚*，你会得知在今天白天时是否有爪牙发起过提名。',['信息','每夜','提名'],2,true,'是/否，与正确值相反','结合卖花女孩判断提名者身份'],
['oracle','神谕者','Oracle','townsfolk','good','每个夜晚*，你会得知有多少名死亡的玩家是邪恶的。',['信息','每夜'],1,true,'0~合理最大邪恶死亡数中除正确值以外的数字','信息稳定，适合新手；可帮助判断恶魔是否已死'],
['savant','博学者','Savant','townsfolk','good','每个白天，你可以私下询问说书人以得知两条信息：一个是正确的，一个是错误的。',['信息','拜访说书人','白天'],2,true,'两条均错误','由说书人创作一真一假，不能超出能力范围；适合活跃提问的老手'],
['seamstress','女裁缝','Seamstress','townsfolk','good','每局游戏限一次，在夜晚时，你可以选择除你以外的两名玩家：你会得知他们是否为同一阵营。',['信息','限次','主动'],2,true,'是/否，与正确值相反','一次性阵营确认，时机很关键'],
['philosopher','哲学家','Philosopher','townsfolk','good','每局游戏限一次，在夜晚时，你可以选择一个善良角色：你获得该角色的能力。如果这个角色在场，他醉酒。',['获得能力','醉酒','限次'],3,false,'无','获得的能力按该角色原本顺序行动；会让在场同角色醉酒'],
['artist','艺术家','Artist','townsfolk','good','每局游戏限一次，在白天时，你可以私下询问说书人一个是非问题，你会得知该问题的答案。',['信息','拜访说书人','限次','白天'],2,true,'是/否，与正确值相反，极少数可答“我不知道”','可问关于任何事的是非题；说书人诚实但不必透露身份'],
['juggler','杂耍艺人','Juggler','townsfolk','good','在你的首个白天，你可以公开猜测任意玩家的角色最多五次。在当晚，你会得知猜测正确的角色数量。',['公开','信息','首夜/首日'],2,true,'0~5 中除正确值外的数字，通常不超过实际猜测数','公开触发能力；伪装者同样可宣称使用',{publicAbility:{trigger:'first_day',action:'juggler'}}],
['sage','贤者','Sage','townsfolk','good','如果恶魔杀死了你，在当晚你会被唤醒并得知两名玩家，其中一名是杀死你的那个恶魔。',['信息','死亡触发'],2,true,'两名均不是杀死你的恶魔','死亡后提供关键指认；中毒时给错'],
['mutant','畸形秀演员','Mutant','outsider','good','如果你“疯狂”地证明自己是外来者，你可能被处决。',['疯狂','风险','被动'],3,false,'无','疯狂规则：须努力说服他人自己是外来者，否则可能被处决'],
['sweetheart','心上人','Sweetheart','outsider','good','当你死亡时，会有一名玩家开始醉酒。',['醉酒','死亡触发'],3,false,'无','死亡后指定一人醉酒；与女巫诅咒配合威胁大'],
['barber','理发师','Barber','outsider','good','如果你死亡，在当晚恶魔可以选择两名玩家（不能选择其他恶魔）交换角色。',['角色变化','死亡触发'],3,false,'无','死亡后给恶魔换角色的机会，可制造身份混乱'],
['klutz','呆瓜','Klutz','outsider','good','当你得知你死亡时，你要公开选择一名存活的玩家：如果他是邪恶的，你的阵营落败。',['公开','风险','胜利条件','死亡触发'],3,false,'无','公开触发能力；死亡瞬间做高压力抉择',{publicAbility:{trigger:'on_death',action:'klutz'}}],
['evil_twin','镜像双子','Evil Twin','minion','evil','你与一名对立阵营的玩家互相知道对方是什么角色。如果其中善良玩家被处决，邪恶阵营获胜。如果你们都存活，善良阵营无法获胜。',['胜利条件','信息','首夜'],3,false,'得知对应玩家和错误角色，或非对应玩家和任意角色','强压制：双方都活时善良不能赢；需 Benjamin 式谨慎处理处决'],
['witch','女巫','Witch','minion','evil','每个夜晚，你要选择一名玩家：如果他明天白天发起提名，他死亡。如果只有三名存活的玩家，你失去此能力。',['进攻','每夜','提名'],3,false,'无','诅咒可公开暗示以吓阻提名；3人局失效'],
['cerenovus','洗脑师','Cerenovus','minion','evil','每个夜晚，你要选择一名玩家和一个善良角色。他明天白天和夜晚需要“疯狂”地证明自己是这个角色，不然他可能被处决。',['疯狂','每夜','扰乱'],3,false,'无','疯狂不等于撒谎，是努力说服；未照做可被处决'],
['pit_hag','麻脸巫婆','Pit-Hag','minion','evil','每个夜晚*，你要选择一名玩家和一个角色，如果该角色不在场，他变成该角色。如果因此创造了一个恶魔，当晚的死亡由说书人决定。',['角色变化','设置调整','每夜'],3,false,'无','可创造新恶魔或外来者，需严格控制设置调整与平衡'],
['fang_gu','方古','Fang Gu','demon','evil','每个夜晚*，你要选择一名玩家：他死亡。被该能力杀死的外来者改为变成邪恶的方古且你代替他死亡，但每局游戏仅能成功转化一次。[+1外来者]',['击杀','阵营转变','每夜'],3,false,'无','[+1外来者]；转化外来者后恶魔换位，追猎变成一场追逐',{setupModifier:{outsider:1,townsfolk:-1}}],
['vigormortis','亡骨魔','Vigormortis','demon','evil','每个夜晚*，你要选择一名玩家：他死亡。被你杀死的爪牙保留他的能力，且与他邻近的两名镇民之一中毒。[-1外来者]',['击杀','中毒','每夜'],3,false,'无','[-1外来者]；杀爪牙可让其继续行动并毒两名镇民',{setupModifier:{outsider:-1,townsfolk:1}}],
['no_dashii','诺-达鲺','No Dashii','demon','evil','每个夜晚*，你要选择一名玩家：他死亡。与你邻近的两名镇民中毒。',['击杀','中毒','每夜'],3,false,'无','两侧镇民持续中毒；识破中毒来源即可定位恶魔'],
['vortox','涡流','Vortox','demon','evil','每个夜晚*，你要选择一名玩家：他死亡。镇民玩家的能力都会产生错误信息。如果白天没人被处决，邪恶阵营获胜。',['击杀','信息误导','胜利条件','每夜'],3,false,'无','所有镇民信息全假，玩家需反向推理；白天必须处决'],
];
const ALL = [...TB, ...BMR, ...SNV];

const SETUP_7_15 = {
  '7':{townsfolk:5,outsider:0,minion:1,demon:1},'8':{townsfolk:5,outsider:1,minion:1,demon:1},
  '9':{townsfolk:5,outsider:2,minion:1,demon:1},'10':{townsfolk:7,outsider:0,minion:2,demon:1},
  '11':{townsfolk:7,outsider:1,minion:2,demon:1},'12':{townsfolk:7,outsider:2,minion:2,demon:1},
  '13':{townsfolk:9,outsider:0,minion:3,demon:1},'14':{townsfolk:9,outsider:1,minion:3,demon:1},
  '15':{townsfolk:9,outsider:2,minion:3,demon:1}
};
const TB_SETUP = { '5':{townsfolk:3,outsider:0,minion:1,demon:1}, '6':{townsfolk:3,outsider:1,minion:1,demon:1}, ...SETUP_7_15 };

function toChar(row) {
  const [id,name,en,type,alignment,ability,funcs,difficulty,newbieSafe,misinfo,notes,extra={}] = row;
  return { id, name, en, type, alignment, ability, functions: funcs, difficulty, newbieSafe,
    misinfoFormat: misinfo, notes, setupModifier: extra.setupModifier || null,
    publicAbility: extra.publicAbility || null, script: extra.script };
}
function writeScript(meta, rows, setup, nightOrder, suggested) {
  const characters = {};
  rows.forEach(r => { characters[r[0]] = toChar([...r, { script: meta.id }]); });
  const obj = { ...meta, setup, characters, nightOrder, suggestedSetups: suggested,
    rules: {
      goodWin: '场上没有存活的恶魔（特殊角色可能改变胜负条件）',
      evilWin: '场上仅剩两名存活玩家（特殊角色可能改变胜负条件）',
      voteThreshold: '得票达到存活人数一半（向上取整）且唯一最高才会被处决，平票不处决',
      deadPlayers: '死亡玩家仍可发言、私聊与投票，但只剩一次幽灵票；死亡玩家角色不公开',
      storytellerNeutrality: '说书人不参与玩家私聊，不透露任何玩家身份，仅对新人提供基础策略建议'
    } };
  fs.writeFileSync(path.join(SCRIPTS, meta.id + '.json'), JSON.stringify(obj, null, 2), 'utf8');
  return obj;
}

const tb = writeScript(
  { id:'trouble_brewing', name:'暗流涌动', en:'Trouble Brewing', difficulty:'入门',
    description:'官方入门剧本。只含小恶魔一名恶魔，信息、误导与牺牲机制清晰，最适合新手与 AI 全自动带局。',
    minPlayers:5, maxPlayers:15 },
  TB, TB_SETUP,
  {
    first:[
      ['minion_group','所有爪牙互认并得知恶魔'],['poison','投毒者下毒'],['imp_info','小恶魔得知爪牙与不在场善良角色'],
      ['washerwoman','洗衣妇获取信息'],['librarian','图书管理员获取信息'],['investigator','调查员获取信息'],
      ['chef','厨师获取信息'],['empath','共情者获取信息'],['fortune_teller','占卜师选择两人'],
      ['butler','管家选择主人'],['spy','间谍查看全场魔典']
    ].map(([step,label])=>({step,label})),
    other:[
      ['poison','投毒者下毒'],['monk','僧侣选择守护目标'],['imp_kill','小恶魔选择击杀目标'],
      ['scarlet_woman','猩红女巫继任恶魔'],['ravenkeeper','渡鸦看守者查验身份'],
      ['undertaker','送葬者得知今日处决者身份'],['empath','共情者获取信息'],
      ['fortune_teller','占卜师选择两人'],['butler','管家选择主人'],['spy','间谍查看全场魔典']
    ].map(([step,label])=>({step,label}))
  },
  ['厨师、共情者、占卜师、送葬者、贞洁者、酒鬼（伪装调查员）、猩红女巫、小恶魔','Empath、Fortune Teller、Ravenkeeper、Slayer、Mayor、Saint、Poisoner、Imp','Washerwoman、Fortune Teller、Undertaker、Slayer、Virgin、Recluse、Spy、Imp']
);

const bmr = writeScript(
  { id:'bad_moon_rising', name:'黯月初升', en:'Bad Moon Rising', difficulty:'中等',
    description:'高死亡数剧本。恶魔与爪牙能造成额外死亡，善良方需要主动行动获取信息，需辨明「谁是怎么死的」。支持说书人裁定卡辅助带局。',
    minPlayers:7, maxPlayers:15 },
  BMR, SETUP_7_15,
  {
    first:[
      ['minion_group','所有爪牙互认并得知恶魔'],['lunatic_info','疯子认知覆盖（以为自己是恶魔）'],
      ['demon_info','恶魔得知爪牙与不在场善良角色'],['sailor','水手选择一人醉酒'],
      ['courtier','侍臣选择一个角色使其醉酒三昼夜'],['godfather','教父得知在场外来者'],
      ['grandmother','祖母得知一名善良玩家及其角色'],['poison','普卡使一名玩家中毒'],
      ['guide','黎明：宣告死亡与复活']
    ].map(([step,label])=>({step,label,guide:true})),
    other:[
      ['sailor','水手选择一人醉酒'],['innkeeper','旅店老板保护两人并使其一人醉酒'],
      ['courtier','侍臣（限一次）选择一个角色使其醉酒'],['gambler','赌徒猜测一名玩家的角色'],
      ['devils_advocate','魔鬼代言人选择处决免死者'],['lunatic_info','疯子模拟恶魔行动，恶魔获知'],
      ['exorcist','驱魔人选择目标（与昨夜不同）'],['poison','普卡下毒并结算上一名中毒者死亡'],
      ['imp_kill','僵怖/沙巴洛斯/珀执行夜间击杀'],['tinker','修补匠可能随机死亡'],
      ['grandmother','若祖母的孙子被恶魔杀死，祖母同死'],['chambermaid','侍女查验两人被唤醒数'],
      ['professor','教授（限一次）复活一名镇民'],['minstrel','若爪牙死于处决，除吟游诗人外全员醉酒'],
      ['guide','黎明：宣告死亡与复活']
    ].map(([step,label])=>({step,label,guide:true}))
  },
  ['赌徒、教授、吟游诗人、和平主义者、弄臣、修补匠、刺客、沙巴洛斯','赌徒、造谣者、侍女、祖母、修补匠、月之子、教父、僵怖','侍女、旅店老板、吟游诗人、驱魔人、弄臣、疯子、刺客、普卡']
);

const snv = writeScript(
  { id:'sects_and_violets', name:'梦殒春宵', en:'Sects & Violets', difficulty:'中等',
    description:'高信息量与逻辑逆推剧本。角色与阵营会变化，存在「疯狂」机制，恶魔可让所有镇民信息全假。支持说书人裁定卡辅助带局。',
    minPlayers:7, maxPlayers:15 },
  SNV, SETUP_7_15,
  {
    first:[
      ['minion_group','所有爪牙互认并得知恶魔'],['demon_info','恶魔得知爪牙与不在场善良角色'],
      ['clockmaker','钟表匠得知恶魔与爪牙最近距离'],['philosopher','哲学家获取一个善良角色能力'],
      ['poison','诺-达鲺使邻近两名镇民中毒'],['guide','黎明：宣告首夜无死亡']
    ].map(([step,label])=>({step,label,guide:true})),
    other:[
      ['snake_charmer','舞蛇人选择一名存活玩家'],['philosopher','哲学家获取能力'],
      ['poison','诺-达鲺/亡骨魔施加中毒'],['dreamer','筑梦师选择一名玩家'],
      ['flowergirl','卖花女孩得知恶魔是否投票'],['town_crier','城镇公告员得知爪牙是否提名'],
      ['oracle','神谕者得知死亡玩家中邪恶数量'],['seamstress','女裁缝（限一次）查验同阵营'],
      ['witch','女巫诅咒一名玩家'],['cerenovus','洗脑师指定疯狂身份'],
      ['pit_hag','麻脸巫婆改变一名玩家角色'],['imp_kill','恶魔执行夜间击杀'],
      ['sage','贤者死亡时得知两名玩家含恶魔'],['mathematician','数学家得知能力未生效人数'],
      ['guide','黎明：宣告死亡与复活']
    ].map(([step,label])=>({step,label,guide:true}))
  },
  ['钟表匠、神谕者、女裁缝、艺术家、杂耍艺人、呆瓜、女巫、诺-达鲺','舞蛇人、筑梦师、卖花女孩、博学者、理发师、呆瓜、麻脸巫婆、方古','钟表匠、数学家、城镇公告员、博学者、艺术家、心上人、女巫、诺-达鲺']
);

// 公开触发能力大全（含官方三剧本 + 实验性角色参考）
const publicAbilities = {
  'slayer': { script:'暗流涌动', role:'猎手', type:'镇民', trigger:'白天任意时刻', action:'选择一名玩家，若为恶魔则其死亡；每局限一次', canBluff:true },
  'virgin': { script:'暗流涌动', role:'贞洁者', type:'镇民', trigger:'首次被提名时', action:'若提名者为村民，提名者立即被处决，白天立刻结束', canBluff:true },
  'gossip': { script:'黯月初升', role:'造谣者', type:'镇民', trigger:'每个白天', action:'公开发表一个声明，若声明正确，当晚会有一名玩家死亡', canBluff:true },
  'moonchild': { script:'黯月初升', role:'月之子', type:'外来者', trigger:'得知自己死亡时', action:'公开选择一名存活玩家，若其为善良则当晚死亡', canBluff:true },
  'juggler': { script:'梦殒春宵', role:'杂耍艺人', type:'镇民', trigger:'首个白天', action:'公开猜测最多五名玩家的角色，当晚得知猜对数量', canBluff:true },
  'klutz': { script:'梦殒春宵', role:'呆瓜', type:'外来者', trigger:'得知自己死亡时', action:'公开选择一名存活玩家，若其为邪恶则善良阵营落败', canBluff:true },
  'artist': { script:'梦殒春宵', role:'艺术家', type:'镇民', trigger:'白天私聊', action:'每局限一次，私下问说书人一个是非问题并得到诚实回答', canBluff:false },
  'savant': { script:'梦殒春宵', role:'博学者', type:'镇民', trigger:'白天私聊', action:'每天私下获取两条信息，一真一假', canBluff:false },
  'experimental': [
    { role:'戏法师', type:'镇民', trigger:'白天公开', action:'猜测爪牙与恶魔是谁' },
    { role:'异教领袖', type:'镇民', trigger:'公开创建教派', action:'宣称自己是教主，白天可公开拉人' },
    { role:'落难少女', type:'外来者', trigger:'白天公开', action:'公开猜测谁是落难少女' },
    { role:'哥布林', type:'爪牙', trigger:'公开宣称', action:'宣称自己是哥布林，若无人提名你则邪恶获胜' },
    { role:'精神病患者', type:'爪牙', trigger:'白天公开', action:'公开选择一名玩家，令其必须提名或使用能力' }
  ]
};

const storytellerRules = {
  abilityCategories: ['拜访说书人','保护','暴露角色','处决','额外死亡','疯狂','复活','公开触发能力','获得能力','获取信息','互动干扰','角色变化','邻近','免死','能力效果干扰','认知覆盖','设置调整','死亡触发能力','特殊胜利失败条件','提名','投票','限次能力','阵营转变','中毒','醉酒'],
  publicAbilities,
  poisoningAndDrunkenness: {
    fourLayers: [
      '1. 触发条件与时机：不受中毒/醉酒影响。守鸦人中毒时被杀，依然会被唤醒。',
      '2. 玩家与说书人的交互：不受影响，仍会照常让玩家选择目标/提问。',
      '3. 说书人对玩家的信息反馈：受影响，必须合理欺骗，但信息格式不得超出该角色能力范围（共情者不会得知3，洗衣妇不会得知爪牙角色）。',
      '4. 对其他玩家或魔典/流程的影响：完全失效（醉酒的守夜人不会唤醒任何人）。'
    ],
    consistency: '同一玩家在同一能力上收到的假信息必须整局自洽；提前生成并写入假信息账本，避免前后矛盾。',
    neverDeceive: ['不得欺骗玩家其阵营或角色发生了变化（莽夫、异教领袖、舞蛇人等）；醉酒/中毒只影响信息反馈，不能伪造阵营转换。'],
    formatExamples: {
      '洗衣妇':'两名玩家+一个镇民角色，且这两名玩家都不是该镇民',
      '图书管理员':'两名玩家+一个外来者角色，或「本局没有外来者」',
      '调查员':'两名玩家+一个爪牙角色，或「本局没有爪牙」',
      '厨师':'0~合理最大相邻邪恶对数中的另一个数字',
      '共情者':'0~2 中除正确数字外的数字',
      '占卜师':'是/否，与正确结果相反（含干扰项与隐士判定）',
      '送葬者':'除今日处决者真实角色外的任意角色',
      '渡鸦看守者':'除被查验者真实角色外的任意角色',
      '间谍':'与真实魔典不一致但整体合理的魔典',
      '神谕者':'0~合理最大邪恶死亡数中的另一个数字',
      '钟表匠':'1~(总人数-爪牙数+1)/2 中除正确值外的数字',
      '数学家':'0~玩家数-2 中除正确值外的数字',
      '侍女':'0~2 中除正确值外的数字',
      '杂耍艺人':'0~5 中除正确值外的数字，通常不超过实际猜测数',
      '艺术家':'是/否，与正确值相反，极少数可答「我不知道」',
      '博学者':'两条均错误的限定格式信息'
    }
  },
  setupPrinciples: [
    '先按人数表锁定村民/外来者/爪牙/恶魔数量，再处理男爵、酒鬼、方古、教父等 [设置调整] 角色，最后总数必须等于玩家数。',
    '控制首夜信息位：8-12人局里，洗衣妇/图书管理员/调查员/厨师这类一次性首夜信息位不宜同时出现过多，否则善良方开局即可拼出真相。',
    '避免高威胁组合堆叠：占卜师与共情者同时场对邪恶压力极大；调查员会直接锁定爪牙，通常需要用隐士或假信息对冲。',
    '高神威胁排序（恶魔优先击杀顺序参考）：僧侣 > 占卜师 > 共情者 > 送葬者 > 猎手 > 贞洁者 > 渡鸦看守者 > 镇长 > 士兵。不要在同一板堆入过多高神。',
    '保护位与进攻位配比：暗流涌动通常 1-2 保护、1-2 进攻、3-5 信息；黯月初升因高死亡数需 2-3 保护；梦殒春宵信息极多，应侧重扰乱与控制。',
    '座次约束：避免邪恶玩家恰好坐在共情者两侧；厨师 adjacencies 与钟表匠距离都会受座次影响，配角后应给说书人座次建议。',
    '新手画像：优先分配规则简单、新手友好角色（洗衣妇、厨师、共情者、猎手、士兵、送葬者、弄臣、神谕者）；避开酒鬼、管家、圣徒、投毒者、恶魔、疯子、 mathematicians 类高认知负担角色。',
    '扶车原则：说书人应帮助当前弱势阵营，尽量把对局拖到最后一两个白天；若不确定帮谁，优先轻微偏帮邪恶；但不可破坏规则或事后补偿失误。'
  ],
  conduct: [
    '说书人不是绝对公平的上帝，而是裁判兼平衡者；公开回答时使用玩家名字而非角色名，避免暴露身份。',
    '说书人不参与玩家私聊，不主动为邪恶阵营建群或出主意；只解答规则、能力裁定、本人角色状态，策略建议仅限新人。',
    '玩家可任意发言与谎报身份；伪造公开触发能力时，说书人须配合表演，让「无事发生」无法自证。',
    '死亡玩家的角色永不公开，仍可发言并保留一次幽灵票。',
    '说书人犯错后继续主持，不给另一阵营私下补偿，避免玩家倒推错误来源。',
    '说书人可被玩家私下提问；任何回答都不得泄露其他玩家身份、阵营或夜间行动对象。'
  ]
};

const roles = ALL.map(toChar);
fs.writeFileSync(path.join(KNOWLEDGE,'roles.json'), JSON.stringify({
  version:'1.0', source:'官方三大剧本（暗流涌动/黯月初升/梦殒春宵）与钟楼百科公开资料整理',
  count:roles.length, scripts:['trouble_brewing','bad_moon_rising','sects_and_violets'], roles
}, null, 2), 'utf8');
fs.writeFileSync(path.join(KNOWLEDGE,'storyteller_rules.json'), JSON.stringify(storytellerRules, null, 2), 'utf8');

console.log(`生成完成：${roles.length} 个角色、3 个官方剧本、说书人规则知识库`);
console.log('分布：', ['trouble_brewing','bad_moon_rising','sects_and_violets'].map(id => {
  const s = JSON.parse(fs.readFileSync(path.join(SCRIPTS, id+'.json'),'utf8'));
  return `${s.name} ${Object.keys(s.characters).length} 角色`;
}).join(' / '));
