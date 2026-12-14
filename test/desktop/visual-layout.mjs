/**
 * 独立视觉回归：先从仓库根目录运行 npm run build，再 node test/desktop/visual-layout.mjs。
 * 默认 Playwright Chromium，无落盘截图；可设置 ZZ_VISUAL_CHROMIUM 指定浏览器可执行文件，
 * ZZ_VISUAL_SHOTS 指定截图目录。仅在临时本机 Web 工作区内建稿，不调用模型。
 */
import { chromium, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { startWebPreviewServer } from "../../apps/desktop/out/server/web-server.mjs";
import {
  attachPageErrorGuard,
  ensureDockOpen,
  ensureShelfOpen,
  dismissCompactDockOverlay,
} from "./helpers.mjs";

const home = await mkdtemp(path.join(tmpdir(), "zz-visual-"));
const passcode = randomUUID();
const shots = process.env.ZZ_VISUAL_SHOTS;
const errors = [];
let server, browser, page;
const tid = (id) => page.getByTestId(id);
const shot = async (name) => {
  if (shots)
    await page.screenshot({ path: path.join(shots, name + ".png"), animations: "disabled" });
};
const viewport = async (width) => {
  await page.setViewportSize({ width, height: width < 700 ? 844 : 900 });
  await page.evaluate(
    () =>
      new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
};

async function setup() {
  if (shots) await mkdir(shots, { recursive: true });
  const stateRoot = path.join(home, "state");
  const workspaceRoot = path.join(home, "workspace");
  await Promise.all([mkdir(stateRoot), mkdir(workspaceRoot)]);
  server = await startWebPreviewServer({
    host: "127.0.0.1",
    port: 0,
    passcode,
    stateRoot,
    workspaceRoot,
  });
  const extraArgs = process.platform === "linux" ? ["--no-sandbox"] : [];
  if (process.env.ZZ_VISUAL_CHROMIUM) {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.ZZ_VISUAL_CHROMIUM,
      args: extraArgs,
    });
  } else {
    for (const opts of [{}, { channel: "chrome" }, { channel: "msedge" }]) {
      try {
        browser = await chromium.launch({ headless: true, args: extraArgs, ...opts });
        break;
      } catch {
        // 依次回退本机可用浏览器通道
      }
    }
    if (!browser) throw new Error("未找到可用的 Chromium / Chrome / Edge 浏览器通道");
  }
  page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(6500);
  attachPageErrorGuard(page, errors);
  await page.goto("http://127.0.0.1:" + server.server.address().port);
  await tid("web-passcode-input").fill(passcode);
  await tid("web-passcode-submit").click();
  await expect(tid("web-passcode-gate")).toHaveCount(0);
  await expect(tid("model-status")).toBeVisible();
  await ensureShelfOpen(page, expect);
  await tid("target-switch").click();
  await tid("target-menu").getByRole("menuitem", { name: "新建长篇" }).click();
  await tid("new-work-title").fill("雾港档案");
  await tid("new-work-premise").fill("雾夜里的港务档案谜案");
  await tid("new-work-submit").click();
  await expect(tid("target-label")).toContainText("雾港档案");
  await tid("new-chapter").click();
  await tid("new-chapter-title").fill("雾港的最后一封信，寄给二十年后的我与那群队友");
  await tid("new-chapter-submit").click();
  const text = [
    "旧港停航的第三天，陆迟在售票处的柜台底下，摸到一封寄给自己的信。",
    "信封上几枚褪色的邮票搭成了一座桥。邮戳压在桥的正中，墨水洇开，留下一串模糊的数字。",
    "他把信举到灯下，辨出那是一行日期。二十年前的今天。",
    "“你看清楚了？”",
    "柜台另一端的老人把眼镜摘下来，叠好，收进口袋。他伸手指了指墙上挂着的老照片。那时码头还没扩建，轮渡刚靠岸，一群穿着白衬衣的少年站在石阶上，笑着朝镜头挥手。",
    "“那天上船的人里，有你吗？”",
    "陆迟仔细看了又看。他找到了父亲，找到了总在球场边替他们看书包的那条黄狗。照片最右边，还有一个人。",
    "那人侧过身去，一手掩着脸，一手往柜台底下塞着什么。",
  ].join("\n\n");
  await tid("source-editor-input").fill(text);
  await expect(page.locator(".zz-source-status")).toHaveAttribute("data-state", "stashed");
  await shot("1440-stashed");
  await tid("source-editor-save").click();
  await expect(page.locator(".zz-source-status")).toHaveAttribute("data-state", "saved");
  await ensureDockOpen(page, expect);
}

async function dockWidth(width, max) {
  const handle = tid("dock-resize");
  await expect(handle).toHaveAttribute("aria-valuenow", String(width));
  await expect(handle).toHaveAttribute("aria-valuemin", "304");
  if (max) await expect(handle).toHaveAttribute("aria-valuemax", String(max));
  await expect
    .poll(async () => Math.round((await page.locator(".zz-studio__dock").boundingBox()).width))
    .toBe(width);
}

