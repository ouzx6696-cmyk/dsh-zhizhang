import { AppError } from "@zhizhang/core/errors";

/**
 * RFC-4180 CSV 解析/序列化与表格公式注入转义工具（供头条台账使用）。
 */

const FORMULA_RE = /^\s*[=+\-@\t\r\n]/;
const ESCAPED_RE = /^'+\s*[=+\-@\t\r\n]/;
const NUMBER_RE = /^[+-]?\d+(\.\d+)?%?$/;

export function escapeCsvFormula(value: string): string {
  if ((FORMULA_RE.test(value) || ESCAPED_RE.test(value)) && !NUMBER_RE.test(value.trim())) {
    return `'${value}`;
  }
  return value;
}

export function unescapeCsvFormula(value: string): string {
  if (ESCAPED_RE.test(value)) return value.slice(1);
  return value;
}

export function parseCsvRows(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let quoteClosed = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
          quoteClosed = true;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (quoteClosed) {
      if (ch === ",") {
        row.push(cell);
        cell = "";
        quoteClosed = false;
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i += 1;
        row.push(cell);
        rows.push(row);
        row = [];
        cell = "";
        quoteClosed = false;
      } else {
        throw new AppError("input.invalid", "CSV 闭合引号后存在非法字符");
      }
      continue;
    }
    if (ch === '"') {
      if (cell.length > 0) {
        throw new AppError("input.invalid", "CSV 未加引号的单元格中不允许出现双引号");
      }
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (inQuotes) {
    throw new AppError("input.invalid", "CSV 内容存在未闭合的双引号");
  }
  if (cell.length > 0 || row.length > 0 || quoteClosed) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function formatCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}
