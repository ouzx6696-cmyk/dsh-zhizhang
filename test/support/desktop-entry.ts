/** 桌面层测试入口：把被测模块打进同一个包，保证 AppError 等类在各模块间是同一个。 */
export {
  dispatchWorkbenchCommand,
  isWorkbenchCommand,
} from "../../apps/desktop/src/main/commands.js";
export { createAppRuntime } from "../../apps/desktop/src/main/app-runtime.js";
export { createRpcHandlers } from "../../apps/desktop/src/main/ipc/handlers.js";
export { createUpdaterAdapter } from "../../apps/desktop/src/main/updater.js";
export { createWorkflowService } from "../../apps/desktop/src/main/workflow.js";
export { createRunStore } from "../../apps/desktop/src/main/services/runs.js";
export { createConfigService } from "../../apps/desktop/src/main/services/config.js";
export { createWorkspaceService } from "../../apps/desktop/src/main/services/workspace.js";
export { createDiagnostics } from "../../apps/desktop/src/main/services/diagnostics.js";
export { createStorageHealth } from "../../apps/desktop/src/main/services/storage-health.js";
export { createSessionManager, toChatMessages } from "../../apps/desktop/src/session/manager.js";
export { contextTokens } from "../../apps/desktop/src/session/projection.js";
export { systemPrompt } from "../../apps/desktop/src/session/prompt.js";
export { createConversationStore } from "../../apps/desktop/src/session/history.js";
export { piModelCatalog } from "../../apps/desktop/src/session/pi-adapter.js";
export { shouldEnableReasoning } from "../../apps/desktop/src/session/pi-helpers.js";
export { createRunDeltaBroadcaster } from "../../apps/desktop/src/main/services/workflow-stream.js";
export { createSseHub } from "../../apps/desktop/src/server/sse.js";
export {
  repairOrphanedToolCalls,
  resolvePiProviderId,
} from "../../apps/desktop/src/session/transcript.js";
export { runTool } from "../../apps/desktop/src/session/tools.js";
export {
  assertPublicEndpoint,
  decodeSourceBytes,
  extractReadableText,
} from "../../apps/desktop/src/network.js";
export { createWebAuth } from "../../apps/desktop/src/server/auth.js";
export { startWebPreviewServer } from "../../apps/desktop/src/server/web-server.js";
export {
  DEFAULT_SETTINGS,
  mergeSettingsPatch,
  parseSettings,
  parseSettingsPatch,
} from "../../apps/desktop/src/shared/settings.js";
export { AppError, isAppError } from "@zhizhang/core/errors";
export { createLockService } from "@zhizhang/core/lock";
export { createModelGateway } from "@zhizhang/core/model";
export { defineTool, executeTool } from "@zhizhang/core/tool";
export { obj, str } from "@zhizhang/core/schema";
export { FORMAT_VERSION } from "@zhizhang/core/paths";
export { APP_VERSION } from "@zhizhang/core/version";
export { COMMAND_POLICY } from "@zhizhang/workbench/contract";
export {
  clearRunStream,
  pushRunDelta,
  runStreamStore,
} from "../../apps/desktop/src/renderer/state/runStreamStore.js";
export {
  deleteUserAssetFile,
  forkBuiltinProfile,
  listUserProfiles,
  readUserAssetFile,
  saveUserAssetFile,
} from "@zhizhang/core/methods";
export { executePipeline } from "@zhizhang/core/pipeline";
export { dissectPipeline, commands as fanqieCommands, fanqieModule } from "@zhizhang/fanqie";
export { createFanqieMcpServer } from "@zhizhang/fanqie/mcp";
export { toutiaoModule } from "@zhizhang/toutiao";
