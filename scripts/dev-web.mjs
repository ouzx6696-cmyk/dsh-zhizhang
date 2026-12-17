import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildDocxWorker,
  buildServerBundle,
  loadVite,
  repoRoot,
  runTscBuild,
} from "./build-shared.mjs";

runTscBuild();

const serverBundle = path.join(repoRoot, "apps/desktop/out/server/web-server.mjs");
await Promise.all([buildServerBundle(serverBundle), buildDocxWorker()]);

const { createServer: createViteServer } = await loadVite();
const vite = await createViteServer({
  configFile: path.join(repoRoot, "apps/desktop/vite.web.config.ts"),
  server: { middlewareMode: true, hmr: false },
  appType: "spa",
});

const { startWebPreviewServer } = await import(pathToFileURL(serverBundle).href);
const preview = await startWebPreviewServer({
  repoRoot,
  host: process.env.ZHIZHANG_WEB_HOST ?? process.env.HOST ?? "127.0.0.1",
  port: Number(
    process.env.ZHIZHANG_WEB_PORT ?? (process.env.APP_URL ? 3000 : (process.env.PORT ?? 3000)),
  ),
  middleware: (req, res, next) => vite.middlewares(req, res, next),
});

console.log(`织章工作台开发服务器运行于 http://${preview.host}:${preview.port}`);

const shutdown = async () => {
  await preview.close();
  await vite.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
