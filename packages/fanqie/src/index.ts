import { systemClock } from "@zhizhang/core/clock";
import path from "node:path";
import type {
  CognitivePhaseSpec,
  ModeAgentSpec,
  ModeTarget,
  RevisionToolSignal,
  WorkspaceDeltaSnapshot,
} from "@zhizhang/core/agent";
import { readJson, sha256 } from "@zhizhang/core/fs";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { isRecord } from "@zhizhang/core/schema";
import { createBibleStore } from "./bible/store.js";
import { listChapters } from "./commands/chapter.js";
import { getWork } from "./commands/work.js";
import { BookCardFileSchema, BookFoundationSchema } from "./domain/plan-schemas.js";
import { inferPaceFromGenre, PACE_LABELS } from "./domain/pace.js";
import { findOverdueForeshadowing } from "./domain/voice-baseline.js";
import { fanqieSubagentConfigs } from "./subagents.js";
import { fanqieTools } from "./tools/index.js";

export type FanqiePhase = "plan" | "write" | "edit";
export type CognitivePhase = FanqiePhase;

const FANQIE_SYSTEM_RULES = [
  "当前模式：番茄长篇小说（v5.6.0 三态隔离方法论）。裁决序：不可逆底线 > 已采用叙事事实 > 本书立项硬核与 L0 创作基因 > 默认赛道策略。",
  "三态互斥隔离：构盘态（plan：立项/卷幕/章纲/定稿结算/旧书接管/拆书/全书体检）、写手态（write：纯净起稿续写，只读正向写作手册与当前 L0–L4 上下文包，严禁混载审改手册或负面词表）、审改态（edit：双轨 16 码定点手术与独立红笔审读，仅轨 1 [卫生/...] 触发每章一轮微创，轨 2 [生命力/...] 仅入幕末漂移复盘）。",
  "按需加载技能：写章前调 skill_load('write')；审读调 skill_load('review')；修稿/去AI腔调 skill_load('revise')；立项/滚动章纲调 skill_load('plan-book' / 'plan-outline')；定稿记账调 skill_load('ledger')；全书体检调 skill_load('health')；旧书接管调 skill_load('takeover')；拆书调 skill_load('dissect')。",
  "写→检→独立审闭环：写章前用 context_build 装单调 L0–L4 包，正文通过 draft_stage 写入候选暂存区并核验双轨 quality_gate；关键章多路线用 subagent_run(kind: 'drafter', sharedContext, branches) 共享前缀并行起稿；客观挑刺派 reviewer；海量检索/体检派 researcher；定稿抽取派 extractor。",
  "暂存沙箱与作者裁决边界：你可以在 candidates/ 与 plan/proposals/ 自由迭代草稿并自检，局部小改用 patch_propose 推原地红删绿增 Diff；但正式设定集写入、章纲变更、建章、作品设置、规划晋升、定稿与合章必须经 propose_mutation 生成提案确认卡由作者一键拍板；已发章严禁合/拆/改号。",
] as const;

const FANQIE_PHASE_MAP = new Map<string, FanqiePhase>([
  ["write-chapter", "write"],
  ["write", "write"],
  ["review-chapter", "edit"],
  ["review", "edit"],
  ["revise-chapter", "edit"],
  ["revise", "edit"],
  ["plan-book", "plan"],
  ["plan-outline", "plan"],
  ["takeover-book", "plan"],
  ["takeover", "plan"],
  ["extract-ledger", "plan"],
  ["ledger", "plan"],
  ["book-health", "plan"],
  ["health", "plan"],
  ["dissect-source", "plan"],
  ["dissect", "plan"],
]);

const FANQIE_PHASES: CognitivePhaseSpec = {
  defaultPhase: "plan",
  resolvePhaseForSkill: (cmd: string) => FANQIE_PHASE_MAP.get(cmd),
  phases: [
    {
      id: "plan",
      label: "构盘态",
      directive:
        "构盘态职责：立项定盘、活设定与人物圈、三级卷幕章纲、旧书接管、幕末按定稿结算与全书体检。严禁把未写计划当既成事实写入记忆；伏笔只核销正文已实收部分。",
      skillIds: [
        "plan-book",
        "plan-outline",
        "takeover-book",
        "dissect-source",
        "extract-ledger",
        "book-health",
      ],
      subagentKinds: ["planner", "extractor", "researcher"],
      bounceBackHint: "本幕章纲与热态锁清后，切入写手态逐章现装包起稿。",
    },
    {
      id: "write",
      label: "写手态",
      directive:
        "写手态严格清场：只读正向写作手册与当前 context_build 单调 L0–L4 包，调性与手感以固定 L0 创作基因与原生样段为准（近 10 章声线仅作漂移对照）；严禁加载审改手册、16 码负面表、远期卷纲或旧卷正文。",
      skillIds: ["write-chapter"],
      blockedSkillIds: ["review-chapter", "revise-chapter"],
      blockedReferences: [
        "editing-clinic.md",
        "edit.md",
        "revise.md",
        "examples-suspense-game.md",
        "examples-wild-comedy.md",
        "examples-epic-spark.md",
        "examples-history-intrigue.md",
      ],
      subagentKinds: ["drafter"],
      bounceBackHint:
        "跨态回跳：生活细节可当场自补；凡涉因果、能力边界或既成事实的设定缺口，须停笔切回构盘态改设定并更新热态账，重跑 context_build 后再回写手态。写完仅当轨 1 [卫生/...] 亮红时才切审改态一轮微创。",
    },
    {
      id: "edit",
      label: "审改态",
      directive:
        "审改态手术纪律：先通读语境再按行号与 16 诊断码精准动刀。仅轨 1 [卫生/...] 码强制每章一轮微创并复检 quality_gate（误报说明不追修，事实与硬伤必修，一轮后残余真病如实交代）；轨 2 [生命力/...] 码非阻断，仅记幕末复盘，严禁反复抛光修平活人野气。",
      skillIds: ["review-chapter", "revise-chapter"],
      subagentKinds: ["reviewer"],
      maxRevisionRounds: 1,
      bounceBackHint: "改动若涉及行动、证据、知情边界或结果，须同步核对下游正文、接缝与热态账。",
    },
  ],
};

