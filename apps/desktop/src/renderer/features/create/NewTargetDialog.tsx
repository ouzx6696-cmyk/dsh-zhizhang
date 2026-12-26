import { WritingProfileFields } from "../workspace/WritingProfileFields";
import type { WritingProfile } from "@zhizhang/fanqie/schemas";
import React, { useState } from "react";
import { COPY, DESKTOP_COPY as C } from "@zhizhang/ui/copy";
import { Button, Dialog, Notice, Segmented } from "@zhizhang/ui/primitives";
import type { EngineSettings } from "../../../shared/settings";
import {
  createArticle,
  createWork,
  importLegacyWork,
  previewLegacyWork,
} from "../../state/controller";
import { desktop } from "../../state/desktop";
import { desktopStore, useDesktop, type CreateKind } from "../../state/store";
import { notifyError } from "../../format";
import { TextField } from "../workspace/TextField";
import { writingProfileValidationErrors } from "../workspace/writing-profile-validation";

type Grade = EngineSettings["grade"];
type WorkScale = "short" | "medium" | "long";
type FanqieCreateMode = "new" | "import";
type LegacySourceKind = "single_txt" | "folder";
type LegacyChapterStatus = "drafted" | "final";
type LegacyDuplicateStrategy = "refuse" | "suffix" | "sequential";
type LegacyPrefaceMode = "file" | "merge-into-first" | "skip";
type LegacyPreview = NonNullable<Awaited<ReturnType<typeof previewLegacyWork>>>;

const GRADES: readonly Grade[] = ["economy", "standard", "premium"];
const SCALES: ReadonlyArray<{ value: WorkScale; label: string }> = [
  { value: "short", label: C.create.scaleShort },
  { value: "medium", label: C.create.scaleMedium },
  { value: "long", label: C.create.scaleLong },
];

