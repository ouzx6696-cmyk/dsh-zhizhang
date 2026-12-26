import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { exchange } from "@zhizhang/fanqie";
import { readChapter } from "../../../packages/fanqie/src/commands/chapter.ts";
import { serializeChapterMarkdown } from "../../../packages/fanqie/src/domain/chapter.ts";

test("技能书库导入导出保留正文、提示损失并支持补充包往返", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "zhizhang-exchange-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }));
  const source = path.join(dir, "skill-book");
  await mkdir(path.join(source, "设定"), { recursive: true });
  await mkdir(path.join(source, "大纲"), { recursive: true });
  await mkdir(path.join(source, "正文"), { recursive: true });
  await mkdir(path.join(source, "草稿", "A"), { recursive: true });
  await writeFile(
    path.join(source, "book.yaml"),
    [
      "title: 渡河",
      "genre: 历史权谋",
      "carrier: mobile",
      "rhythm: steady",
      "register: plain",
      "chapter_words: 2200",
      "chapters_dir: 正文",
      "daily_target: 6000",
      "published_chapter: 1",
      "ignore_names: 沈砚,老周",
    ].join("\n"),
  );
  await writeFile(
    path.join(source, "设定", "风味契约.md"),
    [
      "# 风味契约",
      "## 六维风味",
      "叙述目光与实物落点：先看墙面潮痕，再看人手上的旧茧。",
      "本世界活人温度：再穷也要留一块干饼。",
      "读者约定与承诺：答应老周的事必须兑现。",
      "推演、视角与切镜：紧贴沈砚，只在他的知情范围内推演。",
      "对话礼仪与情绪色温：熟人直呼其名，陌生人先称官职。",
      "## 破味词禁区",
      "- 跨语域破味词：手机、扫码",
      "- 语境复核词：倒吸一口凉气",
      "- 豁免词：老周",
      "- 严格风味检查：是",
      "## 冷启动质感锚点",
      "雨落在旧城北墙，沈砚用指节敲了敲青砖。",
    ].join("\n"),
  );
  await writeFile(
    path.join(source, "设定", "人物.md"),
    [
      "# 人物库",
      "## 核心人物",
      "### 沈砚",
      "旧城账房，手稳，怕欠人情。",
      "- 远期演进与未揭底牌：他早已知道北墙后的密室。",
      "## 常驻小人物名录",
      "| 姓名与称呼 | 身份与营生 | 最在乎什么 | 说话与动作特征 |",
      "| 老周 | 更夫 | 夜里能睡个整觉 | 说话慢，爱敲更 |",
    ].join("\n"),
  );
  await writeFile(
    path.join(source, "设定", "作品设定.md"),
    [
      "# 作品设定",
      "## 创作基因",
      "没人肯替沈砚作保，他只能拿旧账换一条生路。",
      "## 世界刻度",
      "运河还未封冻，粮价一日三变。",
      "## 规则与势力",
      "### 北墙暗钥",
      "半枚铜钥，能开旧城账房的密匣。",
      "## 原生样段",
      "### 切片 1（来源：C001）",
      "沈砚把铜钥在袖口擦了擦，才递过柜台。",
    ].join("\n"),
  );
  await writeFile(
    path.join(source, "大纲", "全书规划.md"),
    [
      "# 全书规划",
      "## 全书总盘与卷纲",
      "| 卷次与章区 | 本卷核心看点 | 上卷赢来的条件 | 本卷最大兑现 | 下卷更换玩法的原因 |",
      "| 第1卷 渡河（C001-C002） | 用旧账换生路 | 无 | 拿到北墙钥匙 | 换到粮船 |",
      "## 单卷分幕",
      "| 幕次 | 幕名与章区 | 冲突核心 | 各方原本打算 | 与前幕不同的解法 | 预期留下的后果 |",
      "| 第1幕 旧账（C001-C002） | 账房逼债 | 客商想压价 | 拿旧账反将一军 | 夺回凭据 |",
      "## 单幕幕纲",
      "### 第1幕 旧账（C001-C002）",
      "- 本卷收官：是",
      "- 冲突核心：账房逼债",
      "- 幕初→幕末状态变更合同：欠债 → 拿到凭据",
      "## 单章轻章纲",
      "### C001",
      "- 章题：铜钥",
      "- 核心主戏：沈砚拿旧账逼客商交出铜钥。",
      "- 冲突：客商只肯给一半。",
      "- 章末钩子：密匣上有一道新锁痕。",
      "- 闭合条件与可见结果：铜钥到手，代价是欠老周一顿酒。",
      "- 本场召唤清单：",
      "  - 出场人物：沈砚、老周",
      "  - 动用规则与器物：北墙暗钥",
      "### C002",
      "- 章题：新锁痕",
      "- 核心主戏：沈砚发现密匣的锁痕出自官府。",
      "- 冲突：老周不愿作证。",
      "- 章末钩子：粮船提前靠岸。",
      "- 闭合条件与可见结果：沈砚确认钥匙来源，老周欠下人情。",
    ].join("\n"),
  );
  await writeFile(
    path.join(source, "大纲", "幕次总结.md"),
    ["# 幕次总结", "## 未结伏笔与旧账", "- C001 铜钥背后的旧案"].join("\n"),
  );
  await writeFile(path.join(source, "正文", "C001.md"), "# 第1章 铜钥\n\n沈砚把旧账压在柜台上。\n");
  await writeFile(
    path.join(source, "正文", "C002.md"),
    "# 第2章 新锁痕\n\n密匣上的锁痕比雨还冷。\n",
  );
  await writeFile(path.join(source, "草稿", "A", "C001.md"), "# 第1章 试读\n\n另一版开头。\n");

  const preview = await exchange.previewSkillLibrary(source);
  assert.equal(preview.title, "渡河");
  assert.equal(preview.chapterCount, 2);
  assert.equal(preview.publishedChapter, 1);
  assert.deepEqual(
    preview.chapters.map((c) => c.id),
    ["ch-001", "ch-002"],
  );
  assert.ok(preview.files.some((f) => f.path === "book.yaml"));

  const imported = path.join(dir, "imported");
  const result = await exchange.importSkillLibrary(source, imported, preview.fingerprint);
  assert.equal(result.verified, true);
  assert.equal(result.workPath, imported);
  const doc = await readChapter(imported, "ch-001");
  assert.equal(doc.meta.status, "final");
  assert.match(doc.body, /旧账压在柜台上/);
  const importedMeta = JSON.parse(await readFile(path.join(imported, "work.json"), "utf8"));
  assert.equal(importedMeta.settings.targetWords, 2200);
  assert.equal(importedMeta.writing.chapterLength, undefined);
  assert.equal(importedMeta.writing.flavor.strict, true);
  assert.match(importedMeta.writing.flavor.gaze, /墙面潮痕/);
  assert.match(importedMeta.writing.flavor.warmth, /干饼/);
  assert.match(importedMeta.writing.flavor.camera, /紧贴沈砚/);
  assert.match(importedMeta.writing.flavor.dialogue, /先称官职/);
  assert.match(importedMeta.writing.agreement, /答应老周/);
  const importedPlan = JSON.parse(
    await readFile(path.join(imported, "plan", "structure.json"), "utf8"),
  );
  assert.equal(importedPlan[0].title, "渡河");
  assert.equal(importedPlan[0].acts[0].title, "旧账");

  const exportPreview = await exchange.previewSkillExport(imported, {
    includeDrafts: true,
    supplement: true,
  });
  assert.equal(exportPreview.chapterCount, 2);
  assert.ok(exportPreview.chapters.some((c) => c.id === "C002"));
  const target = path.join(dir, "exported");
  const exported = await exchange.exportSkillLibrary(imported, target, exportPreview.fingerprint, {
    includeDrafts: true,
    supplement: true,
  });
  assert.equal(exported.verified, true);
  assert.match(await readFile(path.join(target, "正文", "C001.md"), "utf8"), /旧账压在柜台上/);
  assert.match(await readFile(path.join(target, "草稿", "A", "C001.md"), "utf8"), /另一版开头/);
  await access(path.join(target + ".zhizhang", "manifest.json"));

  const onlyFinalPreview = await exchange.previewSkillExport(imported, {
    includeDrafts: false,
    supplement: true,
  });
  assert.equal(onlyFinalPreview.chapterCount, 1);
  const onlyFinalTarget = path.join(dir, "only-final");
  await exchange.exportSkillLibrary(imported, onlyFinalTarget, onlyFinalPreview.fingerprint, {
    includeDrafts: false,
    supplement: true,
  });
  await access(path.join(onlyFinalTarget, "正文", "C001.md"));
  await assert.rejects(access(path.join(onlyFinalTarget, "正文", "C002.md")));
  await access(path.join(onlyFinalTarget + ".zhizhang", "chapters", "ch-001.md"));
  await assert.rejects(access(path.join(onlyFinalTarget + ".zhizhang", "chapters", "ch-002.md")));

  const roundtripPreview = await exchange.previewSkillLibrary(target, {
    supplementDir: target + ".zhizhang",
  });
  assert.deepEqual(
    roundtripPreview.chapters.map((c) => c.id),
    ["ch-001", "ch-002"],
  );
  const roundtrip = await exchange.importSkillLibrary(
    target,
    path.join(dir, "roundtrip"),
    roundtripPreview.fingerprint,
    {
      supplementDir: target + ".zhizhang",
      workTitle: "渡河新名",
    },
  );
  assert.equal(roundtrip.verified, true);
  const roundtripDoc = await readChapter(path.join(dir, "roundtrip"), "ch-002");
  assert.equal(roundtripDoc.meta.status, "drafted");
  const roundtripMeta = JSON.parse(
    await readFile(path.join(dir, "roundtrip", "work.json"), "utf8"),
  );
  assert.equal(roundtripMeta.title, "渡河新名");
  assert.equal(roundtripMeta.writing.flavor.strict, true);
  assert.match(roundtripMeta.writing.agreement, /答应老周/);
  assert.equal(roundtripMeta.writing.chapterLength, undefined);

  const manifestPath = path.join(target + ".zhizhang", "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.chapters[0].id = "ch-tampered";
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  await assert.rejects(
    exchange.previewSkillLibrary(target, { supplementDir: target + ".zhizhang" }),
    /补充包章节清单校验失败/,
  );

  const writeBrokenChapter = async (id) => {
    await writeFile(
      path.join(imported, "chapters", `${id}.md`),
      serializeChapterMarkdown({
        meta: { id, title: "异常章", status: "drafted", revision: "rev-test" },
        body: "这一段是不应导出成功的异常章节。",
      }),
    );
  };
  await writeBrokenChapter("C000");
  const zeroPreview = await exchange.previewSkillExport(imported, { includeDrafts: true });
  assert.ok(zeroPreview.blockingReasons.some((reason) => reason.includes("C000")));
  await assert.rejects(
    exchange.exportSkillLibrary(imported, path.join(dir, "bad-c000"), zeroPreview.fingerprint, {
      includeDrafts: true,
    }),
    /C000|无法无损/,
  );
  await rm(path.join(imported, "chapters", "C000.md"));
  await writeBrokenChapter("C001a");
  const suffixPreview = await exchange.previewSkillExport(imported, { includeDrafts: true });
  assert.ok(suffixPreview.blockingReasons.some((reason) => reason.includes("C001a")));
  await rm(path.join(imported, "chapters", "C001a.md"));
});
