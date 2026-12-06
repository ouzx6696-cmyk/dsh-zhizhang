import fs from "node:fs/promises";
import path from "node:path";
import { resolveInsideAsync } from "../fs/sandbox.js";

export type SkillSource = "builtin" | "user" | "workspace" | "external";
export type SkillCompatMode = "native" | "adapted";

export interface SkillDiagnostic {
  dir: string;
  file: string;
  source: SkillSource;
  reason: string;
}

const cmpAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function detectSkillCompatibility(
  source: SkillSource,
  body: string,
  nativeTools?: Iterable<string>,
): SkillCompatMode {
  if (source === "builtin") return "native";
  if (!nativeTools) return "adapted";
  const toolSet: ReadonlySet<string> =
    nativeTools instanceof Set ? nativeTools : new Set(nativeTools);
  if (toolSet.size === 0) return "adapted";
  for (const match of body.matchAll(/\b[a-z][a-z0-9_]+\b/g)) {
    if (toolSet.has(match[0])) return "native";
  }
  return "adapted";
}

/** 提取 SKILL.md 正文中的相对 Markdown 参考链接（过滤外链、锚点与路径穿越）。 */
export function extractMarkdownLinks(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
    const raw = m[1].split("#")[0].split("?")[0].trim();
    if (!raw || /^(?:https?:|mailto:|file:|data:|\/)/i.test(raw)) continue;
    const norm = raw.replace(/\\/g, "/").replace(/^\.\/+/, "");
    if (!norm || norm === "SKILL.md" || norm.startsWith("../") || norm.includes("/../")) continue;
    if (norm.endsWith(".md")) out.add(norm);
  }
  return [...out].sort(cmpAscii);
}

/** 在技能目录内扫描参考文档（兼容 references/ 与任意相对目录如 docs/、rules/）。 */
export async function scanSkillReferences(
  skillDir: string,
  body: string,
  frontmatterRefs: readonly string[],
): Promise<string[]> {
  const found = new Set<string>();
  const walkDir = async (dir: string, prefix: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of [...entries].sort((a, b) => cmpAscii(a.name, b.name))) {
      if (entry.name.startsWith(".")) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walkDir(path.join(dir, entry.name), rel);
      } else if (entry.isFile() && entry.name.endsWith(".md") && rel !== "SKILL.md") {
        found.add(rel);
      }
    }
  };
  await walkDir(skillDir, "");

  for (const link of extractMarkdownLinks(body)) {
    const resolved = await resolveInsideAsync(skillDir, link).catch(() => undefined);
    if (!resolved) continue;
    const st = await fs.stat(resolved).catch(() => undefined);
    if (st?.isFile()) found.add(link);
  }

  if (frontmatterRefs.length > 0) {
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const ref of frontmatterRefs) {
      const clean = ref.replace(/\\/g, "/").replace(/^\.\/+/, "");
      const asUnderRefs = clean.startsWith("references/") ? clean : `references/${clean}`;
      if (found.has(clean) && !seen.has(clean)) {
        ordered.push(clean);
        seen.add(clean);
      } else if (found.has(asUnderRefs) && !seen.has(asUnderRefs)) {
        ordered.push(clean);
        seen.add(asUnderRefs);
      } else if (!seen.has(clean)) {
        ordered.push(clean);
        seen.add(clean);
      }
    }
    for (const extra of [...found].sort(cmpAscii)) {
      if (!seen.has(extra)) {
        const stripped = extra.startsWith("references/")
          ? extra.slice("references/".length)
          : extra;
        if (!seen.has(stripped)) {
          ordered.push(extra);
          seen.add(extra);
        }
      }
    }
    return ordered;
  }

  return [...found]
    .map((p) => (p.startsWith("references/") ? p.slice("references/".length) : p))
    .sort(cmpAscii);
}

const DEFAULT_COMPAT_MAPPINGS = [
  "- 读取作品/章节/设定/素材 → 调用当前模式的只读检索工具",
  "- 起草/修订/规划 → 写入当前模式沙箱暂存工具（勿直接覆写正式稿）",
  "- 质检与核验 → 调用当前模式确定性质量门禁工具",
  "- 正式状态变更与行内局部修改 → 经提案确认卡或局部补丁工具交由作者裁决",
];

/** 为非原生外部 Skill 拼装运行时原子工具映射兼容桥。 */
export function renderCompatBridge(
  skillName: string,
  toolMappingLines: readonly string[] = DEFAULT_COMPAT_MAPPINGS,
  allowedTools?: readonly string[],
): string {
  const declared = allowedTools?.length ? `（原技能声明工具：${allowedTools.join(", ")}）` : "";
  return [
    `## 织章外部技能运行兼容桥：${skillName}`,
    `本技能来自外部/通用技能规范${declared}。若下文出现其他宿主工具名（如 Read/Write/Edit/Bash）或直接修改磁盘文件的描述，请统一映射为以下织章沙箱原子工具，并严守「AI 起草与暂存，作者裁决落盘」边界：`,
    ...toolMappingLines,
    "- 参考文件读取 → 统一调用 `skill_load(skillId, reference)`。",
  ].join("\n");
}
