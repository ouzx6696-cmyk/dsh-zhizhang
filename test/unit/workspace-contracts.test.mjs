import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { importTs } from "../support/ts-loader.mjs";

const { FORMAT_VERSION } = await importTs("packages/core/src/paths.ts");
const { APP_VERSION } = await importTs("packages/core/src/version.ts");
const { loadProfile, methodFor } = await importTs("packages/core/src/methods/index.ts");

const ROOT = process.cwd();
const BUILTIN_FANQIE_PROFILES = path.join(ROOT, "packages/fanqie/profiles");

test("workspace packages, APP_VERSION, and FORMAT_VERSION stay aligned", () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(rootPkg.name, "zhizhang");
  assert.equal(rootPkg.version, APP_VERSION);
  assert.equal(FORMAT_VERSION, "zhizhang/3.0");
  assert.deepEqual(rootPkg.workspaces, ["apps/*", "packages/*"]);

  for (const pkgDir of [
    "packages/core",
    "packages/fanqie",
    "packages/toutiao",
    "packages/workbench",
    "packages/ui",
    "apps/desktop",
  ]) {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, pkgDir, "package.json"), "utf8"));
    assert.equal(pkg.version, APP_VERSION, `${pkgDir} version mismatch`);
    assert.ok(pkg.name.startsWith("@zhizhang/"), `${pkgDir} name must start with @zhizhang/`);
  }
});

test("core package declares zero external dependencies and root package has no runtime dependencies", () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(rootPkg.dependencies, undefined, "root package.json should not hold runtime deps");

  const corePkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, "packages/core/package.json"), "utf8"),
  );
  assert.equal(corePkg.dependencies, undefined, "@zhizhang/core must stay zero-dependency");
});

test("stage-map.json exists and references valid markdown files for both modes", () => {
  for (const mode of ["fanqie", "toutiao"]) {
    const mapPath = path.join(ROOT, "packages", mode, "profiles/default/stage-map.json");
    assert.equal(fs.existsSync(mapPath), true, `Missing ${mapPath}`);
    const parsed = JSON.parse(fs.readFileSync(mapPath, "utf8"));
    for (const [stage, spec] of Object.entries(parsed)) {
      for (const take of spec.take) {
        const mdPath = path.join(ROOT, "packages", mode, "profiles/default", take.file);
        assert.equal(fs.existsSync(mdPath), true, `${stage} references missing ${take.file}`);
      }
    }
  }
});

test("fanqie default profile injects pace-aware methods with zero missing sections and zero truncations", async () => {
  const profile = await loadProfile("fanqie", "default", { builtinDir: BUILTIN_FANQIE_PROFILES });
  assert.equal(profile.id, "default");

  const reviseMethod = methodFor(profile, "fanqie.chapter.revise");
  assert.ok(reviseMethod.text.includes("二阶 AI 腔"), "revise 阶段应包含二阶 AI 腔诊断规范");
  assert.ok(reviseMethod.text.includes("一阶 AI 腔"), "revise 阶段应包含一阶 AI 腔诊断规范");

  const fastReview = methodFor(profile, "fanqie.chapter.review", { pace: "fast" });
  assert.ok(
    fastReview.text.includes("番茄快爽与打脸文五项专属审改"),
    "快爽档 review 阶段应包含番茄快爽五项专属审改",
  );
  const steadyReview = methodFor(profile, "fanqie.chapter.review", { pace: "steady" });
  assert.ok(
    !steadyReview.text.includes("番茄快爽与打脸文五项专属审改"),
    "稳推档 review 阶段不应混入快爽打脸专属条款",
  );

  const selectMethod = methodFor(profile, "fanqie.chapter.select");
  assert.ok(selectMethod.text.includes("盲评"), "select 阶段应包含双稿盲评口径");

  const conceptMethod = methodFor(profile, "fanqie.book.concept");
  assert.ok(conceptMethod.text.includes("脑洞"), "book.concept 阶段应挂载 genres.md 题材表");
  assert.ok(conceptMethod.text.includes("战神"), "book.concept 阶段应覆盖六大题材节奏基准");
  assert.ok(conceptMethod.text.includes("女频"), "book.concept 阶段不得截断 genres.md 后半段");

  const structureMethod = methodFor(profile, "fanqie.book.structure");
  assert.ok(
    structureMethod.text.includes("开篇与前段要交出什么"),
    "structure 阶段应挂载 platform.md 开篇基准",
  );

  const fastDraft = methodFor(profile, "fanqie.chapter.draft", { pace: "fast" });
  assert.ok(fastDraft.text.includes("移动端"), "快爽档 draft 阶段应注入快爽手艺与移动端自检");
  assert.ok(!fastDraft.text.includes("安静章保留心理"), "快爽档 draft 不应混入慢燃安静章示范");

  const slowDraft = methodFor(profile, "fanqie.chapter.draft", { pace: "slow" });
  assert.ok(
    slowDraft.text.includes("安静章保留心理"),
    "慢燃档 draft 阶段应注入证据边界与安静章示范",
  );
  assert.ok(!slowDraft.text.includes("快爽核心手艺八维走读"), "慢燃档 draft 不应混入快爽打脸表");

  for (const stage of Object.keys(profile.stageMap)) {
    for (const pace of ["fast", "steady", "slow"]) {
      const res = methodFor(profile, stage, { pace });
      assert.deepEqual(
        res.omitted,
        [],
        `fanqie:${stage}(${pace}) 不应存在缺失或静默截断：${res.omitted.join(", ")}`,
      );
    }
  }

  const toutiaoProfile = await loadProfile("toutiao", "default", {
    builtinDir: path.join(ROOT, "packages/toutiao/profiles"),
  });
  for (const stage of Object.keys(toutiaoProfile.stageMap)) {
    const res = methodFor(toutiaoProfile, stage, { draftTrack: "story", vertical: "民生社保" });
    assert.deepEqual(
      res.omitted,
      [],
      `toutiao:${stage} 不应存在缺失或静默截断：${res.omitted.join(", ")}`,
    );
  }
});
