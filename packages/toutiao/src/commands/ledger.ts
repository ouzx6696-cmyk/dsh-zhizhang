import { AppError } from "@zhizhang/core/errors";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { int, obj, opt, str } from "@zhizhang/core/schema";
import {
  createRulesBridge,
  type LedgerMutateResult,
  type LedgerShowResult,
} from "../rules/bridge.js";

export const LedgerShowReq = obj({
  ledgerPath: str({ min: 1 }),
  last: opt(int({ min: 1, max: 200 })),
});

export const LedgerAddReq = obj({
  cardPath: str({ min: 1 }),
  ledgerPath: str({ min: 1 }),
  articleId: opt(str()),
  status: opt(str()),
  date: opt(str()),
});

export const LedgerStatusReq = obj({
  title: str({ min: 1 }),
  to: str({ min: 1 }),
  ledgerPath: str({ min: 1 }),
  articleId: opt(str()),
});

export const MetricsImportReq = obj({
  articleId: str({ min: 1 }),
  metricsJson: str({ min: 1, max: 65_536 }),
  ledgerPath: str({ min: 1 }),
  url: opt(str()),
});

function assertBridgeOk<T extends { ok: boolean; code?: string; message?: string }>(res: T): T {
  if (!res.ok) {
    throw new AppError(
      res.code === "NOT_FOUND" ? "input.not_found" : "input.invalid",
      res.message || "台账操作失败",
      { code: res.code },
    );
  }
  return res;
}

export async function ledgerShowCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<LedgerShowResult> {
  const input = LedgerShowReq(rawInput);
  const bridge = createRulesBridge({ lock });
  const res = await bridge.ledgerShow({ ledger: input.ledgerPath, last: input.last });
  return assertBridgeOk(res);
}

export async function ledgerAddCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<LedgerMutateResult> {
  const input = LedgerAddReq(rawInput);
  const bridge = createRulesBridge({ lock });
  const res = await bridge.ledgerAdd({
    card: input.cardPath,
    ledger: input.ledgerPath,
    articleId: input.articleId,
    status: input.status,
    date: input.date,
  });
  return assertBridgeOk(res);
}

export async function ledgerStatusCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<LedgerMutateResult> {
  const input = LedgerStatusReq(rawInput);
  const bridge = createRulesBridge({ lock });
  const res = await bridge.ledgerStatus({
    title: input.title,
    to: input.to,
    ledger: input.ledgerPath,
    articleId: input.articleId,
  });
  return assertBridgeOk(res);
}

export async function metricsImportCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<LedgerMutateResult> {
  const input = MetricsImportReq(rawInput);
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.metricsJson);
  } catch {
    throw new AppError("input.invalid", "metricsJson 不是合法的 JSON");
  }
  const count = Array.isArray(parsed)
    ? parsed.length
    : typeof parsed === "object" && parsed !== null
      ? Object.keys(parsed).length
      : -1;
  if (count < 0 || count > 100) {
    throw new AppError("input.invalid", "metricsJson 须为 JSON 对象或数组，且条目数不超过 100");
  }
  const bridge = createRulesBridge({ lock });
  const res = await bridge.metricsImport({
    articleId: input.articleId,
    metricsJson: input.metricsJson,
    ledger: input.ledgerPath,
    url: input.url,
  });
  return assertBridgeOk(res);
}
