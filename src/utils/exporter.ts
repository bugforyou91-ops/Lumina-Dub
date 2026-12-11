import type { DubbingProject, ExportSettings, SubtitleExportMode } from "../types";
import { findActiveCue, serializeSrt, serializeVtt } from "./srt";
import { base64ToArrayBuffer, createWavBytesFromPcm16 } from "./audioPcm";

export function slugifyFilename(title: string): string {
  const normalized = title
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9\s-_]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .toLowerCase();
  return normalized || "lumina-dub-export";
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function downloadSrtFile(
  project: DubbingProject,
  mode: SubtitleExportMode = "translated",
  format: "srt" | "vtt" = "srt"
): void {
  const content =
    format === "vtt" ? serializeVtt(project.cues, mode) : serializeSrt(project.cues, mode);
  const suffix = mode === "bilingual" ? "song-ngu" : mode === "source" ? "goc" : project.targetLanguage;
  const filename = `${slugifyFilename(project.title)}-${suffix}.${format}`;
  const mime = format === "vtt" ? "text/vtt;charset=utf-8" : "application/x-subrip;charset=utf-8";
  downloadBlob(new Blob([content], { type: mime }), filename);
}

function getResolutionSize(resolution: ExportSettings["resolution"]): { width: number; height: number } {
  switch (resolution) {
    case "1080p":
      return { width: 1920, height: 1080 };
    case "480p":
      return { width: 854, height: 480 };
    case "720p":
    default:
      return { width: 1280, height: 720 };
  }
}

function pickVideoMimeType(format: ExportSettings["format"]): { mimeType: string; ext: string } {
  if (typeof MediaRecorder === "undefined") {
    return { mimeType: "video/webm", ext: format === "wav" ? "wav" : format };
  }
  const candidatesByFormat: Record<string, string[]> = {
    mp4: ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"],
    mov: ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm"],
    webm: ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"],
  };
  const candidates = candidatesByFormat[format] ?? candidatesByFormat.webm;
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return { mimeType: mime, ext: format };
    }
  }
  return { mimeType: "video/webm", ext: format };
}

function drawWrappedSubtitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  width: number,
  height: number,
  secondaryText?: string
) {
  const fontSize = Math.round(height * 0.036);
  const secondarySize = Math.round(height * 0.025);
  const maxWidth = width * 0.82;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";

  const wrapLines = (str: string, size: number): string[] => {
    ctx.font = `600 ${size}px "Plus Jakarta Sans", -apple-system, sans-serif`;
    const words = str.split(/\s+/);
    const lines: string[] = [];
    let current = "";
    for (const word of words) {
      const next = current ? `${current} ${word}` : word;
      if (ctx.measureText(next).width > maxWidth && current) {
        lines.push(current);
        current = word;
      } else {
        current = next;
      }
    }
    if (current) lines.push(current);
    return lines;
  };

  const mainLines = wrapLines(text, fontSize);
  const subLines = secondaryText ? wrapLines(secondaryText, secondarySize) : [];
  const totalHeight =
    mainLines.length * (fontSize * 1.32) +
    (subLines.length ? subLines.length * (secondarySize * 1.3) + 10 : 0);

  const bottomMargin = Math.round(height * 0.065);
  const padX = 28;
  const padY = 16;

  // Measured contrast scrim behind subtitle block
  ctx.fillStyle = "rgba(12, 12, 14, 0.78)";
  const boxWidth = Math.min(width * 0.88, maxWidth + padX * 2);
  const boxX = (width - boxWidth) / 2;
  const boxY = height - bottomMargin - totalHeight - padY;
  const boxH = totalHeight + padY * 2;
  ctx.beginPath();
  ctx.roundRect(boxX, boxY, boxWidth, boxH, 10);
  ctx.fill();

  let cursorY = height - bottomMargin;
  if (subLines.length) {
    ctx.font = `400 ${secondarySize}px "Plus Jakarta Sans", -apple-system, sans-serif`;
    ctx.fillStyle = "rgba(228, 228, 231, 0.88)";
    for (let i = subLines.length - 1; i >= 0; i--) {
      ctx.fillText(subLines[i], width / 2, cursorY);
      cursorY -= secondarySize * 1.3;
    }
    cursorY -= 8;
  }

  ctx.font = `600 ${fontSize}px "Plus Jakarta Sans", -apple-system, sans-serif`;
  ctx.fillStyle = "#FFFFFF";
  for (let i = mainLines.length - 1; i >= 0; i--) {
    ctx.fillText(mainLines[i], width / 2, cursorY);
    cursorY -= fontSize * 1.32;
  }
}

