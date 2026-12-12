import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { isAppError } from "@zhizhang/core/errors";
import { createLockService } from "@zhizhang/core/lock";
import { wordDocument } from "../../../apps/desktop/src/exports.js";
import { createRpcHandlers } from "../../../apps/desktop/src/main/ipc/handlers.js";
import { ModeRegistry } from "../../../apps/desktop/src/main/modes.js";
import { createConfigService } from "../../../apps/desktop/src/main/services/config.js";
import { createDiagnostics } from "../../../apps/desktop/src/main/services/diagnostics.js";
import { createStorageHealth } from "../../../apps/desktop/src/main/services/storage-health.js";
import { describeTarget } from "../../../apps/desktop/src/main/services/targets.js";
import {
  createWorkspaceService,
  workspaceRoots,
} from "../../../apps/desktop/src/main/services/workspace.js";
import { createUpdaterAdapter } from "../../../apps/desktop/src/main/updater.js";
import { isDesktopEvent, isWorkspaceStatus } from "../../../apps/desktop/src/shared/events.js";
import { DEFAULT_SETTINGS, parseSettings } from "../../../apps/desktop/src/shared/settings.js";
import { createFakeClock } from "../../support/clock.mjs";
import { withTempDir } from "../../support/fixtures.mjs";
import { createTestAppRuntime, plainCipher } from "../../support/harness.mjs";

