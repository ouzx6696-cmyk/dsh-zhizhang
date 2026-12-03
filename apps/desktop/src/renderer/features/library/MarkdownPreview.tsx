import React, { Suspense, lazy } from "react";

const Markdown = lazy(() => import("@zhizhang/ui/markdown").then((m) => ({ default: m.Markdown })));

/** 安全渲染 GFM Markdown 逻辑结构预览（按需懒加载 Markdown 依赖，复用 @zhizhang/ui sanitize 与链接白名单）。 */
export function MarkdownPreview({
  content,
  className = "",
}: {
  content: string;
  className?: string;
}) {
  return (
    <div className={`zz-md-preview ${className}`.trim()} data-testid="markdown-preview">
      <Suspense fallback={<pre className="zz-md-preview__fallback">{content}</pre>}>
        <Markdown text={content} />
      </Suspense>
    </div>
  );
}
