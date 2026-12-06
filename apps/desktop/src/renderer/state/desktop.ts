/** 渲染层唯一的主进程客户端：优先走 Electron preload，浏览器预览自动回落至 HTTP+SSE 桥。 */
import { createDesktopApi, type DesktopBridge } from "../../shared/ipc";
import { getWebDesktopBridge } from "./web-bridge";

function bridge(): DesktopBridge {
  return window.zhizhangBridge ?? getWebDesktopBridge();
}

export const desktop = createDesktopApi(bridge);
