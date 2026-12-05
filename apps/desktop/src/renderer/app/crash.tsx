import React from "react";
import { CRASH_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import type { RendererDiagnosticReport } from "../../shared/ipc";
import { desktop } from "../state/desktop";

const messageOf = (value: unknown) => {
  const msg = value instanceof Error ? value.message : String(value);
  return msg.trim() || "Unknown error";
};

function sendRendererDiagnostic(
  source: RendererDiagnosticReport["source"],
  value: unknown,
  extraStack?: string,
) {
  try {
    const name = value instanceof Error && value.name ? value.name.slice(0, 120) : undefined;
    const stack = (extraStack ?? (value instanceof Error ? value.stack : undefined))?.slice(
      0,
      2000,
    );
    void desktop
      .reportDiagnostic({
        source,
        ...(name ? { name } : {}),
        message: messageOf(value).slice(0, 1000),
        ...(stack ? { stack } : {}),
      })
      .catch(() => undefined);
  } catch {
    // 诊断上报绝不能引发二次异常
  }
}

interface BoundaryState {
  failed: boolean;
  error: unknown;
}

/**
 * 根部兜底：任一组件渲染抛错时换成说明与“重新加载窗口”，不让整窗白屏。
 * 兜底画面只用文案与原生元素，不读任何 store，免得出错的状态把它也带倒。
 */
export class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  BoundaryState
> {
  state: BoundaryState = { failed: false, error: undefined };

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { failed: true, error };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error(error, info.componentStack);
    sendRendererDiagnostic("boundary", error, info.componentStack ?? undefined);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="zz-desktop">
        <div className="zz-empty-page" role="alert" data-testid="crash">
          <h1>{CRASH_COPY.title}</h1>
          <p>{messageOf(this.state.error)}</p>
          <p>{CRASH_COPY.hint}</p>
          <button
            className="zz-btn zz-btn--primary zz-btn--md"
            onClick={() => window.location.reload()}
          >
            {CRASH_COPY.reload}
          </button>
        </div>
      </div>
    );
  }
}

/** 没人接住的 Promise 失败：给作者一条 danger 提示，并去敏写入主进程诊断日志。 */
export function reportUnhandledRejection(event: PromiseRejectionEvent) {
  console.error(event.reason);
  sendRendererDiagnostic("unhandledrejection", event.reason);
  notify({ tone: "danger", text: CRASH_COPY.rejected + messageOf(event.reason) });
}

/** 渲染层未捕获同步运行时异常：同步写入主进程诊断日志。 */
export function reportWindowError(event: ErrorEvent) {
  const err = event.error ?? event.message;
  if (!err) return;
  sendRendererDiagnostic("window_error", err);
}
