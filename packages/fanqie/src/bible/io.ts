import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { isEnoent } from "@zhizhang/core/fs";
import type { Parser } from "@zhizhang/core/schema";
import type { Bible } from "./types.js";
import type { BibleDataFile } from "./view.js";

export const EMPTY_BIBLE: Bible = {
  entities: [],
  states: [],
  threads: [],
  knowledge: [],
  chapters: [],
  rollups: [],
  style: { contract: "", rules: [], voiceSamples: [] },
  pending: [],
};

export async function readBibleFile<T>(file: string, parser: Parser<T>, fallback: T): Promise<T> {
  const fileName = path.basename(file);
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return parser(parsed, fileName);
  } catch (err) {
    if (isEnoent(err)) return structuredClone(fallback);
    // 对外异常不泄露本地绝对路径，仅返回文件名
    throw new AppError("storage.format_unsupported", `设定集文件格式无效：${fileName}`, {
      fileName,
    });
  }
}

export function serializeDataFile(bible: Bible, file: BibleDataFile): string {
  if (file === "entities.json") return JSON.stringify(bible.entities, null, 2);
  if (file === "states.json") return JSON.stringify(bible.states, null, 2);
  if (file === "threads.json") return JSON.stringify(bible.threads, null, 2);
  if (file === "knowledge.json") return JSON.stringify(bible.knowledge, null, 2);
  if (file === "rollups.json") return JSON.stringify(bible.rollups ?? [], null, 2);
  if (file === "hot-state.json") return JSON.stringify(bible.hotState ?? null, null, 2);
  if (file === "style.json") return JSON.stringify(bible.style, null, 2);
  return JSON.stringify(bible.chapters, null, 2);
}
