import type {
  AuditFinding,
  Bible,
  BibleOp,
  Entity,
  Evidence,
  KnowledgeRow,
  SettlementKind,
  StateEntry,
} from "./types.js";

function statesOverlap(a: StateEntry, b: StateEntry): boolean {
  const aUntil = a.until ?? Number.POSITIVE_INFINITY;
  const bUntil = b.until ?? Number.POSITIVE_INFINITY;
  return a.since < bUntil && b.since < aUntil;
}

export function extractOpEvidence(op: BibleOp): Evidence | undefined {
  if (op.type === "state.add") return op.entry.evidence;
  if (op.type === "knowledge.set") return op.row.evidence;
  if (op.type === "thread.upsert") return op.thread.beats[0]?.evidence;
  return undefined;
}

const LOCK_NEGATION_RE = /(?:取消|解除|打破|违背|失去|废除|不再|背叛|消失|清除|放弃|毁坏|损毁)/;
const LOCK_PROHIBITION_PREFIX_RE = /^(?:从不|绝不|严禁|禁止|不能|不可|不会|永不|不得|切忌)/;
const VALUE_NEGATION_BEFORE_RE = /(?:未|没|没有|绝不|从不|不再|不会|不可|不能|并未|拒绝)$/;
const KNOWLEDGE_IGNORANCE_RE = /(?:不知|未知|并不知|毫不知情|未察觉|没察觉|瞒着|未告知|蒙在鼓里)/;

function stateBreaksLock(entity: Entity | undefined, entry: StateEntry): boolean {
  if (!entity || entity.locked.length === 0) return false;
  const field = entry.field.trim();
  const value = entry.value.trim();
  return entity.locked.some((rule) => {
    const trimmed = rule.trim();
    if (trimmed.length < 2) return false;
    if (field.length >= 2 && trimmed.includes(field) && !value.includes(trimmed)) {
      const afterField = trimmed
        .slice(trimmed.indexOf(field) + field.length)
        .replace(/^[为是：:\s]+/, "");
      const lockedAtom = afterField.split(/[，,。；;]/)[0]?.trim() ?? "";
      if (!lockedAtom || !value.includes(lockedAtom)) {
        return true;
      }
    }
    const prohibMatch = LOCK_PROHIBITION_PREFIX_RE.exec(trimmed);
    if (prohibMatch) {
      const forbiddenAction = trimmed.slice(prohibMatch[0].length).trim();
      const idx = forbiddenAction.length >= 2 ? value.indexOf(forbiddenAction) : -1;
      if (idx >= 0) {
        const prefixBefore = value.slice(0, idx);
        if (!VALUE_NEGATION_BEFORE_RE.test(prefixBefore)) return true;
      }
    }
    if (LOCK_NEGATION_RE.test(value)) {
      const token = trimmed.split(/[：:，,。；;]/)[0]?.trim() ?? "";
      const core = token.replace(LOCK_PROHIBITION_PREFIX_RE, "").trim();
      const matchTarget = core.length >= 2 ? core : token;
      if (matchTarget.length >= 2 && (value.includes(matchTarget) || field.includes(matchTarget))) {
        return true;
      }
    }
    return false;
  });
}

function buildEntityLookup(entities: readonly Entity[]): Map<string, Entity> {
  const map = new Map<string, Entity>();
  for (const entity of entities) {
    map.set(entity.id, entity);
    if (entity.name) map.set(entity.name, entity);
    for (const alias of entity.aliases) {
      if (alias && !map.has(alias)) map.set(alias, entity);
    }
  }
  return map;
}

export function describeOpConflict(conflict: string): string {
  if (conflict.startsWith("lock:")) {
    return `与实体「${conflict.slice(5)}」的锁定规则冲突`;
  }
  return `与已有设定记录（${conflict}）冲突`;
}

