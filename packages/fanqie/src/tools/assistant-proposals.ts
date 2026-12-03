/**
 * 番茄写作助手的结构化提案工具（零落盘副作用）：
 * 仅校验并构造标准提案载荷，由聊天区渲染「提案确认卡」，作者点击确认后才经单源命令落盘。
 */
import crypto from "node:crypto";
import { AppError } from "@zhizhang/core/errors";
import { arr, desc, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import { defineTool, type ToolDefinition } from "@zhizhang/core/tool";
import { WORK_SCALES } from "../storage/work.js";

const ENTITY_KIND_LABEL = {
  character: "人物",
  item: "物品",
  place: "地点",
  faction: "势力",
  rule: "规则",
  term: "术语",
} as const;

const THREAD_KIND_LABEL = {
  foreshadow: "伏笔",
  mystery: "悬念",
  promise: "承诺",
  debt: "债务",
} as const;

const GRADE_LABEL = {
  economy: "经济档",
  standard: "标准档",
  premium: "旗舰档",
} as const;

const SCALE_LABEL = {
  short: "短篇",
  medium: "中篇",
  long: "长篇",
} as const;

function slugId(prefix: string, raw: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const hash = crypto.createHash("sha1").update(raw).digest("hex").slice(0, 6);
  return ascii ? `${prefix}-${ascii}-${hash}` : `${prefix}-${hash}`;
}

function makeProposalId(): string {
  return `prop-${crypto.randomUUID().slice(0, 12)}`;
}

const ProposeBibleArgs = obj({
  entryType: desc(
    lit("entity", "thread", "state"),
    "设定集条目类型：entity(人物/物品/地点/势力/规则/术语) / thread(伏笔/悬念) / state(实体状态变更)",
  ),
  // entity 字段
  id: desc(opt(str({ min: 1, max: 60 })), "条目 ID，新建时可省略，更新已有条目时传入原 ID"),
  entityKind: desc(
    opt(lit("character", "item", "place", "faction", "rule", "term")),
    "entryType=entity 时的分类，默认 character",
  ),
  name: desc(opt(str({ min: 1, max: 120 })), "实体名称（entryType=entity 必填）"),
  aliases: desc(opt(arr(str({ min: 1, max: 60 }), { max: 12 })), "别名列表"),
  summary: desc(opt(str({ max: 2000 })), "简介、背景或核心说明"),
  voiceAnchor: desc(opt(str({ max: 300 })), "人物口吻/说话习惯锚点"),
  locked: desc(opt(arr(str({ min: 1, max: 300 }), { max: 12 })), "不可违背的核心铁律列表"),
  // thread 字段
  threadTitle: desc(opt(str({ min: 1, max: 160 })), "伏笔/线索标题（entryType=thread 必填）"),
  threadKind: desc(
    opt(lit("foreshadow", "mystery", "promise", "debt")),
    "entryType=thread 时的类型，默认 foreshadow",
  ),
  openedChapter: desc(opt(int({ min: 1 })), "埋设/生效的章序号，默认 1"),
  plannedPayoff: desc(opt(int({ min: 1 })), "预计回收章序号"),
  note: desc(opt(str({ max: 1000 })), "线索或状态补充说明"),
  // state 字段
  entityId: desc(opt(str({ min: 1, max: 60 })), "entryType=state 时的实体 ID 或名称"),
  field: desc(opt(str({ min: 1, max: 80 })), "状态字段名，如 伤势/位置/身份"),
  value: desc(opt(str({ min: 1, max: 400 })), "状态值"),
});

const ProposeOutlineArgs = obj({
  position: desc(int({ min: 1 }), "章序号（第 N 章）"),
  volume: desc(opt(int({ min: 1 })), "所属卷序号，可省略"),
  actId: desc(opt(str({ min: 1, max: 60 })), "所属幕 ID，可省略"),
  title: desc(str({ min: 1, max: 200 }), "章节标题"),
  synopsis: desc(str({ min: 1, max: 4000 }), "本章核心剧情梗概"),
  conflict: desc(str({ min: 1, max: 2000 }), "本章核心冲突"),
  hook: desc(str({ min: 1, max: 2000 }), "章末钩子/悬念"),
  emotionBeat: desc(opt(str({ max: 120 })), "情绪节拍，如 压抑→反杀"),
});

const ProposeChapterArgs = obj({
  chapterId: desc(str({ min: 1, max: 40 }), "章节 ID，例如 ch-005"),
  title: desc(str({ min: 1, max: 100 }), "章节标题"),
});

const ProposeWorkSettingsArgs = obj({
  targetWords: desc(opt(int({ min: 500, max: 20000 })), "每章目标字数"),
  dailyTargetChars: desc(opt(int({ min: 500, max: 50000 })), "每日更新目标字数"),
  targetTotalWords: desc(opt(int({ min: 1000, max: 20_000_000 })), "全书目标总字数"),
  grade: desc(opt(lit("economy", "standard", "premium")), "写作档位"),
  scale: desc(opt(lit(...WORK_SCALES)), "作品体量"),
  synopsis: desc(opt(str({ max: 1000 })), "作品简介"),
  tags: desc(opt(arr(str({ min: 1, max: 40 }), { max: 20 })), "题材标签"),
});

export function fanqieProposalTools(): ToolDefinition[] {
  const proposeBibleTool = defineTool({
    name: "fanqie_propose_bible",
    description:
      "生成设定集写入提案卡（不直接写盘），待作者点击确认后自动落盘。适用于新增/更新人物、物品、地点、势力、规则、术语、伏笔线索或状态变更。",
    params: ProposeBibleArgs,
    roles: ["assistant"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof ProposeBibleArgs>) {
      const now = new Date().toISOString();
      const provenance = { source: "author" as const, at: now };
      const fields: Array<{ label: string; value: string }> = [];

      if (args.entryType === "entity") {
        const name = (args.name ?? "").trim();
        if (!name)
          throw new AppError("input.invalid", "新增/更新实体时必须提供 name", { field: "name" });
        const kind = args.entityKind ?? "character";
        const id = args.id?.trim() || slugId(kind, name);
        const aliases = args.aliases?.filter(Boolean) ?? [];
        const locked = args.locked?.filter(Boolean) ?? [];
        const summary = (args.summary ?? "").trim();
        fields.push({ label: "名称", value: `${name}（${ENTITY_KIND_LABEL[kind]}）` });
        if (aliases.length) fields.push({ label: "别名", value: aliases.join("、") });
        if (summary) fields.push({ label: "简介", value: summary });
        if (args.voiceAnchor?.trim()) {
          fields.push({ label: "声线锚点", value: args.voiceAnchor.trim() });
        }
        if (locked.length) fields.push({ label: "核心铁律", value: locked.join("；") });

        return {
          proposal: {
            id: makeProposalId(),
            kind: "fanqie.bible",
            title: `写入设定集：${name}`,
            summary: `${ENTITY_KIND_LABEL[kind]} · 确认后立即生效`,
            fields,
            payload: {
              ops: [
                {
                  type: "entity.upsert",
                  entity: {
                    id,
                    kind,
                    name,
                    aliases,
                    summary,
                    ...(args.voiceAnchor?.trim() ? { voiceAnchor: args.voiceAnchor.trim() } : {}),
                    locked,
                    provenance,
                  },
                },
              ],
              from: provenance,
            },
          },
        };
      }

      if (args.entryType === "thread") {
        const title = (args.threadTitle ?? args.name ?? "").trim();
        if (!title) {
          throw new AppError("input.invalid", "新增伏笔/线索时必须提供 threadTitle", {
            field: "threadTitle",
          });
        }
        const kind = args.threadKind ?? "foreshadow";
        const opened = args.openedChapter ?? 1;
        const id = args.id?.trim() || slugId("thread", title);
        fields.push({ label: "线索", value: `${title}（${THREAD_KIND_LABEL[kind]}）` });
        fields.push({
          label: "章节跨度",
          value: args.plannedPayoff
            ? `第 ${opened} 章埋设 → 预计第 ${args.plannedPayoff} 章回收`
            : `第 ${opened} 章埋设`,
        });
        if (args.note?.trim()) fields.push({ label: "说明", value: args.note.trim() });

        return {
          proposal: {
            id: makeProposalId(),
            kind: "fanqie.bible",
            title: `写入伏笔线索：${title}`,
            summary: `${THREAD_KIND_LABEL[kind]} · 确认后立即生效`,
            fields,
            payload: {
              ops: [
                {
                  type: "thread.upsert",
                  thread: {
                    id,
                    title,
                    kind,
                    opened,
                    ...(args.plannedPayoff ? { plannedPayoff: args.plannedPayoff } : {}),
                    beats: args.note?.trim()
                      ? [{ chapter: opened, kind: "plant", note: args.note.trim() }]
                      : [],
                    status: "open",
                  },
                },
              ],
              from: provenance,
            },
          },
        };
      }

      const entity = (args.entityId ?? args.name ?? "").trim();
      const field = (args.field ?? "").trim();
      const value = (args.value ?? "").trim();
      if (!entity || !field || !value) {
        throw new AppError("input.invalid", "记录状态变更时必须提供 entityId、field 与 value", {
          field: !entity ? "entityId" : !field ? "field" : "value",
        });
      }
      const since = args.openedChapter ?? 1;
      const id = args.id?.trim() || slugId("state", `${entity}-${field}-${since}`);
      fields.push({ label: "实体", value: entity });
      fields.push({ label: "状态", value: `${field} → ${value}` });
      fields.push({ label: "生效章", value: `第 ${since} 章` });

      return {
        proposal: {
          id: makeProposalId(),
          kind: "fanqie.bible",
          title: `记录状态变更：${entity}`,
          summary: `${field} = ${value}`,
          fields,
          payload: {
            ops: [
              {
                type: "state.add",
                entry: {
                  id,
                  entity,
                  field,
                  value,
                  since,
                  mode: "replace",
                  status: "confirmed",
                  provenance,
                },
              },
            ],
            from: provenance,
          },
        },
      };
    },
  });

  const proposeOutlineTool = defineTool({
    name: "fanqie_propose_outline",
    description: "生成章纲新增/更新提案卡（不直接写盘），待作者点击确认后自动合并写入全书章纲。",
    params: ProposeOutlineArgs,
    roles: ["assistant"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof ProposeOutlineArgs>) {
      const fields: Array<{ label: string; value: string }> = [
        { label: "章节", value: `第 ${args.position} 章 · ${args.title}` },
        { label: "梗概", value: args.synopsis },
        { label: "核心冲突", value: args.conflict },
        { label: "章末钩子", value: args.hook },
      ];
      if (args.emotionBeat?.trim()) {
        fields.push({ label: "情绪节拍", value: args.emotionBeat.trim() });
      }
      return {
        proposal: {
          id: makeProposalId(),
          kind: "fanqie.outline",
          title: `更新第 ${args.position} 章章纲：${args.title}`,
          summary: "确认后将自动合并入本书章纲",
          fields,
          payload: {
            outline: {
              position: args.position,
              ...(args.volume !== undefined ? { volume: args.volume } : {}),
              ...(args.actId ? { actId: args.actId } : {}),
              title: args.title,
              synopsis: args.synopsis,
              conflict: args.conflict,
              hook: args.hook,
              ...(args.emotionBeat?.trim() ? { emotionBeat: args.emotionBeat.trim() } : {}),
            },
          },
        },
      };
    },
  });

  const proposeChapterTool = defineTool({
    name: "fanqie_propose_chapter",
    description: "生成新建章节提案卡（不直接写盘），待作者点击确认后创建章节并打开。",
    params: ProposeChapterArgs,
    roles: ["assistant"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof ProposeChapterArgs>) {
      const chapter = args.chapterId.trim();
      const title = args.title.trim();
      return {
        proposal: {
          id: makeProposalId(),
          kind: "fanqie.chapter",
          title: `新建章节：${title}`,
          summary: `编号 ${chapter}`,
          fields: [
            { label: "章节编号", value: chapter },
            { label: "章节标题", value: title },
          ],
          payload: { chapter, title },
        },
      };
    },
  });

  const proposeWorkSettingsTool = defineTool({
    name: "fanqie_propose_work_settings",
    description: "生成作品设置修改提案卡（不直接写盘），待作者确认后更新作品配置。",
    params: ProposeWorkSettingsArgs,
    roles: ["assistant"],
    readonly: true,
    hostOnly: true,
    async run(args: Infer<typeof ProposeWorkSettingsArgs>) {
      const fields: Array<{ label: string; value: string }> = [];
      const patch: Record<string, unknown> = {};
      if (args.targetWords !== undefined) {
        fields.push({ label: "每章目标字数", value: `${args.targetWords} 字` });
        patch.targetWords = args.targetWords;
      }
      if (args.dailyTargetChars !== undefined) {
        fields.push({ label: "日更目标", value: `${args.dailyTargetChars} 字` });
        patch.dailyTargetChars = args.dailyTargetChars;
      }
      if (args.targetTotalWords !== undefined) {
        fields.push({ label: "全书目标字数", value: `${args.targetTotalWords} 字` });
        patch.targetTotalWords = args.targetTotalWords;
      }
      if (args.grade) {
        fields.push({ label: "写作档位", value: GRADE_LABEL[args.grade] });
        patch.grade = args.grade;
      }
      if (args.scale) {
        fields.push({ label: "作品体量", value: SCALE_LABEL[args.scale] });
        patch.scale = args.scale;
      }
      if (args.synopsis !== undefined) {
        fields.push({ label: "作品简介", value: args.synopsis });
        patch.synopsis = args.synopsis;
      }
      if (args.tags?.length) {
        fields.push({ label: "题材标签", value: args.tags.join("、") });
        patch.tags = args.tags;
      }
      return {
        proposal: {
          id: makeProposalId(),
          kind: "fanqie.work.settings",
          title: "更新作品设置",
          summary: `共 ${fields.length} 项变更`,
          fields,
          payload: patch,
        },
      };
    },
  });

  return [proposeBibleTool, proposeOutlineTool, proposeChapterTool, proposeWorkSettingsTool].map(
    (tool): ToolDefinition => tool,
  );
}
