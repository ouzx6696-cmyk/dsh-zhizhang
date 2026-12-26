import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  readJson,
  readTextIfExists,
  resolveResourcePathAsync,
} from "@zhizhang/core/fs";
import { defaultLockService } from "@zhizhang/core/lock";
import { arr, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { createBibleStore } from "../bible/store.js";
import { seamTimeJumpWarning } from "../bible/hot-state.js";
import { listChapters, readChapter } from "../commands/chapter.js";
import { planRevision } from "../commands/plan-version.js";
import { promiseCheckpoint } from "../context/reader-promise.js";
import { inspectActRadar } from "../domain/diagnostics.js";
import { BookVolumeSchema, ChapterOutlineSchema } from "../domain/plan-fields.js";
import { locatePromiseEvidence, PromiseEvidenceSchema } from "../domain/promise-evidence.js";
import { readWorkMeta } from "../storage/work.js";
import { conflict, digest, names, serialPath } from "./state.js";

const scope = lit("act", "volume");
const positive = int({ min: 1 });
const text = str({ min: 1 });
const archiveSchema = obj({
  scope,
  startChapter: positive,
  endChapter: positive,
  volume: positive,
  title: text,
  summary: text,
  revision: text,
  confirmedAt: text,
  proposalRevision: text,
  structureRevision: text,
  sources: arr(obj({ chapterId: text, revision: text, position: positive })),
  historyRevision: opt(text),
  threadUpdates: arr(str()),
  changes: arr(str()),
  promiseEvidence: PromiseEvidenceSchema,
});
export type SerialArchive = Infer<typeof archiveSchema>;
export interface SettlementInput {
  scope: "act" | "volume";
  endChapter: number;
  promiseEvidence?: Infer<typeof PromiseEvidenceSchema>;
}
async function boundaries(work: string) {
  const volumes =
    (await readJson(
      await resolveResourcePathAsync(work, "plan", "structure.json"),
      arr(BookVolumeSchema),
    )) ?? [];
  return volumes.flatMap((v) => {
    const volume = {
      scope: "volume" as const,
      volume: v.volume,
      startChapter: v.startChapter,
      endChapter: v.endChapter,
      title: v.title,
      structureRevision: digest(v),
    };
    return [
      volume,
      ...(v.acts ?? []).flatMap((a) =>
        a.startChapter && a.endChapter
          ? [
              {
                scope: "act" as const,
                volume: v.volume,
                startChapter: a.startChapter,
                endChapter: a.endChapter,
                title: a.title,
                structureRevision: digest([v.volume, a]),
              },
            ]
          : [],
      ),
    ];
  });
}
function archiveHash(archive: SerialArchive) {
  return digest({ ...archive, revision: "" });
}
export async function listSerialArchives(work: string): Promise<SerialArchive[]> {
  const archives = await Promise.all(
    (await names(work, "archives")).map(async (name) => {
      const a = await readJson(await serialPath(work, "archives", name), archiveSchema);
      if (!a || archiveHash(a) !== a.revision || name !== `${a.revision}.json`)
        conflict("结算归档损坏，请核对历史");
      return a;
    }),
  );
  return archives.sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt));
}
export async function readVolumeHistory(work: string, revision: string) {
  const raw = await readTextIfExists(await serialPath(work, "history", `${revision}.json`));
  if (!raw || digest(raw) !== revision) conflict("卷末设定快照缺失或版本不一致");
  const parsed: unknown = JSON.parse(raw);
  return parsed;
}
export async function settlementContext(work: string, position: number, onlyActs = false) {
  const limits = (await boundaries(work)).filter(
    (b) => b.endChapter < position && (!onlyActs || b.scope === "act"),
  );
  const blockers: string[] = [];
  const archives: SerialArchive[] = [];
  if (!limits.length) return { archives, blockers };
  const saved = await listSerialArchives(work);
  const rows = await listChapters(work, { readonly: true });
  for (const b of limits) {
    const a = saved.find(
      (x) =>
        x.scope === b.scope &&
        x.startChapter === b.startChapter &&
        x.endChapter === b.endChapter &&
        x.structureRevision === b.structureRevision,
    );
    if (
      !a ||
      a.sources.some((s) => {
        const matches = rows.filter((r) => r.position === s.position);
        return (
          matches.length !== 1 ||
          matches[0].id !== s.chapterId ||
          matches[0].revision !== s.revision
        );
      })
    ) {
      blockers.push(`第${b.endChapter}章${b.scope === "act" ? "幕" : "卷"}末尚未结算或来源已变更`);
    } else {
      if (a.historyRevision) await readVolumeHistory(work, a.historyRevision);
      archives.push(a);
    }
  }
  return { archives, blockers };
}
export async function prepareSettlement(
  work: string,
  input: SettlementInput,
  persistHistory = false,
) {
  const selected = (await boundaries(work)).filter(
    (b) => b.scope === scope(input.scope) && b.endChapter === positive(input.endChapter),
  );
  if (selected.length !== 1 || selected[0].startChapter > input.endChapter)
    throw new AppError("input.invalid", "未找到唯一对应的幕末或卷末");
  const boundary = selected[0];
  const { startChapter, endChapter } = boundary;
  const blockers: string[] = [];
  const promiseEvidence = PromiseEvidenceSchema(input.promiseEvidence ?? []);
  const bible = await createBibleStore().read(work);
  const meta = await readWorkMeta(work);
  const plan = await planRevision(work);
  let historyRevision: string | undefined;
  if (input.scope === "volume") {
    const history = JSON.stringify({
      boundary,
      meta,
      bible,
      plan,
      foundation: await readTextIfExists(
        await resolveResourcePathAsync(work, "plan", "foundation.json"),
      ),
      card: await readTextIfExists(await resolveResourcePathAsync(work, "plan", "card.json")),
    });
    historyRevision = digest(history);
    const file = await serialPath(work, "history", `${historyRevision}.json`);
    const previous = await readTextIfExists(file);
    if (previous === undefined) {
      if (persistHistory) await atomicWrite(file, history);
    } else if (previous !== history) conflict("历史设定快照校验失败");
    blockers.push(...(await settlementContext(work, endChapter + 1, true)).blockers);
  }
  const outlines =
    (await readJson(
      await resolveResourcePathAsync(work, "plan", "outline.json"),
      arr(ChapterOutlineSchema),
    )) ?? [];
  const rows = (await listChapters(work, { readonly: true }))
    .filter((r) => r.position >= startChapter && r.position <= endChapter)
    .sort((a, b) => a.position - b.position);
  if (
    rows.length !== endChapter - startChapter + 1 ||
    rows.some((r, i) => r.position !== startChapter + i)
  )
    blockers.push("结算范围缺章或有重复章号");
  const docs = [];
  for (const row of rows) {
    const doc = await readChapter(work, row.id);
    if (
      doc.meta.id !== row.id ||
      doc.meta.revision !== row.revision ||
      doc.approvalChanged ||
      !doc.body.trim() ||
      doc.meta.status !== "final"
    )
      blockers.push(`${row.id} 尚未定稿或版本不一致`);
    docs.push({
      chapterId: row.id,
      position: row.position,
      revision: row.revision,
      title: doc.meta.title,
      body: doc.body,
      timeJumpWarning: seamTimeJumpWarning(bible, row.position),
    });
  }
  const sources = docs.map(({ chapterId, position, revision }) => ({
    chapterId,
    position,
    revision,
  }));
  const checks = docs.map((d) => {
    const checkpoint = promiseCheckpoint(d.position, outlines);
    const evidence = locatePromiseEvidence(d.chapterId, d.revision, d.body, promiseEvidence);
    if (checkpoint.invalidDeferral) blockers.push(`${d.chapterId} 暂缓理由或回收章无效`);
    if (
      input.scope === "act" &&
      ((!checkpoint.schedule && (checkpoint.choice || checkpoint.consequence)) ||
        checkpoint.due.length) &&
      evidence.state !== "located"
    )
      blockers.push(`${d.chapterId} 需核对选择与后果的正文证据`);
    return { chapterId: d.chapterId, checkpoint, evidence };
  });
  if (
    promiseEvidence.some(
      (e) => !checks.some((c) => c.chapterId === e.chapterId && c.evidence.state === "located"),
    )
  )
    blockers.push("兑现证据未定位、版本失效或不属于本次结算");
  const oldDebts = bible.threads.filter((t) => t.opened <= endChapter && t.status === "open");
  const threadUpdates = oldDebts.map(
    (t) =>
      `${t.id} ${t.title} · ${t.plannedPayoff && t.plannedPayoff <= endChapter ? "到期，核对回收或延后" : "带入下阶段"}`,
  );
  const changes = bible.states
    .filter((s) => s.status === "confirmed" && s.since >= startChapter && s.since <= endChapter)
    .map((s) => {
      const entity = bible.entities.find((e) => e.id === s.entity);
      return `第${s.since}章 ${entity?.name ?? s.entity} ${s.field} ${s.value}`;
    });
  if (bible.hotState && bible.hotState.asOfChapter <= endChapter)
    changes.push(...bible.hotState.resourceLedger.map((r) => `${r.name} ${r.value}`));
  const summary = docs
    .map((d) => {
      const record = bible.chapters.find(
        (c) => c.chapter === d.chapterId && c.revision === d.revision,
      );
      return `第${d.position}章 ${d.title} ${record?.summary || d.body.trim().slice(-100)}`;
    })
    .join("\n");
  const { seamIssues } = inspectActRadar(docs, { writing: meta.writing });
  const revision = digest({ boundary, sources, plan, bible, meta, promiseEvidence, blockers });
  return {
    ...boundary,
    revision,
    sources,
    summary,
    checks,
    oldDebts,
    threadUpdates,
    changes,
    historyRevision,
    seamIssues,
    blockers,
    promiseEvidence,
  };
}
export async function confirmSettlement(
  work: string,
  input: SettlementInput & { expectedRevision: string; summary?: string },
) {
  return defaultLockService.write({ kind: "work", path: work }, async () => {
    const proposal = await prepareSettlement(work, input);
    if (proposal.revision !== input.expectedRevision) conflict("结算依据已变化，请重新核对");
    if (proposal.blockers.length) throw new AppError("gate.denied", proposal.blockers.join("；"));
    // 卷末历史快照属于确认写入，不得在只读预演中落盘；确认通过后再补写。
    if (input.scope === "volume") await prepareSettlement(work, input, true);
    const summary = input.summary?.trim() || proposal.summary;
    const prior = (await listSerialArchives(work)).find(
      (a) => a.proposalRevision === proposal.revision && a.summary === summary,
    );
    if (prior) return prior;
    const {
      checks: _checks,
      oldDebts: _oldDebts,
      seamIssues: _seamIssues,
      blockers: _blockers,
      ...fields
    } = proposal;
    const archive = archiveSchema({
      ...fields,
      summary,
      proposalRevision: proposal.revision,
      confirmedAt: systemClock.iso(),
    });
    archive.revision = archiveHash(archive);
    await atomicWrite(
      await serialPath(work, "archives", `${archive.revision}.json`),
      JSON.stringify(archive, null, 2),
    );
    return archive;
  });
}
