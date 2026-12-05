import fs from "node:fs/promises";
import path from "node:path";
import { sha256 } from "../fs/hash.js";
import { readTextIfExists } from "../fs/read.js";
import { parseSkillDocument } from "./frontmatter.js";
import type { SkillRoots } from "./loader.js";

export interface StylePackSummary {
  id: string;
  name: string;
  description: string;
  mode: string;
  source: "builtin" | "user";
  body: string;
  hash: string;
}

const cmpAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export async function listStylePacks(mode: string, roots: SkillRoots): Promise<StylePackSummary[]> {
  const byId = new Map<string, StylePackSummary>();
  const scanStyles = async (stylesDir: string, source: "builtin" | "user") => {
    const entries = await fs.readdir(stylesDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const full = path.join(stylesDir, entry.name);
      const raw = await readTextIfExists(full);
      if (raw === undefined) continue;
      const fallbackId = entry.name.slice(0, -3);
      try {
        const parsed = parseSkillDocument(raw, fallbackId, mode, full);
        if (parsed.meta.mode !== "any" && parsed.meta.mode !== mode) continue;
        byId.set(parsed.meta.id, {
          id: parsed.meta.id,
          name: parsed.meta.name,
          description: parsed.meta.description,
          mode,
          source,
          body: parsed.body,
          hash: sha256(parsed.body),
        });
      } catch {
        // 跳过损坏风格包
      }
    }
  };

  await scanStyles(path.join(roots.builtinDir, "styles"), "builtin");
  if (roots.userDir) {
    await scanStyles(path.join(roots.userDir, "styles"), "user");
    await scanStyles(path.join(roots.userDir, mode, "styles"), "user");
  }
  return [...byId.values()].sort((a, b) => cmpAscii(a.id, b.id));
}

export async function loadStylePack(
  mode: string,
  styleId: string,
  roots: SkillRoots,
): Promise<StylePackSummary | undefined> {
  const key = styleId.trim().toLowerCase();
  if (!key || key === "default") return undefined;
  const packs = await listStylePacks(mode, roots);
  return packs.find((p) => p.id.toLowerCase() === key);
}
