import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, readTextIfExists, sha256 } from "@zhizhang/core/fs";
import type { DeliveryReceipt, StageSpec } from "@zhizhang/core/pipeline";
import { buildDeliveryMarker, isAlreadyDelivered } from "@zhizhang/core/pipeline";
import { parseModelJson } from "@zhizhang/core/schema";
import type { ClaimCandidate } from "../../domain/claims.js";
import type { MotifSpec } from "../../domain/motifs.js";
import type { QaCheckResult, RulesLimits } from "../../rules/bridge.js";
import {
  articleRouteForBranch,
  mergeFactResults,
  resolveDraftTrack,
  validateTitleMatrix,
  type RegisteredSourceRef,
} from "./rules.js";
import {
  ArticlePlanOutputSchema,
  FactCheckOutputSchema,
  type ArticlePipelineResult,
  type ArticlePipelineState,
  type ArticlePlanOutput,
  type ArticleReq,
  type BlueprintOutput,
  type FactCheckOutput,
  type TitleCandidate,
} from "./schemas.js";

type ArticleStage<I, O> = StageSpec<I, O, ArticleReq, ArticlePipelineState>;

export function buildPlanStage(deps: {
  req: ArticleReq;
  cardPath: string;
  limits: RulesLimits;
  motifs: MotifSpec[];
  recommendedOpening: string;
  recommendedEnding: string;
  recentOpenings: string[];
  recentEndings: string[];
  checkCardData: (card: unknown) => { ok: boolean; errors: string[] };
}): ArticleStage<
  {
    articleId: string;
    genre: string;
    driver: string;
    line?: string;
    note?: string;
    titleMax: number;
    motifs: MotifSpec[];
    recommendedOpening: string;
    recommendedEnding: string;
    recentOpenings: string[];
    recentEndings: string[];
  },
  ArticlePlanOutput
> {
  return {
    id: "plan",
    title: "立项卡、标题与结构蓝图",
    role: "planner",
    method: {
      stage: "toutiao.article.plan",
      vars: (ctx) => ({ draftTrack: resolveDraftTrack(ctx.request) }),
    },
    input: () => ({
      articleId: deps.req.articleId,
      genre: deps.req.genre,
      driver: deps.req.driver,
      line: deps.req.line,
      note: deps.req.note,
      titleMax: deps.limits.title_max,
      motifs: deps.motifs,
      recommendedOpening: deps.recommendedOpening,
      recommendedEnding: deps.recommendedEnding,
      recentOpenings: deps.recentOpenings,
      recentEndings: deps.recentEndings,
    }),
    shape: `输出合法 JSON：{ "card": { "主问题": "...", "核心事实": "...", "读者": "...", "体裁": "...", "内容线": "...", "主驱动": "...", "垂类": "...", "锚点人物": { "名字": "...", "真实案例": false, "人称": "他" }, "延伸": { "起始小标题": "...", "接的问题": "...", "接法": "..." } }, "title": { "main": { "text": "...", "motif": "..." }, "alternatives": [{ "text": "...", "motif": "..." }] }, "blueprint": { "openingStyle": "...", "endingStyle": "...", "sections": [{ "heading": "...", "question": "...", "action": "..." }], "extensionStart": "..." } }。要求：至少 5 个标题且覆盖 ≥3 个母体，单标题 ≤${deps.limits.title_max} 字；避开最近用过的开头/结尾式。`,
    format: "json",
    parse: (raw) => {
      const parsed = parseModelJson(raw, ArticlePlanOutputSchema, "article.plan");
      return {
        card: parsed.card,
        title: { main: parsed.title.main, alternatives: parsed.title.alternatives ?? [] },
        blueprint: parsed.blueprint,
      };
    },
    async accept(out) {
      const enrichedCard: Record<string, unknown> = {
        ...out.card,
        体裁: deps.req.genre,
        主驱动: deps.req.driver,
        ...(deps.req.line ? { 内容线: deps.req.line } : {}),
        ...(typeof out.card["主标题"] === "string" && out.card["主标题"].trim()
          ? {}
          : { 主标题: out.title.main.text }),
        ...(typeof out.card["开头式"] === "string" && out.card["开头式"].trim()
          ? {}
          : { 开头式: out.blueprint.openingStyle }),
        ...(typeof out.card["结尾式"] === "string" && out.card["结尾式"].trim()
          ? {}
          : { 结尾式: out.blueprint.endingStyle }),
      };
      const check = deps.checkCardData(enrichedCard);
      if (!check.ok) {
        throw new AppError("model.output_invalid", `立项卡预检未通过：${check.errors.join("；")}`, {
          errors: check.errors,
        });
      }

      const allTitles = [out.title.main, ...out.title.alternatives];
      const validated = validateTitleMatrix(allTitles, deps.limits.title_max);
      await atomicWrite(deps.cardPath, JSON.stringify(enrichedCard, null, 2));
      const notes = [...validated.dropped];
      if (deps.motifs.length > 0) {
        const validMotifNames = new Set(deps.motifs.map((m) => m.name));
        const unknown = validated.valid.filter((item) => !validMotifNames.has(item.motif));
        if (unknown.length > 0) {
          notes.push(
            `存在未在 s3-headline 列表中的母体名：${unknown.map((u) => u.motif).join("、")}`,
          );
        }
      }
      return {
        value: {
          card: enrichedCard,
          title: { main: validated.valid[0], alternatives: validated.valid.slice(1) },
          blueprint: out.blueprint,
        },
        notes,
      };
    },
    retries: 1,
  };
}

