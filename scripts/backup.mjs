#!/usr/bin/env node
/** Offline, non-overwriting backup of explicit asset roots; no automatic restore or migration. */
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

const MANIFEST = "zhizhang-backup-manifest.json";
const INCOMPLETE = ".zhizhang-backup-incomplete";
function fail(msg) {
  throw new Error(msg);
}
async function sha(file) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}
function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
}
async function scan(root, includeRecovery = false) {
  const entries = [];
  async function visit(dir, rel) {
    const names = (await readdir(dir)).sort();
    if (names.some((name) => /^(?:state\.sqlite(?:[-.].*)?|secrets\.bin)$/i.test(name)))
      fail("发现应用状态文件。请勿以状态目录作为作品根，备份会话请单独指定 --state-db。");
    for (const name of names) {
      const relPosix = rel.split(path.sep).join("/");
      if (
        (relPosix === ".zhizhang" || relPosix.endsWith("/.zhizhang")) &&
        (name === "lease.json" ||
          (!includeRecovery && (name === "trash" || name === "drafts")) ||
          name.startsWith("index.sqlite"))
      ) {
        continue;
      }
      const file = path.join(dir, name),
        item = rel ? path.join(rel, name) : name;
      const st = await lstat(file);
      if (name.startsWith(".zhizhang-lock-"))
        fail(`发现写入登记 ${file}；请停止所有写入进程并核对后再备份。`);
      if (st.isSymbolicLink())
        entries.push({ path: item, type: "symlink", target: await readlink(file) });
      else if (st.isDirectory()) {
        entries.push({ path: item, type: "directory" });
        await visit(file, item);
      } else if (st.isFile())
        entries.push({ path: item, type: "file", size: st.size, sha256: await sha(file) });
      else fail(`不支持的文件类型：${file}`);
    }
  }
  await visit(root, "");
  return entries;
}
// 该脚本也会单文件随桌面端分发。保持 Node 内置依赖，禁止递归复制应用状态目录。
const SESSION_FILE = "state.sqlite";
async function statIfPresent(file) {
  try {
    return await lstat(file);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}
function inspectSessionDb(db) {
  const version = db
    .prepare("SELECT value FROM meta_info WHERE key = 'schema_version'")
    .get()?.value;
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
    .all();
  if (
    version !== "5" ||
    tables.map((row) => row.name).join(",") !== "conversation_pointers,conversations,meta_info"
  )
    fail("会话库结构与受支持的 v5 格式不符，未备份其他应用状态。");
  // 只支持当前会话表。若将来同库出现设置、密钥等额外字段或元数据，应先另行设计导出。
  const columns = [
    ["conversations", "target_key,id,title,updated,user_messages,kind,scope_ref,archived,payload"],
    ["conversation_pointers", "target_key,current_id"],
    ["meta_info", "key,value"],
  ];
  for (const [table, expected] of columns) {
    const names = db
      .prepare(`PRAGMA table_xinfo(${table})`)
      .all()
      .map((row) => row.name);
    if (names.join(",") !== expected) fail("会话库存在未知或缺失字段，未生成快照。");
  }
  if (db.prepare("SELECT COUNT(*) AS n FROM meta_info").get().n !== 1)
    fail("会话库包含未声明的元数据，未生成快照。");
  return {
    schema: version,
    conversations: db.prepare("SELECT COUNT(*) AS n FROM conversations").get().n,
    pointers: db.prepare("SELECT COUNT(*) AS n FROM conversation_pointers").get().n,
  };
}
async function validateSessionFile(file, expected) {
  const stat = await statIfPresent(file);
  if (!stat?.isFile() || !stat.size) fail("会话库快照缺失或不是普通文件。");
  if (
    (await statIfPresent(file + "-wal")) ||
    (await statIfPresent(file + "-shm")) ||
    (await statIfPresent(file + "-journal"))
  )
    fail("会话快照需要独立单文件，不能携带运行中的日志。");
  const digest = await sha(file);
  if (
    expected &&
    (expected.file !== SESSION_FILE || expected.size !== stat.size || expected.sha256 !== digest)
  )
    fail("会话快照校验失败：大小或 SHA-256 不一致。");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok")
      fail("会话快照 SQLite 完整性检查失败。");
    const counts = inspectSessionDb(db);
    if (expected && Object.entries(counts).some(([key, value]) => expected[key] !== value))
      fail("会话快照版本或记录数不一致。");
    return { status: "snapshot", file: SESSION_FILE, ...counts, size: stat.size, sha256: digest };
  } finally {
    db.close();
  }
}
async function createSessionSnapshot(stateDb, dest, allowEmpty) {
  if (!stateDb) return { status: "excluded" };
  const stat = await statIfPresent(stateDb);
  if (!stat && allowEmpty) {
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      if (await statIfPresent(stateDb + suffix)) fail("缺少会话主库但仍有日志，不能声明空会话。");
    }
    return { status: "empty" };
  }
  if (!stat?.isFile()) fail("请指定现有的 state.sqlite 普通文件。");
  const { DatabaseSync, backup } = await import("node:sqlite");
  const target = path.join(dest, SESSION_FILE);
  const db = new DatabaseSync(stateDb, { readOnly: true });
  try {
    // online backup 读取已提交的 WAL 数据；不复制主文件或额外配置。
    db.exec("PRAGMA busy_timeout = 5000; BEGIN");
    inspectSessionDb(db);
    await backup(db, target);
  } finally {
    db.close();
  }
  await chmod(target, 0o600);
  const snapshot = new DatabaseSync(target);
  try {
    // 单独副本切换回 DELETE、回收未使用页，不修改源库的日志模式。
    if (snapshot.prepare("PRAGMA journal_mode = DELETE").get().journal_mode !== "delete")
      fail("未能生成独立会话快照。");
    snapshot.exec("VACUUM");
  } finally {
    snapshot.close();
  }
  return validateSessionFile(target);
}
async function verifySessions(dest, manifest) {
  const file = path.join(dest, SESSION_FILE);
  const state = manifest.sessions;
  if (manifest.version === 1) {
    if (state || manifest.includeSessions || (await statIfPresent(file)))
      fail("旧版备份清单不支持会话快照。");
    return;
  }
  if (typeof manifest.includeSessions !== "boolean") fail("缺少会话备份选择。");
  if (manifest.includeSessions && state?.status === "snapshot") {
    await validateSessionFile(file, state);
  } else if (
    state?.status !== (manifest.includeSessions ? "empty" : "excluded") ||
    (await statIfPresent(file))
  )
    fail("会话快照状态与清单不一致。");
}
async function restoreSessions(source, output) {
  if (!output) fail("--restore-sessions 需要 --output 指定全新的独立状态目录。");
  const { dest, manifest } = await verifyBackup(source);
  if (manifest.sessions?.status !== "snapshot")
    fail("此备份没有可恢复的会话数据库；旧清单仅验证其声明的文件。");
  const target = path.join(
    await realpath(path.dirname(path.resolve(output))),
    path.basename(path.resolve(output)),
  );
  if (inside(dest, target) || inside(target, dest)) fail("恢复位置不能与备份目录重叠。");
  await mkdir(target, { mode: 0o700 });
  const staged = path.join(target, INCOMPLETE);
  const published = path.join(target, SESSION_FILE);
  await copyFile(path.join(dest, SESSION_FILE), staged, constants.COPYFILE_EXCL);
  await chmod(staged, 0o600);
  await validateSessionFile(staged, manifest.sessions);
  // 完整校验后才发布文件；优先 link 排他发布，不支持硬链接的文件系统（如 FAT32/exFAT）降级为 COPYFILE_EXCL。
  try {
    await link(staged, published);
  } catch (err) {
    if (err?.code === "EPERM" || err?.code === "ENOTSUP" || err?.code === "EXDEV") {
      await copyFile(staged, published, constants.COPYFILE_EXCL);
      await chmod(published, 0o600);
    } else {
      throw err;
    }
  }
  await rm(staged);
  console.log(`会话快照已还原到新的状态目录：${target}。作品路径关联未改动。`);
}
async function makeBackup(sources, output, includeRecovery, stateDb, allowEmpty) {
  if (!sources.length || !output)
    fail("用法：node scripts/backup.mjs --source 目录 [--source 目录 ...] --output 新目录");
  const roots = [];
  for (const source of sources) {
    const root = await realpath(source);
    if (!(await lstat(root)).isDirectory()) fail(`来源不是目录：${source}`);
    if (roots.some((other) => inside(other, root) || inside(root, other)))
      fail("来源目录重复或互相包含，请只选择不重叠的根目录。");
    roots.push(root);
  }
  if (stateDb) {
    if (path.basename(stateDb) !== SESSION_FILE) fail("--state-db 只能指定 state.sqlite。");
    const stateRoot = await realpath(path.dirname(path.resolve(stateDb)));
    if (roots.some((root) => inside(root, stateRoot) || inside(stateRoot, root)))
      fail("作品根不能与应用状态目录重叠。");
  }
  const dest = path.join(
    await realpath(path.dirname(path.resolve(output))),
    path.basename(path.resolve(output)),
  );
  if (roots.some((root) => inside(root, dest) || inside(dest, root)))
    fail("备份目标不能在来源目录中，也不能包含来源目录。");
  await mkdir(dest, { mode: 0o700 }); // requires a new directory
  await writeFile(path.join(dest, INCOMPLETE), "备份尚未完成，不能用于恢复。\n", {
    flag: "wx",
    mode: 0o600,
  });
  const manifest = {
    version: 2,
    includeSessions: Boolean(stateDb),
    includeRecovery,
    createdAt: new Date().toISOString(),
    roots: [],
  };
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i],
      name = `root-${i + 1}`,
      target = path.join(dest, name);
    const before = await scan(root, includeRecovery);
    await mkdir(target, { mode: 0o700 });
    for (const entry of before) {
      const from = path.join(root, entry.path),
        to = path.join(target, entry.path);
      if (entry.type === "directory") await mkdir(to, { mode: 0o700 });
      else if (entry.type === "file") await copyFile(from, to, constants.COPYFILE_EXCL);
    }
    const after = await scan(root, includeRecovery),
      copied = await scan(target, includeRecovery),
      expectedCopied = before.filter((entry) => entry.type !== "symlink");
    if (
      JSON.stringify(before) !== JSON.stringify(after) ||
      JSON.stringify(expectedCopied) !== JSON.stringify(copied)
    )
      fail(`来源 ${root} 在备份期间变化或校验失败；保留未完成标记，请检查后重新备份。`);
    manifest.roots.push({ name, source: root, entries: before });
  }
  manifest.sessions = await createSessionSnapshot(stateDb, dest, allowEmpty);
  await writeFile(path.join(dest, MANIFEST), JSON.stringify(manifest, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  await rm(path.join(dest, INCOMPLETE));
  const links = manifest.roots.flatMap((r) => r.entries.filter((e) => e.type === "symlink"));
  console.log(
    `备份完成：${dest}；${roots.length} 个根目录。符号链接 ${links.length} 个仅在清单中记录元数据，未在备份目录中创建。`,
  );
}
async function verifyBackup(output) {
  if (!output) fail("用法：node scripts/backup.mjs --verify 备份目录");
  const dest = await realpath(output);
  try {
    await lstat(path.join(dest, INCOMPLETE));
    fail("备份标记为未完成，不能使用。");
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  const manifest = JSON.parse(await readFile(path.join(dest, MANIFEST), "utf8"));
  if (
    ![1, 2].includes(manifest?.version) ||
    !Array.isArray(manifest.roots) ||
    !manifest.roots.length
  )
    fail("备份清单格式无效。");
  for (let i = 0; i < manifest.roots.length; i++) {
    const root = manifest.roots[i];
    if (root.name !== `root-${i + 1}` || !Array.isArray(root.entries)) fail("备份清单内容无效。");
    const dir = path.join(dest, root.name);
    if (!(await lstat(dir)).isDirectory()) fail(`备份目录缺失：${root.name}`);
    const expectedCopied = root.entries.filter((entry) => entry.type !== "symlink");
    if (
      JSON.stringify(await scan(dir, manifest.includeRecovery === true)) !==
      JSON.stringify(expectedCopied)
    )
      fail(`校验失败：${root.name} 的文件或目录内容发生变化。`);
  }
  await verifySessions(dest, manifest);
  console.log(`备份校验通过：${dest}；符号链接仅核对清单元数据。`);
  return { dest, manifest };
}
try {
  const args = process.argv.slice(2),
    sources = [];
  let includeRecovery = false,
    allowEmpty = false,
    stateDb = "",
    restore = "";
  let output = "",
    verify = "";
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--include-recovery") {
      includeRecovery = true;
      continue;
    }
    if (flag === "--allow-empty-state") {
      allowEmpty = true;
      continue;
    }
    const value = args[++i];
    if (!value || value.startsWith("--")) fail(`缺少参数值：${flag}`);
    if (flag === "--source") sources.push(value);
    else if (flag === "--output") output = value;
    else if (flag === "--verify") verify = value;
    else if (flag === "--state-db") stateDb = value;
    else if (flag === "--restore-sessions") restore = value;
    else fail(`未知参数：${flag}`);
  }
  if (allowEmpty && !stateDb) fail("--allow-empty-state 需要 --state-db。");
  if (verify) {
    if (sources.length || output || includeRecovery || stateDb || restore)
      fail("--verify 不能与备份参数同时使用。");
    await verifyBackup(verify);
  } else if (restore) {
    if (sources.length || includeRecovery || stateDb)
      fail("--restore-sessions 不能与备份参数混用。");
    await restoreSessions(restore, output);
  } else await makeBackup(sources, output, includeRecovery, stateDb, allowEmpty);
} catch (err) {
  console.error(`备份失败：${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}
// Electron's parent port keeps a utility worker alive after the CLI has finished.
if (process.parentPort) {
  await new Promise((resolve) => process.stdout.write("", resolve));
  await new Promise((resolve) => process.stderr.write("", resolve));
  process.exit(process.exitCode ?? 0);
}
