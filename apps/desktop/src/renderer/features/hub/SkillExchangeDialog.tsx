import React, { useEffect, useRef, useState } from "react";
import { COPY } from "@zhizhang/ui/copy";
import { notify } from "@zhizhang/ui/notify";
import { Button, Dialog } from "@zhizhang/ui/primitives";
import type { CommandResult } from "../../../shared/contract/index.js";
import { notifyError } from "../../format";
import { refreshTargets, select } from "../../state/controller";
import { desktop } from "../../state/desktop";
import { useDesktop } from "../../state/store";
import { triggerWebDownload } from "../../state/web-bridge";

type ImportPreview = NonNullable<CommandResult<"fanqie.exchange.previewImport">>;
type ExchangeReport = CommandResult<"fanqie.exchange.previewExport">;
type UploadFile = { path: string; data: string };

function encodeBytes(bytes: Uint8Array) {
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192)
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(chunks.join(""));
}

async function readFolder(files: readonly File[]): Promise<UploadFile[]> {
  const rows = await Promise.all(
    files.map(async (file) => ({
      path: file.webkitRelativePath || file.name,
      data: encodeBytes(new Uint8Array(await file.arrayBuffer())),
    })),
  );
  const parts = rows.map((row) => row.path.split("/"));
  const root =
    parts.length && parts.every((p) => p.length > 1 && p[0] === parts[0][0]) ? parts[0][0] : "";
  if (
    root &&
    rows.some((row) => row.path === `${root}/book.yaml` || row.path === `${root}/manifest.json`)
  )
    return rows.map((row) => ({ ...row, path: row.path.slice(root.length + 1) }));
  return rows;
}

function ReportBlock({ report }: { report: ExchangeReport }) {
  return (
    <div className="zz-panel-box">
      <strong>
        {report.title || "未命名"} · {report.chapterCount} 章 · 已发至第 {report.publishedChapter}{" "}
        章
      </strong>
      {report.blockingReasons.length ? (
        <p role="alert">无法继续：{report.blockingReasons.join("；")}</p>
      ) : null}
      {report.warnings.map((line, index) => (
        <p key={`w-${index}`} className="zz-muted">
          {line}
        </p>
      ))}
      {report.losses.map((line, index) => (
        <p key={`l-${index}`} className="zz-muted">
          保留说明：{line}
        </p>
      ))}
      {report.mappings.map((line, index) => (
        <p key={`m-${index}`} className="zz-muted">
          {line}
        </p>
      ))}
    </div>
  );
}

