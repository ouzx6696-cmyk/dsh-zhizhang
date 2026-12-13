import fs from "node:fs/promises";
import path from "node:path";
import { AppError } from "@zhizhang/core/errors";
import { atomicWrite, isEnoent, readTextIfExists, resolveResourcePath } from "@zhizhang/core/fs";
import { bool, int, obj, opt, str } from "@zhizhang/core/schema";
import type { ChapterStatus } from "../domain/status.js";
import { DerivedFromSchema, type DerivedFrom } from "../domain/draft-schemas.js";

export interface StaleDownstreamCandidate {
  chapterId: string;
  candidateId: string;
  derivedFromChapterId: string;
  derivedFromCandidateId: string;
}

export const DerivedFromMetaSchema = obj(
  {
    derivedFrom: opt(DerivedFromSchema),
    routeGroup: opt(str()),
    routeIndex: opt(int({ min: 0 })),
    routeLabel: opt(str()),
    routeSummary: opt(str()),
    isPrimary: opt(bool),
  },
  { strict: false },
);

function toDerivedKind(status: ChapterStatus): "final" | "reviewed" | "drafted" {
  return status === "final" ? "final" : status === "reviewed" ? "reviewed" : "drafted";
}

export async function reconcileDownstreamCandidates(
  workPath: string,
  acceptedChapterId: string,
  acceptedCandidateId: string,
  acceptedStatus: ChapterStatus,
  acceptedBodyHash: string,
  acceptedCandidateRevision: string,
  promotedRevision: string,
): Promise<StaleDownstreamCandidate[]> {
  const root = path.join(workPath, "candidates");
  let entries: Array<{ name: string; isDirectory(): boolean }>;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch (err) {
    if (isEnoent(err)) return [];
    throw new AppError("storage.io", `无法读取候选目录：${root}`, { root });
  }

  const emptyFiles: string[] = [];
  const stale: StaleDownstreamCandidate[] = [];
  const promotedKind = toDerivedKind(acceptedStatus);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === acceptedChapterId) continue;
    const cid = entry.name;
    const dir = resolveResourcePath(workPath, "candidates", cid);
    const files = await fs.readdir(dir).catch(() => emptyFiles);
    const names = new Set(files);
    for (const file of files) {
      if (!file.endsWith(".meta.json")) continue;
      const candidateId = file.slice(0, -".meta.json".length);
      if (names.has(candidateId + ".accepted.json") || names.has(candidateId + ".rejected.json"))
        continue;
      const metaPath = resolveResourcePath(workPath, "candidates", cid, file);
      const raw = await readTextIfExists(metaPath);
      if (!raw) continue;
      let parsedUnknown: unknown;
      try {
        parsedUnknown = JSON.parse(raw);
      } catch {
        continue;
      }
      if (
        typeof parsedUnknown !== "object" ||
        parsedUnknown === null ||
        Array.isArray(parsedUnknown)
      ) {
        continue;
      }
      let parsedMeta: { derivedFrom?: DerivedFrom };
      try {
        parsedMeta = DerivedFromMetaSchema(parsedUnknown, metaPath);
      } catch {
        continue;
      }
      const derived = parsedMeta.derivedFrom;
      if (!derived || derived.chapterId !== acceptedChapterId) continue;
      if (derived.kind === "candidate") {
        if (
          derived.candidateId === acceptedCandidateId &&
          derived.sourceHash === acceptedBodyHash &&
          (!derived.sourceRevision || derived.sourceRevision === acceptedCandidateRevision)
        ) {
          const nextMeta = Object.assign({}, parsedUnknown, {
            derivedFrom: {
              kind: promotedKind,
              chapterId: acceptedChapterId,
              sourceHash: acceptedBodyHash,
              sourceRevision: promotedRevision,
            },
          });
          await atomicWrite(metaPath, JSON.stringify(nextMeta, null, 2));
        } else if (derived.candidateId) {
          stale.push({
            chapterId: cid,
            candidateId,
            derivedFromChapterId: acceptedChapterId,
            derivedFromCandidateId: derived.candidateId,
          });
        }
      } else if (
        (derived.sourceHash && derived.sourceHash !== acceptedBodyHash) ||
        (derived.sourceRevision && derived.sourceRevision !== promotedRevision)
      ) {
        stale.push({
          chapterId: cid,
          candidateId,
          derivedFromChapterId: acceptedChapterId,
          derivedFromCandidateId: derived.kind,
        });
      }
    }
  }
  return stale;
}
