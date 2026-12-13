/** IPC 参数边界解析：每个通道的参数元组都在这里经 core/schema 校验，失败报 input.invalid。 */
import { AppError } from "@zhizhang/core/errors";
import { arr, bool, int, lit, obj, opt, str, type Parser } from "@zhizhang/core/schema";
import type { IpcArgs, IpcChannel, WorkbenchCall } from "../../shared/ipc.js";
import {
  ConnectionInputSchema,
  parseModelsInput,
  parseSettingsPatch,
} from "../../shared/settings.js";
import type {
  ConversationManageAction,
  Focus,
  RecoverAction,
  SessionHandoffOptions,
  SessionNewOptions,
  SessionSend,
  Target,
} from "../../shared/views.js";
import { isWorkbenchCommand } from "../commands.js";

const mode = lit("fanqie", "toutiao");

const target: Parser<Target> = obj({
  mode,
  path: str({ min: 1, max: 1000 }),
  subId: opt(str({ max: 200 })),
});

const focusSelection = obj({
  text: str({ min: 1, max: 8000 }),
  paragraphStart: opt(int({ min: 0, max: 10000 })),
  paragraphEnd: opt(int({ min: 0, max: 10000 })),
});

const contextMention = obj({
  kind: lit("chapter", "entity", "card", "source"),
  id: str({ min: 1, max: 200 }),
  label: str({ min: 1, max: 200 }),
});

const focus: Parser<Focus> = obj({
  chapter: opt(str({ max: 200 })),
  candidate: opt(str({ max: 200 })),
  article: opt(str({ max: 200 })),
  title: opt(str({ max: 200 })),
  workTitle: opt(str({ max: 200 })),
  source: opt(lit("chapter", "candidate", "article", "split")),
  dirty: opt(bool),
  selection: opt(focusSelection),
  mentions: opt(arr(contextMention, { max: 12 })),
});

const conversationKind = lit("general", "plan", "write", "review", "ledger", "health", "dissect");

const scopeRef = obj({
  volume: opt(int({ min: 1, max: 200 })),
  actId: opt(str({ min: 1, max: 80 })),
  chapterId: opt(str({ min: 1, max: 80 })),
  articleId: opt(str({ min: 1, max: 80 })),
});

const cognitivePhase = str({ min: 1, max: 32 });

const sessionSend: Parser<SessionSend> = obj({
  text: str({ min: 1, max: 40000 }),
  conversationId: opt(str({ min: 1, max: 80 })),
  focus: opt(focus),
  skillCommand: opt(str({ min: 1, max: 80 })),
  cognitivePhase: opt(cognitivePhase),
});

const sessionNewOptions: Parser<SessionNewOptions> = obj({
  title: opt(str({ max: 120 })),
  kind: opt(conversationKind),
  scopeRef: opt(scopeRef),
  cognitivePhase: opt(cognitivePhase),
  handoffFrom: opt(
    obj({
      fromConversationId: str({ min: 1, max: 80 }),
      summary: str({ min: 1, max: 1200 }),
      at: str({ min: 1, max: 80 }),
    }),
  ),
});

const sessionManageAction: Parser<ConversationManageAction> = (value, at = "$") => {
  const head = obj(
    { action: lit("rename", "archive", "delete", "decide_proposal") },
    { strict: false },
  )(value, at);
  if (head.action === "rename") {
    return obj({
      action: lit("rename"),
      conversationId: str({ min: 1, max: 80 }),
      title: str({ min: 1, max: 120 }),
    })(value, at);
  }
  if (head.action === "archive") {
    return obj({
      action: lit("archive"),
      conversationId: str({ min: 1, max: 80 }),
      archived: bool,
    })(value, at);
  }
  if (head.action === "decide_proposal") {
    return obj({
      action: lit("decide_proposal"),
      conversationId: str({ min: 1, max: 80 }),
      proposalId: str({ min: 1, max: 160 }),
      decision: lit("pending", "applying", "applied", "dismissed"),
    })(value, at);
  }
  return obj({
    action: lit("delete"),
    conversationId: str({ min: 1, max: 80 }),
  })(value, at);
};

const sessionHandoffOptions: Parser<SessionHandoffOptions> = obj({
  conversationId: opt(str({ min: 1, max: 80 })),
  title: opt(str({ max: 120 })),
  kind: opt(conversationKind),
  scopeRef: opt(scopeRef),
  cognitivePhase: opt(cognitivePhase),
  instructions: opt(str({ max: 2000 })),
});

const optionalConversationOpt = obj({ conversationId: opt(str({ min: 1, max: 80 })) });

const draftConnection = ConnectionInputSchema;

const recoverAction: Parser<RecoverAction> = (value, at = "$") => {
  const head = obj(
    { kind: lit("clear-lock", "replay-intents", "resume-merge", "rollback-merge") },
    { strict: false },
  )(value, at);
  if (head.kind === "clear-lock")
    return obj({ kind: lit("clear-lock"), lockDir: str({ min: 1 }) })(value, at);
  if (head.kind === "resume-merge")
    return obj({
      kind: lit("resume-merge"),
      workPath: str({ min: 1 }),
      backupDir: str({ min: 1 }),
    })(value, at);
  if (head.kind === "rollback-merge")
    return obj({
      kind: lit("rollback-merge"),
      revision: str({ min: 1 }),
      workPath: str({ min: 1 }),
      backupDir: str({ min: 1 }),
    })(value, at);
  return obj({ kind: lit("replay-intents"), dir: str({ min: 1 }) })(value, at);
};

