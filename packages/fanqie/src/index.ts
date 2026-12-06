import { systemClock } from "@zhizhang/core/clock";
import path from "node:path";
import type { ModeAgentSpec, ModeTarget, WorkspaceDeltaSnapshot } from "@zhizhang/core/agent";
import { readJson, sha256 } from "@zhizhang/core/fs";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { createBibleStore } from "./bible/store.js";
import { listChapters } from "./commands/chapter.js";
import { getWork } from "./commands/work.js";
import { BookCardFileSchema, BookFoundationSchema } from "./domain/plan-schemas.js";
import { inferPaceFromGenre, PACE_LABELS } from "./domain/pace.js";
import { fanqieSubagentConfigs } from "./subagents.js";
import { fanqieTools } from "./tools/index.js";

const FANQIE_SYSTEM_RULES = [
  "当前模式：番茄长篇小说。设定集是连续性的唯一真源；涉及人物状态、知情边界、伏笔与时间线时先调 bible_query 或 work_search。",
  "按需加载技能：写章前调 skill_load('write')；审读调 skill_load('review')；修稿/去AI腔调 skill_load('revise')；立项/滚动章纲调 skill_load('plan-book' / 'plan-outline')；定稿记账调 skill_load('ledger')；全书体检调 skill_load('health')；拆书调 skill_load('dissect')。",
  "写→检→独立审闭环：写章时先用 context_build 装精准上下文，正文通过 draft_stage 写入候选暂存区并核验 quality_gate；关键章多路线用 subagent_run(kind: 'drafter', sharedContext, branches) 共享前缀并行起稿；客观挑刺派 subagent_run(kind: 'reviewer')；海量检索/体检派 researcher；定稿抽取派 extractor。",
  "暂存沙箱与作者裁决边界：你可以在 candidates/ 与 plan/proposals/ 自由迭代草稿并自检，局部小改用 patch_propose 推原地红删绿增 Diff；但正式设定集写入、章纲变更、建章、作品设置、规划晋升、定稿与合章必须经 propose_mutation 生成提案确认卡由作者一键拍板。",
] as const;

async function buildFanqieWorkAnchor(target: ModeTarget, lock?: LockService): Promise<string> {
  const effectiveLock = lock ?? defaultLockService;
  const [meta, card, foundation, bible] = await Promise.all([
    getWork(target.path).catch(() => undefined),
    readJson(path.join(target.path, "plan", "card.json"), BookCardFileSchema).catch(
      () => undefined,
    ),
    readJson(path.join(target.path, "plan", "foundation.json"), BookFoundationSchema).catch(
      () => undefined,
    ),
    createBibleStore(effectiveLock, systemClock)
      .read(target.path)
      .catch(() => undefined),
  ]);
  const pace = card?.pace ?? inferPaceFromGenre(card?.genre);
  const lines: string[] = [];
  if (meta?.title) lines.push(`作品：《${meta.title}》`);
  lines.push(
    `题材与节奏：${card?.genre ?? "长篇网文"}（${PACE_LABELS[pace]}档｜风格包：${meta?.profile ?? "default"}）`,
  );
  const promise = card?.readerPromise?.trim() || card?.hook?.trim();
  if (promise) lines.push(`核心看点与承诺：${promise.slice(0, 180)}`);
  if (foundation?.coreConflict?.trim()) {
    lines.push(`主线冲突：${foundation.coreConflict.trim().slice(0, 180)}`);
  }
  const locks = (foundation?.locks ?? []).filter(Boolean).slice(0, 6);
  if (locks.length > 0) lines.push(`全书不可违背铁律：${locks.join("；")}`);
  if (bible?.style.contract?.trim()) {
    lines.push(`叙事文风契约：${bible.style.contract.trim().slice(0, 200)}`);
  }
  return lines.join("\n");
}

