import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { createLoginRateLimiter } from "../../../apps/desktop/src/server/auth.js";
import {
  isAllowedHostHeader,
  isSameOriginRequest,
  normalizeHostname,
} from "../../../apps/desktop/src/server/http-io.js";
import { createSseHub } from "../../../apps/desktop/src/server/sse.js";
import { startWebPreviewServer } from "../../../apps/desktop/src/server/web-server.js";
import { withTempDir } from "../../support/fixtures.mjs";
import { createMockSseClient, REPO_ROOT } from "../../support/harness.mjs";

test("Web 预览未设口令：自动种子示例、同源校验、健康检查与路径穿越拦截", async () => {
  await withTempDir("zz-sec-noauth-", async (dir) => {
    const stateRoot = path.join(dir, "state");
    const workspaceRoot = path.join(dir, "workspace");
    const staticDir = path.join(dir, "static");
    await fs.mkdir(staticDir, { recursive: true });
    await fs.writeFile(
      path.join(staticDir, "index.html"),
      "<!doctype html><title>OK</title>",
      "utf8",
    );

    const srv = await startWebPreviewServer({
      host: "127.0.0.1",
      port: 0,
      repoRoot: REPO_ROOT,
      stateRoot,
      workspaceRoot,
      staticDir,
    });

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

    const srv = await startWebPreviewServer({
      host: "127.0.0.1",
      port: 0,
      repoRoot: REPO_ROOT,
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

      const bigLogin = await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Requested-With": "zhizhang" },
        body: JSON.stringify({ passcode: "x".repeat(5000) }),
      });
      assert.equal(bigLogin.status, 400);
      assert.equal((await bigLogin.json()).error.code, "input.invalid");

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
      const manifest = JSON.parse(
        await fs.readFile(
          path.join(stateRoot, "backups", backupReply.value.dir, "zhizhang-backup-manifest.json"),
          "utf8",
        ),
      );
      assert.equal(manifest.includeRecovery, true);
      assert.equal(manifest.roots.length, 1);
      assert.equal((await rpcCall("backup.start", [true])).json.ok, false);

      const logoutRes = await fetch(`${base}/api/auth/logout`, {
        method: "POST",
        headers: { "X-Requested-With": "zhizhang", Cookie: sessionCookie },
      });
      assert.equal(logoutRes.status, 200);
      assert.match(logoutRes.headers.get("set-cookie") ?? "", /Max-Age=0/);
      const afterLogout = await rpcCall("app.state", [], sessionCookie);
      assert.equal(afterLogout.status, 401);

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

test("Host 白名单、代理头信任、登录限流淘汰、DNS 重绑定拦截与 SSE 背压/gap/restart", async () => {
  // 1. 回环 Host 畸形 IPv6 尾缀绕过与代理分身 Host 拦截
  assert.equal(normalizeHostname("[::1]evil.com"), "");
  assert.equal(normalizeHostname("[::1].evil.com:3000"), "");
  assert.equal(normalizeHostname("[::1]:3000"), "::1");
  assert.equal(isAllowedHostHeader({ headers: { host: "[::1]evil.com" } }, "127.0.0.1"), false);

  const prevTrust = process.env.ZHIZHANG_TRUST_PROXY;
  const prevAllow = process.env.ZHIZHANG_ALLOWED_HOSTS;
  try {
    process.env.ZHIZHANG_TRUST_PROXY = "1";
    delete process.env.ZHIZHANG_ALLOWED_HOSTS;
    assert.equal(
      isAllowedHostHeader({ headers: { host: "attacker.example" } }, "127.0.0.1"),
      false,
    );
    process.env.ZHIZHANG_ALLOWED_HOSTS = "trusted.example";
    assert.equal(
      isSameOriginRequest({
        headers: {
          origin: "https://evil.example",
          host: "127.0.0.1:3000",
          "x-forwarded-host": "evil.example, trusted.example",
        },
      }),
      false,
    );
    assert.equal(
      isSameOriginRequest({
        headers: {
          origin: "https://trusted.example",
          host: "127.0.0.1:3000",
          "x-forwarded-host": "evil.example, trusted.example",
        },
      }),
      true,
    );
    assert.equal(
      isSameOriginRequest({
        headers: {
          host: "attacker.example",
          origin: "http://attacker.example",
          "x-forwarded-host": "trusted.example",
        },
      }),
      false,
    );
  } finally {
    if (prevTrust === undefined) delete process.env.ZHIZHANG_TRUST_PROXY;
    else process.env.ZHIZHANG_TRUST_PROXY = prevTrust;
    if (prevAllow === undefined) delete process.env.ZHIZHANG_ALLOWED_HOSTS;
    else process.env.ZHIZHANG_ALLOWED_HOSTS = prevAllow;
  }

  // 2. 登录失败限流 Map 有界淘汰
  const limiter = createLoginRateLimiter(60_000, 3);
  for (let i = 0; i < 10_050; i += 1) {
    limiter.recordFailure(`10.0.${Math.floor(i / 250)}.${i % 250}`, 1000 + i);
  }
  for (let i = 0; i < 3; i += 1) limiter.recordFailure("198.51.100.99", 20_000);
  assert.equal(limiter.isBlocked("198.51.100.99", 20_001), true);
  assert.equal(limiter.isBlocked("10.0.0.0", 20_001), false);

  // 3. DNS 重绑定外域 Host 拦截 & 失效 Cookie 不遮蔽有效 Bearer
  await withTempDir("zz-web-host-", async (root) => {
    const srv = await startWebPreviewServer({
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
      const rawReq = (reqPath, headers, body = "{}") =>
        new Promise((resolve, reject) => {
          const req = http.request(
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

      const unknownApi = await rawReq(
        "/api/does-not-exist",
        { Host: addr.host, Origin: baseUrl },
        "{}",
      );
      assert.equal(unknownApi.status, 404);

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
      const tokenMatch = /zhizhang_session=([^;]+)/.exec(loginRes.headers.get("set-cookie") ?? "");
      assert.ok(tokenMatch);
      const mixedAuth = await fetch(`${baseUrl}/api/auth/status`, {
        headers: {
          Cookie: "zhizhang_session=stale-expired-cookie",
          Authorization: `Bearer ${tokenMatch[1]}`,
        },
      });
      assert.equal((await mixedAuth.json()).authenticated, true);
    } finally {
      await srv.close();
    }
  });

  // 4. createSseHub：慢客户端背压剔除 + gap / restart resync 事件
  const slowHub = createSseHub(2);
  const c1 = createMockSseClient();
  c1.res.writableLength = 1_000_000;
  slowHub.add(c1.req, c1.res);
  slowHub.broadcast({ kind: "running", rows: [] });
  assert.equal(c1.res.destroyed, true);
  slowHub.closeAll();

  const hub = createSseHub(4);
  for (let i = 0; i < 135; i += 1) {
    hub.broadcast({ kind: "running", rows: [] });
  }
  const gapClient = createMockSseClient({ "last-event-id": "1" });
  hub.add(gapClient.req, gapClient.res);
  assert.ok(
    gapClient.writes.some((c) => c.includes("event: resync") && c.includes('"reason":"gap"')),
  );

  const restartClient = createMockSseClient({ "last-event-id": "9999" });
  hub.add(restartClient.req, restartClient.res);
  assert.ok(
    restartClient.writes.some(
      (c) => c.includes("event: resync") && c.includes('"reason":"restart"'),
    ),
  );
  hub.closeAll();
});
