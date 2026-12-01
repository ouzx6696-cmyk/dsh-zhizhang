import path from "node:path";
import { systemClock } from "@zhizhang/core/clock";
import { atomicWrite, sha256 } from "@zhizhang/core/fs";
import { createLockService } from "@zhizhang/core/lock";
import { estimateTokensRaw } from "@zhizhang/core/model";
import type {
  ContextPacket,
  DeliveryReceipt,
  PipelineDefinition,
  StageSpec,
} from "@zhizhang/core/pipeline";
import { buildDeliveryMarker, isAlreadyDelivered } from "@zhizhang/core/pipeline";
import { arr, int, lit, obj, parseJson, str, type Infer } from "@zhizhang/core/schema";
import { createBibleStore } from "../../bible/store.js";
import type { AuditFinding } from "../../bible/types.js";
import { listChapters, readChapter } from "../../commands/chapter.js";
import { readWorkPlan } from "../../commands/plan.js";
import { inspectChapterText } from "../../domain/inspect.js";
import { resolveWorkPace } from "../chapter/review-context.js";

export const HealthReq = obj({ upToChapter: int({ min: 1 }) });

export type HealthInput = Infer<typeof HealthReq>;

export interface HealthEditorReview {
  findings: AuditFinding[];
  summary: string;
  recommendations: string[];
}

export interface HealthMechanicalChapterFlag {
  chapterId: string;
  position: number;
  title: string;
  hanCount: number;
  dialogueRatio: number;
  exclamationPer1k: number;
  hardIssues: string[];
  softHints: string[];
}

export interface HealthSeamSample {
  fromChapter: string;
  toChapter: string;
  crossVolume: boolean;
  prevTail: string;
  nextHead: string;
}

export interface HealthMechanicalSummary {
  scannedCount: number;
  missingPositions: number[];
  avgHanCount: number;
  avgDialogueRatio: number;
  flaggedChapters: HealthMechanicalChapterFlag[];
  seamSampleCount: number;
}

const EditorHealthSchema = obj({
  findings: arr(
    obj({
      kind: lit("forgotten_thread", "due_unpaid", "knowledge_leak", "state_conflict"),
      severity: lit("warn", "bad"),
      title: str({ min: 1 }),
      detail: str({ min: 1 }),
      refId: str({ min: 1 }),
    }),
    { max: 100 },
  ),
  summary: str({ min: 1 }),
  recommendations: arr(str({ min: 1 }), { max: 20 }),
});

function createHealthEditorStage(
  upToChapter: number,
  localFindings: AuditFinding[],
  chapterSummaries: string[],
  mechanicalSummary: HealthMechanicalSummary,
  seamSamples: HealthSeamSample[],
): StageSpec<
  {
    upToChapter: number;
    localFindings: AuditFinding[];
    chapterSummaries: string[];
    mechanicalSummary: HealthMechanicalSummary;
    seamSamples: HealthSeamSample[];
  },
  HealthEditorReview
> {
  return {
    id: "editor-review",
    title: "编辑十章体检复核",
    role: "editor",
    method: { stage: "fanqie.health" },
    input: () => ({
      upToChapter,
      localFindings,
      chapterSummaries,
      mechanicalSummary,
      seamSamples,
    }),
    shape:
      'JSON 格式：{"findings":[{"kind":"forgotten_thread|due_unpaid|knowledge_leak|state_conflict","severity":"warn|bad","title":"标题","detail":"详情","refId":"关联ID"}],"summary":"体检总结","recommendations":["建议"]}',
    format: "json",
    parse: (raw) => parseJson(raw, EditorHealthSchema, "health.editor"),
  };
}

export interface HealthResult {
  upToChapter: number;
  localFindings: AuditFinding[];
  mechanicalSummary?: HealthMechanicalSummary;
  editorReview: HealthEditorReview;
  findings: AuditFinding[];
}

