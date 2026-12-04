import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { getCustomHighlightApi } from "../../editor/TextareaSurface.js";
import { findMatches } from "../../editor/find.js";
import { FindBar, isShortcut, typingElsewhere, useFind } from "./FindBar.js";
import { revealRect, scrollParentOf } from "./reading-position.js";

function activeHighlightRect(): DOMRect | null {
  const api = getCustomHighlightApi();
  const highlight = api?.registry.get("wb-find-current");
  if (!highlight || typeof highlight !== "object") return null;
  if (!(Symbol.iterator in highlight)) return null;
  const iteratorFn: unknown = Reflect.get(highlight, Symbol.iterator);
  if (typeof iteratorFn !== "function") return null;
  const iter: unknown = Reflect.apply(iteratorFn, highlight, []);
  if (!iter || typeof iter !== "object" || !("next" in iter) || typeof iter.next !== "function") {
    return null;
  }
  const first: unknown = iter.next();
  if (!first || typeof first !== "object" || !("value" in first)) return null;
  return first.value instanceof Range ? first.value.getBoundingClientRect() : null;
}

export function useReaderFind(body: React.RefObject<HTMLElement | null>, enabled: boolean) {
  const find = useFind();
  const { open: openFind, close: closeFind } = find;
  const [text, setText] = useState("");
  const [current, setCurrent] = useState(0);
  const reveal = useRef(false);

  useEffect(() => {
    if (!enabled) {
      closeFind();
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      if (!isShortcut(event, "f") || typingElsewhere(event, body.current)) return;
      event.preventDefault();
      const selected = window.getSelection()?.toString().trim() ?? "";
      const seed = selected && selected.length <= 80 && !selected.includes("\n") ? selected : "";
      openFind("find", seed);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [enabled, openFind, closeFind, body]);

  const matches = useMemo(
    () => (enabled && find.mode ? findMatches(text, find.query, find.matchCase) : []),
    [enabled, find.mode, find.query, find.matchCase, text],
  );
  const active = matches.length ? Math.min(current, matches.length - 1) : -1;

  useEffect(() => {
    if (find.mode) {
      reveal.current = true;
      setCurrent(0);
    }
  }, [find.mode, find.query, find.matchCase]);

  useLayoutEffect(() => {
    if (!reveal.current || active < 0 || !body.current) return;
    const mark = body.current.querySelector<HTMLElement>('mark[data-current="true"]');
    const rect = mark ? mark.getBoundingClientRect() : activeHighlightRect();
    if (!rect) return;
    reveal.current = false;
    revealRect(scrollParentOf(body.current), rect);
  }, [active, body, matches]);

  const step = (direction: 1 | -1) => {
    if (!matches.length) return;
    reveal.current = true;
    setCurrent((active + direction + matches.length) % matches.length);
  };

  const bar =
    enabled && find.mode ? (
      <FindBar
        find={find}
        index={active}
        total={matches.length}
        onStep={step}
        onClose={() => find.close()}
      />
    ) : null;

  return {
    find,
    active,
    matches,
    setText,
    bar,
  };
}
