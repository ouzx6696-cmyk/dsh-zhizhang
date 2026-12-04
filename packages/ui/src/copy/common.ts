/** 全局公共文案、模型接口标签、退出/崩溃提示与费用格式化（单一来源）。 */

export const COMMON_COPY = {
  "app.name": "织章",
  cancel: "取消",
  close: "关闭",
  remove: "移除",
  loading: "加载中",
  "settings.title": "设置",
  "shell.tab.assistant": "助手",
  "shell.tab.pipeline": "流水线",
  "shell.tab.chapter": "本章",
  "fanqie.action.finalize": "定稿",
  "toutiao.action.deliver": "生成交稿单",
  "workflow.awaiting_author": "待你决定",
  "workflow.action.pause": "暂停",
  "workflow.action.resume": "恢复",
  "workflow.action.stop": "停止",
  "workflow.action.retry": "重试",
} as const;

export const API_LABELS: Record<string, string> = {
  "openai-completions": "OpenAI 兼容（对话）",
  "openai-responses": "OpenAI 响应接口",
  "anthropic-messages": "Anthropic 消息接口",
  "google-generative-ai": "Google 生成接口",
};

export const UNLOAD_COPY = {
  title: "未保存的修改",
  message: "有未保存的修改，仍要关闭？",
  detail: "离开会放弃编辑器里尚未保存的修改。",
  stay: "留下",
  leave: "离开",
} as const;

export const CRASH_COPY = {
  title: "界面出错了",
  hint: "作品文件不受影响。重新加载窗口后可继续；已暂存的未保存修改会在再次打开编辑器时提示恢复。",
  reload: "重新加载窗口",
  rejected: "后台操作失败：",
} as const;

export function formatCost(cost: number | null | undefined): string {
  return typeof cost === "number" && Number.isFinite(cost) ? `$${cost.toFixed(4)}` : "费用未知";
}
