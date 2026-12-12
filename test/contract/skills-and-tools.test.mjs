import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  listSkillsWithDiagnostics,
  listStylePacks,
  loadSkill,
  readSkillReference,
} from "@zhizhang/core/skills";
import {
  fanqieSubagentConfigs,
  fanqieTools,
  listBuiltinTechniqueCards,
  SYMPTOM_TECHNIQUE_INDEX,
  TechniqueCardSchema,
} from "@zhizhang/fanqie";
import { toutiaoSubagentConfigs, toutiaoTools } from "@zhizhang/toutiao";
import { REPO_ROOT } from "../support/harness.mjs";

function toolEnumSet(tools, toolName, propName) {
  const tool = tools.find((t) => t.name === toolName);
  assert.ok(tool, `缺少工具定义：${toolName}`);
  const values = tool.jsonSchema?.properties?.[propName]?.enum;
  assert.ok(Array.isArray(values) && values.length > 0, `${toolName}.${propName} 缺少 enum 契约`);
  return new Set(values);
}

async function collectMarkdownFiles(dir) {
  const results = [];
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectMarkdownFiles(full)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      results.push(full);
    }
  }
  return results;
}

test("builtin fanqie and toutiao SKILL.md packs validate cleanly with style overlays and Level-3 references", async () => {
  for (const mode of ["fanqie", "toutiao"]) {
    const roots = { builtinDir: path.join(REPO_ROOT, "packages", mode, "skills") };
    const { skills, diagnostics } = await listSkillsWithDiagnostics(mode, roots);
    assert.ok(skills.length >= 4, `${mode} should have at least 4 skills`);
    assert.equal(diagnostics.length, 0, `${mode} skill diagnostics should be empty`);

    for (const skill of skills) {
      const loaded = await loadSkill(mode, skill.id, roots);
      assert.ok(loaded.body.length > 0, `${skill.id} body should not be empty`);
      for (const ref of loaded.references) {
        const refOut = await readSkillReference(mode, skill.id, ref, roots);
        assert.ok(refOut.text.length > 0, `${skill.id}/${ref} should not be empty`);
      }
    }

    if (mode === "fanqie") {
      assert.equal(skills.length, 9, "fanqie should have 9 upgraded skills");
      const allowedPhases = new Set(["plan", "write", "edit"]);
      for (const skill of skills) {
        assert.ok(
          skill.phase && allowedPhases.has(skill.phase),
          `fanqie skill ${skill.id} 必须声明合法 phase: plan|write|edit（实际：${skill.phase}）`,
        );
      }
      const reviseSkill = skills.find((s) => s.id === "revise-chapter");
      assert.ok(reviseSkill, "缺少 revise-chapter 技能");
      const goldenExamples = reviseSkill.references.filter((r) =>
        /(?:^|\/)examples-[^/]+\.md$/.test(r),
      );
      assert.equal(
        goldenExamples.length,
        4,
        `revise-chapter 应包含 4 份跨题材黄金样章参考（实际：${goldenExamples.join(", ")}）`,
      );
      const styles = await listStylePacks(mode, roots);
      assert.ok(styles.length >= 3, "fanqie should have style packs");
      assert.ok(
        skills.some((s) => s.references.length > 0),
        "fanqie should have Level-3 references",
      );
    }
  }
});

test("builtin fanqie technique library validates dynamically without magic counts", () => {
  const cards = listBuiltinTechniqueCards();
  assert.ok(cards.length > 0);
  for (const [idx, card] of cards.entries()) {
    TechniqueCardSchema(card, `builtin[${idx}]`);
  }
  assert.ok(Object.keys(SYMPTOM_TECHNIQUE_INDEX).length > 0);
});

