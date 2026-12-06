import AxeBuilder from "@axe-core/playwright";
import { test, expect, _electron as electron } from "@playwright/test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fakeModel } from "./fake-model.mjs";
import { assertNoDuplicateTestIds } from "./invariants.mjs";

/**
 * 桌面端核心旅程（串行共享一个应用实例，状态逐步累积）：
 * (a) 首启引导 → 写作文件夹 → 2-Tier 模型连接；
 * (b) 番茄建书、新建章节、编辑保存、看板；
 * (c) 统一 Agent 指挥舱：写章暂存（draft_stage）→ 产物卡一键对照 → 采纳落盘；
 * (d) 统一 Agent 指挥舱：对话、停止、/技能面板与提案卡（propose_mutation）一键写入设定集；
 * (e) 头条文章 → 草稿 → 状态流转；
 * (f) 无障碍扫描（零 critical/serious 违规）。
 */

const BODY = "雨落在旧码头的铁皮棚上，林川把手电压低，沿着湿滑的台阶往下走。".repeat(20);

function answer(body, user) {
  const lastRole = body.messages?.at(-1)?.role;
  if (user.includes("E2E-WRITE")) {
    if (lastRole !== "tool") {
      return {
        tool: {
          name: "draft_stage",
          input: {
            chapterId: "ch-001",
            title: "夜码头重写",
            body: `夜码头风急雨骤，铁皮棚顶发出沉闷的回响。\n\n${BODY}`,
            routeIndex: 0,
            routeLabel: "快爽强压",
          },
        },
      };
    }
    return { text: "已将「夜码头重写」暂存至候选区，请打开双稿纸对照采纳。" };
  }
  if (user.includes("E2E-PROPOSE")) {
    if (lastRole !== "tool") {
      return {
        tool: {
          name: "propose_mutation",
          input: {
            kind: "bible.upsert",
            bibleEntries: [
              {
                entryType: "entity",
                name: "沈砚",
                entityKind: "character",
                summary: "旧码头守夜人",
                locked: ["绝不背叛林川"],
              },
            ],
          },
        },
      };
    }
    return { text: "已为你整理好「沈砚」的人物设定提案，请确认写入。" };
  }
  if (user.includes("E2E-HOLD")) return { hold: true, text: "我先想一想" };
  return { text: "好的，已读完当前作品。" };
}

let app, page, model, home, root;
const pageErrors = [];
const tid = (id) => page.getByTestId(id);

/** 1200px 以下（如 CI 1024×768 虚拟屏）右栏为抽屉浮层；按需展开或收起遮罩。 */
async function ensureDockOpen() {
  if (
    !(await tid("agent-panel")
      .isVisible()
      .catch(() => false))
  ) {
    await tid("dock-toggle").click();
  }
  await expect(tid("agent-panel")).toBeVisible();
}

async function ensureShelfOpen() {
  if (
    !(await tid("rail-shelf")
      .isVisible()
      .catch(() => false))
  ) {
    await tid("shelf-toggle").click();
  }
  await expect(tid("rail-shelf")).toBeVisible();
}

async function dismissCompactDockOverlay() {
  const backdrop = page.locator(".zz-dock-backdrop");
  if (await backdrop.isVisible().catch(() => false)) {
    await tid("dock-close").click();
    await expect(backdrop).toBeHidden();
  }
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  model = await fakeModel(answer);
  home = await mkdtemp(path.join(tmpdir(), "zz-e2e-state-"));
  root = await mkdtemp(path.join(tmpdir(), "zz-e2e-root-"));
  app = await electron.launch({
    args: [path.resolve("apps/desktop"), ...(process.platform === "linux" ? ["--no-sandbox"] : [])],
    env: { ...process.env, ZHIZHANG_USER_DATA: home, NO_PROXY: "127.0.0.1,localhost" },
  });
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, root);
  page = await app.firstWindow();
  const forcedW = Number(process.env.ZHIZHANG_E2E_WIDTH);
  const forcedH = Number(process.env.ZHIZHANG_E2E_HEIGHT);
  if (forcedW > 0 && forcedH > 0) {
    await app.evaluate(
      ({ BrowserWindow }, { w, h }) => BrowserWindow.getAllWindows()[0]?.setSize(w, h),
      { w: forcedW, h: forcedH },
    );
  }
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });
});

