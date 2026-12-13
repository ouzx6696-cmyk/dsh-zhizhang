/**
 * 织章统合维护层入口：doctor / changed / invariants / watch / logs。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runChanged, runDoctor, runInvariantsCmd, runLogs, runWatch } from "./maintain/runner.mjs";

const args = process.argv.slice(2).flatMap((item) => {
  const match = /^(--base|--target|--log)=(.*)$/.exec(item);
  return match ? [match[1], match[2]] : [item];
});
const sub = args.find((a) => !a.startsWith("-")) ?? "doctor";
const hasFlag = (flag) => args.includes(flag);
const flagValue = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
};

if (hasFlag("--help") || hasFlag("-h")) {
  console.log(`用法：node scripts/maintain.mjs <command> [options]
  doctor [--build] [--web-e2e | --e2e]   全量体检并输出 .cache/maintain/report.json
  changed [--base <ref>]     基于改动文件运行最小闭环回归与静态校验
  invariants [--target all|source|web|desktop]  检查源声明与指定目标构建，默认双端
  watch                      增量监听源码改动并触发最小闭环（Ctrl+C 退出）
  logs [--log <path>]        汇总运行期 main.log 异常与渲染层上报错误`);
  process.exit(0);
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let code = 0;
if (sub === "changed" || sub === "invariants") {
  const expected = sub === "changed" ? "--base" : "--target";
  if (args.length > 3 || (args.length > 1 && args[1] !== expected)) {
    console.error(`${sub} 只接受一个可选的 ${expected} 参数，请用 --help 核对用法。`);
    process.exit(1);
  }
}

if (sub === "doctor") {
  code = await runDoctor(rootDir, {
    build: hasFlag("--build"),
    e2e: hasFlag("--e2e"),
    webE2e: hasFlag("--web-e2e"),
  });
} else if (sub === "changed") {
  code = await runChanged(rootDir, {
    baseRef: hasFlag("--base") ? (flagValue("--base") ?? "") : undefined,
  });
} else if (sub === "invariants") {
  code = runInvariantsCmd(rootDir, hasFlag("--target") ? (flagValue("--target") ?? "") : "all");
} else if (sub === "logs") {
  code = runLogs(rootDir, { logPath: flagValue("--log") });
} else if (sub === "watch") {
  runWatch(rootDir);
} else {
  console.error(`未知维护命令：${sub}（请运行 --help 查看可用子命令）`);
  code = 1;
}

if (sub !== "watch") process.exit(code);
