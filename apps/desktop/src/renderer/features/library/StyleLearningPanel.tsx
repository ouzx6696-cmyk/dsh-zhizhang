import React, { useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Empty, Select } from "@zhizhang/ui/primitives";
import { useRequestGuard } from "@zhizhang/ui/use-request-guard";
import type { LearningView } from "../../../shared/views";
import { desktop } from "../../state/desktop";
import { useDesktopShallow } from "../../state/store";
import { BibleLearningTab } from "../bible/BibleCenterTabs";

/** 技能与技法库中的「风格学习」页签：绑定所选番茄作品展示沉淀的风格契约与改稿模式。 */
export function StyleLearningPanel() {
  const { targets, selected, bibleRev } = useDesktopShallow((s) => ({
    targets: s.targets,
    selected: s.selected,
    bibleRev: s.revisions.bible,
  }));
  const fanqieWorks = useMemo(() => targets.filter((t) => t.target.mode === "fanqie"), [targets]);
  const [workPath, setWorkPath] = useState(() =>
    selected?.target.mode === "fanqie" ? selected.target.path : (fanqieWorks[0]?.target.path ?? ""),
  );

  useEffect(() => {
    if (workPath && fanqieWorks.some((w) => w.target.path === workPath)) return;
    const next =
      selected?.target.mode === "fanqie"
        ? selected.target.path
        : (fanqieWorks[0]?.target.path ?? "");
    setWorkPath(next);
  }, [workPath, fanqieWorks, selected]);

  const activeWork = useMemo(
    () => fanqieWorks.find((w) => w.target.path === workPath) ?? null,
    [fanqieWorks, workPath],
  );
  const [learning, setLearning] = useState<LearningView | null>(null);
  const guard = useRequestGuard(activeWork?.target.path ?? "");

  useEffect(() => {
    if (!activeWork) {
      setLearning(null);
      return;
    }
    const isCurrent = guard();
    desktop
      .learning(activeWork.target)
      .then((next) => {
        if (isCurrent()) setLearning(next);
      })
      .catch(() => {
        if (isCurrent()) setLearning(null);
      });
  }, [activeWork, bibleRev, guard]);

  if (fanqieWorks.length === 0) {
    return (
      <Empty
        icon={<Sparkles size={20} aria-hidden="true" />}
        title={C.bibleCenter.learningNoWork}
        description={C.bibleCenter.learningNoWorkHint}
      />
    );
  }

  return (
    <div className="zz-stack" data-testid="warehouse-learning">
      {fanqieWorks.length > 1 ? (
        <div className="zz-row">
          <Select
            label={C.bibleCenter.learningSelectWork}
            testId="learning-work-select"
            value={workPath}
            options={fanqieWorks.map((w) => ({ value: w.target.path, label: w.label }))}
            onChange={setWorkPath}
          />
        </div>
      ) : null}
      <BibleLearningTab learning={learning} />
    </div>
  );
}
