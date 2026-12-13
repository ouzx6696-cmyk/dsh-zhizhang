import { chapterRevision } from "./chapter.js";
import fs from "node:fs/promises";
import path from "node:path";
import { systemClock, type Clock } from "@zhizhang/core/clock";
import { AppError, classify } from "@zhizhang/core/errors";
import { atomicWrite, createResource, isEnoent, resolveInsideAsync } from "@zhizhang/core/fs";
import { commitIntent, makeIntentWrite, type IntentWrite } from "@zhizhang/core/journal";
import { defaultLockService, type LockService } from "@zhizhang/core/lock";
import { FORMAT_VERSION } from "@zhizhang/core/paths";
import { BIBLE_FILE_NAME } from "../bible/cache.js";
import { EMPTY_BIBLE, serializeBibleDocument } from "../bible/io.js";
import {
  countChineseWords,
  serializeChapterMarkdown,
  type ChapterDocument,
} from "../domain/chapter.js";
import { DEFAULT_TARGET_WORDS } from "../domain/draft-rules.js";
import type { WorkMeta } from "../storage/work.js";
import {
  decodeTextBuffer,
  decodeTextBufferWithEncoding,
  extractFilenameOrder,
  extractMarkdownTitleAndBody,
  formatChapterId,
  parseChineseNumber,
  splitLegacyChapters,
  splitLegacyChaptersDetailed,
  type LegacyChapterChunk,
  type LegacyDuplicateDetail,
  type LegacyDuplicateStrategy,
  type LegacyEncoding,
  type LegacyPrefaceMode,
} from "./import-parse.js";

export {
  decodeTextBuffer,
  decodeTextBufferWithEncoding,
  parseChineseNumber,
  splitLegacyChapters,
  splitLegacyChaptersDetailed,
  type LegacyChapterChunk,
  type LegacyDuplicateDetail,
  type LegacyDuplicateStrategy,
  type LegacyEncoding,
  type LegacyPrefaceMode,
};

const MAX_IMPORT_FILE_BYTES = 200 * 1024 * 1024;

export interface ImportLegacyWorkInput {
  worksRoot: string;
  workId: string;
  title: string;
  sourcePath: string;
  sourceBytes?: Uint8Array;
  sourceKind: "single_txt" | "folder";
  allowedRoot?: string;
  grade?: WorkMeta["grade"];
  scale?: WorkMeta["scale"];
  profile?: string;
  chapterStatus?: "final" | "drafted";
  onDuplicate?: LegacyDuplicateStrategy;
  prefaceMode?: LegacyPrefaceMode;
  stripNotes?: boolean;
  allowEmpty?: boolean;
  publishedThrough?: string;
}

export interface PreviewLegacyWorkInput {
  sourcePath: string;
  sourceBytes?: Uint8Array;
  sourceKind: "single_txt" | "folder";
  allowedRoot?: string;
  onDuplicate?: LegacyDuplicateStrategy;
  prefaceMode?: LegacyPrefaceMode;
  stripNotes?: boolean;
  allowEmpty?: boolean;
}

export interface PreviewLegacyChapterItem {
  chapterId: string;
  originalNumber: number | null;
  volume?: string;
  title: string;
  wordCount: number;
  kind: "prelude" | "chapter" | "extra" | "appendix";
}

export interface PreviewLegacyWorkResult {
  encoding: LegacyEncoding;
  totalFiles: number;
  chapterCount: number;
  totalWords: number;
  hasPrelude: boolean;
  preludeChars: number;
  emptyHeadings: string[];
  chapters: PreviewLegacyChapterItem[];
  duplicateNumbers?: number[];
  duplicateDetails?: LegacyDuplicateDetail[];
  missingNumbers?: number[];
  volumeResets?: number;
  extrasCount?: number;
  garbleCount?: number;
  blockingReasons?: string[];
}

export interface ImportLegacyWorkResult {
  workId: string;
  workPath: string;
  title: string;
  chapterCount: number;
  totalWords: number;
  backupDir: string;
  chapterIds: string[];
  extrasCount?: number;
  duplicateCount?: number;
}

