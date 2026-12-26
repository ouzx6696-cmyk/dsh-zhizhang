/**
 * 番茄长篇规则与阈值唯一事实源（SSOT，浏览器安全、零 node:* 依赖）：
 * 经 24 本完本畅销书 / 27,000+ 章标定的检测基线：
 * - 12 条一阶套话、20 条高区分度 AI 腔调词、23 条加权二阶密度词、AI 坍缩名（含陆沉典故豁免）；
 * - 20 个标准诊断码（卫生八项、生命力十二项），另兼容历史 modal_flat；
 * - 三级题材半文言上限（15 / 40 / 80）、宽段长白名单、声线基准卡与漂移/接缝同质阈值；
 * - 汉字与番茄双口径计字（排除纯分隔线）。
 */
import type { BookPace } from "./pace.js";

export type DiagnosticTrack = "hygiene" | "vitality";
export const DIAGNOSTIC_RULE_VERSION = "2.0.0";

export const HYGIENE_CODES = [
  "first_order_cliche",
  "ai_tone_density",
  "second_order_density",
  "symmetric_cliche",
  "dash_dense",
  "para_brick_wall",
  "ai_collapsed_name",
  "fourth_wall",
] as const;

export type HygieneCode = (typeof HYGIENE_CODES)[number];

export const VITALITY_CODES = [
  "para_thick",
  "colloq_dehydration",
  "semi_classical_hardening",
  "low_dialogue_share",
  "dash_overuse",
  "cliche_cross_repeat",
  "excl_overuse",
  "flavor_clash",
  "telegraph_staccato",
  "report_list_style",
  "mech_swap_repeat",
  "ledger_in_prose",
] as const;

export type VitalityCode = (typeof VITALITY_CODES)[number] | "modal_flat";

export const ALL_DIAGNOSTIC_CODES = [...HYGIENE_CODES, ...VITALITY_CODES] as const;
export type DiagnosticCode = HygieneCode | VitalityCode;

export interface DiagnosticCodeMeta {
  readonly code: DiagnosticCode;
  readonly track: DiagnosticTrack;
  readonly label: string;
  readonly fixHint: string;
}