async function buildFanqieDeltaSnapshot(
  target: ModeTarget,
  lock?: LockService,
  options?: { readonly?: boolean },
): Promise<WorkspaceDeltaSnapshot> {
  const effectiveLock = lock ?? defaultLockService;
  const [meta, bible, chapters] = await Promise.all([
    getWork(target.path).catch(() => undefined),
    createBibleStore(effectiveLock, systemClock)
      .read(target.path)
      .catch(() => undefined),
    listChapters(target.path, options).catch(() => []),
  ]);
  const rules = (bible?.style.rules ?? []).slice(0, 6).map((r) => `${r.condition}→${r.change}`);
  const hot = bible?.hotState;
  const hotSummary = hot
    ? [
        `热态账(截至第${hot.asOfChapter}章)：${hot.storyClock || "未记时"}`,
        hot.freezeFrame ? `定格=${hot.freezeFrame.slice(0, 60)}` : "",
        hot.presentCast.length ? `在场=${hot.presentCast.slice(0, 5).join("/")}` : "",
        hot.timeJumpWarning ? `跨多日警示=${hot.timeJumpWarning}` : "",
      ]
        .filter(Boolean)
        .join("｜")
    : "";
  const summary = [
    `当前章节总数：${chapters.length}（已定稿 ${chapters.filter((c) => c.status === "final").length}）`,
    `设定集实体 ${bible?.entities.length ?? 0} 条、伏笔 ${bible?.threads.length ?? 0} 条、待决 ${bible?.pending.length ?? 0} 条、品味样段 ${bible?.style.voiceSamples.length ?? 0} 段`,
    hotSummary,
    meta?.settings.targetWords ? `每章目标字数：${meta.settings.targetWords}` : "",
    meta?.profile ? `当前风格包：${meta.profile}` : "",
    rules.length > 0 ? `生效个人风格规则：${rules.join("；")}` : "",
  ]
    .filter(Boolean)
    .join("；");
  return { hash: sha256(summary), text: summary };
}

export * from "./domain/index.js";
export * from "./bible/index.js";
export * from "./context/index.js";
export * from "./learning/index.js";
export * from "./storage/index.js";
export * from "./view/index.js";
export * as commands from "./commands/index.js";
export type {
  CandidateView,
  ChapterHistorySnapshot,
  ExportPreflightIssue,
  ExportPreflightReport,
  LibrarySourceMeta,
  LibrarySourceSummary,
  MergeChaptersInput,
  MergeChaptersResult,
  PreviewLegacyWorkResult,
  StagedCandidateResult,
  StaleDownstreamCandidate,
  WorkSummary,
} from "./commands/index.js";
export { fanqieSubagentConfigs } from "./subagents.js";
export { fanqieTools } from "./tools/index.js";

const FANQIE_COMPAT_TOOL_MAP = [
  "- 读作品/章节/设定/上下文 → `work_read`、`chapter_read`、`bible_query`、`work_search`、`context_build`",
  "- 写规划/章节起稿 → 暂存沙箱 `plan_stage`、`draft_stage`（勿直接覆盖正式稿）",
  "- 机械质检/跨章接缝核查 → `quality_gate`",
  "- 局部改写/正式设定/大纲/定稿 → `patch_propose`、`propose_mutation`（交作者确认）",
] as const;

const FANQIE_STAGING_TOOLS = ["draft_stage", "plan_stage"] as const;

const FANQIE_PROPOSAL_KINDS = [
  "fanqie.bible",
  "fanqie.outline",
  "fanqie.chapter",
  "fanqie.work.settings",
  "fanqie.plan.promote",
  "fanqie.chapter.review",
  "fanqie.chapter.finalize",
  "fanqie.chapter.merge",
  "fanqie.library.bind",
  "fanqie.library.save",
] as const;

const FANQIE_CANVAS_FOCUS_PARAMS = [
  { key: "chapter", description: "番茄章节 id（如 ch-003）" },
  { key: "candidate", description: "候选稿 id" },
] as const;

const FANQIE_SKILL_KIND_MAP = new Map<string, string>([
  ["write-chapter", "write"],
  ["write", "write"],
  ["review-chapter", "review"],
  ["review", "review"],
  ["revise-chapter", "review"],
  ["revise", "review"],
  ["plan-book", "plan"],
  ["plan-outline", "plan"],
  ["takeover-book", "plan"],
  ["takeover", "plan"],
  ["extract-ledger", "ledger"],
  ["ledger", "ledger"],
  ["book-health", "health"],
  ["health", "health"],
  ["dissect-source", "dissect"],
  ["dissect", "dissect"],
]);

export const fanqieModule: ModeAgentSpec<"fanqie"> = {
  mode: "fanqie",
  label: "番茄长篇",
  workspaceDirName: "长篇",
  compatToolMap: FANQIE_COMPAT_TOOL_MAP,
  stagingToolNames: FANQIE_STAGING_TOOLS,
  proposalKinds: FANQIE_PROPOSAL_KINDS,
  canvasFocusParams: FANQIE_CANVAS_FOCUS_PARAMS,
  inferConversationKind: (cmd) => FANQIE_SKILL_KIND_MAP.get(cmd),
  tools: (role, target) => fanqieTools(role, target),
  subagents: () => fanqieSubagentConfigs(),
  systemRules: FANQIE_SYSTEM_RULES,
  buildWorkAnchor: buildFanqieWorkAnchor,
  buildDeltaSnapshot: buildFanqieDeltaSnapshot,
  async resolveStylePack(target) {
    const meta = await getWork(target.path).catch(() => undefined);
    return meta?.profile;
  },
};
