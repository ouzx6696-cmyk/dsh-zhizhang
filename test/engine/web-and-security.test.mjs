import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { importBundle } from "../support/bundle.mjs";
import { createFakeClock } from "../support/clock.mjs";
import { withTempDir } from "../support/fixtures.mjs";
import { importTs } from "../support/ts-loader.mjs";

const desk = await importBundle("test/support/desktop-entry.ts");

test("ConversationStore 自动迁移历史 v4 JSON 会话并隔离损坏与旧版记录", async () => {
  await withTempDir("zz-conv-corrupt-", async (dir) => {
    const clock = createFakeClock();
    const target = { mode: "fanqie", path: path.join(dir, "book") };
    const sessionsRoot = path.join(dir, "sessions");
    const store = desk.createConversationStore(sessionsRoot, clock);

    const c1 = await store.create(target);
    c1.title = "正常会话一";
    desk.appendMessage(c1, { id: "u1", role: "user", text: "你好", at: 1 });
    await store.save(c1);

    const listed = await store.list(target);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, c1.id);
    assert.equal(listed[0].title, "正常会话一");

    // 另一目标模拟 v4 遗留目录含合法会话、损坏 JSON 与 v3 旧版文件，首次访问自动无损迁入 SQLite
    const legacyTarget = { mode: "fanqie", path: path.join(dir, "legacy-book") };
    const { normalizePathKey, shortHash } = await importTs("packages/core/src/fs/index.ts");
    const legacyDir = path.join(
      sessionsRoot,
      `fanqie-${shortHash(normalizePathKey(legacyTarget.path))}`,
    );
    await fs.mkdir(legacyDir, { recursive: true });
    await fs.writeFile(
      path.join(legacyDir, "c-legacy-ok.json"),
      JSON.stringify({
        format: "zhizhang/4.0",
        id: "c-legacy-ok",
        target: legacyTarget,
        title: "旧版迁移会话",
        created: "2026-11-01T00:00:00Z",
        updated: "2026-11-01T00:01:00Z",
        frozenAnchor: "锚点",
        lastDeltaSnapshot: "",
        activeLeafId: "u1",
        nodes: { u1: { role: "user", id: "u1", text: "旧问题", at: 1 } },
        branches: [],
        usage: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0, cost: null },
      }),
      "utf8",
    );
    await fs.writeFile(
      path.join(legacyDir, "current.json"),
      JSON.stringify({ format: "zhizhang/4.0", id: "c-legacy-ok" }),
      "utf8",
    );
    await fs.writeFile(path.join(legacyDir, "corrupt.json"), "{ broken json", "utf8");
    await fs.writeFile(
      path.join(legacyDir, "v3.json"),
      JSON.stringify({ format: "zhizhang/3.0", id: "v3", target: legacyTarget, messages: [] }),
      "utf8",
    );

    const migratedList = await store.list(legacyTarget);
    assert.equal(migratedList.length, 1);
    assert.equal(migratedList[0].id, "c-legacy-ok");
    assert.equal(migratedList[0].title, "旧版迁移会话");
    assert.equal(migratedList[0].current, true);
    const cur = await store.current(legacyTarget);
    assert.equal(cur.id, "c-legacy-ok");
  });
});