test("ConfigService 密钥源隔离、原子回滚、权限收紧、legacy 预算键拒绝与 Diagnostics 去敏", async () => {
  // 1. V4.0+ 严格校验 engine 配置，拒绝已移除的旧版预算键 inputBudget/runBudget/moneyCap
  assert.throws(
    () =>
      parseSettings({
        ...DEFAULT_SETTINGS,
        engine: {
          ...DEFAULT_SETTINGS.engine,
          inputBudget: 8000,
        },
      }),
    (err) => isAppError(err, "input.invalid"),
  );
  assert.equal(DEFAULT_SETTINGS.engine.collaborationMode, "standard");

  // 2. saveModels：同源改标签保留密钥，改 origin 或 provider 清空密钥
  await withTempDir("zz-cfg-origin-", async (dir) => {
    const config = await createConfigService({ stateRoot: dir, cipher: plainCipher });
    const baseConn = {
      id: "c1",
      label: "主端",
      provider: "openai-compatible",
      api: "openai-completions",
      baseUrl: "https://api.example.com/v1",
      keyless: false,
      contextWindow: 128000,
      maxTokens: 4096,
    };
    await config.saveModels({
      connections: [{ ...baseConn, apiKey: "sk-secret-keep-origin" }],
      roles: {},
    });
    assert.equal(config.apiKey("c1"), "sk-secret-keep-origin");

    await config.saveModels({
      connections: [{ ...baseConn, label: "改名", baseUrl: "https://api.example.com/v2" }],
      roles: {},
    });
    assert.equal(config.apiKey("c1"), "sk-secret-keep-origin");

    await config.saveModels({
      connections: [{ ...baseConn, baseUrl: "https://evil.example.net/v1" }],
      roles: {},
    });
    assert.equal(config.apiKey("c1"), "");

    await config.saveModels({
      connections: [{ ...baseConn, apiKey: "sk-secret-provider" }],
      roles: {},
    });
    await config.saveModels({
      connections: [{ ...baseConn, provider: "deepseek" }],
      roles: {},
    });
    assert.equal(config.apiKey("c1"), "");

    if (process.platform !== "win32") {
      const settingsMode = (await fs.stat(path.join(dir, "settings.json"))).mode & 0o777;
      const secretsMode = (await fs.stat(path.join(dir, "secrets.bin"))).mode & 0o777;
      assert.equal(settingsMode, 0o600);
      assert.equal(secretsMode, 0o600);
    }
  });

  // 3. saveModels 写盘失败时回滚 secrets.bin 与内存态；加密不可用 reset() 清理 secrets.bin
  await withTempDir("zz-cfg-atomic-", async (dir) => {
    const cipher = {
      available: () => true,
      encrypt: (v) => `enc:${v}`,
      decrypt: (v) => v.replace(/^enc:/, ""),
    };
    const cfg = await createConfigService({ stateRoot: dir, cipher });
    await cfg.saveModels({
      connections: [
        {
          id: "c1",
          label: "旧端",
          provider: "openai-compatible",
          api: "openai-completions",
          baseUrl: "https://old.example.com/v1",
          contextWindow: 128000,
          maxTokens: 4096,
          keyless: false,
          apiKey: "old-secret-key",
        },
      ],
      roles: { primary: { connection: "c1", model: "m1" } },
    });
    assert.equal(cfg.apiKey("c1"), "old-secret-key");

    const settingsPath = path.join(dir, "settings.json");
    await fs.rm(settingsPath, { force: true });
    await fs.mkdir(settingsPath);
    await assert.rejects(() =>
      cfg.saveModels({
        connections: [
          {
            id: "c1",
            label: "新端",
            provider: "openai-compatible",
            api: "openai-completions",
            baseUrl: "https://new.example.com/v1",
            contextWindow: 128000,
            maxTokens: 4096,
            keyless: false,
            apiKey: "new-secret-key",
          },
        ],
        roles: { primary: { connection: "c1", model: "m2" } },
      }),
    );
    assert.equal(cfg.apiKey("c1"), "old-secret-key");
    const diskSecrets = await fs.readFile(path.join(dir, "secrets.bin"), "utf8");
    assert.match(diskSecrets, /enc:old-secret-key/);
    assert.doesNotMatch(diskSecrets, /new-secret-key/);

    await fs.rm(settingsPath, { recursive: true, force: true });
    const unavailableCfg = await createConfigService({
      stateRoot: dir,
      cipher: { available: () => false, encrypt: () => "", decrypt: () => "" },
    });
    assert.ok(unavailableCfg.issue());
    await unavailableCfg.reset();
    await assert.rejects(() => fs.stat(path.join(dir, "secrets.bin")));
  });

  // 4. Diagnostics 日志与导出自动去敏密钥、Token、循环引用与宿主机路径
  await withTempDir("zz-diag-", async (dir) => {
    const clock = createFakeClock();
    const diag = createDiagnostics(path.join(dir, "logs"), clock);
    diag.write("model.error", {
      message:
        "Authorization Bearer abcdef123456 failed with sk-secret12345678 at C:\\Users\\bob\\book.md",
      apiKey: "should-drop",
      prompt: "should-drop-text",
    });
    const outFile = path.join(dir, "diag.json");
    const circular = { self: null };
    circular.self = circular;
    await diag.export(outFile, {
      apiKey: "sk-must-not-appear",
      passcode: "lan-secret-123",
      circular,
      err: new Error(
        "failed at file:///C:/Users/bob/proj?key=AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234",
      ),
      note: [
        "failed at C:/Users/alice/secret.txt",
        "UNC \\\\fileserver\\share\\draft.md",
        "JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF1234567890",
        "zhipu 1234567890abcdef12345678.AbCdEfGhIjKlMnOp",
        "ghp_abcdefghijklmnopqrstuvwxyz123456",
        "Basic dXNlcjpwYXNzMTIzNDU=",
        "https://alice:topsecret@api.example.com/v1?api_key=my_query_secret",
        "zhizhang_session=deadbeef12345678",
        "rk-anothersecret99",
        '{"x-api-key": "quotedJsonSecret999"}',
        'api_key="quotedEqSecret888"',
        "Error at C:\\Users\\John Doe\\Novels\\secret.md with code 500",
      ].join(" | "),
    });
    const exportedText = await fs.readFile(outFile, "utf8");
    for (const leaked of [
      "sk-secret12345678",
      "sk-must-not-appear",
      "lan-secret-123",
      "rk-anothersecret99",
      "abcdef123456",
      "C:\\Users\\bob",
      "C:/Users/alice",
      "\\\\fileserver\\share",
      "AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234",
      "eyJhbGciOiJIUzI1NiJ9",
      "1234567890abcdef12345678.AbCdEfGhIjKlMnOp",
      "ghp_abcdefghijklmnopqrstuvwxyz123456",
      "dXNlcjpwYXNzMTIzNDU=",
      "topsecret",
      "my_query_secret",
      "deadbeef12345678",
      "quotedJsonSecret999",
      "quotedEqSecret888",
      "John Doe",
      "Novels",
      "secret.md",
      "should-drop-text",
    ]) {
      assert.equal(exportedText.includes(leaked), false, `诊断包泄露敏感片段：${leaked}`);
    }
  });
});

