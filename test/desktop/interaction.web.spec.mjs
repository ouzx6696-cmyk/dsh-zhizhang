/** 独立真实 Web 工作台；临时目录内通过正式命令重存候选，不需要模型、用户作品或远程服务。 */
import { expect, test } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { ensureDockOpen, ensureShelfOpen } from "./helpers.mjs";
import { assertNoDuplicateTestIds } from "./invariants.mjs";

const first = "天亮之前，邮局门口来了一位送信人。";
const original = [first, "信封里没有邮票。", "他站在雪地里，敲了三下门。"].join("\n\n");
const passcode = "interaction-test-local";
let server, root, work, chapter;
const errors = [];
const rpc = "**/api/rpc/workbench.call";
const command = (req) => req.postDataJSON().args[0];
const onCommand = (name) => (req) =>
  req.url().endsWith("/api/rpc/workbench.call") && command(req).command === name;

test.beforeEach(async ({ page }) => {
  root = await mkdtemp(path.join(tmpdir(), "zz-interaction-"));
  const entry = path.resolve("apps/desktop/out/server/web-server.mjs");
  const { startWebPreviewServer } = await import(pathToFileURL(entry).href);
  server = await startWebPreviewServer({
    host: "127.0.0.1",
    port: 0,
    passcode,
    stateRoot: path.join(root, "state"),
    workspaceRoot: path.join(root, "books"),
  });
  const tid = (id) => page.getByTestId(id);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + server.server.address().port);
  await tid("web-passcode-input").fill(passcode);
  await tid("web-passcode-submit").click();
  await expect(tid("model-status")).toBeVisible();
  await expect(tid("source-editor-input")).toBeVisible();
  await ensureShelfOpen(page, expect);
  await tid("view-hub").click();
  await tid("trial-open").click();
  await tid("trial-title").fill("雪中邮局");
  await tid("trial-body").fill(original);
  const get = page.waitForRequest(onCommand("fanqie.chapter.get"));
  await tid("trial-save").click();
  ({ work, chapter } = command(await get).input);
  await expect(tid("source-editor-input")).toHaveValue(original);
});

test.afterEach(async ({ page }) => {
  try {
    if (!page.isClosed()) await assertNoDuplicateTestIds(page);
  } finally {
    await page.close();
    // 每个用例独占临时服务器。先停止监听，再收掉浏览器重载遗留的 HTTP 连接。
    const closing = server?.close();
    server?.server.closeAllConnections();
    await closing;
    if (root) await rm(root, { recursive: true, force: true });
  }
  expect(errors.splice(0)).toEqual([]);
});

async function stage(body, candidateId = "cand-a") {
  const input = { chapterId: chapter, title: "错寄的信", candidateId, body };
  await promisify(execFile)(process.execPath, [
    "--import",
    "./test/support/register-ts.mjs",
    "--input-type=module",
    "-e",
    'import { commands as f } from "@zhizhang/fanqie"; await f.stageCandidateDraft(process.argv[1], JSON.parse(process.argv[2]));',
    work,
    JSON.stringify(input),
  ]);
}

const disk = () => readFile(path.join(work, "chapters", chapter + ".md"), "utf8");

async function preview(page) {
  await page.getByTestId("export-menu").click();
  await page.getByRole("menuitem", { name: /导出 TXT（含草稿预览）/ }).click();
}

async function save(page, body) {
  await page.getByTestId("source-editor-input").fill(body);
  await page.getByTestId("source-editor-save").click();
  await expect(page.locator(".zz-source-status")).toHaveAttribute("data-state", "saved");
}

