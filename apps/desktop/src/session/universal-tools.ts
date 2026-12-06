/**
 * 4 个通用 Lead Agent 工具（与领域原子工具正交，按字典序并入 Tier 0）：
 *  1. skill_load         — 渐进式加载 Skill（Level 2 SKILL.md + 风格覆盖层 / Level 3 references）
 *  2. subagent_run       — 委派专家子代理（支持单路与 Shared-Prefix Fan-Out 多路并行）
 *  3. canvas_focus       — 引导界面画布跳转（hostOnly，MCP 自动过滤）
 *  4. session_checkpoint — Manus 复述检查点（长任务中刷新目标与进度，防止目标漂移）
 */
import { AppError } from "@zhizhang/core/errors";
import { arr, bool, desc, int, lit, obj, opt, str } from "@zhizhang/core/schema";
import {
  loadSkill,
  readSkillReference,
  renderCompatBridge,
  type LoadedSkill,
} from "@zhizhang/core/skills";
import { defineTool, type SubagentKind, type ToolDefinition } from "@zhizhang/core/tool";
import type { Mode } from "../shared/views.js";
import { totalUsageTokens } from "./round.js";

const SUBAGENT_KINDS: readonly [SubagentKind, ...SubagentKind[]] = [
  "researcher",
  "reviewer",
  "drafter",
  "extractor",
  "planner",
];

export interface UniversalToolHooks {
  onSkillLoaded?(skillId: string, title: string): void;
}

/** 对 adapted 兼容态外部/用户 Skill 自动前置当前模式的工具映射桥。 */
export function renderAdaptedSkillBody(mode: Mode, loaded: LoadedSkill): string {
  if (loaded.compat !== "adapted") return loaded.body;
  const toolMap =
    mode === "toutiao"
      ? [
          "- 读稿/查来源/查台账 → `tt_read`、`tt_search_ledger`",
          "- 写立项/起稿/修订 → 暂存沙箱 `tt_plan_stage`、`tt_draft_stage`",
          "- 质检与事实核验 → `tt_quality_gate`",
          "- 正式改稿建议/入台账/交稿 → `tt_patch_propose`、`tt_propose_mutation`",
        ]
      : [
          "- 读作品/章节/设定/上下文 → `work_read`、`chapter_read`、`bible_query`、`work_search`、`context_build`",
          "- 写规划/章节起稿 → 暂存沙箱 `plan_stage`、`draft_stage`（勿直接覆盖正式稿）",
          "- 机械质检/跨章接缝核查 → `quality_gate`",
          "- 局部改写/正式设定/大纲/定稿 → `patch_propose`、`propose_mutation`（交作者确认）",
        ];
  return `${renderCompatBridge(loaded.name, toolMap, loaded.allowedTools)}\n\n---\n\n${loaded.body}`;
}

