/** 桌面层测试入口（V4.0）：把被测模块打进同一个包，保证 AppError 等类在各模块间是同一个。 */
export {
  dispatchWorkbenchCommand,
  isWorkbenchCommand,
} from "../../apps/desktop/src/main/commands.js";
export { createAppRuntime } from "../../apps/desktop/src/main/app-runtime.js";
export { createRpcHandlers } from "../../apps/desktop/src/main/ipc/handlers.js";
export { createUpdaterAdapter } from "../../apps/desktop/src/main/updater.js";
export { createConfigService } from "../../apps/desktop/src/main/services/config.js";
export { createWorkspaceService } from "../../apps/desktop/src/main/services/workspace.js";
export { createDiagnostics } from "../../apps/desktop/src/main/services/diagnostics.js";
export { createStorageHealth } from "../../apps/desktop/src/main/services/storage-health.js";
export { createSessionManager, toChatMessages } from "../../apps/desktop/src/session/manager.js";
export { contextTokens } from "../../apps/desktop/src/session/projection.js";
export {
  buildUserTurnText,
  LEAD_AGENT_CONSTITUTION,
} from "../../apps/desktop/src/session/prompt.js";
export {
  buildStableSystemPrompt,
  computeWorkspaceDelta,
} from "../../apps/desktop/src/session/prefix-engine.js";
export {
  activeMessages,
  appendMessage,
  createConversationStore,
  forkAtMessage,
  listBranches,
} from "../../apps/desktop/src/session/history.js";
export { piModelCatalog } from "../../apps/desktop/src/session/pi-adapter.js";
export { shouldEnableReasoning } from "../../apps/desktop/src/session/pi-helpers.js";
export { createLoginRateLimiter, createSseHub } from "../../apps/desktop/src/server/sse.js";
export {
  isAllowedHostHeader,
  isSameOriginRequest,
  normalizeHostname,
} from "../../apps/desktop/src/server/http-io.js";
export { compactConversation } from "../../apps/desktop/src/session/compact.js";
export { mergeCompactionState } from "../../apps/desktop/src/session/compaction-state.js";
export {
  repairOrphanedToolCalls,
  resolvePiProviderId,
} from "../../apps/desktop/src/session/transcript.js";
export {
  advanceLoopGuard,
  createLoopGuardState,
  runTool,
  toolSpecs,
} from "../../apps/desktop/src/session/tools.js";
export { createUniversalTools } from "../../apps/desktop/src/session/universal-tools.js";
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
export { bindingFor } from "../../apps/desktop/src/shared/roles.js";
export { AppError, isAppError } from "@zhizhang/core/errors";
export { createLockService, defaultLockService } from "@zhizhang/core/lock";
export { createConcurrencyLimiter } from "@zhizhang/core/model";
export { closeAllIndexDbs } from "@zhizhang/core/index-db";
export { defineTool, executeTool } from "@zhizhang/core/tool";
export { obj, str } from "@zhizhang/core/schema";
export { FORMAT_VERSION, LEGACY_FORMAT_VERSION } from "@zhizhang/core/paths";
export { APP_VERSION } from "@zhizhang/core/version";
export { COMMAND_POLICY } from "@zhizhang/workbench/contract";
export {
  addAgentUsage,
  buildSharedPrefixSystem,
  computeCacheTelemetry,
  emptyAgentUsage,
} from "@zhizhang/core/agent";
export {
  deleteUserSkill,
  forkBuiltinSkill,
  listSkills,
  listStylePacks,
  loadSkill,
  readSkillRaw,
  readSkillReference,
  renderSkillIndex,
  saveUserSkill,
} from "@zhizhang/core/skills";
export { commands as fanqieCommands, fanqieModule } from "@zhizhang/fanqie";
export { createFanqieMcpServer } from "@zhizhang/fanqie/mcp";
export { toutiaoModule } from "@zhizhang/toutiao";