test("脏稿：导出与出稿检查不走旧版；新章和跳章取消均保留正文、章题和原文件", async ({ page }) => {
  const tid = (id) => page.getByTestId(id);
  const before = await disk();
  const exports = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/rpc/export.save")) exports.push(req.url());
  });
  await tid("chapter-title-input").fill("原章的新名字");
  await tid("source-editor-input").fill("尚未保存的落款。");
  await preview(page);
  await expect(page.getByText(/当前修改还没有保存/).first()).toBeVisible();
  expect(exports).toHaveLength(0);
  await ensureDockOpen(page, expect);
  await tid("companion-tab-preflight").click();
  await expect(tid("preflight-pending")).toBeVisible();
  await expect(tid("companion-copy-clean")).toHaveCount(0);
  await tid("new-chapter").click();
  await tid("new-chapter-title").fill("新章");
  await tid("new-chapter-submit").click();
  await tid("confirm-cancel").click();
  await expect(tid("new-chapter-dialog")).toBeVisible();
  await expect(tid("chapter-item")).toHaveCount(1);
  await expect(tid("chapter-title-input")).toHaveValue("原章的新名字");
  await expect(tid("source-editor-input")).toHaveValue("尚未保存的落款。");
  await tid("new-chapter-submit").click();
  await tid("confirm-ok").click();
  await expect(tid("chapter-item")).toHaveCount(2);
  await expect(page.locator(".zz-rail__work-sub")).toContainText(/2\s*章/);
  await expect(tid("chapter-title-input")).toHaveValue("新章");
  await tid("source-editor-input").fill("在第二章继续。");
  await tid("chapter-item").first().click();
  await tid("confirm-cancel").click();
  await expect(tid("source-editor-input")).toHaveValue("在第二章继续。");
  expect(await disk()).toBe(before);
});

test("保存期间继续输入，刷新后暂存稿只经明确选择恢复，再保存使用上一笔的新版本", async ({
  page,
}) => {
  const tid = (id) => page.getByTestId(id);
  const proceed = Promise.withResolvers();
  const seen = Promise.withResolvers();
  await page.route(rpc, async (route) => {
    if (onCommand("fanqie.chapter.save")(route.request())) {
      seen.resolve();
      await proceed.promise;
    }
    await route.continue();
  });
  await tid("source-editor-input").fill("第一份已保存内容。");
  await tid("source-editor-save").click();
  await seen.promise;
  await tid("source-editor-input").fill("第二份后续修改。");
  await tid("chapter-title-input").fill("新的题目");
  proceed.resolve();
  await expect(page.locator(".zz-source-status")).toHaveAttribute("data-state", "stashed");
  expect(await disk()).toContain("第一份已保存内容。");
  page.once("dialog", async (dialog) => dialog.accept());
  await page.reload();
  await expect(tid("source-editor-input")).toHaveValue("第一份已保存内容。");
  await expect(tid("source-editor-input")).not.toBeEditable();
  await expect(tid("chapter-title-input")).not.toBeEditable();
  await expect(tid("source-editor-save")).toBeDisabled();
  await page.getByRole("button", { name: "丢弃草稿" }).click();
  await tid("confirm-cancel").click();
  await page.getByRole("button", { name: "恢复草稿" }).click();
  await expect(tid("source-editor-input")).toHaveValue("第二份后续修改。");
  await expect(tid("chapter-title-input")).toHaveValue("新的题目");
  await page.keyboard.press("Control+s");
  await expect(page.locator(".zz-source-status")).toHaveAttribute("data-state", "saved");
  expect(await disk()).toContain("第二份后续修改。");
});

test("历史列表：切换后旧详情立刻失效，较晚的回答不能抢回当前版本", async ({ page }) => {
  const tid = (id) => page.getByTestId(id);
  await save(page, "第二版，窗上有一只鸟。");
  await save(page, "第三版，脚边有一道划痕。");
  await ensureDockOpen(page, expect);
  await tid("inspector-tab-history").click();
  const snapshots = page.locator(".zz-companion__hist-btn");
  await expect(snapshots).toHaveCount(2);
  await expect(tid("companion-history-restore")).toBeVisible();
  const proceed = Promise.withResolvers();
  const seen = Promise.withResolvers();
  let held = false;
  await page.route(rpc, async (route) => {
    const req = route.request();
    if (onCommand("fanqie.chapter.history")(req) && command(req).input.snapshot && !held) {
      held = true;
      seen.resolve();
      await proceed.promise;
      await route.continue();
    } else await route.continue();
  });
  await snapshots.nth(1).click();
  await seen.promise;
  await expect(tid("companion-history-restore")).toHaveCount(0);
  await snapshots.first().click();
  await expect(tid("companion-history-restore")).toBeVisible();
  const current = await page.locator(".zz-companion__hist-preview").innerText();
  const late = page.waitForResponse((res) => onCommand("fanqie.chapter.history")(res.request()));
  proceed.resolve();
  await late;
  await expect(page.locator(".zz-companion__hist-preview")).toHaveText(current, {
    useInnerText: true,
  });
  await tid("source-editor-input").fill("尚未保存的第四版。");
  await tid("companion-history-restore").click();
  await expect(page.getByText(/当前修改还没有保存/).first()).toBeVisible();
  await expect(tid("confirm-ok")).toHaveCount(0);
  expect(await disk()).toContain("第三版");
});

