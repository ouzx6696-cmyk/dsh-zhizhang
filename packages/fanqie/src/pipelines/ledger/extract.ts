import { shortHash } from "@zhizhang/core/fs";
import { arr, int, lit, obj, opt, record, str, type Infer } from "@zhizhang/core/schema";
import type { ProposeOpMeta } from "../../bible/store.js";
import type { Bible, BibleOp, Entity, SettlementKind, Thread } from "../../bible/types.js";
import { mergeUniqueStrings } from "../../bible/view.js";

const ExtractedHandoffSchema = obj(
  {
    ending: str({ min: 1 }),
    openQuestions: opt(arr(str(), { max: 12 })),
    positions: opt(record(str())),
    carried: opt(arr(str(), { max: 12 })),
    hook: opt(str()),
    emotion: opt(str()),
  },
  { strict: false },
);

export const ExtractedDeltaSchema = obj(
  {
    deltas: arr(
      obj(
        {
          quote: str({ min: 1 }),
          kind: lit("entity", "state", "thread", "knowledge"),
          targetId: str({ min: 1 }),
          name: str({ min: 1 }),
          detail: str({ min: 1 }),
          entityKind: opt(lit("character", "item", "place", "faction", "rule", "term")),
          aliases: opt(arr(str(), { max: 10 })),
          voiceAnchor: opt(str({ max: 200 })),
          locked: opt(arr(str(), { max: 10 })),
          field: opt(str()),
          value: opt(str()),
          stateMode: opt(lit("replace", "add")),
          threadKind: opt(lit("foreshadow", "mystery", "promise", "debt")),
          threadAction: opt(lit("plant", "push", "pay")),
          plannedPayoff: opt(int({ min: 1 })),
          level: opt(lit("不知", "怀疑", "误认", "知情", "公开")),
          settlement: opt(lit("resolve_short_term", "settle_long_term", "update_profile")),
        },
        { strict: false },
      ),
      { max: 40 },
    ),
    chapterSummary: opt(str()),
    handoff: opt(ExtractedHandoffSchema),
  },
  { strict: false },
);

export type ExtractedDeltaResult = Infer<typeof ExtractedDeltaSchema>;
export type ExtractedDelta = ExtractedDeltaResult["deltas"][number];

export const LEDGER_EXTRACT_SHAPE =
  'JSON 格式：{"deltas":[{"quote":"原文精确引文","kind":"entity|state|thread|knowledge","targetId":"优先复用已有实体或伏笔ID","name":"名称或事实","detail":"说明","entityKind":"character|item|place|faction|rule|term","aliases":["别名"],"voiceAnchor":"人物声线与口癖锚点","locked":["长期铁律"],"field":"状态字段","value":"状态值","stateMode":"replace|add","threadKind":"foreshadow|mystery|promise|debt","threadAction":"plant|push|pay","plannedPayoff":20,"level":"知情","settlement":"resolve_short_term|settle_long_term|update_profile"}],"chapterSummary":"80-160字本章摘要","handoff":{"ending":"章末现场","openQuestions":["未决问题"],"positions":{"人物":"位置"},"carried":["随身物"],"hook":"章末钩子","emotion":"情绪基调"}}';

const MAX_DIR_ENTITIES = 150;
const MAX_DIR_THREADS = 80;

export function formatBibleDirectory(bible: Bible, chapterBody = ""): string {
  const sections: string[] = [];
  if (bible.entities.length > 0) {
    const recentStateIds = new Set(bible.states.slice(-30).map((s) => s.entity));
    const scoredEntities = [...bible.entities].sort((a, b) => {
      const aHit =
        chapterBody &&
        (chapterBody.includes(a.name) || a.aliases.some((al) => al && chapterBody.includes(al)))
          ? 2
          : a.global || recentStateIds.has(a.id)
            ? 1
            : 0;
      const bHit =
        chapterBody &&
        (chapterBody.includes(b.name) || b.aliases.some((al) => al && chapterBody.includes(al)))
          ? 2
          : b.global || recentStateIds.has(b.id)
            ? 1
            : 0;
      return bHit - aHit;
    });
    const lines = scoredEntities.slice(0, MAX_DIR_ENTITIES).map((e) => {
      const aliases = e.aliases.length > 0 ? `（别名：${e.aliases.join("/")}）` : "";
      const lockNote = e.locked.length > 0 ? ` [铁律:${e.locked.join("；")}]` : "";
      return `- ${e.id} | ${e.name}${aliases} [${e.kind}]${lockNote}`;
    });
    sections.push(
      `【已有实体目录（优先复用 targetId，勿随意新建重复实体，勿删改铁律）】\n${lines.join("\n")}`,
    );
  }
  const openThreads = bible.threads.filter((t) => t.status === "open");
  if (openThreads.length > 0) {
    const sortedThreads = [...openThreads]
      .sort((a, b) => {
        const aHit = chapterBody && chapterBody.includes(a.title) ? 1 : 0;
        const bHit = chapterBody && chapterBody.includes(b.title) ? 1 : 0;
        return bHit - aHit || b.opened - a.opened;
      })
      .slice(0, MAX_DIR_THREADS);
    const lines = sortedThreads.map((t) => {
      const due = t.plannedPayoff !== undefined ? `，计划第${t.plannedPayoff}章兑现` : "";
      return `- ${t.id} | ${t.title} [${t.kind}]（第${t.opened}章埋下${due}）`;
    });
    sections.push(
      `【未结伏笔/悬念目录（推进填 push，回收填 pay 并复用 targetId）】\n${lines.join("\n")}`,
    );
  }
  return sections.join("\n\n");
}

