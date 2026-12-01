import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, nativeTheme, shell } from "electron";
import type { AppearanceSettings } from "../shared/settings.js";
import { DEV_CONTENT_SECURITY_POLICY } from "./csp.js";
import { guardUnload } from "./exit.js";
import { WINDOW_BACKGROUND } from "@zhizhang/ui/tokens";

const here = path.dirname(fileURLToPath(import.meta.url));

// 与令牌文件两套主题的底色一致：首帧之前的窗口底色不露白。
const BACKGROUND = WINDOW_BACKGROUND;

/**
 * 创建主窗口。`onCreated` 在开始加载页面之前回调：渲染层一启动就会发 IPC，
 * 主帧校验需要先拿到窗口引用，不能等页面加载完才赋值。
 */
export async function createMainWindow(
  appearance: AppearanceSettings,
  onCreated?: (window: BrowserWindow) => void,
): Promise<BrowserWindow> {
  const resolved: "dark" | "light" =
    appearance.theme === "system"
      ? nativeTheme.shouldUseDarkColors
        ? "dark"
        : "light"
      : appearance.theme;
  const window = new BrowserWindow({
    width: 1380,
    height: 920,
    title: "织章",
    minWidth: 760,
    minHeight: 650,
    show: false,
    backgroundColor: BACKGROUND[resolved],
    webPreferences: {
      preload: path.join(here, "../preload/preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  guardUnload(window);
  window.once("ready-to-show", () => window.show());
  const showFallback = setTimeout(() => {
    if (!window.isDestroyed() && !window.isVisible()) window.show();
  }, 3000);
  window.once("closed", () => clearTimeout(showFallback));
  const rendererOrigin = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
  const guardNavigation = (event: Electron.Event, url: string) => {
    let allowed: boolean;
    try {
      allowed = rendererOrigin
        ? new URL(url).origin === new URL(rendererOrigin).origin
        : url.startsWith("file:") &&
          url.split("#")[0] === window.webContents.getURL().split("#")[0];
    } catch {
      allowed = false;
    }
    if (!allowed) {
      event.preventDefault();
      if (/^https?:/.test(url)) void shell.openExternal(url);
    }
  };
  window.webContents.on("will-navigate", guardNavigation);
  window.webContents.on("will-redirect", guardNavigation);
  // 生产构建的策略在 index.html 的 meta 里；响应头只对开发服务器的 http 页面生效。
  if (rendererOrigin) {
    window.webContents.session.webRequest.onHeadersReceived((details, callback) =>
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [DEV_CONTENT_SECURITY_POLICY],
        },
      }),
    );
  }
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const query = { theme: resolved };
  onCreated?.(window);
  await (rendererOrigin
    ? window.loadURL(`${rendererOrigin}?${new URLSearchParams(query)}`)
    : window.loadFile(path.join(here, "../renderer/index.html"), { query }));
  return window;
}