test("候选 A 同名合法重存 B：拒绝旧采纳、复核再采纳、实际下载预览，并保护脏稿不撤回", async ({
  page,
}) => {
  const tid = (id) => page.getByTestId(id);
  const before = await disk();
  await stage("邮戳甲，候选版本甲。");
  await page.reload();
  await tid("center-compare-tab").click();
  await expect(tid("compare-candidate")).toContainText("邮戳甲");
  await stage("邮戳乙，候选版本乙。");
  await tid("compare-adopt").click();
  await expect(tid("compare-reload")).toBeVisible();
  expect(await disk()).toBe(before);
  await tid("compare-reload").click();
  await expect(tid("compare-candidate")).toContainText("邮戳乙");
  await tid("compare-adopt").click();
  await expect(tid("source-editor-input")).toHaveValue(/邮戳乙/);
  await expect(tid("center-compare-tab")).toHaveCount(0);
  expect(await disk()).toContain("邮戳乙");
  const download = page.waitForEvent("download");
  await preview(page);
  const text = await readFile(await (await download).path(), "utf8");
  expect(text).toContain("邮戳乙");
  expect(text).not.toContain("邮戳甲");
  await tid("source-editor-input").fill("采纳后的新修改。");
  await tid("adopt-undo-btn").click();
  await expect(page.getByText(/当前修改还没有保存/).first()).toBeVisible();
  await expect(tid("source-editor-input")).toHaveValue("采纳后的新修改。");
  expect(await disk()).toContain("邮戳乙");
  await tid("source-editor-input").fill("邮戳乙，候选版本乙。");
  await tid("adopt-undo-btn").click();
  await expect(tid("source-editor-input")).toHaveValue(original);
  await expect(tid("adopt-undo-btn")).toHaveCount(0);
  expect(await disk()).toContain(first);
});

test("方向键只移焦；多路线驳回切换、部分采纳走一次事务，不重复待审", async ({ page }) => {
  const tid = (id) => page.getByTestId(id);
  await stage("旧支线的封面。");
  await stage(
    ["风雪过后，屋檐下挂着一串冰。", "信封里没有邮票。", "新支线把信塞进门缝。"].join("\n\n"),
    "cand-b",
  );
  await page.reload();
  await expect(tid("center-compare-tab")).toBeVisible();
  await tid("view-writing").focus();
  await page.keyboard.press("End");
  await expect(tid("center-compare-tab")).toBeFocused();
  await expect(tid("view-writing")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(tid("compare-candidate")).toContainText("旧支线");
  await tid("compare-route-0").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tid("compare-route-1")).toBeFocused();
  await expect(tid("compare-route-0")).toHaveAttribute("aria-selected", "true");
  await tid("compare-discard").click();
  await expect(tid("compare-candidate")).toContainText("新支线");
  const keep = page.getByRole("button", { name: "保留原文" }).first();
  await keep.click();
  await expect(keep).toHaveAttribute("aria-pressed", "true");
  const writes = [];
  page.on("request", (req) => {
    if (
      req.url().endsWith("/api/rpc/workbench.call") &&
      /chapter.save|candidate.accept|candidate.reject/.test(command(req).command)
    )
      writes.push(command(req));
  });
  await tid("compare-merge-partial").click();
  await expect(tid("source-editor-input")).toHaveValue(/新支线/);
  expect(writes.map((w) => w.command)).toEqual(["fanqie.candidate.accept"]);
  expect(writes[0].input.mergedBody).toContain(first);
  const result = await disk();
  expect(result).toContain(first);
  expect(result).toContain("新支线");
  await page.reload();
  await expect(tid("source-editor-input")).toHaveValue(/新支线/);
  await expect(tid("center-compare-tab")).toHaveCount(0);
});

