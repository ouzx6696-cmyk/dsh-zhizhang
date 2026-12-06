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
import { saveSettings } from "../../state/controller";
import { notifyError } from "../../format";
import { TextField } from "../workspace/TextField";
import { NumberField, Section } from "./fields";

type Grade = EngineSettings["grade"];
type CacheRetention = NonNullable<EngineSettings["cacheRetention"]>;

export function EngineTab({ settings }: { settings: PublicSettings }) {
  const [engine, setEngine] = useState<EngineSettings>(settings.engine);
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