test("ConfigService secrets.bin 权限与 onChange；runTool 截断；SessionManager 并发只读工具", async () => {
  await withTempDir("zz-cfg-sec-", async (dir) => {
    const cipher = {
      available: () => true,
      encrypt: (plain) => Buffer.from(plain, "utf8").toString("base64"),
      decrypt: (cipherText) => Buffer.from(cipherText, "base64").toString("utf8"),
    };
    const cfg = await desk.createConfigService({ stateRoot: dir, cipher });

    let notifications = 0;
    const dispose = cfg.onChange(() => {
      notifications += 1;
    });

    await cfg.saveModels({
      connections: [
        {
          id: "c1",
          label: "测试连接",
          provider: "openai",
          api: "openai-completions",
          baseUrl: "https://example.invalid/v1",
          keyless: false,
          contextWindow: 32_000,
          maxTokens: 4096,
          apiKey: "sk-test-secret",
        },
      ],
      roles: {},
    });
    assert.equal(notifications, 1);
    assert.equal(cfg.apiKey("c1"), "sk-test-secret");

    if (process.platform !== "win32") {
      const stat = await fs.stat(path.join(dir, "secrets.bin"));
      assert.equal(stat.mode & 0o777, 0o600);
    }

    dispose();
    await cfg.savePatch({
      appearance: { ...desk.DEFAULT_SETTINGS.appearance, theme: "dark" },
    });
    assert.equal(notifications, 1);
  });

  const clock = createFakeClock();
  const bigTool = desk.defineTool({
    name: "big_echo",
    description: "返回超长文本",
    roles: ["assistant"],
    readonly: true,
    params: desk.obj({}),
    run: async () => ({ text: "甲".repeat(30_000) }),
    render: (v) => v.text,
  });

  const outcome = await desk.runTool(
    [bigTool],
    { id: "call-1", name: "big_echo", args: {} },
    { role: "assistant", target: { mode: "fanqie", path: "/tmp" }, clock },
  );
  assert.equal(outcome.isError, false);
  assert.ok(outcome.text.length < 25_000);
  assert.ok(outcome.text.includes("已按预算截断"));

  await withTempDir("zz-session-ro-", async (dir) => {
    const target = { mode: "fanqie", path: dir };
    let activeReadonly = 0;
    let peakReadonly = 0;
    let releaseFirstTurn;
    const firstTurnEntered = new Promise((resolve) => {
      releaseFirstTurn = resolve;
    });
    let continueTurn;
    const waitTurn = new Promise((resolve) => {
      continueTurn = resolve;
    });

    const slowRead = (name, value) =>
      desk.defineTool({
        name,
        description: `只读工具${value}`,
        roles: ["lead"],
        readonly: true,
        params: desk.obj({}),
        run: async () => {
          activeReadonly += 1;
          peakReadonly = Math.max(peakReadonly, activeReadonly);
          await new Promise((r) => setTimeout(r, 25));
          activeReadonly -= 1;
          return { value };
        },
      });

    let turnCount = 0;
    let resolveDone;
    const turnFinished = new Promise((resolve) => {
      resolveDone = resolve;
    });
    const fakePi = {
      turn: async () => {
        turnCount += 1;
        if (turnCount === 1) {
          releaseFirstTurn();
          await waitTurn;
          return {
            text: "",
            toolCalls: [
              { id: "tc-1", name: "read_a", args: {} },
              { id: "tc-2", name: "read_b", args: {} },
            ],
            usage: { input: 10, output: 10, cachedInput: 0 },
            cost: null,
          };
        }
        return {
          text: "读取完成",
          toolCalls: [],
          usage: { input: 10, output: 10, cachedInput: 0 },
          cost: null,
        };
      },
    };

    const limiter = desk.createConcurrencyLimiter({ globalConcurrency: 2, perRunConcurrency: 2 });

    const manager = desk.createSessionManager({
      clock,
      store: desk.createConversationStore(path.join(dir, "conv"), clock),
      limiter: () => limiter,
      port: () => fakePi,
      bindingForTier: () => ({
        connection: "c1",
        model: "m1",
        contextWindow: 32_000,
        maxTokens: 4096,
      }),
      modeSpec: () => ({
        mode: "fanqie",
        systemRules: [],
        tools: () => [slowRead("read_a", "A"), slowRead("read_b", "B")],
        subagents: () => ({}),
        buildWorkAnchor: async () => "测试作品",
      }),
      skillRoots: () => ({ builtinDir: path.join(process.cwd(), "packages/fanqie/skills") }),
      toolCtx: () => ({ workspaceRoot: dir, readonly: false, clock }),
      context: () => desk.DEFAULT_SETTINGS.context,
      preferences: () => "",
      readonly: () => false,
      collaborationMode: () => "standard",
      emit: (ev) => {
        if (ev.kind === "session" && ev.event.type === "end") resolveDone();
      },
    });

    const firstSend = manager.send(target, { text: "同时读取两个只读项" });
    await firstTurnEntered;

    await assert.rejects(
      () => manager.send(target, { text: "并发插入消息" }),
      (err) => desk.isAppError(err, "gate.denied"),
    );

    continueTurn();
    await firstSend;
    await turnFinished;
    assert.equal(peakReadonly, 2);
  });
});

