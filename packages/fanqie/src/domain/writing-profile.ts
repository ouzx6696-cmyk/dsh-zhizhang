import { AppError } from "@zhizhang/core/errors";
import { int, lit, map, nullable, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { describeFlavor, FlavorSchema, termList } from "./flavor.js";
import { BOOK_PACES, PACE_LABELS, type BookPace } from "./pace.js";

export const STORY_TYPES = [
  "成长经营",
  "规则博弈",
  "悬疑揭秘",
  "权谋群像",
  "情感世情",
  "民俗怪谈",
  "长生慢成长",
  "荒诞错位",
] as const;
export const VOICES = ["松弛白话", "冷峻克制", "荒诞轻喜", "烟火世情", "古意白描"] as const;

const words = int({ min: 500, max: 20000 });
const chapterLength = map(obj({ min: words, max: words }), (range) => {
  if (range.min > range.max) {
    throw new AppError("input.invalid", "目标章长下限不能高于上限", { field: "chapterLength" });
  }
  return range;
});

export const WritingProfileSchema = obj({
  story: opt(lit("", ...STORY_TYPES)),
  voice: opt(lit("", ...VOICES)),
  pace: opt(lit("", ...BOOK_PACES)),
  agreement: opt(str({ trim: true, max: 600 })),
  carrier: opt(str({ trim: true, max: 120 })),
  register: opt(str({ trim: true, max: 120 })),
  chapterLength: opt(nullable(chapterLength)),
  nameExemptions: termList,
  flavor: opt(FlavorSchema),
});
export type WritingProfile = Infer<typeof WritingProfileSchema>;

/** 合并局部写法修改：flavor 按维度深合并；chapterLength 传 null 表示清除，落盘时不保留 null。 */
export function mergeWritingProfile(
  base: WritingProfile | undefined,
  patch: WritingProfile | undefined,
): WritingProfile | undefined {
  if (!patch) return base;
  const merged: WritingProfile = { ...base, ...patch };
  if (patch.chapterLength === null) {
    delete merged.chapterLength;
  } else if (patch.chapterLength === undefined) {
    if (base?.chapterLength) merged.chapterLength = base.chapterLength;
    else delete merged.chapterLength;
  }
  if (base?.flavor || patch.flavor) merged.flavor = { ...base?.flavor, ...patch.flavor };
  else delete merged.flavor;
  return merged;
}

const storyActions: Record<(typeof STORY_TYPES)[number], string> = {
  成长经营: "让每笔收获改变下一次能做的选择，写出成本和受益人。",
  规则博弈: "让人物试探一条边界，靠可回查的反馈改变打法。",
  悬疑揭秘: "把线索放进当事人的行动，让新证据改变旧判断。",
  权谋群像: "沿各方利益和知情差推进，让每次站队付出代价。",
  情感世情: "让关系在具体的人情往来、让步和拒绝中改变。",
  民俗怪谈: "先让人照常过日子，再让一处反常的规矩生效。",
  长生慢成长: "用旧地、旧人和习惯的变化量出时间与取舍。",
  荒诞错位: "让各人按自己确信的道理认真行动，让误判产生新后果。",
};
const voiceActions: Record<(typeof VOICES)[number], string> = {
  松弛白话: "像给熟人说事，按手机阅读自然分段，交锋有来有回。",
  冷峻克制: "用人物看见的事实和动作承载情绪，留出判断的空隙。",
  荒诞轻喜: "把荒唐事当正事讲，笑意留在互相错开的理解里。",
  烟火世情: "从称呼、物价和手上活计里听出亲疏。",
  古意白描: "让称谓、器物与礼数合乎身份，动作清楚，落笔简净。",
};
const paceActions: Record<BookPace, string> = {
  fast: "尽早让独有办法生效，给出可感的回报和下一道阻力。",
  steady: "沿选择、阻力和结果稳步兑现，让每一步都有因果。",
  slow: "容许停留，用关系、理解或处境的细小变化累积分量。",
  layered: "当场解一层，幕内再解一层，长线问题保留可追的线索。",
};

export function describeWritingProfile(p?: WritingProfile): string {
  if (!p) return "";
  return [
    p.story && `故事类型 · ${p.story}：${storyActions[p.story]}`,
    p.voice && `叙述风格 · ${p.voice}：${voiceActions[p.voice]}`,
    p.pace && `兑现节奏 · ${PACE_LABELS[p.pace]}：${paceActions[p.pace]}`,
    p.carrier && `载体：${p.carrier}`,
    p.register && `语域：${p.register}`,
    p.chapterLength && `目标章长：${p.chapterLength.min}–${p.chapterLength.max} 字`,
    ...describeFlavor(p.flavor),
    p.nameExemptions?.length && `人名豁免：${p.nameExemptions.join("、")}`,
    p.agreement?.trim() && `作者约定（优先）：${p.agreement.trim()}`,
  ]
    .filter(Boolean)
    .join("\n");
}
