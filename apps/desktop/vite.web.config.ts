import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { desktopWoff2Plugin } from "./vite-plugins.ts";

const desktopDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: desktopDir,
  plugins: [desktopWoff2Plugin()],
  server: {
    hmr: false,
    allowedHosts: true,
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
