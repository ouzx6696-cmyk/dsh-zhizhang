import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { APP_VERSION } from "../../packages/core/src/version.ts";

const desktopDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: desktopDir,
  define: { __WB_VERSION__: JSON.stringify(APP_VERSION) },
  plugins: [
    {
      name: "desktop-woff2",
      enforce: "pre",
      transform(code: string, id: string) {
        if (id.includes("/@fontsource/") && id.endsWith(".css"))
          return code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, "");
      },
    },
  ],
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