export function buildDraftStage(deps: {
  card: Record<string, unknown>;
  title: TitleCandidate;
  blueprint: BlueprintOutput;
}): ArticleStage<
  {
    title: TitleCandidate;
    blueprint: BlueprintOutput;
    route?: { label: string; directive: string };
  },
  string
> {
  const vertical = typeof deps.card["垂类"] === "string" ? deps.card["垂类"] : undefined;
  return {
    id: "draft",
    title: "成稿",
    role: "writer",
    method: {
      stage: "toutiao.article.draft",
      vars: (ctx) => ({
        draftTrack: resolveDraftTrack(ctx.request),
        ...(vertical ? { vertical } : {}),
      }),
    },
    input: (ctx, branchIndex) => {
      const total = ctx.request.draftCount ?? 1;
      const route = articleRouteForBranch(branchIndex, total);
      return {
        title: deps.title,
        blueprint: deps.blueprint,
        ...(route ? { route: { label: route.label, directive: route.directive } } : {}),
      };
    },
    shape:
      deps.card["体裁"] === "微头条"
        ? "输出完整微头条纯文本正文，不写 # 标题行与 ## 小标题，首句即标题。"
        : `输出完整 Markdown 正文，首行以 "# ${deps.title.text}" 开头，小标题使用 "## "。`,
    format: "text",
    parse: (raw) => {
      const text = raw.trim();
      if (!text) throw new AppError("model.output_invalid", "起稿输出为空");
      return text;
    },
    fanOut: {
      count: (ctx) => ctx.request.draftCount ?? 1,
      allowPartial: true,
    },
  };
}

export function buildFactsStage(
  stepId: string,
  claims: ClaimCandidate[],
  sources?: readonly RegisteredSourceRef[],
): ArticleStage<{ claims: ClaimCandidate[] }, ClaimCandidate[]> {
  return {
    id: stepId,
    title: "逐条事实证据核验",
    role: "extractor",
    input: () => ({ claims }),
    shape:
      '输出 JSON：{ "claims": [{ "id": "...", "status": "supported"|"unsupported"|"unlocated", "sourceId": "...", "evidence": "..." }] }。找不到出处标为 unlocated，不要编造出处。',
    format: "json",
    parse: (raw): ClaimCandidate[] => {
      const out: FactCheckOutput = parseModelJson(raw, FactCheckOutputSchema, "article.facts");
      return mergeFactResults(claims, out, sources).merged;
    },
  };
}

export function buildPolishStage(deps: {
  draft: string;
  isMicro: boolean;
  qa: QaCheckResult;
  unsupportedClaims: ClaimCandidate[];
  round: number;
}): ArticleStage<
  {
    draft: string;
    qa: QaCheckResult;
    unsupportedClaims: ClaimCandidate[];
    round: number;
  },
  string
> {
  return {
    id: deps.round === 1 ? "polish" : `polish-hardgate-${deps.round}`,
    title: deps.round === 1 ? "合并红笔与质检精修" : "硬闸定向修复",
    role: "editor",
    method: { stage: "toutiao.article.polish" },
    input: () => ({
      draft: deps.draft,
      qa: deps.qa,
      unsupportedClaims: deps.unsupportedClaims,
      round: deps.round,
    }),
    shape: deps.isMicro
      ? "针对质检问题、硬闸与未证实事实做一次精准红笔修订，消除 AI 腔并守住首句标题，不写 # 标题行与 ## 小标题，不靠堆砌口语词凑分，输出修订后的完整微头条纯文本正文。"
      : "针对质检问题、硬闸与未证实事实做一次精准红笔修订，消除 AI 腔并守住原骨架，不靠堆砌口语词或拆小标题凑分，输出修订后的完整 Markdown 正文。",
    format: "text",
    parse: (raw) => {
      const text = raw.trim();
      if (!text) {
        throw new AppError("model.output_invalid", `红笔精修第 ${deps.round} 轮输出为空`);
      }
      return text;
    },
  };
}

