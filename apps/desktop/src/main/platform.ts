/**
 * 宿主平台抽象（HostPlatform）：把桌面宿主（Electron）与浏览器预览宿主（Web）的原生能力
 * 收敛到单一接口，令服务组合根与 RPC 分发器完全不依赖 electron。
 */
import { decodeTextBytes } from "@zhizhang/core/text";
import type { OpenedText, UpdateAction, UpdateStatus } from "../shared/views.js";
import type { SecretCipher } from "./services/config.js";

export interface UpdaterAdapter {
  handle(action: UpdateAction): Promise<UpdateStatus> | UpdateStatus;
}

export interface HostPlatform {
  readonly kind: "electron" | "web";
  readonly packaged: boolean;
  readonly platform: string;
  readonly electronVersion?: string;
  readonly cipher: SecretCipher;
  /** 是否允许模型端点指向本机/内网地址（桌面端默认允许 Ollama；Web 模式默认禁用）。 */
  readonly allowPrivateModelEndpoints?: boolean;
  /** 可选桌面自动更新适配器（Electron 打包态注入，Web 模式缺省）。 */
  readonly updater?: UpdaterAdapter;
  pickDirectory(title: string): Promise<string | null>;
  /** 可选专用备份目录选择器（Web 宿主指向 stateRoot/backups，避免按中文标题文本分支）。 */
  pickBackupDir?(): Promise<string | null>;
  pickSave(defaultName: string, extension: string): Promise<string | null>;
  openTextFile(options: { title?: string; extensions?: string[] }): Promise<OpenedText | null>;
  copyText(text: string): void;
  openExternal(url: string): Promise<void>;
  openPath(resolvedPath: string): Promise<void>;
  runBackup(script: string, args: string[], signal: AbortSignal): Promise<void>;
}

/** 文本文件解码：自动识别 UTF-16LE/BE、UTF-8（去 BOM 与零宽字符）与 GB18030/GBK。 */
export function decodeTextBuffer(bytes: Buffer): {
  content: string;
  encoding: OpenedText["encoding"];
} {
  const decoded = decodeTextBytes(bytes);
  const rawEnc: string = decoded.encoding;
  const encoding: OpenedText["encoding"] =
    rawEnc === "gb18030"
      ? "gbk"
      : rawEnc === "utf-16le" || rawEnc === "utf-16be" || rawEnc === "big5"
        ? rawEnc
        : "utf-8";
  return {
    content: decoded.text,
    encoding,
  };
}
