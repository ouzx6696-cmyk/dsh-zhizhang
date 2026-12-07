import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformSync } from "esbuild";

const TS_EXTS = [".ts", ".tsx", "/index.ts", "/index.tsx", ".js"];

function tryResolveFile(basePath, exts) {
  for (const ext of exts) {
    const candidate = `${basePath}${ext}`;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL;
    if (
      parent?.startsWith("file:") &&
      !parent.includes("/node_modules/") &&
      (specifier.startsWith(".") || specifier.startsWith("file:"))
    ) {
      const cleanSpec = specifier.split(/[?#]/)[0];
      const baseDir = path.dirname(fileURLToPath(parent));
      const target = specifier.startsWith("file:")
        ? fileURLToPath(cleanSpec)
        : path.resolve(baseDir, cleanSpec);

      if (cleanSpec.endsWith(".js") && !fs.existsSync(target)) {
        const hit = tryResolveFile(target.slice(0, -3), [".ts", ".tsx"]);
        if (hit) return { url: pathToFileURL(hit).href, shortCircuit: true };
      } else if (path.extname(target) === "") {
        const hit = tryResolveFile(target, TS_EXTS);
        if (hit) return { url: pathToFileURL(hit).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },

  load(url, context, nextLoad) {
    if (
      url.startsWith("file:") &&
      !url.includes("/node_modules/") &&
      (url.endsWith(".ts") || url.endsWith(".tsx"))
    ) {
      const filePath = fileURLToPath(url);
      const code = fs.readFileSync(filePath, "utf8");
      const result = transformSync(code, {
        loader: url.endsWith(".tsx") ? "tsx" : "ts",
        format: "esm",
        target: "node24",
        sourcefile: filePath,
        sourcemap: "inline",
        jsx: "automatic",
      });
      return { format: "module", source: result.code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