function inspectFanqieToolResult(
  toolName: string,
  parsedOutput: Record<string, unknown>,
): RevisionToolSignal | undefined {
  if (toolName !== "quality_gate" && toolName !== "draft_stage") return undefined;
  const scope =
    typeof parsedOutput.chapterId === "string" && parsedOutput.chapterId.trim()
      ? parsedOutput.chapterId.trim()
      : "chapter";
  const capReachedHint =
    "本章轨 1 [卫生/...] 微创已达一轮上限：误报请直接说明止损不再追修，事实/硬伤须确保清零，残余真病如实交代；轨 2 [生命力/...] 仅留待幕末复盘。";

  if (toolName === "draft_stage") {
    const gate = isRecord(parsedOutput.gate) ? parsedOutput.gate : undefined;
    const track1 = gate && Array.isArray(gate.track1) ? gate.track1 : [];
    const mechFailed = gate?.passed === false;
    const hygieneFailed = gate?.hygienePassed === false || track1.length > 0;
    return {
      scope,
      requiresRevision: mechFailed || hygieneFailed,
      isRevisionAttempt: true,
      capReachedHint,
    };
  }

  const track1 = Array.isArray(parsedOutput.track1) ? parsedOutput.track1 : [];
  const hardIssues = Array.isArray(parsedOutput.hardIssues) ? parsedOutput.hardIssues : [];
  const hygienePassed = parsedOutput.hygienePassed;
  const requiresRevision = hardIssues.length > 0 || track1.length > 0 || hygienePassed === false;
  return {
    scope,
    requiresRevision,
    isRevisionAttempt: false,
    capReachedHint,
  };
}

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
  const maxPos = chapters.reduce((m, c) => Math.max(m, c.position), 0);
  const overdueCount = bible ? findOverdueForeshadowing(bible.threads, maxPos + 1).length : 0;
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
    `设定集实体 ${bible?.entities.length ?? 0} 条、伏笔 ${bible?.threads.length ?? 0} 条${overdueCount > 0 ? `（逾期 ${overdueCount} 条）` : ""}、待决 ${bible?.pending.length ?? 0} 条、品味样段 ${bible?.style.voiceSamples.length ?? 0} 段`,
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
export { inspectWorkCommand } from "./commands/inspect.js";
export type {
  CandidateView,
  ChapterHistorySnapshot,
  ChapterWorkInspectItem,
  ExportPreflightIssue,
  ExportPreflightReport,
  ImportLegacyWorkInput,
  ImportLegacyWorkResult,
  LegacyDuplicateDetail,
  LegacyDuplicateStrategy,
  LegacyPrefaceMode,
  LibrarySourceMeta,
  LibrarySourceSummary,
  MergeChaptersInput,
  MergeChaptersResult,
  PreviewLegacyWorkInput,
  PreviewLegacyWorkResult,
  StagedCandidateResult,
  StaleDownstreamCandidate,
  WorkInspectOptions,
  WorkInspectResult,
  WorkSummary,
} from "./commands/index.js";
export { fanqieSubagentConfigs } from "./subagents.js";
export { fanqieTools } from "./tools/index.js";

const FANQIE_COMPAT_TOOL_MAP = [
  "- 读作品/章节/设定/上下文 → `work_read`、`chapter_read`、`bible_query`、`work_search`、`context_build`",
  "- 写规划/章节起稿 → 暂存沙箱 `plan_stage`、`draft_stage`（勿直接覆盖正式稿）",
  "- 双轨机械质检/接缝同质/声线基准 → `quality_gate`",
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
  phases: FANQIE_PHASES,
  inspectToolResult: inspectFanqieToolResult,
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