export function SkillExchangeDialog({
  mode,
  workPath,
  onClose,
}: {
  mode: "import" | "export";
  workPath?: string;
  onClose: () => void;
}) {
  const root = useDesktop((s) => s.workspace?.roots.fanqie ?? "");
  const desktopHost = Boolean(window.zhizhangBridge);
  const folderRef = useRef<HTMLInputElement>(null);
  const supplementRef = useRef<HTMLInputElement>(null);
  const requestSeq = useRef(0);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mainFiles, setMainFiles] = useState<File[]>([]);
  const [supplementFiles, setSupplementFiles] = useState<File[]>([]);
  const [exportReport, setExportReport] = useState<ExchangeReport | null>(null);
  const [exportFingerprint, setExportFingerprint] = useState("");
  const [name, setName] = useState("");
  const [chapterStatus, setChapterStatus] = useState<"drafted" | "final">("drafted");
  const [includeDrafts, setIncludeDrafts] = useState(false);
  const [supplement, setSupplement] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const input = folderRef.current;
    if (!input) return;
    input.setAttribute("webkitdirectory", "");
    input.setAttribute("multiple", "");
    supplementRef.current?.setAttribute("webkitdirectory", "");
    supplementRef.current?.setAttribute("multiple", "");
  }, [mode]);

  const previewImport = async (files?: readonly File[], extra?: readonly File[]) => {
    const token = ++requestSeq.current;
    setBusy("preview");
    setError("");
    setPreview(null);
    try {
      const result = await desktop.workbench("fanqie.exchange.previewImport", {
        root,
        chapterStatus,
        supplement,
        ...(files ? { files: await readFolder(files) } : {}),
        ...(extra ? { extra: await readFolder(extra) } : {}),
      });
      if (token !== requestSeq.current) return;
      if (!result) return;
      setPreview(result);
      setName(result.title || "导入作品");
      setError(result.blockingReasons.join("；"));
    } catch (err) {
      if (token === requestSeq.current) notifyError(err);
    } finally {
      if (token === requestSeq.current) setBusy("");
    }
  };

  const confirmImport = async () => {
    if (!preview?.ticket) return;
    setBusy("import");
    setError("");
    try {
      const result = await desktop.workbench("fanqie.exchange.import", {
        root,
        ticket: preview.ticket,
        fingerprint: preview.fingerprint,
        name: name.trim(),
      });
      await refreshTargets();
      if (result.workPath) await select({ mode: "fanqie", path: result.workPath });
      notify({ tone: "success", text: `已导入技能书库：${result.title}` });
      onClose();
    } catch (err) {
      setPreview(null);
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  const previewExport = async () => {
    if (!workPath) return;
    const token = ++requestSeq.current;
    setBusy("preview");
    setError("");
    setExportReport(null);
    setExportFingerprint("");
    try {
      const result = await desktop.workbench("fanqie.exchange.previewExport", {
        work: workPath,
        includeDrafts,
        supplement,
      });
      if (token !== requestSeq.current) return;
      setExportReport(result);
      setExportFingerprint(result.fingerprint);
      setError(result.blockingReasons.join("；"));
    } catch (err) {
      if (token === requestSeq.current) notifyError(err);
    } finally {
      if (token === requestSeq.current) setBusy("");
    }
  };

  const changeImportOption = (next: {
    chapterStatus?: "drafted" | "final";
    supplement?: boolean;
  }) => {
    if (next.chapterStatus !== undefined) setChapterStatus(next.chapterStatus);
    if (next.supplement !== undefined) setSupplement(next.supplement);
    setPreview(null);
    setError("");
  };

  const changeExportOption = (next: { includeDrafts?: boolean; supplement?: boolean }) => {
    if (next.includeDrafts !== undefined) setIncludeDrafts(next.includeDrafts);
    if (next.supplement !== undefined) setSupplement(next.supplement);
    setExportReport(null);
    setExportFingerprint("");
    setError("");
  };

  const confirmExport = async () => {
    if (!workPath || !exportFingerprint) return;
    setBusy("export");
    setError("");
    try {
      const result = await desktop.workbench("fanqie.exchange.export", {
        work: workPath,
        fingerprint: exportFingerprint,
        includeDrafts,
        supplement,
      });
      if (!result) return;
      if (result.downloadUrl) triggerWebDownload(result.downloadUrl);
      notify({
        tone: "success",
        text: result.targetDir ? `已导出技能书库：${result.targetDir}` : "技能书库导出完成",
      });
      onClose();
    } catch (err) {
      setExportReport(null);
      setExportFingerprint("");
      notifyError(err);
    } finally {
      setBusy("");
    }
  };

  return (
    <Dialog
      title={mode === "import" ? "导入番茄工作台技能书库" : "导出为番茄工作台技能书库"}
      closeLabel={COPY.close}
      testId="skill-exchange-dialog"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose} disabled={Boolean(busy)}>
            {COPY.close}
          </Button>
          {mode === "import" ? (
            <>
              {desktopHost ? (
                <Button onClick={() => void previewImport()} disabled={Boolean(busy) || !root}>
                  选择技能书库文件夹
                </Button>
              ) : (
                <>
                  <Button
                    onClick={() => folderRef.current?.click()}
                    disabled={Boolean(busy) || !root}
                  >
                    选择书库文件夹
                  </Button>
                  <input
                    ref={folderRef}
                    type="file"
                    hidden
                    disabled={Boolean(busy)}
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? []);
                      event.target.value = "";
                      setMainFiles(files);
                      if (files.length)
                        void previewImport(
                          files,
                          supplement && supplementFiles.length > 0 ? supplementFiles : undefined,
                        );
                    }}
                  />
                </>
              )}
              <Button
                variant="primary"
                loading={busy === "import"}
                disabled={Boolean(busy) || !preview?.ticket || Boolean(error) || !name.trim()}
                onClick={() => void confirmImport()}
              >
                导入为新作品
              </Button>
            </>
          ) : (
            <>
              <Button onClick={() => void previewExport()} disabled={Boolean(busy) || !workPath}>
                预演导出
              </Button>
              <Button
                variant="primary"
                loading={busy === "export"}
                disabled={Boolean(busy) || !exportFingerprint || Boolean(error)}
                onClick={() => void confirmExport()}
              >
                选择位置并导出
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="zz-stack">
        {mode === "import" ? (
          <>
            <p className="zz-muted">
              导入会新建作品副本，原技能书库保持只读。正文默认按草稿接管，已发章自动保持定稿；设定、伏笔和摘要缺少正文凭证时列为待核对。
            </p>
            <label className="zz-row">
              <input
                type="checkbox"
                checked={chapterStatus === "final"}
                disabled={Boolean(busy)}
                onChange={(event) =>
                  changeImportOption({ chapterStatus: event.target.checked ? "final" : "drafted" })
                }
              />
              未发章节接管为定稿
            </label>
            <label className="zz-row">
              <input
                type="checkbox"
                checked={supplement}
                disabled={Boolean(busy)}
                onChange={(event) => changeImportOption({ supplement: event.target.checked })}
              />
              同时读取织章补充包
            </label>
            {supplement && !desktopHost ? (
              <Button
                size="sm"
                disabled={Boolean(busy)}
                onClick={() => supplementRef.current?.click()}
              >
                选择补充包文件夹
              </Button>
            ) : null}
            <input
              ref={supplementRef}
              type="file"
              hidden
              disabled={Boolean(busy)}
              onChange={(event) => {
                const extra = Array.from(event.target.files ?? []);
                event.target.value = "";
                setSupplementFiles(extra);
                if (mainFiles.length && extra.length) void previewImport(mainFiles, extra);
              }}
            />
            {error ? <p role="alert">{error}</p> : null}
            {preview ? (
              <>
                <label className="zz-brief-field">
                  新作品名称
                  <input
                    className="zz-input"
                    value={name}
                    maxLength={100}
                    disabled={Boolean(busy)}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                <ReportBlock report={preview} />
              </>
            ) : null}
          </>
        ) : (
          <>
            <p className="zz-muted">
              默认只导出定稿。草稿、候选分支与历史版本可按需附带；内部会话与密钥不会进入标准技能书库。
            </p>
            <label className="zz-row">
              <input
                type="checkbox"
                checked={includeDrafts}
                disabled={Boolean(busy)}
                onChange={(event) => changeExportOption({ includeDrafts: event.target.checked })}
              />
              包含草稿
            </label>
            <label className="zz-row">
              <input
                type="checkbox"
                checked={supplement}
                disabled={Boolean(busy)}
                onChange={(event) => changeExportOption({ supplement: event.target.checked })}
              />
              附带独立织章补充包
            </label>
            {error ? <p role="alert">{error}</p> : null}
            {exportReport ? <ReportBlock report={exportReport} /> : null}
          </>
        )}
      </div>
    </Dialog>
  );
}
