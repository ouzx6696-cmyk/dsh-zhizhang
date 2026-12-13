import React, { useEffect, useState } from "react";
import { DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Segmented, Select, Toggle } from "@zhizhang/ui/primitives";
import type {
  CollaborationMode,
  ContextSettings,
  EngineSettings,
  PublicSettings,
  WriterSettings,
} from "../../../shared/settings";
import { useDesktop } from "../../state/store";
import {
  destinationLabel,
  modelDestination,
  normalizePathCompareKey,
  policyForPath,
  resolveModelRoute,
  type ModelRoute,
} from "../../../shared/roles";
import { saveSettings } from "../../state/controller";
import { notifyError } from "../../format";
import { TextField } from "../workspace/TextField";
import { NumberField, Section } from "./fields";

type Grade = EngineSettings["grade"];
type CacheRetention = NonNullable<EngineSettings["cacheRetention"]>;

function routeLabel(models: PublicSettings["models"], route: ModelRoute) {
  const r = C.engine.modelRoute;
  switch (route.reason) {
    case "expired":
      return r.expired;
    case "local_required":
      return r.localRequired;
    case "missing":
      return r.missing;
    case "local_fallback":
      return r.localFallback(destinationLabel(models, route.binding));
    case "primary_only":
      return r.primaryOnly(destinationLabel(models, route.binding));
    case "fast_unset":
      return r.fastUnset(destinationLabel(models, route.binding));
    default:
      return destinationLabel(models, route.binding);
  }
}

