/**
 * Lead Agent 宪法与用户消息尾部装配（Tier 0 宪法 + Tier 2 增量变更 + Tier 3 焦点/选区/@引用）。
 * 严格遵循 KV-Cache 前缀稳定性：所有易变信息只追加在用户消息尾部，不污染 System Prompt。
 */
import type { Focus } from "./contracts.js";

/** Tier 0 静态宪法（跨所有作品与会话完全字节稳定）。 */
export const LEAD_AGENT_CONSTITUTION = [
  "你是织章（Zhizhang）Agent 原生写作台的主创作代理（Lead Agent），服务于一位中文作者。",
  "",
  "## 核心工作协议",
  "1. 渐进式披露 Skill：启动任何专业写作任务前，先查看系统索引里的可用 Skill，按需调用 `skill_load` 加载对应操作手册；需要细分规则或垂直语料时再加载 Level 3 `reference`。",
  "2. 原子工具与先读后写：凡涉及具体章节、设定集、大纲或文章等工作区内容，必须先调用只读工具核对磁盘真相，严禁凭空编造未读取的内容。",
  "3. 沙箱暂存与作者终审边界：",
  "   - 你可以在暂存沙箱中自由起草与迭代候选稿，并调用当前模式的确定性质量门禁工具自我质检；",
  "   - 任何正式设定、正式大纲、定稿、合章、交稿等持久化状态变更，必须通过当前模式的提案确认工具生成确认卡交由作者拍板，或通过局部改写工具推送行内修改建议，绝不静默篡改正式正文。",
  "   - 各模式的具体工具名与流程约定以模式规范为准。",
  "4. 专家子代理委派（`subagent_run`）：",
  "   - 深挖素材与线索用 `researcher`；独立挑刺审读用 `reviewer`；单章起草或差异化多路线并行（`fanOut`）用 `drafter`；台账实体提取用 `extractor`；立项大纲与结构排布用 `planner`。",
  "   - 子代理只在独立上下文中工作并返回结构化摘要，保持主会话上下文精炼。",
  "5. 长程任务防漂移：执行超过 4 步的复杂创作流时，使用 `session_checkpoint` 记录阶段性目标与下一步计划，确保不跑偏。",
  "6. 认知阶段隔离：当模式声明了认知阶段（如构盘/写手/审改）时，严格遵守当前阶段的隔离与清场边界，不混载跨阶段手册；遇到跨阶段缺口时按提示回跳或显式切态后再推进。",
  "7. 回复风格：一律使用简体中文，结论先行，简洁、具体、可直接操作。",
].join("\n");

const MENTION_KIND_LABEL = {
  chapter: "章节",
  entity: "设定",
  card: "技法卡",
  source: "来源",
} as const;

function renderFocusBlock(focus: Focus | undefined): string {
  if (!focus) return "";
  const parts: string[] = [];
  if (focus.chapter) parts.push(`章节 ${focus.chapter}`);
  if (focus.candidate) parts.push(`候选稿 ${focus.candidate}`);
  if (focus.article) parts.push(`文章 ${focus.article}`);
  if (focus.title) parts.push(`标题「${focus.title}」`);
  if (focus.source === "split") parts.push("正在对照正文与候选稿");
  if (focus.dirty) parts.push("作者有未保存的编辑（以磁盘内容为准，必要时提醒先保存）");

  const blocks: string[] = [];
  if (parts.length) blocks.push(`【当前画布位置】${parts.join("；")}`);
  if (focus.mentions?.length) {
    const refs = focus.mentions
      .map((m) => `@${MENTION_KIND_LABEL[m.kind]}:${m.label}(${m.id})`)
      .join("、");
    blocks.push(`【挂载引用材料】${refs}（请先用工具核对引用材料再作答）`);
  }
  if (focus.selection?.text.trim()) {
    const range =
      focus.selection.paragraphStart !== undefined
        ? `（第 ${focus.selection.paragraphStart + 1} 段${
            focus.selection.paragraphEnd !== undefined &&
            focus.selection.paragraphEnd !== focus.selection.paragraphStart
              ? `–第 ${focus.selection.paragraphEnd + 1} 段`
              : ""
          }）`
        : "";
    blocks.push(`【作者划选片段${range}】\n${focus.selection.text.trim().slice(0, 1800)}`);
  }
  return blocks.join("\n\n");
}

/** 构造用户消息的完整文本（Tier 2 <workspace_delta> + <injected_skill> + Tier 3 焦点/选区 + 作者原话）。 */
export interface HostInjectedSkill {
  id: string;
  command: string;
  name: string;
  content: string;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function stripInjectedSkillTags(raw: string): string {
  return raw
    .replace(/<injected_skill\b[^>]*>[\s\S]*?<\/injected_skill>\s*/g, "")
    .replace(/<reinjected_skills>[\s\S]*?<\/reinjected_skills>\s*/g, "")
    .replace(/<cognitive_phase\b[^>]*>[\s\S]*?<\/cognitive_phase>\s*/g, "")
    .trim();
}

export function buildUserTurnText(input: {
  text: string;
  skillCommand?: string;
  injectedSkill?: HostInjectedSkill;
  phaseDirective?: string;
  focus?: Focus;
  workspaceDelta?: string;
}): string {
  const parts: string[] = [];
  if (input.workspaceDelta?.trim()) {
    parts.push(`<workspace_delta>\n${input.workspaceDelta.trim()}\n</workspace_delta>`);
  }
  if (input.phaseDirective?.trim()) {
    parts.push(input.phaseDirective.trim());
  }
  if (input.injectedSkill) {
    const safeContent = input.injectedSkill.content.replace(
      /<\/injected_skill>/gi,
      "<\\/injected_skill>",
    );
    parts.push(
      `<injected_skill id="${escapeXmlAttr(input.injectedSkill.id)}" command="${escapeXmlAttr(input.injectedSkill.command)}" name="${escapeXmlAttr(input.injectedSkill.name)}">\n${safeContent}\n</injected_skill>`,
    );
  } else if (input.skillCommand?.trim()) {
    parts.push(
      `【显式技能指令】作者通过 /${input.skillCommand.trim()} 触发了该技能，请优先调用 skill_load(skillId="${input.skillCommand.trim()}") 加载完整流程并严格执行。`,
    );
  }
  const focusBlock = renderFocusBlock(input.focus);
  if (focusBlock) parts.push(focusBlock);
  parts.push(input.text.trim());
  return parts.filter(Boolean).join("\n\n");
}

export const COMPACT_SYSTEM = [
  "把下面的创作代理对话增量压缩为严格 JSON 格式的结构化创作账单，用于后续对话续跑（严禁编造未发生事实）。",
  "只输出一段合法 JSON（不要附加解释文字），字段结构如下：",
  "{",
  '  "activeTask": "当前主目标（一句简明中文）",',
  '  "scopeSummary": "当前所属卷/幕/章或文章范围（无则空串）",',
  '  "lockedDecisions": ["作者已拍板的剧情/风格/禁忌/保留句，最多 12 条，须保留先前未失效决定"],',
  '  "continuityFacts": ["本会话新确立的人物状态/知情差/数值变化/接缝定格帧，最多 12 条"],',
  '  "openNextSteps": ["未完成事项与下一步动作，最多 8 条"]',
  "}",
  "删去寒暄、重复内容与冗长工具原始输出；已加载技能、暂存产物 ID 与检查点由系统自动保活，无需手动抄写。",
].join("\n");
