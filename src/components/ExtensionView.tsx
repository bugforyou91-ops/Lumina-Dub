import { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Download,
  FastForward,
  Loader2,
  Play,
  Puzzle,
  RefreshCw,
  Subtitles,
  Volume2,
  AlertCircle,
} from "lucide-react";
import type { CinemaSubtitleMode, VoiceOption } from "../types";
import { LANGUAGES } from "../data/catalog";

interface ExtensionViewProps {
  voices: VoiceOption[];
  onNotify: (msg: string) => void;
}

type HealthState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "ok"; hasApiKey: boolean }
  | { status: "error"; message: string };

type PreviewPhase = "idle" | "buffering" | "playing" | "seek_buffering";

export function ExtensionView({ voices, onNotify }: ExtensionViewProps) {
  const defaultOrigin = useMemo(() => {
    try {
      return window.location.origin;
    } catch {
      return "";
    }
  }, []);

  const [serverUrl, setServerUrl] = useState(defaultOrigin);
  const [targetLanguage, setTargetLanguage] = useState("vi");
  const [voiceName, setVoiceName] = useState("Kore");
  const [chunkDurationSec, setChunkDurationSec] = useState<15 | 18 | 20>(18);
  const [subtitleMode, setSubtitleMode] = useState<CinemaSubtitleMode>("translated");
  const [originalVolumeRatio, setOriginalVolumeRatio] = useState(0.2);
  const [health, setHealth] = useState<HealthState>({ status: "idle" });
  const [downloading, setDownloading] = useState(false);

  // Interactive on-player UX preview state
  const [previewPhase, setPreviewPhase] = useState<PreviewPhase>("idle");
  const [previewSubMode, setPreviewSubMode] = useState<CinemaSubtitleMode>("translated");
  const [previewTimeLabel, setPreviewTimeLabel] = useState("00:00");
  const previewTimerRef = useRef<number | null>(null);

  const studioVoices = useMemo(
    () => voices.filter((v) => !v.realtimeOnly),
    [voices]
  );

  useEffect(() => {
    return () => {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
      }
    };
  }, []);

  const downloadHref = useMemo(() => {
    const params = new URLSearchParams({
      serverUrl: serverUrl.trim() || defaultOrigin,
      targetLanguage,
      voiceName,
      chunkDurationSec: String(chunkDurationSec),
      subtitleMode,
      originalVolumeRatio: String(originalVolumeRatio),
    });
    return `/api/extension/download?${params.toString()}`;
  }, [
    chunkDurationSec,
    defaultOrigin,
    originalVolumeRatio,
    serverUrl,
    subtitleMode,
    targetLanguage,
    voiceName,
  ]);

  const handleDownloadExtension = async () => {
    setDownloading(true);
    try {
      const resp = await fetch(downloadHref);
      if (!resp.ok) {
        throw new Error(`Máy chủ trả về mã lỗi ${resp.status}.`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "lumina-dub-extension.zip";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onNotify("Đã tải lumina-dub-extension.zip (đã gắn sẵn địa chỉ máy chủ của bạn).");
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : "Không thể tải gói Extension lúc này."
      );
    } finally {
      setDownloading(false);
    }
  };

  const handleCheckHealth = async () => {
    const cleanUrl = (serverUrl.trim() || defaultOrigin).replace(/\/+$/, "");
    setHealth({ status: "checking" });
    try {
      const resp = await fetch(`${cleanUrl}/api/health`, {
        method: "GET",
        credentials: "include",
      });
      if (!resp.ok) {
        throw new Error(`Mã phản hồi ${resp.status}`);
      }
      const data = (await resp.json()) as { ok?: boolean; hasApiKey?: boolean };
      if (!data.ok) {
        throw new Error("Máy chủ chưa sẵn sàng.");
      }
      setHealth({ status: "ok", hasApiKey: Boolean(data.hasApiKey) });
      onNotify("Máy chủ Lumina Dub sẵn sàng nhận kết nối từ Chrome Extension.");
    } catch (err) {
      setHealth({
        status: "error",
        message:
          err instanceof Error
            ? `Không thể kết nối tới ${cleanUrl} (${err.message}).`
            : "Không thể kết nối tới máy chủ.",
      });
    }
  };

  const handleCopyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onNotify(`Đã sao chép ${label}.`);
    } catch {
      onNotify(`Không sao chép tự động được — hãy chọn và copy ${label} thủ công.`);
    }
  };

  const handleTogglePreview = () => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (previewPhase === "idle") {
      setPreviewTimeLabel("00:00");
      setPreviewPhase("buffering");
      previewTimerRef.current = window.setTimeout(() => {
        setPreviewPhase("playing");
        setPreviewTimeLabel("00:04");
      }, 1500);
    } else {
      setPreviewPhase("idle");
      setPreviewTimeLabel("00:00");
    }
  };

  const handlePreviewSeek = () => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    setPreviewTimeLabel("12:30");
    setPreviewPhase("seek_buffering");
    previewTimerRef.current = window.setTimeout(() => {
      setPreviewPhase("playing");
      setPreviewTimeLabel("12:32");
    }, 1500);
  };

  const handleCyclePreviewSub = () => {
    const order: CinemaSubtitleMode[] = ["translated", "bilingual", "off"];
    const next = order[(order.indexOf(previewSubMode) + 1) % order.length];
    setPreviewSubMode(next);
  };

  return (
    <div className="mx-auto flex h-full w-full max-w-[1320px] flex-col gap-6 p-4 sm:p-6">
      {/* Top Action & Pre-configuration Surface */}
      <section className="rounded-xl border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-[#1C1C1F]">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <Puzzle className="h-5 w-5 text-[#0071E3]" />
              <h1 className="text-lg font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
                Extension Lumina Dub Sync
              </h1>
            </div>
            <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">
              Đồng bộ tạm dừng loading trên chính trình phát YouTube và mọi trang video web · Tự động đệm cuốn chiếu không trễ và chuyển sang dịch âm thanh tab khi gặp livestream.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleCheckHealth}
              disabled={health.status === "checking"}
              className="inline-flex items-center gap-2 rounded-lg border border-neutral-200 px-3.5 py-2.5 text-sm font-medium text-neutral-700 transition-colors hover:bg-neutral-100 disabled:opacity-60 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
            >
              {health.status === "checking" ? (
                <Loader2 className="h-4 w-4 animate-spin text-[#0071E3]" />
              ) : (
                <RefreshCw className="h-4 w-4 text-neutral-500 dark:text-neutral-400" />
              )}
              Kiểm tra kết nối
            </button>

            <button
              type="button"
              onClick={handleDownloadExtension}
              disabled={downloading}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0071E3] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0062C4] disabled:opacity-60 whitespace-nowrap"
            >
              {downloading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              Tải gói Extension (.zip)
            </button>
          </div>
        </div>

        {/* Pre-packaged default configuration embedded into config.json */}
        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-neutral-200 pt-5 sm:grid-cols-2 lg:grid-cols-5 dark:border-neutral-800">
          <div className="lg:col-span-2">
            <div className="mb-1.5 flex items-center justify-between">
              <label
                htmlFor="ext-server-url"
                className="text-xs font-medium text-neutral-600 dark:text-neutral-300"
              >
                Địa chỉ máy chủ Lumina Dub (tự nhúng vào gói tải)
              </label>
              <button
                type="button"
                onClick={() => handleCopyText(serverUrl, "địa chỉ máy chủ")}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0071E3] hover:underline whitespace-nowrap"
              >
                <Copy className="h-3 w-3" />
                Sao chép
              </button>
            </div>
            <input
              id="ext-server-url"
              type="url"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="https://..."
              className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 font-mono text-xs text-neutral-900 placeholder:text-neutral-400 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
            />
          </div>

          <div>
            <label
              htmlFor="ext-target-lang"
              className="mb-1.5 block text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              Ngôn ngữ mặc định
            </label>
            <select
              id="ext-target-lang"
              value={targetLanguage}
              onChange={(e) => setTargetLanguage(e.target.value)}
              className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
            >
              {LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="ext-voice-select"
              className="mb-1.5 block text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              Giọng lồng tiếng AI
            </label>
            <select
              id="ext-voice-select"
              value={voiceName}
              onChange={(e) => setVoiceName(e.target.value)}
              className="w-full rounded-lg border border-neutral-200 bg-white px-3 py-2 text-sm text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
            >
              {studioVoices.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.displayName} {v.gender ? `· ${v.gender}` : ""}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="ext-chunk-select"
              className="mb-1.5 block text-xs font-medium text-neutral-600 dark:text-neutral-300"
            >
              Nhịp đệm & Phụ đề
            </label>
            <div className="flex items-center gap-2">
              <select
                id="ext-chunk-select"
                aria-label="Nhịp đệm cuốn chiếu"
                value={chunkDurationSec}
                onChange={(e) =>
                  setChunkDurationSec(Number(e.target.value) as 15 | 18 | 20)
                }
                className="w-[84px] shrink-0 rounded-lg border border-neutral-200 bg-white px-2 py-2 font-mono text-xs text-neutral-900 tabular-nums dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
              >
                <option value={15}>15 giây</option>
                <option value={18}>18 giây</option>
                <option value={20}>20 giây</option>
              </select>
              <select
                aria-label="Chế độ phụ đề mặc định"
                value={subtitleMode}
                onChange={(e) =>
                  setSubtitleMode(e.target.value as CinemaSubtitleMode)
                }
                className="min-w-0 flex-1 rounded-lg border border-neutral-200 bg-white px-2 py-2 text-xs text-neutral-900 dark:border-neutral-800 dark:bg-neutral-900 dark:text-neutral-100"
              >
                <option value="translated">Bản dịch</option>
                <option value="bilingual">Song ngữ</option>
                <option value="off">Tắt phụ đề</option>
              </select>
            </div>
          </div>
        </div>

        {/* Original volume ducking slider + live connection verification result */}
        <div className="mt-4 flex flex-col gap-3 border-t border-neutral-100 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-neutral-800/80">
          <div className="flex items-center gap-3 text-xs text-neutral-600 dark:text-neutral-300">
            <Volume2 className="h-4 w-4 text-neutral-400 shrink-0" />
            <label htmlFor="ext-orig-vol" className="whitespace-nowrap">
              Hạ âm gốc khi AI lồng tiếng:
            </label>
            <input
              id="ext-orig-vol"
              type="range"
              min={0}
              max={50}
              step={5}
              value={Math.round(originalVolumeRatio * 100)}
              onChange={(e) => setOriginalVolumeRatio(Number(e.target.value) / 100)}
              className="w-28 accent-[#0071E3]"
            />
            <span className="w-9 font-mono font-medium tabular-nums">
              {Math.round(originalVolumeRatio * 100)}%
            </span>
          </div>

          {health.status === "ok" && (
            <div className="flex items-center gap-2 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                {health.hasApiKey
                  ? "Kết nối máy chủ thành công · Đã sẵn sàng nhận yêu cầu từ Extension"
                  : "Kết nối được máy chủ nhưng chưa cấu hình GEMINI_API_KEY"}
              </span>
            </div>
          )}

          {health.status === "error" && (
            <div className="flex items-center gap-2 text-xs font-medium text-red-600 dark:text-red-400">
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{health.message}</span>
            </div>
          )}
        </div>
      </section>

      {/* Two-Column Setup Steps + Interactive On-Player Preview */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: 3-Step Installation & Automatic Mode Matrix */}
        <section className="flex flex-col justify-between rounded-xl border border-neutral-200 bg-white p-5 lg:col-span-5 dark:border-neutral-800 dark:bg-[#1C1C1F]">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
              Cài đặt một lần trên Chrome / Edge / Brave / Arc
            </h2>

            <ol className="mt-4 divide-y divide-neutral-100 dark:divide-neutral-800/80">
              <li className="py-3.5 first:pt-0">
                <div className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                  01. Tải và giải nén gói Extension
                </div>
                <p className="mt-1 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                  Nhấn <strong className="font-medium text-neutral-700 dark:text-neutral-200">Tải gói Extension (.zip)</strong> ở trên rồi nhấp đúp để giải nén thành thư mục <code className="font-mono text-[11px]">lumina-dub-extension</code>.
                </p>
              </li>

              <li className="py-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                    02. Mở trang quản lý tiện ích trình duyệt
                  </span>
                  <button
                    type="button"
                    onClick={() => handleCopyText("chrome://extensions", "chrome://extensions")}
                    className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-[#0071E3] hover:underline whitespace-nowrap"
                  >
                    <Copy className="h-3 w-3" />
                    chrome://extensions
                  </button>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                  Dán <code className="font-mono text-[11px]">chrome://extensions</code> vào thanh địa chỉ và gạt bật <strong className="font-medium text-neutral-700 dark:text-neutral-200">Chế độ cho nhà phát triển (Developer mode)</strong> ở góc trên bên phải.
                </p>
              </li>

              <li className="py-3.5 last:pb-0">
                <div className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                  03. Nạp thư mục và xem trực tiếp trên mọi trang video
                </div>
                <p className="mt-1 text-xs leading-relaxed text-neutral-500 dark:text-neutral-400">
                  Chọn <strong className="font-medium text-neutral-700 dark:text-neutral-200">Tải tiện ích đã giải nén (Load unpacked)</strong> → trỏ vào thư mục vừa giải nén. Mở bất kỳ video YouTube hay trang phim/khóa học nào, bạn sẽ thấy ngay nút <strong className="font-medium text-neutral-700 dark:text-neutral-200">Lồng tiếng</strong> ở góc khung video.
                </p>
              </li>
            </ol>
          </div>

          <div className="mt-5 space-y-2 border-t border-neutral-200 pt-4 text-xs leading-relaxed text-neutral-500 dark:border-neutral-800 dark:text-neutral-400">
            <p className="font-medium text-neutral-700 dark:text-neutral-200">
              Cơ chế tự động 2 tầng trên mọi nguồn phát
            </p>
            <p>
              Video có phụ đề gốc hoặc phụ đề tự động sẽ chạy <strong className="font-medium text-neutral-700 dark:text-neutral-200">Đệm cuốn chiếu đồng bộ</strong> (tự tạm dừng 3–5s khi khởi động hoặc tua sang đoạn mới để khớp 0 giây trễ). Video không có phụ đề gốc hoặc livestream sẽ tự chuyển mượt sang <strong className="font-medium text-neutral-700 dark:text-neutral-200">Dịch trực tiếp âm thanh tab</strong>.
            </p>
          </div>
        </section>

        {/* Right: Interactive On-Player Extension UX Simulator */}
        <section className="flex flex-col rounded-xl border border-neutral-200 bg-white p-5 lg:col-span-7 dark:border-neutral-800 dark:bg-[#1C1C1F]">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                Mô phỏng nút gọn & lớp đồng bộ trên trình phát video
              </h2>
              <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                Bấm thử nút góc video, phụ đề CC hoặc tua nhanh để xem thao tác thực tế
              </p>
            </div>

            <button
              type="button"
              onClick={handlePreviewSeek}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 transition-colors hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800 whitespace-nowrap"
            >
              <FastForward className="h-3.5 w-3.5 text-[#0071E3]" />
              Thử tua tới 12:30
            </button>
          </div>

          {/* Realistic Dark Video Player Frame */}
          <div className="relative mt-4 flex aspect-video w-full flex-col justify-between overflow-hidden rounded-xl bg-gradient-to-br from-[#161922] via-[#101218] to-[#0B0C10] text-white">
            {/* Subtle cinema stage framing */}
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_30%_35%,rgba(0,113,227,0.16),transparent_58%)]" />

            {/* Top-right floating Shadow DOM corner control bar */}
            <div className="relative z-20 flex items-start justify-between p-3.5">
              <div className="text-xs text-white/60">
                <span className="font-medium text-white/85">YouTube · Trình phát gốc</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{previewTimeLabel} / 18:42</span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleTogglePreview}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold backdrop-blur-md transition-colors whitespace-nowrap ${
                    previewPhase !== "idle"
                      ? "border-white/25 bg-[#0071E3] text-white hover:bg-[#0062C4]"
                      : "border-white/15 bg-black/65 text-white hover:bg-black/80"
                  }`}
                >
                  <Play className="h-3 w-3 fill-current" />
                  {previewPhase === "buffering" || previewPhase === "seek_buffering"
                    ? "Đang đệm..."
                    : previewPhase === "playing"
                    ? "Đang lồng tiếng"
                    : "Lồng tiếng"}
                </button>

                <button
                  type="button"
                  onClick={handleCyclePreviewSub}
                  aria-label="Chuyển chế độ phụ đề mô phỏng"
                  className={`inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold backdrop-blur-md transition-colors whitespace-nowrap ${
                    previewSubMode !== "off"
                      ? "border-[#4CA6FF] bg-black/65 text-[#7CC0FF]"
                      : "border-white/15 bg-black/65 text-white/75 hover:text-white"
                  }`}
                >
                  <Subtitles className="h-3.5 w-3.5" />
                  CC
                </button>
              </div>
            </div>

            {/* Center Frosted Loading Overlay during initial buffer or seek re-buffer */}
            {(previewPhase === "buffering" || previewPhase === "seek_buffering") && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/55 backdrop-blur-sm">
                <div className="w-[min(340px,86%)] rounded-xl border border-white/15 bg-[#141416]/90 px-5 py-4 text-center shadow-2xl">
                  <Loader2 className="mx-auto h-6 w-6 animate-spin text-[#0071E3]" />
                  <p className="mt-2.5 text-sm font-semibold text-white text-balance">
                    {previewPhase === "seek_buffering" ? (
                      <>
                        Đang đệm lại đoạn{" "}
                        <span className="font-mono whitespace-nowrap tabular-nums">
                          12:30 – 12:{30 + chunkDurationSec}
                        </span>
                        ...
                      </>
                    ) : (
                      <>
                        Đang chuẩn bị lồng tiếng đoạn{" "}
                        <span className="font-mono whitespace-nowrap tabular-nums">
                          00:00 – 00:{chunkDurationSec}
                        </span>
                        ...
                      </>
                    )}
                  </p>
                  <p className="mt-1 text-xs text-neutral-400">
                    Video gốc tạm dừng ngắn để khớp đồng bộ 100% rồi tự phát tiếp
                  </p>
                </div>
              </div>
            )}

            {/* Idle center prompt */}
            {previewPhase === "idle" && (
              <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
                <p className="text-sm font-medium text-white/90">
                  Chỉ 1 trình phát duy nhất trên tab gốc của bạn
                </p>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-white/60">
                  Nhấn nút <strong className="font-medium text-white/90">Lồng tiếng</strong> ở góc trên bên phải để xem cơ chế tự tạm dừng đệm 3–5 giây và phát đồng bộ cuốn chiếu.
                </p>
              </div>
            )}

            {/* Playing state: Optional Floating Subtitle Overlay */}
            {previewPhase === "playing" && (
              <div className="relative z-10 flex flex-1 flex-col items-center justify-end px-6 pb-4">
                {previewSubMode !== "off" && (
                  <div className="max-w-[85%] rounded-lg bg-black/75 px-4 py-2 text-center backdrop-blur-md">
                    <p className="text-sm font-semibold leading-snug text-white sm:text-base">
                      {previewTimeLabel.startsWith("12:")
                        ? "Sau khi tua sang phút 12:30, đoạn mới đã được đệm sẵn và phát khớp từng nhịp thoại."
                        : "Chào mừng bạn đến với bài thuyết trình hôm nay — toàn bộ lời thoại đang được lồng tiếng đồng bộ."}
                    </p>
                    {previewSubMode === "bilingual" && (
                      <p className="mt-1 text-xs text-neutral-300">
                        {previewTimeLabel.startsWith("12:")
                          ? "After seeking to 12:30, the new segment is buffered and playing in exact lip-sync."
                          : "Welcome to today's keynote — every spoken line is dubbed in synchronized real time."}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Quiet bottom timeline indicator */}
            <div className="relative z-10 flex items-center justify-between border-t border-white/10 bg-black/45 px-4 py-2 text-[11px] text-white/70">
              <span>
                {previewPhase === "playing"
                  ? `Đang lồng tiếng · Âm gốc tự hạ còn ${Math.round(originalVolumeRatio * 100)}%`
                  : previewPhase === "buffering" || previewPhase === "seek_buffering"
                  ? "Trình phát gốc đang tạm dừng đồng bộ chờ đệm..."
                  : "Chưa bật lồng tiếng"}
              </span>
              <span className="font-mono tabular-nums">
                Phụ đề:{" "}
                {previewSubMode === "translated"
                  ? "Bản dịch"
                  : previewSubMode === "bilingual"
                  ? "Song ngữ"
                  : "Tắt"}
              </span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