const workbenchCall: Parser<WorkbenchCall> = (value, at = "$") => {
  const raw = obj({ command: str({ min: 1 }), input: (v: unknown) => v })(value, at);
  if (!isWorkbenchCommand(raw.command)) {
    throw new AppError("input.invalid", `${at}.command: 未知命令 ${raw.command}`, {
      path: `${at}.command`,
    });
  }
  return { command: raw.command, input: raw.input };
};

const none = (args: unknown[]): [] => {
  if (args.length > 0) throw new AppError("ipc.invalid_args", "该调用不接受参数");
  return [];
};

const one =
  <A>(p: Parser<A>) =>
  (args: unknown[]): [A] => {
    if (args.length > 1) throw new AppError("ipc.invalid_args", "参数数量过多");
    return [p(args[0], "$args[0]")];
  };

const two =
  <A, B>(pa: Parser<A>, pb: Parser<B>) =>
  (args: unknown[]): [A, B] => {
    if (args.length > 2) throw new AppError("ipc.invalid_args", "参数数量过多");
    return [pa(args[0], "$args[0]"), pb(args[1], "$args[1]")];
  };

const oneOrTwo =
  <A, B>(pa: Parser<A>, pb: Parser<B>) =>
  (args: unknown[]): [A, B?] => {
    if (args.length > 2) throw new AppError("ipc.invalid_args", "参数数量过多");
    if (args.length < 2 || args[1] === undefined) return [pa(args[0], "$args[0]")];
    return [pa(args[0], "$args[0]"), pb(args[1], "$args[1]")];
  };

export const IPC_PARSERS: { [K in IpcChannel]: (args: unknown[]) => IpcArgs<K> } = {
  "workbench.call": one(workbenchCall),
  "session.view": two(
    target,
    obj({
      conversationId: opt(str({ min: 1, max: 80 })),
      leafId: opt(str({ min: 1, max: 80 })),
      branchId: opt(str({ min: 1, max: 80 })),
      limit: opt(int({ min: 1, max: 2000 })),
    }),
  ),
  "session.send": two(target, sessionSend),
  "session.steer": two(
    target,
    obj({ text: str({ min: 1, max: 8000 }), conversationId: opt(str({ min: 1, max: 80 })) }),
  ),
  "session.fork": two(
    target,
    obj({
      fromMessageId: str({ min: 1, max: 80 }),
      label: opt(str({ max: 60 })),
      conversationId: opt(str({ min: 1, max: 80 })),
    }),
  ),
  "session.stop": oneOrTwo(target, optionalConversationOpt),
  "session.list": one(target),
  "session.new": oneOrTwo(target, sessionNewOptions),
  "session.manage": two(target, sessionManageAction),
  "session.handoff": oneOrTwo(target, sessionHandoffOptions),
  "session.usage": oneOrTwo(target, optionalConversationOpt),
  "session.compact": two(
    target,
    obj({
      instructions: opt(str({ max: 4000 })),
      conversationId: opt(str({ min: 1, max: 80 })),
    }),
  ),
  "session.running": none,
  "settings.get": none,
  "settings.save": one(parseSettingsPatch),
  "settings.reset": none,
  "models.save": one(parseModelsInput),
  "models.test": one(
    obj({
      connectionId: str({ min: 1, max: 40 }),
      model: str({ min: 1, max: 200 }),
      draft: opt(draftConnection),
    }),
  ),
  "models.catalog": one(
    obj({
      connectionId: str({ min: 1, max: 40 }),
      draft: opt(draftConnection),
      source: lit("pi", "endpoint"),
    }),
  ),
  "app.state": none,
  "app.openExternal": one(str({ min: 1, max: 2000 })),
  "app.openPath": one(str({ min: 1, max: 1000 })),
  "workspace.status": none,
  "workspace.choose": none,
  "workspace.takeOver": one(obj({ owner: str({ min: 1, max: 200 }) })),
  "targets.list": none,
  "targets.select": one(target),
  "export.save": two(
    target,
    obj({
      format: lit("txt", "docx", "md", "copy"),
      visibleChapter: opt(
        obj({ id: str({ min: 1, max: 200 }), revision: str({ min: 1, max: 200 }) }),
      ),
      finalOnly: opt(bool),
      numberFormat: opt(lit("chinese", "arabic")),
      strict: opt(bool),
      strictHygiene: opt(bool),
      preview: opt(bool),
      includeExtras: opt(bool),
      includeDelivery: opt(bool),
    }),
  ),
  "backup.start": one(opt(bool)),
  "backup.cancel": none,
  "diagnostics.export": none,
  "diagnostics.report": one(
    obj({
      source: lit("boundary", "unhandledrejection", "window_error"),
      name: opt(str({ max: 120 })),
      message: str({ min: 1, max: 1000 }),
      stack: opt(str({ max: 2000 })),
    }),
  ),
  "storage.health": none,
  "storage.recover": one(recoverAction),
  "updates.check": one(lit("status", "check", "download", "install")),
  "dialog.openText": one(
    obj({
      title: opt(str({ max: 100 })),
      extensions: opt(arr(str({ min: 1, max: 10 }), { max: 10 })),
    }),
  ),
  "source.fetch": one(str({ min: 1, max: 2000 })),
  "learning.status": one(target),
};
