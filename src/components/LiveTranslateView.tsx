import { useMemo } from "react";
import {
  Copy,
  ExternalLink,
  FastForward,
  FileText,
  FolderPlus,
  Mic,
  MonitorSpeaker,
  Radio,
  Square,
  Trash2,
  Video,
  Volume2,
  AlertCircle,
} from "lucide-react";
import type {
  LiveAudioSource,
  LiveTranscriptTurn,
  SubtitleCue,
  VoiceOption,
} from "../types";
import { LANGUAGES, getLanguageLabel } from "../data/catalog";
import { formatShortTime, formatSrtTime, serializeSrt } from "../utils/srt";
import { downloadBlob } from "../utils/exporter";

interface LiveTranslateViewProps {
  status: "idle" | "connecting" | "live" | "error";
  errorMessage: string | null;
  displayCaptureBlocked: boolean;
  turns: LiveTranscriptTurn[];
  inputLevel: number;
  outputLevel: number;
  elapsedMs: number;
  queueLagSec: number;
  reconnecting: boolean;
  audioSource: LiveAudioSource;
  onAudioSourceChange: (src: LiveAudioSource) => void;
  targetLanguage: string;
  onTargetLanguageChange: (lang: string) => void;
  voiceName: string;
  onVoiceNameChange: (voice: string) => void;
  echoTargetLanguage: boolean;
  onEchoTargetLanguageChange: (val: boolean) => void;
  adaptiveCatchUp: boolean;
  onAdaptiveCatchUpChange: (val: boolean) => void;
  glossary: string;
  onGlossaryChange: (val: string) => void;
  outputVolume: number;
  onOutputVolumeChange: (val: number) => void;
  voices: VoiceOption[];
  hasStudioVideo: boolean;
  onToggleLive: () => void;
  onCatchUpNow: () => void;
  onClearTurns: () => void;
  onSaveSessionToStudio: (cues: SubtitleCue[], durationMs: number) => void;
  onTestSpeaker: () => void;
  onNotify: (msg: string) => void;
}

const SOURCE_OPTIONS: Array<{
  id: LiveAudioSource;
  label: string;
  desc: string;
  icon: typeof Mic;
}> = [
  {
    id: "mic",
    label: "Micro trực tiếp",
    desc: "Thu giọng nói 16 kHz trực tiếp từ micro macOS",
    icon: Mic,
  },
  {
    id: "system",
    label: "Âm thanh đa nền tảng",
    desc: "Dịch trực tiếp YouTube, Zoom, Meet, Netflix (chỉ lấy tiếng, không phát lặp màn hình)",
    icon: MonitorSpeaker,
  },
  {
    id: "studio",
    label: "Video trong Studio",
    desc: "Dịch trực tiếp luồng phát từ video cục bộ đã tải lên trong Studio",
    icon: Video,
  },
];

function turnsToCues(turns: LiveTranscriptTurn[]): SubtitleCue[] {
  return turns
    .filter((t) => t.inputText.trim() || t.outputText.trim())
    .map((t, idx, arr) => {
      const next = arr[idx + 1];
      const startMs = t.timestampMs;
      const endMs = next
        ? Math.max(startMs + 1200, next.timestampMs - 150)
        : startMs + 4200;
      return {
        id: `live-cue-${t.id}`,
        startMs,
        endMs,
        speaker: "Người nói trực tiếp",
        sourceText: t.inputText.trim(),
        translatedText: t.outputText.trim() || t.inputText.trim(),
      };
    });
}

