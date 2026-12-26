import { chromium, expect, test } from "@playwright/test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fakeModel } from "./fake-model.mjs";
import {
  assertAxeClean,
  attachPageErrorGuard,
  ensureDockOpen,
  ensureShelfOpen,
} from "./helpers.mjs";
import { assertNoDuplicateTestIds } from "./invariants.mjs";

/**
 * Web 预览模式真实浏览器 E2E：
 * 启动打包后的 web-server.mjs，验证口令门禁、SSE 事件流与断线 Last-Event-ID 重放、
 * 首启配置、番茄建书写章、Agent 提案确认卡一键写入、头条流转与无障碍检查。
 */

const PASSCODE = "zhizhang-web-e2e-pass";
const BODY = "海风吹过湿漉漉的青石台阶，林川压低帽檐推开了值班室的铁门。".repeat(16);

function answer(body, user) {
  if (user.includes("WEB-PROPOSE")) {
    const lastRole = body.messages?.at(-1)?.role;
    if (lastRole !== "tool") {
      return {
        tool: {
          name: "propose_mutation",
          input: {
            kind: "bible.upsert",
            bibleEntries: [
              {
                entryType: "entity",
                name: "顾青",
                entityKind: "character",
                summary: "港务局档案员",
                locked: ["绝不透露旧船籍"],
              },
            ],
          },
        },
      };
    }
    return { text: "已整理好「顾青」的人物设定提案，点击确认即可入库。" };
  }
  return { text: "Web 预览模式助手已收到。" };
}

async function launchBrowser() {
  const extraArgs = process.platform === "linux" ? ["--no-sandbox"] : [];
  for (const opts of [{}, { channel: "chrome" }, { channel: "msedge" }]) {
    try {
      return await chromium.launch({ headless: true, args: extraArgs, ...opts });
    } catch {
      // 依次回退本机可用浏览器通道
    }
  }
  throw new Error("未找到可用的 Chromium / Chrome / Edge 浏览器通道");
}

let browser, context, page, model, webServer, baseUrl, stateDir, rootDir;
const pageErrors = [];
const tid = (id) => page.getByTestId(id);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  model = await fakeModel(answer);
  stateDir = await mkdtemp(path.join(tmpdir(), "zz-web-e2e-state-"));
  rootDir = await mkdtemp(path.join(tmpdir(), "zz-web-e2e-root-"));

  const serverEntry = path.resolve("apps/desktop/out/server/web-server.mjs");
  const { startWebPreviewServer } = await import(pathToFileURL(serverEntry).href);
  webServer = await startWebPreviewServer({
    host: "127.0.0.1",
    port: 0,
    passcode: PASSCODE,
    stateRoot: stateDir,
    workspaceRoot: rootDir,
    allowPrivateModelEndpoints: true,
  });
  const address = webServer.server.address();
  const actualPort = typeof address === "object" && address ? address.port : webServer.port;
  baseUrl = `http://127.0.0.1:${actualPort}`;

  browser = await launchBrowser();
  context = await browser.newContext({ viewport: { width: 1360, height: 860 } });
  page = await context.newPage();
  attachPageErrorGuard(page, pageErrors);
});

test.afterAll(async () => {
  await context?.close();
  await browser?.close();
  await webServer?.close();
  await model?.close();
  if (stateDir) await rm(stateDir, { recursive: true, force: true }).catch(() => undefined);
  if (rootDir) await rm(rootDir, { recursive: true, force: true }).catch(() => undefined);
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus && page) {
    await info.attach("web", { body: await page.screenshot(), contentType: "image/png" });
  } else if (page && !page.isClosed()) {
    await assertNoDuplicateTestIds(page);
  }
  expect(pageErrors.splice(0)).toEqual([]);
});

