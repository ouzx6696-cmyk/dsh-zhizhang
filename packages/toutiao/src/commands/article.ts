import { systemClock } from "@zhizhang/core/clock";
import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import {
  assertRevisionMatch,
  atomicWrite,
  contentRevision,
  isEnoent,
  readJson,
  readTextIfExists,
  resolveResourcePath,
  sha256,
} from "@zhizhang/core/fs";
import { commitIntent } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { lit, num, obj, opt, str } from "@zhizhang/core/schema";
import { assertArticleTransition, ARTICLE_STATUSES, type ArticleStatus } from "../domain/status.js";
import { createRulesBridge, type LedgerMutateResult } from "../rules/bridge.js";
import { localTodayYmd } from "../rules/constants.js";
import {
  ArticleMetaSchema,
  createArticle,
  readLatestDraftFile,
  registerSource,
  transitionArticleStatus,
  writeDeliverySheet,
  type ArticleMeta,
} from "../storage/articles.js";
import type { ArticleRowView } from "../view/rows.js";

export const CreateArticleReq = obj({
  root: str({ min: 1 }),
  id: opt(str({ min: 1 })),
  genre: str({ min: 1 }),
  driver: str({ min: 1 }),
});

export const TransitionArticleReq = obj({
  articleDir: str({ min: 1 }),
  to: lit(...ARTICLE_STATUSES),
});

export const DeliverArticleReq = obj({
  articleDir: str({ min: 1 }),
  title: str({ min: 1 }),
  body: str({ min: 1 }),
  expectedRevision: opt(str()),
  ledgerPath: opt(str({ min: 1 })),
  cardPath: opt(str({ min: 1 })),
  date: opt(str()),
});

export const RegisterSourceReq = obj({
  articleDir: str({ min: 1 }),
  sourceId: str({ min: 1 }),
  kind: lit("paste", "file", "classic"),
  content: str({ min: 1 }),
});

export async function createArticleCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ articleDir: string; meta: ArticleMeta }> {
  const input = CreateArticleReq(rawInput);
  const id = input.id ?? `tt-${systemClock.now()}`;
  const articleDir = resolveResourcePath(input.root, id);
  const existingMeta = await fs.stat(path.join(articleDir, "meta.json")).then(
    () => true,
    (err) => {
      if (isEnoent(err)) return false;
      throw err;
    },
  );
  if (existingMeta) {
    throw new AppError("storage.conflict", `文章已存在：${id}`, { id });
  }
  const bridge = createRulesBridge();
  const limits = await bridge.limits();
  if (!limits.genres.includes(input.genre)) {
    throw new AppError("input.invalid", `不支持的体裁：${input.genre}`, {
      genre: input.genre,
      supported: limits.genres,
    });
  }
  if (!limits.drivers.includes(input.driver)) {
    throw new AppError("input.invalid", `不支持的主驱动：${input.driver}`, {
      driver: input.driver,
      supported: limits.drivers,
    });
  }
  const meta = await createArticle(
    articleDir,
    {
      id,
      genre: input.genre,
      driver: input.driver,
      rulesVersion: limits.rules_version,
      nowIso: systemClock.iso(),
    },
    lock,
  );
  return { articleDir, meta };
}

export async function transitionArticleCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ status: ArticleStatus; meta: ArticleMeta }> {
  const input = TransitionArticleReq(rawInput);
  if (input.to === "已交稿") {
    throw new AppError("gate.denied", "请通过「生成交稿单」执行交稿，禁止直接流转到已交稿", {
      to: input.to,
    });
  }
  return lock.write({ kind: "article", path: input.articleDir }, async () => {
    let acceptedRevision: string | null | undefined;
    if (input.to === "已验收") {
      const latest = await readLatestDraftFile(input.articleDir);
      acceptedRevision = latest ? contentRevision(latest.text) : undefined;
    } else {
      acceptedRevision = null;
    }
    const meta = await transitionArticleStatus(
      input.articleDir,
      input.to,
      systemClock.iso(),
      lock,
      { acceptedRevision },
    );
    return { status: meta.status, meta };
  });
}

