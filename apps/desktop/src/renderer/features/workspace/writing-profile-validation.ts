import { FLAVOR_LABELS, type WritingProfile } from "@zhizhang/fanqie/schemas";

const FLAVOR_FIELDS = ["gaze", "warmth", "camera", "dialogue", "exceptions", "anchor"] as const;

/** Client-side mirror of the writing-profile schema so invalid edits never reach the main process. */
export function writingProfileValidationErrors(value: WritingProfile): string[] {
  const errors: string[] = [];
  const length = value.chapterLength;
  if (length) {
    const valid =
      Number.isInteger(length.min) &&
      Number.isInteger(length.max) &&
      length.min >= 500 &&
      length.max <= 20000 &&
      length.min <= length.max;
    if (!valid) errors.push("目标章长须填写 500–20000 的整数上下限，且下限不能高于上限。");
  }
  if ((value.agreement ?? "").trim().length > 600) errors.push("作者约定不能超过 600 字。");
  if ((value.carrier ?? "").trim().length > 120) errors.push("载体不能超过 120 字。");
  if ((value.register ?? "").trim().length > 120) errors.push("语域不能超过 120 字。");
  for (const field of FLAVOR_FIELDS) {
    if ((value.flavor?.[field] ?? "").trim().length > 600)
      errors.push(`${FLAVOR_LABELS[field]}不能超过 600 字。`);
  }
  const termLists: Array<{ label: string; terms?: readonly string[] }> = [
    { label: "硬穿帮词", terms: value.flavor?.hardBans },
    { label: "待复核词", terms: value.flavor?.reviewTerms },
    { label: "豁免词", terms: value.flavor?.exemptions },
    { label: "人名豁免", terms: value.nameExemptions },
  ];
  for (const { label, terms } of termLists) {
    if (!terms) continue;
    if (terms.length > 100) errors.push(`${label}最多 100 项。`);
    if (terms.some((term) => term.trim().length < 1 || term.trim().length > 80))
      errors.push(`${label}每项须为 1–80 字。`);
  }
  return [...new Set(errors)];
}