async function checkDock() {
  const handle = tid("dock-resize");
  await dockWidth(356, 560);
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 1, y);
  await dockWidth(357);
  await page.mouse.up();
  await dockWidth(357);
  await handle.press("ArrowLeft");
  await dockWidth(373);
  await handle.press("ArrowRight");
  await dockWidth(357);
  await handle.press("End");
  await dockWidth(304);
  await handle.press("Home");
  await dockWidth(560);
  await viewport(1200);
  await dockWidth(336, 336);
  await viewport(1440);
  await dockWidth(560, 560);
  await handle.dblclick();
  await dockWidth(356);
  await viewport(1439);
  await dockWidth(328);
  await viewport(1680);
  await tid("model-status").click();
  await tid("settings-tab-appearance").click();
  await tid("appearance-layout-fluid").click();
  await page.keyboard.press("Escape");
  await dockWidth(408);
  await handle.press("End");
  await dockWidth(304);
  await handle.press("Enter");
  await dockWidth(408);
  await tid("source-editor-input").focus();
  await shot("1680-fluid");
  console.log(
    "Dock: 1px drag, arrows, Home/End, double-click, Enter, bounds, width preference and 328/356/408 defaults passed",
  );
}

async function noOverflow(selector) {
  const element = page.locator(selector);
  await expect(element).toBeVisible();
  await expect
    .poll(() => element.evaluate((el) => el.scrollWidth - el.clientWidth), {
      message: selector + " overflow",
    })
    .toBeLessThanOrEqual(1);
}

async function alignedPaper(width) {
  await viewport(width);
  if (width < 1200) {
    await dismissCompactDockOverlay(page, expect);
    await expect(tid("dock-resize")).toBeHidden();
  } else {
    await ensureDockOpen(page, expect);
    await noOverflow(".zz-inspector__body");
    await noOverflow(".zz-agent");
  }
  if (width < 960 && (await tid("rail-shelf").isVisible())) await tid("shelf-toggle").click();
  await noOverflow(".zz-centerbar");
  await noOverflow(".zz-statusbar");
  const collisions = await page.locator(".zz-centerbar button").evaluateAll((buttons) => {
    const rects = buttons.map((b) => b.getBoundingClientRect()).filter((b) => b.width && b.height);
    return rects.filter(
      (b, i) =>
        b.left < -1 ||
        b.right > innerWidth + 1 ||
        rects
          .slice(i + 1)
          .some(
            (c) =>
              Math.min(b.right, c.right) - Math.max(b.left, c.left) > 1 &&
              Math.min(b.bottom, c.bottom) - Math.max(b.top, c.top) > 1,
          ),
    ).length;
  });
  expect(collisions, "顶栏按钮相交或超出视口：" + width).toBe(0);
  function measure(el) {
    const css = getComputedStyle(el);
    return {
      left: el.getBoundingClientRect().left + el.clientLeft + parseFloat(css.paddingLeft),
      width: el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight),
    };
  }
  const editor = await tid("source-editor-input").evaluate(measure);
  const overlay = await page.locator(".zz-source-backdrop").evaluate(measure);
  const title = await page.locator(".zz-editor-paper-title-input").evaluate(measure);
  await shot(width + "-edit");
  await tid("source-editor-cancel").click();
  await expect(tid("chapter-body")).toContainText("旧港停航");
  const reader = await page.locator(".zz-reader-body>.zz-manuscript").evaluate(measure);
  console.log(width, { editor, overlay, title, reader });
  for (const item of [overlay, title, reader]) {
    expect(Math.abs(item.width - editor.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(item.left - editor.left)).toBeLessThanOrEqual(1);
  }
  await shot(width + "-read");
  await tid("chapter-edit").click();
  await expect(tid("source-editor-input")).toBeVisible();
}