test.afterAll(async () => {
  await app?.close();
  await model?.close();
  if (home) await rm(home, { recursive: true, force: true }).catch(() => undefined);
  if (root) await rm(root, { recursive: true, force: true }).catch(() => undefined);
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus && page) {
    await info.attach("desktop", { body: await page.screenshot(), contentType: "image/png" });
  } else if (page && !page.isClosed()) {
    await assertNoDuplicateTestIds(page);
  }
  expect(pageErrors.splice(0)).toEqual([]);
});

test("(a) 首启引导：选写作文件夹、连接 2-Tier 主模型", async () => {
  await expect(tid("onboarding")).toBeVisible();
  await expect(tid("onboarding-workspace-path")).toHaveAttribute("data-configured", "false");
  await tid("onboarding-choose-workspace").click();
  await expect(tid("onboarding-workspace-path")).toHaveAttribute("data-configured", "true");
  await tid("onboarding-next").click();

  await expect(tid("onboarding-step-model")).toBeVisible();
  await tid("connection-label").fill("本地假模型");
  await tid("connection-api").selectOption("openai-completions");
  await tid("connection-base-url").fill(model.url);
  await tid("connection-keyless").check();
  await tid("connection-model").fill("fake-primary");
  await tid("connection-test").click();
  await expect(tid("connection-result")).toHaveAttribute("data-ok", "true");
  await tid("connection-save").click();

  await expect(tid("onboarding-step-start")).toBeVisible();
  await tid("onboarding-finish").click();
  await expect(tid("onboarding")).toHaveCount(0);
  await expect(tid("model-status")).toHaveAttribute("data-ready", "true");
});

test("(b) 番茄：新建作品、新建章节、编辑保存、看板", async () => {
  await tid("target-switch").click();
  await page.getByTestId("target-menu").getByRole("menuitem", { name: "新建长篇" }).click();
  await expect(tid("new-work-dialog")).toBeVisible();
  await tid("new-work-title").fill("夜航");
  await tid("new-work-premise").fill("雨夜码头的寻人故事");
  await tid("new-work-submit").click();
  await expect(tid("new-work-dialog")).toHaveCount(0);
  await expect(tid("target-label")).toContainText("夜航");

  await tid("new-chapter").click();
  await expect(tid("new-chapter-dialog")).toBeVisible();
  await tid("new-chapter-title").fill("雨夜");
  await tid("new-chapter-submit").click();
  await expect(tid("chapter-item")).toHaveCount(1);
  const chapterId = await tid("chapter-item").first().getAttribute("data-chapter-id");

  await expect(tid("source-editor-input")).toBeVisible();
  await tid("source-editor-input").fill(`# 第一章 雨夜\n\n${BODY}`);
  await tid("source-editor-save").click();
  await expect(tid("source-editor-input")).toHaveValue(/旧码头/);
  await tid("source-editor-cancel").click();
  await expect(tid("chapter-body")).toContainText("旧码头");
  await tid("chapter-edit").click();
  await expect(tid("source-editor-input")).toBeVisible();

  const works = await readdir(path.join(root, "长篇"));
  expect(works.length).toBe(1);
  const saved = await readFile(
    path.join(root, "长篇", works[0], "chapters", `${chapterId}.md`),
    "utf8",
  );
  expect(saved).toContain("旧码头");

  await tid("view-board").click();
  await expect(tid("board")).toBeVisible();
  await tid("board-mode-table").click();
  await expect(tid("board-row")).toHaveCount(1);
  await tid("view-writing").click();
});