test("(1) 口令门禁拦截错误口令并放行正确口令", async () => {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await expect(tid("web-passcode-gate")).toBeVisible();

  await tid("web-passcode-input").fill("wrong-pass");
  await tid("web-passcode-submit").click();
  await expect(tid("web-passcode-error")).toBeVisible();
  // 浏览器会为故意触发的 401 登录失败输出一条 console error，属于预期行为
  for (let i = pageErrors.length - 1; i >= 0; i--) {
    if (pageErrors[i].includes("401")) pageErrors.splice(i, 1);
  }

  await tid("web-passcode-input").fill(PASSCODE);
  await tid("web-passcode-submit").click();
  await expect(tid("web-passcode-gate")).toHaveCount(0, { timeout: 10_000 });
});

test("(2) Web 模式连接模型并进入已就绪工作台", async () => {
  await expect(tid("model-status")).toBeVisible({ timeout: 10_000 });
  await tid("model-status").click();
  await expect(tid("settings-dialog")).toBeVisible();
  await tid("model-add-connection").click();

  await tid("connection-label").fill("Web假模型");
  await tid("connection-api").selectOption("openai-completions");
  await tid("connection-base-url").fill(model.url);
  await tid("connection-keyless").check();
  await tid("connection-model").fill("fake-web");
  await tid("connection-test").click();
  await expect(tid("connection-result")).toHaveAttribute("data-ok", "true");
  await tid("connection-save").click();

  await page.keyboard.press("Escape");
  await expect(tid("settings-dialog")).toHaveCount(0);
  await expect(tid("model-status")).toHaveAttribute("data-ready", "true");
});

test("免建档试写退出清空，明确保存后生成第一章", async () => {
  await ensureShelfOpen(page, expect);
  await tid("view-hub").click();
  await tid("trial-open").click();
  await tid("trial-body").fill("临时写下的段落");
  await page.getByRole("button", { name: "舍弃并退出" }).click();
  await tid("trial-open").click();
  await expect(tid("trial-body")).toHaveValue("");
  await tid("trial-idea").fill("初雪");
  await tid("trial-generate").click();
  await page.getByRole("button", { name: "采用第 1 段" }).click();
  await expect(tid("trial-body")).toHaveValue(/Web 预览模式助手已收到/);
  await tid("trial-title").fill("冬日来信");
  await tid("trial-body").fill("窗缝里塞进来一封信。");
  await tid("trial-save").click();
  await expect(tid("target-label")).toContainText("冬日来信");
  await expect(tid("chapter-item")).toHaveCount(1);
  await tid("chapter-item").first().click();
  await expect(tid("source-editor-input")).toHaveValue(/窗缝里塞进来一封信/);
});

test("Web 导入本机旧书，按预览的两章保存", async () => {
  await ensureShelfOpen(page, expect);
  await tid("target-switch").click();
  await tid("target-menu").getByRole("menuitem", { name: "新建长篇" }).click();
  await page.getByText("导入旧书接管", { exact: true }).first().click();
  await tid("new-work-title").fill("旧城来信");
  await tid("import-upload").setInputFiles({
    name: "旧城.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("第一章 初雪\n\n" + BODY + "\n\n第二章 黄昏\n\n" + BODY),
  });
  await tid("import-preview-btn").click();
  await expect(tid("import-preview-result")).toBeVisible();
  await tid("new-work-submit").click();
  await expect(tid("target-label")).toContainText("旧城来信");
  await expect(tid("chapter-item")).toHaveCount(2);
});

