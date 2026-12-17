/**
 * ConfigService + 密钥：settings.json（非机密）与 secrets.bin（系统密钥库加密的 API Key）。
 * 不依赖 electron：密钥加解密由组合根注入（safeStorage），测试可注入假实现。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { AppError, classify, isAppError } from "@zhizhang/core/errors";
import { atomicWrite, isEnoent, readTextIfExists } from "@zhizhang/core/fs";
import { createSerialRunner } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import {
  DEFAULT_SETTINGS,
  mergeSettingsPatch,
  parseSettings,
  type AppSettings,
  type ModelConnection,
  type ModelsInput,
  type PublicSettings,
  type SettingsPatch,
} from "../../shared/settings.js";
import type { SettingsIssue } from "../../shared/views.js";

export interface SecretCipher {
  available(): boolean;
  encrypt(text: string): string;
  decrypt(text: string): string;
}

export interface ConfigService {
  settings(): AppSettings;
  issue(): SettingsIssue | undefined;
  publicSettings(): PublicSettings;
  apiKey(connectionId: string): string;
  connection(connectionId: string): ModelConnection;
  savePatch(patch: SettingsPatch): Promise<PublicSettings>;
  saveModels(input: ModelsInput): Promise<PublicSettings>;
  setWorkspaceRoot(root: string): Promise<void>;
  pruneModelPolicies(): Promise<number>;
  reset(): Promise<PublicSettings>;
  onChange(listener: (settings: AppSettings) => void): () => void;
}

function issueOf(err: unknown): SettingsIssue {
  const appErr = classify(err);
  const dataPath = appErr.data?.path;
  return {
    code: appErr.code,
    message: appErr.message,
    ...(typeof dataPath === "string" ? { path: dataPath } : {}),
  };
}

export async function createConfigService(opts: {
  stateRoot: string;
  cipher: SecretCipher;
}): Promise<ConfigService> {
  const settingsFile = path.join(opts.stateRoot, "settings.json");
  const secretsFile = path.join(opts.stateRoot, "secrets.bin");
  const listeners = new Set<(settings: AppSettings) => void>();
  const serial = createSerialRunner();
  let current: AppSettings = DEFAULT_SETTINGS;
  let issue: SettingsIssue | undefined;
  let secretsIssue: SettingsIssue | undefined;
  const keys = new Map<string, string>();

  const [raw, secretsRaw] = await Promise.all([
    readTextIfExists(settingsFile),
    readTextIfExists(secretsFile),
  ]);
  if (raw !== undefined) {
    try {
      current = parseSettings(JSON.parse(raw));
    } catch (err) {
      issue =
        err instanceof SyntaxError
          ? {
              code: "input.invalid",
              message: `settings.json 不是合法 JSON：${err.message}`,
              path: "$settings",
            }
          : issueOf(err);
    }
  }

  if (opts.cipher.available()) {
    if (secretsRaw !== undefined) {
      try {
        const data: unknown = JSON.parse(secretsRaw);
        if (
          typeof data !== "object" ||
          data === null ||
          !("format" in data) ||
          data.format !== FORMAT_VERSION
        ) {
          throw new AppError("storage.format_unsupported", "secrets.bin 格式不受支持");
        }
        const stored =
          "keys" in data && typeof data.keys === "object" && data.keys !== null ? data.keys : {};
        const stagedKeys = new Map<string, string>();
        for (const [id, value] of Object.entries(stored)) {
          if (typeof value === "string") stagedKeys.set(id, opts.cipher.decrypt(value));
        }
        for (const [id, value] of stagedKeys) keys.set(id, value);
      } catch (err) {
        secretsIssue = isAppError(err)
          ? issueOf(err)
          : {
              code: "storage.format_unsupported",
              message: "密钥文件无法解密，需要重新填写 API Key",
            };
      }
    }
  } else if (secretsRaw !== undefined) {
    secretsIssue = {
      code: "storage.locked",
      message: "系统加密暂不可用，已保存的密钥文件未加载",
    };
  }

  function serializeEncryptedSecrets(source: ReadonlyMap<string, string>): string | undefined {
    if (!opts.cipher.available()) return undefined;
    const out: Record<string, string> = {};
    for (const [id, key] of source) out[id] = opts.cipher.encrypt(key);
    return JSON.stringify({ format: FORMAT_VERSION, keys: out }, null, 2);
  }

  async function writeSettingsDisk(next: AppSettings): Promise<void> {
    await atomicWrite(settingsFile, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  }

  async function persistSettings(next: AppSettings): Promise<void> {
    await writeSettingsDisk(next);
    current = next;
    for (const listener of listeners) listener(next);
  }

  async function writeSecretsDisk(payload: string | undefined): Promise<void> {
    if (payload === undefined) return;
    await atomicWrite(secretsFile, payload, { mode: 0o600 });
  }

  function assertEditable(): void {
    if (issue) {
      throw new AppError("input.invalid", "设置文件有误，请先重置设置再修改", {
        ...(issue.path ? { path: issue.path } : {}),
      });
    }
  }

  function publicSettings(): PublicSettings {
    return {
      ...current,
      models: {
        roles: current.models.roles,
        connections: current.models.connections.map((c) => ({
          ...c,
          configured: c.keyless || Boolean(keys.get(c.id)),
        })),
      },
      secretsPersisted: opts.cipher.available(),
    };
  }

  return {
    settings: () => current,
    issue: () => issue ?? secretsIssue,
    publicSettings,
    apiKey: (id) => keys.get(id) ?? "",
    connection(id) {
      const hit = current.models.connections.find((c) => c.id === id);
      if (!hit) throw new AppError("input.not_found", `未找到模型连接：${id}`, { connection: id });
      return hit;
    },
    async savePatch(patch) {
      return serial("config", async () => {
        assertEditable();
        await persistSettings(parseSettings(mergeSettingsPatch(current, patch)));
        return publicSettings();
      });
    },
    async saveModels(input) {
      return serial("config", async () => {
        assertEditable();
        const connections = input.connections.map(({ apiKey: _apiKey, ...rest }) => rest);
        const next = parseSettings({ ...current, models: { connections, roles: input.roles } });
        for (const [role, binding] of Object.entries(input.roles)) {
          if (binding && !connections.some((c) => c.id === binding.connection)) {
            const keyPath = `$models.roles.${role}.connection`;
            throw new AppError("input.invalid", `${keyPath}: 未知连接 ${binding.connection}`, {
              path: keyPath,
            });
          }
        }
        const nextKeys = new Map(keys);
        for (const conn of input.connections) {
          if (conn.apiKey === undefined) {
            const prev = current.models.connections.find((c) => c.id === conn.id);
            if (prev) {
              let sameOrigin: boolean;
              try {
                sameOrigin = new URL(conn.baseUrl).origin === new URL(prev.baseUrl).origin;
              } catch {
                sameOrigin = false;
              }
              if (!sameOrigin || conn.provider !== prev.provider) {
                nextKeys.delete(conn.id);
              }
            }
            continue;
          }
          const trimmedKey = conn.apiKey.trim();
          if (trimmedKey === "") nextKeys.delete(conn.id);
          else nextKeys.set(conn.id, trimmedKey);
        }
        for (const id of [...nextKeys.keys()]) {
          if (!connections.some((c) => c.id === id)) nextKeys.delete(id);
        }
        // 先在内存预加密，快照旧 secrets.bin，写盘失败时回滚 secrets.bin 且绝不污染内存态
        const encryptedPayload = serializeEncryptedSecrets(nextKeys);
        const prevSecretsRaw =
          encryptedPayload !== undefined || nextKeys.size === 0
            ? await readTextIfExists(secretsFile)
            : undefined;
        let clearedSecretsOnDisk = false;
        if (encryptedPayload !== undefined) {
          await writeSecretsDisk(encryptedPayload);
        } else if (nextKeys.size === 0 && prevSecretsRaw !== undefined) {
          // 加密不可用但用户已清空全部密钥，需移除磁盘遗留 secrets.bin 防旧密钥复活
          await fs.rm(secretsFile, { force: true });
          clearedSecretsOnDisk = true;
        }
        try {
          await writeSettingsDisk(next);
        } catch (err) {
          if (encryptedPayload !== undefined || clearedSecretsOnDisk) {
            if (prevSecretsRaw !== undefined) {
              await atomicWrite(secretsFile, prevSecretsRaw, { mode: 0o600 }).catch(
                () => undefined,
              );
            } else {
              await fs.rm(secretsFile, { force: true }).catch(() => undefined);
            }
          }
          throw err;
        }
        if (encryptedPayload !== undefined || clearedSecretsOnDisk) {
          secretsIssue = undefined;
        }
        keys.clear();
        for (const [id, value] of nextKeys) keys.set(id, value);
        current = next;
        for (const listener of listeners) listener(next);
        return publicSettings();
      });
    },
    async setWorkspaceRoot(root) {
      await serial("config", async () => {
        assertEditable();
        await persistSettings({ ...current, workspaceRoot: root });
      });
    },
    async pruneModelPolicies() {
      return serial("config", async () => {
        if (issue) return 0;
        const policies = current.engine.modelPolicies;
        if (!policies?.length) return 0;
        const kept = [];
        for (const item of policies) {
          const keep = await fs.stat(item.path).then(
            () => true,
            (err) => !isEnoent(err),
          );
          if (keep) kept.push(item);
        }
        const removed = policies.length - kept.length;
        if (removed === 0) return 0;
        const nextEngine =
          kept.length > 0
            ? { ...current.engine, modelPolicies: kept }
            : (() => {
                const { modelPolicies: _removed, ...rest } = current.engine;
                return rest;
              })();
        await persistSettings({ ...current, engine: nextEngine });
        return removed;
      });
    },
    async reset() {
      return serial("config", async () => {
        issue = undefined;
        secretsIssue = undefined;
        keys.clear();
        const emptySecrets = serializeEncryptedSecrets(keys);
        if (emptySecrets !== undefined) {
          await writeSecretsDisk(emptySecrets);
        } else {
          // 加密不可用期间重置，必须清理磁盘遗留 secrets.bin 防止恢复后旧密钥复活
          await fs.rm(secretsFile, { force: true }).catch(() => undefined);
        }
        await persistSettings({ ...DEFAULT_SETTINGS, workspaceRoot: current.workspaceRoot });
        return publicSettings();
      });
    },
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