export function detectOpConflict(
  bible: Bible,
  op: BibleOp,
  settlement?: SettlementKind,
): string | undefined {
  if (op.type === "state.add") {
    const entityLookup = buildEntityLookup(bible.entities);
    const targetEntity = entityLookup.get(op.entry.entity);
    const keyOf = (entity: string) => entityLookup.get(entity)?.id ?? entity;
    const targetKey = keyOf(op.entry.entity);
    if (stateBreaksLock(targetEntity, op.entry)) {
      return `lock:${targetEntity?.id ?? op.entry.entity}`;
    }
    const conflict = bible.states.find((s) => {
      if (keyOf(s.entity) !== targetKey || s.field !== op.entry.field) return false;
      if (s.value === op.entry.value) return false;
      if (s.mode !== "replace" && op.entry.mode !== "replace") return false;
      // 正常的跨章状态推进（开放式 replace 状态在后续章节被新 replace 状态接替）由 applyBibleOp 自动闭环，不算冲突
      if (
        s.mode === "replace" &&
        op.entry.mode === "replace" &&
        s.until === undefined &&
        s.since < op.entry.since
      ) {
        return false;
      }
      return statesOverlap(s, op.entry);
    });
    return conflict?.id;
  }

  if (op.type === "knowledge.set") {
    const entityLookup = buildEntityLookup(bible.entities);
    const keyOf = (holder: string) => entityLookup.get(holder)?.id ?? holder;
    const targetHolder = keyOf(op.row.holder);
    const conflict = bible.knowledge.find((k) => {
      if (keyOf(k.holder) !== targetHolder || k.fact !== op.row.fact) return false;
      if (k.since === op.row.since && k.level !== op.row.level) return true;
      if (
        k.since < op.row.since &&
        (k.level === "知情" || k.level === "公开") &&
        op.row.level === "不知"
      ) {
        return true;
      }
      if (
        op.row.since < k.since &&
        (op.row.level === "知情" || op.row.level === "公开") &&
        k.level === "不知"
      ) {
        return true;
      }
      return false;
    });
    return conflict?.id;
  }

  if (op.type === "entity.upsert") {
    const existing = bible.entities.find((e) => e.id === op.entity.id);
    if (existing && existing.locked.length > 0) {
      const nextText = `${op.entity.name}\n${op.entity.summary}`;
      const prevText = `${existing.name}\n${existing.summary}`;
      const nextLocked = new Set(op.entity.locked.map((s) => s.trim()).filter(Boolean));
      const isAuthorReplace = op.entity.provenance.source === "author" && settlement === undefined;
      const droppedLock =
        isAuthorReplace &&
        existing.locked.some(
          (lockedTerm) => lockedTerm.trim().length > 0 && !nextLocked.has(lockedTerm.trim()),
        );
      const brokenText =
        settlement !== "update_profile" &&
        existing.locked.some(
          (lockedTerm) =>
            lockedTerm.trim().length > 0 &&
            prevText.includes(lockedTerm) &&
            !nextText.includes(lockedTerm),
        );
      if (droppedLock || brokenText) return `lock:${existing.id}`;
    }
    return undefined;
  }

  if (op.type === "thread.upsert") {
    const existing = bible.threads.find(
      (t) => t.id === op.thread.id && t.status === "paid" && op.thread.status === "open",
    );
    return existing?.id;
  }

  return undefined;
}

/** 在已按 since 升序排列的知情记录中二分定位 <= position 的最后一条。 */
function latestKnowledgeAt(
  sorted: readonly KnowledgeRow[],
  position: number,
): KnowledgeRow | undefined {
  let lo = 0;
  let hi = sorted.length - 1;
  let hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid].since <= position) {
      hit = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return hit === -1 ? undefined : sorted[hit];
}

