import { sha256 } from "@zhizhang/core/fs";
import { isRecord } from "@zhizhang/core/schema";
import { isValidResourceSegment } from "@zhizhang/core/text";
import { chapterRevision } from "../commands/chapter.js";
import { formatChapterId as cid } from "../commands/import-numerals.js";
import { parseChapterMarkdown, type ChapterDocument } from "../domain/chapter.js";
import { WorkMetaSchema } from "../storage/work.js";
import { digest, invalid, json, snapshot, type Files } from "./files.js";
import { rawJson } from "./render.js";
import { type Manuscript } from "./standard.js";

const chapter = /^chapters\/((?:ch-?|c)?(\d+)(?:[a-z]|_\d+)?)\.md$/i;
const candidate = /^candidates\/[^/]+\/[^/]+\.(?:md|(?:meta|accepted|rejected)\.json)$/;
const history = /^history\/[^/]+-\d{15}-[^/]+\.md$/;
const mapping = "plan/skill-mapping.json";
const slots = "plan/history-slots.json";
function supplemental(name: string) {
  return (
    chapter.test(name) ||
    candidate.test(name) ||
    history.test(name) ||
    name === slots ||
    name === mapping
  );
}
export function readNative(root: string, withBranches: boolean) {
  return snapshot(root, (name, dir) => {
    if (dir)
      return (
        [
          "plan",
          "chapters",
          "bible",
          "extras",
          "drafts",
          "sources",
          "sources/skill-library",
        ].includes(name) ||
        /^(drafts|extras|sources\/skill-library)\//.test(name) ||
        (withBranches && /^(history|candidates)(\/|$)/.test(name))
      );
    return (
      name === "work.json" ||
      name === "bible/bible.json" ||
      /^plan\/(card|foundation|structure|outline|skill-mapping)\.json$/.test(name) ||
      /^(chapters|extras|drafts)\/.+\.(md|txt)$/i.test(name) ||
      /^sources\/skill-library\/.+\.(md|txt|ya?ml)$/i.test(name) ||
      (withBranches && supplemental(name))
    );
  });
}
export function metaOf(files: Files) {
  return WorkMetaSchema(rawJson(files, "work.json"));
}
export interface NativeChapter extends Manuscript {
  doc: ChapterDocument;
}
export function chaptersOf(files: Files): NativeChapter[] {
  const result: NativeChapter[] = [];
  for (const [name, buf] of files) {
    if (!name.startsWith("chapters/")) continue;
    const match = chapter.exec(name);
    if (!match || !Number.isSafeInteger(+match[2])) invalid(`原生章号无法映射 ${name}`);
    const doc = parseChapterMarkdown(buf.toString("utf8"));
    if (doc.meta.id && doc.meta.id !== match[1]) invalid(`原生文件名与章节标识不符 ${name}`);
    if (
      ["reviewed", "final"].includes(doc.meta.status) &&
      doc.meta.revision !== chapterRevision(doc)
    )
      invalid(`审定版本已变化，请先核对 ${name}`);
    result.push({
      id: match[1],
      title: doc.meta.title,
      position: +match[2],
      body: doc.body,
      path: name,
      doc,
    });
  }
  return result.sort((a, b) => a.position - b.position);
}
export function documentDigest(files: Files) {
  return digest(
    new Map(
      [...files].filter(([n]) =>
        /^(bible\/bible|plan\/(structure|outline|card|foundation))\.json$/.test(n),
      ),
    ),
    metaOf(files).writing,
  );
}
export function setMapping(native: Files, docs: Manuscript[], folder: string) {
  native.set(
    mapping,
    json({
      version: 1,
      folder,
      documents: documentDigest(native),
      chapters: docs.map((d) => ({ id: d.id, path: d.path })),
    }),
  );
}
export function unchangedDocuments(files: Files) {
  const map = rawJson(files, mapping);
  return isRecord(map) && map.documents === documentDigest(files);
}
function cleanMetadata(data: Buffer) {
  return Buffer.from(
    JSON.stringify(
      JSON.parse(data.toString("utf8")),
      (k, v) => (/conversation|session|apiKey|password|secret|token/i.test(k) ? undefined : v),
      2,
    ),
  );
}
export function makeSupplement(
  native: Files,
  standard: Files,
  includedChapterPositions?: ReadonlySet<number>,
) {
  const files: Files = new Map();
  for (const [name, buf] of native) {
    if (!supplemental(name)) continue;
    if (chapter.test(name)) {
      const match = chapter.exec(name);
      if (match && includedChapterPositions && !includedChapterPositions.has(Number(match[2])))
        continue;
    }
    files.set(name, candidate.test(name) && name.endsWith(".json") ? cleanMetadata(buf) : buf);
  }
  files.set(
    "manifest.json",
    json({
      version: 1,
      standard: digest(standard),
      contents: digest(files),
      chapters: chaptersOf(files).map((d) => ({
        id: d.id,
        number: cid(d.position),
        revision: d.doc.meta.revision,
        hash: sha256(d.body),
      })),
    }),
  );
  return files;
}
export async function readSupplement(dir: string, standard: Files) {
  const files = await snapshot(dir, (name, isDir) => {
    if (
      isDir
        ? /^(chapters|history|plan|candidates(?:\/[^/]+)?)$/.test(name)
        : name === "manifest.json" || supplemental(name)
    )
      return true;
    return invalid(`补充包含未授权路径 ${name}`);
  });
  const manifest = rawJson(files, "manifest.json");
  files.delete("manifest.json");
  if (
    !isRecord(manifest) ||
    manifest.version !== 1 ||
    manifest.standard !== digest(standard) ||
    manifest.contents !== digest(files)
  )
    invalid("补充包校验失败，书库或补充包内容已变化");
  const listedChapters = Array.isArray(manifest.chapters) ? manifest.chapters : [];
  const actualChapters = chaptersOf(files).map((doc) => ({
    id: doc.id,
    number: cid(doc.position),
    revision: doc.doc.meta.revision,
    hash: sha256(doc.body),
  }));
  if (
    listedChapters.length !== actualChapters.length ||
    listedChapters.some((entry, index) => {
      const actual = actualChapters[index];
      return (
        !isRecord(entry) ||
        !actual ||
        entry.id !== actual.id ||
        entry.number !== actual.number ||
        entry.revision !== actual.revision ||
        entry.hash !== actual.hash
      );
    })
  )
    invalid("补充包章节清单校验失败");
  if (files.has(slots)) {
    const raw = rawJson(files, slots);
    const values = isRecord(raw) ? Object.values(raw) : [];
    if (
      new Set(values).size !== values.length ||
      values.some((s) => typeof s !== "string" || !isValidResourceSegment(s))
    )
      invalid("补充包历史归属冲突");
  }
  for (const [name, data] of files)
    if (candidate.test(name) && name.endsWith(".json")) files.set(name, cleanMetadata(data));
  return files;
}
