import type { ProposeOpMeta } from "../../bible/store.js";
import type { Bible, BibleOp, ChapterRecord, Provenance } from "../../bible/types.js";
import { readWorkPlan } from "../../commands/plan.js";

/** 若当前章恰好落在某幕或某卷的收尾章，生成可审阅的阶段记忆摘要提案。 */
export async function buildMilestoneRollupOps(opts: {
  workPath: string;
  position: number;
  bible: Bible;
  currentRecord?: ChapterRecord;
  openThreads?: readonly string[];
  provenance: Provenance;
}): Promise<Array<{ op: BibleOp; meta: ProposeOpMeta }>> {
  const plan = await readWorkPlan(opts.workPath).catch(() => undefined);
  if (!plan || plan.volumes.length === 0) return [];

  const chaptersByPos = new Map<number, ChapterRecord>();
  for (const ch of opts.bible.chapters) chaptersByPos.set(ch.position, ch);
  if (opts.currentRecord) chaptersByPos.set(opts.currentRecord.position, opts.currentRecord);

  const openThreadTitles = (
    opts.openThreads ?? opts.bible.threads.filter((t) => t.status === "open").map((t) => t.title)
  ).slice(0, 8);

  const summarizeSpan = (start: number, end: number, fallbackTitle: string) => {
    const records = [...chaptersByPos.values()]
      .filter((c) => c.position >= start && c.position <= end)
      .sort((a, b) => a.position - b.position);
    const turns = records
      .map((c) => c.hook.trim())
      .filter(Boolean)
      .slice(-4);
    const summary =
      records.length > 0
        ? records
            .slice(-5)
            .map((c) => `第${c.position}章：${c.summary}`)
            .join("；")
            .slice(0, 360)
        : fallbackTitle;
    return { summary, turns };
  };

  const out: Array<{ op: BibleOp; meta: ProposeOpMeta }> = [];
  for (const vol of plan.volumes) {
    for (const act of vol.acts) {
      if (act.endChapter === opts.position) {
        const { summary, turns } = summarizeSpan(act.startChapter, act.endChapter, act.goal);
        out.push({
          op: {
            type: "rollup.upsert",
            rollup: {
              id: `rollup-act-${act.id}`,
              scope: "act",
              volume: vol.volume,
              actId: act.id,
              title: act.title,
              startChapter: act.startChapter,
              endChapter: act.endChapter,
              summary,
              keyTurns: turns,
              openThreads: openThreadTitles,
              provenance: opts.provenance,
            },
          },
          meta: { located: true, settlement: "settle_long_term" },
        });
      }
    }
    if (vol.endChapter === opts.position) {
      const { summary, turns } = summarizeSpan(vol.startChapter, vol.endChapter, vol.summary);
      out.push({
        op: {
          type: "rollup.upsert",
          rollup: {
            id: `rollup-vol-${vol.volume}`,
            scope: "volume",
            volume: vol.volume,
            title: vol.title,
            startChapter: vol.startChapter,
            endChapter: vol.endChapter,
            summary,
            keyTurns: turns,
            openThreads: openThreadTitles,
            provenance: opts.provenance,
          },
        },
        meta: { located: true, settlement: "settle_long_term" },
      });
    }
  }
  return out;
}
