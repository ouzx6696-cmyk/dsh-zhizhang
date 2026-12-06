import React, { useState } from "react";
import { ChevronDown, ChevronRight, Flame, Layers, RefreshCw } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";
import type { BibleHotState } from "@zhizhang/fanqie/bible";
import { assessHotStateHealth } from "@zhizhang/fanqie/studio";

/** 设定集顶部单一动态热态账卡片：展示当前时刻天色、上章定格帧、在场/留守名单、核心数值、60 行健康徽标与三向沉降入口。 */
export function BibleHotStateCard({
  hotState,
  voiceSamplesCount,
  latestChapterPos = 0,
  canSync,
  onSync,
  onSettle,
}: {
  hotState?: BibleHotState;
  voiceSamplesCount: number;
  latestChapterPos?: number;
  canSync: boolean;
  onSync: () => void;
  onSettle?: () => void;
}) {
  const [open, setOpen] = useState(Boolean(hotState));
  const health = assessHotStateHealth(hotState, latestChapterPos);
  return (
    <section className="zz-hot-state" data-testid="bible-hot-state">
      <div className="zz-hot-state__head">
        <button
          type="button"
          className="zz-hot-state__toggle"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? (
            <ChevronDown size={13} aria-hidden="true" />
          ) : (
            <ChevronRight size={13} aria-hidden="true" />
          )}
          <Flame size={13} aria-hidden="true" />
          <strong>
            {hotState ? C.bibleCenter.hotStateTitle(hotState.asOfChapter) : C.bible.kind.hot_state}
          </strong>
          <span className="zz-muted">{C.bibleCenter.hotStateVoiceSamples(voiceSamplesCount)}</span>
          {hotState ? (
            <span
              className={
                health.needsSettlement ? "zz-hot-state__warn zz-tabular" : "zz-muted zz-tabular"
              }
              data-testid="bible-hot-state-lines"
            >
              {C.bibleCenter.hotStateLinesBadge(health.estimatedLines, health.maxLines)}
            </span>
          ) : null}
        </button>
        <div className="zz-row">
          {health.needsSettlement && onSettle ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={!canSync}
              data-testid="bible-settle-hot-state"
              onClick={onSettle}
            >
              <Layers size={12} aria-hidden="true" />
              {C.bibleCenter.hotStateSettle}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={!canSync}
            data-testid="bible-sync-hot-state"
            onClick={onSync}
          >
            <RefreshCw size={12} aria-hidden="true" />
            {C.bibleCenter.hotStateSync}
          </Button>
        </div>
      </div>
      {open ? (
        hotState ? (
          <div className="zz-hot-state__body">
            {hotState.storyClock ? (
              <div>
                <em>{C.bibleCenter.hotStateClock}</em> {hotState.storyClock}
              </div>
            ) : null}
            {hotState.timeJumpWarning ? (
              <div className="zz-hot-state__warn">
                <em>{C.bibleCenter.hotStateTimeJump}</em> {hotState.timeJumpWarning}
              </div>
            ) : null}
            {hotState.freezeFrame ? (
              <div>
                <em>{C.bibleCenter.hotStateFreeze}</em> {hotState.freezeFrame}
              </div>
            ) : null}
            {hotState.presentCast.length > 0 ? (
              <div>
                <em>{C.bibleCenter.hotStatePresent}</em> {hotState.presentCast.join("、")}
              </div>
            ) : null}
            {hotState.awayCast.length > 0 ? (
              <div>
                <em>{C.bibleCenter.hotStateAway}</em> {hotState.awayCast.join("、")}
              </div>
            ) : null}
            {hotState.resourceLedger.length > 0 ? (
              <div>
                <em>{C.bibleCenter.hotStateResources}</em>{" "}
                {hotState.resourceLedger
                  .map((r) => `${r.name}=${r.value}${r.rule ? ` (${r.rule})` : ""}`)
                  .join("；")}
              </div>
            ) : null}
            {hotState.recentHookCadence.length > 0 ? (
              <div>
                <em>{C.bibleCenter.hotStateHooks}</em> {hotState.recentHookCadence.join(" → ")}
              </div>
            ) : null}
          </div>
        ) : (
          <p className="zz-hot-state__empty zz-muted">{C.bibleCenter.hotStateEmpty}</p>
        )
      ) : null}
    </section>
  );
}
