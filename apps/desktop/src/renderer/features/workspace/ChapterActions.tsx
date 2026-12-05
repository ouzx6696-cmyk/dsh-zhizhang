import React from "react";
import { Check } from "lucide-react";
import { COPY } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";

/**
 * 极简纸面 3.0 章节条右侧（按幕连读与伴写侧屉已统合至顶栏）：
 * 仅保留已审章节的终审定稿主动作。
 */
export function ChapterActions({
  status,
  readonly,
  busy,
  onFinalize,
}: {
  chapterId: string;
  status: string;
  readonly: boolean;
  busy: boolean;
  onFinalize: () => void;
}) {
  if (status !== "reviewed") return null;

  return (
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
  );
}