test("(c) Agent 写章暂存（draft_stage）→ 产物卡对照 → 采纳落盘", async () => {
  await ensureDockOpen();
  await tid("agent-input").fill("E2E-WRITE 请帮我重写第一章");
  await tid("agent-send").click();

  const artifact = tid("agent-artifact").first();
  await expect(artifact).toBeVisible({ timeout: 20_000 });
  await expect(artifact).toContainText("夜码头重写");

  await tid("agent-artifact-open").first().click();
  await expect(tid("canvas-compare-view")).toBeVisible({ timeout: 10_000 });
  await expect(tid("compare-candidate")).toContainText("夜码头风急雨骤");

  await tid("compare-adopt").click();
  await expect(tid("canvas-compare-view")).toHaveCount(0, { timeout: 10_000 });

  // 采纳后候选稿正式写入章节正文并同步编辑器，且对话面板默认保持作者视图（隐藏底层遥测）
  await expect(tid("source-editor-input")).toHaveValue(/夜码头风急雨骤/);
  await ensureDockOpen();
  await expect(tid("agent-cache-pill")).toHaveCount(0);
  const works = await readdir(path.join(root, "长篇"));
  const chapters = path.join(root, "长篇", works[0], "chapters");
  const files = await readdir(chapters);
  const bodies = await Promise.all(files.map((f) => readFile(path.join(chapters, f), "utf8")));
  expect(bodies.some((b) => b.includes("夜码头风急雨骤"))).toBe(true);
});

test("(d) 统一 Agent 指挥舱：对话、停止、/技能面板与提案卡一键写入设定集", async () => {
  await ensureDockOpen();
  await tid("agent-input").fill("请读一下当前作品");
  await tid("agent-send").click();
  await expect(tid("agent-message").filter({ hasText: "已读完当前作品" })).toBeVisible({
    timeout: 15_000,
  });

  // 触发 / 技能选择面板后清空
  await tid("agent-input").fill("/");
  await expect(tid("agent-slash-popover")).toBeVisible();
  await tid("agent-input").fill("");

  await tid("agent-input").fill("E2E-HOLD 慢慢想");
  await tid("agent-send").click();
  await expect(tid("agent-stop")).toBeVisible();
  await tid("agent-stop").click();
  await expect(tid("agent-busy")).toHaveCount(0, { timeout: 10_000 });

  await tid("agent-input").fill("E2E-PROPOSE 新增人物沈砚");
  await tid("agent-send").click();
  const card = tid("agent-proposal").first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText("沈砚");
  await tid("proposal-confirm").first().click();
  await expect(card).toHaveAttribute("data-status", "applied", { timeout: 10_000 });

  const works = await readdir(path.join(root, "长篇"));
  const entitiesRaw = await readFile(
    path.join(root, "长篇", works[0], "bible", "bible.json"),
    "utf8",
  );
  expect(entitiesRaw).toContain("沈砚");
});

test("(e) 头条：新建文章、编辑草稿、状态流转", async () => {
  await dismissCompactDockOverlay();
  await ensureShelfOpen();
  await tid("target-switch").click();
  await page.getByTestId("target-menu").getByRole("menuitem", { name: "新建头条" }).click();
  await expect(tid("new-article-dialog")).toBeVisible();
  await tid("new-article-submit").click();
  await expect(tid("new-article-dialog")).toHaveCount(0);
  await expect(tid("article-list")).toBeVisible();
  await expect(tid("article-item")).toHaveCount(1);

  await expect(tid("source-editor-input")).toBeVisible();
  await tid("source-editor-input").fill(
    "交了二十年社保，退休才发现少算了一笔\n\n## 先说结论\n\n" + "这笔钱要自己去申请。".repeat(30),
  );
  await tid("source-editor-save").click();
  await expect(tid("source-editor-input")).toHaveValue(/自己去申请/);

  const before = await tid("article-status").innerText();
  const transition = tid("article-transition").first();
  await expect(transition).toBeVisible();
  await transition.click();
  const ok = tid("confirm-ok");
  if (await ok.isVisible().catch(() => false)) await ok.click();
  await expect(tid("article-status")).not.toHaveText(before);
});

test("(f) 无障碍检查：主工作区与设置弹窗无 critical/serious 违规", async () => {
  await dismissCompactDockOverlay();
  const results = await new AxeBuilder({ page }).setLegacyMode(true).analyze();
  const severe = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(severe, JSON.stringify(severe, null, 2)).toEqual([]);

  await tid("model-status").click();
  await expect(tid("settings-dialog")).toBeVisible();
  await expect(tid("settings-dialog")).toHaveCSS("opacity", "1");
  const dialogResults = await new AxeBuilder({ page }).setLegacyMode(true).analyze();
  const dialogSevere = dialogResults.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(dialogSevere, JSON.stringify(dialogSevere, null, 2)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(tid("settings-dialog")).toHaveCount(0);
});
