import React from "react";
import { ArrowRight, FileDiff, FileText, Map } from "lucide-react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button } from "@zhizhang/ui/primitives";
import type { StagedArtifactView } from "../../../shared/types";
import { openCompare, navigate } from "../../state/controller";
import { useDesktop } from "../../state/store";
import { run } from "../../format";

/** 沙箱暂存产物卡：候选稿一键打开中栏双稿纸对照，规划草案直达大纲看板。 */
export function ArtifactCard({ artifact }: { artifact: StagedArtifactView }) {
  const focusChapter = useDesktop((s) => s.focus.chapter ?? "");

  const onOpen = () => {
    if (artifact.kind === "candidate") {
      const ch = artifact.chapterId || focusChapter;
      if (ch) openCompare(ch, artifact.candidateId ?? artifact.id);
      return;
    }
    if (artifact.kind === "plan") {
      void run(() => navigate({ kind: "board" }));
      return;
    }
    void run(() => navigate({ kind: "writing" }));
  };

  const actionLabel =
    artifact.kind === "candidate"
      ? C.agent.artifactOpenCompare
      : artifact.kind === "plan"
        ? C.agent.artifactOpenBoard
        : C.agent.artifactOpenDraft;

  const Icon = artifact.kind === "candidate" ? FileDiff : artifact.kind === "plan" ? Map : FileText;

  return (
    <div className="zz-artifact-card" data-testid="agent-artifact" data-kind={artifact.kind}>
      <div className="zz-artifact-card__info">
        <span className="zz-artifact-card__title">
          <Icon size={13} aria-hidden="true" />
          <strong>{artifact.title}</strong>
        </span>
        {artifact.summary ? <span className="zz-muted">{artifact.summary}</span> : null}
      </div>
      <Button size="xs" variant="soft" data-testid="agent-artifact-open" onClick={onOpen}>
        {actionLabel}
        <ArrowRight size={12} aria-hidden="true" />
      </Button>
    </div>
  );
}