/** 新作品 / 导入旧书接管 / 新文章：本地建目录，不经模型。 */
export function NewTargetDialog({ kind }: { kind: CreateKind }) {
  const defaultGrade = useDesktop((s) => s.settings?.engine.grade ?? "standard");
  const [mode, setMode] = useState<FanqieCreateMode>("new");
  const [title, setTitle] = useState("");
  const [writing, setWriting] = useState<WritingProfile>({});
  const [premise, setPremise] = useState("");
  const [scale, setScale] = useState<WorkScale>("long");
  const [sourceKind, setSourceKind] = useState<LegacySourceKind>("single_txt");
  const [upload, setUpload] = useState<File | null>(null);
  const webFile = !window.zhizhangBridge && sourceKind === "single_txt";
  const [sourcePath, setSourcePath] = useState("");
  const [chapterStatus, setChapterStatus] = useState<LegacyChapterStatus>("drafted");
  const [onDuplicate, setOnDuplicate] = useState<LegacyDuplicateStrategy>("suffix");
  const [duplicateTouched, setDuplicateTouched] = useState(false);
  const [prefaceMode, setPrefaceMode] = useState<LegacyPrefaceMode>("file");
  const [stripNotes, setStripNotes] = useState(false);
  const [publishedThrough, setPublishedThrough] = useState("");
  const [preview, setPreview] = useState<LegacyPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [grade, setGrade] = useState<Grade>(defaultGrade);
  const [genre, setGenre] = useState<string>(C.create.genreDefault);
  const [driver, setDriver] = useState<string>(C.create.driverDefault);
  const [busy, setBusy] = useState(false);
  const close = () => desktopStore.set({ creating: null });
  const fanqie = kind === "fanqie";
  const profileInvalid =
    fanqie && mode === "new" && writingProfileValidationErrors(writing).length > 0;
  const valid = fanqie
    ? mode === "import"
      ? title.trim() !== "" &&
        sourcePath.trim() !== "" &&
        (!webFile || Boolean(preview?.snapshotId)) &&
        !preview?.blockingReasons?.length &&
        !(publishedThrough.trim() && onDuplicate === "sequential")
      : title.trim() !== "" && !profileInvalid
    : genre.trim() !== "" && driver.trim() !== "";
  const runPreview = async () => {
    const trimmed = sourcePath.trim();
    if (!trimmed) return;
    setPreviewing(true);
    try {
      let encoded: string | undefined;
      if (webFile) {
        if (!upload || upload.size === 0 || upload.size > 16 * 1024 * 1024)
          throw new Error("请选择不超过 16 MB 的非空文件");
        const bytes = new Uint8Array(await upload.arrayBuffer());
        const chunks: string[] = [];
        for (let i = 0; i < bytes.length; i += 8192)
          chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
        encoded = btoa(chunks.join(""));
      }
      setPreview(
        await previewLegacyWork({
          sourcePath: trimmed,
          upload: encoded,
          sourceKind,
          onDuplicate,
          prefaceMode,
          stripNotes,
        }),
      );
    } catch (error) {
      setPreview(null);
      notifyError(error);
    } finally {
      setPreviewing(false);
    }
  };
  const submit = async () => {
    setBusy(true);
    try {
      if (fanqie && mode === "import") {
        const trimmedPub = publishedThrough.trim();
        await importLegacyWork({
          title: title.trim(),
          sourcePath: sourcePath.trim(),
          snapshotId: preview?.snapshotId,
          sourceKind,
          grade,
          chapterStatus,
          onDuplicate,
          prefaceMode,
          stripNotes,
          ...(trimmedPub ? { publishedThrough: trimmedPub } : {}),
        });
      } else if (fanqie) {
        await createWork({
          title: title.trim(),
          premise,
          grade,
          scale,
          ...(Object.keys(writing).length ? { writing } : {}),
        });
      } else {
        await createArticle({
          genre: genre.trim(),
          driver: driver.trim(),
          ...(title.trim() ? { title: title.trim() } : {}),
        });
      }
    } catch (error) {
      notifyError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={
        fanqie ? (mode === "import" ? C.create.modeImport : C.create.newWork) : C.create.newArticle
      }
      closeLabel={COPY.close}
      testId={fanqie ? "new-work-dialog" : "new-article-dialog"}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>{COPY.cancel}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!valid}
            data-testid={fanqie ? "new-work-submit" : "new-article-submit"}
            onClick={() => void submit()}
          >
            {fanqie && mode === "import" ? C.create.importSubmit : C.create.submit}
          </Button>
        </>
      }
    >
      {fanqie ? (
        <form
          className="zz-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && !busy) void submit();
          }}
        >
          <Segmented<FanqieCreateMode>
            label={C.create.newWork}
            testId="new-work-mode"
            value={mode}
            options={[
              { value: "new", label: C.create.modeNew },
              { value: "import", label: C.create.modeImport },
            ]}
            onChange={setMode}
          />
          <TextField
            label={C.create.title}
            value={title}
            onChange={setTitle}
            testId="new-work-title"
            required
            autoFocus
          />
          {mode === "import" ? (
            <>
              <Segmented<LegacySourceKind>
                label={C.create.importSourceKind}
                testId="import-source-kind"
                value={sourceKind}
                options={[
                  { value: "single_txt", label: C.create.importSingleTxt },
                  { value: "folder", label: C.create.importFolder },
                ]}
                onChange={(next) => {
                  setSourceKind(next);
                  setUpload(null);
                  setSourcePath("");
                  setPreview(null);
                }}
              />
              {webFile ? (
                <label className="zz-stack">
                  选择 TXT 或 Markdown 文件（最多 16 MB，预览后 15 分钟内导入）
                  <input
                    data-testid="import-upload"
                    type="file"
                    disabled={previewing || busy}
                    accept=".txt,.md"
                    onChange={(event) => {
                      const file = event.target.files?.[0] ?? null;
                      setUpload(file);
                      setSourcePath(file?.name ?? "");
                      setPreview(null);
                    }}
                  />
                </label>
              ) : (
                <TextField
                  label={C.create.importSourcePath}
                  value={sourcePath}
                  onChange={(next) => {
                    setSourcePath(next);
                    setPreview(null);
                  }}
                  testId="import-source-path"
                  required
                  placeholder={C.create.importSourcePlaceholder}
                  hint={C.create.importSourceHint}
                />
              )}
              <Segmented<LegacyChapterStatus>
                label={C.create.importStatusLabel}
                testId="import-chapter-status"
                value={chapterStatus}
                options={[
                  { value: "drafted", label: C.create.importStatusDrafted },
                  { value: "final", label: C.create.importStatusFinal },
                ]}
                onChange={(next) => {
                  setChapterStatus(next);
                  if (!duplicateTouched) {
                    setOnDuplicate(next === "final" ? "suffix" : "sequential");
                  }
                  setPreview(null);
                }}
              />
              <Segmented<LegacyDuplicateStrategy>
                label={C.create.importDuplicateLabel}
                testId="import-on-duplicate"
                value={onDuplicate}
                options={[
                  { value: "suffix", label: C.create.importDuplicateSuffix },
                  { value: "sequential", label: C.create.importDuplicateSequential },
                  { value: "refuse", label: C.create.importDuplicateRefuse },
                ]}
                onChange={(next) => {
                  setDuplicateTouched(true);
                  setOnDuplicate(next);
                  setPreview(null);
                }}
              />
              <Segmented<LegacyPrefaceMode>
                label={C.create.importPrefaceLabel}
                testId="import-preface-mode"
                value={prefaceMode}
                options={[
                  { value: "file", label: C.create.importPrefaceFile },
                  { value: "merge-into-first", label: C.create.importPrefaceMerge },
                  { value: "skip", label: C.create.importPrefaceSkip },
                ]}
                onChange={(next) => {
                  setPrefaceMode(next);
                  setPreview(null);
                }}
              />
              <TextField
                label={C.create.importPublishedThrough}
                value={publishedThrough}
                onChange={setPublishedThrough}
                hint={
                  publishedThrough.trim() && onDuplicate === "sequential"
                    ? C.create.importPublishedConflict
                    : undefined
                }
                testId="import-published-through"
                placeholder={C.create.importPublishedPlaceholder}
              />
              <label className="zz-companion__check">
                <input
                  type="checkbox"
                  data-testid="import-strip-notes"
                  checked={stripNotes}
                  onChange={(e) => {
                    setStripNotes(e.target.checked);
                    setPreview(null);
                  }}
                />
                <span>{C.create.importStripNotes}</span>
              </label>
              <div className="zz-row">
                {sourceKind === "single_txt" && !webFile ? (
                  <Button
                    size="sm"
                    data-testid="import-pick-file"
                    onClick={async () => {
                      try {
                        const opened = await desktop.openText({
                          title: C.create.importPickFile,
                          extensions: ["txt", "md"],
                        });
                        if (opened?.path) {
                          setSourcePath(opened.path);
                          setPreview(null);
                        }
                      } catch (error) {
                        notifyError(error);
                      }
                    }}
                  >
                    {C.create.importPickFile}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  data-testid="import-preview-btn"
                  loading={previewing}
                  disabled={!sourcePath.trim() || previewing}
                  onClick={() => void runPreview()}
                >
                  {C.create.importPreviewAction}
                </Button>
              </div>
              {preview ? (
                <div className="zz-stack" data-testid="import-preview-result">
                  <p className="zz-muted">
                    {C.create.importPreviewSummary(
                      preview.chapterCount,
                      preview.totalWords,
                      preview.encoding,
                    )}
                  </p>
                  {preview.hasPrelude ? (
                    <p className="zz-muted">
                      {C.create.importPreviewPrelude(preview.preludeChars)}
                    </p>
                  ) : null}
                  {preview.emptyHeadings.length > 0 ? (
                    <p className="zz-muted">
                      {C.create.importPreviewEmpty(preview.emptyHeadings.length)}
                    </p>
                  ) : null}
                  {preview.duplicateNumbers && preview.duplicateNumbers.length > 0 ? (
                    <p className="zz-muted" data-testid="import-preview-duplicates">
                      {C.create.importPreviewDuplicates(preview.duplicateNumbers)}
                    </p>
                  ) : null}
                  {preview.volumeResets && preview.volumeResets > 0 ? (
                    <p className="zz-muted">
                      {C.create.importPreviewVolumeResets(preview.volumeResets)}
                    </p>
                  ) : null}
                  {preview.extrasCount && preview.extrasCount > 0 ? (
                    <p className="zz-muted">{C.create.importPreviewExtras(preview.extrasCount)}</p>
                  ) : null}
                  {preview.blockingReasons && preview.blockingReasons.length > 0 ? (
                    <Notice
                      tone="warn"
                      message={C.create.importPreviewBlocking(preview.blockingReasons)}
                    />
                  ) : null}
                  <ul className="zz-muted">
                    {preview.chapters.slice(0, 5).map((ch) => (
                      <li key={ch.chapterId}>
                        {ch.chapterId} · {ch.title}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <TextField
                label={C.create.premise}
                value={premise}
                onChange={setPremise}
                testId="new-work-premise"
                multiline
                placeholder={C.create.premiseHint}
              />
              <WritingProfileFields value={writing} onChange={setWriting} />
              <Segmented<WorkScale>
                label={C.create.scale}
                testId="new-work-scale"
                value={scale}
                options={[...SCALES]}
                onChange={setScale}
              />
            </>
          )}
          <Segmented<Grade>
            label={C.create.grade}
            testId="new-work-grade"
            value={grade}
            options={GRADES.map((g) => ({
              value: g,
              label: C.settings.grade[g],
            }))}
            onChange={setGrade}
          />
        </form>
      ) : (
        <form
          className="zz-stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && !busy) void submit();
          }}
        >
          <TextField
            label={C.toutiao.draftTitle}
            value={title}
            onChange={setTitle}
            testId="new-article-title"
            placeholder={C.toutiao.titleOptionalHint}
            autoFocus
          />
          <TextField
            label={C.create.genre}
            value={genre}
            onChange={setGenre}
            testId="new-article-genre"
            hint={C.create.genreHint}
          />
          <TextField
            label={C.create.driver}
            value={driver}
            onChange={setDriver}
            testId="new-article-driver"
            hint={C.create.driverHint}
          />
        </form>
      )}
    </Dialog>
  );
}
