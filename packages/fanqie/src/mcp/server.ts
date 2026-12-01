/**
 * 番茄长篇本地只读 MCP Server（零外部依赖、JSON-RPC 2.0 over stdio）。
 * 暴露只读检索/阅读/设定集/技法工具与 `zhizhang://work/*` 只读资源；严禁任何写盘或发起流水线操作。
 */
import path from "node:path";
import readline from "node:readline";
import { systemClock } from "@zhizhang/core/clock";
import { createLockService } from "@zhizhang/core/lock";
import type { ProfileRoots } from "@zhizhang/core/methods";
import { isRecord } from "@zhizhang/core/schema";
import type { ToolCtx, ToolDefinition } from "@zhizhang/core/tool";
import { APP_VERSION } from "@zhizhang/core/version";
import { createBibleStore } from "../bible/store.js";
import { listChapters, readChapter } from "../commands/chapter.js";
import { readWorkPlan } from "../commands/plan.js";
import { readWorkMeta } from "../storage/work.js";
import { fanqieAssistantTools } from "../tools/assistant.js";

const HOST_ONLY_TOOLS = new Set(["fanqie_prefill_brief", "fanqie_suggest_patch"]);
const SAFE_CHAPTER_ID = /^[\w-]+$/;

export interface FanqieMcpOptions {
  workPath: string;
  libraryRoot?: string;
  profileRoots?: ProfileRoots;
}

type JsonRpcId = string | number | null;

function readRpcId(msg: Record<string, unknown>): JsonRpcId | undefined {
  const id = msg.id;
  if (id === null || typeof id === "string" || typeof id === "number") return id;
  return undefined;
}

function rpcResult(id: JsonRpcId | undefined, result: unknown): Record<string, unknown> | null {
  if (id === undefined) return null;
  return { jsonrpc: "2.0", id, result };
}

function rpcError(
  id: JsonRpcId | undefined,
  code: number,
  message: string,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  };
}

