import path from "node:path";
import { isValidResourceSegment } from "@zhizhang/core/text";
import { chapterRevision } from "../commands/chapter.js";
import { formatChapterId as cid } from "../commands/import-numerals.js";
import {
  chapterPositionFromId,
  parseChapterMarkdown,
  serializeChapterMarkdown,
  type ChapterDocument,
} from "../domain/chapter.js";
import { parsePublishedPosition } from "../domain/lifecycle.js";
import { WorkMetaSchema } from "../storage/work.js";
import {
  bytes,
  confirm,
  deliver,
  describe,
  digest,
  invalid,
  json,
  report,
  type Files,
  type SkillExchangeReport,
  type SkillExportOptions,
  type SkillImportOptions,
} from "./files.js";
import { mapNative } from "./markdown.js";
import {
  chaptersOf,
  documentDigest,
  makeSupplement,
  metaOf,
  readNative,
  readSupplement,
  setMapping,
  unchangedDocuments,
} from "./native.js";
import { renderDocuments } from "./render.js";
import { compareDocs, parseLibrary, readLibrary } from "./standard.js";

const nativeId = (position: number) => `ch-${String(position).padStart(3, "0")}`;
const sourcePrefix = "sources/skill-library/";

function importFingerprint(
  files: Files,
  supplement: Files | undefined,
  options: SkillImportOptions,
) {
  return digest(
    files,
    "import",
    options.chapterStatus ?? "drafted",
    supplement ? digest(supplement) : "",
  );
}

function statusOf(position: number, published: number, options: SkillImportOptions) {
  return position <= published ? "final" : (options.chapterStatus ?? "drafted");
}

function sourceFiles(native: Files): Files {
  const result: Files = new Map();
  for (const [name, data] of native) {
    if (name.startsWith(sourcePrefix)) result.set(name.slice(sourcePrefix.length), data);
  }
  return result;
}

