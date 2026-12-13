import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { activeMessages, appendMessage, createConversationStore } from "@zhizhang/agent";
import { createRpcHandlers } from "../../../apps/desktop/src/main/ipc/handlers.js";
import { createBackupController } from "../../../apps/desktop/src/main/services/backup.js";
import { createFakeClock } from "../../support/clock.mjs";
import { withTempDir } from "../../support/fixtures.mjs";
import { createTestAppRuntime, REPO_ROOT } from "../../support/harness.mjs";

const exec = promisify(execFile);
const backup = (...args) =>
  exec(process.execPath, [path.join(REPO_ROOT, "scripts/backup.mjs"), ...args]);
const manifestFile = "zhizhang-backup-manifest.json";
const readManifest = async (dir) =>
  JSON.parse(await fs.readFile(path.join(dir, manifestFile), "utf8"));

test("桌面 IPC 备份：WAL 会话与当前指针可还原，旧 sessions 空目录不参与，不携带设置与密钥", async () => {
  await withTempDir("zz-session-backup-", async (base) => {
    const out = path.join(base, "备份 存放");
    await fs.mkdir(out);
    const { runtime, stateRoot, wsRoot, emitted } = await createTestAppRuntime(base, {
      host: {
        pickBackupDir: async () => out,
        runBackup: async (script, args, signal) => {
          await exec(process.execPath, [script, ...args], { signal });
        },
      },
    });
    try {
      const rpc = createRpcHandlers(runtime.services);
      async function save(include) {
        const reply = await rpc.invoke("backup.start", [include]);
        assert.equal(reply.ok, true, JSON.stringify(reply));
        return reply.value.dir;
      }
      const empty = await save(true);
      assert.equal((await readManifest(empty)).sessions.status, "empty");
      await backup("--verify", empty);
      const target = { mode: "fanqie", path: path.join(wsRoot, "长篇", "样本") };
      const clock = createFakeClock();
      const store = createConversationStore(path.join(stateRoot, "sessions"), clock);
      const first = await store.create(target, { title: "初稿" });
      appendMessage(first, {
        role: "user",
        at: clock.now(),
        id: "original",
        text: "风铃声响了三下。",
      });
      await store.save(first);
      const second = await store.create(target, { title: "复核" });
      await store.select(target, first.id);
      await fs.writeFile(path.join(stateRoot, "secrets.bin"), "synthetic only");
      assert.ok((await fs.stat(path.join(stateRoot, "state.sqlite-wal"))).size > 0);
      const saved = await save(true);
      const manifest = await readManifest(saved);
      assert.equal(manifest.version, 2);
      assert.equal(manifest.sessions.status, "snapshot");
      assert.equal(manifest.sessions.conversations, 2);
      assert.equal(manifest.sessions.pointers, 1);
      assert.equal(manifest.roots.length, 1);
      assert.deepEqual((await fs.readdir(saved)).sort(), ["root-1", "state.sqlite", manifestFile]);
      await fs.mkdir(path.join(stateRoot, "sessions"), { recursive: true });
      const savedAgain = await save(true);
      await backup("--verify", savedAgain);
      assert.equal((await readManifest(savedAgain)).sessions.conversations, 2);
      const plain = await save(false);
      assert.equal((await readManifest(plain)).sessions.status, "excluded");
      await assert.rejects(fs.stat(path.join(plain, "state.sqlite")), { code: "ENOENT" });
      await assert.rejects(
        backup("--restore-sessions", plain, "--output", path.join(base, "invalid")),
        /没有可恢复/,
      );
      const targetState = path.join(base, "干净 状态目录");
      await store.select(target, second.id);
      await store.remove(target, first.id);
      await backup("--restore-sessions", saved, "--output", targetState);
      await assert.rejects(backup("--restore-sessions", saved, "--output", targetState), /EEXIST/);
      const restored = createConversationStore(path.join(targetState, "sessions"), clock);
      const current = await restored.current(target);
      assert.equal(current.id, first.id);
      assert.equal(activeMessages(current)[0].text, "风铃声响了三下。");
      assert.equal((await restored.open(target, second.id)).title, "复核");
      assert.equal((await restored.list(target)).length, 2);
      assert.equal((await store.list(target)).length, 1);
      await backup("--verify", saved);
      await fs.appendFile(path.join(saved, "state.sqlite"), "broken");
      await assert.rejects(backup("--verify", saved), /会话快照校验失败/);
      assert.equal(emitted.filter((e) => e.code === "backup.done").length, 4);
    } finally {
      await runtime.dispose();
    }
  });
});