export const DIAGNOSTIC_META: Readonly<Record<DiagnosticCode, DiagnosticCodeMeta>> = {
  flavor_clash: {
    code: "flavor_clash",
    track: "vitality",
    label: "风味冲突",
    fixHint: "对照作者约定和说话人身份，保留有意的反差与例外。",
  },
  telegraph_staccato: {
    code: "telegraph_staccato",
    track: "vitality",
    label: "连续电报句",
    fixHint: "实读动作间的因果，必要时合回自然句群，保留急停、交锋和短收。",
  },
  report_list_style: {
    code: "report_list_style",
    track: "vitality",
    label: "报告式罗列",
    fixHint: "让利害相关者通过行动作选择。保留人物宣读的清单与规则。",
  },
  mech_swap_repeat: {
    code: "mech_swap_repeat",
    track: "vitality",
    label: "机械替换复读",
    fixHint: "逐处听动作和语气是否重复，保留人物口头禅与有意回环。",
  },
  ledger_in_prose: {
    code: "ledger_in_prose",
    track: "vitality",
    label: "台账入文",
    fixHint: "核对是否误贴创作台账。保留参与冲突的账本、金额与面板。",
  },
  first_order_cliche: {
    code: "first_order_cliche",
    track: "hygiene",
    label: "一阶套话",
    fixHint: "删掉生理/群体套话，改写具体物件动作或感官反应",
  },
  ai_tone_density: {
    code: "ai_tone_density",
    track: "hygiene",
    label: "AI 腔调偏密",
    fixHint: "清除模板腔调词，换回活人说书语序与具体动作",
  },
  second_order_density: {
    code: "second_order_density",
    track: "hygiene",
    label: "二阶词过密",
    fixHint: "压低「猛地/骤然/冷笑」等高频过渡副词，用动作直连推进",
  },
  symmetric_cliche: {
    code: "symmetric_cliche",
    track: "hygiene",
    label: "对称解释句",
    fixHint: "砍掉高频「不是…而是 / 与其说…不如说」，直接演出现场选择",
  },
  dash_dense: {
    code: "dash_dense",
    track: "hygiene",
    label: "夹注破折号偏密",
    fixHint: "成对夹注破折号改句号、逗号或自然停顿（保留对话打断）",
  },
  para_brick_wall: {
    code: "para_brick_wall",
    track: "hygiene",
    label: "极端砖块墙",
    fixHint: "按动作、视线、对话与转折拆轻段，清除百字砖块",
  },
  ai_collapsed_name: {
    code: "ai_collapsed_name",
    track: "hygiene",
    label: "AI 坍缩名",
    fixHint: "换生活化姓名（既有角色可加入忽略名单）",
  },
  fourth_wall: {
    code: "fourth_wall",
    track: "hygiene",
    label: "破第四面墙",
    fixHint: "清除正文与台词中的章节元数据与工程章号泄漏",
  },
  para_thick: {
    code: "para_thick",
    track: "vitality",
    label: "段均偏厚",
    fixHint: "幕末复盘拆厚段，压低 ≥80 字长段占比，贴近本书 L0 基线",
  },
  colloq_dehydration: {
    code: "colloq_dehydration",
    track: "vitality",
    label: "口语结构偏干",
    fixHint: "还原白话语序，顺人物脾气补叙事垫词与口语节奏",
  },
  modal_flat: {
    code: "modal_flat",
    track: "vitality",
    label: "活人口气偏平",
    fixHint: "顺角色性格点缀自然语气词与吐槽（打戏不强塞）",
  },
  semi_classical_hardening: {
    code: "semi_classical_hardening",
    track: "vitality",
    label: "半文言压词偏高",
    fixHint: "按题材档位控密度，删连串「闻言/沉声道/默然颔首」",
  },
  low_dialogue_share: {
    code: "low_dialogue_share",
    track: "vitality",
    label: "对话/交互偏少",
    fixHint: "先核是否漏打引号，再砍长段独白补互呛与抢话",
  },
  dash_overuse: {
    code: "dash_overuse",
    track: "vitality",
    label: "破折号偏密",
    fixHint: "过密破折号改为逗号或句号停顿",
  },
  cliche_cross_repeat: {
    code: "cliche_cross_repeat",
    track: "vitality",
    label: "跨章套话复读",
    fixHint: "跨幕复读套话换新感官意象，避免连章重复",
  },
  excl_overuse: {
    code: "excl_overuse",
    track: "vitality",
    label: "感叹号过密",
    fixHint: "压回句号与平实停顿，感叹号留给真实情绪引爆点",
  },
};

export const FIRST_ORDER_PATTERNS = [
  "指节(?:微微|都|已经)?(?:发白|泛白)",
  "瞳孔(?:微缩|骤缩|微微(?:一缩|收缩))",
  "喉结(?:上下)?滚动",
  "(?:嘴角|唇角)(?:微微)?勾起一抹",
  "唇角(?:微微)?勾起",
  "唇角一勾",
  "空气(?:仿佛|似乎|好像)?(?:在这一刻)?(?:都)?凝固",
  "倒(?:吸|抽)一口(?:凉气|冷气)",
  "炸开?了锅",
  "鸦雀无声",
  "惨白如纸",
  "呼吸微窒",
] as const;

export const AI_TONE_PATTERNS = [
  "仿佛在这一刻",
  "一股难以",
  "不容置疑",
  "却清晰地",
  "淡淡地说道",
  "难以言喻",
  "难以名状",
  "一字一顿",
  "久久(?:回不过神|没有)",
  "细密的冷汗",
  "冷汗浸透",
  "镀上了?一层",
  "四肢百骸",
  "拉开(?:了)?序幕",
  "命运的齿轮",
  "心中涌起",
  "强压下",
  "漏了半拍",
  "不(?:仅仅|只)是[^。！？\\n]{1,16}更是",
  "一抹[^。！？\\n]{0,6}弧度",
] as const;

