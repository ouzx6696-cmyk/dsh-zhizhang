/**
 * ProposalCard 落盘执行器：覆盖全 13 类结构化提案（番茄 10 类 + 头条 3 类）。
 * 严禁静默 return：任何必填载荷缺失均显式抛错，杜绝空跑并误标“已确认写入”。
 */
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import type { BibleOp, Provenance } from "@zhizhang/fanqie/bible";
import {
  BIBLE_OP_TYPES,
  WritingProfileSchema,
  type WritingProfile,
} from "@zhizhang/fanqie/schemas";
import type { TechniqueCardView } from "../../../shared/contract/index.js";
import type { ActionProposal } from "../../../shared/types";
import type { Target } from "../../../shared/views";
import { navigate } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { desktopStore } from "../../state/store";

function asLayer(value: string): TechniqueCardView["layer"] {
  if (
    value === "book" ||
    value === "arc" ||
    value === "unit" ||
    value === "chapter" ||
    value === "scene" ||
    value === "line"
  ) {
    return value;
  }
  return undefined;
}

function asDimension(value: string): TechniqueCardView["dimension"] {
  if (
    value === "structure" ||
    value === "character" ||
    value === "rhythm" ||
    value === "hook" ||
    value === "prose" ||
    value === "commercial"
  ) {
    return value;
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBibleOp(value: unknown): value is BibleOp {
  return isRecord(value) && typeof value.type === "string" && BIBLE_OP_TYPES.has(value.type);
}

function isProvenance(value: unknown): value is Provenance {
  return (
    isRecord(value) &&
    (value.source === "plan" || value.source === "ledger" || value.source === "author") &&
    typeof value.at === "string" &&
    value.at.length > 0
  );
}

export function readString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  return typeof val === "string" ? val : "";
}

function readNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function readStrings(obj: Record<string, unknown>, key: string): string[] {
  const val = obj[key];
  return Array.isArray(val)
    ? val.filter((v): v is string => typeof v === "string" && Boolean(v.trim()))
    : [];
}

function failMissing(_kind: string, detail: string): never {
  throw new Error(C.proposal.missingParam(detail));
}

export interface ApplyProposalResult {
  toast?: string;
  toastTone?: "success" | "warning";
  jumpBiblePending?: boolean;
}

export async function applyProposal(
  target: Target,
  proposal: ActionProposal,
): Promise<ApplyProposalResult | void> {
  const payload = proposal.payload;
  switch (proposal.kind) {
    case "fanqie.bible": {
      const ops: BibleOp[] = Array.isArray(payload.ops) ? payload.ops.filter(isBibleOp) : [];
      if (ops.length === 0) failMissing(proposal.kind, "设定集条目为空");
      const from: Provenance = isProvenance(payload.from)
        ? payload.from
        : { source: "ledger", at: new Date().toISOString() };
      const proposed = await desktop.workbench("fanqie.bible.propose", {
        work: target.path,
        ops,
        from,
      });
      const cleanIds = proposed.items.filter((item) => !item.conflictsWith).map((item) => item.id);
      let skippedCount = proposed.items.length - cleanIds.length;
      let appliedCount = 0;
      if (cleanIds.length > 0) {
        const decided = await desktop.workbench("fanqie.bible.decideMany", {
          work: target.path,
          ids: cleanIds,
          decision: "accept",
        });
        appliedCount = decided.applied;
        skippedCount += decided.skipped.length;
      }
      if (skippedCount > 0) {
        return {
          toast: C.proposal.appliedPartialConflicts(appliedCount, skippedCount),
          toastTone: "warning",
          jumpBiblePending: true,
        };
      }
      return;
    }
    case "fanqie.outline": {
      const rawList = Array.isArray(payload.outlines)
        ? payload.outlines.filter(isRecord)
        : isRecord(payload.outline)
          ? [payload.outline]
          : [];
      if (rawList.length === 0) failMissing(proposal.kind, "章纲列表为空");
      const currentPlan = await desktop.workbench("fanqie.plan.get", { work: target.path });
      const map = new Map(currentPlan.outlines.map((o) => [o.position, o]));
      let added = 0;
      for (const raw of rawList) {
        const position = readNumber(raw, "position");
        const title = readString(raw, "title");
        if (!position || !title) continue;
        added += 1;
        const rhythmIntent = readString(raw, "rhythmIntent");
        const involvedEntities = readStrings(raw, "involvedEntities");
        const payoffThreads = readStrings(raw, "payoffThreads");
        map.set(position, {
          position,
          ...(readNumber(raw, "volume") !== undefined ? { volume: readNumber(raw, "volume") } : {}),
          ...(readString(raw, "actId") ? { actId: readString(raw, "actId") } : {}),
          title,
          synopsis: readString(raw, "synopsis"),
          conflict: readString(raw, "conflict"),
          hook: readString(raw, "hook"),
          ...(readString(raw, "emotionBeat")
            ? { emotionBeat: readString(raw, "emotionBeat") }
            : {}),
          ...(rhythmIntent === "short_cliff" ||
          rhythmIntent === "steady" ||
          rhythmIntent === "buildup" ||
          rhythmIntent === "climax"
            ? { rhythmIntent }
            : {}),
          ...(involvedEntities.length > 0 ? { involvedEntities } : {}),
          ...(payoffThreads.length > 0 ? { payoffThreads } : {}),
        });
      }
      if (added === 0) failMissing(proposal.kind, "有效章纲条目为空");
      const merged = [...map.values()].sort((a, b) => a.position - b.position);
      await desktop.workbench("fanqie.plan.save", {
        work: target.path,
        outlines: merged,
        baseOutlines: currentPlan.outlines,
      });
      return;
    }
    case "fanqie.plan.promote": {
      const proposalId = readString(payload, "proposalId");
      if (!proposalId) failMissing(proposal.kind, "proposalId");
      await desktop.workbench("fanqie.plan.promote", { work: target.path, proposalId });
      return;
    }
    case "fanqie.chapter": {
      const chapter = readString(payload, "chapter") || readString(payload, "chapterId");
      const title = readString(payload, "title");
      if (!chapter) failMissing(proposal.kind, "章节编号");
      const hasBody = typeof payload.body === "string" && payload.body.trim().length > 0;
      if (!hasBody) {
        await desktop.workbench("fanqie.chapter.save", {
          work: target.path,
          chapter,
          base: "",
          body: "",
          title: title || undefined,
          createOnly: true,
        });
        await navigate({ kind: "writing", chapterId: chapter });
        return;
      }
      const base = readString(payload, "base").trim();
      if (!base) failMissing(proposal.kind, "章节版本基线 base（请重新生成提案）");
      const existing = await desktop.workbench("fanqie.chapter.get", {
        work: target.path,
        chapter,
      });
      const undoSnapshot = {
        target,
        chapter,
        title: existing.title,
        body: existing.body,
      };
      const saved = await desktop.workbench("fanqie.chapter.save", {
        work: target.path,
        chapter,
        base,
        body: readString(payload, "body"),
        title: title || undefined,
      });
      desktopStore.set({ adoptedUndo: { ...undoSnapshot, afterRevision: saved.revision } });
      await navigate({ kind: "writing", chapterId: chapter });
      return;
    }
    case "fanqie.chapter.review": {
      const chapter = readString(payload, "chapter") || readString(payload, "chapterId");
      const base = readString(payload, "base").trim();
      const verdictRaw = readString(payload, "verdict");
      const verdict =
        verdictRaw === "pass" || verdictRaw === "revise" || verdictRaw === "reject"
          ? verdictRaw
          : "pass";
      if (!chapter) failMissing(proposal.kind, "chapterId");
      if (!base) failMissing(proposal.kind, "章节版本基线 base（请重新生成审读提案）");
      await desktop.workbench("fanqie.chapter.review", {
        work: target.path,
        chapter,
        verdict,
        quotes: readStrings(payload, "quotes"),
        base,
      });
      return;
    }
    case "fanqie.chapter.finalize": {
      const chapter = readString(payload, "chapter") || readString(payload, "chapterId");
      const base = readString(payload, "base").trim();
      if (!chapter) failMissing(proposal.kind, "chapterId");
      if (!base) failMissing(proposal.kind, "章节版本基线 base（请重新生成定稿提案）");
      await desktop.workbench("fanqie.chapter.finalize", {
        work: target.path,
        chapter,
        base,
      });
      return;
    }
    case "fanqie.chapter.merge": {
      const directIds = readStrings(payload, "chapterIds");
      const chapterIds =
        directIds.length >= 2 ? directIds : readStrings(payload, "sourceChapterIds");
      if (chapterIds.length < 2) failMissing(proposal.kind, "至少需要 2 个章节 ID");
      await desktop.workbench("fanqie.chapter.merge", {
        work: target.path,
        chapterIds,
        ...(readString(payload, "title") ? { title: readString(payload, "title") } : {}),
        ...(typeof payload.renumberSubsequent === "boolean"
          ? { renumberSubsequent: payload.renumberSubsequent }
          : {}),
      });
      return;
    }
    case "fanqie.library.bind": {
      const sourceId = readString(payload, "sourceId");
      const cardIds = readStrings(payload, "cardIds");
      const scopeRaw = readString(payload, "scope");
      if (!sourceId || cardIds.length === 0) failMissing(proposal.kind, "sourceId 或 cardIds");
      await desktop.workbench("fanqie.reference.bind", {
        work: target.path,
        sourceId,
        cardIds,
        ...(scopeRaw === "work" || scopeRaw === "chapter" ? { scope: scopeRaw } : {}),
        ...(readString(payload, "chapterId")
          ? { chapterId: readString(payload, "chapterId") }
          : {}),
      });
      return;
    }
    case "fanqie.library.save": {
      const sourceId = readString(payload, "sourceId");
      const rawCards = Array.isArray(payload.cards) ? payload.cards.filter(isRecord) : [];
      const libraryRoot = desktopStore.get().workspace?.roots.library ?? "";
      if (!libraryRoot) failMissing(proposal.kind, "拆书库目录未配置");
      if (!sourceId || rawCards.length === 0) failMissing(proposal.kind, "sourceId 或 cards");
      const cards: TechniqueCardView[] = rawCards.map((c) => {
        const layer = asLayer(readString(c, "layer"));
        const dimension = asDimension(readString(c, "dimension"));
        return {
          id: readString(c, "id"),
          title: readString(c, "title"),
          category: readString(c, "category"),
          pattern: readString(c, "pattern"),
          example: readString(c, "example") || readStrings(c, "examples").join("\n"),
          usage: readString(c, "usage"),
          ...(layer ? { layer } : {}),
          ...(dimension ? { dimension } : {}),
          ...(readStrings(c, "steps").length ? { steps: readStrings(c, "steps") } : {}),
          ...(readStrings(c, "mustNotCopy").length
            ? { mustNotCopy: readStrings(c, "mustNotCopy") }
            : {}),
          ...(readString(c, "transfer") ? { transfer: readString(c, "transfer") } : {}),
          ...(readString(c, "failWhen") ? { failWhen: readString(c, "failWhen") } : {}),
        };
      });
      await desktop.workbench("library.cards.save", {
        libraryRoot,
        sourceId,
        cards,
      });
      return;
    }
    case "fanqie.work.settings": {
      const gradeRaw = readString(payload, "grade");
      const scaleRaw = readString(payload, "scale");
      const profile = readString(payload, "profile") || readString(payload, "stylePack");
      const tagsRaw = readStrings(payload, "tags");
      const targetWords = readNumber(payload, "targetWords");
      const dailyTargetChars = readNumber(payload, "dailyTargetChars");
      const targetTotalWords = readNumber(payload, "targetTotalWords");
      const patch: {
        targetWords?: number;
        publishedThrough?: string;
        dailyTargetChars?: number;
        targetTotalWords?: number;
        grade?: "economy" | "standard" | "premium";
        scale?: "short" | "medium" | "long";
        writing?: WritingProfile;
        profile?: string;
        synopsis?: string;
        tags?: string[];
      } = {};
      if (targetWords !== undefined) patch.targetWords = targetWords;
      if (typeof payload.publishedThrough === "string") {
        patch.publishedThrough = payload.publishedThrough.trim();
      }
      if (dailyTargetChars !== undefined) patch.dailyTargetChars = dailyTargetChars;
      if (targetTotalWords !== undefined) patch.targetTotalWords = targetTotalWords;
      if (gradeRaw === "economy" || gradeRaw === "standard" || gradeRaw === "premium") {
        patch.grade = gradeRaw;
      }
      if (scaleRaw === "short" || scaleRaw === "medium" || scaleRaw === "long") {
        patch.scale = scaleRaw;
      }
      if (payload.writing !== undefined)
        patch.writing = WritingProfileSchema(payload.writing, "writing");
      if (profile) patch.profile = profile;
      if (typeof payload.synopsis === "string") patch.synopsis = payload.synopsis;
      if (tagsRaw.length) patch.tags = tagsRaw;
      if (Object.keys(patch).length === 0) failMissing(proposal.kind, "至少需要 1 项待修改设置");
      await desktop.workbench("fanqie.work.settings", { work: target.path, ...patch });
      return;
    }
    case "toutiao.source": {
      const sourceId = readString(payload, "sourceId");
      const content = readString(payload, "content");
      const kindRaw = readString(payload, "kind");
      const kind = kindRaw === "file" || kindRaw === "classic" ? kindRaw : "paste";
      if (!sourceId || !content) failMissing(proposal.kind, "sourceId 或 content");
      await desktop.workbench("toutiao.source.register", {
        articleDir: target.path,
        sourceId,
        kind,
        content,
      });
      return;
    }
    case "toutiao.transition": {
      const to = readString(payload, "to");
      if (!to) failMissing(proposal.kind, "目标状态 to");
      await desktop.workbench("toutiao.article.transition", {
        articleDir: target.path,
        to,
        expectedRevision: readString(payload, "expectedRevision"),
      });
      return;
    }
    case "toutiao.deliver": {
      const title = readString(payload, "title");
      const body = readString(payload, "body");
      const expectedRevision = readString(payload, "expectedRevision");
      if (!title || !body) failMissing(proposal.kind, "交稿标题或正文为空，请先起草正文");
      await desktop.workbench("toutiao.article.deliver", {
        articleDir: target.path,
        title,
        body,
        ...(expectedRevision ? { expectedRevision } : {}),
      });
      return;
    }
    default:
      throw new Error(`不支持的提案类型：${proposal.kind}`);
  }
}
