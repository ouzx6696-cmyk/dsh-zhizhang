import React from "react";
import { Check, Columns2 } from "lucide-react";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";

/**
 * 极简纸面 3.0 章节条右侧：
 * 彻底移除旧版机器流水线按钮，仅保留作者手写与终审动作（双栏参考切换 + 已审章节定稿）。
 */
export function ChapterActions({
  status,
  readonly,
  busy,
  splitRefOpen,
  onToggleSplitRef,
  onFinalize,
}: {
  chapterId: string;
  status: string;
  readonly: boolean;
  busy: boolean;
  splitRefOpen: boolean;
  onToggleSplitRef: () => void;
  onFinalize: () => void;
}) {
  const reviewed = status === "reviewed";

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        data-testid="toggle-split-ref"
        aria-pressed={splitRefOpen}
        onClick={onToggleSplitRef}
      >
        <Columns2 size={14} aria-hidden="true" />
        {splitRefOpen ? C.split.close : C.split.toggle}
      </Button>
      {reviewed ? (
        <>
          <span className="zz-bar-divider" aria-hidden="true" />
          <Button
            size="sm"
            variant="primary"
            data-testid="chapter-finalize"
            disabled={readonly || busy}
            onClick={onFinalize}
          >
            <Check size={14} aria-hidden="true" />
            {COPY["fanqie.action.finalize"]}
          </Button>
        </>
      ) : null}
    </>
  );
}
