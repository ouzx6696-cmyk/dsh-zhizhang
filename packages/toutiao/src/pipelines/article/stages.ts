import { AppError } from "@zhizhang/core/errors";
import { atomicWrite } from "@zhizhang/core/fs";
import type { StageSpec } from "@zhizhang/core/pipeline";
import { parseJson } from "@zhizhang/core/schema";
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
  sourceText: string;
  cardPath: string;
  limits: RulesLimits;
  motifs: MotifSpec[];
  recommendedOpening: string;
  recommendedEnding: string;
  recentOpenings: string[];
  recentEndings: string[];
  checkCard: (cardPath: string) => Promise<{ ok: boolean; errors: string[] }>;
}): ArticleStage<
  {
    articleId: string;
    genre: string;
    driver: string;
    line?: string;
    note?: string;
    source: string;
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
    method: { stage: "toutiao.article.plan" },
    input: () => ({
      articleId: deps.req.articleId,
      genre: deps.req.genre,
      driver: deps.req.driver,
      line: deps.req.line,
      note: deps.req.note,
      source: deps.sourceText,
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
      const parsed = parseJson(raw, ArticlePlanOutputSchema, "article.plan");
      return {
        card: parsed.card,
        title: { main: parsed.title.main, alternatives: parsed.title.alternatives ?? [] },
        blueprint: parsed.blueprint,
      };
    },
    async accept(out) {
      const enrichedCard = {
        体裁: deps.req.genre,
        主驱动: deps.req.driver,
        ...(deps.req.line ? { 内容线: deps.req.line } : {}),
        ...out.card,
      };
      await atomicWrite(deps.cardPath, JSON.stringify(enrichedCard, null, 2));
      const check = await deps.checkCard(deps.cardPath);
      if (!check.ok) {
        throw new AppError("model.output_invalid", `立项卡预检未通过：${check.errors.join("；")}`, {
          errors: check.errors,
        });
      }

      const allTitles = [out.title.main, ...out.title.alternatives];
      const validated = validateTitleMatrix(allTitles, deps.limits.title_max);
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
  sourceText: string;
}): ArticleStage<
  {
    card: Record<string, unknown>;
    title: TitleCandidate;
    blueprint: BlueprintOutput;
    source: string;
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
        card: deps.card,
        title: deps.title,
        blueprint: deps.blueprint,
        source: deps.sourceText,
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
  sourceText: string,
  sources?: readonly RegisteredSourceRef[],
): ArticleStage<{ claims: ClaimCandidate[]; source: string }, ClaimCandidate[]> {
  return {
    id: stepId,
    title: "逐条事实证据核验",
    role: "extractor",
    input: () => ({ claims, source: sourceText }),
    shape:
      '输出 JSON：{ "claims": [{ "id": "...", "status": "supported"|"unsupported"|"unlocated", "sourceId": "...", "evidence": "..." }] }。找不到出处标为 unlocated，不要编造出处。',
    format: "json",
    parse: (raw): ClaimCandidate[] => {
      const out: FactCheckOutput = parseJson(raw, FactCheckOutputSchema);
      return mergeFactResults(claims, out, sources).merged;
    },
  };
}

export function buildPolishStage(deps: {
  draft: string;
  card: Record<string, unknown>;
  qa: QaCheckResult;
  unsupportedClaims: ClaimCandidate[];
  round: number;
}): ArticleStage<
  {
    draft: string;
    card: Record<string, unknown>;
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
    input: () => deps,
    shape:
      "针对质检问题、硬闸与未证实事实做一次精准红笔修订，消除 AI 腔并守住原骨架，不靠堆砌口语词或拆小标题凑分，输出修订后的完整 Markdown 正文。",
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