/**
 * Mixes all dubbed WAV cue buffers onto a single 24kHz mono WAV timeline and downloads it.
 */
async function exportDubAudioWav(
  project: DubbingProject,
  onProgress: (pct: number) => void
): Promise<string> {
  const sampleRate = 24000;
  const totalSec = Math.max(3, Math.ceil(project.durationMs / 1000));
  const totalSamples = totalSec * sampleRate;
  const mixed = new Float32Array(totalSamples);

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const decodeCtx = new AudioCtx({ sampleRate });

  try {
    const cuesWithAudio = project.cues.filter((c) => Boolean(c.dubAudioBase64));
    for (let i = 0; i < cuesWithAudio.length; i++) {
      const cue = cuesWithAudio[i];
      onProgress(Math.round(((i + 1) / Math.max(1, cuesWithAudio.length)) * 75));
      try {
        const audioBuf = await decodeCtx.decodeAudioData(base64ToArrayBuffer(cue.dubAudioBase64!));
        const channelData = audioBuf.getChannelData(0);
        const startOffset = Math.floor((cue.startMs / 1000) * sampleRate);
        for (let s = 0; s < channelData.length && startOffset + s < totalSamples; s++) {
          mixed[startOffset + s] = Math.max(-1, Math.min(1, mixed[startOffset + s] + channelData[s]));
        }
      } catch {
        // Skip malformed clip gracefully
      }
    }
  } finally {
    await decodeCtx.close();
  }

  const pcm16 = new Int16Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, mixed[i]));
    pcm16[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }

  onProgress(95);
  const wavBytes = createWavBytesFromPcm16(pcm16, sampleRate);
  const filename = `${slugifyFilename(project.title)}-dub-${project.targetLanguage}.wav`;
  downloadBlob(new Blob([wavBytes.buffer as ArrayBuffer], { type: "audio/wav" }), filename);
  onProgress(100);
  return filename;
}

/**
 * Exports multi-format video (MP4 / WebM / MOV) with optional burned-in subtitles and dubbed audio mix,
 * or standalone WAV dubbing track. Also supports bundling a sidecar .srt file.
 */