export async function deliverArticleCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ deliveryPath: string; status: ArticleStatus; ledger?: LedgerMutateResult }> {
  const input = DeliverArticleReq(rawInput);
  return lock.write({ kind: "article", path: input.articleDir }, async () => {
    const nowIso = systemClock.iso();
    const meta = await readJson(path.join(input.articleDir, "meta.json"), ArticleMetaSchema);
    if (!meta) throw new AppError("input.not_found", "未找到文章");
    if (meta.status === "已交稿") {
      return { deliveryPath: path.join(input.articleDir, "交稿单.md"), status: meta.status };
    }
    assertArticleTransition(meta.status, "已交稿");
    const latest = await readLatestDraftFile(input.articleDir);
    const latestRev = latest ? contentRevision(latest.text) : "";
    assertRevisionMatch(input.expectedRevision, latestRev, "草稿版本已变更，请刷新后再交稿", {
      allowEmptyExpected: true,
    });
    if (meta.acceptedRevision && latestRev && meta.acceptedRevision !== latestRev) {
      throw new AppError("storage.conflict", "草稿在验收后已发生变更，请重新验收后再交稿", {
        acceptedRevision: meta.acceptedRevision,
        actualRevision: latestRev,
      });
    }
    if (latest) {
      const heading = /^# .+\r?\n(?:\r?\n)?/.exec(latest.text);
      const latestBody = (heading ? latest.text.slice(heading[0].length) : latest.text).trim();
      if (latestBody && latestBody !== input.body.trim()) {
        throw new AppError("storage.conflict", "交稿正文与最新已验收草稿不一致，请先保存并验收", {
          expectedBodyHash: contentRevision(latestBody),
          actualBodyHash: contentRevision(input.body.trim()),
        });
      }
    }
    const cardPath = input.cardPath ?? path.join(input.articleDir, "card.json");
    const cardExists = await fs.access(cardPath).then(
      () => true,
      () => false,
    );
    if (!cardExists && (input.ledgerPath || input.cardPath)) {
      throw new AppError("input.not_found", `未找到立项卡文件：${cardPath}`, { cardPath });
    }
    const bridge = createRulesBridge({ lock });
    if (cardExists) {
      const cardCheck = await bridge.checkCard(cardPath);
      if (!cardCheck.ok) {
        throw new AppError("input.invalid", cardCheck.errors.join("；") || "立项卡预检未通过", {
          cardPath,
        });
      }
    }
    let ledger: LedgerMutateResult | undefined;
    if (cardExists) {
      const ledgerPath =
        input.ledgerPath ?? path.join(path.dirname(input.articleDir), "ledger.csv");
      ledger = await bridge.ledgerAdd({
        card: cardPath,
        ledger: ledgerPath,
        articleId: meta.id,
        status: "已交稿",
        date: input.date ?? localTodayYmd(),
      });
      if (ledger.ok && ledger.existing && ledger.row?.["状态"] !== "已交稿") {
        ledger = await bridge.ledgerStatus({
          title: ledger.row?.["主标题"] ?? input.title,
          to: "已交稿",
          ledger: ledgerPath,
          articleId: meta.id,
        });
      }
      if (!ledger.ok) {
        throw new AppError("input.invalid", ledger.message || "交稿联动台账追加失败", {
          code: ledger.code,
        });
      }
    }
    const deliveryPath = await writeDeliverySheet(
      input.articleDir,
      input.title,
      input.body,
      nowIso,
      lock,
      latestRev || undefined,
    );
    return { deliveryPath, status: "已交稿", ...(ledger ? { ledger } : {}) };
  });
}

export async function registerSourceCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ sourceId: string }> {
  const input = RegisterSourceReq(rawInput);
  await registerSource(
    input.articleDir,
    input.sourceId,
    input.kind,
    input.content,
    systemClock.iso(),
    lock,
  );
  return { sourceId: input.sourceId };
}

const CardTitlePreviewSchema = obj({ 主标题: opt(str()) }, { strict: false });
const QaScorePreviewSchema = obj({ overall: opt(num()) }, { strict: false });

export async function readArticleRowCommand(
  articleDir: string,
): Promise<ArticleRowView | undefined> {
  const meta = await readJson(path.join(articleDir, "meta.json"), ArticleMetaSchema).catch(
    () => undefined,
  );
  if (!meta) return undefined;
  const [card, qa] = await Promise.all([
    meta.chosenTitle
      ? Promise.resolve(undefined)
      : readJson(path.join(articleDir, "card.json"), CardTitlePreviewSchema).catch(() => undefined),
    readJson(path.join(articleDir, "qa-report.json"), QaScorePreviewSchema).catch(() => undefined),
  ]);
  const title = meta.chosenTitle ?? (card?.主标题?.trim() || meta.id);
  const updatedAt = meta.history.at(-1)?.at ?? "";
  return {
    id: meta.id,
    title,
    genre: meta.genre,
    driver: meta.driver,
    status: meta.status,
    ...(typeof qa?.overall === "number" ? { qaScore: qa.overall } : {}),
    updatedAt,
  };
}

