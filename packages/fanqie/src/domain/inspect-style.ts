import { countHan, isSeparatorOrSceneBreak, type VitalityCode } from "./rules.js";
import type { WritingProfile } from "./writing-profile.js";

export type FlavorDisposition = "hard" | "review" | "exempt";
export interface StyleFinding {
  code: VitalityCode;
  line: number;
  match: string;
  reason: string;
  disposition?: FlavorDisposition;
}

// 只查作者逐项列出的字面词。长豁免短语只保护其覆盖的命中，不豁免整行。
function inspectFlavor(line: string, number: number, writing?: WritingProfile): StyleFinding[] {
  const flavor = writing?.flavor;
  if (!flavor) return [];
  const hard = new Set(flavor.hardBans);
  const terms = new Set([...hard, ...(flavor.reviewTerms ?? [])]);
  const exceptions = [...(flavor.exemptions ?? []), ...(writing?.nameExemptions ?? [])];
  const hits: StyleFinding[] = [];
  for (const term of terms) {
    if (!term) continue;
    const seen = new Set<FlavorDisposition>();
    for (let i = line.indexOf(term); i !== -1; i = line.indexOf(term, i + term.length)) {
      const exempt = exceptions.some((word) => {
        if (!word.includes(term)) return false;
        const start = line.indexOf(word, Math.max(0, i + term.length - word.length));
        return start !== -1 && start <= i;
      });
      const disposition = exempt ? "exempt" : hard.has(term) ? "hard" : "review";
      if (seen.has(disposition)) continue;
      seen.add(disposition);
      hits.push({
        code: "flavor_clash",
        line: number,
        match: term,
        disposition,
        reason: exempt
          ? `「${term}」位于作者豁免词或人名中`
          : hard.has(term)
            ? `「${term}」命中作者明确列出的硬穿帮词`
            : `「${term}」在作者指定的复核词中`,
      });
    }
  }
  return hits;
}

const listMarker =
  /^(?:首先|其次|再次|最后|综上所述|一是|二是|三是|其[一二三四五]|第[一二三四五六七八九十]+[，、：:]|[一二三四五六七八九十\d]+[、.．])/;
const ledger =
  /(?:本章目标|本章状态|伏笔编号|伏笔回收|计划回收章|读者承诺|知情差|状态锁|情绪节拍|人物弧光|章末钩子|当前任务进度|待兑现承诺|热态账|stateLockIn|stateLockOut|payoffThreads|promiseChoice|promiseConsequence)\s*[：:=]/;
const swap =
  /(?:扯了扯嘴角|勾了勾唇角|抿了抿唇|攥紧了拳头|挑了挑眉|顿了顿|点了点头|摇了摇头|深吸一口气|吸了口气|抬眼看|垂下眼|指尖一顿|手指一顿|喉头一动|眼皮一跳|嘴角一抽|笑了笑|看了看|想了想)/g;
const protectedSpan = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|【[^】]*】/g;

/** 只诊断连续模式，换场、语境中断和人物台词均打断短句统计。 */
export function inspectStyle(lines: readonly string[], writing?: WritingProfile, title = "") {
  const hits = title ? inspectFlavor(title, 0, writing) : [];
  const register = `${writing?.carrier ?? ""} ${writing?.register ?? ""}`;
  const allowList = /公文|报告|纪要|清单|档案|规则书|说明书/.test(register);
  const allowShort = /短剧|剧本|分镜|电报|极简|短促/.test(register);
  const repeats = new Map<string, number[]>();
  let short = 0,
    listed = 0,
    sentence = 0;
  for (const [idx, raw] of lines.entries()) {
    const line = idx + 1;
    if (!raw.trim()) continue;
    hits.push(...inspectFlavor(raw, line, writing));
    if (isSeparatorOrSceneBreak(raw)) {
      short = listed = 0;
      repeats.clear();
      continue;
    }
    const prose = raw.replace(protectedSpan, "\uE000");
    const field = ledger.exec(prose);
    if (field)
      hits.push({
        code: "ledger_in_prose",
        line,
        match: field[0],
        reason: "叙述中出现创作台账字段和赋值符号",
      });
    for (const part of prose.split(/(?<=[。！？!?；;])|(?=\uE000)|(?<=\uE000)/)) {
      const text = part.trim();
      if (!text) continue;
      sentence++;
      const han = countHan(text);
      const marker = listMarker.exec(text);
      listed = marker ? listed + 1 : 0;
      if (!allowList && listed === 3)
        hits.push({
          code: "report_list_style",
          line,
          match: text,
          reason: "连续三句以汇报或列项词起头",
        });
      short =
        !marker &&
        han >= 2 &&
        han <= 7 &&
        !/[，、：…,\d一二三四五六七八九十]/.test(text) &&
        text.endsWith("。")
          ? short + 1
          : 0;
      if (!allowShort && short === 5)
        hits.push({
          code: "telegraph_staccato",
          line,
          match: text,
          reason: "叙述连续五句仅二至七个汉字且同用句号收束",
        });
      for (const [match] of text.matchAll(swap)) {
        const recent = (repeats.get(match) ?? []).filter((n) => n > sentence - 8);
        if (recent.length === 2)
          hits.push({
            code: "mech_swap_repeat",
            line,
            match,
            reason: `八句内第三次出现同样的动作「${match}」`,
          });
        recent.push(sentence);
        repeats.set(match, recent);
      }
    }
  }
  return hits;
}
