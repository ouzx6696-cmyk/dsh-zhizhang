import React from "react";
import { Markdown } from "@zhizhang/ui/markdown";

/** 安全渲染 GFM Markdown 逻辑结构预览（复用 @zhizhang/ui sanitize 与链接白名单）。 */
export function MarkdownPreview({
  content,
  className = "",
}: {
  content: string;
  className?: string;
}) {
  return (
    <div className={`zz-md-preview ${className}`.trim()} data-testid="markdown-preview">
      <Markdown text={content} />
    </div>
  );
}
