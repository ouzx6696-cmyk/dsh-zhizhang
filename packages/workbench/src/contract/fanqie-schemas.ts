import { arr, int, lit, obj, opt, str, type Parser } from "@zhizhang/core/schema";
import type { BibleOp, Provenance } from "@zhizhang/fanqie/bible";
import {
  BibleOpSchema,
  BookVolumeInputSchema,
  ChapterOutlineInputSchema,
} from "@zhizhang/fanqie/schemas";
import { WORK_SCALES } from "@zhizhang/fanqie/status";

export const workGradeField = lit("economy", "standard", "premium");
export const workScaleField = lit(...WORK_SCALES);

/** 设定集增量严格经 BibleOpSchema 校验，杜绝畸形 op 写坏 pending.json 或设定集数据。 */
export const bibleOpField: Parser<BibleOp> = (value, at = "$") => BibleOpSchema(value, at);

export const provenanceField: Parser<Provenance> = obj({
  source: lit("plan", "ledger", "author"),
  run: opt(str()),
  chapter: opt(int({ min: 1 })),
  at: str({ min: 1 }),
});

export const decisionField: Parser<"accept" | "reject" | { edit: BibleOp }> = (value, at = "$") =>
  value === "accept" || value === "reject" ? value : obj({ edit: bibleOpField })(value, at);

/** 卷/幕/章纲输入直接复用 @zhizhang/fanqie/schemas 单一真源，防止契约与领域字段漂移。 */
export const volumeInputField = BookVolumeInputSchema;
export const outlineInputField = ChapterOutlineInputSchema;

export const writingBriefField = obj({
  goal: opt(str({ max: 600 })),
  agreedBeats: opt(arr(str({ min: 1, max: 300 }), { max: 12 })),
  mustKeepQuotes: opt(arr(str({ min: 1, max: 400 }), { max: 10 })),
  avoidPatterns: opt(arr(str({ min: 1, max: 200 }), { max: 10 })),
  boundCardIds: opt(arr(str({ min: 1, max: 120 }), { max: 12 })),
});
