/** 渲染层唯一的主进程客户端：优先走 Electron preload，浏览器预览自动回落至 HTTP+SSE 桥；写命令返回时同步失效只读缓存。 */
import {
  COMMAND_POLICY,
  type CommandInput,
  type CommandResult,
  type WorkbenchCommand,
} from "../../shared/contract/index.js";
import { createDesktopApi, type DesktopBridge } from "../../shared/ipc";
import { invalidateResourceCache } from "./resourceCache";
import { getWebDesktopBridge } from "./web-bridge";

function bridge(): DesktopBridge {
  return window.zhizhangBridge ?? getWebDesktopBridge();
}

const rawDesktop = createDesktopApi(bridge);

async function workbenchWithCacheInvalidation<K extends WorkbenchCommand>(
  command: K,
  input: CommandInput<K>,
): Promise<CommandResult<K>> {
  const result = await rawDesktop.workbench(command, input);
  const policy = COMMAND_POLICY[command];
  if (policy.access === "write" && policy.refresh) {
    invalidateResourceCache(policy.refresh);
    if (policy.extraRefresh) {
      for (const scope of policy.extraRefresh) invalidateResourceCache(scope);
    }
  }
  return result;
}

export const desktop = {
  ...rawDesktop,
  workbench: workbenchWithCacheInvalidation,
};

export function supportsSessionBackup() {
  return Boolean(window.zhizhangBridge);
}
