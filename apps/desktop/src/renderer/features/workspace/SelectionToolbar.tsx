import React, { useEffect, useState } from "react";
import { Bookmark, Feather, PenLine, Search, Sparkles, Wrench } from "lucide-react";
import { DESKTOP_COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { dispatchSkill, modelReady, openDock } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { getCachedBible } from "../../state/resourceCache";
import { desktopStore, useDesktop } from "../../state/store";
import { notifyError } from "../../format";

const C = DESKTOP_COPY;

interface SelectionBox {
  text: string;
  top: number;
  left: number;
}

/**
 * 划词协作浮条：在正文中选中一段文字后浮现。
 * 将选区写入 focus.selection（Tier 3）并向 Lead Agent 发送分析/局部改写建议/修订请求，绝不直接静默改动正文。
 */
export function SelectionToolbar({
  containerRef,
}: {
  containerRef: React.RefObject<HTMLElement | null>;
}) {
  const settings = useDesktop((s) => s.settings);
  const selected = useDesktop((s) => s.selected);
  const activeChapterDoc = useDesktop((s) => s.activeChapterDoc);
  const readonly = useDesktop((s) => Boolean(s.workspace?.readonly));
  const mode = selected?.target.mode ?? "fanqie";
  const [box, setBox] = useState<SelectionBox | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const container = containerRef.current;
      const sel = window.getSelection();
      if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setBox(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (!container.contains(range.commonAncestorContainer)) {
        setBox(null);
        return;
      }
      const text = sel.toString().trim();
      if (text.length < 4 || text.length > 2000) {
        setBox(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) {
        setBox(null);
        return;
      }
      const top = Math.max(58, rect.top - 46);
      const half = Math.max(110, Math.min(240, Math.floor(window.innerWidth / 2) - 16));
      const left = Math.min(window.innerWidth - half, Math.max(half, rect.left + rect.width / 2));
      setBox({ text, top, left });
    };

    const scheduleUpdate = (event: Event) => {
      const container = containerRef.current;
      if (container && event.target instanceof Node && !container.contains(event.target)) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        update();
      }, 10);
    };
    const onScroll = () => setBox(null);

    document.addEventListener("mouseup", scheduleUpdate);
    document.addEventListener("keyup", scheduleUpdate);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("mouseup", scheduleUpdate);
      document.removeEventListener("keyup", scheduleUpdate);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [containerRef]);

  if (!box) return null;

  const reviseSkill = mode === "toutiao" ? "tt-polish" : "revise";

  const dispatchAction = async (prompt: string, skillCommand?: string, onlyAttach = false) => {
    const selection = box.text.slice(0, 1200).replace(/[\uD800-\uDBFF]$/u, "");
    const prev = desktopStore.get().focus;
    desktopStore.set({
      focus: {
        ...prev,
        selection: { text: selection },
      },
      zenMode: false,
    });
    openDock();
    window.getSelection()?.removeAllRanges();
    setBox(null);

    if (onlyAttach || !modelReady(settings)) {
      notify({ tone: "info", text: C.selection.attached(selection.length) });
      return;
    }
    try {
      await dispatchSkill(prompt, skillCommand, { openDock: false });
    } catch (error) {
      notifyError(error);
    }
  };

  const collectVoiceSample = async () => {
    const target = selected?.target;
    if (!target || target.mode !== "fanqie" || readonly) return;
    const sample = box.text.trim().slice(0, 1200);
    if (sample.length < 10) {
      notify({ tone: "warning", text: C.selection.voiceSampleTooShort });
      return;
    }
    if (!activeChapterDoc || activeChapterDoc.workPath !== target.path) {
      notify({ tone: "warning", text: "请先打开并保存本章，再收藏样段" });
      return;
    }
    window.getSelection()?.removeAllRanges();
    setBox(null);
    try {
      const doc = await desktop.workbench("fanqie.chapter.get", {
        work: target.path,
        chapter: activeChapterDoc.chapterId,
      });
      const start = doc.body.indexOf(sample);
      if (start < 0) {
        notify({ tone: "warning", text: "当前所选文字尚未保存到本章，请保存后再收藏样段" });
        return;
      }
      const context = doc.body
        .slice(Math.max(0, start - 80), Math.min(doc.body.length, start + sample.length + 80))
        .trim()
        .slice(0, 500);
      const { items } = await desktop.workbench("fanqie.bible.propose", {
        work: target.path,
        ops: [
          {
            type: "style.voice_sample",
            sample,
            source: {
              chapter: activeChapterDoc.position,
              revision: doc.revision,
              context,
            },
          },
        ],
        from: { source: "author", at: new Date().toISOString() },
      });
      if (items[0]) {
        await desktop.workbench("fanqie.bible.decide", {
          work: target.path,
          id: items[0].id,
          decision: "accept",
        });
      }
      const latestBible = await getCachedBible(target.path, true).catch(() => null);
      const count = latestBible?.style.voiceSamples.length ?? 0;
      notify({
        tone: "success",
        text: count > 0 ? C.selection.voiceSampleSavedCount(count) : C.selection.voiceSampleSaved,
      });
    } catch (error) {
      notifyError(error);
    }
  };

  return (
    <div
      className="zz-sel-bar"
      role="toolbar"
      aria-label={C.selection.label}
      data-testid="selection-toolbar"
      style={{ top: `${box.top}px`, left: `${box.left}px` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className="zz-sel-bar__btn"
        onClick={() => void dispatchAction(C.selection.promptDiagnose)}
      >
        <Search size={13} aria-hidden="true" />
        {C.selection.diagnose}
      </button>
      <button
        type="button"
        className="zz-sel-bar__btn"
        onClick={() => void dispatchAction(C.selection.promptPolish)}
      >
        <PenLine size={13} aria-hidden="true" />
        {C.selection.polish}
      </button>
      <button
        type="button"
        className="zz-sel-bar__btn"
        data-testid="selection-suggest-patch"
        onClick={() => void dispatchAction(C.selection.promptSuggestPatch)}
      >
        <Sparkles size={13} aria-hidden="true" />
        {C.selection.suggestPatch}
      </button>
      <button
        type="button"
        className="zz-sel-bar__btn"
        onClick={() => void dispatchAction(C.selection.promptRevise, reviseSkill)}
      >
        <Wrench size={13} aria-hidden="true" />
        {C.selection.revise}
      </button>
      <button
        type="button"
        className="zz-sel-bar__btn"
        onClick={() =>
          void dispatchAction(`${C.selection.promptKeep}\n「${box.text}」`, undefined, true)
        }
      >
        <Bookmark size={13} aria-hidden="true" />
        {C.selection.keep}
      </button>
      {mode === "fanqie" && !readonly ? (
        <button
          type="button"
          className="zz-sel-bar__btn"
          data-testid="selection-collect-voice-sample"
          onClick={() => void collectVoiceSample()}
        >
          <Feather size={13} aria-hidden="true" />
          {C.selection.collectVoiceSample}
        </button>
      ) : null}
    </div>
  );
}
