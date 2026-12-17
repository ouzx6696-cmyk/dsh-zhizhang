import assert from "node:assert/strict";
import test from "node:test";
import { createModelServices } from "../../../apps/desktop/src/main/models.js";
import {
  destinationLabel,
  modelDestination,
  policyForPath,
  resolveModelRoute,
} from "../../../apps/desktop/src/shared/roles.js";

test("设置展示与主进程路由一致：路径、未配置、主档、仅本机、允许与过期；展示只含源站", () => {
  const models = {
    connections: [
      { id: "a", provider: "test", baseUrl: "http://127.0.0.1:3000/v1" },
      { id: "b", provider: "test", baseUrl: "https://other.example/custom?demo=1" },
    ],
    roles: {
      primary: { connection: "a", model: "本机" },
      fast: { connection: "b", model: "云端" },
    },
  };
  const allow = {
    path: "C:/NOVEL/",
    policy: "allowed",
    primary: modelDestination(models, "primary"),
    fast: modelDestination(models, "fast"),
  };
  const settings = { models, engine: { concurrency: { global: 1, perRun: 1 }, modelPolicies: [] } };
  const service = createModelServices({
    config: {
      settings: () => settings,
      connection: (id) => models.connections.find((c) => c.id === id),
    },
  });
  const preview = (reason, rule) => {
    const path = "c:\\novel";
    settings.engine.modelPolicies = rule ? [{ path: allow.path, ...rule }] : [];
    const result = resolveModelRoute(
      models,
      "fast",
      policyForPath(settings.engine.modelPolicies, path),
    );
    assert.equal(result.reason, reason);
    if (result.binding)
      assert.equal(service.bindingForTier("fast", path).connection, result.binding.connection);
    else
      assert.throws(() => service.bindingForTier("fast", path), {
        code: reason === "missing" ? "model.auth" : "gate.denied",
      });
  };
  assert.equal(destinationLabel(models, models.roles.fast), "云端 · https://other.example");
  preview("local_fallback");
  preview("primary_only", { policy: "primary" });
  preview("local_fallback", { policy: "local" });
  preview("configured", allow);
  models.connections[1].baseUrl = "https://changed.example";
  preview("expired", allow);
  models.connections[0].baseUrl = "https://remote.example";
  preview("local_required", { policy: "local" });
  delete models.roles.fast;
  preview("fast_unset");
  delete models.roles.primary;
  preview("missing");
});
