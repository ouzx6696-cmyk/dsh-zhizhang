import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { isAppError } from "@zhizhang/core/errors";
import {
  deleteUserSkill,
  forkBuiltinSkill,
  listSkills,
  listSkillsWithDiagnostics,
  listStylePacks,
  loadSkill,
  parseSkillDocument,
  readSkillRaw,
  readSkillReference,
  renderCompatBridge,
  renderSkillIndex,
  resolveSkillSlot,
  saveUserSkill,
} from "@zhizhang/core/skills";
import { withTempDir } from "../../support/fixtures.mjs";
import { REPO_ROOT } from "../../support/harness.mjs";

test("core/skills 支持 Level-1 索引、Level-2 正文加载、Level-3 参考文档与风格包叠加", async () => {
  const roots = { builtinDir: path.join(REPO_ROOT, "packages/fanqie/skills") };
  const skills = await listSkills("fanqie", roots);
  assert.ok(skills.length >= 8);
  assert.ok(renderSkillIndex(skills).includes("(write-chapter)"));

  const doc = await loadSkill("fanqie", "write-chapter", roots, { stylePack: "urban-fast" });
  assert.equal(doc.id, "write-chapter");
  assert.equal(doc.appliedStyle, "urban-fast");
  assert.ok(doc.body.length > 100);
  assert.ok(doc.body.includes("当前生效垂直风格包"));
  assert.ok(doc.references.length > 0);

  const refOut = await readSkillReference("fanqie", "write-chapter", doc.references[0], roots);
  assert.ok(refOut.text.length > 20);

  await assert.rejects(
    () => readSkillReference("fanqie", "write-chapter", "../outside.md", roots),
    (err) => isAppError(err, "input.invalid"),
  );
  await assert.rejects(
    () => loadSkill("fanqie", "non-existent-skill", roots),
    (err) => isAppError(err, "input.not_found"),
  );

  const packs = await listStylePacks("fanqie", roots);
  assert.ok(packs.length >= 3);
});