test("会话备份：兼容 v1 根目录清单；损坏或中断不发布完成标记；拒绝整状态目录", async () => {
  await withTempDir("zz-backup-v1-", async (base) => {
    const work = path.join(base, "work"),
      state = path.join(base, "state"),
      dest = path.join(base, "success");
    await fs.mkdir(work);
    await fs.writeFile(path.join(work, "稿.txt"), "旧稿");
    await fs.mkdir(state);
    await backup("--source", work, "--output", dest);
    const { roots, createdAt, includeRecovery } = await readManifest(dest);
    await fs.writeFile(
      path.join(dest, manifestFile),
      JSON.stringify({ version: 1, roots, createdAt, includeRecovery }),
    );
    await backup("--verify", dest);
    const db = path.join(state, "state.sqlite");
    const bad = path.join(base, "bad");
    await fs.writeFile(db, "not sqlite");
    await assert.rejects(backup("--source", work, "--state-db", db, "--output", bad), /备份失败/);
    await assert.rejects(backup("--verify", bad), /未完成/);
    await assert.rejects(
      backup("--source", state, "--output", path.join(base, "new")),
      /应用状态文件/,
    );
    const controller = createBackupController({
      clock: createFakeClock(),
      stateDbPath: db,
      getRoot: () => work,
      backupScriptPath: "",
      host: { kind: "electron", runBackup: async () => controller.cancel() },
      onDone: () => assert.fail("取消后不应完成"),
    });
    await assert.rejects(controller.start(state), { code: "run.stopped" });
    const overlap = createBackupController({
      clock: createFakeClock(),
      stateDbPath: db,
      getRoot: () => state,
      backupScriptPath: "",
      host: { kind: "electron", runBackup: async () => assert.fail("状态目录不应被复制") },
      onDone: () => assert.fail(),
    });
    await assert.rejects(overlap.start(work), /状态目录不得重叠/);
  });
});

test("备份边界：Web 只能备份作品；重复启动和取消都不误报完成", async () => {
  await withTempDir("zz-backup-concurrent-", async (base) => {
    const work = path.join(base, "works");
    const state = path.join(base, "state");
    const output = path.join(state, "backups");
    await fs.mkdir(work);
    await fs.mkdir(output, { recursive: true });
    const seen = [];
    const controller = createBackupController({
      clock: createFakeClock(),
      stateDbPath: path.join(state, "state.sqlite"),
      getRoot: () => work,
      backupScriptPath: "",
      host: { kind: "web", runBackup: async (_, args) => seen.push(args) },
      onDone: () => seen.push("done"),
    });
    await assert.rejects(controller.start(output, true), { code: "gate.denied" });
    const interrupted = controller.start(output);
    await assert.rejects(controller.start(output), /已有备份/);
    controller.cancel();
    await assert.rejects(interrupted, { code: "run.stopped" });
    assert.deepEqual(seen, []);
    const result = await controller.start(output);
    assert.deepEqual(result.sources, ["works"]);
    assert.equal(path.basename(result.dir), result.dir);
    assert.equal(seen[0].includes("--state-db"), false);
    assert.equal(seen[1], "done");
  });
});

test("会话快照拒绝额外同库应用数据、未知版本及缺主库的残留日志", async () => {
  await withTempDir("zz-backup-schema-", async (base) => {
    const work = path.join(base, "work");
    const state = path.join(base, "state");
    await fs.mkdir(work);
    await fs.mkdir(state);
    const file = path.join(state, "state.sqlite");
    const run = (folder) =>
      backup(
        "--source",
        work,
        "--output",
        path.join(base, folder),
        "--state-db",
        file,
        "--allow-empty-state",
      );
    await fs.writeFile(file + "-wal", "orphan");
    await assert.rejects(run("orphan"), /仍有日志/);
    await fs.unlink(file + "-wal");
    const store = createConversationStore(path.join(state, "sessions"), createFakeClock());
    await store.create({ mode: "fanqie", path: work });
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file);
    try {
      db.exec("INSERT INTO meta_info VALUES ('test-extra','synthetic')");
      await assert.rejects(run("extra"), /未声明的元数据/);
      db.exec(
        "DELETE FROM meta_info WHERE key='test-extra'; UPDATE meta_info SET value='6' WHERE key='schema_version'",
      );
      await assert.rejects(run("future"), /v5 格式不符/);
      assert.equal(
        db.prepare("SELECT value FROM meta_info WHERE key='schema_version'").get().value,
        "6",
      );
    } finally {
      db.close();
    }
  });
});
