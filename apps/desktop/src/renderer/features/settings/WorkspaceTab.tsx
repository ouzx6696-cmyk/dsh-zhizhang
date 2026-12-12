import { askConfirm } from "../../state/confirm";
import React, { useCallback, useEffect, useState } from "react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Empty } from "@zhizhang/ui/primitives";
import type { RecoverAction, StorageHealth } from "../../../shared/views";
import { chooseWorkspace } from "../../state/controller";
import { desktop, supportsSessionBackup } from "../../state/desktop";
import { useDesktop } from "../../state/store";
import { notifyError, run } from "../../format";
import { Section } from "./fields";

export function WorkspaceTab() {
  const workspace = useDesktop((s) => s.workspace);
  const [health, setHealth] = useState<StorageHealth | null>(null);
  const [includeSessions, setIncludeSessions] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const inspect = useCallback(async () => setHealth(await desktop.storageHealth()), []);
  useEffect(() => {
    if (workspace?.configured) inspect().catch(notifyError);
  }, [workspace?.configured, workspace?.root, inspect]);

  const recover = (action: RecoverAction) =>
    run(async () => setHealth(await desktop.recover(action)));
  const backup = async () => {
    setBackingUp(true);
    try {
      const result = await desktop.backup(includeSessions);
      if (result) notify({ tone: "success", text: C.workspace.backupDone(result.dir) });
    } catch (error) {
      notifyError(error);
    } finally {
      setBackingUp(false);
    }
  };
  const clean =
    health &&
    !health.staleLocks.length &&
    !health.pendingIntents.length &&
    !(health.pendingMerges?.length ?? 0);
  return (
    <div className="zz-stack" data-testid="settings-workspace">
      <Section title={C.workspace.folder}>
        <p data-testid="settings-workspace-root">{workspace?.root || C.workspace.notSet}</p>
        <div className="zz-row">
          <Button data-testid="settings-choose-workspace" onClick={() => run(chooseWorkspace)}>
            {workspace?.configured ? C.workspace.change : C.workspace.choose}
          </Button>
          {workspace?.root ? (
            <Button variant="ghost" onClick={() => run(() => desktop.openPath(workspace.root))}>
              {C.workspace.open}
            </Button>
          ) : null}
        </div>
      </Section>
      <Section title={C.workspace.health} testId="storage-health">
        {clean ? <Empty title={C.workspace.healthy} /> : null}
        {health?.staleLocks.map((lock) => (
          <div key={lock.lockDir} className="zz-row" data-testid="stale-lock">
            <span>{C.workspace.staleLock(lock.lockDir)}</span>
            <Button
              size="sm"
              onClick={() => recover({ kind: "clear-lock", lockDir: lock.lockDir })}
            >
              {C.workspace.clear}
            </Button>
          </div>
        ))}
        {health?.pendingIntents.map((intent) => (
          <div key={intent.dir + intent.id} className="zz-row" data-testid="pending-intent">
            <span>
              {intent.conflict
                ? "已隔离冲突，请对照备份核对 " + intent.dir
                : C.workspace.pendingIntent(intent.dir)}{" "}
              · {intent.id}
            </span>
            {!intent.conflict && (
              <Button
                size="sm"
                onClick={() => recover({ kind: "replay-intents", dir: intent.dir })}
              >
                {C.workspace.replay}
              </Button>
            )}
          </div>
        ))}
        {health?.pendingMerges?.map((merge) => (
          <div key={merge.backupDir} className="zz-row" data-testid="pending-merge">
            <span>
              {C.workspace.pendingMerge(merge.keptChapterId, merge.remainingSteps.length)}
            </span>
            <Button
              size="sm"
              variant="primary"
              disabled={merge.rollbackStarted || !merge.rollback}
              onClick={() =>
                recover({
                  kind: "resume-merge",
                  workPath: merge.workPath,
                  backupDir: merge.backupDir,
                })
              }
            >
              {C.workspace.resumeMerge}
            </Button>
            {merge.rollback ? (
              <details>
                <summary>回滚影响 {merge.rollback.files.length} 项</summary>
                {merge.rollback.files.map((file) => (
                  <div key={file}>{file}</div>
                ))}
              </details>
            ) : (
              <span role="alert">{merge.rollbackError}</span>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={!merge.rollback}
              onClick={() =>
                run(async () => {
                  const plan = merge.rollback;
                  if (
                    !plan ||
                    !(await askConfirm({
                      danger: true,
                      title: "从合章备份回滚",
                      message:
                        "将先在 history 中保存当前变动，再恢复以下文件或目录：" +
                        (plan.files.join("、") || "仅清理合章标记"),
                      confirmLabel: "确认回滚",
                    }))
                  )
                    return;
                  setHealth(
                    await desktop.recover({
                      kind: "rollback-merge",
                      workPath: merge.workPath,
                      backupDir: merge.backupDir,
                      revision: plan.revision,
                    }),
                  );
                })
              }
            >
              {C.workspace.rollbackMerge}
            </Button>
          </div>
        ))}
        <Button size="sm" variant="ghost" onClick={() => inspect().catch(notifyError)}>
          {C.workspace.recheck}
        </Button>
      </Section>
      <Section title={C.workspace.backup}>
        <p className="zz-muted">{C.workspace.backupHint}</p>
        {supportsSessionBackup() ? (
          <label>
            <input
              type="checkbox"
              checked={includeSessions}
              disabled={backingUp}
              onChange={(event) => setIncludeSessions(event.target.checked)}
            />
            同时备份本机全部会话（可能包含其他工作区的对话）
          </label>
        ) : null}
        <div className="zz-row">
          <Button
            data-testid="backup-start"
            loading={backingUp}
            disabled={!workspace?.configured}
            onClick={() => void backup()}
          >
            {C.workspace.backupStart}
          </Button>
          {backingUp ? (
            <Button variant="ghost" onClick={() => run(() => desktop.cancelBackup())}>
              {C.workspace.backupCancel}
            </Button>
          ) : null}
        </div>
      </Section>
    </div>
  );
}
