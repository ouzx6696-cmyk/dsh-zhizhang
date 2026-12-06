/**
 * 4 层 KV-Cache 前缀引擎：
 *  - Tier 0（全局静态）：Agent 宪法 + 模式静态规则 + 首轮冻结的字典序 Level-1 Skill 索引；
 *  - Tier 1（会话冻结锚点）：首次发消息时捕获一次并持久化到 conversation.frozenAnchor，会话中途永不原地修改；
 *  - Tier 2（增量追加）：按活跃分支对比动态状态摘要，仅当变化时在用户消息前注入 <workspace_delta>；
 *  - Tier 3（易变尾注）：当前焦点/选区/@引用，全部放在用户消息末尾。
 */
import type { ModeAgentSpec } from "@zhizhang/core/agent";
import { listSkills, renderSkillIndex, type SkillRoots } from "@zhizhang/core/skills";
import type { ToolCtx } from "@zhizhang/core/tool";
import type { CollaborationMode } from "../shared/settings.js";
import type { Target } from "../shared/views.js";
import { resolveActiveBranch } from "./tree.js";
import { LEAD_AGENT_CONSTITUTION } from "./prompt.js";
import type { ConversationFile } from "./types.js";

export interface PrefixEngineDeps {
  modeSpec(mode: Target["mode"]): ModeAgentSpec;
  skillRoots(mode: Target["mode"]): SkillRoots;
  toolCtx(target: Target): ToolCtx;
  preferences(): string;
  readonly(): boolean;
  collaborationMode(): CollaborationMode;
}

async function computeAnchorText(
  deps: PrefixEngineDeps,
  target: Target,
  spec: ModeAgentSpec,
): Promise<string> {
  const anchorParts: string[] = [];
  const lock = deps.toolCtx(target).lock;
  const modeAnchor = (await spec.buildWorkAnchor(target, lock)).trim();
  if (modeAnchor) anchorParts.push(modeAnchor);
  const prefs = deps.preferences().trim();
  if (prefs) anchorParts.push(`## 作者长期创作偏好\n${prefs}`);
  return anchorParts.join("\n\n") || "（未设置作品锚点）";
}

function assembleSystemPrompt(
  target: Target,
  spec: ModeAgentSpec,
  skillIndex: string,
  frozenAnchor: string,
): string {
  const tier0Parts = [
    LEAD_AGENT_CONSTITUTION,
    spec.systemRules.length
      ? `## ${target.mode === "fanqie" ? "番茄长篇" : "头条号"}模式规范\n${spec.systemRules.join("\n")}`
      : "",
    skillIndex,
  ].filter(Boolean);
  return [...tier0Parts, `## 本会话作品冻结锚点（Tier 1）\n${frozenAnchor}`].join("\n\n");
}

/** 只读预览 System Prompt（供 usage 统计使用，绝不提前冻结或修改 conversation 字段）。 */
export async function previewSystemPrompt(
  deps: PrefixEngineDeps,
  conversation: ConversationFile,
): Promise<string> {
  const target = conversation.target;
  const spec = deps.modeSpec(target.mode);
  const skillIndex =
    conversation.frozenSkillIndex ||
    renderSkillIndex(await listSkills(target.mode, deps.skillRoots(target.mode)));
  const anchor = conversation.frozenAnchor || (await computeAnchorText(deps, target, spec));
  return assembleSystemPrompt(target, spec, skillIndex, anchor);
}

/** 构造 Tier 0 + Tier 1 的字节稳定 System Prompt（首次发消息时冻结 Skill 索引与作品锚点）。 */
export async function buildStableSystemPrompt(
  deps: PrefixEngineDeps,
  conversation: ConversationFile,
): Promise<{ system: string; freshlyFrozen: boolean }> {
  const target = conversation.target;
  const spec = deps.modeSpec(target.mode);
  let freshlyFrozen = false;

  if (conversation.frozenSkillIndex === undefined) {
    const skills = await listSkills(target.mode, deps.skillRoots(target.mode));
    conversation.frozenSkillIndex = renderSkillIndex(skills);
  }
  if (!conversation.frozenAnchor) {
    conversation.frozenAnchor = await computeAnchorText(deps, target, spec);
    freshlyFrozen = true;
  }

  return {
    system: assembleSystemPrompt(
      target,
      spec,
      conversation.frozenSkillIndex,
      conversation.frozenAnchor,
    ),
    freshlyFrozen,
  };
}

/** 计算当前动态状态摘要，并在较本分支上一轮发生变化时返回可注入 Tier 2 的 <workspace_delta> 文本。 */
export async function computeWorkspaceDelta(
  deps: PrefixEngineDeps,
  conversation: ConversationFile,
  options?: { freshlyFrozen?: boolean },
): Promise<string | undefined> {
  const target = conversation.target;
  const spec = deps.modeSpec(target.mode);
  const lock = deps.toolCtx(target).lock;
  const modeDelta = spec.buildDeltaSnapshot
    ? (await spec.buildDeltaSnapshot(target, lock, { readonly: deps.readonly() })).text.trim()
    : "";

  const liveSkillIndex = options?.freshlyFrozen
    ? (conversation.frozenSkillIndex ?? "")
    : renderSkillIndex(await listSkills(target.mode, deps.skillRoots(target.mode)));
  const skillChanged =
    Boolean(conversation.frozenSkillIndex) && liveSkillIndex !== conversation.frozenSkillIndex;

  const lines = [
    modeDelta,
    `协作档位：${
      deps.collaborationMode() === "flow"
        ? "心流流畅（低摩擦自动流转暂存，最终仍由作者确认正式落盘）"
        : "标准审慎（关键决策与结构变更先确认）"
    }`,
    `工作区权限：${deps.readonly() ? "只读（严禁写入与暂存，只做阅读与分析）" : "可写"}`,
  ].filter(Boolean);

  const prefs = deps.preferences().trim();
  const frozenPrefsBlock = prefs ? `## 作者长期创作偏好\n${prefs}` : "";
  const prefsAlreadyInAnchor =
    options?.freshlyFrozen ||
    (Boolean(frozenPrefsBlock) && conversation.frozenAnchor.includes(frozenPrefsBlock));
  if (prefs && !prefsAlreadyInAnchor) lines.push(`最新作者偏好：${prefs}`);
  if (skillChanged) lines.push(`最新可用技能目录：\n${liveSkillIndex}`);

  const snapshot = lines.join("\n");
  const activeBranch = resolveActiveBranch(conversation);
  const prev = activeBranch?.lastDeltaSnapshot ?? conversation.lastDeltaSnapshot;
  conversation.lastDeltaSnapshot = snapshot;
  if (activeBranch) activeBranch.lastDeltaSnapshot = snapshot;

  if (!prev) {
    return snapshot;
  }
  if (prev === snapshot) return undefined;
  return `以下工作区状态自上次对话以来已更新，请以最新状态为准：\n${snapshot}`;
}
