import { arr, bool, lit, obj, opt, str } from "@zhizhang/core/schema";
import { defineCommand } from "./spec.js";
import type { ProfileFileView, ProfileMethodView, ProfileSummaryView } from "./views.js";

const mode = lit("fanqie", "toutiao");
const fileId = str({ min: 1, max: 120 });

export const PROFILE_COMMAND_SPECS = {
  "profiles.list": defineCommand<{
    mode: string;
    active: string;
    profiles: ProfileSummaryView[];
  }>()({
    input: obj({ mode }),
    access: "read",
  }),
  "profiles.detail": defineCommand<{ id: string; name: string; files: ProfileFileView[] }>()({
    input: obj({ mode, profile: opt(str({ min: 1 })) }),
    access: "read",
  }),
  "profiles.method": defineCommand<{ method: ProfileMethodView; base_text?: string }>()({
    input: obj({ mode, profile: opt(str({ min: 1 })), id: fileId }),
    access: "read",
  }),
  "profiles.use": defineCommand<{ profile: string }>()({
    input: obj({ mode, profile: str({ min: 1 }) }),
    access: "write",
    refresh: "profiles",
  }),
  "profiles.create": defineCommand<{ profile: string }>()({
    input: obj({
      mode,
      name: opt(str({ min: 1, max: 60 })),
      base: opt(str({ min: 1 })),
      note: opt(str({ max: 400 })),
      overlay: opt(bool),
      files: opt(arr(obj({ id: fileId, text: str({ max: 400_000 }) }), { max: 80 })),
    }),
    access: "write",
    refresh: "profiles",
  }),
  "profiles.save": defineCommand<{ saved: boolean }>()({
    input: obj({ mode, profile: str({ min: 1 }), id: fileId, text: str({ max: 400_000 }) }),
    access: "write",
    refresh: "profiles",
  }),
  "profiles.reset": defineCommand<{ reset: boolean }>()({
    input: obj({ mode, profile: str({ min: 1 }), id: fileId }),
    access: "write",
    refresh: "profiles",
  }),
  "profiles.rename": defineCommand<{ profile: string }>()({
    input: obj({
      mode,
      profile: str({ min: 1 }),
      name: str({ min: 1, max: 60 }),
      note: opt(str({ max: 400 })),
    }),
    access: "write",
    refresh: "profiles",
  }),
  "profiles.delete": defineCommand<{ deleted: boolean }>()({
    input: obj({ mode, profile: str({ min: 1 }), confirm: bool }),
    access: "write",
    refresh: "profiles",
  }),
};
