import { readJson, readTextIfExists, resolveResourcePathAsync, sha256 } from "@zhizhang/core/fs";
import { arr, obj, opt, str, parseJson } from "@zhizhang/core/schema";
import { createBibleStore } from "../bible/store.js";
import { candidateSnapshot } from "../commands/candidate-identity.js";
import { listChapters, readChapter } from "../commands/chapter.js";
import { chapterPlanRevision } from "../commands/plan-version.js";
import {
  contextVersions,
  sourceContent,
  ContextProofSchema,
  type ContextProof,
} from "../context/proof-schema.js";
import { chapterPositionFromId, parseChapterMarkdown } from "../domain/chapter.js";
import { DerivedFromSchema } from "../domain/draft-schemas.js";
import { readWorkMeta } from "../storage/work.js";
import { settlementContext } from "./settlement.js";
import {
  conflict,
  digest,
  getBranch,
  readSerial,
  type SerialBranch,
  type SerialRun,
  type SerialStep,
} from "./state.js";

export interface SerialSource {
  chapterId: string;
  candidateId?: string;
  revision: string;
  title: string;
  body: string;
}
export interface SerialContext {
  branchId?: string;
  revision?: string;
  requestId?: string;
  previous?: SerialSource;
  archives: {
    scope: "act" | "volume";
    startChapter: number;
    endChapter: number;
    revision: string;
    summary: string;
  }[];
  blockers: string[];
}
export const chapterName = (position: number) => `ch-${String(position).padStart(3, "0")}`;
export async function origin(work: string, start: number) {
  const rows = (await listChapters(work, { readonly: true }))
    .filter((r) => r.position > 0 && r.position < start)
    .sort((a, b) => a.position - b.position);
  const blockers: string[] = [];
  if (
    rows.length !== start - 1 ||
    rows.some((r, i) => r.position !== i + 1 || r.status !== "final")
  )
    blockers.push("起始章之前需连续定稿，不能缺章或有重复章号");
  const last = rows.at(-1);
  let previous: SerialSource | undefined;
  if (last) {
    const doc = await readChapter(work, last.id);
    if (
      doc.meta.id !== last.id ||
      doc.meta.revision !== last.revision ||
      doc.approvalChanged ||
      !doc.body.trim()
    )
      blockers.push("前章定稿版本已变更");
    previous = {
      chapterId: last.id,
      title: doc.meta.title,
      body: doc.body,
      revision: doc.meta.revision,
    };
  }
  const meta = await readWorkMeta(work);
  const settled = await settlementContext(work, start);
  blockers.push(...settled.blockers);
  const baseline = digest([
    meta.id,
    meta.created,
    meta.writing,
    meta.settings,
    rows.map((r) => [r.id, r.revision]),
    settled.archives.map((a) => a.revision),
  ]);
  return { baseline, previous, blockers };
}
const text = str({ min: 1 });
const loose = { strict: false };
const candidateMeta = obj(
  {
    runId: text,
    chapterId: text,
    bodyHash: text,
    title: text,
    planRevision: opt(text),
    derivedFrom: opt(DerivedFromSchema),
    contextProof: opt(ContextProofSchema),
    gate: opt(
      obj({ hits: opt(arr(str())), hints: opt(arr(str())), reasons: opt(arr(str())) }, loose),
    ),
  },
  loose,
);
export async function inspectCandidate(
  work: string,
  branchId: string,
  chapterId: string,
  requestId: string,
  previous?: SerialSource,
) {
  const key = { chapterId, candidateId: requestId };
  const { candidate, meta } = await candidateSnapshot(work, key);
  if (!meta) conflict(`${chapterId} 候选缺少版本依据`);
  const parsed = parseJson(meta, candidateMeta, "serial.candidate");
  if (
    parsed.runId !== requestId ||
    parsed.chapterId !== chapterId ||
    parsed.title !== candidate.title ||
    parsed.bodyHash !== sha256(candidate.body) ||
    (parsed.contextProof &&
      (parsed.contextProof.branchId !== branchId || parsed.contextProof.requestId !== requestId))
  )
    conflict(`${chapterId} 候选身份或正文版本不符`);
  const source = parsed.derivedFrom;
  if (
    previous
      ? !source ||
        source.chapterId !== previous.chapterId ||
        source.candidateId !== previous.candidateId ||
        source.sourceHash !== sha256(previous.body) ||
        (previous.candidateId && source.sourceRevision !== previous.revision)
      : !!source
  )
    conflict(`${chapterId} 候选接续来源与分支不符`);
  const { derivedFrom: _, ...stable } = JSON.parse(meta);
  const fingerprint = digest([candidate.title, candidate.body, stable]);
  return { candidate, parsed, fingerprint };
}

