import { resolveReaderPromise } from "./context/reader-promise.js";
import { describeWritingProfile } from "./domain/writing-profile.js";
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
import { planRevision } from "./commands/plan-version.js";
import { listChapters } from "./commands/chapter.js";
import { getWork } from "./commands/work.js";
import { resolveWorkPace } from "./context/pace-resolve.js";
import { BookCardFileSchema, BookFoundationSchema } from "./domain/plan-schemas.js";
import { PACE_LABELS } from "./domain/pace.js";
import { findOverdueForeshadowing } from "./domain/voice-baseline.js";
import { fanqieSubagentConfigs } from "./subagents.js";
import { fanqieTools } from "./tools/index.js";

import { EXAMPLE_GENRES, FANQIE_TASKS, resolveFanqieTask, type FanqiePhase } from "./routes.js";
export {
  FANQIE_TASKS,
  resolveFanqieTask,
  type FanqieTaskId,
  type FanqieTask,
  type FanqiePhase,
} from "./routes.js";
export type CognitivePhase = FanqiePhase;

const FANQIE_SYSTEM_RULES = [
  "番茄工作台。总控按动词和范围交付，省去派工和检查过程。作者最新决定管后续，过去事实以采用正文为准，卡账按出处和生效章校正，未落稿计划排最后。原件只读、锁稿段不动、已发章不合拆改号，整章重写或超过三成先留版。",
  "按任务调用 skill_load，跨态须显式 switchPhase。以下为任务命令及截止范围。",
  ...Object.values(FANQIE_TASKS).map(
    (task) => `${task.id}（${task.phase}）${task.request}。${task.stop}`,
  ),
  "拆书用 dissect，接管用 takeover，体检用 health，定稿结算用 ledger。按本书约定和样段选写法，平台不决定调性。只在作者授权时分派独立助手。",
  "context_build 返回 canStage=false 就按 blockers 重新装包，不要绕过。按幕核对读者承诺，用 quality_gate(scope=act) 返回的版本和正文原句提交 promiseEvidence，核对选择与后果。精确定位不代表已兑现，铺垫可标明暂缓缘由和回收章。",
  "正式候选用 draft_stage，规划用 plan_stage，局部用 patch_propose。正式变更通过 propose_mutation 提案由作者确认。只从采用稿记必要变化再续，不给候选记账。到指定范围即停。",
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

const privateSkills = ["review-chapter", "review", "revise-chapter", "revise", "revision"];
const privateReferences = [
  "editing-clinic.md",
  "edit.md",
  "revise.md",
  "revision.md",
  "surgery.md",
  "examples-",
  "examples/",
];
const FANQIE_PHASES: CognitivePhaseSpec = {
  defaultPhase: "plan",
  resolvePhaseForSkill: (cmd: string) => resolveFanqieTask(cmd)?.phase ?? FANQIE_PHASE_MAP.get(cmd),
  phases: [
    {
      id: "plan",
      label: "构盘态",
      blockedSkillIds: privateSkills,
      blockedReferences: privateReferences,
      directive:
        "构盘态按要求只交指定层级。新书按需选择故事类型、口吻和节奏。旧书从定稿反推，只重选变化维度。区分读者期待、人物动机、揭示上限与实际已发生事实。",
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
        "写手态只读正文写法、本书写法、必要事实和当章材料。前三章或累计不足两万汉字加读 opening.md。没有样段也可起笔。写完回读主戏、动机与下一章可承接的变化。",
      skillIds: ["write-chapter"],
      blockedSkillIds: privateSkills,
      blockedReferences: privateReferences,
      subagentKinds: ["drafter"],
      bounceBackHint: "只有影响因果或既成事实的缺口才回构盘补该项。有具体疑点再交审改。",
    },
    {
      id: "edit",
      label: "审改态",
      privateHistory: true,
      exclusiveReferences: [...EXAMPLE_GENRES.keys()],
      async allowReference(reference, target, genre) {
        const same = EXAMPLE_GENRES.get(reference);
        if (!same) return true;
        const card =
          target &&
          (await readJson(path.join(target.path, "plan", "card.json"), BookCardFileSchema).catch(
            () => undefined,
          ));
        const actual = card?.genre?.trim() || genre?.trim();
        return Boolean(actual && !same.test(actual));
      },
      directive:
        "审改先认授权范围，实读原稿与接缝。只问原因时只交判断、逐字依据与影响。授权精修集中处理最影响阅读的一两项，轨一核语境，轨二看趋势，误报保留。",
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
  const [meta, card, foundation, bible, pace] = await Promise.all([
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
    resolveWorkPace(target.path).catch(() => undefined),
  ]);
  const lines: string[] = [];
  if (meta?.title) lines.push(`作品：《${meta.title}》`);
  lines.push(
    `题材：${card?.genre ?? "长篇网文"}${pace ? `｜节奏：${PACE_LABELS[pace]}` : ""}｜风格包：${meta?.profile ?? "default"}`,
    describeWritingProfile(meta?.writing),
  );
  const promise = await resolveReaderPromise(target.path, card);
  if (promise)
    lines.push(
      "核心看点与承诺：" +
        promise.text +
        (promise.provisional ? "（据" + promise.source + "暂拟，以作者确认为准）" : ""),
    );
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
  const [meta, bible, chapters, anchor, revision] = await Promise.all([
    getWork(target.path).catch(() => undefined),
    createBibleStore(effectiveLock, systemClock)
      .read(target.path)
      .catch(() => undefined),
    listChapters(target.path, options).catch(() => []),
    buildFanqieWorkAnchor(target, lock),
    planRevision(target.path),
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
    `当前作品锚点（替代冻结锚点中的历史书卡与承诺；规划版 ${revision.slice(0, 16)}，若有变化请重新装包；未列出的承诺不可沿用）：\n${anchor}`,
    `当前章节总数：${chapters.length}（已定稿 ${chapters.filter((c) => c.status === "final").length}）`,
    `设定集实体 ${bible?.entities.length ?? 0} 条、伏笔 ${bible?.threads.length ?? 0} 条${overdueCount > 0 ? `（逾期 ${overdueCount} 条）` : ""}、待决 ${bible?.pending.length ?? 0} 条、品味样段 ${bible?.style.voiceSamples.length ?? 0} 段`,
    hotSummary,
    describeWritingProfile(meta?.writing),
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
  resolveTask: resolveFanqieTask,
  inspectToolResult: inspectFanqieToolResult,
  inferConversationKind: (cmd) =>
    FANQIE_SKILL_KIND_MAP.get(
      resolveFanqieTask(cmd)?.skillId ?? cmd.trim().replace(/^\/+/, "").toLowerCase(),
    ),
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

export * as exchange from "./exchange/index.js";
export * as serial from "./serial/index.js";
