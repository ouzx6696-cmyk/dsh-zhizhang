/**
 * 头条立项卡基础类型解析与文件加载。
 */
import fs from "node:fs/promises";
import { isRecord } from "@zhizhang/core/schema";

export class QAInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QAInputError";
  }
}

export function asStr(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asList(value: unknown): unknown[] {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

const CARD_STRING_FIELDS = [
  "内容线",
  "体裁",
  "主驱动",
  "主问题",
  "主标题",
  "垂类",
  "人群",
  "故事",
  "母题",
  "母体",
  "改编方式",
  "主数字",
  "主数字出处",
] as const;

export function validateCardTypes(card: unknown): Record<string, unknown> {
  if (!isRecord(card)) throw new QAInputError("立项卡须为对象");
  for (const key of CARD_STRING_FIELDS) {
    if (key in card && typeof card[key] !== "string") {
      throw new QAInputError(`立项卡 ${key} 须为文本`);
    }
  }
  for (const [key, fields] of [
    ["延伸", ["起始小标题", "接的问题", "接法"]],
    ["锚点人物", ["名字"]],
  ] as const) {
    if (!(key in card)) continue;
    const val = card[key];
    if (!isRecord(val)) throw new QAInputError(`立项卡 ${key} 须为对象`);
    for (const field of fields) {
      if (field in val && typeof val[field] !== "string") {
        throw new QAInputError(`立项卡 ${key}.${field} 须为文本`);
      }
    }
  }
  if ("蓝图" in card) {
    const bp = card["蓝图"];
    if (
      !Array.isArray(bp) ||
      bp.some((row) => !isRecord(row) || ("小标题" in row && typeof row["小标题"] !== "string"))
    ) {
      throw new QAInputError("立项卡 蓝图须为对象数组，小标题须为文本");
    }
  }
  return card;
}

export async function loadCardFile(cardPath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await fs.readFile(cardPath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    return validateCardTypes(parsed);
  } catch (err) {
    if (err instanceof QAInputError) throw err;
    throw new QAInputError(`读不到立项卡：${err instanceof Error ? err.message : String(err)}`);
  }
}
