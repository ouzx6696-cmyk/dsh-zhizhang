import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { isEnoent } from "@zhizhang/core/fs";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { isRecord, type Parser } from "@zhizhang/core/schema";
import {
  BibleHotStateSchema,
  ChaptersFileSchema,
  EntitiesFileSchema,
  KnowledgeFileSchema,
  PendingFileSchema,
  RollupsFileSchema,
  StatesFileSchema,
  StyleContractSchema,
  ThreadsFileSchema,
} from "./schemas.js";
import type { Bible } from "./types.js";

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

export function validateBible(raw: unknown, label = "bible.json"): Bible {
  if (!isRecord(raw)) {
    throw new AppError("storage.format_unsupported", `设定集文件格式无效：${label}`, {
      fileName: label,
    });
  }
  const entities = EntitiesFileSchema(raw.entities ?? [], `${label}.entities`);
  const states = StatesFileSchema(raw.states ?? [], `${label}.states`);
  const threads = ThreadsFileSchema(raw.threads ?? [], `${label}.threads`);
  const knowledge = KnowledgeFileSchema(raw.knowledge ?? [], `${label}.knowledge`);
  const chapters = ChaptersFileSchema(raw.chapters ?? [], `${label}.chapters`);
  const rollups = RollupsFileSchema(raw.rollups ?? [], `${label}.rollups`);
  const hotState =
    raw.hotState === undefined || raw.hotState === null
      ? undefined
      : BibleHotStateSchema(raw.hotState, `${label}.hotState`);
  const style = StyleContractSchema(raw.style ?? EMPTY_BIBLE.style, `${label}.style`);
  const pending = PendingFileSchema(raw.pending ?? [], `${label}.pending`);
  return {
    entities,
    states,
    threads,
    knowledge,
    chapters,
    rollups,
    ...(hotState ? { hotState } : {}),
    style,
    pending,
  };
}

export function serializeBibleDocument(bible: Bible): string {
  const validated = validateBible(bible);
  return JSON.stringify(
    {
      format: FORMAT_VERSION,
      entities: validated.entities,
      states: validated.states,
      threads: validated.threads,
      knowledge: validated.knowledge,
      chapters: validated.chapters,
      rollups: validated.rollups ?? [],
      ...(validated.hotState ? { hotState: validated.hotState } : {}),
      style: validated.style,
      pending: validated.pending,
    },
    null,
    2,
  );
}

export async function readBibleDocument(file: string): Promise<Bible | undefined> {
  const fileName = path.basename(file);
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return validateBible(parsed, fileName);
  } catch (err) {
    if (isEnoent(err)) return undefined;
    if (err instanceof AppError && err.code === "storage.format_unsupported") throw err;
    throw new AppError("storage.format_unsupported", `设定集文件格式无效：${fileName}`, {
      fileName,
    });
  }
}

export async function readLegacyBibleFile<T>(
  file: string,
  parser: Parser<T>,
  fallback: T,
): Promise<{ exists: boolean; value: T }> {
  const fileName = path.basename(file);
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return { exists: true, value: parser(parsed, fileName) };
  } catch (err) {
    if (isEnoent(err)) return { exists: false, value: structuredClone(fallback) };
    throw new AppError("storage.format_unsupported", `设定集文件格式无效：${fileName}`, {
      fileName,
    });
  }
}