test("契约防漂移：全仓 SKILL.md 与 references/*.md 引用的工具、kind 与 scope 均真实存在", async () => {
  const fqTools = fanqieTools("lead", { path: "D:/tmp/fq" });
  const ttTools = toutiaoTools("lead", { path: "D:/tmp/tt" });
  assert.ok(fqTools.length > 0);
  assert.ok(ttTools.length > 0);

  const fqKindEnum = toolEnumSet(fqTools, "propose_mutation", "kind");
  const ttKindEnum = toolEnumSet(ttTools, "tt_propose_mutation", "kind");
  const toolScopes = {
    work_read: toolEnumSet(fqTools, "work_read", "scope"),
    chapter_read: toolEnumSet(fqTools, "chapter_read", "scope"),
    bible_query: toolEnumSet(fqTools, "bible_query", "scope"),
    quality_gate: toolEnumSet(fqTools, "quality_gate", "scope"),
    work_search: toolEnumSet(fqTools, "work_search", "scope"),
    tt_read: toolEnumSet(ttTools, "tt_read", "scope"),
    tt_quality_gate: toolEnumSet(ttTools, "tt_quality_gate", "scope"),
  };

  const mdFiles = [
    ...(await collectMarkdownFiles(path.join(REPO_ROOT, "packages/fanqie/skills"))),
    ...(await collectMarkdownFiles(path.join(REPO_ROOT, "packages/toutiao/skills"))),
  ];
  assert.ok(mdFiles.length > 0);

  for (const file of mdFiles) {
    const content = await fs.readFile(file, "utf8");
    const rel = path.relative(REPO_ROOT, file);

    for (const m of content.matchAll(/\bpropose_mutation\([^)]*?\bkind:\s*['"]([a-z._]+)['"]/g)) {
      assert.ok(fqKindEnum.has(m[1]), `${rel} 引用了未注册的 propose_mutation kind=${m[1]}`);
    }
    for (const m of content.matchAll(
      /\btt_propose_mutation\([^)]*?\bkind:\s*['"]([a-z._]+)['"]/g,
    )) {
      assert.ok(ttKindEnum.has(m[1]), `${rel} 引用了未注册的 tt_propose_mutation kind=${m[1]}`);
    }
    for (const [toolName, allowedScopes] of Object.entries(toolScopes)) {
      const re = new RegExp(`\\b${toolName}\\([^)]*?\\bscope:\\s*['"]([a-z_]+)['"]`, "g");
      for (const m of content.matchAll(re)) {
        assert.ok(allowedScopes.has(m[1]), `${rel} 引用了未注册的 ${toolName} scope=${m[1]}`);
      }
    }
  }
});

test("子代理工具白名单均来自已注册工具且严禁递归调用 subagent_run", () => {
  const fanqieRegistered = new Set([
    ...fanqieTools("lead", { path: "D:/tmp/fq" }).map((t) => t.name),
    "skill_load",
  ]);
  for (const cfg of Object.values(fanqieSubagentConfigs())) {
    assert.ok(cfg.allowedTools.length > 0, `fanqie subagent ${cfg.kind} allowedTools 为空`);
    for (const toolName of cfg.allowedTools) {
      assert.notEqual(toolName, "subagent_run", `fanqie ${cfg.kind} 严禁包含 subagent_run`);
      assert.ok(fanqieRegistered.has(toolName), `fanqie ${cfg.kind} 引用了未知工具 ${toolName}`);
    }
  }

  const toutiaoRegistered = new Set([
    ...toutiaoTools("lead", { path: "D:/tmp/tt" }).map((t) => t.name),
    "skill_load",
  ]);
  for (const cfg of Object.values(toutiaoSubagentConfigs())) {
    assert.ok(cfg.allowedTools.length > 0, `toutiao subagent ${cfg.kind} allowedTools 为空`);
    for (const toolName of cfg.allowedTools) {
      assert.notEqual(toolName, "subagent_run", `toutiao ${cfg.kind} 严禁包含 subagent_run`);
      assert.ok(toutiaoRegistered.has(toolName), `toutiao ${cfg.kind} 引用了未知工具 ${toolName}`);
    }
  }
});
