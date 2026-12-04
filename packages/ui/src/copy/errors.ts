import type { ErrorCode } from "@zhizhang/core/errors";

export const ERROR_COPY: Record<ErrorCode, string> = {
  "input.invalid": "输入参数不合法，请检查后重试",
  "input.not_found": "未找到目标文件或条目",
  "storage.locked": "资源正在被另一处写入，请稍后重试",
  "storage.conflict": "内容已被修改，请先对照差异后再保存",
  "storage.format_unsupported": "文件格式不受当前版本支持",
  "storage.io": "磁盘读写失败，请检查权限或空间",
  "gate.denied": "未满足当前阶段的审校条件",
  "model.rate_limited": "模型请求频率受限，正在自动退避重试",
  "model.unavailable": "模型服务暂时不可用",
  "model.stalled": "模型流式响应超时",
  "model.context_overflow": "单阶段输入超出上下文预算",
  "model.balance": "模型账户余额不足，任务已暂停",
  "model.auth": "模型密钥验证失败，请检查设置",
  "model.output_invalid": "模型输出格式不符合要求",
  "run.stopped": "任务已停止",
  "run.interrupted": "任务因应用退出中断，可从断点恢复",
  "run.invalid_transition": "内部状态转移异常",
  "network.proxy": "网络连接或代理异常",
  "ipc.invalid_args": "内部通信参数错误",
  internal: "发生未预期的内部错误",
};