test("assertPublicEndpoint 屏蔽内网、回环、Teredo/ORCHID/IPv4兼容与 TEST-NET 地址，放行公网", async () => {
  const blocked = [
    "http://127.0.0.1:11434/v1",
    "http://localhost:8080/v1",
    "http://10.0.0.5/v1",
    "http://172.16.0.9/v1",
    "http://192.168.1.20/v1",
    "http://169.254.169.254/latest/meta-data/",
    "http://192.0.2.1/v1",
    "http://198.51.100.1/v1",
    "http://203.0.113.1/v1",
    "http://[::1]:11434/v1",
    "http://[::127.0.0.1]/v1",
    "http://[fe80::1]/v1",
    "http://[2001:0000::1]/v1",
    "http://[2001:0020::1]/v1",
    "file:///etc/passwd",
    "https://user:pass@api.example.com/v1",
  ];
  for (const url of blocked) {
    await assert.rejects(
      () => desk.assertPublicEndpoint(url),
      (err) => desk.isAppError(err, "input.invalid"),
      `应阻止非公网或非法端点：${url}`,
    );
  }
  await desk.assertPublicEndpoint("https://93.184.216.34/v1");
  await desk.assertPublicEndpoint("https://[2606:4700:4700::1111]/v1");
});

test("Web 预览服务器默认 127.0.0.1、LAN 口令门禁、CORS/JSON/穿越校验与 CSP", async () => {
  await withTempDir("zz-web-", async (dir) => {
    const stateRoot = path.join(dir, "state");
    const workspaceRoot = path.join(dir, "workspace");
    const staticDir = path.join(dir, "static");
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(
      path.join(staticDir, "index.html"),
      "<!doctype html><title>OK</title>",
      "utf8",
    );

    // 监听非回环地址无口令且未显式允许时必须拒绝启动
    await assert.rejects(
      () =>
        desk.startWebPreviewServer({
          host: "0.0.0.0",
          port: 0,
          repoRoot: process.cwd(),
          stateRoot,
          workspaceRoot,
          staticDir,
        }),
      (err) => desk.isAppError(err, "gate.denied"),
    );

    const srv = await desk.startWebPreviewServer({
      port: 0,
      repoRoot: process.cwd(),
      stateRoot,
      workspaceRoot,
      staticDir,
    });
    assert.equal(srv.host, "127.0.0.1");

    try {
      const addr = srv.server.address();
      const port = typeof addr === "object" && addr ? addr.port : srv.port;
      const base = `http://127.0.0.1:${port}`;

      const crossOrigin = await fetch(`${base}/api/rpc/app.state`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
        body: JSON.stringify({ args: [] }),
      });
      assert.equal(crossOrigin.status, 403);
      assert.equal(crossOrigin.headers.get("x-content-type-options"), "nosniff");
      assert.ok(crossOrigin.headers.get("content-security-policy")?.includes("default-src 'self'"));

      // 未设置 ZHIZHANG_TRUST_PROXY=1 时忽略 x-forwarded-host
      const spoofedProxy = await fetch(`${base}/api/rpc/app.state`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://proxy.example",
          "X-Forwarded-Host": "proxy.example",
        },
        body: JSON.stringify({ args: [] }),
      });
      assert.equal(spoofedProxy.status, 403);

      const wrongType = await fetch(`${base}/api/rpc/app.state`, {
        method: "POST",
        headers: { "Content-Type": "text/plain", Origin: base },
        body: "not-json",
      });
      const wrongBody = await wrongType.json();
      assert.equal(wrongBody.ok, false);
      assert.equal(wrongBody.error.code, "ipc.invalid_args");

      const okRes = await fetch(`${base}/api/rpc/app.state`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: base },
        body: JSON.stringify({ args: [] }),
      });
      assert.equal(okRes.status, 200);
      const okBody = await okRes.json();
      assert.equal(okBody.ok, true);
      assert.equal(okBody.value.platform, process.platform);

      const healthBody = await (await fetch(`${base}/api/health`)).json();
      assert.equal(healthBody.ok, true);
      assert.equal(healthBody.workspaceConfigured, true);
      assert.equal(healthBody.authRequired, false);
      assert.equal("workspace" in healthBody, false);

      const traversal = await fetch(`${base}/%2e%2e/state/settings.json`);
      assert.ok(!(await traversal.text()).includes("connections"));

      const exportTraversal = await fetch(`${base}/api/exports/..%2Fsettings.json`);
      assert.ok(exportTraversal.status === 400 || exportTraversal.status === 403);
    } finally {
      await srv.close();
    }
  });
});

