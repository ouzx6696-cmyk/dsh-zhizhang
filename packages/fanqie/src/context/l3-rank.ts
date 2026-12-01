import type { KnowledgeRow, Thread } from "../bible/types.js";
import type { ChapterContextInput } from "./layers.js";

const MAX_L3_KNOWLEDGE = 24;
const MAX_L3_NON_DUE_THREADS = 16;

function collectTerms(input: ChapterContextInput): string[] {
  const terms: string[] = [];
  for (const h of input.hits) {
    if (h.entity.name.trim()) terms.push(h.entity.name.trim());
    for (const alias of h.entity.aliases) {
      if (alias.trim()) terms.push(alias.trim());
    }
  }
  return terms;
}

/** 对知情条目按当前章出场人物/章纲相关性排序并截断上限，防止长篇后期 L3 膨胀。 */
export function selectL3Knowledge(input: ChapterContextInput): KnowledgeRow[] {
  const rows = input.view.knowledge;
  if (rows.length <= MAX_L3_KNOWLEDGE) return [...rows];
  const terms = collectTerms(input);
  const hay = `${input.outlineText}\n${input.authorNote ?? ""}\n${input.previousSummary ?? ""}`;
  return [...rows]
    .sort((a, b) => {
      const aScore =
        (terms.some((t) => a.holder.includes(t) || a.fact.includes(t)) ? 2 : 0) +
        (a.fact.length >= 2 && hay.includes(a.fact) ? 1 : 0);
      const bScore =
        (terms.some((t) => b.holder.includes(t) || b.fact.includes(t)) ? 2 : 0) +
        (b.fact.length >= 2 && hay.includes(b.fact) ? 1 : 0);
      return bScore - aScore || b.since - a.since;
    })
    .slice(0, MAX_L3_KNOWLEDGE);
}

/** 始终保留全部到期伏笔，其余未结线索按在场相关度与近期活跃排序并控量。 */
export function selectL3Threads(input: ChapterContextInput): Thread[] {
  const threads = input.view.threads;
  const due: Thread[] = [];
  const rest: Thread[] = [];
  for (const t of threads) {
    if (t.plannedPayoff !== undefined && t.plannedPayoff <= input.position) due.push(t);
    else rest.push(t);
  }
  due.sort((a, b) => (a.plannedPayoff ?? 0) - (b.plannedPayoff ?? 0) || a.opened - b.opened);
  const terms = collectTerms(input);
  const hay = `${input.outlineText}\n${input.authorNote ?? ""}\n${input.previousSummary ?? ""}`;
  rest.sort((a, b) => {
    const score = (t: Thread) => {
      const text = `${t.title}\n${t.beats.at(-1)?.note ?? ""}`;
      const hit =
        terms.some((term) => text.includes(term)) || (t.title.length >= 2 && hay.includes(t.title));
      return hit ? 1 : 0;
    };
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    const aLast = a.beats.at(-1)?.chapter ?? a.opened;
    const bLast = b.beats.at(-1)?.chapter ?? b.opened;
    return bLast - aLast || a.opened - b.opened;
  });
  return [...due, ...rest.slice(0, MAX_L3_NON_DUE_THREADS)];
}