export function LiveTranslateView({
  status,
  errorMessage,
  displayCaptureBlocked,
  turns,
  inputLevel,
  outputLevel,
  elapsedMs,
  queueLagSec,
  reconnecting,
  audioSource,
  onAudioSourceChange,
  targetLanguage,
  onTargetLanguageChange,
  voiceName,
  onVoiceNameChange,
  echoTargetLanguage,
  onEchoTargetLanguageChange,
  adaptiveCatchUp,
  onAdaptiveCatchUpChange,
  glossary,
  onGlossaryChange,
  outputVolume,
  onOutputVolumeChange,
  voices,
  hasStudioVideo,
  onToggleLive,
  onCatchUpNow,
  onClearTurns,
  onSaveSessionToStudio,
  onTestSpeaker,
  onNotify,
}: LiveTranslateViewProps) {
  const isLive = status === "live";
  const isConnecting = status === "connecting";

  const isEmbeddedIframe = useMemo(() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const standaloneLiveUrl = useMemo(() => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("view", "live");
      url.searchParams.set("source", "system");
      return url.toString();
    } catch {
      return "/?view=live&source=system";
    }
  }, []);

  const handleCopyStandaloneUrl = async () => {
    try {
      await navigator.clipboard.writeText(standaloneLiveUrl);
      onNotify("Đã sao chép link. Hãy dán vào tab Chrome/Edge mới để chia sẻ âm thanh YouTube.");
    } catch {
      onNotify("Hãy nhấn chuột phải vào nút 'Mở ở tab riêng' để sao chép đường dẫn.");
    }
  };

  const meterBars = useMemo(() => {
    const weights = [0.45, 0.72, 0.94, 1, 0.88, 0.65, 0.9, 0.78, 0.55, 0.82, 0.6, 0.4];
    return weights.map((w) => ({
      inH: Math.max(8, Math.round(inputLevel * w * 100)),
      outH: Math.max(8, Math.round(outputLevel * w * 100)),
    }));
  }, [inputLevel, outputLevel]);

  const handleExportLiveSrt = () => {
    const cues = turnsToCues(turns);
    if (cues.length === 0) {
      onNotify("Chưa có đoạn hội thoại nào để xuất SRT.");
      return;
    }
    const content = serializeSrt(cues, "bilingual");
    downloadBlob(
      new Blob([content], { type: "application/x-subrip;charset=utf-8" }),
      `lumina-live-${targetLanguage}-${Date.now()}.srt`
    );
    onNotify("Đã tải xuống tệp phụ đề SRT từ phiên dịch trực tiếp.");
  };

  const handleSaveToStudio = () => {
    const cues = turnsToCues(turns);
    if (cues.length === 0) {
      onNotify("Chưa có dữ liệu phiên dịch để lưu vào Studio.");
      return;
    }
    const lastEnd = cues[cues.length - 1]?.endMs ?? Math.max(elapsedMs, 10000);
    onSaveSessionToStudio(cues, lastEnd);
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-[1320px] flex-col gap-6 p-4 sm:p-6">
      {/* Top Hero Control Surface */}
      <section className="rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-[#1C1C1F]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              {isLive && (
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500"
                />
              )}
              <h1 className="text-lg font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
                Dịch & Lồng tiếng Thời gian thực
              </h1>
            </div>
            <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
              Luồng PCM nhị phân 64ms → giọng lồng tiếng 24 kHz siêu thấp trễ · Tự động bắt kịp nhịp thoại
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {reconnecting && (
              <span className="text-xs font-medium text-amber-600 dark:text-amber-400">
                Đang nối lại luồng...
              </span>
            )}
            {isLive && (
              <span className="font-mono text-sm font-medium text-neutral-700 tabular-nums dark:text-neutral-200">
                {formatShortTime(elapsedMs)}
              </span>
            )}
            {isLive && queueLagSec >= 1.5 && (
              <button
                type="button"
                onClick={onCatchUpNow}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-2 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                <FastForward className="h-3.5 w-3.5 text-[#0071E3]" />
                Bắt kịp ngay ({queueLagSec.toFixed(1)}s)
              </button>
            )}
            <button
              type="button"
              onClick={onToggleLive}
              disabled={isConnecting}
              className={`inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                isLive
                  ? "bg-red-600 text-white hover:bg-red-700"
                  : "bg-[#0071E3] text-white hover:bg-[#0062C4] disabled:opacity-60"
              }`}
            >
              {isLive ? (
                <>
                  <Square className="h-4 w-4 fill-current" />
                  Dừng phiên dịch (⌘L)
                </>
              ) : isConnecting ? (
                <>
                  <Radio className="h-4 w-4 animate-spin" />
                  Đang kết nối luồng...
                </>
              ) : (
                <>
                  <Radio className="h-4 w-4" />
                  Bắt đầu dịch trực tiếp (⌘L)
                </>
              )}
            </button>
          </div>
        </div>

        {/* Audio source selector */}
        <div className="mt-5 grid grid-cols-1 gap-2.5 md:grid-cols-3">
          {SOURCE_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const active = audioSource === opt.id;
            const disabled = isLive || isConnecting;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={disabled}
                onClick={() => onAudioSourceChange(opt.id)}
                className={`flex items-start gap-3 rounded-lg border p-3.5 text-left transition-colors disabled:opacity-60 ${
                  active
                    ? "border-[#0071E3] bg-[#0071E3]/6 dark:bg-[#0071E3]/14"
                    : "border-neutral-200 hover:border-neutral-300 dark:border-neutral-800 dark:hover:border-neutral-700"
                }`}
              >
                <Icon
                  className={`mt-0.5 h-4 w-4 shrink-0 ${
                    active ? "text-[#0071E3]" : "text-neutral-500 dark:text-neutral-400"
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
                    {opt.label}
                  </div>
                  <div className="mt-0.5 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                    {opt.id === "studio" && !hasStudioVideo
                      ? "Tải video trong Studio (⌘1) để xem lồng tiếng cuốn chiếu 1 trình phát"
                      : opt.desc}
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Settings row */}
        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-neutral-200 pt-5 sm:grid-cols-2 lg:grid-cols-4 dark:border-neutral-800">
          <div>
            <label
              htmlFor="live-target-lang"
              className="mb-1.5 block text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              Ngôn ngữ lồng tiếng đích
            </label>
            <select
              id="live-target-lang"
              value={targetLanguage}
              disabled={isLive || isConnecting}
              onChange={(e) => onTargetLanguageChange(e.target.value)}
              className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 disabled:opacity-60 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
            >
              {LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label} ({lang.nativeLabel})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="live-voice-select"
              className="mb-1.5 block text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              Giọng đọc lồng tiếng AI
            </label>
            <select
              id="live-voice-select"
              value={voiceName}
              disabled={isLive || isConnecting}
              onChange={(e) => onVoiceNameChange(e.target.value)}
              className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 disabled:opacity-60 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
            >
              {voices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.displayName} {v.gender ? `· ${v.gender}` : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="live-glossary"
              className="mb-1.5 block text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              Từ điển thuật ngữ giữ nguyên
            </label>
            <input
              id="live-glossary"
              type="text"
              value={glossary}
              disabled={isLive || isConnecting}
              onChange={(e) => onGlossaryChange(e.target.value)}
              placeholder="Ví dụ: macOS, Final Cut, API"
              className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 disabled:opacity-60 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-neutral-600 dark:text-neutral-300">
              <label htmlFor="live-output-volume" className="inline-flex items-center gap-1.5">
                <Volume2 className="h-3.5 w-3.5" />
                Âm lượng giọng dịch
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onTestSpeaker}
                  className="text-[11px] font-medium text-[#0071E3] hover:underline"
                >
                  Thử loa
                </button>
                <span className="font-mono tabular-nums">{Math.round(outputVolume * 100)}%</span>
              </div>
            </div>
            <input
              id="live-output-volume"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={outputVolume}
              onChange={(e) => onOutputVolumeChange(Number(e.target.value))}
              className="mt-1.5 w-full accent-[#0071E3]"
            />
            <div className="mt-2 space-y-1.5">
              <label className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                <input
                  type="checkbox"
                  checked={adaptiveCatchUp}
                  onChange={(e) => onAdaptiveCatchUpChange(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#0071E3]"
                />
                Tự động bắt kịp khi phim nói nhanh (chống trễ dồn)
              </label>
              <label className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
                <input
                  type="checkbox"
                  checked={!echoTargetLanguage}
                  disabled={isLive || isConnecting}
                  onChange={(e) => onEchoTargetLanguageChange(!e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#0071E3]"
                />
                Không lặp lại khi đã nói {getLanguageLabel(targetLanguage)}
              </label>
            </div>
          </div>
        </div>

        {audioSource === "system" && isEmbeddedIframe && !displayCaptureBlocked && (
          <div className="mt-4 flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-900 sm:flex-row sm:items-center sm:justify-between dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <p className="leading-relaxed">
                Khung xem trước bị giới hạn quyền thu âm thanh tab (<code className="font-mono text-[11px]">display-capture</code>). Để lồng tiếng YouTube, Zoom hoặc Netflix trực tiếp, hãy mở Lumina Dub ở tab Chrome/Edge riêng.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <a
                href={standaloneLiveUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0071E3] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0062C4] whitespace-nowrap"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                Mở ở tab riêng
              </a>
              <button
                type="button"
                onClick={handleCopyStandaloneUrl}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100/70 dark:border-amber-800 dark:bg-neutral-900 dark:text-amber-200 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                <Copy className="h-3.5 w-3.5" />
                Sao chép link
              </button>
            </div>
          </div>
        )}

        {errorMessage && (
          <div className="mt-4 flex flex-col gap-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-3 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="leading-relaxed">{errorMessage}</span>
            </div>
            {displayCaptureBlocked && (
              <div className="flex flex-wrap items-center gap-2 pl-6">
                <a
                  href={standaloneLiveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0071E3] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0062C4] whitespace-nowrap"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Mở ứng dụng ở tab riêng
                </a>
                <button
                  type="button"
                  onClick={handleCopyStandaloneUrl}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-800 transition-colors hover:bg-neutral-50 dark:border-red-900/60 dark:bg-neutral-900 dark:text-neutral-100 dark:hover:bg-neutral-800 whitespace-nowrap"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Sao chép link
                </button>
                <button
                  type="button"
                  onClick={() => onAudioSourceChange("mic")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-50 dark:border-red-900/60 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
                >
                  <Mic className="h-3.5 w-3.5" />
                  Chuyển sang Micro trực tiếp
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Live Acoustic Monitor + Bilingual Transcript Feed */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Acoustic Monitor & Platform Guide */}
        <section className="flex flex-col justify-between rounded-xl border border-neutral-200 bg-white p-5 lg:col-span-4 dark:border-neutral-800 dark:bg-[#1C1C1F]">
          <div className="space-y-5">
            <div>
              <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                <span className="font-medium text-neutral-700 dark:text-neutral-200">
                  Tín hiệu đầu vào (16 kHz · 64ms)
                </span>
                <span className="font-mono tabular-nums">{Math.round(inputLevel * 100)}%</span>
              </div>
              <div className="mt-2.5 flex h-14 items-end gap-1.5 rounded-lg bg-neutral-50 px-3 py-2 dark:bg-neutral-900/80">
                {meterBars.map((bar, i) => (
                  <div
                    key={`in-${i}`}
                    className="flex-1 rounded-xs bg-neutral-400 transition-all duration-75 dark:bg-neutral-500"
                    style={{ height: `${isLive ? bar.inH : 10}%` }}
                  />
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
                <span className="font-medium text-neutral-700 dark:text-neutral-200">
                  Giọng lồng tiếng AI (24 kHz Binary)
                </span>
                <span className="font-mono tabular-nums">{Math.round(outputLevel * 100)}%</span>
              </div>
              <div className="mt-2.5 flex h-14 items-end gap-1.5 rounded-lg bg-neutral-50 px-3 py-2 dark:bg-neutral-900/80">
                {meterBars.map((bar, i) => (
                  <div
                    key={`out-${i}`}
                    className="flex-1 rounded-xs bg-[#0071E3] transition-all duration-75"
                    style={{ height: `${isLive ? bar.outH : 10}%` }}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="mt-6 space-y-2 border-t border-neutral-200 pt-4 text-xs leading-relaxed text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
            <p className="font-medium text-neutral-700 dark:text-neutral-200">
              Mẹo xem YouTube / Phim gọn sạch (chỉ 1 trình phát)
            </p>
            <p>
              Sau khi chia sẻ tab YouTube (tích <strong className="font-medium text-neutral-700 dark:text-neutral-200">Chia sẻ âm thanh thẻ</strong>), hãy chuột phải vào tab YouTube chọn <strong className="font-medium text-neutral-700 dark:text-neutral-200">Tắt tiếng trang web</strong> rồi xem trực tiếp trên tab YouTube đó — chỉ còn đúng giọng lồng tiếng AI rõ nét, không bao giờ bị phát đúp 2 màn hình.
            </p>
          </div>
        </section>

        {/* Live Bilingual Transcript */}
        <section className="flex min-h-[340px] flex-col rounded-xl border border-neutral-200 bg-white lg:col-span-8 dark:border-neutral-800 dark:bg-[#1C1C1F]">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 px-5 py-3.5 dark:border-neutral-800">
            <div className="flex items-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
              <span className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Phụ đề trực tiếp song ngữ
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{turns.length} lượt thoại</span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportLiveSrt}
                disabled={turns.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-45 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                <FileText className="h-3.5 w-3.5" />
                Xuất .SRT
              </button>
              <button
                type="button"
                onClick={handleSaveToStudio}
                disabled={turns.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-45 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                Chỉnh sửa trong Studio
              </button>
              <button
                type="button"
                onClick={onClearTurns}
                disabled={turns.length === 0}
                aria-label="Xóa nội dung phiên dịch trực tiếp"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-red-600 disabled:opacity-40 dark:hover:bg-neutral-800"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-5">
            {turns.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center py-12 text-center">
                <p className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
                  {isLive
                    ? "Đang lắng nghe tín hiệu âm thanh — hãy bắt đầu nói hoặc phát video..."
                    : "Sẵn sàng dịch và lồng tiếng thời gian thực"}
                </p>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                  Nhấn Bắt đầu dịch trực tiếp (⌘L). Tín hiệu âm thanh nhị phân 64ms sẽ được dịch và phát giọng lồng tiếng AI 24 kHz ngay tức thì, toàn bộ phụ đề song ngữ lưu tại đây để xuất tệp SRT.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-neutral-100 dark:divide-neutral-800/80">
                {turns.map((turn) => (
                  <div key={turn.id} className="py-3.5 first:pt-0">
                    <div className="mb-1 flex items-center gap-2 text-xs text-neutral-400">
                      <span className="font-mono tabular-nums">
                        {formatSrtTime(turn.timestampMs)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{turn.isFinal ? "Hoàn tất" : "Đang dịch..."}</span>
                    </div>
                    {turn.outputText && (
                      <p className="text-sm font-medium leading-relaxed text-neutral-900 dark:text-neutral-100">
                        {turn.outputText}
                      </p>
                    )}
                    {turn.inputText && (
                      <p className="mt-1 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                        Gốc: {turn.inputText}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
