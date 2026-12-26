import type { AgentTaskRoute } from "@zhizhang/core/agent";

export type FanqiePhase = "plan" | "write" | "edit";
type Method = "premise" | "flavor" | "structure" | "scene" | "prose" | "opening" | "surgery";
type Flow = "serial" | "revision" | "library";
type Document = `${Method | Flow}.md`;
export interface FanqieTask extends AgentTaskRoute {
  readonly request: string;
  readonly role: "planner" | "writer" | "editor" | "ops";
  readonly phase: FanqiePhase;
  readonly requiredDocs: readonly Document[];
  readonly conditionalDocs: readonly Document[];
  readonly hostSteps?: readonly FanqiePhase[];
}

const read = [
  "skill_load",
  "work_read",
  "chapter_read",
  "bible_query",
  "work_search",
  "canvas_focus",
  "session_checkpoint",
] as const;
const plan = [...read, "plan_stage", "propose_mutation", "subagent_run"] as const;
const write = [...read, "context_build", "draft_stage", "quality_gate", "subagent_run"] as const;
const review = [...read, "context_build", "quality_gate", "subagent_run"] as const;

/** 与 fanqie-workbench 8.6.0 scripts/_wb/routes.py 对齐。ops 的 phase 仅为宿主入口。 */
export const FANQIE_TASKS = {
  idea: {
    id: "idea",
    request: "找脑洞、起书名写简介、拆同类书",
    role: "planner",
    phase: "plan",
    skillId: "plan-book",
    requiredDocs: ["premise.md"],
    conditionalDocs: ["structure.md"],
    allowedTools: read,
    deliverable: "方向、书名简介或可迁移的场景提示词",
    stop: "交付指定方向或文案后停，不立项、不写正文。",
  },
  flavor: {
    id: "flavor",
    request: "定这本书的文风、眼光与对话分寸",
    role: "planner",
    phase: "plan",
    skillId: "plan-book",
    requiredDocs: ["flavor.md"],
    conditionalDocs: ["premise.md"],
    allowedTools: [...read, "propose_mutation"],
    deliverable: "单书风味契约与破味边界",
    stop: "给出契约与适用边界后停，入库需确认。",
  },
  plan: {
    id: "plan",
    request: "排卷幕章大纲、设计伏笔与节奏",
    role: "planner",
    phase: "plan",
    skillId: "plan-outline",
    requiredDocs: ["structure.md"],
    conditionalDocs: ["scene.md"],
    allowedTools: plan,
    deliverable: "读者期待、冲突变化与章纲主戏",
    stop: "到约定卷幕章层级即停，不代写。",
  },
  scene: {
    id: "scene",
    request: "打磨卡住的单场戏",
    role: "planner",
    phase: "plan",
    skillId: "plan-outline",
    requiredDocs: ["scene.md"],
    conditionalDocs: ["prose.md"],
    allowedTools: read,
    deliverable: "本场人物选择、转折动作与收笔位置",
    stop: "止于这一场，临时写法不沿用。",
  },
  opening: {
    id: "opening",
    request: "写开头、试写第一章",
    role: "writer",
    phase: "write",
    skillId: "write-chapter",
    requiredDocs: ["prose.md", "opening.md"],
    conditionalDocs: [],
    allowedTools: read,
    deliverable: "首屏或首章正文",
    stop: "按试写长度收笔，免建档、免暂存。",
  },
  write: {
    id: "write",
    request: "贴一段正文直接接着写",
    role: "writer",
    phase: "write",
    skillId: "write-chapter",
    requiredDocs: ["prose.md"],
    conditionalDocs: ["opening.md"],
    allowedTools: write,
    deliverable: "顺着原动作与声线的续文",
    stop: "贴文只交续文，正式章节止于候选，等采用后再续。",
  },
  serial: {
    id: "serial",
    request: "正式开书、长期连载、写多版开法、收幕",
    role: "ops",
    phase: "plan",
    hostSteps: ["plan", "write", "edit", "plan"],
    skillId: "plan-book",
    requiredDocs: ["serial.md"],
    conditionalDocs: ["premise.md", "flavor.md", "structure.md", "prose.md", "opening.md"],
    allowedTools: plan,
    deliverable: "立项、逐章候选、幕末结算或卷末重整",
    stop: "由宿主逐步推进，遇采用、跨幕授权或截止处停。",
  },
  review: {
    id: "review",
    request: "查稿子哪里无聊或像 AI",
    role: "editor",
    phase: "edit",
    skillId: "review-chapter",
    requiredDocs: ["surgery.md"],
    conditionalDocs: ["opening.md"],
    allowedTools: review,
    deliverable: "首要问题、原句依据与值得保留的好戏",
    stop: "只交判断和依据，不改稿、不发提案。",
  },
  revision: {
    id: "revision",
    request: "精修润色、回写早章、合章、复盘掉追读",
    role: "editor",
    phase: "edit",
    skillId: "revise-chapter",
    requiredDocs: ["revision.md"],
    conditionalDocs: ["surgery.md", "prose.md", "opening.md", "structure.md"],
    allowedTools: [...review, "patch_propose", "propose_mutation"],
    deliverable: "授权范围内的修订、影响核对或恢复位置",
    stop: "单轮修订复检后停，重写另转写手。",
  },
  library: {
    id: "library",
    request: "把旧书 TXT 拆成书库、盘点字数或导出全本",
    role: "ops",
    phase: "plan",
    hostSteps: ["plan"],
    skillId: "book-health",
    requiredDocs: ["library.md"],
    conditionalDocs: ["flavor.md", "structure.md"],
    allowedTools: [...read, "quality_gate"],
    deliverable: "拆书预览、盘点或纯净 TXT 核验结果",
    stop: "由宿主执行文件操作，只报告实际回执，不续写。",
  },
} as const satisfies Record<string, FanqieTask>;

export type FanqieTaskId = keyof typeof FANQIE_TASKS;
export function resolveFanqieTask(command: string): FanqieTask | undefined {
  const key = command.trim().replace(/^\/+/, "").toLowerCase();
  return Object.values(FANQIE_TASKS).find((task) => task.id === key);
}

export const EXAMPLE_GENRES = new Map<string, RegExp>([
  ["examples-suspense-game.md", /悬疑|规则|解谜|推理|惊悚/],
  ["examples-wild-comedy.md", /都市|喜剧|轻喜|搞笑|日常/],
  ["examples-epic-spark.md", /灾变|灾难|热血|末世|末日/],
  ["examples-history-intrigue.md", /历史|权谋|朝堂|古代/],
  ["examples-cool-mystery.md", /西幻|神秘|奇幻|魔法/],
]);