test("(3) 番茄建书写章 + Agent 提案确认卡一键入库", async () => {
  await ensureShelfOpen(page, expect);
  await tid("target-switch").click();
  await page.getByTestId("target-menu").getByRole("menuitem", { name: "新建长篇" }).click();
  await tid("new-work-title").fill("雾港档案");
  await tid("new-work-premise").fill("雾夜里的港务档案谜案");
  await tid("writing-profile").locator("summary").click();
  await tid("writing-voice").selectOption("冷峻克制");
  await tid("writing-pace").selectOption("slow");
  await tid("new-work-submit").click();
  await expect(tid("target-label")).toContainText("雾港档案");

  await tid("new-chapter").click();
  await tid("new-chapter-title").fill("雾起");
  await tid("new-chapter-submit").click();
  await expect(tid("chapter-item")).toHaveCount(1);

  await expect(tid("source-editor-input")).toBeVisible();
  await tid("source-editor-input").fill(`# 第一章 雾起\n\n${BODY}`);
  await tid("source-editor-save").click();
  await expect(tid("source-editor-input")).toHaveValue(/青石台阶/);
  await tid("source-editor-cancel").click();
  await expect(tid("chapter-body")).toContainText("青石台阶");
  await tid("chapter-edit").click();
  await expect(tid("source-editor-input")).toBeVisible();

  await ensureDockOpen(page, expect);
  await expect(tid("agent-panel")).toBeVisible();
  await expect(tid("agent-phase-strip")).toBeVisible();
  await tid("agent-phase-plan").click();
  await expect(tid("agent-phase-plan")).toHaveAttribute("aria-selected", "true");
  await tid("agent-phase-edit").click();
  await expect(tid("agent-phase-edit")).toHaveAttribute("aria-selected", "true");
  await tid("agent-phase-write").click();
  await expect(tid("agent-quick-write-opening")).toBeVisible();
  await expect(tid("agent-phase-write")).toHaveAttribute("aria-selected", "true");
  // 静墨书案 6.0：1360px 视口下目录、稿纸与统一伴写栏三区共存且可独立开关
  await expect(tid("rail-shelf")).toBeVisible();
  await tid("dock-close").click();
  await expect(tid("agent-panel")).toHaveCount(0);
  await expect(tid("rail-shelf")).toBeVisible();
  await tid("shelf-toggle").click();
  await expect(tid("rail-shelf")).toHaveCount(0);
  await tid("shelf-toggle").click();
  await expect(tid("rail-shelf")).toBeVisible();
  // 验证目录常驻「本书写法」入口
  await tid("nav-writing-profile").click();
  await expect(tid("writing-profile-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tid("writing-profile-dialog")).toHaveCount(0);
  await ensureDockOpen(page, expect);
  await tid("agent-input").fill("WEB-PROPOSE 新增人物顾青");
  await tid("agent-send").click();
  const card = tid("agent-proposal").first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText("顾青");
  await tid("proposal-confirm").first().click();
  await expect(card).toHaveAttribute("data-status", "applied", { timeout: 10_000 });

  const works = await readdir(path.join(rootDir, "长篇"));
  const allEntities = await Promise.all(
    works.map((w) =>
      readFile(path.join(rootDir, "长篇", w, "bible", "bible.json"), "utf8").catch(() => ""),
    ),
  );
  expect(allEntities.some((raw) => raw.includes("顾青"))).toBe(true);

  // 验证双轨出稿自检（轨1 [卫生/...] + 轨2 [生命力/...]）与设定集声线基因卡
  await tid("dock-close").click();
  await tid("source-editor-input").fill(
    `# 第一章 雾起\n\n沈砚推开铁门，指节发白，瞳孔微缩，空气凝固。\n\n${BODY}`,
  );
  await tid("source-editor-save").click();
  await tid("toggle-split-ref").click();
  await expect(tid("split-reference-fanqie")).toBeVisible();
  await expect(tid("companion-preflight-dot")).toBeVisible();
  await tid("companion-tab-preflight").click();
  await expect(tid("companion-preflight-tab")).toBeVisible();
  await expect(tid("preflight-track1")).toContainText("[卫生/first_order_cliche]");
  await expect(tid("preflight-track1-fix")).toBeVisible();
  await expect(tid("preflight-track2")).toBeVisible();

  await tid("view-bible").click();
  await expect(tid("bible-voice-card")).toBeVisible();
  await tid("view-writing").click();
});

test("(4) SSE 事件流携带单调递增数字 id 并支持 Last-Event-ID 断线精准重放", async () => {
  const cookies = await context.cookies(baseUrl);
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const readSseIds = async (lastEventId, minEvents) => {
    const controller = new AbortController();
    const res = await fetch(`${baseUrl}/api/events`, {
      headers: {
        Cookie: cookieHeader,
        ...(lastEventId ? { "Last-Event-ID": String(lastEventId) } : {}),
      },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    const ids = [];
    const deadline = Date.now() + 5000;
    try {
      while (Date.now() < deadline && ids.length < minEvents) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        for (const match of buf.matchAll(/^id:\s*(\d+)\s*$/gm)) {
          const n = Number(match[1]);
          if (!ids.includes(n)) ids.push(n);
        }
      }
    } finally {
      controller.abort();
    }
    return { ids, raw: buf };
  };

  // 从 id=1 开始重放历史环中前序事件（建书、写章、对话流等已产生多条单调事件）
  const first = await readSseIds(1, 2);
  expect(first.ids.length).toBeGreaterThanOrEqual(2);
  expect(first.ids[0]).toBeGreaterThan(1);
  for (let i = 1; i < first.ids.length; i++) {
    expect(first.ids[i]).toBeGreaterThan(first.ids[i - 1]);
  }
  expect(first.raw).toContain("data:");

  // 携带首条 id 断线重连：服务端只重放严格大于该 id 的事件
  const pivotId = first.ids[0];
  const replayed = await readSseIds(pivotId, 1);
  expect(replayed.ids.length).toBeGreaterThanOrEqual(1);
  for (const id of replayed.ids) {
    expect(id).toBeGreaterThan(pivotId);
  }
});

test("(5) Web 模式无障碍扫描：主工作区（日/夜主题）与设置弹窗无 critical/serious 违规", async () => {
  await assertAxeClean(page, expect);

  // 验证切换夜间松烟暗房主题后 body 计算背景色真实切换且同样零无障碍违规
  const dayBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await tid("theme-toggle").click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "night");
  const nightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(nightBg).not.toBe(dayBg);
  await assertAxeClean(page, expect);
  await tid("theme-toggle").click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "day");

  await tid("model-status").click();
  await expect(tid("settings-dialog")).toBeVisible();
  await expect(tid("settings-dialog")).toHaveCSS("opacity", "1");
  await assertAxeClean(page, expect);
  await page.keyboard.press("Escape");
  await expect(tid("settings-dialog")).toHaveCount(0);
});

test("(6) 多版连写与技能书库导入导出入口可用", async () => {
  await ensureShelfOpen(page, expect);
  await tid("view-board").click();
  await expect(tid("open-serial-dialog")).toBeVisible();
  await tid("open-serial-dialog").click();
  await expect(tid("serial-dialog")).toBeVisible();
  await expect(tid("serial-run-id")).toHaveValue(/trial-/);
  await tid("serial-run-id").fill("web-serial-smoke");
  await tid("serial-start").fill("1");
  await tid("serial-end").fill("1");
  await tid("serial-versions").fill("2");
  await page.getByRole("button", { name: "预演" }).click();
  const startSerial = page.getByRole("button", { name: "开始连写" });
  await expect(startSerial).toBeEnabled({ timeout: 10_000 });
  await startSerial.click();
  await expect(tid("serial-result")).toContainText("web-serial-smoke · blocked", {
    timeout: 10_000,
  });
  await expect(tid("serial-result")).toContainText("已有正文或同号章");
  await page.keyboard.press("Escape");
  await expect(tid("serial-dialog")).toHaveCount(0);

  await tid("view-hub").click();
  await tid("hub-import-skill-library").click();
  await expect(tid("skill-exchange-dialog")).toContainText("导入会新建作品副本");
  await page.keyboard.press("Escape");
  await expect(tid("skill-exchange-dialog")).toHaveCount(0);

  await tid("hub-export-skill-library").click();
  await expect(tid("skill-exchange-dialog")).toBeVisible();
  await page.getByRole("button", { name: "预演导出" }).click();
  await expect(tid("skill-exchange-dialog")).toContainText("雾港档案", { timeout: 10_000 });
  await expect(tid("skill-exchange-dialog")).toContainText("章");
  const exportConfirm = page.getByRole("button", { name: "选择位置并导出" });
  await expect(exportConfirm).toBeEnabled();
  const includeDrafts = page.getByLabel("包含草稿");
  await expect(includeDrafts).not.toBeChecked();
  await includeDrafts.check();
  await expect(exportConfirm).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(tid("skill-exchange-dialog")).toHaveCount(0);
});
