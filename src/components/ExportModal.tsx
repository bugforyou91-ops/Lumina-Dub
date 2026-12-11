import { useState } from "react";
import { Download, FileText, Film, Music, X, Check } from "lucide-react";
import type {
  DubbingProject,
  ExportFormat,
  ExportResolution,
  ExportSettings,
  SubtitleExportMode,
} from "../types";
import { downloadSrtFile, exportProjectMedia } from "../utils/exporter";

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: DubbingProject;
  videoUrl: string | null;
  originalVolume: number;
  dubVolume: number;
  onNotify: (message: string) => void;
}

const FORMAT_OPTIONS: Array<{
  id: ExportFormat;
  label: string;
  desc: string;
}> = [
  { id: "mp4", label: "MP4", desc: "H.264 · Tương thích đa nền tảng" },
  { id: "mov", label: "MOV", desc: "macOS QuickTime & Final Cut" },
  { id: "webm", label: "WebM", desc: "VP9/Opus · Tối ưu web" },
  { id: "wav", label: "WAV", desc: "Chỉ bản lồng tiếng 24kHz" },
];

const RESOLUTION_OPTIONS: ExportResolution[] = ["1080p", "720p", "480p"];

export function ExportModal({
  isOpen,
  onClose,
  project,
  videoUrl,
  originalVolume,
  dubVolume,
  onNotify,
}: ExportModalProps) {
  const [format, setFormat] = useState<ExportFormat>("mp4");
  const [resolution, setResolution] = useState<ExportResolution>("1080p");
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [subtitleDisplay, setSubtitleDisplay] = useState<SubtitleExportMode>("translated");
  const [includeSidecarSrt, setIncludeSidecarSrt] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [exportedResult, setExportedResult] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleExportMedia = async () => {
    setExporting(true);
    setProgress(4);
    setErrorMsg(null);
    setExportedResult(null);

    const settings: ExportSettings = {
      format,
      resolution,
      burnSubtitles,
      subtitleDisplay,
      includeSidecarSrt,
      originalVolume,
      dubVolume,
    };

    try {
      const { filename, srtFilename } = await exportProjectMedia({
        project,
        settings,
        videoUrl,
        onProgress: setProgress,
      });
      const summary = srtFilename ? `${filename} và ${srtFilename}` : filename;
      setExportedResult(summary);
      onNotify(`Đã xuất thành công ${summary}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Không thể xuất video lúc này.");
    } finally {
      setExporting(false);
    }
  };

  const handleQuickSubtitle = (ext: "srt" | "vtt") => {
    downloadSrtFile(project, subtitleDisplay, ext);
    onNotify(`Đã tải xuống tệp phụ đề .${ext.toUpperCase()}`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
    >
      <div className="w-full max-w-xl rounded-xl border border-neutral-200 bg-white shadow-xl dark:border-neutral-800 dark:bg-[#1C1C1F]">
        <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-800">
          <div>
            <h2
              id="export-modal-title"
              className="text-base font-semibold text-neutral-900 dark:text-neutral-100"
            >
              Xuất Video & Phụ đề
            </h2>
            <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
              {project.title} · {project.cues.length} dòng phụ đề
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng hộp thoại xuất"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-6">
          {/* Format selector */}
          <div>
            <span className="mb-2 block text-xs font-medium text-neutral-600 dark:text-neutral-300">
              Định dạng xuất
            </span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {FORMAT_OPTIONS.map((opt) => {
                const active = format === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFormat(opt.id)}
                    className={`flex flex-col items-start rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      active
                        ? "border-[#0071E3] bg-[#0071E3]/8 text-neutral-900 dark:bg-[#0071E3]/15 dark:text-white"
                        : "border-neutral-200 bg-transparent text-neutral-700 hover:border-neutral-300 dark:border-neutral-800 dark:text-neutral-300 dark:hover:border-neutral-700"
                    }`}
                  >
                    <span className="flex items-center gap-1.5 text-sm font-semibold">
                      {opt.id === "wav" ? (
                        <Music className="h-3.5 w-3.5" />
                      ) : (
                        <Film className="h-3.5 w-3.5" />
                      )}
                      {opt.label}
                    </span>
                    <span className="mt-0.5 text-[11px] leading-snug text-neutral-500 dark:text-neutral-400">
                      {opt.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Resolution & subtitle options */}
          {format !== "wav" && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <span className="mb-2 block text-xs font-medium text-neutral-600 dark:text-neutral-300">
                  Độ phân giải
                </span>
                <div className="flex items-center gap-1 rounded-lg bg-neutral-100 p-1 dark:bg-neutral-900">
                  {RESOLUTION_OPTIONS.map((res) => (
                    <button
                      key={res}
                      type="button"
                      onClick={() => setResolution(res)}
                      className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        resolution === res
                          ? "bg-white text-neutral-900 shadow-xs dark:bg-neutral-800 dark:text-white"
                          : "text-neutral-600 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-200"
                      }`}
                    >
                      {res}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label
                  htmlFor="export-subtitle-mode"
                  className="mb-2 block text-xs font-medium text-neutral-600 dark:text-neutral-300"
                >
                  Chế độ phụ đề
                </label>
                <select
                  id="export-subtitle-mode"
                  value={subtitleDisplay}
                  onChange={(e) => setSubtitleDisplay(e.target.value as SubtitleExportMode)}
                  className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
                >
                  <option value="translated">Chỉ phụ đề đã dịch</option>
                  <option value="bilingual">Phụ đề song ngữ (Dịch + Gốc)</option>
                  <option value="source">Chỉ phụ đề ngôn ngữ gốc</option>
                </select>
              </div>
            </div>
          )}

          {/* Checkboxes */}
          <div className="space-y-2.5 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            {format !== "wav" && (
              <label className="flex items-center gap-2.5 text-sm text-neutral-700 dark:text-neutral-200">
                <input
                  type="checkbox"
                  checked={burnSubtitles}
                  onChange={(e) => setBurnSubtitles(e.target.checked)}
                  className="h-4 w-4 rounded border-neutral-300 accent-[#0071E3]"
                />
                Gắn cứng phụ đề (Hardsub) vào khung hình video
              </label>
            )}
            <label className="flex items-center gap-2.5 text-sm text-neutral-700 dark:text-neutral-200">
              <input
                type="checkbox"
                checked={includeSidecarSrt}
                onChange={(e) => setIncludeSidecarSrt(e.target.checked)}
                className="h-4 w-4 rounded border-neutral-300 accent-[#0071E3]"
              />
              Xuất kèm tệp phụ đề .SRT riêng biệt
            </label>
          </div>

          {/* Standalone SRT / VTT strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-200 pt-4 dark:border-neutral-800">
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              Chỉ cần tải phụ đề riêng?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleQuickSubtitle("srt")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                <FileText className="h-3.5 w-3.5" />
                Tải .SRT riêng
              </button>
              <button
                type="button"
                onClick={() => handleQuickSubtitle("vtt")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                <FileText className="h-3.5 w-3.5" />
                Tải .VTT
              </button>
            </div>
          </div>

          {exporting && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-neutral-600 dark:text-neutral-300">
                <span>Đang kết xuất tệp {format.toUpperCase()}...</span>
                <span className="font-mono tabular-nums">{progress}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
                <div
                  className="h-full bg-[#0071E3] transition-all duration-150"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          {exportedResult && !exporting && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
              <Check className="h-4 w-4 shrink-0" />
              <span>Hoàn tất xuất tệp: {exportedResult}</span>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              {errorMsg}
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-neutral-200 px-6 py-3.5 dark:border-neutral-800">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-4 py-2 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800 whitespace-nowrap"
          >
            Đóng
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={handleExportMedia}
            className="inline-flex items-center gap-2 rounded-lg bg-[#0071E3] px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-[#0062C4] disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting ? "Đang xuất..." : `Xuất ${format.toUpperCase()}`}
          </button>
        </div>
      </div>
    </div>
  );
}
