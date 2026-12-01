/**
 * 把桌面层 / 包内 TS 入口用 esbuild 打成一个 ESM 文件再导入（测试专用）。
 * 同一 run 共享 ZHIZHANG_TEST_CACHE 目录下的编译缓存并通过临时文件原子重命名。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const ROOT = process.cwd();
const DEFAULT_OUT_DIR = path.join(
  ROOT,
  "apps",
  "desktop",
  "node_modules",
  ".cache",
  "zhizhang-test",
);
const EXTERNAL = ["electron", "@earendil-works/*", "docx", "undici"];

export async function importBundle(relEntry) {
  const entry = path.resolve(ROOT, relEntry);
  const outDir = process.env.ZHIZHANG_TEST_CACHE
    ? path.join(process.env.ZHIZHANG_TEST_CACHE, "bundle")
    : DEFAULT_OUT_DIR;
  const scopeSalt = process.env.ZHIZHANG_TEST_CACHE ? entry : `${entry}:${process.pid}`;
  const key = createHash("sha256").update(scopeSalt).digest("hex").slice(0, 16);
  const outfile = path.join(outDir, `${path.basename(entry).replace(/\.tsx?$/, "")}-${key}.mjs`);
  if (!fs.existsSync(outfile)) {
    fs.mkdirSync(outDir, { recursive: true });
    const tmpOut = `${outfile}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp.mjs`;
    try {
      await build({
        entryPoints: [entry],
        outfile: tmpOut,
        bundle: true,
        platform: "node",
        format: "esm",
        target: "node24",
        external: EXTERNAL,
        nodePaths: [path.join(ROOT, "apps", "desktop", "node_modules")],
        logLevel: "silent",
        sourcemap: false,
      });
      fs.renameSync(tmpOut, outfile);
    } catch (err) {
      fs.rmSync(tmpOut, { force: true });
      if (!fs.existsSync(outfile)) throw err;
    }
  }
  return import(pathToFileURL(outfile).href);
}