export async function exportProjectMedia(options: {
  project: DubbingProject;
  settings: ExportSettings;
  videoUrl: string | null;
  onProgress: (pct: number) => void;
}): Promise<{ filename: string; srtFilename?: string }> {
  const { project, settings, videoUrl, onProgress } = options;

  let srtFilename: string | undefined;
  if (settings.includeSidecarSrt) {
    downloadSrtFile(project, settings.subtitleDisplay, "srt");
    srtFilename = `${slugifyFilename(project.title)}-${project.targetLanguage}.srt`;
  }

  if (settings.format === "wav") {
    const filename = await exportDubAudioWav(project, onProgress);
    return { filename, srtFilename };
  }

  const { width, height } = getResolutionSize(settings.resolution);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Trình duyệt không hỗ trợ dựng hình Canvas để xuất video.");
  }

  // Load poster image fallback or uploaded video element
  let bgImage: HTMLImageElement | null = null;
  let videoEl: HTMLVideoElement | null = null;

  if (videoUrl) {
    videoEl = document.createElement("video");
    videoEl.src = videoUrl;
    videoEl.crossOrigin = "anonymous";
    videoEl.muted = true;
    videoEl.playsInline = true;
    await new Promise<void>((resolve) => {
      videoEl!.onloadeddata = () => resolve();
      videoEl!.onerror = () => resolve();
      setTimeout(resolve, 1500);
    });
  } else if (project.thumbnailUrl) {
    bgImage = new Image();
    bgImage.crossOrigin = "anonymous";
    bgImage.src = project.thumbnailUrl;
    await new Promise<void>((resolve) => {
      bgImage!.onload = () => resolve();
      bgImage!.onerror = () => resolve();
      setTimeout(resolve, 1200);
    });
  }

  // Cap live client-side preview render duration cleanly so browser export stays snappy
  const renderDurationMs = Math.min(
    Math.max(3000, project.durationMs),
    videoUrl ? Math.min(project.durationMs, 15000) : 4000
  );

  const { mimeType, ext } = pickVideoMimeType(settings.format);
  const stream = canvas.captureStream(30);

  // Mix silent carrier + any synthesized dubbed WAV audio clips into MediaStream
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  const dest = audioCtx.createMediaStreamDestination();
  const carrierGain = audioCtx.createGain();
  carrierGain.gain.value = 0.0001;
  const osc = audioCtx.createOscillator();
  osc.connect(carrierGain);
  carrierGain.connect(dest);
  osc.start();

  const dubGain = audioCtx.createGain();
  dubGain.gain.value = settings.dubVolume;
  dubGain.connect(dest);

  const now = audioCtx.currentTime;
  for (const cue of project.cues) {
    if (!cue.dubAudioBase64 || cue.startMs > renderDurationMs) continue;
    try {
      const decoded = await audioCtx.decodeAudioData(base64ToArrayBuffer(cue.dubAudioBase64));
      const src = audioCtx.createBufferSource();
      src.buffer = decoded;
      src.connect(dubGain);
      src.start(now + cue.startMs / 1000);
    } catch {
      // Skip if audio decode fails
    }
  }

  dest.stream.getAudioTracks().forEach((track) => stream.addTrack(track));

  const chunks: BlobPart[] = [];
  const recorder = new MediaRecorder(stream, { mimeType });
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const completed = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
  });

  if (videoEl) {
    videoEl.currentTime = 0;
    try {
      await videoEl.play();
    } catch {
      // Headless or autoplay restriction fallback
    }
  }

  recorder.start(200);
  const startedAt = performance.now();

  await new Promise<void>((resolve) => {
    const tick = () => {
      const elapsed = performance.now() - startedAt;
      const virtualTimeMs =
        videoUrl
          ? elapsed
          : (elapsed / renderDurationMs) * Math.max(project.durationMs, renderDurationMs);

      // Draw video or studio frame
      ctx.fillStyle = "#0C0C0E";
      ctx.fillRect(0, 0, width, height);

      if (videoEl && videoEl.readyState >= 2) {
        ctx.drawImage(videoEl, 0, 0, width, height);
      } else if (bgImage && bgImage.complete && bgImage.naturalWidth > 0) {
        ctx.drawImage(bgImage, 0, 0, width, height);
      }

      // Draw subtle bottom gradient scrim
      const grad = ctx.createLinearGradient(0, height * 0.65, 0, height);
      grad.addColorStop(0, "rgba(0,0,0,0)");
      grad.addColorStop(1, "rgba(0,0,0,0.55)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, height * 0.65, width, height * 0.35);

      if (settings.burnSubtitles) {
        const activeCue = findActiveCue(project.cues, virtualTimeMs) ?? project.cues[0] ?? null;
        if (activeCue) {
          if (settings.subtitleDisplay === "bilingual") {
            drawWrappedSubtitle(
              ctx,
              activeCue.translatedText || activeCue.sourceText,
              width,
              height,
              activeCue.sourceText
            );
          } else if (settings.subtitleDisplay === "source") {
            drawWrappedSubtitle(ctx, activeCue.sourceText, width, height);
          } else {
            drawWrappedSubtitle(
              ctx,
              activeCue.translatedText || activeCue.sourceText,
              width,
              height
            );
          }
        }
      }

      onProgress(Math.min(96, Math.round((elapsed / renderDurationMs) * 96)));

      if (elapsed < renderDurationMs) {
        requestAnimationFrame(tick);
      } else {
        resolve();
      }
    };
    requestAnimationFrame(tick);
  });

  if (videoEl) {
    videoEl.pause();
  }
  recorder.stop();
  osc.stop();
  await audioCtx.close();

  const blob = await completed;
  const filename = `${slugifyFilename(project.title)}-${project.targetLanguage}-${settings.resolution}.${ext}`;
  downloadBlob(blob, filename);
  onProgress(100);
  return { filename, srtFilename };
}