test("AppRuntime 生命周期、diagnostics.report IPC 与 createRpcHandlers 只读/沙箱/SSRF 边界", async () => {
  await withTempDir("zz-runtime-rpc-", async (base) => {
    const { runtime, stateRoot, wsRoot, emitted } = await createTestAppRuntime(base);
    try {
      const rpc = createRpcHandlers(runtime.services);

      assert.equal(rpc.has("app.state"), true);
      assert.equal(rpc.has("workflow.start"), false);

      const initState = await rpc.invoke("app.state", []);
      assert.equal(initState.ok, true);
      assert.equal(initState.value.workspace.root, wsRoot);
      assert.equal(initState.value.workspace.readonly, false);

      // 未知渠道与非法参数拦截
      const removedChannel = await rpc.invoke("workflow.start", []);
      assert.equal(removedChannel.ok, false);
      assert.equal(removedChannel.error.code, "ipc.invalid_args");

      const badArgs = await rpc.invoke("diagnostics.report", [{ source: "", message: "" }]);
      assert.equal(badArgs.ok, false);
      assert.equal(badArgs.error.code, "input.invalid");

      // diagnostics.report IPC 将渲染层报错去敏写入 main.log 并可随诊断包导出
      const repReply = await rpc.invoke("diagnostics.report", [
        {
          source: "boundary",
          name: "TypeError",
          message: "fail with sk-secret99999999 at C:\\Users\\bob\\secret.md",
          stack: "Error at C:\\Users\\bob\\app.tsx:10:2",
        },
      ]);
      assert.equal(repReply.ok, true);
      const diagOut = path.join(base, "diag-rpc.json");
      await runtime.services.diagnostics(diagOut);
      const diagJson = await fs.readFile(diagOut, "utf8");
      assert.match(diagJson, /renderer_error/);
      assert.doesNotMatch(diagJson, /sk-secret99999999/);
      assert.doesNotMatch(diagJson, /C:\\\\Users\\\\bob/);
      const logContent = await fs.readFile(path.join(stateRoot, "logs", "main.log"), "utf8");
      assert.match(logContent, /renderer_error/);

      // SSRF 与危险协议边界：source.fetch、models.catalog、app.openExternal 拦截内网 URL 与危险协议
      const ssrfSource = await rpc.invoke("source.fetch", ["http://127.0.0.1:8080/secret"]);
      assert.equal(ssrfSource.ok, false);
      assert.equal(ssrfSource.error.code, "input.invalid");

      const ssrfModel = await rpc.invoke("models.catalog", [
        {
          connectionId: "c1",
          source: "endpoint",
          draft: {
            api: "openai-completions",
            baseUrl: "http://169.254.169.254/latest/meta-data/",
            keyless: true,
          },
        },
      ]);
      assert.equal(ssrfModel.ok, false);
      assert.equal(ssrfModel.error.code, "input.invalid");

      const openExtRejected = await rpc.invoke("app.openExternal", ["javascript:alert(1)"]);
      assert.equal(openExtRejected.ok, false);
      assert.equal(openExtRejected.error.code, "input.invalid");

      // 创建作品并测试路径沙箱边界
      const roots = workspaceRoots(wsRoot);
      const workCreated = await rpc.invoke("workbench.call", [
        {
          command: "fanqie.work.create",
          input: { root: roots.fanqie, title: "边界测试书", premise: "开篇", grade: "economy" },
        },
      ]);
      assert.equal(workCreated.ok, true);
      assert.ok(emitted.some((ev) => ev.kind === "workspace.changed"));

      const workPath = workCreated.value.workPath;
      const inspectRpc = await rpc.invoke("workbench.call", [
        {
          command: "fanqie.work.inspect",
          input: {
            work: workPath,
            includeSeams: true,
            includeVoiceBaseline: true,
            includeOverdueForeshadowing: true,
          },
        },
      ]);
      assert.equal(inspectRpc.ok, true);
      assert.equal(inspectRpc.value.chapterCount, 0);

      // session.new / session.handoff 支持透传 cognitivePhase
      const newSess = await rpc.invoke("session.new", [
        { mode: "fanqie", path: workPath },
        { cognitivePhase: "plan" },
      ]);
      assert.equal(newSess.ok, true);
      assert.equal(newSess.value.cognitivePhase, "plan");

      const handoffSess = await rpc.invoke("session.handoff", [
        { mode: "fanqie", path: workPath },
        { cognitivePhase: "edit", instructions: "交接进入审改态" },
      ]);
      assert.equal(handoffSess.ok, true);
      assert.equal(handoffSess.value.conversation.cognitivePhase, "edit");

      // session.send 参数校验合法/非法 cognitivePhase（在无模型配置时合法 phase 走到模型未配置，非法 phase 报 input.invalid）
      const badPhaseSend = await rpc.invoke("session.send", [
        { mode: "fanqie", path: workPath },
        { text: "测试", cognitivePhase: 123 },
      ]);
      assert.equal(badPhaseSend.ok, false);
      assert.equal(badPhaseSend.error.code, "input.invalid");

      const outsideTarget = await rpc.invoke("session.view", [
        { mode: "fanqie", path: path.join(base, "outside-work") },
      ]);
      assert.equal(outsideTarget.ok, false);
      assert.equal(outsideTarget.error.code, "input.invalid");

      // 只读租约模式下：读命令放行、写命令被 storage.locked(readonly=true) 拒绝
      const competingClock = createFakeClock();
      const competingLocks = createLockService(competingClock);
      const competingWs = createWorkspaceService({ locks: competingLocks, clock: competingClock });
      const roWsDir = path.join(base, "ws-readonly");
      await fs.mkdir(roWsDir, { recursive: true });
      const open1 = await competingWs.open(roWsDir);
      assert.equal(open1.readonly, false);

      // 当前 runtime 重新打开被另一实例占用的写作区 -> readonly: true
      const open2 = await runtime.openWorkspace(roWsDir);
      assert.equal(open2.readonly, true);

      const writeBlocked = await rpc.invoke("workbench.call", [
        {
          command: "fanqie.work.create",
          input: {
            root: workspaceRoots(roWsDir).fanqie,
            title: "只读拦截书",
            premise: "p",
            grade: "economy",
          },
        },
      ]);
      assert.equal(writeBlocked.ok, false);
      assert.equal(writeBlocked.error.code, "storage.locked");
      assert.equal(writeBlocked.error.data?.readonly, true);

      const readAllowed = await rpc.invoke("workbench.call", [
        { command: "skills.list", input: { mode: "fanqie" } },
      ]);
      assert.equal(readAllowed.ok, true);

      // 只读模式下 fanqie.work.inspect 同样放行且不触写盘
      const roWorkRes = await rpc.invoke("workbench.call", [
        { command: "fanqie.work.inspect", input: { work: workPath } },
      ]);
      // workPath 属于旧工作区，在切换至 roWsDir 后应被路径沙箱拦截
      assert.equal(roWorkRes.ok, false);
      assert.equal(roWorkRes.error.code, "input.invalid");

      // 接管租约后恢复可写
      const taken = await runtime.services.workspace.takeOver(open2.owner ?? "");
      assert.equal(taken.readonly, false);
      await competingWs.release();
    } finally {
      await runtime.dispose();
    }
  });
});

