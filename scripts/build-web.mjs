import path from "node:path";
import {
  buildDocxWorker,
  buildMcpBundle,
  buildServerBundle,
  loadVite,
  repoRoot,
  runTscBuild,
} from "./build-shared.mjs";

if (process.env.ZZ_DOCTOR_CHECKED !== "1") runTscBuild();

const { build: viteBuild } = await loadVite();
await Promise.all([
  viteBuild({ configFile: path.join(repoRoot, "apps/desktop/vite.web.config.ts") }),
  buildServerBundle(),
  buildDocxWorker(),
  buildMcpBundle(),
]);

console.log("织章 Web 预览、MCP 与工作区构建完成");
