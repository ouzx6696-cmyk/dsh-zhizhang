/** 番茄章节与头条草稿共用的只读稿纸外壳（查找栏、阅读位置、双击进编与底栏状态条）。 */
import React, { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Button, Skeleton } from "@zhizhang/ui/primitives";
import { Manuscript } from "./Manuscript";
import type { ReadingPositionHandle } from "./reading-position";
import { useReaderFind } from "./useReaderFind";

const WHITESPACE = /\s+/g;
const SURROGATE_PAIR = /[\uD800-\uDBFF][\uDC00-\uDFFF]/g;

/** 统计非空白字数（正确处理 UTF-16 代理对，供番茄与头条共享）。 */
export function countNonWhitespaceChars(text: string): number {
  const solid = text.replace(WHITESPACE, "");
  return solid.length - (solid.match(SURROGATE_PAIR)?.length ?? 0);
}

export interface ManuscriptPaneProps {
  className?: string;
  testId?: string;
  barTestId?: string;
  findTestId: string;
  bodyTestId: string;
  lead: React.ReactNode;
  editTrigger: React.ReactNode;
  actions?: React.ReactNode;
  banner?: React.ReactNode;
  footer: React.ReactNode;
  reading: ReadingPositionHandle<HTMLDivElement>;
  jumpLine?: { line: number; nonce: number } | null;
  ready: boolean;
  loading?: boolean;
  text: string;
  kicker?: string;
  title?: string;
  meta?: string[];
  emptyText: string;
  onDoubleClick?: () => void;
}

export function ManuscriptPane({
  className,
  testId,
  barTestId,
  findTestId,
  bodyTestId,
  lead,
  editTrigger,
  actions,
  banner,
  footer,
  reading,
  jumpLine,
  ready,
  loading = false,
  text,
  kicker,
  title,
  meta,
  emptyText,
  onDoubleClick,
}: ManuscriptPaneProps) {
  const find = useReaderFind(reading.body, ready, text);
  const [scrolledPastHead, setScrolledPastHead] = useState(false);

  useEffect(() => {
    setScrolledPastHead(false);
  }, [title, text]);

  useEffect(() => {
    if (!jumpLine || !ready) return;
    const host = reading.body.current;
    if (!host) return;
    const targetIdx = Math.max(0, jumpLine.line - 1);
    let el = host.querySelector<HTMLElement>(`[data-line="${targetIdx}"]`);
    if (!el) {
      const nodes = [...host.querySelectorAll<HTMLElement>("[data-line]")];
      el = nodes.findLast((n) => Number(n.dataset.line) <= targetIdx) ?? nodes[0] ?? null;
    }
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.setAttribute("data-jump-flash", "true");
    const timer = setTimeout(() => el.removeAttribute("data-jump-flash"), 1400);
    return () => {
      clearTimeout(timer);
      el.removeAttribute("data-jump-flash");
    };
  }, [jumpLine, ready, reading.body]);

  return (
    <div className={className ? `zz-reader ${className}` : "zz-reader"} data-testid={testId}>
      <header
        className="zz-bar"
        data-testid={barTestId}
        data-scrolled={scrolledPastHead ? "true" : "false"}
      >
        <div className="zz-bar-lead">{lead}</div>
        <div className="zz-bar-actions">
          <div className="zz-split-group">
            <Button
              size="xs"
              variant="ghost"
              title={W.reader.findHint}
              aria-keyshortcuts="Control+F"
              data-testid={findTestId}
              disabled={!ready}
              onClick={() => find.find.open("find")}
            >
              <Search size={13} aria-hidden="true" />
              {W.reader.find}
            </Button>
            {editTrigger}
          </div>
          {actions ? (
            <>
              <span className="zz-bar-divider" aria-hidden="true" />
              {actions}
            </>
          ) : null}
        </div>
      </header>
      {find.bar}
      {banner}
      <div
        className="zz-reader-body"
        ref={reading.body}
        tabIndex={0}
        data-testid={bodyTestId}
        onScroll={(event) => {
          const next = event.currentTarget.scrollTop > 88;
          setScrolledPastHead((prev) => (prev === next ? prev : next));
        }}
        onDoubleClick={(event) => {
          if (!onDoubleClick) return;
          if (event.target instanceof Element && event.target.closest("button, a, input")) return;
          onDoubleClick();
        }}
      >
        {loading ? (
          <div className="zz-manuscript">
            <Skeleton lines={10} />
          </div>
        ) : (
          <Manuscript
            text={text}
            kicker={kicker}
            title={title}
            meta={meta}
            emptyText={emptyText}
            query={find.find.mode ? find.find.query : ""}
            matchCase={find.find.matchCase}
            activeMatch={find.active}
          />
        )}
      </div>
      <footer className="zz-statusbar">{footer}</footer>
    </div>
  );
}