export const healthPipeline: PipelineDefinition<HealthInput, HealthResult> = {
  kind: "fanqie.health",
  request: HealthReq,
  async context(target, req, env) {
    const clock = env?.clock ?? systemClock;
    return {
      runId: `health-${clock.now()}`,
      target,
      request: req,
      state: {},
      clock,
      lock: env?.lock,
      contextTokens: env?.contextTokens,
      profileId: env?.profileId,
      profile: env?.profile,
      profileRoots: env?.profileRoots,
    };
  },
  async run(runner, ctx) {
    const req = ctx.request;
    const clock = ctx.clock ?? systemClock;
    const lock = ctx.lock ?? createLockService(clock);
    const bibleStore = createBibleStore(lock, clock);

    // 1. bible.audit + 范围正文机械扫描与跨章接缝采样
    const audited = await runner.local("bible-audit", async () => {
      const [bible, chapters, plan, pace] = await Promise.all([
        bibleStore.read(ctx.target.path),
        listChapters(ctx.target.path).catch(() => []),
        readWorkPlan(ctx.target.path).catch(() => ({ volumes: [], outlines: [] })),
        resolveWorkPace(ctx.target.path),
      ]);
      const localFindings = bibleStore.audit(bible, req.upToChapter);
      const chapterSummaries = bible.chapters
        .filter((c) => c.position <= req.upToChapter)
        .sort((a, b) => a.position - b.position)
        .slice(-30)
        .map((c) => `第${c.position}章：${c.summary}`);

      const scoped = chapters
        .filter((c) => c.position >= 1 && c.position <= req.upToChapter)
        .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
      const posSet = new Set(scoped.map((c) => c.position));
      const maxPos =
        scoped.length > 0 ? Math.min(req.upToChapter, scoped[scoped.length - 1].position) : 0;
      const missingPositions: number[] = [];
      for (let pos = 1; pos <= maxPos; pos++) {
        if (!posSet.has(pos)) missingPositions.push(pos);
      }

      const docs = await Promise.all(
        scoped.map(async (row) => ({
          row,
          doc: await readChapter(ctx.target.path, row.id).catch(() => undefined),
        })),
      );

      let totalHan = 0;
      let totalRatio = 0;
      const flaggedChapters: HealthMechanicalChapterFlag[] = [];
      for (const { row, doc } of docs) {
        if (!doc) continue;
        const inspected = inspectChapterText(doc.body, { pace });
        totalHan += inspected.metrics.hanCount;
        totalRatio += inspected.metrics.dialogueRatio;
        if (inspected.hardIssues.length > 0 || inspected.softHints.length > 0) {
          flaggedChapters.push({
            chapterId: row.id,
            position: row.position,
            title: doc.meta.title || row.title,
            hanCount: inspected.metrics.hanCount,
            dialogueRatio: inspected.metrics.dialogueRatio,
            exclamationPer1k: inspected.metrics.exclamationPer1k,
            hardIssues: inspected.hardIssues.map((h) => h.label),
            softHints: inspected.softHints.map((h) => h.label),
          });
        }
      }

      const volumeEndSet = new Set(plan.volumes.map((v) => v.endChapter));
      const candidateSeams: HealthSeamSample[] = [];
      for (let i = 0; i < docs.length - 1; i++) {
        const cur = docs[i];
        const next = docs[i + 1];
        if (!cur.doc || !next.doc || next.row.position !== cur.row.position + 1) continue;
        candidateSeams.push({
          fromChapter: cur.row.id,
          toChapter: next.row.id,
          crossVolume: volumeEndSet.has(cur.row.position),
          prevTail: cur.doc.body.trim().slice(-200),
          nextHead: next.doc.body.trim().slice(0, 200),
        });
      }
      const crossVolSeams = candidateSeams.filter((s) => s.crossVolume);
      const recentSeams = candidateSeams.filter((s) => !s.crossVolume).slice(-5);
      const seamSamples = [...crossVolSeams, ...recentSeams].slice(0, 8);

      const scannedCount = docs.filter((d) => Boolean(d.doc)).length;
      const mechanicalSummary: HealthMechanicalSummary = {
        scannedCount,
        missingPositions,
        avgHanCount: scannedCount > 0 ? Math.round(totalHan / scannedCount) : 0,
        avgDialogueRatio: scannedCount > 0 ? Math.round((totalRatio / scannedCount) * 10) / 10 : 0,
        flaggedChapters,
        seamSampleCount: seamSamples.length,
      };

      return { localFindings, chapterSummaries, mechanicalSummary, seamSamples };
    });

    ctx.state.localFindings = audited.localFindings;
    ctx.state.chapterSummaries = audited.chapterSummaries;
    ctx.state.mechanicalSummary = audited.mechanicalSummary;

    const ms = audited.mechanicalSummary;
    const packetText = [
      `体检范围：第 1 至第 ${req.upToChapter} 章`,
      `本地账本审计命中（${audited.localFindings.length} 项）：`,
      ...audited.localFindings.map((f) => `- [${f.severity}] ${f.title}：${f.detail}`),
      `正文机械体检（已扫 ${ms.scannedCount} 章，均章 ${ms.avgHanCount} 字，平均对话占比 ${ms.avgDialogueRatio}%）：`,
      ...(ms.missingPositions.length > 0 ? [`- 缺章序号：${ms.missingPositions.join("、")}`] : []),
      ...ms.flaggedChapters.slice(0, 10).map((c) => {
        const tags = [...c.hardIssues, ...c.softHints].join("；");
        return `- 第${c.position}章「${c.title}」（${c.hanCount}字 / 对话${c.dialogueRatio}%）：${tags}`;
      }),
      ...(audited.seamSamples.length > 0
        ? [
            `跨章/跨卷接缝抽样（${audited.seamSamples.length} 处，重点查微倒带与跨卷重置）：`,
            ...audited.seamSamples.map(
              (s) =>
                `- [${s.crossVolume ? "跨卷交界" : "相邻接缝"}] ${s.fromChapter} -> ${s.toChapter}\n  上章尾：${s.prevTail}\n  下章首：${s.nextHead}`,
            ),
          ]
        : []),
      ...(audited.chapterSummaries.length > 0
        ? [
            `近期章节摘要窗口（最近 ${audited.chapterSummaries.length} 章）：`,
            ...audited.chapterSummaries,
          ]
        : []),
    ].join("\n");
    const packetTokens = estimateTokensRaw(packetText);

    const packet: ContextPacket = {
      prefix: [
        {
          id: "health-audit-input",
          layer: 0,
          text: packetText,
          required: true,
          tokens: packetTokens,
          reason: "账本审计与跨章接缝机械基线",
          source: { kind: "bible", ref: "audit" },
        },
      ],
      suffix: [],
      omitted: [],
      estimate: packetTokens,
    };

    // 2. editor 复核
    const editorReview = await runner.stage(
      createHealthEditorStage(
        req.upToChapter,
        audited.localFindings,
        audited.chapterSummaries,
        audited.mechanicalSummary,
        audited.seamSamples,
      ),
      packet,
    );

    const seen = new Set<string>();
    const merged: AuditFinding[] = [];
    for (const f of [...audited.localFindings, ...editorReview.findings]) {
      const key = `${f.kind}:${f.refId}:${f.title}`;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(f);
      }
    }

    return {
      upToChapter: req.upToChapter,
      localFindings: audited.localFindings,
      mechanicalSummary: audited.mechanicalSummary,
      editorReview,
      findings: merged,
    };
  },
  async deliver(res, ctx): Promise<DeliveryReceipt> {
    const healthDir = path.join(ctx.target.path, "plan", "health");
    const marker = path.join(healthDir, `${ctx.runId}.marker.json`);
    const text = JSON.stringify(res, null, 2);

    if (await isAlreadyDelivered(marker, ctx.runId)) {
      return {
        runId: ctx.runId,
        deliveredPaths: [],
        contentHash: sha256(text),
        summary: "已幂等交付十章体检报告",
      };
    }

    const report = path.join(healthDir, `up-to-${res.upToChapter}.json`);
    await atomicWrite(report, text);
    await atomicWrite(marker, buildDeliveryMarker(ctx.runId, text));
    return {
      runId: ctx.runId,
      deliveredPaths: [report],
      contentHash: sha256(text),
      summary: `十章体检完成，发现 ${res.findings.length} 项提示（${res.editorReview.summary}）`,
    };
  },
  async recover(record, ctx) {
    const marker = path.join(ctx.target.path, "plan", "health", `${record.id}.marker.json`);
    return (await isAlreadyDelivered(marker, record.id)) ? "delivered" : "resume";
  },
};
