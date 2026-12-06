/**
 * Electron IPC 适配器：通过单一多路复用通道 "zhizhang:rpc" 挂载共享 RPC 分发器，
 * 并强制校验调用来自主窗口主帧。
 */
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { AppError } from "@zhizhang/core/errors";
import type { Reply } from "../../shared/ipc.js";
import { createRpcHandlers, toErrorReply, type MainServices } from "./handlers.js";

export type { MainServices } from "./handlers.js";

function fromMainFrame(window: BrowserWindow | undefined, event: IpcMainInvokeEvent): boolean {
  return (
    window !== undefined &&
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame
  );
}

export function registerIpc(s: MainServices, getWindow: () => BrowserWindow | undefined): void {
  const rpc = createRpcHandlers(s);

  ipcMain.removeHandler("zhizhang:rpc");
  ipcMain.handle(
    "zhizhang:rpc",
    async (event, channel: unknown, rawArgs: unknown): Promise<Reply<unknown>> => {
      if (!fromMainFrame(getWindow(), event)) {
        return toErrorReply(
          new AppError("ipc.invalid_args", `拒绝非主窗口发来的调用：${String(channel)}`, {
            channel: String(channel),
          }),
        );
      }
      if (typeof channel !== "string" || !rpc.has(channel)) {
        return toErrorReply(
          new AppError("ipc.invalid_args", `未知 RPC 通道：${String(channel)}`, {
            channel: String(channel),
          }),
        );
      }
      return rpc.invoke(channel, Array.isArray(rawArgs) ? rawArgs : []);
    },
  );
}