function toolTextError(message: string): {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
} {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function formatToolPayload(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}

export function createFanqieMcpServer(options: FanqieMcpOptions): {
  tools: ToolDefinition[];
  handleMessage(raw: unknown): Promise<Record<string, unknown> | null>;
} {
  const workPath = path.resolve(options.workPath);
  const lock = createLockService(systemClock);
  const tools = fanqieAssistantTools("assistant", { mode: "fanqie", path: workPath }).filter(
    (t) => t.readonly === true && !HOST_ONLY_TOOLS.has(t.name),
  );
  const toolMap = new Map(tools.map((t) => [t.name, t]));

  const toolCtx = (): ToolCtx => ({
    workspaceRoot: path.dirname(workPath),
    readonly: true,
    ...(options.libraryRoot ? { libraryRoot: options.libraryRoot } : {}),
    ...(options.profileRoots ? { profileRoots: options.profileRoots } : {}),
    lock,
    clock: systemClock,
  });

  async function callTool(params: unknown) {
    if (!isRecord(params) || typeof params.name !== "string" || !params.name.trim()) {
      return {
        ok: false as const,
        code: -32602,
        message: "tools/call requires string params.name",
      };
    }
    const tool = toolMap.get(params.name);
    if (!tool) {
      return {
        ok: true as const,
        value: toolTextError(`Unknown or disallowed read-only tool: ${params.name}`),
      };
    }
    const rawArgs = params.arguments === undefined ? {} : params.arguments;
    try {
      const parsed = tool.params(rawArgs);
      const output = await tool.run(parsed, toolCtx());
      return {
        ok: true as const,
        value: { content: [{ type: "text", text: formatToolPayload(output) }] },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: true as const, value: toolTextError(msg) };
    }
  }

  async function listResources() {
    const chapters = await listChapters(workPath).catch(() => []);
    return {
      resources: [
        {
          uri: "zhizhang://work/meta",
          name: "作品元信息与章节索引",
          mimeType: "application/json",
        },
        {
          uri: "zhizhang://work/plan",
          name: "卷/幕/章三级纲要",
          mimeType: "application/json",
        },
        {
          uri: "zhizhang://work/bible",
          name: "全书设定集（实体/状态/伏笔/知情）",
          mimeType: "application/json",
        },
        ...chapters.map((ch) => ({
          uri: `zhizhang://work/chapters/${ch.id}`,
          name: `第 ${ch.position} 章 · ${ch.title || ch.id}`,
          mimeType: "text/markdown",
        })),
      ],
    };
  }

  async function readResource(params: unknown) {
    if (!isRecord(params) || typeof params.uri !== "string" || !params.uri.trim()) {
      return { ok: false as const, code: -32602, message: "resources/read requires params.uri" };
    }
    const uri = params.uri.trim();
    if (uri === "zhizhang://work/meta") {
      const [meta, chapters] = await Promise.all([readWorkMeta(workPath), listChapters(workPath)]);
      return {
        ok: true as const,
        value: {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify({ meta, chapters }, null, 2),
            },
          ],
        },
      };
    }
    if (uri === "zhizhang://work/plan") {
      const plan = await readWorkPlan(workPath);
      return {
        ok: true as const,
        value: {
          contents: [{ uri, mimeType: "application/json", text: JSON.stringify(plan, null, 2) }],
        },
      };
    }
    if (uri === "zhizhang://work/bible") {
      const bible = await createBibleStore(lock, systemClock).read(workPath);
      return {
        ok: true as const,
        value: {
          contents: [{ uri, mimeType: "application/json", text: JSON.stringify(bible, null, 2) }],
        },
      };
    }
    const prefix = "zhizhang://work/chapters/";
    if (uri.startsWith(prefix)) {
      const chapterId = uri.slice(prefix.length);
      if (!SAFE_CHAPTER_ID.test(chapterId)) {
        return {
          ok: false as const,
          code: -32602,
          message: `Invalid chapter resource URI: ${uri}`,
        };
      }
      const doc = await readChapter(workPath, chapterId);
      const heading = doc.meta.title ? `# ${doc.meta.title}\n\n` : "";
      return {
        ok: true as const,
        value: { contents: [{ uri, mimeType: "text/markdown", text: `${heading}${doc.body}` }] },
      };
    }
    return { ok: false as const, code: -32002, message: `Resource not found: ${uri}` };
  }

  async function handleMessage(raw: unknown): Promise<Record<string, unknown> | null> {
    if (!isRecord(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string") {
      return rpcError(null, -32600, "Invalid JSON-RPC 2.0 request");
    }
    const id = readRpcId(raw);
    const { method, params } = raw;

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return null;
    }
    if (method === "initialize") {
      return rpcResult(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "zhizhang-fanqie-mcp", version: APP_VERSION },
      });
    }
    if (method === "ping") {
      return rpcResult(id, {});
    }
    if (method === "tools/list") {
      return rpcResult(id, {
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.jsonSchema,
        })),
      });
    }
    if (method === "tools/call") {
      const res = await callTool(params);
      return res.ok ? rpcResult(id, res.value) : rpcError(id, res.code, res.message);
    }
    if (method === "resources/list") {
      try {
        return rpcResult(id, await listResources());
      } catch (err) {
        return rpcError(id, -32603, err instanceof Error ? err.message : String(err));
      }
    }
    if (method === "resources/read") {
      try {
        const res = await readResource(params);
        return res.ok ? rpcResult(id, res.value) : rpcError(id, res.code, res.message);
      } catch (err) {
        return rpcError(id, -32002, err instanceof Error ? err.message : String(err));
      }
    }
    return rpcError(id, -32601, `Method not found: ${method}`);
  }

  return { tools, handleMessage };
}

export async function runFanqieMcpStdio(options: FanqieMcpOptions): Promise<void> {
  const server = createFanqieMcpServer(options);
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const writeLine = (payload: Record<string, unknown>) => {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  };

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeLine(rpcError(null, -32700, "Parse error"));
      continue;
    }
    try {
      const response = await server.handleMessage(parsed);
      if (response) writeLine(response);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[zhizhang-mcp] ${msg}\n`);
      writeLine(rpcError(null, -32603, msg));
    }
  }
}
