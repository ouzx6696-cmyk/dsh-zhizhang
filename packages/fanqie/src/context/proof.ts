import { AppError } from "@zhizhang/core/errors";
import { mapFiles, readTextIfExists, resolveResourcePathAsync, sha256 } from "@zhizhang/core/fs";
import { createBibleStore } from "../bible/store.js";
import { readChapter } from "../commands/chapter.js";
import { candidateSnapshot, assertUndecided } from "../commands/candidate-identity.js";
import { assertChapterPlanRevision } from "../commands/plan-version.js";
import { chapterPositionFromId, parseChapterMarkdown } from "../domain/chapter.js";
import { readWorkMeta } from "../storage/work.js";
import { assertSerialCandidate, readSerialContext } from "../serial/index.js";
import { contextVersions, sourceContent, type ContextProof } from "./proof-schema.js";

export {
  ContextProofSchema,
  contextVersions,
  sourceContent,
  type ContextProof,
} from "./proof-schema.js";

function conflict(reason: string): never {
  throw new AppError("storage.conflict", `${reason}，请重新执行 context_build 并核对原文。`);
}

/** Called under the candidate write lock. Review/status-only changes to previous prose are harmless. */
export async function assertContextProof(
  work: string,
  chapterId: string,
  proof: ContextProof | undefined,
  stage: "stage" | "accept" = "stage",
  body?: string,
) {
  if (!proof) return;
  const { position, branchId, requestId } = proof;
  if (proof.chapterId !== chapterId || chapterPositionFromId(chapterId) !== position)
    conflict("章节与装包凭证不符");
  const acceptingBranch = stage === "accept" && branchId;
  const [meta, bible, raw, serial] = await Promise.all([
    readWorkMeta(work),
    createBibleStore().read(work),
    readTextIfExists(await resolveResourcePathAsync(work, "chapters", `${chapterId}.md`)),
    readSerialContext(work, position, acceptingBranch ? undefined : branchId),
    assertChapterPlanRevision(work, position, proof.planRevision),
  ]);
  if ((raw === undefined ? null : sha256(raw)) !== proof.targetHash) conflict("目标章节已修改");
  if (proof.continuation) {
    const prefix = raw && parseChapterMarkdown(raw).body.replace(/\r\n?/g, "\n").trim();
    if (!prefix || !body?.replace(/\r\n?/g, "\n").trim().startsWith(prefix))
      conflict("续写必须完整保留已写前缀");
  }
  const versions = contextVersions(work, meta, bible);
  if (versions.workRevision !== proof.workRevision) conflict("作品身份已变更");
  if (versions.flavorRevision !== proof.flavorRevision) conflict("风味或样段已变更");
  if (versions.bibleRevision !== proof.bibleRevision) conflict("设定集已变更");
  if (acceptingBranch) {
    if (!requestId) conflict("连写凭证缺少候选标识");
    await assertSerialCandidate(work, acceptingBranch, chapterId, requestId);
  } else if (
    branchId &&
    (serial.revision !== proof.branchRevision || serial.requestId !== requestId)
  ) {
    conflict("连写分支已变化");
  }
  if (serial.blockers.length || sha256(JSON.stringify(serial.archives)) !== proof.archivesRevision)
    conflict("跨幕资料已变更或未核验");
  await mapFiles(proof.sources, async (source) => {
    const key = { chapterId: source.chapterId, candidateId: source.candidateId };
    if (key.candidateId && stage === "stage") {
      const candidateKey = { chapterId: key.chapterId, candidateId: key.candidateId };
      await assertUndecided(work, candidateKey);
      const { candidate } = await candidateSnapshot(work, candidateKey);
      if (candidate.revision !== source.revision || sourceContent(candidate) !== source.content)
        conflict("试读分支版本已变化");
    } else {
      const doc = await readChapter(work, key.chapterId);
      if (
        sourceContent({ title: doc.meta.title || key.chapterId, body: doc.body }) !== source.content
      )
        conflict("前文依据已变化");
    }
  });
}
