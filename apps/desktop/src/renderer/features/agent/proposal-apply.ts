/**
 * ProposalCard 落盘执行器：覆盖全 13 类结构化提案（番茄 10 类 + 头条 3 类）。
 * 严禁静默 return：任何必填载荷缺失均显式抛错，杜绝空跑并误标“已确认写入”。
 */
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import type { BibleOp, Provenance } from "@zhizhang/fanqie/bible";
import {
  BIBLE_OP_TYPES,
  ChapterOutlineInputSchema,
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
  /** 作者在确认弹窗中取消；调用方应恢复待确认，不得标记已写入。 */
  cancelled?: boolean;
}

export async function applyProposal(
  target: Target,
  proposal: ActionProposal,
): Promise<ApplyProposalResult | void> {
  const payload = proposal.payload;
  switch (proposal.kind) {
    case "fanqie.bible": {
      const ops: BibleOp[] = Array.isArray(payload.ops) ? payload.ops.filter(isBibleOp) : [];
      if (ops.length === 0) failMissing(proposal.kind, C.proposal.emptyBibleOps);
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
        ? payload.outlines
        : isRecord(payload.outline)
          ? [payload.outline]
          : [];
      if (!rawList.length) failMissing(proposal.kind, C.proposal.emptyOutlines);
      const baseRevision = readString(payload, "baseRevision");
      if (!baseRevision) failMissing(proposal.kind, C.proposal.outlineMissingVersion);
      const currentPlan = await desktop.workbench("fanqie.plan.get", { work: target.path });
      const map = new Map(currentPlan.outlines.map((o) => [o.position, o]));
      const seen = new Set<number>();
      for (const raw of rawList) {
        const row = ChapterOutlineInputSchema(raw, "outline");
        if (seen.has(row.position)) failMissing(proposal.kind, C.proposal.outlineDuplicatePos);
        seen.add(row.position);
        map.set(row.position, { ...map.get(row.position), ...row });
      }
      const merged = [...map.values()].sort((a, b) => a.position - b.position);
      await desktop.workbench("fanqie.plan.save", {
        work: target.path,
        outlines: merged,
        baseRevision,
        baseOutlines: currentPlan.outlines,
      });
      return;
    }
    case "fanqie.plan.promote": {
      const proposalId = readString(payload, "proposalId");
      if (!proposalId) failMissing(proposal.kind, "proposalId");
      const revision = readString(payload, "revision");
      const baseRevision = readString(payload, "baseRevision");
      if (!revision || !baseRevision) failMissing(proposal.kind, C.proposal.promoteMissingVersion);
      await desktop.workbench("fanqie.plan.promote", {
        work: target.path,
        proposalId,
        revision,
        baseRevision,
      });
      return;
    }
    case "fanqie.chapter": {
      const chapter = readString(payload, "chapter") || readString(payload, "chapterId");
      const title = readString(payload, "title");
      if (!chapter) failMissing(proposal.kind, C.proposal.missingChapterId);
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
      if (!base) failMissing(proposal.kind, C.proposal.missingChapterBase);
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
      if (!base) failMissing(proposal.kind, C.proposal.missingReviewBase);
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
      if (!base) failMissing(proposal.kind, C.proposal.missingFinalizeBase);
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
      if (chapterIds.length < 2) failMissing(proposal.kind, C.proposal.missingMergeChapters);
      const mergeInput = {
        work: target.path,
        chapterIds,
        ...(readString(payload, "title") ? { title: readString(payload, "title") } : {}),
        ...(typeof payload.renumberSubsequent === "boolean"
          ? { renumberSubsequent: payload.renumberSubsequent }
          : {}),
      };
      const preview = await desktop.workbench("fanqie.chapter.previewMerge", mergeInput);
      const { askConfirm } = await import("../../state/confirm");
      if (
        !(await askConfirm({
          title: "确认合章与改号",
          message: `保留 ${preview.keptChapterId}，并入 ${preview.removedChapterIds.join("、")}。后续编号变化 ${JSON.stringify(preview.renumbered)}`,
          danger: true,
        }))
      )
        return { cancelled: true };
      await desktop.workbench("fanqie.chapter.merge", {
        ...mergeInput,
        expectedRevisions: preview.expectedRevisions,
      });
      return;
    }
    case "fanqie.library.bind": {
      const sourceId = readString(payload, "sourceId");
      const cardIds = readStrings(payload, "cardIds");
      const scopeRaw = readString(payload, "scope");
      if (!sourceId || cardIds.length === 0)
        failMissing(proposal.kind, C.proposal.missingSourceOrCardIds);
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
      if (!libraryRoot) failMissing(proposal.kind, C.proposal.missingLibraryRoot);
      if (!sourceId || rawCards.length === 0)
        failMissing(proposal.kind, C.proposal.missingSourceOrCards);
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
      const publishedThrough =
        typeof payload.publishedThrough === "string" ? payload.publishedThrough.trim() : undefined;
      const scheduledLocks = Array.isArray(payload.scheduledLocks)
        ? payload.scheduledLocks.filter((id): id is string => typeof id === "string")
        : undefined;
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
      if (
        Object.keys(patch).length === 0 &&
        publishedThrough === undefined &&
        scheduledLocks === undefined
      )
        failMissing(proposal.kind, C.proposal.missingSettingsPatch);
      const current =
        publishedThrough !== undefined || scheduledLocks !== undefined
          ? await desktop.workbench("fanqie.work.metadata", { work: target.path })
          : undefined;
      const nextPub =
        publishedThrough !== undefined ? publishedThrough : (current?.publishedThrough ?? "");
      const nextLocks = scheduledLocks ?? current?.scheduledLocks ?? [];
      const prevPub = current?.publishedThrough ?? "";
      const prevLocks = current?.scheduledLocks ?? [];
      const sameLocks =
        JSON.stringify([...prevLocks].sort()) === JSON.stringify([...nextLocks].sort());
      const pubChanged = publishedThrough !== undefined && nextPub !== prevPub;
      const locksChanged = scheduledLocks !== undefined && !sameLocks;
      if (publishedThrough !== undefined || scheduledLocks !== undefined) {
        if (pubChanged || locksChanged) {
          const lines: string[] = [];
          if (pubChanged)
            lines.push(
              nextPub
                ? `已发边界：${prevPub || "未设置"} → ${nextPub}`
                : `已发边界：${prevPub || "未设置"} → 清除`,
            );
          if (locksChanged)
            lines.push(
              `定时锁章：${prevLocks.join("、") || "无"} → ${nextLocks.join("、") || "无"}`,
            );
          lines.push("确认后，上述范围内的章节都将受到发布保护。");
          const { askConfirm } = await import("../../state/confirm");
          if (
            !(await askConfirm({
              title: "确认发布保护范围",
              message: lines.join("\n"),
              danger: true,
              confirmLabel: "确认调整",
            }))
          )
            return { cancelled: true };
        }
      }
      if (Object.keys(patch).length > 0)
        await desktop.workbench("fanqie.work.settings", { work: target.path, ...patch });
      if ((pubChanged || locksChanged) && current) {
        await desktop.workbench("fanqie.work.protection", {
          work: target.path,
          publishedThrough: nextPub,
          scheduledLocks: nextLocks,
          confirmed: true,
          expectedProtection: {
            publishedThrough: prevPub,
            scheduledLocks: prevLocks,
          },
        });
      }
      return;
    }
    case "toutiao.source": {
      const sourceId = readString(payload, "sourceId");
      const content = readString(payload, "content");
      const kindRaw = readString(payload, "kind");
      const kind = kindRaw === "file" || kindRaw === "classic" ? kindRaw : "paste";
      if (!sourceId || !content) failMissing(proposal.kind, C.proposal.missingSourceOrContent);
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
      if (!to) failMissing(proposal.kind, C.proposal.missingTargetStatus);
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
      if (!title || !body) failMissing(proposal.kind, C.proposal.missingDeliveryContent);
      await desktop.workbench("toutiao.article.deliver", {
        articleDir: target.path,
        title,
        body,
        ...(expectedRevision ? { expectedRevision } : {}),
      });
      return;
    }
    default:
      throw new Error(C.proposal.unsupportedKind(proposal.kind));
  }
}