export const SECOND_ORDER_CLICHES = [
  "猛地",
  "骤然",
  "冷笑",
  "瞬间",
  "闪过一丝",
  "眼中闪过",
  "深吸一口气",
  "意味深长",
  "下一秒",
  "就在这时",
  "洒落",
  "挑眉",
  "眼皮一跳",
  "从牙缝里挤出",
  "恰在此时",
  "慢条斯理",
  "双腿一软",
  "双膝一软",
  "筛糠",
  "心头一震",
  "心头一颤",
  "心头一紧",
  "心头一跳",
] as const;

export const SECOND_ORDER_WEIGHTS: Readonly<Record<string, number>> = {
  瞬间: 0.5,
  就在这时: 0.5,
  深吸一口气: 0.5,
  眼中闪过: 0.5,
  下一秒: 0.5,
};

export const AI_COLLAPSED_NAMES = [
  "陆沉",
  "林渊",
  "沈砚",
  "苏清雪",
  "顾霆琛",
  "老周",
  "老许",
  "建国",
  "德海",
  "阿彪",
  "林小满",
  "苏小满",
  "沈小满",
  "姜小满",
  "何小满",
  "冯小满",
  "陈小满",
  "周小满",
] as const;

const XIAOMAN_SURNAMES =
  "赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜" +
  "戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳唐罗薛雷" +
  "贺倪汤殷毕安常于傅齐康余顾孟黄萧尹姚邵汪毛狄宋熊纪舒屈项祝董梁杜" +
  "阮季江童颜郭梅盛林钟徐邱高夏蔡田胡凌霍卢莫房丁邓洪左石崔程裴陆";

export const XIAOMAN_NAME_RE = new RegExp(`[${XIAOMAN_SURNAMES}]小满`);
export const LUCHEN_IDIOM_RE = /(?:神州|中原|九州|华夏|江左|赤县|天下|百年)陆沉/g;
export const SYMMETRIC_CLICHE_RE = /不是[^。！？\n]{1,20}而是|与其说[^。！？\n]{1,20}不如说/g;
export const FOURTH_WALL_RE = new RegExp(
  "(?<!宪法)(?<!刑法)(?<!民法)(?<!民法典)(?<!法规)(?<!条例)(?<!通则)" +
    "(?<!》)(?<!书)(?<!志)(?<!传)(?<!经)(?<!集)(?<!史)(?<!典)(?<!录)" +
    "第[一二三四五六七八九十百千万0-9]+(?:章(?!程|节|法|礼|规)|卷(?!宗|帙|轴))" +
    "|上一幕|承接上章|上一章|下一章|过渡水章" +
    "|(?:第\\s*|(?:详见|参见|承接|回顾|参考|见)\\s*)[Cc]\\d{3,5}(?!\\d)" +
    "|[（(\\[【]\\s*[Cc]\\d{3,5}(?:\\s*[-–~～]\\s*[Cc]\\d{3,5})?\\s*[）)\\]】]" +
    "|(?<![A-Za-z0-9])[Cc]\\d{3,5}(?!\\d)\\s*(?:章|的?(?:伏笔|铺垫)|记下|写过|提到|说过|埋下|(?:中|里)[^。！？\\n]{0,4}(?:提到|写过|说过|埋下))",
  "g",
);
export const UI_INTERACTION_RE = /【[^】\n]{2,}】/;
export const NON_STORY_TITLE_RE = /感言|卷末总结|请假|作者的话|作者有话说|单章通知|后记/;
export const PAIRED_DASH_RE = /——[^——\n]{2,40}——/g;
export const DASH_RE = /——/g;
export const EXCL_RE = /[!！]/g;

export const STRUCT_COLLOQ_RE = /[了的着]/g;
export const MODAL_COLLOQ_RE = /[吧呢啊嘛呀呗哦哎嗯嘿哈咋]/g;

export const SEMI_CLASSICAL_TERMS = [
  "复又",
  "登时",
  "未几",
  "旋即",
  "须臾",
  "俄顷",
  "陡然",
  "倏地",
  "竟至",
  "然则",
  "盖因",
  "岂料",
  "径自",
  "默然",
  "颔首",
  "微哂",
  "置若罔闻",
  "未置可否",
  "少顷",
  "闻言",
  "微蹙",
  "敛眉",
  "沉声道",
  "淡淡道",
  "冷然",
] as const;