async function assertSerialContextProof(
  work: string,
  branchId: string,
  step: SerialStep,
  candidate: { title: string; body: string },
  proof: ContextProof,
) {
  if (
    proof.chapterId !== step.chapterId ||
    chapterPositionFromId(step.chapterId) !== proof.position
  )
    conflict(`${step.chapterId} 候选上下文凭证与章节不符`);
  if (proof.branchId !== branchId || proof.requestId !== step.requestId)
    conflict(`${step.chapterId} 候选上下文凭证与分支不符`);
  const [meta, bible, raw] = await Promise.all([
    readWorkMeta(work),
    createBibleStore().read(work),
    readTextIfExists(await resolveResourcePathAsync(work, "chapters", `${step.chapterId}.md`)),
  ]);
  const versions = contextVersions(work, meta, bible);
  if (versions.workRevision !== proof.workRevision)
    conflict(`${step.chapterId} 候选上下文已失效：作品身份已变更`);
  if (versions.flavorRevision !== proof.flavorRevision)
    conflict(`${step.chapterId} 候选上下文已失效：风味或样段已变更`);
  if (versions.bibleRevision !== proof.bibleRevision)
    conflict(`${step.chapterId} 候选上下文已失效：设定集已变更`);
  if ((raw === undefined ? null : sha256(raw)) !== proof.targetHash)
    conflict(`${step.chapterId} 候选上下文已失效：目标章节已修改`);
  if (proof.continuation) {
    const prefix = raw && parseChapterMarkdown(raw).body.replace(/\r\n?/g, "\n").trim();
    if (!prefix || !candidate.body.replace(/\r\n?/g, "\n").trim().startsWith(prefix))
      conflict(`${step.chapterId} 候选上下文已失效：续写前缀已变化`);
  }
  if (proof.planRevision !== step.planRevision)
    conflict(`${step.chapterId} 候选上下文已失效：章纲版本已变化`);
  const serial = await readSerialContext(work, step.position);
  if (serial.blockers.length || sha256(JSON.stringify(serial.archives)) !== proof.archivesRevision)
    conflict(`${step.chapterId} 候选上下文已失效：幕卷结算资料已变化`);
  for (const source of proof.sources) {
    if (source.candidateId) {
      const snapshot = await candidateSnapshot(work, {
        chapterId: source.chapterId,
        candidateId: source.candidateId,
      });
      if (sourceContent(snapshot.candidate) !== source.content)
        conflict(`${step.chapterId} 候选上下文来源已变化：${source.chapterId}`);
    } else {
      const doc = await readChapter(work, source.chapterId);
      if (
        sourceContent({ title: doc.meta.title || source.chapterId, body: doc.body }) !==
        source.content
      )
        conflict(`${step.chapterId} 候选上下文来源已变化：${source.chapterId}`);
    }
  }
}
export async function verifyBranch(
  work: string,
  run: SerialRun,
  branch: SerialBranch,
  upTo = run.endChapter,
) {
  const base = await origin(work, run.startChapter);
  if (base.blockers.length || base.baseline !== run.baseline)
    conflict(base.blockers[0] ?? "前文、写作约定或结算已变更");
  const rows = await listChapters(work, { readonly: true });
  let previous = base.previous;
  for (const step of branch.steps) {
    if (step.position > upTo) break;
    const { chapterId, candidateId } = step;
    const marker = async (suffix: string) =>
      resolveResourcePathAsync(work, "candidates", chapterId, `${candidateId}.${suffix}.json`);
    const snapshot = await inspectCandidate(
      work,
      branch.branchId,
      chapterId,
      candidateId,
      previous,
    );
    const { candidate, parsed, fingerprint } = snapshot;
    const promoted =
      step.source?.candidateId &&
      !previous?.candidateId &&
      parsed.derivedFrom?.sourceRevision === previous?.revision;
    if (
      fingerprint !== step.fingerprint ||
      (candidate.revision !== step.revision && !promoted) ||
      step.planRevision !== (await chapterPlanRevision(work, step.position))
    )
      conflict(`${chapterId} 候选或规划已变更`);
    if (parsed.contextProof)
      await assertSerialContextProof(work, branch.branchId, step, candidate, parsed.contextProof);
    if (parsed.gate?.reasons?.length) conflict(`${chapterId} ${parsed.gate.reasons.join("；")}`);
    if (step.hardErrors.length) conflict(`${chapterId} ${step.hardErrors.join("；")}`);
    if ((await readTextIfExists(await marker("rejected"))) !== undefined)
      conflict(`${chapterId} 已拒绝`);
    const accepted = await readJson(
      await marker("accepted"),
      obj({ candidateRevision: text, bodyHash: text }, loose),
    );
    const matches = rows.filter((r) => r.position === step.position);
    if (accepted) {
      const doc = await readChapter(work, chapterId);
      if (
        matches.length !== 1 ||
        matches[0].id !== chapterId ||
        accepted.candidateRevision !== candidate.revision ||
        accepted.bodyHash !== sha256(candidate.body) ||
        doc.body !== candidate.body ||
        doc.meta.title !== candidate.title ||
        doc.approvalChanged
      )
        conflict(`${chapterId} 已改选或采用稿已变化`);
      previous = { chapterId, revision: doc.meta.revision, title: doc.meta.title, body: doc.body };
    } else {
      if (
        matches.length &&
        (matches.length !== 1 || matches[0].id !== chapterId || matches[0].status !== "planned")
      )
        conflict(`${chapterId} 已有其他采用稿`);
      previous = {
        chapterId,
        candidateId,
        revision: candidate.revision,
        title: candidate.title,
        body: candidate.body,
      };
    }
  }
  return previous;
}
export async function assertSerialCandidate(
  work: string,
  branchId: string,
  chapterId: string,
  candidateId: string,
) {
  const { run, branch } = await getBranch(work, branchId);
  const step = branch.steps.find((s) => s.chapterId === chapterId && s.candidateId === candidateId);
  if (!step) conflict("候选不属于已保存的连写断点");
  await verifyBranch(work, run, branch, step.position);
}
export async function readSerialContext(
  work: string,
  position: number,
  branchId?: string,
): Promise<SerialContext> {
  const { archives, blockers } = await settlementContext(work, position);
  const result: SerialContext = {
    archives: archives.map(({ scope, startChapter, endChapter, summary, revision }) => ({
      scope,
      startChapter,
      endChapter,
      summary,
      revision,
    })),
    blockers,
  };
  if (branchId) {
    const { run, branch } = await getBranch(work, branchId);
    result.branchId = branchId;
    result.revision = run.revision;
    if (
      run.status !== "running" ||
      run.pending?.branchId !== branchId ||
      run.pending.chapterId !== chapterName(position) ||
      run.startChapter + branch.steps.length !== position ||
      position > run.endChapter
    )
      blockers.push("当前请求与分支断点不符");
    else {
      result.requestId = run.pending.requestId;
      result.previous = await verifyBranch(work, run, branch);
    }
  }
  return result;
}
export async function serialImpact(work: string, runId: string) {
  const run = await readSerial(work, runId);
  if (!run) conflict("未找到连写记录");
  const impacts: { branchId: string; chapterId: string; reason: string; affected: string[] }[] = [];
  for (const branch of run.branches) {
    try {
      await verifyBranch(work, run, branch);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const index = Math.max(
        0,
        branch.steps.findIndex((s) => reason.includes(s.chapterId)),
      );
      const chapterId = branch.steps[index]?.chapterId ?? chapterName(run.startChapter);
      impacts.push({
        branchId: branch.branchId,
        chapterId,
        reason,
        affected: branch.steps.slice(index).map((s) => s.chapterId),
      });
    }
  }
  return impacts;
}
export function stamp(source?: SerialSource): SerialStep["source"] {
  return source
    ? {
        chapterId: source.chapterId,
        candidateId: source.candidateId,
        revision: source.revision,
        bodyHash: sha256(source.body),
      }
    : undefined;
}
