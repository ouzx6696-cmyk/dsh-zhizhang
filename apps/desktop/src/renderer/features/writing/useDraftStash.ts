/**
 * 编辑器本地防丢暂存：打字停顿 800ms 后通过单一定时器引用写入 localStorage，
 * 并在重启后提示作者恢复；正式落盘仍完全由作者显式触发。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { WORKBENCH_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import {
  clearDraft,
  otherDraftKeys,
  readDraft,
  writeDraft,
  type DraftEntry,
} from "@zhizhang/workbench/editor";
import { askConfirm } from "../../state/confirm";

const PAUSE_MS = 800;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function openDraft(key: string, initial: string): { offer: DraftEntry | null; failure: string } {
  try {
    const draft = readDraft(key);
    return { offer: draft && draft.text !== initial ? draft : null, failure: "" };
  } catch (error) {
    return { offer: null, failure: messageOf(error) };
  }
}

function offerCleanup(key: string, retry: () => void): void {
  const others = otherDraftKeys(key);
  notify({
    tone: "danger",
    text: WORKBENCH_COPY.editor.stashFull,
    action: others.length
      ? {
          label: WORKBENCH_COPY.editor.clearOtherDrafts,
          run: async () => {
            if (!(await askConfirm(WORKBENCH_COPY.editor.clearOtherDraftsConfirm(others.length))))
              return;
            for (const other of otherDraftKeys(key)) clearDraft(other);
            retry();
          },
        }
      : undefined,
  });
}

function isQuotaError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "QuotaExceededError";
}

export function useDraftStash(key: string, initial: string, text: string, baseRevision: string) {
  const [opened] = useState(() => openDraft(key, initial));
  const [offer, setOffer] = useState<DraftEntry | null>(opened.offer);
  const [failure, setFailure] = useState(opened.failure);
  const [base, setBase] = useState(baseRevision);
  const [stashed, setStashed] = useState(initial);
  const settled = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ text, offer, stashed, base });
  latest.current = { text, offer, stashed, base };

  useEffect(() => {
    if (!latest.current.offer && latest.current.text === initial) {
      setBase(baseRevision);
    }
  }, [baseRevision, initial]);

  const store = useCallback(
    (value: string) => {
      if (settled.current) return;
      try {
        if (value === initial) clearDraft(key);
        else writeDraft(key, value, latest.current.base);
        setStashed(value);
        setFailure("");
      } catch (error) {
        setFailure(messageOf(error));
        if (isQuotaError(error)) offerCleanup(key, () => store(latest.current.text));
      }
    },
    [key, initial],
  );

  // 通过单一 ref 定时器防抖，避免每次按键卸载重建 cleanup 闭包
  const scheduleStash = useCallback(
    (nextText: string) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (latest.current.offer || nextText === latest.current.stashed) {
        timerRef.current = null;
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        store(latest.current.text);
      }, PAUSE_MS);
    },
    [store],
  );

  useEffect(() => {
    scheduleStash(text);
  }, [text, offer, stashed, scheduleStash]);

  useEffect(() => {
    const flush = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const current = latest.current;
      if (!current.offer && current.text !== current.stashed) store(current.text);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [store]);

  const settle = useCallback(() => {
    settled.current = true;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    try {
      clearDraft(key);
    } catch (error) {
      setFailure(messageOf(error));
    }
  }, [key]);

  const markSaved = useCallback(
    (savedText: string) => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      try {
        clearDraft(key);
        setStashed(savedText);
        setFailure("");
      } catch (error) {
        setFailure(messageOf(error));
      }
    },
    [key],
  );

  return {
    offer,
    failure,
    stashed,
    base,
    restore: useCallback(() => {
      const draft = latest.current.offer;
      setOffer(null);
      if (!draft) return latest.current.text;
      setBase(draft.baseRevision);
      return draft.text;
    }, []),
    drop: useCallback(() => {
      setOffer(null);
      store(latest.current.text);
    }, [store]),
    settle,
    markSaved,
  };
}