test("正式正文被另一写作进程保存后，旧基线不能采纳；旧暂存必须先对照再恢复", async ({ page }) => {
  const tid = (id) => page.getByTestId(id);
  const external = async (body) => {
    await promisify(execFile)(process.execPath, [
      "--import",
      "./test/support/register-ts.mjs",
      "--input-type=module",
      "-e",
      'import { commands as f } from "@zhizhang/fanqie"; const [work, chapterId, body] = process.argv.slice(1); const {meta} = await f.readChapter(work, chapterId); await f.saveChapter(work, {chapterId,title:"新存稿", body, expectedRevision:meta.revision});',
      work,
      chapter,
      body,
    ]);
  };
  await stage("新候选：不应意外覆盖正文。");
  await page.reload();
  await tid("center-compare-tab").click();
  await expect(tid("compare-official")).toContainText(first);
  await external("外部存档甲。");
  const after = await disk();
  await tid("compare-adopt").click();
  await expect(tid("compare-reload")).toBeVisible();
  expect(await disk()).toBe(after);
  await page.reload();
  await expect(tid("source-editor-input")).toHaveValue("外部存档甲。");
  await tid("source-editor-input").fill("尚未落盘的本机暂存。");
  await expect(page.locator(".zz-source-status")).toHaveAttribute("data-state", "stashed");
  await external("外部存档乙。");
  page.once("dialog", async (dialog) => dialog.accept());
  await page.reload();
  await expect(tid("source-editor-input")).toHaveValue("外部存档乙。");
  await expect(page.getByRole("button", { name: "恢复草稿" })).toHaveCount(0);
  await page.getByRole("button", { name: "对照暂存稿" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "磁盘上的版本已变化" })).toBeVisible();
  await expect(page.getByLabel("当前保存版本")).toHaveValue(/外部存档乙/);
  await expect(page.getByLabel("本机暂存版本")).toHaveValue(/尚未落盘/);
  await page.getByRole("button", { name: "恢复草稿" }).click();
  await expect(tid("source-editor-input")).toHaveValue("尚未落盘的本机暂存。");
  expect(await disk()).toContain("外部存档乙。");
  await page.keyboard.press("Control+s");
  await expect(page.locator(".zz-source-status")).toHaveAttribute("data-state", "saved");
  expect(await disk()).toContain("尚未落盘的本机暂存。");
});

for (const titleOnly of [false, true]) {
  test(
    "双页独立暂存：另一页先保存不清除" + (titleOnly ? "标题" : "正文") + "，重载先核对",
    async ({ page, context }) => {
      const second = await context.newPage();
      try {
        await second.goto(page.url());
        const input = (p) => p.getByTestId("source-editor-input");
        await expect(input(second)).toHaveValue(original);
        const [author, peer] = titleOnly ? [second, page] : [page, second];
        await author.bringToFront();
        const title = "甲页只改章题";
        const note = "甲页的未存正文。";
        if (titleOnly) await author.getByTestId("chapter-title-input").fill(title);
        else await input(author).fill(note);
        await expect(author.locator(".zz-source-status")).toHaveAttribute("data-state", "stashed");
        await peer.bringToFront();
        const b = "乙页另存的新版本。";
        await save(peer, b);
        expect(await disk()).toContain(b);
        // 模拟保存响应先到、SSE 重同步后到。当前页不得因同版本重读而误领另一页的暂存。
        const refreshed = peer.waitForResponse((r) => onCommand("fanqie.snapshot")(r.request()));
        const editor = await input(peer).elementHandle();
        await peer.evaluate(() => window.dispatchEvent(new CustomEvent("zhizhang:sse-reconnect")));
        await refreshed;
        await peer.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        );
        expect(await editor.evaluate((el) => el.isConnected)).toBe(true);
        await expect(input(peer)).toBeEditable();
        await expect(input(peer)).toHaveValue(b);
        await author.bringToFront();
        await expect(author.locator(".zz-source-status")).toContainText("其他页已保存");
        author.once("dialog", (d) => d.accept());
        await author.reload();
        await expect(input(author)).toHaveValue(b);
        await author.getByRole("button", { name: "对照暂存稿" }).click();
        await expect(author.getByLabel("本机暂存版本")).toHaveValue(
          titleOnly ? /甲页只改章题/ : /甲页的未存正文/,
        );
        await author.getByRole("button", { name: "恢复草稿" }).click();
        if (titleOnly) await expect(author.getByTestId("chapter-title-input")).toHaveValue(title);
        else await expect(input(author)).toHaveValue(note);
        expect(await disk()).toContain(b);
      } finally {
        await second.close();
      }
    },
  );
}

