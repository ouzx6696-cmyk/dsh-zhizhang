export interface SymptomTechniqueEntry {
  symptom: string;
  rootCause: string;
  cardIds: readonly string[];
  methodHint: string;
}

export const SYMPTOM_TECHNIQUE_INDEX: readonly SymptomTechniqueEntry[] = [
  {
    symptom: "开头不抓人",
    rootCause: "读者没看清眼下具体处境、外部倒计时与最想要的结果",
    cardIds: [
      "tech-open-01",
      "tech-open-02",
      "tech-open-03",
      "tech-open-04",
      "tech-open-07",
      "tech-open-08",
    ],
    methodHint: "快爽前300字亮数字账单、外置危机或立死规矩；查看 write-chapter 与 rhythm",
  },
  {
    symptom: "主角没魅力",
    rootCause: "缺少基于现实处境的主动选择、自救动作，或缺少带伤立场与降格反差",
    cardIds: ["tech-open-05", "tech-open-06", "tech-gold-06", "tech-foe-08", "tech-rel-03"],
    methodHint: "补足处境、先自救动作、个人底线与立威后的生活态反差",
  },
  {
    symptom: "能力沦为装饰",
    rootCause: "金手指或手艺没亲自改变冲突结果，也未设置小增量与新局限",
    cardIds: [
      "tech-gold-01",
      "tech-gold-02",
      "tech-gold-03",
      "tech-gold-04",
      "tech-gold-05",
      "tech-gold-07",
    ],
    methodHint: "执行删除检验：删掉这一拍局面是否照样演下去；补足节点小增量与杀招首秀代价",
  },
  {
    symptom: "对手降智、破局太轻",
    rootCause: "对手没按自身利害与可见信息主动出手，胜负缺规则依据与实债锚点",
    cardIds: [
      "tech-foe-01",
      "tech-foe-02",
      "tech-foe-03",
      "tech-foe-04",
      "tech-foe-05",
      "tech-foe-07",
      "tech-foe-09",
      "tech-rule-01",
    ],
    methodHint: "给核心对手写明已知处境、具体仇恨账本与用对方规矩反制的回合",
  },
  {
    symptom: "爽点发虚、进展乏力",
    rootCause: "回报停在播报和震惊上，未被在场使用、翻旧账公开或换来实利",
    cardIds: [
      "tech-pay-01",
      "tech-pay-02",
      "tech-pay-03",
      "tech-pay-04",
      "tech-pay-05",
      "tech-pay-07",
      "tech-rule-04",
    ],
    methodHint: "压实利害者微反应与公共舞台，先翻旧账再隔门晒，顺手落袋筹码",
  },
  {
    symptom: "规则局平庸、信息差没咬合",
    rootCause: "规则一股脑早早宣读，缺少晚放细节、判定标准争夺与双层拆秘",
    cardIds: ["tech-rule-02", "tech-rule-03", "tech-rev-04", "tech-rev-05"],
    methodHint: "晚放半拍规则条款，扣紧判定边界，用具体动作与数字代替直接解说",
  },
  {
    symptom: "中段重复、换皮疲软",
    rootCause: "上一轮结果没改变下一轮起步条件，连着几幕结构同构或缺少波折",
    cardIds: ["tech-gold-02", "tech-pay-02", "tech-rev-08", "tech-end-04"],
    methodHint: "排查中段三红灯，尝试尺度递进、套娃翻层、自增殖危机链与爽点轮换",
  },
  {
    symptom: "流水账、场面松散",
    rootCause: "该亲历的博弈被一句话概括，无关过场又拖太长",
    cardIds: ["tech-end-01", "tech-end-02", "tech-pay-08"],
    methodHint: "参照 scene 跳步判据与前后台分工压缩过场，用日常物价与变化点控节奏",
  },
  {
    symptom: "情感硬塞、无共情",
    rootCause: "情感基础未立先煽情，缺少共命错付、隐瞒代价或非语言承接",
    cardIds: [
      "tech-rel-01",
      "tech-rel-02",
      "tech-rel-04",
      "tech-rel-05",
      "tech-rel-06",
      "tech-rel-07",
      "tech-rel-08",
    ],
    methodHint: "多用嘴上照旧手上多给、错付对比与哑伙伴代译承载感情，忌空洞抒情",
  },
  {
    symptom: "牺牲告别不够痛或煽情发假",
    rootCause: "代价来得突兀或缺乏对照铺垫，只有作者呐喊而无凡人温度",
    cardIds: [
      "tech-loss-01",
      "tech-loss-02",
      "tech-loss-03",
      "tech-loss-04",
      "tech-loss-05",
      "tech-loss-07",
      "tech-loss-08",
      "tech-loss-09",
    ],
    methodHint: "先糖后刀、让代价落在最鲜活的小人物或自嘲之后，用分级送别拉出余震",
  },
  {
    symptom: "视角越界、反派密室全知切场",
    rootCause: "叙述脱离当前视点感官与人物知情边界",
    cardIds: ["tech-rev-07", "tech-foe-06", "tech-pay-06"],
    methodHint: "做3秒视角越界自检，严守 bible 知情表",
  },
  {
    symptom: "中后卷滑坡、感叹号失控、合章中缝断层",
    rootCause: "章间微倒带、跨卷情绪重置，或长期靠叹号替代动作",
    cardIds: ["tech-end-03", "tech-end-05", "tech-loss-06"],
    methodHint: "结合机械质检与 fanqie.health 接缝样本做最小手术修订",
  },
  {
    symptom: "反转生硬、像作弊",
    rootCause: "前期未埋实证或人物知情不成立，靠事后补丁翻盘",
    cardIds: ["tech-rev-01", "tech-rev-02", "tech-rev-03", "tech-rev-06"],
    methodHint: "保证前文已给牌面完全真实且在记忆点中留过痕",
  },
  {
    symptom: "团队群像扁平或终局收束无力",
    rootCause: "配角只在需要消息时出场，或结局未能回扣开篇变量与金手指语法",
    cardIds: ["tech-rel-09", "tech-rel-10", "tech-end-06", "tech-end-07"],
    methodHint: "预埋人物私事或旧话，结尾集中改一个变量并用核心手段语法下判决",
  },
];

