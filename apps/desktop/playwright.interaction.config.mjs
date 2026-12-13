import fs from "node:fs";
import { chromium, defineConfig } from "@playwright/test";

function resolveBrowserChannel() {
  if (fs.existsSync(chromium.executablePath())) return undefined;
  if (process.platform === "win32") {
    const chromePaths = [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ];
    if (chromePaths.some((p) => fs.existsSync(p))) return "chrome";
    return "msedge";
  }
  return undefined;
}

const channel = resolveBrowserChannel();

// 与现有 web.spec.mjs 隔离；先运行 npm run build。
export default defineConfig({
  testDir: "../../test/desktop",
  testMatch: "interaction.web.spec.mjs",
  outputDir: "../../test-results/interaction",
  workers: 1,
  retries: 0,
  timeout: 45000,
  reporter: "list",
  use: {
    ...(channel ? { channel } : {}),
    ...(process.platform === "linux" ? { launchOptions: { args: ["--no-sandbox"] } } : {}),
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
});