function buildStandard(
  native: Files,
  meta: ReturnType<typeof metaOf>,
  options: SkillExportOptions,
) {
  const chapters = chaptersOf(native);
  const published = parsePublishedPosition(meta.publishedThrough, chapters);
  const generated = renderDocuments(native, meta, published).files;
  const original = sourceFiles(native);
  const unchanged = unchangedDocuments(native);
  const standard: Files = new Map();
  standard.set("book.yaml", generated.get("book.yaml") ?? bytes(""));
  for (const [name, data] of generated) {
    if (name === "book.yaml") continue;
    standard.set(name, unchanged && original.has(name) ? (original.get(name) ?? data) : data);
  }
  if (unchanged) {
    for (const [name, data] of original) {
      if (!standard.has(name) && /^(设定|大纲)\//.test(name)) standard.set(name, data);
    }
  }
  const included = options.includeDrafts
    ? chapters
    : chapters.filter((chapter) => chapter.doc.meta.status === "final");
  for (const chapter of included) {
    standard.set(
      `正文/${cid(chapter.position)}.md`,
      bytes(`# 第${chapter.position}章 ${chapter.title}\n\n${chapter.body.trimEnd()}\n`),
    );
  }
  if (options.includeDrafts) {
    for (const [name, data] of native) {
      if (name.startsWith("drafts/")) standard.set(`草稿/${name.slice("drafts/".length)}`, data);
    }
  }
  for (const [name, data] of native) {
    if (name.startsWith("extras/")) standard.set(`正文/${path.basename(name)}`, data);
  }
  return { standard, chapters, included, published, generated, original };
}

function chapterExportIssues(native: Files): {
  chapters: ReturnType<typeof chaptersOf>;
  blockers: string[];
  losses: string[];
} {
  let chapters: ReturnType<typeof chaptersOf>;
  try {
    chapters = chaptersOf(native);
  } catch (error) {
    return {
      chapters: [],
      blockers: [error instanceof Error ? error.message : String(error)],
      losses: [],
    };
  }
  const blockers: string[] = [];
  const losses: string[] = [];
  const positions = new Map<number, string>();
  const targets = new Set<string>();
  for (const chapter of chapters) {
    const bare = chapter.id.replace(/^(?:ch-?|c)/i, "");
    if (chapter.position <= 0 || !/^\d+$/.test(bare))
      blockers.push(`章节 ${chapter.id} 的章号或后缀无法无损映射为标准章号`);
    if (!chapter.body.trim()) blockers.push(`章节 ${chapter.id} 正文为空，无法写入标准书库`);
    const previous = positions.get(chapter.position);
    if (previous) blockers.push(`章节 ${previous} 与 ${chapter.id} 使用同一章号`);
    else positions.set(chapter.position, chapter.id);
    const target = `正文/${cid(chapter.position)}.md`;
    if (targets.has(target)) blockers.push(`导出正文目标重复：${target}`);
    else targets.add(target);
  }
  for (const [name] of native) {
    if (!name.startsWith("extras/")) continue;
    const base = path.basename(name);
    const stem = base.replace(/\.(?:md|txt)$/i, "");
    const target = `正文/${base}`;
    if (targets.has(target)) {
      blockers.push(`附加文件与正文章节目标重名：${base}`);
    } else {
      targets.add(target);
      if (
        !/^(?:楔子|序章|前言|番外|附录|后记|感言|完本感言|C0+)$/i.test(stem) &&
        /^(?:C\d+|第\s*[0-9一二三四五六七八九十百千万零〇两]+\s*章|\d+(?:[\s._-]|$))/i.test(stem)
      )
        blockers.push(`附加文件 ${base} 会被标准导入读作正文，无法无损保留`);
      else if (!/^(?:楔子|序章|前言|番外|附录|后记|感言|完本感言|C0+)$/i.test(stem))
        losses.push(`附加文件 ${base} 可能不在标准导入的预设附加范围内`);
    }
  }
  return { chapters, blockers: [...new Set(blockers)], losses: [...new Set(losses)] };
}

function exportFingerprint(native: Files, options: SkillExportOptions) {
  return digest(native, "export", options.includeDrafts ?? false, options.supplement ?? false);
}

export async function previewSkillLibrary(
  sourceDir: string,
  options: SkillImportOptions = {},
): Promise<SkillExchangeReport> {
  const library = await readLibrary(sourceDir);
  const supplement = options.supplementDir
    ? await readSupplement(options.supplementDir, library)
    : undefined;
  const r = report();
  describe(library, r);
  if (supplement) describe(supplement, r, "补充包/");
  r.fingerprint = importFingerprint(library, supplement, options);
  const parsed = parseLibrary(library, r);
  const native = mapNative(library, parsed.cfg, r, "preview", new Date().toISOString());
  void native;
  r.chapters = parsed.docs.map((doc) => ({
    id: nativeId(doc.position),
    title: doc.title,
    status: statusOf(doc.position, r.publishedChapter, options),
    path: doc.path,
  }));
  r.chapterCount = parsed.docs.length;
  return r;
}

export async function importSkillLibrary(
  sourceDir: string,
  bookDir: string,
  fingerprint: string,
  options: SkillImportOptions = {},
): Promise<SkillExchangeReport> {
  if (!isValidResourceSegment(path.basename(bookDir))) invalid("作品目录名无效");
  const library = await readLibrary(sourceDir);
  const supplement = options.supplementDir
    ? await readSupplement(options.supplementDir, library)
    : undefined;
  const current = importFingerprint(library, supplement, options);
  const r = report();
  r.fingerprint = current;
  confirm(r, fingerprint);
  describe(library, r);
  if (supplement) describe(supplement, r, "补充包/");
  const parsed = parseLibrary(library, r);
  const workId = path.basename(bookDir);
  const native = mapNative(library, parsed.cfg, r, workId, new Date().toISOString());
  if (r.blockingReasons.length) invalid(r.blockingReasons.join("；"));
  const rawMeta = native.get("work.json");
  if (!rawMeta) invalid("作品配置缺失");
  const meta = WorkMetaSchema(JSON.parse(rawMeta.toString("utf8")));
  const workTitle = options.workTitle?.trim();
  if (workTitle) {
    if (workTitle.length > 100) invalid("作品名称应为 1 至 100 字");
    meta.title = workTitle;
    r.title = workTitle;
  }
  meta.publishedThrough = r.publishedChapter ? cid(r.publishedChapter) : undefined;
  const now = new Date().toISOString();
  meta.updatedAt = now;
  native.set("work.json", json(meta));

  const supplementalIds = new Map<number, string>();
  if (supplement) {
    for (const [name] of supplement) {
      const match = /^chapters\/([^/]+)\.md$/i.exec(name);
      if (!match) continue;
      const data = supplement.get(name);
      if (!data) continue;
      const doc = parseChapterMarkdown(data.toString("utf8"));
      const position = chapterPositionFromId(doc.meta.id || match[1]);
      if (position > 0) supplementalIds.set(position, doc.meta.id || match[1]);
    }
  }
  const importedChapters: Array<{ id: string; title: string; status: string; path: string }> = [];
  for (const doc of parsed.docs) {
    const id = supplementalIds.get(doc.position) ?? nativeId(doc.position);
    const status = statusOf(doc.position, r.publishedChapter, options);
    const chapter: ChapterDocument = {
      meta: {
        id,
        title: doc.title,
        status,
        revision: "rev-0",
        ...(status === "final" ? { finalizedAt: now } : {}),
      },
      body: doc.body.replace(/\r\n?/g, "\n").trimEnd(),
    };
    chapter.meta.revision = chapterRevision(chapter);
    native.set(`chapters/${id}.md`, bytes(serializeChapterMarkdown(chapter)));
    importedChapters.push({ id, title: doc.title, status, path: doc.path });
  }
  for (const name of parsed.drafts) {
    native.set(`drafts/${name.slice("草稿/".length)}`, library.get(name) ?? bytes(""));
  }
  for (const name of parsed.extras) {
    native.set(`extras/${path.basename(name)}`, library.get(name) ?? bytes(""));
  }
  for (const [name, data] of library) {
    native.set(`${sourcePrefix}${name}`, data);
  }
  if (supplement) {
    for (const [name, data] of supplement) {
      if (name.startsWith("chapters/")) continue;
      native.set(name, data);
    }
  }
  setMapping(native, parsed.docs, parsed.folder);
  r.chapters = importedChapters;
  r.chapterCount = importedChapters.length;
  r.workId = workId;
  r.workPath = bookDir;
  r.targetDir = bookDir;
  r.verified = true;
  await deliver(
    [sourceDir, ...(options.supplementDir ? [options.supplementDir] : [])],
    [
      {
        dir: bookDir,
        files: native,
        folders: [],
        verify: async (dir) => {
          const check = await readNative(dir, Boolean(supplement));
          metaOf(check);
          compareDocs(parsed.docs, chaptersOf(check));
          if (documentDigest(check) !== documentDigest(native)) invalid("导入后设定或规划校验失败");
        },
      },
    ],
  );
  return r;
}

export async function previewSkillExport(
  bookDir: string,
  options: SkillExportOptions = {},
): Promise<SkillExchangeReport> {
  const native = await readNative(bookDir, Boolean(options.supplement));
  const meta = metaOf(native);
  const scan = chapterExportIssues(native);
  const r = report();
  r.fingerprint = exportFingerprint(native, options);
  r.title = meta.title;
  r.losses.push(...scan.losses);
  if (scan.blockers.length) {
    r.blockingReasons.push(...scan.blockers);
    try {
      r.publishedChapter = parsePublishedPosition(meta.publishedThrough, scan.chapters);
    } catch {
      r.publishedChapter = 0;
    }
    r.chapterCount = scan.chapters.length;
    r.chapters = scan.chapters.map((chapter) => ({
      id: cid(chapter.position),
      title: chapter.title,
      status: chapter.doc.meta.status,
      path: `正文/${cid(chapter.position)}.md`,
    }));
    return r;
  }
  const { standard, included, chapters, published } = buildStandard(native, meta, options);
  const includedPositions = options.includeDrafts
    ? undefined
    : new Set(included.map((chapter) => chapter.position));
  r.chapterCount = included.length;
  r.publishedChapter = published;
  r.chapters = included.map((chapter) => ({
    id: cid(chapter.position),
    title: chapter.title,
    status: chapter.doc.meta.status,
    path: `正文/${cid(chapter.position)}.md`,
  }));
  describe(standard, r);
  if (options.supplement)
    describe(makeSupplement(native, standard, includedPositions), r, "补充包/");
  r.mappings.push(`定稿 ${included.length} 章 → 正文/Cxxx.md`);
  if (!options.includeDrafts) {
    const skipped = chapters.length - included.length;
    if (skipped) r.warnings.push(`未导出 ${skipped} 个未定稿章节，可使用“包含草稿”重新导出`);
  }
  r.losses.push("候选分支、历史版本与内部索引仅在可选织章补充包中保留");
  return r;
}

export async function exportSkillLibrary(
  bookDir: string,
  targetDir: string,
  fingerprint: string,
  options: SkillExportOptions = {},
): Promise<SkillExchangeReport> {
  const native = await readNative(bookDir, Boolean(options.supplement));
  const meta = metaOf(native);
  const scan = chapterExportIssues(native);
  if (scan.blockers.length) invalid(scan.blockers.join("；"));
  const { standard, included } = buildStandard(native, meta, options);
  const includedPositions = options.includeDrafts
    ? undefined
    : new Set(included.map((chapter) => chapter.position));
  const r = report();
  r.fingerprint = exportFingerprint(native, options);
  r.title = meta.title;
  r.losses.push(...scan.losses);
  confirm(r, fingerprint);
  r.chapterCount = included.length;
  r.publishedChapter = parsePublishedPosition(meta.publishedThrough, chaptersOf(native));
  r.chapters = included.map((chapter) => ({
    id: cid(chapter.position),
    title: chapter.title,
    status: chapter.doc.meta.status,
    path: `正文/${cid(chapter.position)}.md`,
  }));
  describe(standard, r);
  const outputs: Array<{
    dir: string;
    files: Files;
    folders: string[];
    verify: (dir: string) => Promise<void>;
  }> = [
    {
      dir: targetDir,
      files: standard,
      folders: [],
      verify: async (dir) => {
        const check = parseLibrary(await readLibrary(dir), report());
        compareDocs(included, check.docs);
        if (check.cfg.title !== meta.title) invalid("导出后书名不一致");
      },
    },
  ];
  if (options.supplement) {
    const supplemental = makeSupplement(native, standard, includedPositions);
    r.supplementDir = `${targetDir}.zhizhang`;
    describe(supplemental, r, "补充包/");
    outputs.push({
      dir: r.supplementDir,
      files: supplemental,
      folders: [],
      verify: async (dir) => {
        const check = await readSupplement(dir, standard);
        if (check.size === 0) invalid("补充包为空");
      },
    });
  }
  await deliver([bookDir], outputs);
  r.targetDir = targetDir;
  r.verified = true;
  return r;
}

export type { SkillExchangeReport, SkillExportOptions, SkillImportOptions } from "./files.js";