export function EngineTab({ settings }: { settings: PublicSettings }) {
  const [engine, setEngine] = useState<EngineSettings>(settings.engine);
  const selected = useDesktop((s) => s.selected);
  const current = selected?.target.path;
  const currentKey = current ? normalizePathCompareKey(current) : "";
  const rule = policyForPath(engine.modelPolicies, current);
  const savedRule = policyForPath(settings.engine.modelPolicies, current);
  const primary = modelDestination(settings.models, "primary");
  const fast = modelDestination(settings.models, "fast");
  const outdated = resolveModelRoute(settings.models, "primary", rule).reason === "expired";
  const [context, setContext] = useState<ContextSettings>(settings.context);
  const [preferences, setPreferences] = useState(settings.assistant.preferences);
  const [writer, setWriter] = useState<WriterSettings>(
    settings.writer ?? { forbiddenWords: [], showTelemetry: false },
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setEngine(settings.engine);
    setContext(settings.context);
    setPreferences(settings.assistant.preferences);
    setWriter(settings.writer ?? { forbiddenWords: [], showTelemetry: false });
  }, [settings]);

  const save = async () => {
    setBusy(true);
    try {
      await saveSettings({ engine, context, assistant: { preferences }, writer });
      notify({ tone: "success", text: C.settings.saved });
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="zz-stack" data-testid="settings-engine">
      <Section title={C.engine.title}>
        {current && selected && selected.kind !== "library" ? (
          <>
            <Select
              label={C.engine.modelPolicyLabel(selected.label)}
              testId="engine-model-policy"
              value={outdated ? "expired" : (rule?.policy ?? "auto")}
              options={[
                ...(outdated
                  ? [{ value: "expired", label: C.engine.modelPolicyOptions.expired }]
                  : []),
                { value: "auto", label: C.engine.modelPolicyOptions.auto },
                { value: "local", label: C.engine.modelPolicyOptions.local },
                { value: "primary", label: C.engine.modelPolicyOptions.primary },
                { value: "allowed", label: C.engine.modelPolicyOptions.allowed },
              ]}
              onChange={(policy) => {
                if (policy === "expired") return;
                const modelPolicies = (engine.modelPolicies ?? []).filter(
                  (p) => normalizePathCompareKey(p.path) !== currentKey,
                );
                if (policy === "allowed")
                  modelPolicies.push({ path: current, policy, primary, fast });
                if (policy === "local" || policy === "primary")
                  modelPolicies.push({ path: current, policy });
                setEngine({ ...engine, modelPolicies });
              }}
            />
            <p className="zz-muted">
              {C.engine.modelPolicyHint}
              {(["primary", "fast"] as const).map((tier) => {
                const configured = destinationLabel(settings.models, settings.models.roles[tier]);
                const active = routeLabel(
                  settings.models,
                  resolveModelRoute(settings.models, tier, savedRule),
                );
                const preview = routeLabel(
                  settings.models,
                  resolveModelRoute(settings.models, tier, rule),
                );
                return (
                  <span key={tier} data-testid={`engine-route-${tier}`}>
                    <br />
                    <strong>
                      {tier === "primary"
                        ? C.engine.modelRoute.tierPrimary
                        : C.engine.modelRoute.tierFast}
                    </strong>
                    {C.engine.modelRoute.activePrefix}
                    {active}
                    {configured !== active && (
                      <>
                        <br />
                        {C.engine.modelRoute.globalPrefix}
                        {configured}
                      </>
                    )}
                    {preview !== active && (
                      <>
                        <br />
                        {C.engine.modelRoute.previewPrefix}
                        {preview}
                      </>
                    )}
                  </span>
                );
              })}
            </p>
          </>
        ) : null}
        <Segmented<Grade>
          label={C.create.grade}
          testId="engine-grade"
          value={engine.grade}
          options={(["economy", "standard", "premium"] as const).map((g) => ({
            value: g,
            label: C.settings.grade[g],
          }))}
          onChange={(grade) => setEngine({ ...engine, grade })}
        />
        <Select
          label={C.engine.collaborationMode}
          testId="engine-collaboration-mode"
          value={engine.collaborationMode ?? "standard"}
          options={(["standard", "flow"] as const).map((m: CollaborationMode) => ({
            value: m,
            label: C.engine.collaborationModes[m],
          }))}
          onChange={(value) => {
            if (value === "standard" || value === "flow") {
              setEngine({ ...engine, collaborationMode: value });
            }
          }}
        />
      </Section>
      <Section title={C.engine.assistant}>
        <Toggle
          label={C.engine.autoCompact}
          checked={context.enabled}
          testId="context-enabled"
          onChange={(enabled) => setContext({ ...context, enabled })}
        />
        <TextField
          label={C.engine.preferences}
          value={preferences}
          onChange={setPreferences}
          multiline
          testId="assistant-preferences"
          hint={C.engine.preferencesHint}
        />
      </Section>
      <details className="zz-settings__advanced">
        <summary>{C.engine.advancedOptions}</summary>
        <div className="zz-stack">
          <Select
            label={C.engine.cacheRetention}
            testId="engine-cache-retention"
            value={engine.cacheRetention ?? "long"}
            options={(["long", "short", "none"] as const).map((r: CacheRetention) => ({
              value: r,
              label: C.engine.cacheRetentions[r],
            }))}
            onChange={(value) => {
              if (value === "long" || value === "short" || value === "none") {
                setEngine({ ...engine, cacheRetention: value });
              }
            }}
          />
          <div className="zz-row">
            <NumberField
              label={C.engine.concurrencyGlobal}
              value={engine.concurrency.global}
              testId="engine-concurrency-global"
              onChange={(global) =>
                setEngine({ ...engine, concurrency: { ...engine.concurrency, global } })
              }
            />
            <NumberField
              label={C.engine.concurrencyRun}
              value={engine.concurrency.perRun}
              testId="engine-concurrency-run"
              onChange={(perRun) =>
                setEngine({ ...engine, concurrency: { ...engine.concurrency, perRun } })
              }
            />
          </div>
          <div className="zz-row">
            <NumberField
              label={C.engine.triggerPercent}
              value={context.triggerPercent}
              testId="context-trigger"
              onChange={(triggerPercent) => setContext({ ...context, triggerPercent })}
            />
            <NumberField
              label={C.engine.keepRecent}
              value={context.keepRecentTokens}
              testId="context-keep"
              onChange={(keepRecentTokens) => setContext({ ...context, keepRecentTokens })}
            />
          </div>
          <Toggle
            label={C.engine.showTelemetry}
            checked={Boolean(writer.showTelemetry)}
            testId="engine-show-telemetry"
            onChange={(showTelemetry) => setWriter({ ...writer, showTelemetry })}
          />
        </div>
      </details>
      <Button
        variant="primary"
        data-testid="engine-save"
        loading={busy}
        onClick={() => void save()}
      >
        {C.settings.save}
      </Button>
    </div>
  );
}
