import path from "node:path";
import { sha256 } from "@zhizhang/core/fs";
import { arr, bool, int, nullable, obj, opt, str, type Infer } from "@zhizhang/core/schema";
import type { Bible } from "../bible/types.js";
import type { WorkMeta } from "../storage/work.js";

const hash = str({ min: 64, max: 64 });
const id = str({ min: 1 });

export const ContextProofSchema = obj({
  workRevision: hash,
  sessionId: opt(id),
  chapterId: id,
  position: int({ min: 1 }),
  targetHash: nullable(hash),
  planRevision: hash,
  bibleRevision: hash,
  flavorRevision: hash,
  continuation: bool,
  branchId: opt(id),
  branchRevision: opt(id),
  requestId: opt(id),
  archivesRevision: hash,
  sources: arr(obj({ chapterId: id, candidateId: opt(id), revision: opt(id), content: hash })),
});
export type ContextProof = Infer<typeof ContextProofSchema>;

export function contextVersions(work: string, meta: WorkMeta, bible: Bible) {
  const { pending: _pending, style, ...facts } = bible;
  return {
    workRevision: sha256(JSON.stringify([path.resolve(work), meta.id, meta.created])),
    flavorRevision: sha256(
      JSON.stringify([meta.title, meta.profile, meta.writing, meta.settings, meta.grade, style]),
    ),
    bibleRevision: sha256(JSON.stringify(facts)),
  };
}

export function sourceContent(doc: { title: string; body: string }) {
  return sha256(JSON.stringify([doc.title, doc.body]));
}
