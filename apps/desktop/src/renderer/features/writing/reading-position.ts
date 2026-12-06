/** 保持阅读与编辑切换时的滚动比例位置。 */
import { useCallback, useLayoutEffect, useRef } from "react";

export function scrollParentOf(element: HTMLElement | null): Element {
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return document.scrollingElement ?? document.documentElement;
}

export function readScrollRatio(box: Element): number {
  const range = box.scrollHeight - box.clientHeight;
  return range > 0 ? box.scrollTop / range : 0;
}

export function applyScrollRatio(box: Element, ratio: number): void {
  box.scrollTop = ratio * (box.scrollHeight - box.clientHeight);
}

export function revealRect(box: Element, rect: DOMRect): void {
  const frame = box.getBoundingClientRect();
  const top = box === document.scrollingElement ? 0 : frame.top;
  const visible = box === document.scrollingElement ? window.innerHeight : box.clientHeight;
  if (rect.top >= top + 24 && rect.bottom <= top + visible - 24) return;
  box.scrollTop += rect.top - top - visible / 3;
}

const SETTLE_MS = 3000;

interface PendingRestore {
  until: number;
  shown: string | null;
}

export function useReadingPosition<T extends HTMLElement = HTMLElement>(content: string | null) {
  const body = useRef<T | null>(null);
  const position = useRef(0);
  const restore = useRef<PendingRestore | null>(null);

  const enter = useCallback(() => {
    position.current = readScrollRatio(scrollParentOf(body.current));
  }, []);

  const leave = useCallback(() => {
    restore.current = { until: Date.now() + SETTLE_MS, shown: null };
  }, []);

  useLayoutEffect(() => {
    const pending = restore.current;
    if (!pending || content == null || !body.current || pending.shown === content) return;
    if (Date.now() > pending.until) {
      restore.current = null;
      return;
    }
    pending.shown = content;
    applyScrollRatio(scrollParentOf(body.current), position.current);
  });

  return { body, position, enter, leave };
}

export type ReadingPositionHandle<T extends HTMLElement = HTMLElement> = ReturnType<
  typeof useReadingPosition<T>
>;