const SEMI_CLASSICAL_SINGLE_PATTERNS = [
  "(?<![未顺不])遂",
  "乃(?!至)",
  "(?<!不)亦(?!乐)",
  "颇",
  "甚(?!至|么)",
  "岂",
  "(?<!比比)(?<!俯拾)(?<!草木)(?<!啼笑)皆(?!大欢喜|非)",
] as const;

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const SEMI_CLASSICAL_RE = new RegExp(
  [
    ...[...SEMI_CLASSICAL_TERMS]
      .sort((a, b) => b.length - a.length)
      .map((term) => escapeRegexLiteral(term)),
    ...SEMI_CLASSICAL_SINGLE_PATTERNS,
  ].join("|"),
  "g",
);

export const FIRST_ORDER_RE = new RegExp(FIRST_ORDER_PATTERNS.join("|"), "g");
export const AI_TONE_RE = new RegExp(AI_TONE_PATTERNS.join("|"), "g");
export const SECOND_ORDER_RE = new RegExp(
  [...SECOND_ORDER_CLICHES]
    .sort((a, b) => b.length - a.length)
    .map((term) => escapeRegexLiteral(term))
    .join("|"),
  "g",
);
export const AI_NAMES_RE = new RegExp(
  [...AI_COLLAPSED_NAMES.map((n) => escapeRegexLiteral(n)), XIAOMAN_NAME_RE.source].join("|"),
  "g",
);

// Calibrated dual-track thresholds (SSOT)
export const HYGIENE_FIRST_ORDER_MIN = 2;
export const HYGIENE_AI_TONE_PER_1K = 1.5;
export const HYGIENE_SECOND_ORDER_PER_1K = 3.0;
export const HYGIENE_SYMMETRIC_MIN = 3;
export const HYGIENE_PAIRED_DASH_MIN = 3;
export const HYGIENE_BRICK_AVG_FAST = 55.0;
export const HYGIENE_BRICK_AVG_WIDE = 60.0;
export const HYGIENE_BRICK_GT100_PCT = 15.0;
export const HYGIENE_BRICK_GE80_PCT = 40.0;

export const VITALITY_AVG_PARA_FAST = 48.0;
export const VITALITY_AVG_PARA_WIDE = 52.0;
export const VITALITY_WIDE_GE80_AVG_MIN = 44.0;
export const VITALITY_WIDE_GE80_PCT = 14.0;
export const VITALITY_STRUCT_MIN = 25.0;
export const VITALITY_MODAL_MIN = 0.0;
export const VITALITY_SEMI_MAX_MODERN = 15.0;
export const VITALITY_SEMI_MAX_DEFAULT = 40.0;
export const VITALITY_SEMI_MAX_ARCHAIC = 80.0;
export const VITALITY_DIALOGUE_MIN = 10.0;
export const VITALITY_DASH_PER_1K = 3.5;
export const VITALITY_DASH_MIN_COUNT = 6;
export const VITALITY_EXCL_PER_1K = 25.0;
export const VITALITY_EXCL_MIN_COUNT = 22;
export const CROSS_CLICHE_WINDOW = 10;
export const CROSS_CLICHE_MIN_CHAPTERS = 2;

export const VOICE_BASELINE_MIN_CHAPTERS = 10;
export const VOICE_BASELINE_WINDOW = 10;
export const VOICE_BASELINE_MIN_HAN = 3000;
export const TAKEOVER_PUBLISHED_MIN = 20;

export const SEAM_TIME_JUMP_RE =
  /^(?:次日|第二天|第三天|翌日|转眼(?:间|之间)?|一转眼|几天后|数日后|两日后|三日后|三天后|一周后|半个月后|不知过了多久)/;
export const SEAM_TEMPLATE_END_RE = /才刚刚开始|命运的齿轮|山雨欲来|暗流涌动|拭目以待/;
export const SEAM_TIME_JUMP_MIN_RUN = 3;

export const DRIFT_AVG_PARA_MIN = 42.0;
export const DRIFT_AVG_PARA_DELTA = 6.0;
export const DRIFT_STRUCT_MAX = 38.0;
export const DRIFT_STRUCT_DELTA = -8.0;
export const DRIFT_MODAL_MAX = 1.2;
export const DRIFT_MODAL_DELTA = -1.0;

