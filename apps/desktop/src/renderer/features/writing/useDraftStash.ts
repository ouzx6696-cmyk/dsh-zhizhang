/**
 * 编辑器本地防丢暂存：打字停顿 800ms 后通过单一定时器引用写入 localStorage，
 * 并在重启后提示作者恢复；正式落盘仍完全由作者显式触发。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { clearDraft, writeDraft } from "./editor";
import {
  editorSlot,
  rememberSlot,
  recoveries,
  releaseRecovered,
  type RecoveryDraft,
} from "./editor/drafts";

const PAUSE_MS = 800;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function openDraft(key: string, initial: string, title?: string) {
  try {
    return { drafts: recoveries(key, initial, title), failure: "" };
  } catch (error) {
    return { drafts: [], failure: messageOf(error) };
  }
}

export function useDraftStash(
  key: string,
  initial: string,
  text: string,
  baseRevision: string,
  title?: string,
  savedTitle?: string,
  cursor?: () => number | undefined,
) {
  const [opened] = useState(() => openDraft(key, initial, savedTitle));
  const [slot] = useState(() => editorSlot(key));
  const [choices, setChoices] = useState<RecoveryDraft[]>(opened.drafts);
  const offer = choices[0] ?? null;
  const recovered = useRef<RecoveryDraft | null>(null);
  const [diskChanged, setDiskChanged] = useState(false);
  const [otherStash, setOtherStash] = useState(false);
  const [failure, setFailure] = useState(opened.failure);
  const [base, setBase] = useState(baseRevision);
  const [stashed, setStashed] = useState(initial);
  const [storedTitle, setStoredTitle] = useState(savedTitle);
  const settled = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({
    initial,
    text,
    offer,
    stashed,
    base,
    title,
    savedTitle,
    storedTitle,
    cursor,
  });
  latest.current = { initial, text, offer, stashed, base, title, savedTitle, storedTitle, cursor };

  const store = useCallback(
    (value: string) => {
      if (settled.current) return;
      try {
        const current = latest.current;
        if (value === current.initial && current.title === current.savedTitle) clearDraft(slot);
        else {
          writeDraft(slot, value, current.base, Date.now, {
            title: current.title,
            cursor: current.cursor?.(),
          });
          rememberSlot(key, slot);
        }
        setStoredTitle(current.title);
        setStashed(value);
        setFailure("");
      } catch (error) {
        setFailure(messageOf(error));
        // Quota failures never authorize deleting drafts owned by a different editor.
      }
    },
    [key, slot],
  );

  useEffect(() => {
    const changed = (e: StorageEvent) => {
      if (e.key === "zhizhang:saved:" + key && e.newValue) {
        setDiskChanged(e.newValue !== latest.current.base);
        return;
      }
      if (e.key === null || e.key === slot) {
        const current = latest.current;
        if (
          !current.offer &&
          (current.text !== current.initial || current.title !== current.savedTitle)
        )
          store(current.text);
      }
      if (e.key === null || e.key === key || e.key?.startsWith(key + ":instance:")) {
        const current = latest.current;
        const { drafts, failure } = openDraft(key, current.initial, current.savedTitle);
        if (failure) {
          setFailure(failure);
          return;
        }
        const others = drafts.filter((d) => d.slot !== slot);
        setOtherStash(others.length > 0);
      }
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [key, slot, store]);

  // 通过单一 ref 定时器防抖，避免每次按键卸载重建 cleanup 闭包
  const scheduleStash = useCallback(
    (nextText: string) => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (
        latest.current.offer ||
        (nextText === latest.current.stashed && latest.current.storedTitle === latest.current.title)
      ) {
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
  }, [text, title, storedTitle, offer, stashed, scheduleStash]);

  useEffect(() => {
    const flush = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const current = latest.current;
      if (
        !current.offer &&
        (current.text !== current.stashed || current.title !== current.storedTitle)
      )
        store(current.text);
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
      clearDraft(slot);
      releaseRecovered(recovered.current);
    } catch (error) {
      setFailure(messageOf(error));
    }
  }, [slot]);

  const markSaved = useCallback(
    (savedText: string, revision: string, submitted?: { title?: string }) => {
      const current = latest.current;
      setBase(revision);
      setDiskChanged(false);
      if (submitted) {
        try {
          // A short-lived, body-free notification. Disk CAS remains authoritative.
          window.localStorage.setItem("zhizhang:saved:" + key, revision);
          window.localStorage.removeItem("zhizhang:saved:" + key);
        } catch {
          /* storage disabled; the next save/export still checks disk */
        }
      }
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      // 保存请求在途时作者仍可输入；不要把后续修改当成此次已保存的内容。
      if (submitted && (current.text !== savedText || current.title !== submitted.title)) {
        latest.current = {
          ...current,
          initial: savedText,
          base: revision,
          savedTitle: submitted.title,
        };
        store(current.text);
        return;
      }
      try {
        clearDraft(slot);
        if (submitted) releaseRecovered(recovered.current);
        recovered.current = null;
        setStashed(savedText);
        setStoredTitle(latest.current.title);
        setFailure("");
      } catch (error) {
        setFailure(messageOf(error));
      }
    },
    [key, slot, store],
  );

  return {
    offer,
    diskChanged,
    otherStash,
    count: choices.length,
    rotate: () => setChoices((items) => (items.length > 1 ? [...items.slice(1), items[0]] : items)),
    failure,
    stashed,
    titleStashed: storedTitle === title,
    base,
    restore: useCallback(() => {
      const draft = latest.current.offer;
      setChoices([]);
      recovered.current = draft;
      if (!draft) return latest.current.text;
      setBase(baseRevision);
      return draft.text;
    }, [baseRevision]),
    drop: useCallback(
      (force = false) => {
        try {
          releaseRecovered(latest.current.offer, force);
          setChoices((items) => items.slice(1));
          setBase(baseRevision);
        } catch (error) {
          setFailure(messageOf(error));
        }
      },
      [baseRevision],
    ),
    settle,
    markSaved,
  };
}
