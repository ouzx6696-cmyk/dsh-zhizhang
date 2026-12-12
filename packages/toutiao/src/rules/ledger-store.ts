/**
 * 头条发稿台账（log.csv / ledger.csv）纯 TypeScript 读写与回流合并实现。
 * 兼容 UTF-8 BOM、RFC-4180 CSV 转义、公式注入防护、原子写与跨调用写锁。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, isEnoent } from "@zhizhang/core/fs";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { isRecord } from "@zhizhang/core/schema";
import {
  GENRE_MODE,
  LEDGER_FIELDS,
  LEDGER_METRIC_FIELDS,
  LEDGER_STATUSES,
  LINES,
  METRIC_SNAPSHOT_FIELDS,
  RULES_VERSION,
  lineOf,
  localTodayYmd,
} from "./constants.js";
import { escapeCsvFormula, formatCsvCell, parseCsvRows, unescapeCsvFormula } from "./csv.js";

const ledgerLock = defaultLockService;
const LEDGER_STATUS_SET = new Set<string>(LEDGER_STATUSES);

function failLedger(code: string, message: string) {
  return { ok: false, rules_version: RULES_VERSION, code, message };
}

function isStrictYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map((n) => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

async function readLedgerWithHeader(
  filePath: string,
): Promise<{ header: string[]; rows: Array<Record<string, string>> }> {
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(filePath);
  } catch (err) {
    if (isEnoent(err)) return { header: [], rows: [] };
    throw err;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new AppError("input.invalid", `台账 ${filePath} 不是 UTF-8 编码，请用 UTF-8 另存后重试`, {
      filePath,
    });
  }
  const grid = parseCsvRows(text).filter((r) => r.some((cell) => cell.length > 0));
  if (grid.length === 0) return { header: [], rows: [] };
  const header = grid[0].map((col) => unescapeCsvFormula(col));
  if (header.some((col) => !col) || new Set(header).size !== header.length) {
    throw new AppError("input.invalid", "台账表头存在空列名或重复列名");
  }
  const out: Array<Record<string, string>> = [];
  for (let i = 1; i < grid.length; i += 1) {
    const raw = grid[i];
    if (raw.length !== header.length) {
      throw new AppError(
        "input.invalid",
        `台账第 ${i + 1} 行列数（${raw.length}）与表头（${header.length}）不一致`,
      );
    }
    const record: Record<string, string> = {};
    for (let j = 0; j < header.length; j += 1) record[header[j]] = unescapeCsvFormula(raw[j] ?? "");
    out.push(record);
  }
  return { header, rows: out };
}

export async function readLedgerFile(filePath: string): Promise<Array<Record<string, string>>> {
  const { rows } = await readLedgerWithHeader(filePath);
  return rows;
}

async function writeLedgerFile(
  filePath: string,
  rows: Array<Record<string, string>>,
  existingHeader: readonly string[] = [],
  commit?: (text: string) => Promise<void>,
): Promise<void> {
  const fields: string[] = [...LEDGER_FIELDS, ...LEDGER_METRIC_FIELDS];
  if (rows.some((r) => Boolean(r["文章ID"])) || existingHeader.includes("文章ID")) {
    fields.push("文章ID");
  }
  const seen = new Set(fields);
  for (const col of [...existingHeader, ...rows.flatMap((r) => Object.keys(r))]) {
    if (col && !seen.has(col)) {
      seen.add(col);
      fields.push(col);
    }
  }
  const lines: string[] = [fields.map((col) => formatCsvCell(escapeCsvFormula(col))).join(",")];
  for (const raw of rows) {
    const row = { ...raw };
    if (!row["内容线"]) row["内容线"] = lineOf(row);
    const cells = fields.map((field) => formatCsvCell(escapeCsvFormula(row[field] ?? "")));
    lines.push(cells.join(","));
  }
  const text = `\uFEFF${lines.join("\r\n")}\r\n`;
  if (commit) await commit(text);
  else await atomicWrite(filePath, text);
}

async function withLedgerLock<T>(
  ledgerPath: string,
  fn: () => Promise<T>,
  lock: LockService = ledgerLock,
): Promise<T> {
  const abs = path.resolve(ledgerPath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  return lock.write({ kind: "ledger", path: abs }, fn);
}

function strVal(value: unknown): string {
  return typeof value === "string"
    ? value
    : value === undefined || value === null
      ? ""
      : String(value);
}

function rowFromCard(
  card: Record<string, unknown>,
  date: string,
  status: string,
): Record<string, string> {
  const ln = lineOf(card);
  const anchor = isRecord(card["锚点人物"]) ? card["锚点人物"] : {};
  return {
    日期: date,
    内容线: ln,
    体裁: strVal(card["体裁"]),
    垂类: strVal(card["垂类"]),
    主驱动: strVal(card["主驱动"]) || LINES[ln]?.defaultDriver || "",
    母题: ln === "故事线" ? strVal(card["母题"]) : "",
    母体: strVal(card["母体"]),
    故事: ln === "故事线" ? strVal(card["故事"]) : "",
    改编方式: ln === "故事线" ? strVal(card["改编方式"]) : "",
    开头式: strVal(card["开头式"]),
    结尾式: strVal(card["结尾式"]),
    锚点人名: strVal(anchor["名字"]),
    主标题: strVal(card["主标题"]),
    状态: status,
  };
}

export async function runLedgerShow(args: { ledger: string; last?: number }): Promise<{
  ok: boolean;
  rules_version: string;
  rows: Array<Record<string, string>>;
  total: number;
}> {
  const rows = await readLedgerFile(args.ledger);
  const last = args.last ?? 10;
  const sliced = last > 0 ? rows.slice(-last) : rows;
  const out = sliced.map((r) => ({ ...r, 内容线: r["内容线"] || lineOf(r) }));
  return { ok: true, rules_version: RULES_VERSION, rows: out, total: rows.length };
}

export async function runLedgerAdd(args: {
  card: string;
  ledger: string;
  commitDelivery?: (text: string) => Promise<void>;
  articleId?: string;
  status?: string;
  date?: string;
  lock?: LockService;
}): Promise<{
  ok: boolean;
  rules_version: string;
  row?: Record<string, string>;
  existing?: boolean;
  code?: string;
  message?: string;
}> {
  if (args.status !== undefined && !LEDGER_STATUS_SET.has(args.status)) {
    return failLedger(
      "INVALID_INPUT",
      `台账状态“${args.status}”无效，应为 ${LEDGER_STATUSES.join("/")}`,
    );
  }
  return withLedgerLock(
    args.ledger,
    async () => {
      let cardRaw: string;
      try {
        cardRaw = await fs.readFile(args.card, "utf8");
      } catch (err) {
        if (isEnoent(err)) return failLedger("NOT_FOUND", `未找到立项卡：${args.card}`);
        throw err;
      }
      const parsed: unknown = JSON.parse(cardRaw);
      if (!isRecord(parsed)) return failLedger("INVALID_INPUT", "立项卡须为对象");
      const genre = strVal(parsed["体裁"]);
      if (!Object.hasOwn(GENRE_MODE, genre)) {
        return failLedger("INVALID_INPUT", "立项卡体裁应为 长图文/短图文/微头条");
      }
      const line = strVal(parsed["内容线"]);
      if (line && !Object.hasOwn(LINES, line)) {
        return failLedger("INVALID_INPUT", `立项卡内容线应为 ${Object.keys(LINES).join("/")}`);
      }
      const { header, rows } = await readLedgerWithHeader(args.ledger);
      const date = args.date ?? localTodayYmd();
      if (!isStrictYmd(date)) {
        return failLedger("INVALID_INPUT", `日期须为 YYYY-MM-DD 格式：${date}`);
      }
      const row = rowFromCard(parsed, date, args.status ?? "已验收");
      const identity = args.articleId ?? "";
      const hits = identity ? rows.filter((r) => r["文章ID"] === identity) : [];
      const legacy = rows.filter((r) => !r["文章ID"] && r["主标题"] === row["主标题"]);
      if (hits.length > 1 || (hits.length === 0 && legacy.length > 1)) {
        return failLedger("INVALID_INPUT", "旧台账存在歧义，请核对重复记录");
      }
      if (identity) row["文章ID"] = identity;
      const existing = hits[0] ?? legacy[0];
      if (existing) {
        existing["主标题"] = row["主标题"];
        if (identity) existing["文章ID"] = identity;
        if (args.commitDelivery) Object.assign(existing, row);
        await writeLedgerFile(args.ledger, rows, header, args.commitDelivery);
        return { ok: true, rules_version: RULES_VERSION, row: existing, existing: true };
      }
      rows.push(row);
      await writeLedgerFile(args.ledger, rows, header, args.commitDelivery);
      return { ok: true, rules_version: RULES_VERSION, row };
    },
    args.lock,
  );
}

export async function runLedgerStatus(args: {
  title: string;
  to: string;
  ledger: string;
  articleId?: string;
  lock?: LockService;
}): Promise<{
  ok: boolean;
  rules_version: string;
  row?: Record<string, string>;
  code?: string;
  message?: string;
}> {
  if (!LEDGER_STATUS_SET.has(args.to)) {
    return failLedger(
      "INVALID_INPUT",
      `目标状态“${args.to}”无效，应为 ${LEDGER_STATUSES.join("/")}`,
    );
  }
  return withLedgerLock(
    args.ledger,
    async () => {
      const { header, rows } = await readLedgerWithHeader(args.ledger);
      let hit = args.articleId ? rows.filter((r) => r["文章ID"] === args.articleId) : [];
      if (hit.length === 0) {
        hit = rows.filter((r) => !r["文章ID"] && r["主标题"] === args.title);
      }
      if (hit.length > 1) return failLedger("INVALID_INPUT", "旧台账存在同标题记录，请先核对");
      if (hit.length === 0) return failLedger("NOT_FOUND", `台账里没有“${args.title}”`);
      const target = hit[hit.length - 1];
      target["状态"] = args.to;
      await writeLedgerFile(args.ledger, rows, header);
      return { ok: true, rules_version: RULES_VERSION, row: target };
    },
    args.lock,
  );
}

export async function runMetricsImport(args: {
  articleId: string;
  metricsJson: string;
  ledger: string;
  url?: string;
  lock?: LockService;
}): Promise<{
  ok: boolean;
  rules_version: string;
  row?: Record<string, string>;
  kept?: boolean;
  snapshot_date?: string;
  code?: string;
  message?: string;
}> {
  let entries: unknown;
  try {
    entries = JSON.parse(args.metricsJson);
  } catch (err) {
    return {
      ok: false,
      rules_version: RULES_VERSION,
      code: "INVALID_INPUT",
      message: `metrics JSON 无法解析：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    return {
      ok: false,
      rules_version: RULES_VERSION,
      code: "INVALID_INPUT",
      message: "metrics 须为非空数组",
    };
  }
  const items: Array<Record<string, unknown>> = [];
  for (const item of entries) {
    if (!isRecord(item)) {
      return {
        ok: false,
        rules_version: RULES_VERSION,
        code: "INVALID_INPUT",
        message: "metrics 数组里含非对象项",
      };
    }
    const itemDate = strVal(item["日期"]).trim();
    if (!isStrictYmd(itemDate)) {
      return {
        ok: false,
        rules_version: RULES_VERSION,
        code: "INVALID_INPUT",
        message: `metrics 每行 日期 须为严格 YYYY-MM-DD 格式：${itemDate || "(空)"}`,
      };
    }
    if (!METRIC_SNAPSHOT_FIELDS.some((f) => strVal(item[f]).trim().length > 0)) {
      return {
        ok: false,
        rules_version: RULES_VERSION,
        code: "INVALID_INPUT",
        message: "有一行没有任何指标值",
      };
    }
    items.push({ ...item, 日期: itemDate });
  }

  return withLedgerLock(
    args.ledger,
    async () => {
      const { header, rows } = await readLedgerWithHeader(args.ledger);
      let hits = rows.filter((r) => r["文章ID"] === args.articleId);
      if (hits.length === 0 && args.url) hits = rows.filter((r) => r["链接"] === args.url);
      if (hits.length > 1) {
        return {
          ok: false,
          rules_version: RULES_VERSION,
          code: "INVALID_INPUT",
          message: "台账存在重复记录，请先核对",
        };
      }
      if (hits.length === 0) {
        return {
          ok: false,
          rules_version: RULES_VERSION,
          code: "NOT_FOUND",
          message: `台账里没有文章 ${args.articleId}（先 toutiao_ledger_add 记账）`,
        };
      }
      const row = hits[hits.length - 1];
      let latest = items[0];
      for (const item of items) {
        if (strVal(item["日期"]) > strVal(latest["日期"])) latest = item;
      }
      const latestDate = strVal(latest["日期"]);
      const stored = (row["数据日期"] ?? "").trim();
      if (stored && stored > latestDate) {
        return {
          ok: true,
          rules_version: RULES_VERSION,
          row,
          kept: true,
          snapshot_date: row["数据日期"] ?? "",
        };
      }
      if (args.url) row["链接"] = args.url;
      row["数据日期"] = latestDate;
      for (const field of METRIC_SNAPSHOT_FIELDS) {
        row[field] = strVal(latest[field]).trim();
      }
      await writeLedgerFile(args.ledger, rows, header);
      return {
        ok: true,
        rules_version: RULES_VERSION,
        row,
        kept: false,
        snapshot_date: row["数据日期"] ?? "",
      };
    },
    args.lock,
  );
}
