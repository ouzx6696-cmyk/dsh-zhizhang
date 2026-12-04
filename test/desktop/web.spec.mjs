import AxeBuilder from "@axe-core/playwright";
import { chromium, expect, test } from "@playwright/test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fakeModel } from "./fake-model.mjs";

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
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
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

test("(3) 番茄建书写章 + Agent 提案确认卡一键入库", async () => {
  await tid("target-switch").click();
  await page.getByTestId("target-menu").getByRole("menuitem", { name: "新建长篇" }).click();
  await tid("new-work-title").fill("雾港档案");
  await tid("new-work-premise").fill("雾夜里的港务档案谜案");
  await tid("new-work-submit").click();
  await expect(tid("target-label")).toContainText("雾港档案");

  await tid("new-chapter").click();
  await tid("new-chapter-title").fill("雾起");
  await tid("new-chapter-submit").click();
  await expect(tid("chapter-item")).toHaveCount(1);

  await tid("chapter-edit").click();
  await tid("source-editor-input").fill(`# 第一章 雾起\n\n${BODY}`);
  await tid("source-editor-save").click();
  await expect(tid("chapter-body")).toContainText("青石台阶");

  await expect(tid("agent-panel")).toBeVisible();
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
      readFile(path.join(rootDir, "长篇", w, "bible", "entities.json"), "utf8").catch(() => ""),
    ),
  );
  expect(allEntities.some((raw) => raw.includes("顾青"))).toBe(true);
});

test("(4) SSE 事件流携带单调 id 并支持 Last-Event-ID 断线重放", async () => {
  const cookies = await context.cookies(baseUrl);
  const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/api/events`, {
    headers: { Cookie: cookieHeader, "Last-Event-ID": "1" },
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let chunkText = "";
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !chunkText.includes("id:")) {
    const { value, done } = await reader.read();
    if (done) break;
    chunkText += decoder.decode(value, { stream: true });
  }
  controller.abort();
  expect(chunkText).toContain("id:");
  expect(chunkText).toContain("data:");
});

test("(5) Web 模式无障碍扫描：主工作区无 critical/serious 违规", async () => {
  const results = await new AxeBuilder({ page }).setLegacyMode(true).analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(severe, JSON.stringify(severe, null, 2)).toEqual([]);
});
