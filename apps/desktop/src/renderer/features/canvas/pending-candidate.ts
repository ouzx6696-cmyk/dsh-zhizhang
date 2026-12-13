/** 处置记录留在候选库供追溯，不能再被目录和对照页标成待审。 */
export function isPendingCandidate(candidate: { accepted: boolean; rejected: boolean }): boolean {
  return !candidate.accepted && !candidate.rejected;
}