function resolveExistingEntity(bible: Bible, delta: ExtractedDelta): Entity | undefined {
  return bible.entities.find(
    (e) => e.id === delta.targetId || e.name === delta.name || e.aliases.includes(delta.name),
  );
}

function resolveExistingThread(bible: Bible, delta: ExtractedDelta): Thread | undefined {
  return bible.threads.find((t) => t.id === delta.targetId || t.title === delta.name);
}

export function deltaToBibleOp(
  delta: ExtractedDelta,
  position: number,
  runId: string,
  nowIso: string,
  isLocated: boolean,
  bible: Bible,
): { op: BibleOp; meta: ProposeOpMeta } {
  const provenance = { source: "ledger" as const, run: runId, chapter: position, at: nowIso };
  const evidence = { chapter: position, quote: delta.quote, located: isLocated };
  const detailText = delta.detail;

  if (delta.kind === "entity") {
    const existing = resolveExistingEntity(bible, delta);
    const settlement: SettlementKind | undefined =
      delta.settlement ?? (existing ? "update_profile" : undefined);
    const meta: ProposeOpMeta = {
      evidence,
      located: isLocated,
      ...(settlement ? { settlement } : {}),
    };
    const mergedAliases = mergeUniqueStrings(existing?.aliases ?? [], delta.aliases ?? []);
    const mergedLocked = mergeUniqueStrings(existing?.locked ?? [], delta.locked ?? []);
    return {
      op: {
        type: "entity.upsert",
        entity: {
          id: existing?.id ?? delta.targetId,
          kind: delta.entityKind ?? existing?.kind ?? "character",
          name: delta.name || existing?.name || delta.targetId,
          aliases: mergedAliases,
          summary: detailText,
          ...(delta.voiceAnchor?.trim() || existing?.voiceAnchor
            ? { voiceAnchor: delta.voiceAnchor?.trim() || existing?.voiceAnchor }
            : {}),
          locked: mergedLocked,
          ...(existing?.global ? { global: true } : {}),
          ...(existing?.related ? { related: existing.related } : {}),
          provenance,
        },
      },
      meta,
    };
  }

  const meta: ProposeOpMeta = {
    evidence,
    located: isLocated,
    ...(delta.settlement ? { settlement: delta.settlement } : {}),
  };

  if (delta.kind === "state") {
    const existing = resolveExistingEntity(bible, delta);
    const targetId = existing?.id ?? delta.targetId;
    const field = delta.field ?? "状态";
    const fieldHash = shortHash(`${targetId}\0${field}\0${delta.value ?? detailText}`);
    return {
      op: {
        type: "state.add",
        entry: {
          id: `st-${targetId}-${position}-${fieldHash}`,
          entity: targetId,
          field,
          value: delta.value ?? detailText,
          since: position,
          mode: delta.stateMode ?? "replace",
          status: "planned",
          evidence,
          provenance,
        },
      },
      meta,
    };
  }

  if (delta.kind === "thread") {
    const existing = resolveExistingThread(bible, delta);
    const resolved = delta.threadAction === "pay" || delta.settlement === "resolve_short_term";
    const beatKind: "plant" | "push" | "pay" = resolved
      ? "pay"
      : (delta.threadAction ?? (existing ? "push" : "plant"));
    const plannedPayoff = delta.plannedPayoff ?? existing?.plannedPayoff;
    return {
      op: {
        type: "thread.upsert",
        thread: {
          id: existing?.id ?? delta.targetId,
          title: delta.name || existing?.title || delta.targetId,
          kind: delta.threadKind ?? existing?.kind ?? "foreshadow",
          opened: existing?.opened ?? position,
          ...(plannedPayoff !== undefined ? { plannedPayoff } : {}),
          beats: [
            {
              chapter: position,
              kind: beatKind,
              note: detailText,
              evidence,
            },
          ],
          status: resolved ? "paid" : "open",
        },
      },
      meta,
    };
  }

  const existingHolder = resolveExistingEntity(bible, delta);
  const holderName = existingHolder?.name || delta.name;
  const knHash = shortHash(`${holderName}\0${detailText}`);
  return {
    op: {
      type: "knowledge.set",
      row: {
        id: `kn-${existingHolder?.id ?? delta.targetId}-${position}-${knHash}`,
        fact: detailText,
        holder: holderName,
        level: delta.level ?? "知情",
        since: position,
        evidence,
      },
    },
    meta,
  };
}