function suffixForDuplicate(occ: number): string {
  if (occ <= 0) return "";
  if (occ < 26) return String.fromCharCode("a".charCodeAt(0) + occ);
  return `_${occ + 1}`;
}

function assignChapterIds(
  chunks: readonly LegacyChapterChunk[],
  onDuplicate: LegacyDuplicateStrategy,
): Array<{ chunk: LegacyChapterChunk; chapterId: string; effectiveNum: number }> {
  const result: Array<{ chunk: LegacyChapterChunk; chapterId: string; effectiveNum: number }> = [];
  const dupSeen = new Map<number, number>();
  let seq = 0;
  const reserved = new Set(chunks.map((c) => c.number));

  for (const chunk of chunks) {
    if (chunk.kind === "prelude") {
      result.push({ chunk, chapterId: formatChapterId(0), effectiveNum: 0 });
      continue;
    }
    if (onDuplicate !== "sequential" && chunk.number !== null && chunk.number > 0) {
      const n = chunk.number;
      const occ = dupSeen.get(n) ?? 0;
      dupSeen.set(n, occ + 1);
      const sfx = suffixForDuplicate(occ);
      result.push({ chunk, chapterId: `${formatChapterId(n)}${sfx}`, effectiveNum: n });
      continue;
    }
    do {
      seq += 1;
    } while (onDuplicate !== "sequential" && reserved.has(seq));
    result.push({ chunk, chapterId: formatChapterId(seq), effectiveNum: seq });
  }
  return result;
}

async function readBoundedFile(filePath: string): Promise<Uint8Array> {
  const stat = await fs.stat(filePath).catch((err) => {
    if (!isEnoent(err)) throw classify(err);
    throw new AppError("input.not_found", `未找到待导入文件：${filePath}`, {
      sourcePath: filePath,
    });
  });
  if (stat.size > MAX_IMPORT_FILE_BYTES) {
    throw new AppError(
      "input.invalid",
      `待导入文件过大（${(stat.size / (1024 * 1024)).toFixed(1)} MB，上限 200 MB）`,
      { sourcePath: filePath },
    );
  }
  return fs.readFile(filePath).catch((err) => {
    throw classify(err);
  });
}