async function settings() {
  await tid("model-status").click();
  const tabs = tid("settings-tab");
  await expect(tabs).toHaveAttribute("aria-orientation", "horizontal");
  await tid("settings-tab-models").press("ArrowRight");
  await expect(tid("settings-tab-engine")).toHaveAttribute("aria-selected", "true");
  for (const tab of ["engine", "appearance", "workspace", "about", "models"]) {
    await tid("settings-tab-" + tab).click();
    await noOverflow(".zz-settings__panel");
    await shot("390-" + tab);
  }
  await tid("model-add-connection").click();
  await noOverflow(".zz-settings__panel");
  await shot("390-connect");
  await viewport(960);
  await expect(tabs).toHaveAttribute("aria-orientation", "vertical");
  await tid("settings-tab-models").press("ArrowDown");
  await expect(tid("settings-tab-engine")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  console.log(
    "Settings: compact 5 tabs/connection form, vertical and horizontal arrow keys passed",
  );
}

// 仅构造对照/状态样式样本，不模拟真实模型候选或采纳。Canvas 用于解析 CSS 颜色并叠合透明底。
async function checkContrast(theme) {
  const ratios = await page.evaluate(() => {
    const root = document.createElement("div");
    root.style.background = "var(--zz-paper)";
    root.style.position = "fixed";
    root.style.visibility = "hidden";
    const block = document.createElement("div");
    block.className = "zz-hunk-block";
    block.dataset.pick = "official";
    block.dataset.active = "true";
    root.append(block);
    for (const selected of ["false", "true"]) {
      const button = document.createElement("button");
      button.className = "zz-hunk-btn";
      button.setAttribute("aria-pressed", selected);
      block.append(button);
    }
    const status = document.createElement("span");
    status.className = "zz-source-status";
    status.dataset.state = "stashed";
    root.append(status);
    document.body.append(root);
    try {
      const ctx = document.createElement("canvas").getContext("2d");
      function luminance(...layers) {
        for (const layer of layers) {
          ctx.fillStyle = layer;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (c) => c / 255).map((c) =>
          c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
        );
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      const paper = getComputedStyle(root).backgroundColor;
      const ratio = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      function colorRatio(el) {
        const style = getComputedStyle(el);
        if (style.opacity !== "1") throw new Error("对照或暂存状态被整体降透明度");
        const layers = [
          paper,
          getComputedStyle(el.parentElement).backgroundColor,
          style.backgroundColor,
        ];
        return ratio(luminance(...layers), luminance(...layers, style.color));
      }
      const data = [block, ...block.children, status].map(colorRatio);
      const outline = getComputedStyle(block.firstElementChild).borderLeftColor;
      return {
        text: Math.min(...data),
        border: ratio(luminance(paper), luminance(paper, outline)),
      };
    } finally {
      root.remove();
    }
  });
  console.log(theme, "min compare/stashed contrast", ratios);
  expect(ratios.text).toBeGreaterThanOrEqual(4.5);
  expect(ratios.border).toBeGreaterThanOrEqual(3);
}

async function checkLargeText() {
  await tid("model-status").click();
  await tid("settings-tab-appearance").click();
  await tid("appearance-font-size").press("End");
  await page.keyboard.press("Escape");
  const field = tid("source-editor-input");
  const overlay = page.locator(".zz-source-backdrop");
  await expect(field).toHaveCSS("font-size", "24px");
  await expect(overlay).toHaveCSS("font-size", "24px");
  await field.press(process.platform === "darwin" ? "Meta+f" : "Control+f");
  await page.locator(".zz-find-input").first().fill("黄狗");
  await noOverflow(".zz-find");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const range = CSS.highlights?.get("wb-editor-find-active")?.values().next().value;
        return (
          range?.toString() ??
          document.querySelector(".zz-source-backdrop mark[data-current]")?.textContent
        );
      }),
    )
    .toBe("黄狗");
  await expect.poll(() => field.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const editor = document.querySelector(".zz-source-text");
        const mirror = document.querySelector(".zz-source-backdrop");
        return Math.max(
          Math.abs(editor.clientWidth - mirror.clientWidth),
          Math.abs(editor.scrollTop - mirror.scrollTop),
        );
      }),
    )
    .toBeLessThanOrEqual(1);
  await shot("390-night-find");
  await page.keyboard.press("Escape");
  console.log("Large paper: 24px, active search range, mirror scroll and width passed");
}

async function checkReload() {
  await viewport(1440);
  await ensureShelfOpen(page, expect);
  await ensureDockOpen(page, expect);
  await tid("dock-resize").press("ArrowLeft");
  await dockWidth(372);
  await page.reload();
  // 刷新时空工作台可能短暂出现，等待编辑区或可操作的目标作品。
  const card = tid("hub-card").filter({ hasText: "雾港档案" });
  await expect(card.or(tid("workspace")).first()).toBeVisible();
  if (await card.isVisible()) await card.click();
  await expect(tid("workspace")).toBeVisible();
  await ensureDockOpen(page, expect);
  await dockWidth(372);
  console.log("Dock: explicit 372px preference persisted across reload");
}

try {
  await setup();
  console.log("Chromium", browser.version());
  await checkDock();
  for (const width of [1440, 1360, 1200, 1199, 960, 901, 760, 701, 700, 640, 360, 390])
    await alignedPaper(width);
  await settings();
  await viewport(1440);
  await ensureShelfOpen(page, expect);
  await ensureDockOpen(page, expect);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "day");
  await checkContrast("day");
  await tid("theme-toggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  await checkContrast("night");
  await shot("1440-night");
  await viewport(1200);
  await dockWidth(328, 336);
  await shot("1200-night");
  await viewport(390);
  await dismissCompactDockOverlay(page, expect);
  if (await tid("rail-shelf").isVisible()) await tid("shelf-toggle").click();
  await shot("390-night");
  await checkLargeText();
  await checkReload();
  expect(errors).toEqual([]);
} catch (e) {
  if (page && !page.isClosed()) await shot("failure");
  console.error(errors);
  throw e;
} finally {
  await browser?.close();
  await server?.close();
  await rm(home, { recursive: true, force: true });
}