export function createUniversalTools(mode: Mode, hooks?: UniversalToolHooks): ToolDefinition[] {
  const skillLoadTool = defineTool({
    name: "skill_load",
    description:
      "渐进式加载指定 Skill 的操作手册（Level 2 SKILL.md，可选叠加大盘风格包）或细分参考文档（Level 3 references/*.md）。",
    roles: ["lead", "researcher", "reviewer", "drafter", "extractor", "planner"],
    readonly: true,
    maxResultChars: 28_000,
    params: obj({
      skillId: desc(str({ min: 1, max: 80 }), "Skill id（如 write-chapter、tt-write）"),
      reference: opt(
        desc(
          str({ min: 1, max: 120 }),
          "可选：Level 3 参考文件名（不带 references/ 前缀，如 genres-35.md、prose.md 或 s4-common.md）",
        ),
      ),
      sections: opt(
        desc(
          arr(str({ min: 1, max: 120 }), { max: 12 }),
          "可选：只截取指定的二级标题段落（如 ['节奏红线', '爽点设计']）",
        ),
      ),
      includeStylePack: opt(
        desc(bool, "可选：加载 SKILL.md 时是否自动叠加作品绑定的风格包（默认 true）"),
      ),
    }),
    async run(input, ctx) {
      if (!ctx.skillRoots) {
        throw new AppError("input.invalid", "当前上下文未配置技能目录");
      }
      if (input.reference) {
        const ref = await readSkillReference(mode, input.skillId, input.reference, ctx.skillRoots, {
          ...(input.sections ? { sections: input.sections } : {}),
        });
        return {
          skillId: ref.skillId,
          reference: ref.reference,
          content: ref.text,
          ...(ref.omitted.length ? { omitted: ref.omitted } : {}),
        };
      }
      const stylePack = input.includeStylePack === false ? undefined : ctx.stylePack;
      const loaded = await loadSkill(mode, input.skillId, ctx.skillRoots, {
        ...(stylePack ? { stylePack } : {}),
        ...(input.sections ? { sections: input.sections } : {}),
      });
      hooks?.onSkillLoaded?.(loaded.id, loaded.name);
      return {
        skillId: loaded.id,
        name: loaded.name,
        source: loaded.source,
        compat: loaded.compat,
        references: loaded.references,
        ...(loaded.appliedStyle ? { appliedStyle: loaded.appliedStyle } : {}),
        ...(loaded.omitted.length ? { omitted: loaded.omitted } : {}),
        content: renderAdaptedSkillBody(mode, loaded),
      };
    },
  });

  const subagentRunTool = defineTool({
    name: "subagent_run",
    description:
      "委派一位专家子代理在独立上下文中完成专项工作并返回精炼摘要；drafter 支持 branches 共享前缀多路线并行起草。",
    roles: ["lead"],
    readonly: false,
    hostOnly: true,
    maxResultChars: 16_000,
    params: obj({
      kind: desc(
        lit(...SUBAGENT_KINDS),
        "子代理角色：researcher / reviewer / drafter / extractor / planner",
      ),
      task: desc(str({ min: 1, max: 4000 }), "明确的任务目标、目标章节 id 与交付标准"),
      skillIds: opt(
        desc(
          arr(str({ min: 1, max: 80 }), { max: 4 }),
          "可选：为子代理预加载并冻结进前缀的 Skill id 列表",
        ),
      ),
      sharedContext: opt(
        desc(str({ max: 16000 }), "可选：给子代理的共享背景材料与约束（多路线并行时仅写一次缓存）"),
      ),
      maxRounds: opt(desc(int({ min: 1, max: 16 }), "可选：子代理最大工具轮次")),
      branches: opt(
        desc(
          arr(
            obj({
              id: desc(str({ min: 1, max: 40 }), "分支 id（如 route-a）"),
              label: desc(str({ min: 1, max: 40 }), "路线标签（如 路线A-强冲突）"),
              directive: desc(str({ min: 1, max: 2000 }), "该路线的差异化方向指令"),
            }),
            { max: 3 },
          ),
          "可选（仅 drafter）：共享前缀多路线并行起草分支清单",
        ),
      ),
    }),
    async run(input, ctx) {
      if (!ctx.host) {
        throw new AppError("gate.denied", "当前宿主不支持子代理委派");
      }
      const res = await ctx.host.spawnSubagent({
        kind: input.kind,
        task: input.task,
        ...(input.skillIds ? { skillIds: input.skillIds } : {}),
        ...(input.sharedContext ? { sharedContext: input.sharedContext } : {}),
        ...(input.maxRounds !== undefined ? { maxRounds: input.maxRounds } : {}),
        ...(input.branches ? { branches: input.branches } : {}),
      });
      return {
        subagent: {
          kind: res.kind,
          ...(res.title ? { title: res.title } : {}),
          ...(res.status ? { status: res.status } : {}),
          summary: res.summary,
          ...(res.branches ? { branches: res.branches } : {}),
          ...(res.artifacts.length ? { artifacts: res.artifacts } : {}),
          ...(res.proposals?.length ? { proposals: res.proposals } : {}),
          cacheHitRate: res.cacheHitRate,
          tokens: totalUsageTokens(res.usage),
        },
      };
    },
  });

  const canvasFocusTool = defineTool({
    name: "canvas_focus",
    description: "引导界面中栏画布跳转到指定章节、候选稿对照或头条文章视图。",
    roles: ["lead"],
    readonly: false,
    hostOnly: true,
    params: obj({
      chapter: opt(desc(str({ max: 120 }), "番茄章节 id（如 ch-003）")),
      candidate: opt(desc(str({ max: 120 }), "候选稿 id")),
      article: opt(desc(str({ max: 120 }), "头条文章 id")),
      source: opt(
        desc(lit("chapter", "candidate", "article", "split"), "画布视图模式（split 为左右对照）"),
      ),
    }),
    async run(input, ctx) {
      if (!ctx.host) {
        throw new AppError("gate.denied", "当前宿主不支持画布跳转");
      }
      const focus: Record<string, string> = {};
      if (input.chapter) focus.chapter = input.chapter;
      if (input.candidate) focus.candidate = input.candidate;
      if (input.article) focus.article = input.article;
      if (input.source) focus.source = input.source;
      if (Object.keys(focus).length === 0) {
        throw new AppError(
          "input.invalid",
          "canvas_focus 至少需要指定 chapter、candidate、article 或 source 之一",
        );
      }
      ctx.host.navigate(focus);
      return { navigated: focus };
    },
  });

  const checkpointTool = defineTool({
    name: "session_checkpoint",
    description:
      "长程多步任务中记录阶段性复述检查点（已完成项、当前目标、下一步），防止上下文注意力漂移。",
    roles: ["lead"],
    readonly: true,
    params: obj({
      goal: desc(str({ min: 1, max: 500 }), "当前主目标"),
      completed: desc(arr(str({ min: 1, max: 300 }), { max: 12 }), "已完成步骤"),
      nextSteps: desc(arr(str({ min: 1, max: 300 }), { max: 12 }), "接下来要执行的步骤"),
      blockers: opt(desc(arr(str({ min: 1, max: 300 }), { max: 6 }), "可选：阻塞项或风险")),
    }),
    async run(input) {
      return {
        checkpoint: {
          goal: input.goal,
          completed: input.completed,
          nextSteps: input.nextSteps,
          ...(input.blockers?.length ? { blockers: input.blockers } : {}),
        },
      };
    },
  });

  return [skillLoadTool, subagentRunTool, canvasFocusTool, checkpointTool];
}