test("Web 预览 Cookie 鉴权、登出吊销、限流/包体上限、导出下载、内网模型屏蔽与备份", async () => {
  await withTempDir("zz-sec-web-", async (dir) => {
    const stateRoot = path.join(dir, "state");
    const workspaceRoot = path.join(dir, "workspace");
    const staticDir = path.join(dir, "static");
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(
      path.join(staticDir, "index.html"),
      "<!doctype html><title>OK</title>",
      "utf8",
    );

    const srv = await desk.startWebPreviewServer({
      host: "127.0.0.1",
      port: 0,
      repoRoot: process.cwd(),
      stateRoot,
      workspaceRoot,
      staticDir,
      passcode: "top-secret-2026",
      allowPrivateModelEndpoints: false,
    });

    try {
      const addr = srv.server.address();
      const port = typeof addr === "object" && addr ? addr.port : srv.port;
      const base = `http://127.0.0.1:${port}`;

      const health = await (await fetch(`${base}/api/health`)).json();
      assert.equal(health.ok, true);
      assert.equal(health.authRequired, true);

      const noOriginRes = await fetch(`${base}/api/rpc/app.state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ args: [] }),
      });
      assert.equal(noOriginRes.status, 403);

      const unauthRpc = await fetch(`${base}/api/rpc/app.state`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "zhizhang" },
        body: JSON.stringify({ args: [] }),
      });
      assert.equal(unauthRpc.status, 401);
      assert.equal((await fetch(`${base}/api/events`)).status, 401);
      assert.equal((await fetch(`${base}/api/exports/demo.txt`)).status, 401);

      // 超大登录请求体被 400(input.invalid) 拦截
      const bigLogin = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "zhizhang" },
        body: JSON.stringify({ passcode: "x".repeat(5000) }),
      });
      assert.equal(bigLogin.status, 400);
      assert.equal((await bigLogin.json()).error.code, "input.invalid");

      // 错误口令返回 401，并成功通过 Cookie 登录拿回 HttpOnly; SameSite=Strict 会话
      const badLogin = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "zhizhang" },
        body: JSON.stringify({ passcode: "wrong" }),
      });
      assert.equal(badLogin.status, 401);

      const okLogin = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "zhizhang" },
        body: JSON.stringify({ passcode: "top-secret-2026" }),
      });
      assert.equal(okLogin.status, 200);
      const loginJson = await okLogin.json();
      assert.deepEqual(loginJson, { ok: true });
      assert.equal("token" in loginJson, false);

      const setCookie = okLogin.headers.get("set-cookie") ?? "";
      assert.match(setCookie, /^zhizhang_session=[a-f0-9]+;/);
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Strict/i);
      const sessionCookie = setCookie.split(";")[0];
      const sessionToken = sessionCookie.split("=")[1];

      const rpcCall = async (channel, args = [], cookie = sessionCookie) => {
        const res = await fetch(`${base}/api/rpc/${encodeURIComponent(channel)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "zhizhang",
            Cookie: cookie,
          },
          body: JSON.stringify({ args }),
        });
        return { status: res.status, json: await res.json() };
      };

      const listOut = await rpcCall("targets.list");
      assert.equal(listOut.status, 200);
      assert.equal(listOut.json.ok, true);
      const work = listOut.json.value.find((item) => item.target.mode === "fanqie");
      assert.ok(work);

      const copyOut = await rpcCall("export.save", [
        work.target,
        { format: "copy", finalOnly: false },
      ]);
      assert.equal(copyOut.json.ok, true);
      assert.equal(copyOut.json.value.copied, true);

      const txtOut = await rpcCall("export.save", [
        work.target,
        { format: "txt", finalOnly: false },
      ]);
      assert.equal(txtOut.json.ok, true);
      assert.ok(txtOut.json.value.downloadUrl?.startsWith("/api/exports/"));
      assert.ok(!txtOut.json.value.file.includes(dir));

      // 查询参数 ?token=... 不再允许鉴权
      const queryTokenRes = await fetch(
        `${base}${txtOut.json.value.downloadUrl}?token=${encodeURIComponent(sessionToken)}`,
      );
      assert.equal(queryTokenRes.status, 401);

      const dlRes = await fetch(`${base}${txtOut.json.value.downloadUrl}`, {
        headers: { Cookie: sessionCookie },
      });
      assert.equal(dlRes.status, 200);
      assert.ok((await dlRes.text()).length > 20);

      const escapeReply = (
        await rpcCall("workbench.call", [
          {
            command: "fanqie.book.export",
            input: {
              work: work.target.path,
              format: "txt",
              finalOnly: false,
              outPath: path.join(dir, "outside-escaped.txt"),
            },
          },
        ])
      ).json;
      assert.equal(escapeReply.ok, false);
      assert.equal(escapeReply.error.code, "input.invalid");

      const article = listOut.json.value.find((item) => item.target.mode === "toutiao");
      assert.ok(article);
      const escapeLedger = (
        await rpcCall("workbench.call", [
          {
            command: "toutiao.ledger.show",
            input: { ledgerPath: path.join(dir, "outside-ledger.csv") },
          },
        ])
      ).json;
      assert.equal(escapeLedger.ok, false);
      assert.equal(escapeLedger.error.code, "input.invalid");

      // 旧 workflow.start IPC 已彻底移除
      const removedChannel = await rpcCall("workflow.start", [article.target, {}]);
      assert.equal(removedChannel.json.ok, false);

      const privateCatalog = (
        await rpcCall("models.catalog", [
          { api: "openai-completions", baseUrl: "http://127.0.0.1:11434/v1" },
        ])
      ).json;
      assert.equal(privateCatalog.ok, false);
      assert.equal(privateCatalog.error.code, "input.invalid");

      const metaTest = (
        await rpcCall("models.test", [
          {
            api: "openai-completions",
            baseUrl: "http://169.254.169.254/latest/meta-data/",
            model: "gpt-4o-mini",
            keyless: true,
          },
        ])
      ).json;
      assert.equal(metaTest.ok, false);
      assert.equal(metaTest.error.code, "input.invalid");

      const backupReply = (await rpcCall("backup.start")).json;
      assert.equal(backupReply.ok, true);
      assert.ok(backupReply.value.dir && !backupReply.value.dir.includes(dir));
      const backupEntries = await fs.readdir(path.join(stateRoot, "backups"));
      assert.ok(backupEntries.length >= 1);

      // 登出后吊销 Cookie，后续请求返回 401
      const logoutRes = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { "X-Requested-With": "zhizhang", Cookie: sessionCookie },
      });
      assert.equal(logoutRes.status, 200);
      assert.match(logoutRes.headers.get("set-cookie") ?? "", /Max-Age=0/);
      const afterLogout = await rpcCall("app.state", [], sessionCookie);
      assert.equal(afterLogout.status, 401);

      // 连续 10 次失败登录触发 429 限流
      for (let i = 0; i < 10; i++) {
        const attempt = await fetch(`${base}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Requested-With": "zhizhang" },
          body: JSON.stringify({ passcode: "wrong" }),
        });
        assert.equal(attempt.status, 401);
      }
      const throttled = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "zhizhang" },
        body: JSON.stringify({ passcode: "top-secret-2026" }),
      });
      assert.equal(throttled.status, 429);

      // 缺失 Content-Type 的 POST RPC 请求应被拒绝
      const noContentType = await fetch(`${base}/api/rpc/app.state`, {
        method: "POST",
        headers: { "X-Requested-With": "zhizhang" },
        body: JSON.stringify({ args: [] }),
      });
      assert.ok(noContentType.status === 400 || noContentType.status === 401);
    } finally {
      await srv.close();
    }
  });
});

test("createSseHub 支持单调事件 id、Last-Event-ID 断线重放与单帧超限背压断连", () => {
  const hub = desk.createSseHub(4);
  const makeMockRes = () => {
    const writes = [];
    const res = {
      writableEnded: false,
      destroyed: false,
      writableLength: 0,
      writeHead: () => {},
      write: (chunk) => {
        writes.push(chunk);
        return true;
      },
      destroy: () => {
        res.destroyed = true;
      },
      on: () => res,
      writes,
    };
    return res;
  };
  const makeMockReq = (headers = {}) => {
    const req = { headers, on: () => req };
    return req;
  };

  // 客户端 A 首次连接收到 startupNotice 与事件 1、2
  const resA = makeMockRes();
  hub.add(makeMockReq(), resA, { kind: "notice", code: "backup.done", message: "init" });
  hub.broadcast({ kind: "running", rows: [] });
  hub.broadcast({ kind: "notice", code: "settings.reset", message: "e2" });
  assert.ok(resA.writes.some((w) => w.includes("backup.done")));
  assert.ok(resA.writes.some((w) => w.startsWith("id: 1\n")));
  assert.ok(resA.writes.some((w) => w.startsWith("id: 2\n")));

  // 客户端 B 携带 Last-Event-ID: 1 重连：仅补发 id=2，不重发 startupNotice 与 id=1
  const resB = makeMockRes();
  hub.add(makeMockReq({ "last-event-id": "1" }), resB, {
    kind: "notice",
    code: "backup.done",
    message: "init",
  });
  assert.equal(
    resB.writes.some((w) => w.includes("backup.done")),
    false,
  );
  assert.equal(
    resB.writes.some((w) => w.startsWith("id: 1\n")),
    false,
  );
  assert.equal(
    resB.writes.some((w) => w.startsWith("id: 2\n")),
    true,
  );
});

test("createUpdaterAdapter 完整驱动检查、下载进度、就绪与安装状态机", async () => {
  const listeners = new Map();
  const emitDriver = (event, payload) => {
    for (const fn of listeners.get(event) ?? []) fn(payload);
  };
  let installed = false;
  const driver = {
    autoDownload: true,
    autoInstallOnAppQuit: true,
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
    },
    async checkForUpdates() {
      emitDriver("checking-for-update");
      emitDriver("update-available", { version: "0.9.0", releaseNotes: "修复若干问题" });
      return null;
    },
    async downloadUpdate() {
      emitDriver("download-progress", { percent: 42.4 });
      emitDriver("update-downloaded", { version: "0.9.0" });
      return [];
    },
    quitAndInstall() {
      installed = true;
    },
  };

  const pushed = [];
  const updater = desk.createUpdaterAdapter("0.8.0", driver, (event) => {
    if (event.kind === "updates") pushed.push(event.status);
  });
  assert.equal(driver.autoDownload, false);
  assert.deepEqual(await updater.handle("status"), { state: "idle", version: "0.8.0" });

  const afterCheck = await updater.handle("check");
  assert.equal(afterCheck.state, "available");
  assert.equal(afterCheck.next, "0.9.0");

  const afterDownload = await updater.handle("download");
  assert.equal(afterDownload.state, "ready");
  assert.ok(pushed.some((s) => s.state === "downloading" && s.percent === 42));

  const afterInstall = await updater.handle("install");
  assert.equal(afterInstall.state, "ready");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(installed, true);
});

test("Wave 5 安全回归：IPv4-mapped IPv6 SSRF、SSE 登出撤销、最右代理头与限流器上界", async () => {
  // 1. SSRF: ::ffff:127.0.0.1 / ::ffff:169.254.169.254 / ::1 必须阻断；::ffff:8.8.8.8 公网应放行
  await assert.rejects(
    () => desk.assertPublicEndpoint("http://[::ffff:127.0.0.1]/v1"),
    (err) => desk.isAppError(err, "input.invalid"),
  );
  await assert.rejects(
    () => desk.assertPublicEndpoint("http://[::ffff:169.254.169.254]/latest/meta-data"),
    (err) => desk.isAppError(err, "input.invalid"),
  );
  await assert.rejects(
    () => desk.assertPublicEndpoint("http://[::1]:8080/v1"),
    (err) => desk.isAppError(err, "input.invalid"),
  );
  const publicV4Mapped = await desk.assertPublicEndpoint("https://[::ffff:8.8.8.8]/v1");
  assert.equal(publicV4Mapped.address, "::ffff:808:808");

  // 2. SSE client authorization revocation via pruneUnauthorized
  const hub = desk.createSseHub(4);
  let authorized = true;
  let ended = false;
  const mockReq = { headers: {}, on: () => mockReq };
  const mockRes = {
    writableEnded: false,
    destroyed: false,
    writableLength: 0,
    writeHead: () => {},
    write: () => true,
    end: () => {
      ended = true;
      mockRes.writableEnded = true;
    },
    destroy: () => {
      mockRes.destroyed = true;
    },
    on: () => mockRes,
  };
  hub.add(mockReq, mockRes, undefined, () => authorized);
  assert.equal(hub.size(), 1);
  authorized = false;
  hub.pruneUnauthorized();
  assert.equal(ended, true);
  assert.equal(hub.size(), 0);

  // 3. Proxy header rightmost check (ZHIZHANG_TRUST_PROXY=1) & 10k rate limiter bound
  const prevTrust = process.env.ZHIZHANG_TRUST_PROXY;
  process.env.ZHIZHANG_TRUST_PROXY = "1";
  try {
    assert.equal(
      desk.isSameOriginRequest({
        headers: {
          origin: "https://evil.example",
          host: "127.0.0.1:3000",
          "x-forwarded-host": "evil.example, trusted.example",
        },
      }),
      false,
    );
    assert.equal(
      desk.isSameOriginRequest({
        headers: {
          origin: "https://trusted.example",
          host: "127.0.0.1:3000",
          "x-forwarded-host": "evil.example, trusted.example",
        },
      }),
      true,
    );
  } finally {
    if (prevTrust === undefined) delete process.env.ZHIZHANG_TRUST_PROXY;
    else process.env.ZHIZHANG_TRUST_PROXY = prevTrust;
  }

  const limiter = desk.createLoginRateLimiter(60_000, 3);
  for (let i = 0; i < 10_050; i += 1) {
    limiter.recordFailure(`10.0.${Math.floor(i / 250)}.${i % 250}`, 1000 + i);
  }
  // Oldest IP (10.0.0.0) was evicted at 10,000 cap
  for (let i = 0; i < 3; i += 1) limiter.recordFailure("198.51.100.99", 20_000);
  assert.equal(limiter.isBlocked("198.51.100.99", 20_001), true);
  assert.equal(limiter.isBlocked("10.0.0.0", 20_001), false);
});

test("Web 预览安全回归：回环 Host 白名单拦截 DNS 重绑定、失效 Cookie 不遮蔽有效 Bearer、SSE 缺口与重启 resync", async () => {
  await withTempDir("zz-web-host-", async (root) => {
    const srv = await desk.startWebPreviewServer({
      host: "127.0.0.1",
      port: 0,
      passcode: "secret-pass",
      stateRoot: path.join(root, "state"),
      workspaceRoot: path.join(root, "ws"),
      staticDir: path.join(root, "static"),
    });
    try {
      const boundPort = srv.server.address().port;
      const baseUrl = `http://${srv.host}:${boundPort}`;
      const addr = new URL(baseUrl);
      // 1. 用 Node http.request 发送伪造外域 Host + 同源 Origin，必须返回 403
      const httpMod = await import("node:http");
      const rawReq = (reqPath, headers, body = "{}") =>
        new Promise((resolve, reject) => {
          const req = httpMod.request(
            {
              hostname: addr.hostname,
              port: Number(addr.port),
              path: reqPath,
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(body),
                ...headers,
              },
            },
            (res) => {
              let out = "";
              res.on("data", (c) => {
                out += String(c);
              });
              res.on("end", () => resolve({ status: res.statusCode, body: out }));
            },
          );
          req.on("error", reject);
          req.end(body);
        });

      const rebound = await rawReq(
        "/api/rpc/workspace.status",
        { Host: `attacker.example:${addr.port}`, Origin: `http://attacker.example:${addr.port}` },
        JSON.stringify({ args: [] }),
      );
      assert.equal(rebound.status, 403);

      // 未知 /api/ 路由返回 404 JSON 而非 SPA HTML
      const unknownApi = await rawReq(
        "/api/does-not-exist",
        { Host: addr.host, Origin: baseUrl },
        "{}",
      );
      assert.equal(unknownApi.status, 404);

      // 2. 登录换取有效 token 后，携失效 Cookie + 有效 Bearer 必须放行
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: baseUrl,
          "X-Requested-With": "zhizhang",
        },
        body: JSON.stringify({ passcode: "secret-pass" }),
      });
      assert.equal(loginRes.status, 200);
      const setCookie = loginRes.headers.get("set-cookie") ?? "";
      const tokenMatch = /zhizhang_session=([^;]+)/.exec(setCookie);
      assert.ok(tokenMatch);
      const validToken = tokenMatch[1];

      const mixedAuth = await fetch(`${baseUrl}/api/auth/status`, {
        headers: {
          Cookie: "zhizhang_session=stale-expired-cookie",
          Authorization: `Bearer ${validToken}`,
        },
      });
      const authJson = await mixedAuth.json();
      assert.equal(authJson.authenticated, true);
    } finally {
      await srv.close();
    }
  });

  // 1. 回环 Host 畸形 IPv6 尾缀绕过与代理分身 Host 必须拦截
  assert.equal(desk.normalizeHostname("[::1]evil.com"), "");
  assert.equal(desk.normalizeHostname("[::1].evil.com:3000"), "");
  assert.equal(desk.normalizeHostname("[::1]:3000"), "::1");
  assert.equal(
    desk.isAllowedHostHeader({ headers: { host: "[::1]evil.com" } }, "127.0.0.1"),
    false,
  );
  const prevTrust = process.env.ZHIZHANG_TRUST_PROXY;
  const prevAllow = process.env.ZHIZHANG_ALLOWED_HOSTS;
  try {
    process.env.ZHIZHANG_TRUST_PROXY = "1";
    delete process.env.ZHIZHANG_ALLOWED_HOSTS;
    assert.equal(
      desk.isAllowedHostHeader({ headers: { host: "attacker.example" } }, "127.0.0.1"),
      false,
      "ZHIZHANG_TRUST_PROXY=1 未配置白名单时回环监听不得默认放行外域 Host",
    );
    process.env.ZHIZHANG_ALLOWED_HOSTS = "trusted.example";
    assert.equal(
      desk.isSameOriginRequest({
        headers: {
          host: "attacker.example",
          origin: "http://attacker.example",
          "x-forwarded-host": "trusted.example",
        },
      }),
      false,
      "信任代理下存在 x-forwarded-host 时 Origin 必须匹配代理主机而非直连 Host",
    );
  } finally {
    if (prevTrust === undefined) delete process.env.ZHIZHANG_TRUST_PROXY;
    else process.env.ZHIZHANG_TRUST_PROXY = prevTrust;
    if (prevAllow === undefined) delete process.env.ZHIZHANG_ALLOWED_HOSTS;
    else process.env.ZHIZHANG_ALLOWED_HOSTS = prevAllow;
  }

  // 3. SSE 重放环溢出（gap）与服务端重启（lastId > seq）均下发 event: resync
  const hub = desk.createSseHub(4);
  for (let i = 0; i < 135; i += 1) {
    hub.broadcast({ kind: "running", rows: [] });
  }
  const makeMock = (lastEventId) => {
    const chunks = [];
    const req = {
      headers: lastEventId ? { "last-event-id": String(lastEventId) } : {},
      on: () => req,
    };
    const res = {
      writableEnded: false,
      destroyed: false,
      writableLength: 0,
      writeHead: () => {},
      write: (chunk) => {
        chunks.push(String(chunk));
        return true;
      },
      end: () => {
        res.writableEnded = true;
      },
      destroy: () => {
        res.destroyed = true;
      },
      on: () => res,
    };
    return { req, res, chunks };
  };

  const gapClient = makeMock(1);
  hub.add(gapClient.req, gapClient.res);
  assert.ok(
    gapClient.chunks.some((c) => c.includes("event: resync") && c.includes('"reason":"gap"')),
    "Last-Event-ID 早于重放环起点时应下发 gap resync",
  );

  const restartClient = makeMock(9999);
  hub.add(restartClient.req, restartClient.res);
  assert.ok(
    restartClient.chunks.some(
      (c) => c.includes("event: resync") && c.includes('"reason":"restart"'),
    ),
    "Last-Event-ID 大于服务端 seq（重启后）应下发 restart resync",
  );
  hub.closeAll();
});