test("core/skills 通用兼容层支持块标量/嵌套字段/无头推断、任意相对参考、多根启停与诊断", async () => {
  const parsedYaml = parseSkillDocument(
    [
      "---",
      "name: 社区古言润色",
      "description: |",
      "  第一行描述",
      "  第二行描述",
      "allowed-tools: Read, Write",
      "metadata:",
      "  author: community",
      "  version: 1.0.0",
      "---",
      "",
      "先检查节奏与细节，再出稿。",
    ].join("\n"),
    "community-polish",
    "fanqie",
    "community-polish/SKILL.md",
  );
  assert.equal(parsedYaml.meta.name, "社区古言润色");
  assert.equal(parsedYaml.meta.description, "第一行描述\n第二行描述");
  assert.deepEqual(parsedYaml.meta.allowedTools, ["Read", "Write"]);

  const inferred = parseSkillDocument(
    "# 对话节奏诊断\n\n分析对白推拉感并给出修改意见。\n",
    "dialogue-check",
    "fanqie",
    "dialogue-check/SKILL.md",
    { tolerateMissingFrontmatter: true },
  );
  assert.equal(inferred.meta.name, "对话节奏诊断");
  assert.equal(inferred.meta.compatMode, "inferred");
  assert.match(inferred.meta.description, /分析对白推拉感/);

  await withTempDir("zz-skill-compat-", async (dir) => {
    const builtinDir = path.join(dir, "builtin");
    const extraDir = path.join(dir, "external");
    const wsDir = path.join(dir, "ws-skills");
    const userDir = path.join(dir, "user-skills");
    await fs.mkdir(builtinDir, { recursive: true });
    await fs.mkdir(path.join(extraDir, "ext-skill", "docs"), { recursive: true });
    await fs.mkdir(path.join(extraDir, "broken-skill"), { recursive: true });
    await fs.mkdir(wsDir, { recursive: true });

    await fs.writeFile(
      path.join(extraDir, "ext-skill", "SKILL.md"),
      "# 外部节奏技法\n\n参考 [节奏表](docs/rhythm.md)。\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(extraDir, "ext-skill", "docs", "rhythm.md"),
      "## 短切\n快切收尾。",
      "utf8",
    );
    await fs.writeFile(
      path.join(extraDir, "broken-skill", "SKILL.md"),
      "---\nbad line\n---\nbody",
      "utf8",
    );

    await saveUserSkill(
      userDir,
      "fanqie",
      "imported-pack",
      "---\nname: 导入包\ndescription: 描述\n---\n请阅读 docs/guide.md",
      [{ path: "docs/guide.md", content: "# 指南\n保持自然。" }],
    );

    const roots = {
      builtinDir,
      extraDirs: [extraDir],
      workspaceDir: wsDir,
      userDir,
      disabledIds: new Set(["ext-skill"]),
    };
    const listed = await listSkillsWithDiagnostics("fanqie", roots, { includeDisabled: true });
    assert.equal(listed.diagnostics.length, 1);
    assert.ok(listed.diagnostics[0].dir.endsWith("broken-skill"));

    const ext = listed.skills.find((s) => s.id === "ext-skill");
    assert.equal(ext?.source, "external");
    assert.equal(ext?.enabled, false);
    assert.equal(ext?.compat, "adapted");
    assert.ok(ext?.references.includes("docs/rhythm.md"));

    const activeOnly = await listSkills("fanqie", roots);
    assert.equal(
      activeOnly.some((s) => s.id === "ext-skill"),
      false,
    );

    const enabledRoots = { ...roots, disabledIds: new Set() };
    const refRead = await readSkillReference("fanqie", "ext-skill", "docs/rhythm.md", enabledRoots);
    assert.match(refRead.text, /快切收尾/);
    await assert.rejects(
      () => readSkillReference("fanqie", "imported-pack", "../outside.md", enabledRoots),
      (err) => isAppError(err, "input.invalid"),
    );

    const bridge = renderCompatBridge("外部节奏技法", undefined, ["Read", "Write"]);
    assert.match(bridge, /skill_load/);
    assert.match(bridge, /Read, Write/);

    const docsDir = path.join(extraDir, "ext-skill", "docs");
    await fs.writeFile(path.join(docsDir, "extra.md"), "# 额外技巧\n快节奏转折。", "utf8");
    const nextStamp = new Date(Date.now() + 2000);
    await fs.utimes(docsDir, nextStamp, nextStamp);
    const reloaded = await listSkillsWithDiagnostics("fanqie", enabledRoots);
    assert.ok(
      reloaded.skills.find((s) => s.id === "ext-skill")?.references.includes("docs/extra.md"),
    );

    const sharedBuiltinDir = path.join(dir, "shared-builtin");
    const sharedUserDir = path.join(dir, "shared-user");
    await fs.mkdir(path.join(sharedBuiltinDir, "_shared"), { recursive: true });
    await fs.mkdir(path.join(sharedBuiltinDir, "demo-skill"), { recursive: true });
    await fs.writeFile(
      path.join(sharedBuiltinDir, "_shared", "common.md"),
      "# 共享规范\n只保留单源。",
      "utf8",
    );
    await fs.writeFile(
      path.join(sharedBuiltinDir, "demo-skill", "SKILL.md"),
      "---\nid: demo-skill\nname: 演示技能\ncommand: demo\ndescription: 验证 _shared 共享参考。\nmode: fanqie\nreferences:\n  - common.md\n---\n\n正文指令。",
      "utf8",
    );
    const sharedRoots = { builtinDir: sharedBuiltinDir, userDir: sharedUserDir };
    const sharedRef = await readSkillReference("fanqie", "demo-skill", "common.md", sharedRoots);
    assert.match(sharedRef.text, /只保留单源/);
    const forked = await forkBuiltinSkill(sharedRoots, "fanqie", "demo-skill", "demo-fork");
    assert.deepEqual(forked.references, ["common.md"]);
    const rawFork = await readSkillRaw("fanqie", "demo-fork", sharedRoots);
    assert.match(rawFork.references["common.md"], /只保留单源/);
  });
});

