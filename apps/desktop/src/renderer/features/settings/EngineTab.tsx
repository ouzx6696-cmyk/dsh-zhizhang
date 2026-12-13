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
import { modelDestination, normalizePathCompareKey } from "../../../shared/roles";
import { saveSettings } from "../../state/controller";
import { notifyError } from "../../format";
import { TextField } from "../workspace/TextField";
import { NumberField, Section } from "./fields";

type Grade = EngineSettings["grade"];
type CacheRetention = NonNullable<EngineSettings["cacheRetention"]>;

export function EngineTab({ settings }: { settings: PublicSettings }) {
  const [engine, setEngine] = useState<EngineSettings>(settings.engine);
  const selected = useDesktop((s) => s.selected);
  const current = selected?.target.path;
  const currentKey = current ? normalizePathCompareKey(current) : "";
  const rule = currentKey
    ? engine.modelPolicies?.find((r) => normalizePathCompareKey(r.path) === currentKey)
    : undefined;
  const primary = modelDestination(settings.models, "primary");
  const fast = modelDestination(settings.models, "fast");
  const outdated = rule?.policy === "allowed" && (rule.primary !== primary || rule.fast !== fast);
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
              label={"《" + selected.label + "》模型去向"}
              testId="engine-model-policy"
              value={outdated ? "expired" : (rule?.policy ?? "auto")}
              options={[
                ...(outdated
                  ? [{ value: "expired", label: "地址已改变，暂停调用，请重新选择" }]
                  : []),
                { value: "auto", label: "默认（本机主模型禁止自动转到远端）" },
                { value: "local", label: "仅本机（回环地址）" },
                { value: "primary", label: "全部使用主模型" },
                { value: "allowed", label: "允许当前主模型和轻快模型" },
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
              按作品路径保存，适用于新发起的写作、压缩及子任务。试写使用全局主模型。
              {(["primary", "fast"] as const).map((tier) => {
                const role = settings.models.roles[tier] ?? settings.models.roles.primary;
                const conn = settings.models.connections.find((c) => c.id === role?.connection);
                return (
                  <span key={tier}>
                    <br />
                    {tier === "primary" ? "主模型" : "轻快模型"} · {role?.model ?? "未配置"}{" "}
                    {conn?.baseUrl}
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