async function loadLegacySource(input: PreviewLegacyWorkInput): Promise<{
  resolvedSource: string;
  encoding: LegacyEncoding;
  totalFiles: number;
  hasPrelude: boolean;
  preludeChars: number;
  emptyHeadings: string[];
  chapters: LegacyChapterChunk[];
  extras: LegacyChapterChunk[];
  duplicates: number[];
  duplicateDetails: LegacyDuplicateDetail[];
  missing: number[];
  volumeResets: number;
  garbleCount: number;
  rawBackups: Array<{ filename: string; rawBytes: Uint8Array }>;
}> {
  const resolvedSource = input.allowedRoot
    ? await resolveInsideAsync(
        input.allowedRoot,
        path.isAbsolute(input.sourcePath)
          ? path.relative(input.allowedRoot, input.sourcePath)
          : input.sourcePath,
      )
    : path.resolve(input.sourcePath);

  const rawBackups: Array<{ filename: string; rawBytes: Uint8Array }> = [];
  let chapters: LegacyChapterChunk[] = [];
  let extras: LegacyChapterChunk[] = [];
  let encoding: LegacyEncoding = "utf-8";
  let hasPrelude = false;
  let preludeChars = 0;
  let emptyHeadings: string[] = [];
  let duplicates: number[] = [];
  let duplicateDetails: LegacyDuplicateDetail[] = [];
  let missing: number[] = [];
  let volumeResets = 0;
  let garbleCount = 0;

  if (input.sourceKind === "single_txt") {
    const rawBuf = input.sourceBytes ?? (await readBoundedFile(resolvedSource));
    const decoded = decodeTextBufferWithEncoding(rawBuf);
    encoding = decoded.encoding;
    rawBackups.push({ filename: path.basename(resolvedSource), rawBytes: rawBuf });
    const report = splitLegacyChaptersDetailed(decoded.text, {
      stripNotes: input.stripNotes,
      onDuplicate: input.onDuplicate,
      prefaceMode: input.prefaceMode,
    });
    chapters = report.chunks.map((c) => ({ ...c, sourceFilename: path.basename(resolvedSource) }));
    extras = report.extras.map((e) => ({ ...e, sourceFilename: path.basename(resolvedSource) }));
    hasPrelude = report.hasPrelude;
    preludeChars = report.preludeChars;
    emptyHeadings = report.emptyHeadings;
    duplicates = report.duplicates;
    duplicateDetails = report.duplicateDetails;
    missing = report.missing;
    volumeResets = report.volumeResets.length;
    garbleCount = report.garbleCount;
  } else {
    const entries = await fs.readdir(resolvedSource, { withFileTypes: true }).catch((err) => {
      if (!isEnoent(err)) throw classify(err);
      throw new AppError("input.not_found", `未找到待导入目录：${resolvedSource}`, {
        sourcePath: resolvedSource,
      });
    });
    const textFiles = entries
      .filter((entry) => entry.isFile() && /\.(?:md|txt)$/i.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => {
        const orderDiff = extractFilenameOrder(a) - extractFilenameOrder(b);
        return orderDiff !== 0 ? orderDiff : a.localeCompare(b, "zh-CN", { numeric: true });
      });

    for (const fileName of textFiles) {
      const fullPath = await resolveInsideAsync(resolvedSource, fileName);
      const rawBuf = await readBoundedFile(fullPath);
      const decoded = decodeTextBufferWithEncoding(rawBuf);
      if (rawBackups.length === 0 || decoded.encoding === "gb18030") {
        encoding = decoded.encoding;
      }
      garbleCount += (decoded.text.match(/\ufffd/g) ?? []).length;
      rawBackups.push({ filename: fileName, rawBytes: rawBuf });
      const stem = fileName.replace(/\.(?:md|txt)$/i, "");
      const { title: chTitle, body } = extractMarkdownTitleAndBody(decoded.text, stem);
      if (body.length > 0) {
        const ord = extractFilenameOrder(fileName);
        if (
          ord !== Number.MAX_SAFE_INTEGER &&
          chapters.at(-1)?.number === ord &&
          duplicates.at(-1) !== ord
        )
          duplicates.push(ord);
        chapters.push({
          number: ord === Number.MAX_SAFE_INTEGER ? null : ord,
          title: chTitle,
          body,
          kind: "chapter",
          sourceFilename: fileName,
        });
      } else {
        emptyHeadings.push(fileName);
      }
    }
  }

  return {
    resolvedSource,
    encoding,
    totalFiles: rawBackups.length,
    hasPrelude,
    preludeChars,
    emptyHeadings,
    chapters,
    extras,
    duplicates,
    duplicateDetails,
    missing,
    volumeResets,
    garbleCount,
    rawBackups,
  };
}

export async function previewLegacyWork(
  input: PreviewLegacyWorkInput,
): Promise<PreviewLegacyWorkResult> {
  const loaded = await loadLegacySource(input);
  const strategy: LegacyDuplicateStrategy = input.onDuplicate ?? "sequential";
  const assigned = assignChapterIds(loaded.chapters, strategy);
  let totalWords = 0;
  const chapters: PreviewLegacyChapterItem[] = assigned.map(({ chunk, chapterId }) => {
    const wordCount = countChineseWords(chunk.body);
    totalWords += wordCount;
    return {
      chapterId,
      originalNumber: chunk.number,
      ...(chunk.volume ? { volume: chunk.volume } : {}),
      title: chunk.title,
      wordCount,
      kind: chunk.kind ?? "chapter",
    };
  });

  const blockingReasons: string[] = [];
  if (input.onDuplicate === "refuse" && loaded.duplicates.length > 0) {
    blockingReasons.push(
      `检测到重复章号（${loaded.duplicates.slice(0, 8).join("、")}），请选择「保留后缀(suffix)」或「按顺序重编(sequential)」`,
    );
  }
  if (input.allowEmpty === false && loaded.emptyHeadings.length > 0) {
    blockingReasons.push(`检测到 ${loaded.emptyHeadings.length} 个空章节标题`);
  }

  return {
    encoding: loaded.encoding,
    totalFiles: loaded.totalFiles,
    chapterCount: chapters.length,
    totalWords,
    hasPrelude: loaded.hasPrelude,
    preludeChars: loaded.preludeChars,
    emptyHeadings: loaded.emptyHeadings,
    chapters,
    ...(loaded.duplicates.length > 0
      ? { duplicateNumbers: loaded.duplicates, duplicateDetails: loaded.duplicateDetails }
      : {}),
    ...(loaded.missing.length > 0 ? { missingNumbers: loaded.missing } : {}),
    ...(loaded.volumeResets > 0 ? { volumeResets: loaded.volumeResets } : {}),
    ...(loaded.extras.length > 0 ? { extrasCount: loaded.extras.length } : {}),
    ...(loaded.garbleCount > 0 ? { garbleCount: loaded.garbleCount } : {}),
    ...(blockingReasons.length > 0 ? { blockingReasons } : {}),
  };
}