export function auditBibleData(bible: Bible, upTo: number): AuditFinding[] {
  const findings: AuditFinding[] = [];
  const entityNames = new Map(bible.entities.map((e) => [e.id, e.name]));

  for (const thread of bible.threads) {
    if (thread.status !== "open") continue;
    const lastBeatChapter = thread.beats.reduce(
      (max, beat) => (beat.chapter <= upTo && beat.chapter > max ? beat.chapter : max),
      thread.opened,
    );
    if (thread.plannedPayoff !== undefined && upTo >= thread.plannedPayoff) {
      findings.push({
        kind: "due_unpaid",
        severity: "warn",
        title: `线索到期未兑现：${thread.title}`,
        detail: `计划于第 ${thread.plannedPayoff} 章兑现，当前已到第 ${upTo} 章`,
        refId: thread.id,
      });
    } else if (upTo - lastBeatChapter >= 10) {
      findings.push({
        kind: "forgotten_thread",
        severity: "warn",
        title: `遗忘线索：${thread.title}`,
        detail: `第 ${lastBeatChapter} 章推进后超过 10 章未再提及`,
        refId: thread.id,
      });
    }
  }

  const stateGroups = new Map<string, StateEntry[]>();
  for (const s of bible.states) {
    if (s.since > upTo) continue;
    const key = `${s.entity}\0${s.field}`;
    const list = stateGroups.get(key);
    if (list) list.push(s);
    else stateGroups.set(key, [s]);
  }
  for (const group of stateGroups.values()) {
    const sorted = [...group].sort((a, b) => a.since - b.since || a.id.localeCompare(b.id));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i];
        const b = sorted[j];
        if (a.value === b.value) continue;
        if (a.mode !== "replace" && b.mode !== "replace") continue;
        if (!statesOverlap(a, b)) continue;
        const entityName = entityNames.get(a.entity) ?? a.entity;
        findings.push({
          kind: "state_conflict",
          severity: "bad",
          title: `状态冲突：${entityName} 的「${a.field}」`,
          detail: `第 ${a.since} 章起「${a.value}」与第 ${b.since} 章起「${b.value}」时间窗重叠`,
          refId: b.id,
        });
      }
    }
  }

  const entityLookup = buildEntityLookup(bible.entities);
  const knowledgeGroups = new Map<string, KnowledgeRow[]>();
  for (const k of bible.knowledge) {
    if (k.since > upTo) continue;
    const holderKey = entityLookup.get(k.holder)?.id ?? k.holder;
    const key = `${holderKey}\0${k.fact}`;
    const list = knowledgeGroups.get(key);
    if (list) list.push(k);
    else knowledgeGroups.set(key, [k]);
  }

  const reportedLeaks = new Set<string>();
  const sortedGroups: Array<{ sorted: KnowledgeRow[]; holderNames: string[]; fact: string }> = [];

  for (const group of knowledgeGroups.values()) {
    const sorted = [...group].sort((a, b) => a.since - b.since || a.id.localeCompare(b.id));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const a = sorted[i];
        const b = sorted[j];
        const sameChapterConflict = a.since === b.since && a.level !== b.level;
        const regressed = (a.level === "知情" || a.level === "公开") && b.level === "不知";
        if (!sameChapterConflict && !regressed) continue;
        reportedLeaks.add(b.id);
        findings.push({
          kind: "knowledge_leak",
          severity: "bad",
          title: `知情冲突：${b.holder} 对「${b.fact}」`,
          detail: sameChapterConflict
            ? `第 ${b.since} 章同时记录为「${a.level}」与「${b.level}」`
            : `第 ${a.since} 章已「${a.level}」，第 ${b.since} 章却回退为「${b.level}」`,
          refId: b.id,
        });
      }
    }

    const sample = sorted[0];
    if (sample && sample.fact.trim().length >= 2) {
      const entity = entityLookup.get(sample.holder);
      const holderNames = (
        entity ? [sample.holder, entity.name, ...entity.aliases] : [sample.holder]
      ).filter((n) => n.trim().length > 0);
      sortedGroups.push({ sorted, holderNames, fact: sample.fact });
    }
  }

  for (const ch of bible.chapters) {
    if (ch.position > upTo) continue;
    const chapterText = `${ch.summary}\n${ch.handoff.ending}`;
    for (const { sorted, holderNames, fact } of sortedGroups) {
      const factIdx = chapterText.indexOf(fact);
      if (factIdx < 0) continue;
      const factWindow = chapterText.slice(
        Math.max(0, factIdx - 32),
        Math.min(chapterText.length, factIdx + fact.length + 32),
      );
      if (KNOWLEDGE_IGNORANCE_RE.test(factWindow)) continue;
      const latest = latestKnowledgeAt(sorted, ch.position);
      if (!latest || (latest.level !== "不知" && latest.level !== "误认")) continue;
      const mentionsHolder = holderNames.some((n) => chapterText.includes(n));
      if (mentionsHolder) {
        const dedupKey = `${latest.id}:${ch.position}`;
        if (reportedLeaks.has(dedupKey)) continue;
        reportedLeaks.add(dedupKey);
        findings.push({
          kind: "knowledge_leak",
          severity: "bad",
          title: `知情越界：${latest.holder} 在第 ${ch.position} 章涉及「${latest.fact}」`,
          detail: `第 ${ch.position} 章摘要或交接提及「${latest.fact}」，但 ${latest.holder} 当前知情级别为「${latest.level}」`,
          refId: latest.id,
        });
      }
    }
  }

  return findings;
}