test("旧页未编辑也不得下载磁盘上另一版，断号不改变书架和阅读器章号", async ({ page }) => {
  await promisify(execFile)(process.execPath, [
    "--import",
    "./test/support/register-ts.mjs",
    "--input-type=module",
    "-e",
    'import {commands as f} from "@zhizhang/fanqie";const [work,chapterId]=process.argv.slice(1);const {meta}=await f.readChapter(work,chapterId);await f.saveChapter(work,{chapterId,body:"长桥",expectedRevision:meta.revision});await f.saveChapter(work,{chapterId:"ch-003",title:"缺号后的第三章",body:"最后一页"});',
    work,
    chapter,
  ]);
  const downloads = [];
  page.on("download", (item) => downloads.push(item));
  await preview(page);
  await expect(page.getByText(/当前章的磁盘版本已变化/).first()).toBeVisible();
  expect(downloads).toHaveLength(0);
  await page.reload();
  await expect(page.getByTestId("source-editor-input")).toHaveValue("长桥");
  await ensureShelfOpen(page, expect);
  const row = page.locator('[data-testid="chapter-item"][data-chapter-id="ch-003"]');
  await expect(row.locator(".zz-nav-index")).toHaveText("03");
  const search = page.getByTestId("rail-search");
  await search.fill("03");
  await expect(page.getByTestId("chapter-item")).toHaveCount(1);
  await expect(row).toContainText("前缺 1 章");
  await row.click();
  await expect(page.getByTestId("chapter-ordinal")).toHaveText("第 3 章");
  const download = page.waitForEvent("download");
  await preview(page);
  expect(await readFile(await (await download).path(), "utf8")).toContain("最后一页");
});

test("目录筛选、长章题与选区计数不改写已保存正文", async ({ page }) => {
  const tid = (id) => page.getByTestId(id);
  const saved = await disk();
  const filter = tid("rail-search");
  await filter.fill("第 01 章");
  await expect(tid("chapter-item")).toHaveCount(1);
  await filter.press("ArrowDown");
  await expect(tid("chapter-item")).toBeFocused();
  await filter.fill("没有这章");
  await expect(tid("chapter-item")).toHaveCount(0);
  await filter.press("Escape");
  await expect(tid("chapter-item")).toHaveCount(1);
  const title = tid("chapter-title-input");
  await title.fill("很长很长的一章\n横跨两行的篇名，应该能看见最后一个字");
  await expect(title).toHaveValue("很长很长的一章 横跨两行的篇名，应该能看见最后一个字");
  await title.press("Enter");
  await expect(tid("source-editor-input")).toBeFocused();
  await page.keyboard.press("Control+a");
  await expect(tid("editor-word-count")).toHaveText(
    "选中 " + original.replace(/\s/g, "").length + " 字",
  );
  await page.keyboard.press("ArrowRight");
  await expect(tid("editor-word-count")).toHaveText(original.replace(/\s/g, "").length + " 字");
  expect(await disk()).toBe(saved);
});

test("窄屏工作台继续当前作品，筛选可重置，技能检索和键盘标签可用", async ({ page }) => {
  const tid = (id) => page.getByTestId(id);
  await tid("view-hub").click();
  await expect(tid("hub-resume")).toContainText("雪中邮局");
  await page.setViewportSize({ width: 360, height: 800 });
  const fits = () =>
    expect
      .poll(() => page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
  await fits();
  await tid("hub-search").fill("不存在的作品");
  await page.getByRole("button", { name: "清除筛选" }).click();
  await expect(tid("hub-search")).toHaveValue("");
  await tid("hub-open-warehouse").click();
  const tab = tid("warehouse-tab-skills");
  await tab.focus();
  await tab.press("ArrowRight");
  await expect(tid("warehouse-tab-library")).toBeFocused();
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await tid("skill-search").fill("/write");
  await expect(page.locator(".zz-source-row").first()).toContainText("/write");
  await fits();
});