export async function loadArticleSources(
  articleDir: string,
  req: Pick<ArticleReq, "sourceText" | "sourceKind">,
  nowIso: string,
  registerFn: (
    dir: string,
    sourceId: string,
    kind: "paste" | "file" | "classic",
    content: string,
    at: string,
  ) => Promise<void>,
): Promise<{ sources: RegisteredSourceRef[]; combinedText: string }> {
  const sourcesDir = path.join(articleDir, "sources");
  await fs.mkdir(sourcesDir, { recursive: true });
  const existingEntries = await fs.readdir(sourcesDir).catch(() => []);
  if (req.sourceText?.trim()) {
    const nextNum =
      existingEntries.reduce((max, name) => {
        const m = /^source-(\d+)\.txt$/.exec(name);
        return m ? Math.max(max, Number.parseInt(m[1], 10)) : max;
      }, 0) + 1;
    await registerFn(
      articleDir,
      `source-${nextNum}`,
      req.sourceKind ?? "paste",
      req.sourceText,
      nowIso,
    );
  }
  const entries = await fs.readdir(sourcesDir).catch(() => []);
  const txtFiles = entries.filter((name) => name.endsWith(".txt")).sort();
  const sources = await Promise.all(
    txtFiles.map(async (file) => {
      const text = (await readTextIfExists(path.join(sourcesDir, file))) ?? "";
      return { id: file.replace(/\.txt$/, ""), text, hash: sha256(text) };
    }),
  );
  return { sources, combinedText: sources.map((c) => `[${c.id}]\n${c.text}`).join("\n\n") };
}

export async function deliverArticleArtifacts(params: {
  articleDir: string;
  runId: string;
  isMicro: boolean;
  res: ArticlePipelineResult;
  onDraftWritten: () => Promise<void>;
}): Promise<DeliveryReceipt> {
  const { articleDir, runId, isMicro, res, onDraftWritten } = params;
  const draftPath = path.join(articleDir, "drafts", `rev-${runId}.md`);
  const marker = path.join(articleDir, "drafts", `${runId}.marker.json`);
  if (await isAlreadyDelivered(marker, runId)) {
    return {
      runId,
      deliveredPaths: [],
      contentHash: sha256(res.draft),
      summary: "已幂等交付",
    };
  }
  const stripHead = (text: string) => text.replace(/^#\s+[^\r\n]+\r?\n+/, "");
  const content = isMicro
    ? stripHead(res.draft)
    : res.draft.startsWith("# ")
      ? res.draft
      : `# ${res.title}\n\n${res.draft}`;
  await atomicWrite(draftPath, content);
  const qaReportPath = path.join(articleDir, "qa-report.json");
  await atomicWrite(qaReportPath, JSON.stringify(res.qa, null, 2));
  const deliveredPaths = [draftPath, qaReportPath];

  if (res.alternateDrafts && res.alternateDrafts.length > 0) {
    for (let i = 0; i < res.alternateDrafts.length; i++) {
      const alt = res.alternateDrafts[i];
      const altPath = path.join(articleDir, "drafts", "alternates", `rev-${runId}-alt-${i + 1}.md`);
      const altContent = isMicro
        ? stripHead(alt.draft)
        : alt.draft.startsWith("# ")
          ? alt.draft
          : `# ${res.title}（${alt.label}）\n\n${alt.draft}`;
      await atomicWrite(altPath, altContent);
      deliveredPaths.push(altPath);
    }
  }

  await onDraftWritten();
  await atomicWrite(marker, buildDeliveryMarker(runId, res.draft));
  const altNote = res.alternateDrafts?.length
    ? `，另存 ${res.alternateDrafts.length} 份对比切角`
    : "";
  return {
    runId,
    deliveredPaths,
    contentHash: sha256(res.draft),
    summary: `已生成待验收草稿「${res.title}」（QA ${res.qa.overall} 分${altNote}）`,
  };
}
