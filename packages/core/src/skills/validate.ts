import fs from "node:fs/promises";
import path from "node:path";
import { readTextIfExists } from "../fs/read.js";
import { parseSkillDocument } from "./frontmatter.js";

/** 校验单个内置/用户技能包目录：frontmatter、正文非空与 references 完整性。 */
export async function validateSkillDir(
  skillDir: string,
  expectedMode: string,
): Promise<{ ok: true } | { ok: false; problems: string[] }> {
  const problems: string[] = [];
  const dirName = path.basename(skillDir);
  const skillFile = path.join(skillDir, "SKILL.md");
  const raw = await readTextIfExists(skillFile);
  if (raw === undefined) {
    return { ok: false, problems: [`${dirName} 缺少 SKILL.md`] };
  }
  try {
    const parsed = parseSkillDocument(raw, dirName, expectedMode, skillFile);
    if (!parsed.body.trim()) {
      problems.push(`${dirName}/SKILL.md 正文为空`);
    }
    if (parsed.meta.mode !== "any" && parsed.meta.mode !== expectedMode) {
      problems.push(`${dirName}/SKILL.md mode=${parsed.meta.mode} 与预期 ${expectedMode} 不一致`);
    }
    for (const ref of parsed.meta.references) {
      const refPath = path.join(skillDir, "references", ref);
      const sharedPath = path.join(path.dirname(skillDir), "_shared", ref);
      const stat =
        (await fs.stat(refPath).catch(() => undefined)) ??
        (await fs.stat(sharedPath).catch(() => undefined));
      if (!stat?.isFile()) {
        problems.push(`${dirName}/SKILL.md 引用的参考文件不存在：references/${ref}`);
      }
    }
  } catch (err) {
    problems.push(err instanceof Error ? err.message : String(err));
  }
  return problems.length === 0 ? { ok: true } : { ok: false, problems };
}