export async function importLegacyWork(
  input: ImportLegacyWorkInput,
  lock: LockService = defaultLockService,
  clock: Clock = systemClock,
): Promise<ImportLegacyWorkResult> {
  const workId = input.workId.trim();
  const title = input.title.trim();
  if (!workId || !title) {
    throw new AppError("input.invalid", "作品 ID 与书名不能为空", { field: "title" });
  }

  const workPath = await resolveInsideAsync(input.worksRoot, workId);

  const loaded = await loadLegacySource(input);
  if (loaded.chapters.length === 0) {
    throw new AppError("input.invalid", "未在导入源中识别到有效章节正文", {
      sourcePath: loaded.resolvedSource,
    });
  }
  if (input.onDuplicate === "refuse" && loaded.duplicates.length > 0) {
    throw new AppError(
      "gate.denied",
      `生肉 TXT 存在重复章号（${loaded.duplicates.slice(0, 8).join("、")}），已按 refuse 策略拦截；已发书建议改选 suffix，未发书可选 sequential`,
      { duplicates: loaded.duplicates },
    );
  }
  if (input.allowEmpty === false && loaded.emptyHeadings.length > 0) {
    throw new AppError(
      "gate.denied",
      `存在 ${loaded.emptyHeadings.length} 个空章节标题，已拦截导入（如需跳过空标题请允许 allowEmpty）`,
      { emptyHeadings: loaded.emptyHeadings },
    );
  }

  const publishedThrough = input.publishedThrough?.trim() || undefined;
  if (publishedThrough && !/^(?:ch-?|c)?0*[1-9]\d*[a-z]?(?:_\d+)?$/i.test(publishedThrough)) {
    throw new AppError("input.invalid", "已发布边界应为正章号或章节 ID，例如 50 或 C050");
  }
  const nowIso = clock.iso();
  const chapterStatus = input.chapterStatus ?? "final";
  const strategy: LegacyDuplicateStrategy =
    input.onDuplicate ?? (publishedThrough ? "suffix" : "sequential");
  const assigned = assignChapterIds(loaded.chapters, strategy);
  if (
    publishedThrough &&
    strategy === "sequential" &&
    assigned.some(
      ({ chunk, effectiveNum }) =>
        chunk.number !== null && chunk.number > 0 && chunk.number !== effectiveNum,
    )
  ) {
    throw new AppError("gate.denied", "已发作品不能顺序改号，请使用后缀保留原章号。");
  }
  const backupDir = path.join(workPath, "sources", "legacy-import");
  const chapterIds: string[] = [];
  let totalWords = 0;

  const meta: WorkMeta = {
    format: FORMAT_VERSION,
    id: workId,
    title,
    created: nowIso,
    profile: input.profile ?? "default",
    grade: input.grade ?? "standard",
    ...(input.scale ? { scale: input.scale } : {}),
    tags: undefined,
    pinned: undefined,
    archived: undefined,
    targetTotalWords: undefined,
    publishedThrough,
    dailyTargetChars: undefined,
    synopsis: undefined,
    updatedAt: nowIso,
    settings: {
      requireEditorPass: false,
      targetWords: DEFAULT_TARGET_WORDS,
      previousTextMode: "auto",
    },
  };

  await createResource(
    lock,
    { kind: "work", path: workPath },
    "work.json",
    new AppError("input.invalid", `作品已存在：${title}`, { field: "workId" }),
    async () => {
      // 无并行悬空写：出错后释放保留目录，不能再有异步 mkdir 重建原路径。
      for (const item of [
        "plan",
        "chapters",
        "candidates",
        "history",
        "bible",
        ".cache",
        ...(loaded.extras.length ? ["extras"] : []),
      ]) {
        await fs.mkdir(path.join(workPath, item));
      }
      await fs.mkdir(backupDir, { recursive: true });

      for (const entry of loaded.rawBackups) {
        const backupFile = await resolveInsideAsync(backupDir, path.basename(entry.filename));
        await atomicWrite(backupFile, entry.rawBytes);
      }

      const writes: IntentWrite[] = [
        await makeIntentWrite(
          path.join(workPath, "plan", "structure.json"),
          JSON.stringify([], null, 2),
        ),
        await makeIntentWrite(
          path.join(workPath, "bible", BIBLE_FILE_NAME),
          serializeBibleDocument(EMPTY_BIBLE),
        ),
      ];

      const manifestChapters: Array<Record<string, unknown>> = [];
      for (const { chunk, chapterId } of assigned) {
        const wordCount = countChineseWords(chunk.body);
        chapterIds.push(chapterId);
        totalWords += wordCount;
        manifestChapters.push({
          chapterId,
          originalNumber: chunk.number,
          ...(chunk.volume ? { volume: chunk.volume } : {}),
          title: chunk.title,
          wordCount,
          kind: chunk.kind ?? "chapter",
          ...(chunk.sourceFilename ? { sourceFilename: chunk.sourceFilename } : {}),
        });
        const doc: ChapterDocument = {
          meta: {
            id: chapterId,
            title: chunk.title,
            status: chapterStatus,
            revision: "",
            ...(chapterStatus === "final" ? { finalizedAt: nowIso } : {}),
          },
          body: chunk.body,
        };
        doc.meta.revision = chapterRevision(doc);
        writes.push(
          await makeIntentWrite(
            path.join(workPath, "chapters", `${chapterId}.md`),
            serializeChapterMarkdown(doc),
          ),
        );
      }

      const extraFiles: string[] = [];
      let extraSeq = 0;
      let appSeq = 0;
      for (const ex of loaded.extras) {
        const fname =
          ex.kind === "extra"
            ? `番外${String(++extraSeq).padStart(2, "0")}.md`
            : `附录${String(++appSeq).padStart(2, "0")}.md`;
        extraFiles.push(fname);
        writes.push(
          await makeIntentWrite(
            path.join(workPath, "extras", fname),
            `# ${ex.title}\n\n${ex.body}\n`,
          ),
        );
      }

      const manifest = {
        format: FORMAT_VERSION,
        importedAt: nowIso,
        sourceKind: input.sourceKind,
        encoding: loaded.encoding,
        onDuplicate: strategy,
        chapterStatus,
        hasPrelude: loaded.hasPrelude,
        preludeChars: loaded.preludeChars,
        emptyHeadings: loaded.emptyHeadings,
        duplicates: loaded.duplicates,
        missing: loaded.missing,
        volumeResets: loaded.volumeResets,
        garbleCount: loaded.garbleCount,
        extraFiles,
        chapters: manifestChapters,
      };
      writes.push(
        await makeIntentWrite(
          path.join(backupDir, "import-manifest.json"),
          JSON.stringify(manifest, null, 2),
        ),
        await makeIntentWrite(path.join(workPath, "work.json"), JSON.stringify(meta, null, 2)),
      );

      await commitIntent(
        path.join(workPath, ".journal"),
        {
          format: FORMAT_VERSION,
          id: `legacy-import-${clock.now()}`,
          writes,
          meta: {
            operation: "fanqie.work.importLegacy",
            sourceKind: input.sourceKind,
            chapterCount: String(loaded.chapters.length),
          },
        },
        lock,
        { kind: "work", path: workPath },
      );
    },
  );

  return {
    workId,
    workPath,
    title,
    chapterCount: loaded.chapters.length,
    totalWords,
    backupDir,
    chapterIds,
    ...(loaded.extras.length > 0 ? { extrasCount: loaded.extras.length } : {}),
    ...(loaded.duplicates.length > 0 ? { duplicateCount: loaded.duplicates.length } : {}),
  };
}