test("core/skills 支持 4 层覆盖、能力槽位、用户技能 CRUD、派生冲突与路径拦截", async () => {
  await withTempDir("zz-skills-crud-", async (dir) => {
    const builtinDir = path.join(REPO_ROOT, "packages/fanqie/skills");
    const userDir = path.join(dir, "user-skills");
    const roots = { builtinDir, userDir };

    // 1. 派生内置技能保留 command 槽位，重名报 conflict，越界报 invalid
    const forked = await forkBuiltinSkill(roots, "fanqie", "write-chapter", "my-chapter");
    assert.equal(forked.source, "user");
    assert.equal(forked.command, "write");
    assert.equal((await loadSkill("fanqie", "/write", roots)).id, "my-chapter");
    await assert.rejects(forkBuiltinSkill(roots, "fanqie", "write-chapter", "my-chapter"), (err) =>
      isAppError(err, "storage.conflict"),
    );
    await deleteUserSkill(userDir, "fanqie", "my-chapter");

    // 2. 4 层来源优先级：user > workspace > external > builtin
    const extDir = path.join(dir, "ext-skills");
    const wsDir = path.join(dir, "ws-skills");
    await saveUserSkill(
      extDir,
      "fanqie",
      "aa-ext",
      "---\nid: aa-ext\nname: 外部写作\ncommand: /write\nmode: fanqie\n---\n\n外部覆盖",
    );
    await saveUserSkill(
      wsDir,
      "fanqie",
      "mm-ws",
      "---\nid: mm-ws\nname: 随书写作\ncommand: /write\nmode: fanqie\n---\n\n随书覆盖",
    );
    await saveUserSkill(
      userDir,
      "fanqie",
      "zz-user",
      "---\nid: zz-user\nname: 用户写作\ncommand: /write\nmode: fanqie\n---\n\n用户覆盖",
    );
    const fullRoots = {
      builtinDir,
      extraDirs: [path.join(extDir, "fanqie")],
      workspaceDir: path.join(wsDir, "fanqie"),
      userDir,
    };
    assert.equal((await resolveSkillSlot("fanqie", "write", fullRoots))?.id, "zz-user");
    await deleteUserSkill(userDir, "fanqie", "zz-user");
    assert.equal((await resolveSkillSlot("fanqie", "write", fullRoots))?.id, "mm-ws");
    assert.equal(
      (
        await resolveSkillSlot("fanqie", "write", {
          builtinDir,
          extraDirs: [path.join(extDir, "fanqie")],
        })
      )?.id,
      "aa-ext",
    );
    assert.equal((await resolveSkillSlot("fanqie", "write", { builtinDir }))?.id, "write-chapter");

    // 3. id === command 的内置技能被用户派生后不被 builtin 精确 id 截胡
    const ttRoots = { builtinDir: path.join(REPO_ROOT, "packages/toutiao/skills"), userDir };
    const ttForked = await forkBuiltinSkill(ttRoots, "toutiao", "tt-write", "my-tt-write");
    assert.equal(ttForked.command, "tt-write");
    assert.equal((await loadSkill("toutiao", "tt-write", ttRoots)).id, "my-tt-write");
    await deleteUserSkill(userDir, "toutiao", "my-tt-write");

    // 4. 用户自定义读写删与路径穿越拦截
    const customMd = [
      "---",
      "id: custom-hook",
      "name: 钩子特训",
      "command: /custom-hook",
      "mode: fanqie",
      "description: 专门打磨章末强钩子的自定义技能",
      "---",
      "",
      "# 钩子特训流程",
      "每次检查章末最后三句的悬念张力。",
    ].join("\n");
    await saveUserSkill(userDir, "fanqie", "custom-hook", customMd);
    assert.ok(
      (await readSkillRaw("fanqie", "custom-hook", roots)).content.includes("钩子特训流程"),
    );
    assert.ok((await listSkills("fanqie", roots)).some((s) => s.id === "custom-hook"));
    await assert.rejects(saveUserSkill(userDir, "fanqie", "../escape", customMd), (err) =>
      isAppError(err, "input.invalid"),
    );
    assert.equal(await deleteUserSkill(userDir, "fanqie", "custom-hook"), true);
    assert.equal(
      (await listSkills("fanqie", roots)).some((s) => s.id === "custom-hook"),
      false,
    );
  });
});

test("技能整包安装校验引用、拒绝覆盖，失败不换包且可恢复上一版", async () => {
  await withTempDir("zz-pack-", async (root) => {
    const raw =
      "---\nid: winter\nmode: fanqie\nname: 冬日\ndescription: 描写初雪\nreferences:\n  - snow.md\n---\n\n";
    const save = (op, text, refs = []) =>
      saveUserSkill(root, "fanqie", "winter", raw + text, refs, undefined, op);
    const current = path.join(root, "fanqie", "winter");
    const read = () => fs.readFile(path.join(current, "SKILL.md"), "utf8");
    const ref = { path: "references/snow.md", content: "清晨" };
    await assert.rejects(save("install", "初雪"), /缺少技能参考/);
    await save("install", "初雪", [ref]);
    await assert.rejects(save("install", "重复", [ref]), /已存在/);
    await assert.rejects(save("edit", "坏包", [ref, { path: "../escape.md", content: "无效" }]));
    assert.equal(await read(), raw + "初雪");
    await save("edit", "雪停", [{ ...ref, content: "黄昏" }]);
    await save("restore", "");
    assert.equal(await read(), raw + "初雪");
    assert.equal(await fs.readFile(path.join(current, ref.path), "utf8"), "清晨");
    await deleteUserSkill(root, "fanqie", "winter");
    await assert.rejects(save("restore", ""), /没有可恢复/);
  });
});
