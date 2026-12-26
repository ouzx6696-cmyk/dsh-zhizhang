import { readdir } from "node:fs/promises";
import { systemClock } from "@zhizhang/core/clock";
import { AppError } from "@zhizhang/core/errors";
import {
  atomicWrite,
  isEnoent,
  readJson,
  resolveResourcePathAsync,
  sha256,
} from "@zhizhang/core/fs";
import { arr, int, lit, obj, opt, str, type Infer } from "@zhizhang/core/schema";

const text = str({ min: 1 });
const position = int({ min: 1, max: 999999 });
const versions = int({ min: 1, max: 20 });
const runFields = {
  runId: str({ min: 1, max: 100 }),
  startChapter: position,
  endChapter: position,
  versions,
};
const source = obj({ chapterId: text, revision: text, candidateId: opt(text), bodyHash: text });
const step = obj({
  chapterId: text,
  position,
  candidateId: text,
  requestId: text,
  revision: text,
  fingerprint: text,
  planRevision: text,
  source: opt(source),
  diagnostics: arr(str()),
  hardErrors: arr(str()),
});
const branch = obj({ branchId: text, version: versions, steps: arr(step) });
const runSchema = obj({
  ...runFields,
  status: lit("running", "paused", "completed", "cancelled", "blocked"),
  reason: opt(str()),
  branches: arr(branch),
  baseline: text,
  updatedAt: text,
  revision: text,
  pending: opt(obj({ branchId: text, chapterId: text, requestId: text, planRevision: text })),
});
export type SerialRun = Infer<typeof runSchema>;
export type SerialBranch = SerialRun["branches"][number];
export type SerialStep = SerialBranch["steps"][number];
export type SerialInput = Infer<ReturnType<typeof inputParser>> & {
  expectedRevision?: string;
  mode?: "trial";
};
function inputParser() {
  return obj(runFields, { strict: false });
}
export function settings(input: SerialInput) {
  const parsed = inputParser()(input);
  if (
    !/^[a-zA-Z0-9_-]+$/.test(parsed.runId) ||
    parsed.endChapter < parsed.startChapter ||
    (input.mode && input.mode !== "trial")
  )
    throw new AppError("input.invalid", "请检查连写编号、起止章和试读模式");
  return parsed;
}
export function conflict(message: string): never {
  throw new AppError("storage.conflict", message);
}
export function digest(value: unknown) {
  return sha256(JSON.stringify(value));
}
export const serialPath = (work: string, ...parts: string[]) =>
  resolveResourcePathAsync(work, "serial", ...parts);
export async function names(work: string, dir: string) {
  const root = await serialPath(work, dir);
  try {
    return (await readdir(root)).filter((x) => x.endsWith(".json")).sort();
  } catch (err) {
    if (isEnoent(err)) return [];
    throw err;
  }
}
function runHash(run: SerialRun) {
  return digest({ ...run, revision: "" });
}
export async function saveRun(work: string, run: SerialRun) {
  run.updatedAt = systemClock.iso();
  const normalized = runSchema(run);
  run.revision = runHash(normalized);
  await atomicWrite(
    await serialPath(work, "runs", `${run.runId}.json`),
    JSON.stringify(run, null, 2),
  );
  return run;
}
export async function readSerial(work: string, runId?: string): Promise<SerialRun | undefined> {
  if (runId === undefined) return (await listSerial(work))[0];
  const run = await readJson(await serialPath(work, "runs", `${runId}.json`), runSchema);
  if (!run) return;
  if (run.runId !== runId || runHash(run) !== run.revision || run.branches.length !== run.versions)
    conflict("连写断点损坏或版本不一致，请核对历史记录");
  settings(run);
  for (const [i, b] of run.branches.entries()) {
    if (
      b.branchId !== `${runId}-v${i + 1}` ||
      b.version !== i + 1 ||
      b.steps.some((s, j) => s.position !== run.startChapter + j || s.position > run.endChapter)
    )
      conflict("分支章序或标识已失效");
  }
  return run;
}
export async function listSerial(work: string): Promise<SerialRun[]> {
  const runs = await Promise.all(
    (await names(work, "runs")).map((n) => readSerial(work, n.slice(0, -5))),
  );
  return runs
    .filter((r): r is SerialRun => !!r)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
export async function getBranch(work: string, branchId: string) {
  const match = /^([\w-]+)-v\d+$/.exec(branchId);
  const run = match && (await readSerial(work, match[1]));
  const branch = run?.branches.find((b) => b.branchId === branchId);
  if (!run || !branch) conflict("连写分支不存在，请重新选择");
  return { run, branch };
}
