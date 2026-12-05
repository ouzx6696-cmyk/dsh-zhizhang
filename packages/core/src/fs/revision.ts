import { AppError } from "../errors/app-error.js";
import { sha256 } from "./hash.js";

/** 基于正文内容哈希生成乐观锁版本号（支持自定义前缀与截断长度）。 */
export function contentRevision(
  content: string,
  opts?: { prefix?: string; length?: number },
): string {
  const prefix = opts?.prefix ?? "";
  const length = opts?.length ?? 12;
  return `${prefix}${sha256(content).slice(0, length)}`;
}

/**
 * 校验客户端传入的期望版本与磁盘最新版本是否一致，不一致则抛 storage.conflict。
 * - 默认：expected 为 undefined 时跳过检查；若传空串且 allowEmptyExpected=false 也跳过（兼容旧调用）
 * - allowEmptyExpected=true 时，空串 "" 会严格参与比较（用于首次创建/覆盖校验）
 */
export function assertRevisionMatch(
  expected: string | undefined,
  actual: string,
  message: string,
  opts?: {
    allowEmptyExpected?: boolean;
    requireExpected?: boolean;
    details?: Record<string, unknown>;
  },
): void {
  if (opts?.requireExpected) {
    if (expected === undefined || (!opts.allowEmptyExpected && expected.trim() === "")) {
      throw new AppError("input.invalid", `${message}（缺少版本基线）`, {
        expected,
        actual,
        ...opts.details,
      });
    }
  } else {
    if (expected === undefined) return;
    if (!opts?.allowEmptyExpected && expected === "") return;
  }
  if (expected !== actual) {
    throw new AppError("storage.conflict", message, {
      expected,
      actual,
      ...opts?.details,
    });
  }
}
