/**
 * propose_mutation(kind="bible.upsert") 的条目规范化与 op 构造辅助，
 * 确保 entity / thread / state / knowledge / rollup 均严格通过 BibleOpSchema，
 * 且 AI 提议的实体更新采用 ledger 来源（增量合并，绝不静默清空 locked/aliases/related/voiceAnchor）。
 */
import crypto from "node:crypto";
import { AppError } from "@zhizhang/core/errors";
import { arr, bool, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import type { BibleOp, Provenance } from "../bible/types.js";

export const BibleEntryInput = obj({
  entryType: lit("entity", "thread", "state", "knowledge", "rollup", "hot_state", "voice_sample"),
  id: opt(str({ min: 1, max: 60 })),
  entityKind: opt(lit("character", "item", "place", "faction", "rule", "term")),
  name: opt(str({ min: 1, max: 120 })),
  aliases: opt(arr(str({ min: 1, max: 60 }), { max: 12 })),
  summary: opt(str({ max: 2000 })),
  voiceAnchor: opt(str({ max: 300 })),
  locked: opt(arr(str({ min: 1, max: 300 }), { max: 12 })),
  related: opt(arr(str({ min: 1, max: 60 }), { max: 12 })),
  threadTitle: opt(str({ min: 1, max: 160 })),
  threadKind: opt(lit("foreshadow", "mystery", "promise", "debt")),
  threadStatus: opt(lit("open", "paid", "dropped")),
  beatKind: opt(lit("plant", "push", "pay")),
  beatChapter: opt(int({ min: 1 })),
  openedChapter: opt(int({ min: 1 })),
  plannedPayoff: opt(int({ min: 1 })),
  closedAt: opt(int({ min: 1 })),
  note: opt(str({ max: 1000 })),
  entityId: opt(str({ min: 1, max: 60 })),
  field: opt(str({ min: 1, max: 80 })),
  value: opt(str({ min: 1, max: 400 })),
  since: opt(int({ min: 1 })),
  fact: opt(str({ min: 1, max: 400 })),
  holder: opt(str({ min: 1, max: 80 })),
  knowledgeLevel: opt(lit("不知", "怀疑", "误认", "知情", "公开")),
  readerSeen: opt(bool),
  provableEvidence: opt(str({ max: 400 })),
  rollupScope: opt(lit("volume", "act")),
  volume: opt(int({ min: 1 })),
  actId: opt(str({ min: 1, max: 60 })),
  startChapter: opt(int({ min: 1 })),
  endChapter: opt(int({ min: 1 })),
  keyTurns: opt(arr(str({ min: 1, max: 300 }), { max: 12 })),
  openThreads: opt(arr(str({ min: 1, max: 160 }), { max: 12 })),
  asOfChapter: opt(int({ min: 0 })),
  storyClock: opt(str({ max: 200 })),
  timeJumpWarning: opt(str({ max: 200 })),
  freezeFrame: opt(str({ max: 500 })),
  presentCast: opt(arr(str({ min: 1, max: 80 }), { max: 16 })),
  awayCast: opt(arr(str({ min: 1, max: 80 }), { max: 16 })),
  resourceLedger: opt(
    arr(
      obj({
        name: str({ min: 1, max: 80 }),
        value: str({ max: 200 }),
        rule: opt(str({ max: 200 })),
      }),
      {
        max: 16,
      },
    ),
  ),
  recentHookCadence: opt(arr(str({ min: 1, max: 120 }), { max: 6 })),
  sample: opt(str({ min: 10, max: 1200 })),
  /** voice_sample 的原生来源章节；原句须已存在于该章的已保存正文。 */
  chapterId: opt(str({ min: 1, max: 64 })),
  sampleContext: opt(str({ trim: true, max: 500 })),
});

export type BibleEntryArgs = Infer<typeof BibleEntryInput>;

function slugId(prefix: string, raw: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const hash = crypto.createHash("sha1").update(raw).digest("hex").slice(0, 6);
  return ascii ? `${prefix}-${ascii}-${hash}` : `${prefix}-${hash}`;
}

export function buildBibleOpsFromEntries(
  items: readonly BibleEntryArgs[],
  nowIso: string,
): { ops: BibleOp[]; fields: Array<{ label: string; value: string }>; from: Provenance } {
  const provenance: Provenance = { source: "ledger", at: nowIso };
  const ops: BibleOp[] = [];
  const fields: Array<{ label: string; value: string }> = [];

  for (const entry of items) {
    if (entry.entryType === "entity") {
      const name = (entry.name ?? "").trim();
      if (!name) throw new AppError("input.invalid", "实体条目缺少 name", { field: "name" });
      const kind = entry.entityKind ?? "character";
      const id = entry.id?.trim() || slugId(kind, name);
      ops.push({
        type: "entity.upsert",
        entity: {
          id,
          kind,
          name,
          aliases: entry.aliases ?? [],
          summary: (entry.summary ?? "").trim(),
          ...(entry.voiceAnchor?.trim() ? { voiceAnchor: entry.voiceAnchor.trim() } : {}),
          locked: entry.locked ?? [],
          ...(entry.related?.length ? { related: entry.related } : {}),
          provenance,
        },
      });
      fields.push({ label: `实体 · ${name}`, value: (entry.summary ?? kind).slice(0, 120) });
    } else if (entry.entryType === "thread") {
      const title = (entry.threadTitle ?? entry.name ?? "").trim();
      if (!title) {
        throw new AppError("input.invalid", "伏笔条目缺少 threadTitle", { field: "threadTitle" });
      }
      const opened = entry.openedChapter ?? 1;
      const beatChapter = entry.beatChapter ?? opened;
      const status = entry.threadStatus ?? "open";
      const beatKind = entry.beatKind ?? (status === "paid" ? "pay" : "plant");
      const id = entry.id?.trim() || slugId("thread", title);
      ops.push({
        type: "thread.upsert",
        thread: {
          id,
          title,
          kind: entry.threadKind ?? "foreshadow",
          opened,
          ...(entry.plannedPayoff ? { plannedPayoff: entry.plannedPayoff } : {}),
          ...(entry.closedAt
            ? { closedAt: entry.closedAt }
            : status === "paid"
              ? { closedAt: beatChapter }
              : {}),
          beats: entry.note?.trim()
            ? [{ chapter: beatChapter, kind: beatKind, note: entry.note.trim() }]
            : [],
          status,
        },
      });
      const statusTag = status === "paid" ? "已回收" : status === "dropped" ? "已放弃" : "跟进中";
      fields.push({
        label: `伏笔 · ${title}`,
        value: entry.plannedPayoff
          ? `${statusTag} · 第${opened}章 → 预计第${entry.plannedPayoff}章`
          : `${statusTag} · 第${beatChapter}章`,
      });
    } else if (entry.entryType === "knowledge") {
      const fact = (entry.fact ?? entry.summary ?? "").trim();
      const holder = (entry.holder ?? entry.entityId ?? entry.name ?? "").trim();
      const level = entry.knowledgeLevel;
      if (!fact || !holder || !level) {
        throw new AppError("input.invalid", "知情条目需提供 fact、holder 与 knowledgeLevel");
      }
      const since = entry.since ?? entry.openedChapter ?? 1;
      ops.push({
        type: "knowledge.set",
        row: {
          id: entry.id?.trim() || slugId("know", `${holder}-${fact}-${since}`),
          fact,
          holder,
          level,
          since,
          ...(entry.readerSeen !== undefined ? { readerSeen: entry.readerSeen } : {}),
          ...(entry.provableEvidence?.trim()
            ? { provableEvidence: entry.provableEvidence.trim() }
            : {}),
        },
      });
      fields.push({ label: `知情 · ${holder}`, value: `「${fact}」→ ${level}（第${since}章）` });
    } else if (entry.entryType === "rollup") {
      const title = (entry.name ?? entry.threadTitle ?? "").trim() || "阶段摘要";
      const summary = (entry.summary ?? entry.note ?? "").trim();
      if (!summary) {
        throw new AppError("input.invalid", "阶段摘要缺少 summary", { field: "summary" });
      }
      const start = entry.startChapter ?? 1;
      const end = Math.max(start, entry.endChapter ?? start);
      ops.push({
        type: "rollup.upsert",
        rollup: {
          id: entry.id?.trim() || slugId("rollup", `${start}-${end}-${title}`),
          scope: entry.rollupScope ?? "act",
          volume: entry.volume ?? 1,
          ...(entry.actId?.trim() ? { actId: entry.actId.trim() } : {}),
          title,
          startChapter: start,
          endChapter: end,
          summary,
          keyTurns: entry.keyTurns ?? [],
          openThreads: entry.openThreads ?? [],
          provenance,
        },
      });
      fields.push({
        label: `阶段摘要 · ${title}`,
        value: `第${start}-${end}章：${summary.slice(0, 100)}`,
      });
    } else if (entry.entryType === "hot_state") {
      const asOfChapter = entry.asOfChapter ?? entry.endChapter ?? entry.since ?? 1;
      const storyClock = (entry.storyClock ?? "").trim();
      const freezeFrame = (entry.freezeFrame ?? entry.summary ?? "").trim();
      if (!storyClock && !freezeFrame) {
        throw new AppError("input.invalid", "热态账更新至少需提供 storyClock 或 freezeFrame");
      }
      ops.push({
        type: "hot_state.set",
        hotState: {
          asOfChapter,
          storyClock,
          ...(entry.timeJumpWarning?.trim()
            ? { timeJumpWarning: entry.timeJumpWarning.trim() }
            : {}),
          freezeFrame,
          presentCast: entry.presentCast ?? [],
          awayCast: entry.awayCast ?? [],
          resourceLedger: entry.resourceLedger ?? [],
          recentHookCadence: entry.recentHookCadence ?? [],
          updatedAt: nowIso,
        },
      });
      fields.push({
        label: `热态账 · 截至第${asOfChapter}章`,
        value: [storyClock, freezeFrame].filter(Boolean).join("｜").slice(0, 120),
      });
    } else if (entry.entryType === "voice_sample") {
      const sample = (entry.sample ?? entry.summary ?? "").trim().slice(0, 1200);
      if (sample.length < 10) {
        throw new AppError("input.invalid", "品味样段至少需 10 字原文", { field: "sample" });
      }
      ops.push({ type: "style.voice_sample", sample });
      fields.push({ label: "原生品味样段", value: sample.slice(0, 100) });
    } else {
      const entity = (entry.entityId ?? entry.name ?? "").trim();
      const field = (entry.field ?? "").trim();
      const value = (entry.value ?? "").trim();
      if (!entity || !field || !value) {
        throw new AppError("input.invalid", "状态变更需提供 entityId、field 与 value");
      }
      const since = entry.since ?? entry.openedChapter ?? 1;
      ops.push({
        type: "state.add",
        entry: {
          id: entry.id?.trim() || slugId("state", `${entity}-${field}-${since}`),
          entity,
          field,
          value,
          since,
          mode: "replace",
          status: "confirmed",
          provenance,
        },
      });
      fields.push({ label: `状态 · ${entity}`, value: `${field} → ${value}（第${since}章）` });
    }
  }

  return { ops, fields, from: provenance };
}
