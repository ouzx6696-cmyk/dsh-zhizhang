import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { WORKBENCH_COPY as W } from "@zhizhang/ui/copy";
import { Button, IconButton } from "@zhizhang/ui/primitives";

export type FindMode = "" | "find" | "replace";

export interface FindController {
  mode: FindMode;
  query: string;
  replacement: string;
  matchCase: boolean;
  open: (mode?: Exclude<FindMode, "">, seed?: string) => void;
  close: () => void;
  setQuery: (value: string) => void;
  setReplacement: (value: string) => void;
  toggleMatchCase: () => void;
  focusTick: number;
}

export function useFind(): FindController {
  const [mode, setMode] = useState<FindMode>("");
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [focusTick, setFocusTick] = useState(0);

  const open = useCallback((nextMode: Exclude<FindMode, ""> = "find", seed = "") => {
    setMode(nextMode);
    if (seed) setQuery(seed);
    setFocusTick((tick) => tick + 1);
  }, []);

  const close = useCallback(() => {
    setMode("");
  }, []);

  const toggleMatchCase = useCallback(() => {
    setMatchCase((prev) => !prev);
  }, []);

  return useMemo(
    () => ({
      mode,
      query,
      replacement,
      matchCase,
      open,
      close,
      setQuery,
      setReplacement,
      toggleMatchCase,
      focusTick,
    }),
    [mode, query, replacement, matchCase, open, close, toggleMatchCase, focusTick],
  );
}

export function isShortcut(event: KeyboardEvent, key: string): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  return event.key.toLowerCase() === key.toLowerCase();
}

export function typingElsewhere(event: KeyboardEvent, root: HTMLElement | null): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  if (root && root.contains(target)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || target.isContentEditable;
}

export interface FindBarProps {
  find: FindController;
  label?: string;
  index: number;
  total: number;
  status?: string;
  onStep: (direction: 1 | -1) => void;
  onReplace?: () => void;
  onReplaceAll?: () => void;
  onClose: () => void;
  canReplace?: boolean;
}

export function FindBar({
  find,
  label = W.find.panel,
  index,
  total,
  status,
  onStep,
  onReplace,
  onReplaceAll,
  onClose,
  canReplace = false,
}: FindBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [find.focusTick]);

  const countText = status ?? (find.query ? W.find.count(total > 0 ? index + 1 : 0, total) : "");

  return (
    <div className="zz-find" role="region" aria-label={label}>
      <div className="zz-find-row">
        <span className="zz-find-field">
          <Search size={14} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            className="zz-find-input"
            value={find.query}
            placeholder={W.find.placeholder}
            aria-label={W.find.label}
            onChange={(event) => find.setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onStep(event.shiftKey ? -1 : 1);
              } else if (event.key === "Escape") {
                event.preventDefault();
                onClose();
              }
            }}
          />
          <span className="zz-find-count" aria-live="polite">
            {countText}
          </span>
        </span>
        <button
          type="button"
          className={find.matchCase ? "zz-find-case zz-find-case-on" : "zz-find-case"}
          aria-pressed={find.matchCase}
          title={W.find.matchCase}
          aria-label={W.find.matchCase}
          onClick={find.toggleMatchCase}
        >
          Aa
        </button>
        <IconButton
          size="sm"
          label={W.find.previous}
          onClick={() => onStep(-1)}
          disabled={!total}
          icon={<ChevronUp size={14} />}
        />
        <IconButton
          size="sm"
          label={W.find.next}
          onClick={() => onStep(1)}
          disabled={!total}
          icon={<ChevronDown size={14} />}
        />
        <IconButton size="sm" label={W.find.close} onClick={onClose} icon={<X size={14} />} />
      </div>
      {canReplace && find.mode === "replace" ? (
        <div className="zz-find-row">
          <span className="zz-find-field">
            <input
              type="text"
              className="zz-find-input"
              value={find.replacement}
              placeholder={W.find.replacePlaceholder}
              aria-label={W.find.replaceLabel}
              onChange={(event) => find.setReplacement(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onReplace?.();
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  onClose();
                }
              }}
            />
          </span>
          <Button size="sm" variant="secondary" onClick={onReplace} disabled={!total}>
            {W.find.replace}
          </Button>
          <Button size="sm" variant="secondary" onClick={onReplaceAll} disabled={!total}>
            {W.find.replaceAll}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