export async function listArticleRowsCommand(root: string): Promise<{ rows: ArticleRowView[] }> {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const results = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => readArticleRowCommand(path.join(root, entry.name))),
  );
  const rows = results.filter((row): row is ArticleRowView => row !== undefined);
  rows.sort(
    (a, b) =>
      ARTICLE_STATUSES.indexOf(a.status) - ARTICLE_STATUSES.indexOf(b.status) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
  return { rows };
}

export async function readDraftCommand(
  articleDir: string,
): Promise<{ file: string; title: string; body: string; revision: string }> {
  const latest = await readLatestDraftFile(articleDir);
  if (!latest) return { file: "", title: "", body: "", revision: "" };
  const heading = /^# (.+)\r?\n(?:\r?\n)?/.exec(latest.text);
  return {
    file: latest.file,
    title: heading ? heading[1].trim() : "",
    body: (heading ? latest.text.slice(heading[0].length) : latest.text).trimEnd(),
    revision: contentRevision(latest.text),
  };
}

export const SaveDraftReq = obj({
  articleDir: str({ min: 1 }),
  title: opt(str({ max: 200 })),
  body: str({ min: 1, max: 400_000 }),
  revision: opt(str()),
});

export async function saveDraftCommand(
  rawInput: unknown,
  lock: LockService = defaultLockService,
): Promise<{ draftPath: string; revision: string; chars: number }> {
  const input = SaveDraftReq(rawInput);
  return lock.write({ kind: "article", path: input.articleDir }, async () => {
    const metaFile = path.join(input.articleDir, "meta.json");
    const meta = await readJson(metaFile, ArticleMetaSchema).catch(() => undefined);
    if (meta?.status === "已交稿") {
      throw new AppError("gate.denied", "文章已交稿，禁止直接修改交稿前草稿", {
        status: meta.status,
      });
    }
    const latest = await readLatestDraftFile(input.articleDir);
    const latestRevision = latest ? contentRevision(latest.text) : "";
    assertRevisionMatch(input.revision, latestRevision, "草稿已有更新的版本，请刷新后再保存", {
      allowEmptyExpected: true,
    });
    const text = `${input.title?.trim() ? `# ${input.title.trim()}\n\n` : ""}${input.body.trim()}\n`;
    const nextRevision = contentRevision(text);
    const existing = (
      await fs.readdir(path.join(input.articleDir, "drafts")).catch(() => [])
    ).filter((n) => /^rev-\d{3,}\.md$/.test(n));
    const next = existing.reduce((max, n) => Math.max(max, Number.parseInt(n.slice(4), 10)), 0) + 1;
    const draftPath = path.join(
      input.articleDir,
      "drafts",
      `rev-${String(next).padStart(3, "0")}.md`,
    );
    if (meta && meta.status === "已验收" && nextRevision !== latestRevision) {
      const rolledBack: ArticleMeta = {
        ...meta,
        status: "初稿待改",
        acceptedRevision: undefined,
        history: [...meta.history, { to: "初稿待改", at: systemClock.iso() }],
      };
      const prevDraft = await readTextIfExists(draftPath);
      const prevMeta = (await readTextIfExists(metaFile)) ?? "";
      await commitIntent(
        path.join(input.articleDir, ".journal"),
        {
          format: FORMAT_VERSION,
          id: `draft-${next}`,
          writes: [
            {
              path: draftPath,
              beforeHash: prevDraft === undefined ? null : sha256(prevDraft),
              after: text,
            },
            {
              path: metaFile,
              beforeHash: sha256(prevMeta),
              after: JSON.stringify(rolledBack, null, 2),
            },
          ],
          meta: { operation: "saveDraftRollback" },
        },
        lock,
        { kind: "article", path: input.articleDir },
      );
    } else {
      await atomicWrite(draftPath, text);
    }
    return {
      draftPath,
      revision: nextRevision,
      chars: text.replace(/\s+/g, "").length,
    };
  });
}