export const L0_SAMPLE_AVG_PARA_MAX = 50.0;
export const L0_SAMPLE_STRUCT_MIN = 25.0;

export const ARCHAIC_GENRE_HINTS = [
  "修仙",
  "仙侠",
  "古言",
  "古风",
  "宫斗",
  "宅斗",
  "古典",
  "武侠",
  "种田",
  "世情",
] as const;
export const HYBRID_GENRE_HINTS = [
  "高武",
  "玄幻",
  "奇幻",
  "历史",
  "架空",
  "异能",
  "灵异",
  "克苏鲁",
  "无限",
  "诸天",
] as const;
export const MODERN_GENRE_HINTS = [
  "都市",
  "现代",
  "职场",
  "校园",
  "悬疑",
  "规则",
  "科幻",
  "末世",
] as const;
export const WIDE_PARA_GENRE_HINTS = ["历史", "古风", "古言", "世情"] as const;

export const HAN_RUN_RE = /[\u3007\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const EXTRA_FQ_RUN_RE =
  /[\u3001-\u303f\uff01-\uff5e0-9A-Za-z—…·“”‘’「」『』《》〈〉【】（）().,!?;:\-'"]+/g;
export const SEPARATOR_LINE_RE = /^[ \t]*([-=*_~])\1{9,}[ \t]*$/gm;
export const SCENE_BREAK_RE =
  /^\s*(?:(?:[*＊]\s*){3,}|(?:-\s*){3,}|(?:※\s*)+|—{4,}|={4,}|~{4,})\s*$/;

export function semiClassicalLimit(genre?: string): number {
  const g = (genre ?? "").trim();
  if (!g) return VITALITY_SEMI_MAX_DEFAULT;
  if (ARCHAIC_GENRE_HINTS.some((k) => g.includes(k))) return VITALITY_SEMI_MAX_ARCHAIC;
  if (HYBRID_GENRE_HINTS.some((k) => g.includes(k))) return VITALITY_SEMI_MAX_DEFAULT;
  if (MODERN_GENRE_HINTS.some((k) => g.includes(k))) return VITALITY_SEMI_MAX_MODERN;
  return VITALITY_SEMI_MAX_DEFAULT;
}

export function isWideParagraphMode(pace?: BookPace, genre?: string): boolean {
  if (pace === "steady" || pace === "slow") return true;
  const g = (genre ?? "").trim();
  return g.length > 0 && WIDE_PARA_GENRE_HINTS.some((k) => g.includes(k));
}

export function isIgnoredAiName(name: string, ignored: ReadonlySet<string>): boolean {
  return ignored.has(name) || (name.endsWith("小满") && ignored.has("小满"));
}

export function isLuchenIdiomHit(line: string, matchIndex: number, matchText: string): boolean {
  if (matchText !== "陆沉") return false;
  const matchEnd = matchIndex + matchText.length;
  LUCHEN_IDIOM_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LUCHEN_IDIOM_RE.exec(line)) !== null) {
    if (m.index <= matchIndex && matchEnd <= m.index + m[0].length) {
      return true;
    }
  }
  return false;
}

export function countHan(text: string): number {
  if (!text) return 0;
  return text.length - text.replace(HAN_RUN_RE, "").length;
}

export function countHanAndFanqie(text: string): { han: number; fanqie: number } {
  if (!text) return { han: 0, fanqie: 0 };
  const cleaned = text.replace(SEPARATOR_LINE_RE, "");
  const rem = cleaned.replace(HAN_RUN_RE, "");
  const han = cleaned.length - rem.length;
  const fanqie = han + (rem.length - rem.replace(EXTRA_FQ_RUN_RE, "").length);
  return { han, fanqie };
}

export function isSeparatorOrSceneBreak(line: string): boolean {
  const s = line.trim();
  if (!s) return true;
  SEPARATOR_LINE_RE.lastIndex = 0;
  if (SEPARATOR_LINE_RE.test(s)) return true;
  return SCENE_BREAK_RE.test(s);
}