const SYNONYM_MAP: ReadonlyArray<readonly [RegExp, readonly string[]]> = [
  [/一直赢|顺风|无敌|没波折|没阻力|爽感疲劳/, ["打脸", "加码", "变奏", "轮换", "递进", "套娃"]],
  [/平淡|无聊|水文|拖沓|节奏慢/, ["开局", "冲突", "筹码", "钩子", "跳年", "尺度"]],
  [/工具人|扁平|脸谱|配角弱/, ["人物", "反派", "关系", "错付", "群像", "旁观席"]],
  [/烂尾|收不住|填坑|回收/, ["伏笔", "揭底", "收口", "旧话", "首尾对照", "判决"]],
  [/虐点|发刀|哭不出来|煽情/, ["先糖后刀", "代价", "告别", "自嘲", "物是人非"]],
];

export function extractBigramTokens(raw: string): string[] {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ");
  const out: string[] = [];
  for (const seg of cleaned.split(/\s+/)) {
    if (!seg) continue;
    if (seg.length <= 2) {
      out.push(seg);
    } else {
      for (let i = 0; i < seg.length - 1; i++) out.push(seg.slice(i, i + 2));
    }
  }
  return Array.from(new Set(out));
}

export function expandTechniqueQuery(raw: string): {
  terms: string[];
  bigrams: string[];
} {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return { terms: [], bigrams: [] };
  const splitParts = cleaned
    .split(/[\s,，、；;|/]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  const terms = new Set<string>([cleaned, ...splitParts]);
  for (const [pattern, extras] of SYNONYM_MAP) {
    if (pattern.test(cleaned)) {
      for (const word of extras) terms.add(word.toLowerCase());
    }
  }
  const bigrams = extractBigramTokens([...terms].join(" "));
  return { terms: [...terms], bigrams };
}
