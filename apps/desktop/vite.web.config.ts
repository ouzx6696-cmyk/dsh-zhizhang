import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { APP_VERSION } from "../../packages/core/src/version.ts";
import { desktopWoff2Plugin } from "./vite-plugins.ts";

const desktopDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: desktopDir,
  define: { __WB_VERSION__: JSON.stringify(APP_VERSION) },
  plugins: [desktopWoff2Plugin()],
  server: {
    hmr: false,
  },
  build: {
    outDir: path.join(desktopDir, "out", "web"),
    emptyOutDir: true,
    minify: "esbuild",
    cssMinify: "esbuild",
    rollupOptions: {
      input: path.join(desktopDir, "index.html"),
    },
  },
});
