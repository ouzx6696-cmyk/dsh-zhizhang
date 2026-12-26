import { arr, bool, obj, opt, str, type Infer } from "@zhizhang/core/schema";

export const FLAVOR_LABELS = {
  gaze: "叙述目光",
  warmth: "人物温度",
  camera: "视角切镜",
  dialogue: "对白礼仪",
  exceptions: "破味及例外",
  anchor: "冷启动锚点",
} as const;

const note = opt(str({ trim: true, max: 600 }));
export const termList = opt(arr(str({ trim: true, min: 1, max: 80 }), { max: 100 }));
export const FlavorSchema = obj({
  gaze: note,
  warmth: note,
  camera: note,
  dialogue: note,
  exceptions: note,
  anchor: note,
  hardBans: termList,
  reviewTerms: termList,
  exemptions: termList,
  strict: opt(bool),
});
export type Flavor = Infer<typeof FlavorSchema>;

export function describeFlavor(flavor?: Flavor): string[] {
  if (!flavor) return [];
  const lines: string[] = [];
  const keys = ["gaze", "warmth", "camera", "dialogue", "exceptions", "anchor"] as const;
  for (const key of keys) {
    const text = flavor[key]?.trim();
    if (text) lines.push(`${FLAVOR_LABELS[key]}：${text}`);
  }
  if (flavor.hardBans?.length) lines.push(`硬穿帮：${flavor.hardBans.join("、")}`);
  if (flavor.reviewTerms?.length) lines.push(`需复核：${flavor.reviewTerms.join("、")}`);
  if (flavor.exemptions?.length) lines.push(`词语豁免：${flavor.exemptions.join("、")}`);
  return lines;
}
