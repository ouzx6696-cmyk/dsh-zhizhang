/**
 * 方法方案查阅工具工厂：消除各创作模式重复实现的 read_method 助手工具。
 */
import { AppError } from "../errors/app-error.js";
import { desc, lit, obj, opt, str, type Infer } from "../schema/index.js";
import { clipText } from "../text/grounding.js";
import { defineTool, type ToolCtx, type ToolDefinition } from "../tool/index.js";
import { loadProfile } from "./profiles.js";
import { methodFor } from "./stage-map.js";

export type MethodPace = "fast" | "steady" | "slow";

export interface ReadMethodToolConfig {
  name: string;
  description: string;
  mode: string;
  stageDescription: string;
  stageAliases?: Readonly<Record<string, string>>;
  resolveProfileId: () => Promise<string> | string;
  allowPaceParam?: boolean;
  resolvePace?: (
    requested?: MethodPace,
  ) => Promise<MethodPace | undefined> | MethodPace | undefined;
  includeProfileInResult?: boolean;
  maxChars?: number;
}

const BaseMethodArgs = obj({
  stage: desc(str({ min: 1 }), "阶段 id 或简称"),
});

const PacedMethodArgs = obj({
  stage: desc(str({ min: 1 }), "阶段 id 或简称"),
  pace: desc(opt(lit("fast", "steady", "slow")), "可选节奏档位"),
});

/** 构建标准只读方法查阅工具（统一解析方案目录、阶段别名、节奏变体与截断）。 */
export function createReadMethodTool(config: ReadMethodToolConfig): ToolDefinition {
  const maxChars = config.maxChars ?? 8000;
  const resolveAndRead = async (
    rawStage: string,
    requestedPace: MethodPace | undefined,
    ctx: ToolCtx,
  ) => {
    if (!ctx.profileRoots) throw new AppError("input.not_found", "未配置方法方案目录");
    const profileId = await config.resolveProfileId();
    const profile = await loadProfile(config.mode, profileId, ctx.profileRoots);
    const trimmed = rawStage.trim();
    const stage = config.stageAliases?.[trimmed] ?? trimmed;
    const pace = config.resolvePace ? await config.resolvePace(requestedPace) : undefined;
    const method = methodFor(profile, stage, pace ? { pace } : undefined);
    if (!method.text) {
      throw new AppError("input.not_found", `方案中没有阶段 ${rawStage} 的方法`, {
        stage: rawStage,
        stages: Object.keys(profile.stageMap),
      });
    }
    return {
      ...(config.includeProfileInResult ? { profile: profile.id } : {}),
      stage,
      ...(pace ? { pace } : {}),
      text: clipText(method.text, maxChars).text,
      omitted: method.omitted,
    };
  };

  if (config.allowPaceParam) {
    const params = obj({
      stage: desc(str({ min: 1 }), config.stageDescription),
      pace: desc(opt(lit("fast", "steady", "slow")), "可选节奏档位，默认按当前作品自动识别"),
    });
    return defineTool({
      name: config.name,
      description: config.description,
      params,
      roles: ["assistant"],
      readonly: true,
      async run(args: Infer<typeof PacedMethodArgs>, ctx: ToolCtx) {
        return resolveAndRead(args.stage, args.pace, ctx);
      },
    });
  }

  const params = obj({
    stage: desc(str({ min: 1 }), config.stageDescription),
  });
  return defineTool({
    name: config.name,
    description: config.description,
    params,
    roles: ["assistant"],
    readonly: true,
    async run(args: Infer<typeof BaseMethodArgs>, ctx: ToolCtx) {
      return resolveAndRead(args.stage, undefined, ctx);
    },
  });
}
