export function desktopWoff2Plugin() {
  return {
    name: "desktop-woff2",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      // Electron/modern browsers support WOFF2; legacy WOFF copies only inflate bundles.
      if (id.includes("/@fontsource/") && id.endsWith(".css")) {
        return code.replace(/,\s*url\([^)]*\.woff\)\s*format\(['"]woff['"]\)/g, "");
      }
      return undefined;
    },
  };
}
