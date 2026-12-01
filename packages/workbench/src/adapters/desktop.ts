import { AppError } from "@zhizhang/core/errors";
import {
  COMMAND_POLICY,
  type CommandInput,
  type CommandResult,
  type WorkbenchCommand,
} from "../contract/commands.js";
import type {
  FanqieData,
  RequestOptions,
  ToutiaoData,
  WorkbenchData,
  WorkbenchTransport,
} from "./types.js";

function aborted(command: WorkbenchCommand): AppError {
  // 写命令在途中被取消时，主进程可能已经落盘：标记 uncertain，界面据此提示作者刷新核对。
  return new AppError("run.stopped", "请求已取消", {
    command,
    uncertain: COMMAND_POLICY[command].access === "write",
  });
}

export function createDesktopAdapter(transport: () => WorkbenchTransport): WorkbenchData {
  function runWithSignal<T>(
    promise: Promise<T>,
    command: WorkbenchCommand,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(aborted(command));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(aborted(command));
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (err: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  function makeRead<K extends WorkbenchCommand>(command: K) {
    const inflight = new Map<string, Promise<CommandResult<K>>>();
    return (input: CommandInput<K>, { signal }: RequestOptions = {}): Promise<CommandResult<K>> => {
      if (signal?.aborted) return Promise.reject(aborted(command));
      const key = JSON.stringify(input);
      let pending = inflight.get(key);
      if (!pending) {
        pending = transport()
          .call(command, input)
          .finally(() => {
            if (inflight.get(key) === pending) inflight.delete(key);
          });
        inflight.set(key, pending);
      }
      return runWithSignal(pending, command, signal);
    };
  }

  async function call<K extends WorkbenchCommand>(
    command: K,
    input: CommandInput<K>,
    { signal }: RequestOptions = {},
  ): Promise<CommandResult<K>> {
    if (signal?.aborted) throw aborted(command);
    return runWithSignal(transport().call(command, input), command, signal);
  }

  const readSnapshot = makeRead("fanqie.snapshot");
  const readChapter = makeRead("fanqie.chapter.get");
  const readArticles = makeRead("toutiao.articles");

  const fanqie: FanqieData = {
    snapshot: readSnapshot,
    chapter: readChapter,
    saveChapter: (input, options) => call("fanqie.chapter.save", input, options),
    finalizeChapter: (input, options) => call("fanqie.chapter.finalize", input, options),
    acceptCandidate: (input, options) => call("fanqie.candidate.accept", input, options),
    createWork: (input, options) => call("fanqie.work.create", input, options),
    exportBook: (input, options) => call("fanqie.book.export", input, options),
  };
  const toutiao: ToutiaoData = {
    articles: readArticles,
    createArticle: (input, options) => call("toutiao.article.create", input, options),
    transitionArticle: (input, options) => call("toutiao.article.transition", input, options),
    deliverArticle: (input, options) => call("toutiao.article.deliver", input, options),
  };
  return { call, fanqie, toutiao };
}
