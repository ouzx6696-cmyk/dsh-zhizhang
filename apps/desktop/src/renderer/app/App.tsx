import React, { Suspense, lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../styles/index.css";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Brand, Button, Skeleton, Spinner } from "@zhizhang/ui/primitives";
import { setConfirm } from "@zhizhang/workbench/client";
import { askConfirm } from "../state/confirm";
import { boot, hasUnsavedChanges } from "../state/controller";
import { subscribeDesktopEvents } from "../state/events";
import { desktopStore, useDesktop } from "../state/store";
import { checkWebAuthStatus } from "../state/web-bridge";
import { errorText, notifyError } from "../format";
import { WebPasscodeGate } from "../features/auth/WebPasscodeGate";
import { ConfirmDialog } from "../features/confirm/ConfirmDialog";
import { ProjectHub } from "../features/hub/ProjectHub";
import { CommandPalette } from "../features/topbar/CommandPalette";
import { LeftRail } from "../features/topbar/LeftRail";
import { ZenNoticeToast } from "../features/topbar/LeftRailParts";
import { RootErrorBoundary, reportUnhandledRejection, reportWindowError } from "./crash";
import { useAppearance } from "./useAppearance";
import { useShortcuts } from "./useShortcuts";

const Studio = lazy(() =>
  import("../features/workspace/Studio").then((m) => ({ default: m.Studio })),
);
const TechniqueWarehouse = lazy(() =>
  import("../features/library/TechniqueWarehouse").then((m) => ({
    default: m.TechniqueWarehouse,
  })),
);
const NewTargetDialog = lazy(() =>
  import("../features/create/NewTargetDialog").then((m) => ({ default: m.NewTargetDialog })),
);
const Settings = lazy(() =>
  import("../features/settings/SettingsDialog").then((m) => ({ default: m.SettingsDialog })),
);

const Onboarding = lazy(() =>
  import("../features/onboarding/Onboarding").then((m) => ({ default: m.Onboarding })),
);

function StudioFallback() {
  return (
    <div className="zz-studio-fallback" aria-busy="true">
      <Skeleton lines={10} />
    </div>
  );
}

type AuthPhase = "checking" | "locked" | "ready" | "error";

function App() {
  const bootState = useDesktop((state) => state.boot);
  const bootError = useDesktop((state) => state.bootError);
  const selected = useDesktop((state) => state.selected);
  const view = useDesktop((state) => state.view);
  const zenMode = useDesktop((state) => state.zenMode);
  const appearance = useDesktop((state) => state.settings?.appearance);
  const settingsOpen = useDesktop((state) => state.settingsOpen);
  const onboarding = useDesktop((state) => state.onboarding);
  const creating = useDesktop((state) => state.creating);
  const [authPhase, setAuthPhase] = useState<AuthPhase>(() =>
    window.zhizhangBridge ? "ready" : "checking",
  );
  const [authError, setAuthError] = useState("");
  useAppearance(appearance);
  useShortcuts();
  const showWarehouse = view === "warehouse";
  const showHub = view === "hub" || !selected;
  useEffect(() => {
    if (!showHub && !showWarehouse && appearance?.font !== "sans") {
      void import("../styles/paper-fonts");
    }
  }, [showHub, showWarehouse, appearance?.font]);
  useEffect(() => setConfirm(askConfirm), []);
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!hasUnsavedChanges()) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);
  useEffect(() => {
    if (window.zhizhangBridge || authPhase !== "checking") return;
    let active = true;
    checkWebAuthStatus()
      .then((status) => {
        if (!active) return;
        setAuthError("");
        setAuthPhase(status.required && !status.authenticated ? "locked" : "ready");
      })
      .catch((error: unknown) => {
        if (!active) return;
        setAuthError(errorText(error));
        setAuthPhase("error");
      });
    return () => {
      active = false;
    };
  }, [authPhase]);
  useEffect(() => {
    if (authPhase !== "ready") return;
    const unsubscribe = subscribeDesktopEvents();
    boot().catch((error: unknown) => {
      notifyError(error);
      desktopStore.set({ boot: "error", bootError: errorText(error) });
    });
    return unsubscribe;
  }, [authPhase]);

  if (authPhase === "locked") {
    return <WebPasscodeGate onUnlocked={() => setAuthPhase("ready")} />;
  }

  if (authPhase === "error") {
    return (
      <div className="zz-empty-page" role="alert" data-testid="auth-check-error">
        <h1>{C.shell.bootFailed}</h1>
        <p>{authError}</p>
        <Button variant="primary" onClick={() => setAuthPhase("checking")}>
          {C.shell.retry}
        </Button>
      </div>
    );
  }

  if (authPhase === "checking" || bootState === "loading")
    return (
      <div className="zz-desktop zz-startup" data-testid="startup">
        <Brand label={COPY["app.name"]} />
        <span className="zz-startup__text">
          <Spinner size="sm" label={C.shell.starting} />
          {C.shell.starting}
        </span>
      </div>
    );

  return (
    <div
      className="zz-desktop"
      data-testid="app"
      data-mode={selected?.target.mode ?? "none"}
      data-zen={zenMode ? "on" : "off"}
    >
      {!zenMode ? <LeftRail /> : null}
      <div className="zz-desktop__stage">
        {bootState === "error" ? (
          <div className="zz-empty-page" role="alert" data-testid="boot-error">
            <h1>{C.shell.bootFailed}</h1>
            <p>{bootError}</p>
            <Button
              variant="primary"
              onClick={() => {
                boot().catch((error: unknown) => {
                  notifyError(error);
                  desktopStore.set({ boot: "error", bootError: errorText(error) });
                });
              }}
            >
              {C.shell.retry}
            </Button>
          </div>
        ) : showWarehouse ? (
          <Suspense fallback={<StudioFallback />}>
            <TechniqueWarehouse />
          </Suspense>
        ) : showHub ? (
          <ProjectHub />
        ) : (
          <Suspense fallback={<StudioFallback />}>
            <Studio
              key={
                selected.target.mode === "toutiao"
                  ? "toutiao"
                  : selected.target.mode + selected.target.path
              }
              item={selected}
            />
          </Suspense>
        )}
      </div>
      <Suspense fallback={null}>
        {settingsOpen ? <Settings /> : null}
        {onboarding ? <Onboarding /> : null}
      </Suspense>
      <Suspense fallback={null}>{creating ? <NewTargetDialog kind={creating} /> : null}</Suspense>
      <CommandPalette />
      <ConfirmDialog />
      <ZenNoticeToast />
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  window.addEventListener("error", reportWindowError);
  window.addEventListener("unhandledrejection", reportUnhandledRejection);
  createRoot(root).render(
    <RootErrorBoundary>
      <App />
    </RootErrorBoundary>,
  );
}
