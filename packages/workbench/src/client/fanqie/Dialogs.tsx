import React from "react";
import { WORKBENCH_COPY } from "@zhizhang/ui/copy";
import { Button, Dialog } from "@zhizhang/ui/primitives";
import { Callout } from "../shared/components.js";
import type { FanqieAction, FanqieState } from "./state.js";

const D = WORKBENCH_COPY.dialogs;

export interface DialogsProps {
  state: FanqieState;
  dispatch: React.Dispatch<FanqieAction>;
  onFinalize: (chapterId: string) => Promise<void>;
}

export function Dialogs({ state, dispatch, onFinalize }: DialogsProps) {
  const dialog = state.dialog;
  if (!dialog) return null;

  const busy = Boolean(state.busyAction);
  const close = () => {
    if (!busy) dispatch({ type: "closeDialog" });
  };

  return (
    <Dialog
      open
      title={D.finalizeTitle}
      closeLabel={D.close}
      description={D.finalizeAsk(dialog.chapterId)}
      onClose={close}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={busy}>
            {D.cancel}
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void onFinalize(dialog.chapterId)}
          >
            {busy ? D.busy : D.finalizeOk}
          </Button>
        </>
      }
    >
      <Callout tone="info">{D.finalizeNote}</Callout>
    </Dialog>
  );
}
