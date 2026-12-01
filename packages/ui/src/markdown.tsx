import React from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeSanitize from "rehype-sanitize";

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeSanitize];

function isSafeHref(href: string | undefined): boolean {
  if (!href) return false;
  const trimmed = href.trim().toLowerCase();
  return (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("/")
  );
}

function MarkdownView({ text, onLink }: { text: string; onLink?: (href: string) => void }) {
  const components = React.useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        const safe = isSafeHref(href) ? href : undefined;
        if (!safe) return <span>{children}</span>;
        return (
          <a
            href={safe}
            target={onLink ? undefined : "_blank"}
            rel="noopener noreferrer"
            onClick={(event) => {
              if (onLink) {
                event.preventDefault();
                onLink(safe);
              }
            }}
          >
            {children}
          </a>
        );
      },
    }),
    [onLink],
  );
  return (
    <div className="ui-markdown">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        skipHtml
        components={components}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

export const Markdown = React.memo(MarkdownView);
