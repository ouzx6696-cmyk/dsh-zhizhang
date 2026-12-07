/// <reference types="vite/client" />
import "react";
import type { DesktopBridge } from "../shared/ipc";

declare module "react" {
  interface CSSProperties {
    [key: `--zz-${string}`]: string | number | undefined;
  }
}

declare global {
  interface Window {
    /** preload 暴露的类型化桥（只有 invoke 与 subscribe）。 */
    zhizhangBridge?: DesktopBridge;
  }
}

export {};