test("StorageHealth、ModeRegistry、WorkspaceService、describeTarget、UpdaterAdapter 与 wordDocument", async () => {
  await withTempDir("zz-health-svc-", async (dir) => {
    const clock = createFakeClock();
    const locks = createLockService(clock);
    const ws = createWorkspaceService({ locks, clock });
    const status = await ws.open(dir);
    assert.equal(status.configured, true);

    // 遗留租约写锁识别与清理
    const staleLeaseDir = path.join(dir, ".zhizhang-lock-work-dead");
    await fs.mkdir(staleLeaseDir, { recursive: true });
    await fs.writeFile(
      path.join(staleLeaseDir, "owner.json"),
      JSON.stringify({
        pid: 9999999,
        host: os.hostname(),
        owner: "crashed",
        acquiredAt: clock.iso(),
      }),
    );
    const healthSvc = createStorageHealth({
      locks,
      workspace: () => ws.status(),
      clock,
    });
    const scan1 = await healthSvc.inspect();
    const foundLock = scan1.staleLocks.find(
      (l) => path.basename(l.lockDir) === ".zhizhang-lock-work-dead",
    );
    assert.ok(foundLock);
    await healthSvc.recover({ kind: "clear-lock", lockDir: foundLock.lockDir });
    const scan2 = await healthSvc.inspect();
    assert.equal(
      scan2.staleLocks.some((l) => path.basename(l.lockDir) === ".zhizhang-lock-work-dead"),
      false,
    );

    // ModeRegistry 拒绝未知模式 & describeTarget 校验未知目标
    assert.throws(
      () => ModeRegistry.get("podcast"),
      (err) => isAppError(err, "input.invalid"),
    );
    await assert.rejects(
      () =>
        describeTarget(
          { mode: "fanqie", path: path.join(status.roots.fanqie, "missing") },
          status.roots,
        ),
      (err) => isAppError(err, "input.not_found"),
    );
    await ws.release();
  });

  // createUpdaterAdapter 状态机与 IPC_PARSERS 边界
  const listeners = new Map();
  let quitInstalled = 0;
  let installStarted = 0;
  const events = [];
  const updater = createUpdaterAdapter(
    "5.2.0",
    {
      autoDownload: true,
      autoInstallOnAppQuit: false,
      on(ev, fn) {
        listeners.set(ev, fn);
      },
      async checkForUpdates() {
        listeners.get("checking-for-update")?.();
        listeners.get("update-available")?.({
          version: "5.3.0",
          releaseNotes: [{ note: "新增特性" }],
        });
      },
      async downloadUpdate() {
        listeners.get("download-progress")?.({ percent: 42.4 });
        listeners.get("update-downloaded")?.({ version: "5.3.0", releaseNotes: "准备就绪" });
      },
      quitAndInstall() {
        quitInstalled += 1;
      },
    },
    (ev) => events.push(ev),
    () => {
      installStarted += 1;
    },
  );
  assert.equal((await updater.handle("status")).state, "idle");
  assert.equal((await updater.handle("check")).state, "available");
  assert.equal((await updater.handle("download")).state, "ready");
  await updater.handle("install");
  assert.equal(installStarted, 1);
  await new Promise((r) => setImmediate(r));
  assert.equal(quitInstalled, 1);
  assert.ok(events.some((e) => e.kind === "updates" && e.status.state === "downloading"));

  // wordDocument 生成合法 DOCX ZIP 字节流（PK 魔数）
  const docxBuf = await wordDocument("夜航船", "第一段正文。\n\n第二段正文。");
  assert.ok(Buffer.isBuffer(docxBuf) && docxBuf.length > 200);
  assert.equal(docxBuf.subarray(0, 2).toString("utf8"), "PK");

  // isWorkspaceStatus / isDesktopEvent 零 as 运行时守卫
  const validWs = {
    root: "/ws",
    configured: true,
    readonly: false,
    roots: { fanqie: "/ws/fq", toutiao: "/ws/tt", library: "/ws/lib" },
  };
  assert.equal(isWorkspaceStatus(validWs), true);
  assert.equal(isWorkspaceStatus({ ...validWs, roots: null }), false);
  assert.equal(isWorkspaceStatus({ ...validWs, owner: 123 }), false);

  assert.equal(isDesktopEvent({ kind: "workspace.status", status: validWs }), true);
  assert.equal(
    isDesktopEvent({
      kind: "session",
      target: { mode: "fanqie", path: "/ws/fq/book" },
      conversationId: "c1",
      event: { type: "phase_changed", from: "write", to: "edit" },
    }),
    true,
  );
  assert.equal(
    isDesktopEvent({
      kind: "workspace.changed",
      target: { mode: "fanqie", path: "/ws/fq/book" },
      revision: "r1",
      scope: "chapter",
    }),
    true,
  );
  assert.equal(
    isDesktopEvent({
      kind: "workspace.changed",
      target: { mode: "fanqie", path: "/ws/fq/book" },
      revision: "r1",
      scope: "invalid_scope",
    }),
    false,
  );
  assert.equal(isDesktopEvent({ kind: "unknown.kind" }), false);
});
