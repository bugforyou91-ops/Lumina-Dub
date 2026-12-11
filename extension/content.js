/**
 * Lumina Dub Sync — Universal Video Player Content Controller
 * Works across YouTube and all HTML5 <video> sources:
 * 1. Injects an isolated Shadow DOM minimalist macOS corner control + optional subtitle overlay + frosted loading scrim.
 * 2. Detects timed captions (YouTube playerResponse JSON3 or HTML5 textTracks / <track>) for zero-delay Rolling Pre-Buffer Sync.
 * 3. Pauses the host <video> briefly (3-5s) to pre-buffer on initial start AND when seeking to an uncached timestamp; resumes 100% synced.
 * 4. Automatically ducks original video volume when AI dubbing speaks, matches playbackRate, and pre-buffers upcoming segments ahead.
 * 5. Automatically falls back to real-time tab audio capture (chrome.tabCapture + Offscreen WS) for livestreams or uncaptioned videos.
 */
(function () {
  if (window.__luminaDubContentLoaded) return;
  window.__luminaDubContentLoaded = true;

  const LANGUAGES = [
    { code: "vi", label: "Tiếng Việt" },
    { code: "en", label: "English" },
    { code: "ja", label: "日本語" },
    { code: "ko", label: "한국어" },
    { code: "zh", label: "中文" },
    { code: "fr", label: "Français" },
    { code: "de", label: "Deutsch" },
    { code: "es", label: "Español" },
    { code: "th", label: "ไทย" },
  ];

  const VOICES = [
    { id: "Kore", label: "Kore · Nữ (Tự nhiên)" },
    { id: "Aoede", label: "Aoede · Nữ (Ấm áp)" },
    { id: "Leda", label: "Leda · Nữ (Sáng rõ)" },
    { id: "Zephyr", label: "Zephyr · Nữ (Mềm mại)" },
    { id: "Puck", label: "Puck · Nam (Năng động)" },
    { id: "Charon", label: "Charon · Nam (Trầm ấm)" },
    { id: "Fenrir", label: "Fenrir · Nam (Mạnh mẽ)" },
    { id: "Orus", label: "Orus · Nam (Đĩnh đạc)" },
  ];

  const state = {
    video: null,
    hostContainer: null,
    shadowHost: null,
    shadow: null,
    mode: "idle", // "idle" | "rolling_sync" | "live_fallback"
    status: "idle", // "idle" | "buffering" | "playing" | "paused" | "error"
    settings: {
      serverUrl: "",
      targetLanguage: "vi",
      voiceName: "Kore",
      dubbingStyle: "Tự nhiên, mạch lạc, giàu cảm xúc, phù hợp lồng tiếng video",
      chunkDurationSec: 18,
      originalVolumeRatio: 0.2,
      dubVolume: 1.0,
      subtitleMode: "translated", // "off" | "translated" | "bilingual"
      glossary: "macOS, Lumina, AI",
    },
    settingsOpen: false,
    captionWindows: new Map(), // chunkIndex -> { index, startMs, endMs, cues }
    dubbedChunks: new Map(), // chunkIndex -> DubbedCue[]
    pendingChunks: new Map(), // chunkIndex -> Promise<void>
    audioCtx: null,
    dubGain: null,
    activeAudioSource: null,
    playingCueKey: null,
    spokenCueKeys: new Set(),
    savedOriginalVolume: null,
    isDucking: false,
    rafId: null,
    sessionEpoch: 0,
    internalPauseLock: false,
    seekDebounceTimer: null,
    lastKnownUrl: location.href,
    liveSubtitleSource: "",
    liveSubtitleTranslated: "",
    noticeTimer: null,
    idleFadeTimer: null,
  };

  function formatMmSs(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function sendRuntime(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
          } else {
            resolve(resp || { ok: false });
          }
        });
      } catch (err) {
        resolve({ ok: false, error: err instanceof Error ? err.message : "Extension error" });
      }
    });
  }

  // --- Caption Parsers (mirrors src/utils/extensionSync.ts) ---

  function mergeShortFragments(cues) {
    if (!cues.length) return [];
    const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
    const merged = [];
    for (const cue of sorted) {
      const prev = merged[merged.length - 1];
      if (!prev) {
        merged.push({ ...cue });
        continue;
      }
      const gapMs = cue.startMs - prev.endMs;
      const combinedDur = cue.endMs - prev.startMs;
      const prevEndsSentence = /[.!?。！？]$/.test(prev.text);
      const combinedWords = `${prev.text} ${cue.text}`.split(/\s+/).length;
      if (!prevEndsSentence && gapMs <= 900 && combinedDur <= 6500 && combinedWords <= 24) {
        prev.text = `${prev.text} ${cue.text}`.replace(/\s+/g, " ").trim();
        prev.endMs = Math.max(prev.endMs, cue.endMs);
      } else {
        const safeStart = Math.max(cue.startMs, prev.endMs);
        merged.push({
          startMs: safeStart,
          endMs: Math.max(safeStart + 700, cue.endMs),
          text: cue.text,
        });
      }
    }
    return merged;
  }

  function parseJson3(payload) {
    const events = Array.isArray(payload && payload.events) ? payload.events : [];
    const raw = [];
    for (const ev of events) {
      if (typeof ev.tStartMs !== "number" || !Array.isArray(ev.segs)) continue;
      const text = ev.segs
        .map((s) => s.utf8 || "")
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      if (!text || text === "\n") continue;
      const startMs = Math.max(0, Math.round(ev.tStartMs));
      const durMs = Math.max(700, Math.round(ev.dDurationMs || 2500));
      raw.push({ startMs, endMs: startMs + durMs, text });
    }
    return mergeShortFragments(raw);
  }

  function parseWebVtt(vttText) {
    const lines = String(vttText || "")
      .replace(/\r\n/g, "\n")
      .split("\n");
    const cues = [];
    const parseTs = (ts) => {
      const clean = ts.trim().replace(",", ".");
      const parts = clean.split(":");
      if (parts.length < 2 || parts.length > 3) return null;
      const nums = parts.map(Number);
      if (nums.some((n) => Number.isNaN(n))) return null;
      return parts.length === 3
        ? Math.round((nums[0] * 3600 + nums[1] * 60 + nums[2]) * 1000)
        : Math.round((nums[0] * 60 + nums[1]) * 1000);
    };
    let i = 0;
    while (i < lines.length) {
      const line = lines[i].trim();
      if (line.includes("-->")) {
        const [left, rightRaw] = line.split("-->");
        const right = rightRaw.trim().split(/\s+/)[0];
        const startMs = parseTs(left);
        const endMs = parseTs(right);
        i += 1;
        const textLines = [];
        while (i < lines.length && lines[i].trim() !== "") {
          textLines.push(lines[i].replace(/<[^>]+>/g, "").trim());
          i += 1;
        }
        const text = textLines.join(" ").replace(/\s+/g, " ").trim();
        if (startMs !== null && endMs !== null && text) {
          cues.push({
            startMs: Math.max(0, startMs),
            endMs: Math.max(startMs + 600, endMs),
            text,
          });
        }
      } else {
        i += 1;
      }
    }
    return mergeShortFragments(cues);
  }

  function buildWindows(cues, chunkDurationSec) {
    const chunkMs = Math.max(10, Math.min(30, Number(chunkDurationSec) || 18)) * 1000;
    const map = new Map();
    for (const cue of cues) {
      const idx = Math.floor(cue.startMs / chunkMs);
      let win = map.get(idx);
      if (!win) {
        win = { index: idx, startMs: idx * chunkMs, endMs: (idx + 1) * chunkMs, cues: [] };
        map.set(idx, win);
      }
      win.cues.push(cue);
    }
    return map;
  }

  // --- YouTube Bridge Request ---

  function requestYouTubePlayerInfo() {
    return new Promise((resolve) => {
      if (!/(^|\.)youtube\.com$/i.test(location.hostname)) {
        resolve({ found: false, isLive: false, captionTracks: [] });
        return;
      }
      const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          window.removeEventListener("message", onMsg);
          resolve({ found: false, isLive: false, captionTracks: [] });
        }
      }, 900);

      function onMsg(event) {
        if (event.source !== window) return;
        const data = event.data;
        if (
          data &&
          data.source === "LUMINA_DUB_YT_BRIDGE" &&
          data.type === "YT_INFO_RESPONSE" &&
          data.requestId === requestId
        ) {
          settled = true;
          clearTimeout(timer);
          window.removeEventListener("message", onMsg);
          resolve(data.payload || { found: false, isLive: false, captionTracks: [] });
        }
      }

      window.addEventListener("message", onMsg);
      window.postMessage(
        { source: "LUMINA_DUB_CONTENT", type: "REQUEST_YT_INFO", requestId },
        "*"
      );
    });
  }

  function pickBestCaptionTrack(tracks, targetLang) {
    if (!Array.isArray(tracks) || tracks.length === 0) return null;
    const normTarget = String(targetLang || "vi").toLowerCase().slice(0, 2);
    // Prefer manual non-ASR track first, prioritizing source language tracks (often English or original)
    const nonAsr = tracks.filter((t) => t.kind !== "asr");
    const nonTargetNonAsr = nonAsr.filter(
      (t) => !String(t.languageCode || "").toLowerCase().startsWith(normTarget)
    );
    if (nonTargetNonAsr.length > 0) return nonTargetNonAsr[0];
    if (nonAsr.length > 0) return nonAsr[0];
    const nonTargetAsr = tracks.filter(
      (t) => !String(t.languageCode || "").toLowerCase().startsWith(normTarget)
    );
    return nonTargetAsr[0] || tracks[0];
  }

  async function discoverCaptions(video) {
    // 1. Detect livestream right away
    if (video && (!Number.isFinite(video.duration) || video.duration === Infinity)) {
      return { isLive: true, cues: [] };
    }

    // 2. YouTube deep caption extraction
    const ytInfo = await requestYouTubePlayerInfo();
    if (ytInfo.isLive) {
      return { isLive: true, cues: [] };
    }

    if (ytInfo.captionTracks && ytInfo.captionTracks.length > 0) {
      const chosen = pickBestCaptionTrack(ytInfo.captionTracks, state.settings.targetLanguage);
      if (chosen && chosen.baseUrl) {
        const sep = chosen.baseUrl.includes("?") ? "&" : "?";
        const jsonUrl = `${chosen.baseUrl}${sep}fmt=json3`;
        const resp = await sendRuntime({ type: "FETCH_CAPTION_URL", url: jsonUrl });
        if (resp.ok && resp.text) {
          try {
            const parsed = JSON.parse(resp.text);
            const cues = parseJson3(parsed);
            if (cues.length > 0) {
              return { isLive: false, cues };
            }
          } catch {
            // Fall through to HTML5 textTracks
          }
        }
      }
    }

    // 3. Universal HTML5 <track> / video.textTracks discovery (Coursera, Udemy, Vimeo, TED, web players)
    if (video) {
      const trackEls = Array.from(video.querySelectorAll("track[src]")).filter((tr) => {
        const kind = (tr.getAttribute("kind") || "subtitles").toLowerCase();
        return kind === "subtitles" || kind === "captions" || kind === "";
      });
      for (const tr of trackEls) {
        const src = tr.src || tr.getAttribute("src");
        if (!src) continue;
        const absUrl = new URL(src, location.href).toString();
        const resp = await sendRuntime({ type: "FETCH_CAPTION_URL", url: absUrl });
        if (resp.ok && resp.text) {
          const cues = parseWebVtt(resp.text);
          if (cues.length > 0) return { isLive: false, cues };
        }
      }

      if (video.textTracks && video.textTracks.length > 0) {
        for (let i = 0; i < video.textTracks.length; i++) {
          const tt = video.textTracks[i];
          if (tt.kind !== "subtitles" && tt.kind !== "captions") continue;
          const prevMode = tt.mode;
          if (tt.mode === "disabled") tt.mode = "hidden";
          if (tt.cues && tt.cues.length > 0) {
            const extracted = [];
            for (let c = 0; c < tt.cues.length; c++) {
              const cue = tt.cues[c];
              const text = String(cue.text || "")
                .replace(/<[^>]+>/g, "")
                .replace(/\s+/g, " ")
                .trim();
              if (text) {
                extracted.push({
                  startMs: Math.max(0, Math.round(cue.startTime * 1000)),
                  endMs: Math.max(Math.round(cue.startTime * 1000) + 600, Math.round(cue.endTime * 1000)),
                  text,
                });
              }
            }
            if (prevMode === "disabled") tt.mode = "disabled";
            const merged = mergeShortFragments(extracted);
            if (merged.length > 0) return { isLive: false, cues: merged };
          }
        }
      }
    }

    return { isLive: false, cues: [] };
  }

  // --- Audio Decoding & Synchronized Playback ---

  async function ensureAudioCtx() {
    if (!state.audioCtx) {
      state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      state.dubGain = state.audioCtx.createGain();
      state.dubGain.gain.value = state.settings.dubVolume;
      state.dubGain.connect(state.audioCtx.destination);
    }
    if (state.audioCtx.state === "suspended") {
      await state.audioCtx.resume();
    }
  }

  function base64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes.buffer;
  }

  function stopCurrentDubVoice() {
    if (state.activeAudioSource) {
      try {
        state.activeAudioSource.onended = null;
        state.activeAudioSource.stop();
      } catch {
        // Ignore already stopped
      }
      state.activeAudioSource = null;
    }
    state.playingCueKey = null;
    restoreOriginalVolume();
  }

  function duckOriginalVolume() {
    if (!state.video) return;
    if (state.savedOriginalVolume === null) {
      state.savedOriginalVolume = state.video.volume;
    }
    const targetVol = Math.max(
      0,
      Math.min(1, state.savedOriginalVolume * state.settings.originalVolumeRatio)
    );
    state.video.volume = targetVol;
    state.isDucking = true;
  }

  function restoreOriginalVolume() {
    if (!state.video || !state.isDucking) return;
    if (state.savedOriginalVolume !== null) {
      state.video.volume = state.savedOriginalVolume;
    }
    state.isDucking = false;
  }

  async function fetchAndDecodeChunk(chunkIndex, epoch) {
    if (state.dubbedChunks.has(chunkIndex)) return true;
    if (state.pendingChunks.has(chunkIndex)) {
      return state.pendingChunks.get(chunkIndex);
    }

    const win = state.captionWindows.get(chunkIndex);
    if (!win || win.cues.length === 0) {
      state.dubbedChunks.set(chunkIndex, []);
      return true;
    }

    const job = (async () => {
      const resp = await sendRuntime({
        type: "DUB_CHUNK",
        payload: {
          cues: win.cues,
          targetLanguage: state.settings.targetLanguage,
          voiceName: state.settings.voiceName,
          dubbingStyle: state.settings.dubbingStyle,
          glossary: state.settings.glossary,
        },
      });

      if (epoch !== state.sessionEpoch || resp.aborted) {
        return false;
      }

      if (!resp.ok) {
        throw new Error(resp.error || "Không thể tạo lồng tiếng cho phân đoạn này.");
      }

      await ensureAudioCtx();
      const decoded = [];
      for (let i = 0; i < (resp.cues || []).length; i++) {
        const item = resp.cues[i];
        let audioBuffer = null;
        if (item.dubAudioBase64) {
          try {
            audioBuffer = await state.audioCtx.decodeAudioData(
              base64ToArrayBuffer(item.dubAudioBase64)
            );
          } catch {
            audioBuffer = null;
          }
        }
        decoded.push({
          key: `${chunkIndex}-${i}-${item.startMs}`,
          startMs: item.startMs,
          endMs: item.endMs,
          sourceText: item.sourceText || "",
          translatedText: item.translatedText || "",
          audioBuffer,
        });
      }

      if (epoch === state.sessionEpoch) {
        state.dubbedChunks.set(chunkIndex, decoded);
      }
      return true;
    })();

    state.pendingChunks.set(chunkIndex, job);
    try {
      return await job;
    } finally {
      state.pendingChunks.delete(chunkIndex);
    }
  }

  function prebufferAhead(currentChunkIndex, epoch) {
    // Keep 2 chunks ahead (~36-40s) pre-processed continuously in the background
    for (let offset = 1; offset <= 2; offset++) {
      const nextIdx = currentChunkIndex + offset;
      if (
        state.captionWindows.has(nextIdx) &&
        !state.dubbedChunks.has(nextIdx) &&
        !state.pendingChunks.has(nextIdx)
      ) {
        fetchAndDecodeChunk(nextIdx, epoch).catch(() => {
          // Non-fatal background prebuffer error; will retry when playhead approaches
        });
      }
    }
  }

  function findActiveCue(nowMs) {
    const chunkMs = state.settings.chunkDurationSec * 1000;
    const idx = Math.floor(nowMs / chunkMs);
    for (let c = Math.max(0, idx - 1); c <= idx; c++) {
      const cues = state.dubbedChunks.get(c);
      if (!cues) continue;
      for (const cue of cues) {
        if (nowMs >= cue.startMs - 80 && nowMs <= cue.endMs + 250) {
          return cue;
        }
      }
    }
    return null;
  }

  function playCueAudio(cue, videoPlaybackRate, offsetSec = 0) {
    if (!cue.audioBuffer || !state.audioCtx || !state.dubGain) return;
    stopCurrentDubVoice();

    const safeOffset = Math.max(0, Math.min(cue.audioBuffer.duration - 0.05, offsetSec));
    const src = state.audioCtx.createBufferSource();
    src.buffer = cue.audioBuffer;
    src.playbackRate.value = Math.max(0.5, Math.min(2.0, videoPlaybackRate || 1));
    src.connect(state.dubGain);

    state.activeAudioSource = src;
    state.playingCueKey = cue.key;
    state.spokenCueKeys.add(cue.key);
    duckOriginalVolume();

    src.onended = () => {
      if (state.activeAudioSource === src) {
        state.activeAudioSource = null;
        state.playingCueKey = null;
        restoreOriginalVolume();
      }
    };

    try {
      src.start(0, safeOffset);
    } catch {
      restoreOriginalVolume();
    }
  }

  async function pauseAndBufferAt(targetMs, isSeek) {
    if (!state.video || state.mode !== "rolling_sync") return;
    const epoch = state.sessionEpoch;
    const chunkMs = state.settings.chunkDurationSec * 1000;
    const chunkIndex = Math.max(0, Math.floor(targetMs / chunkMs));

    if (!state.captionWindows.has(chunkIndex) || state.dubbedChunks.has(chunkIndex)) {
      state.status = state.video.paused ? "paused" : "playing";
      renderOverlayUI();
      prebufferAhead(chunkIndex, epoch);
      return;
    }

    const startLabel = formatMmSs(chunkIndex * chunkMs);
    const endLabel = formatMmSs((chunkIndex + 1) * chunkMs);

    stopCurrentDubVoice();
    state.status = "buffering";
    state.internalPauseLock = true;
    try {
      state.video.pause();
    } catch {}
    renderOverlayUI(
      isSeek
        ? `Đang đệm lại đoạn ${startLabel} – ${endLabel}...`
        : `Đang chuẩn bị lồng tiếng đoạn ${startLabel} – ${endLabel}...`
    );

    try {
      const ok = await fetchAndDecodeChunk(chunkIndex, epoch);
      if (epoch !== state.sessionEpoch || !ok) return;

      state.status = "playing";
      renderOverlayUI();
      state.internalPauseLock = false;
      try {
        await state.video.play();
      } catch {
        // User may need to tap play if browser blocked autoplay
      }
      prebufferAhead(chunkIndex, epoch);
    } catch (err) {
      if (epoch !== state.sessionEpoch) return;
      state.internalPauseLock = false;
      state.status = "error";
      const msg = err instanceof Error ? err.message : "Lỗi đệm lồng tiếng.";
      renderOverlayUI(msg);
      showNotice(msg, "error");
    }
  }

  function startSyncLoop() {
    if (state.rafId !== null) cancelAnimationFrame(state.rafId);

    const tick = () => {
      if (state.mode !== "rolling_sync" || !state.video) {
        state.rafId = null;
        return;
      }

      const nowMs = Math.round(state.video.currentTime * 1000);
      const chunkMs = state.settings.chunkDurationSec * 1000;
      const chunkIndex = Math.max(0, Math.floor(nowMs / chunkMs));

      if (state.status === "playing" && !state.video.paused) {
        // If we entered a chunk that has captions but isn't ready yet, pause briefly & buffer!
        if (state.captionWindows.has(chunkIndex) && !state.dubbedChunks.has(chunkIndex)) {
          pauseAndBufferAt(nowMs, false);
        } else {
          prebufferAhead(chunkIndex, state.sessionEpoch);
          const cue = findActiveCue(nowMs);
          renderSubtitle(
            cue ? cue.translatedText : "",
            cue ? cue.sourceText : ""
          );

          if (cue && cue.audioBuffer && !state.spokenCueKeys.has(cue.key)) {
            const offsetSec = Math.max(0, (nowMs - cue.startMs) / 1000);
            if (offsetSec < Math.max(1.2, cue.audioBuffer.duration * 0.7)) {
              playCueAudio(cue, state.video.playbackRate, offsetSec);
            } else {
              state.spokenCueKeys.add(cue.key);
            }
          }
        }
      } else if (state.status === "paused") {
        const cue = findActiveCue(nowMs);
        renderSubtitle(
          cue ? cue.translatedText : "",
          cue ? cue.sourceText : ""
        );
      }

      state.rafId = requestAnimationFrame(tick);
    };

    state.rafId = requestAnimationFrame(tick);
  }

  // --- Lifecycle Actions ---

  async function startDubbingSession() {
    if (!state.video) return;
    await stopDubbingSession(true);

    state.sessionEpoch += 1;
    const epoch = state.sessionEpoch;

    // Refresh latest settings from background
    const settingsResp = await sendRuntime({ type: "GET_SETTINGS" });
    if (settingsResp.ok && settingsResp.settings) {
      state.settings = { ...state.settings, ...settingsResp.settings };
    }

    if (!state.settings.serverUrl) {
      showNotice("Chưa có địa chỉ máy chủ Lumina Dub. Hãy kiểm tra trong biểu tượng Extension.", "error");
      return;
    }

    state.status = "buffering";
    state.mode = "rolling_sync";
    state.internalPauseLock = true;
    try {
      state.video.pause();
    } catch {}
    renderOverlayUI("Đang kiểm tra phụ đề gốc của video...");

    const discovered = await discoverCaptions(state.video);
    if (epoch !== state.sessionEpoch) return;

    // Automatic Live Tab-Audio Fallback for livestreams or uncaptioned videos
    if (discovered.isLive || discovered.cues.length === 0) {
      state.internalPauseLock = false;
      await startLiveFallback(
        discovered.isLive
          ? "Phát hiện Livestream · Đang chuyển sang dịch trực tiếp âm thanh tab"
          : "Video không có phụ đề gốc · Đang chuyển sang dịch trực tiếp âm thanh tab"
      );
      return;
    }

    // Rolling Sync Mode!
    state.captionWindows = buildWindows(discovered.cues, state.settings.chunkDurationSec);
    state.dubbedChunks.clear();
    state.pendingChunks.clear();
    state.spokenCueKeys.clear();
    state.savedOriginalVolume = state.video.volume;

    await ensureAudioCtx();
    startSyncLoop();
    await pauseAndBufferAt(Math.round(state.video.currentTime * 1000), false);
  }

  async function startLiveFallback(reasonText) {
    state.mode = "live_fallback";
    state.status = "buffering";
    state.liveSubtitleSource = "";
    state.liveSubtitleTranslated = "";
    renderOverlayUI(reasonText || "Đang kết nối dịch trực tiếp âm thanh tab...");

    const resp = await sendRuntime({ type: "START_LIVE_FALLBACK" });
    if (!resp.ok) {
      state.mode = "idle";
      state.status = "error";
      renderOverlayUI();
      showNotice(resp.error || "Không khởi động được dịch trực tiếp âm thanh tab.", "error", 6500);
      return;
    }

    state.status = "playing";
    renderOverlayUI();
    showNotice("Đã bật dịch trực tiếp âm thanh tab (không phát đúp màn hình).", "info", 3800);
    if (state.video && state.video.paused) {
      state.video.play().catch(() => {});
    }
  }

  async function stopDubbingSession(silent = false) {
    state.sessionEpoch += 1;
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    if (state.seekDebounceTimer) {
      clearTimeout(state.seekDebounceTimer);
      state.seekDebounceTimer = null;
    }

    stopCurrentDubVoice();
    state.internalPauseLock = false;
    state.spokenCueKeys.clear();
    state.dubbedChunks.clear();
    state.pendingChunks.clear();
    state.captionWindows.clear();
    state.liveSubtitleSource = "";
    state.liveSubtitleTranslated = "";

    const prevMode = state.mode;
    state.mode = "idle";
    state.status = "idle";

    sendRuntime({ type: "ABORT_TAB_CHUNKS" }).catch(() => {});
    if (prevMode === "live_fallback") {
      await sendRuntime({ type: "STOP_LIVE_FALLBACK" });
    }

    restoreOriginalVolume();
    state.savedOriginalVolume = null;
    renderSubtitle("", "");
    renderOverlayUI();
    if (!silent && prevMode !== "idle") {
      showNotice("Đã tắt lồng tiếng Lumina Dub.", "info", 2200);
    }
  }

  // --- Video Event Binding ---

  const videoHandlers = {
    onPlay: () => {
      if (state.mode !== "rolling_sync") return;
      if (state.status === "buffering" && state.internalPauseLock) {
        try {
          state.video.pause();
        } catch {}
        return;
      }
      state.status = "playing";
      renderOverlayUI();
    },
    onPause: () => {
      if (state.mode !== "rolling_sync") return;
      if (state.internalPauseLock) return;
      stopCurrentDubVoice();
      state.status = "paused";
      renderOverlayUI();
    },
    onSeeking: () => {
      if (state.mode !== "rolling_sync") return;
      stopCurrentDubVoice();
      state.spokenCueKeys.clear();
    },
    onSeeked: () => {
      if (state.mode !== "rolling_sync" || !state.video) return;
      if (state.seekDebounceTimer) clearTimeout(state.seekDebounceTimer);
      state.seekDebounceTimer = setTimeout(() => {
        if (state.mode !== "rolling_sync" || !state.video) return;
        const targetMs = Math.round(state.video.currentTime * 1000);
        const chunkMs = state.settings.chunkDurationSec * 1000;
        const targetIdx = Math.max(0, Math.floor(targetMs / chunkMs));

        if (state.captionWindows.has(targetIdx) && !state.dubbedChunks.has(targetIdx)) {
          // Cancel stale chunks and pause briefly (3-5s) to pre-buffer the new seek segment
          sendRuntime({ type: "ABORT_TAB_CHUNKS" }).catch(() => {});
          state.pendingChunks.clear();
          pauseAndBufferAt(targetMs, true);
        } else {
          // Already cached -> instant 0s synced playback!
          prebufferAhead(targetIdx, state.sessionEpoch);
        }
      }, 180);
    },
    onRateChange: () => {
      if (state.activeAudioSource && state.video) {
        state.activeAudioSource.playbackRate.value = Math.max(
          0.5,
          Math.min(2.0, state.video.playbackRate || 1)
        );
      }
    },
    onEnded: () => {
      stopCurrentDubVoice();
    },
  };

  function attachVideo(video) {
    if (state.video === video) return;
    if (state.video) {
      detachVideo();
    }

    state.video = video;
    video.addEventListener("play", videoHandlers.onPlay);
    video.addEventListener("pause", videoHandlers.onPause);
    video.addEventListener("seeking", videoHandlers.onSeeking);
    video.addEventListener("seeked", videoHandlers.onSeeked);
    video.addEventListener("ratechange", videoHandlers.onRateChange);
    video.addEventListener("ended", videoHandlers.onEnded);

    mountShadowOverlay(video);
  }

  function detachVideo() {
    stopDubbingSession(true);
    if (state.video) {
      state.video.removeEventListener("play", videoHandlers.onPlay);
      state.video.removeEventListener("pause", videoHandlers.onPause);
      state.video.removeEventListener("seeking", videoHandlers.onSeeking);
      state.video.removeEventListener("seeked", videoHandlers.onSeeked);
      state.video.removeEventListener("ratechange", videoHandlers.onRateChange);
      state.video.removeEventListener("ended", videoHandlers.onEnded);
      state.video = null;
    }
    if (state.shadowHost && state.shadowHost.parentNode) {
      state.shadowHost.parentNode.removeChild(state.shadowHost);
    }
    state.shadowHost = null;
    state.shadow = null;
    state.hostContainer = null;
  }

  // --- Isolated Shadow DOM Player Overlay UI ---

  function resolvePlayerContainer(video) {
    // Prefer YouTube's #movie_player container so controls stay visible in fullscreen & cinema mode
    const ytPlayer = video.closest("#movie_player, .html5-video-player");
    if (ytPlayer) return ytPlayer;
    const parent = video.parentElement || document.body;
    const style = window.getComputedStyle(parent);
    if (style.position === "static") {
      parent.style.position = "relative";
    }
    return parent;
  }

  function mountShadowOverlay(video) {
    const container = resolvePlayerContainer(video);
    state.hostContainer = container;

    const host = document.createElement("div");
    host.id = "lumina-dub-sync-host";
    host.style.cssText =
      "position:absolute;inset:0;pointer-events:none;z-index:2147483640;overflow:visible;";
    container.appendChild(host);

    const shadow = host.attachShadow({ mode: "open" });
    state.shadowHost = host;
    state.shadow = shadow;

    shadow.innerHTML = `
      <style>
        :host {
          font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif;
          color: #F5F5F7;
          box-sizing: border-box;
        }
        * { box-sizing: border-box; }

        .corner-bar {
          position: absolute;
          top: 14px;
          right: 14px;
          display: flex;
          align-items: center;
          gap: 6px;
          pointer-events: auto;
          opacity: 0.92;
          transition: opacity 180ms cubic-bezier(0.16, 1, 0.3, 1);
          z-index: 5;
        }
        .corner-bar.idle-faded { opacity: 0.42; }
        .corner-bar:hover, .corner-bar.active, .corner-bar.open { opacity: 1; }

        .btn {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          height: 34px;
          padding: 0 12px;
          border-radius: 10px;
          border: 1px solid rgba(255, 255, 255, 0.16);
          background: rgba(20, 20, 22, 0.78);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
          color: #F5F5F7;
          font-size: 12.5px;
          font-weight: 600;
          line-height: 1;
          white-space: nowrap;
          cursor: pointer;
          transition: background 160ms ease, border-color 160ms ease, transform 120ms ease;
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
        }
        .btn:hover { background: rgba(34, 34, 38, 0.92); }
        .btn:active { transform: scale(0.98); }
        .btn-icon {
          padding: 0;
          width: 34px;
          justify-content: center;
        }
        .btn-primary-active {
          background: #0071E3;
          border-color: rgba(255, 255, 255, 0.24);
          color: #FFFFFF;
        }
        .btn-primary-active:hover { background: #0062C4; }
        .btn-sub-active {
          border-color: #4CA6FF;
          color: #7CC0FF;
        }
        .dot-live {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #34D399;
          flex-shrink: 0;
        }

        .popover {
          position: absolute;
          top: 54px;
          right: 14px;
          width: 288px;
          padding: 14px;
          border-radius: 14px;
          border: 1px solid rgba(255, 255, 255, 0.14);
          background: rgba(20, 20, 22, 0.92);
          backdrop-filter: blur(18px);
          -webkit-backdrop-filter: blur(18px);
          color: #F5F5F7;
          pointer-events: auto;
          box-shadow: 0 14px 36px rgba(0, 0, 0, 0.45);
          z-index: 6;
          display: none;
        }
        .popover.open { display: block; }
        .pop-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          margin-bottom: 12px;
          padding-bottom: 10px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        }
        .pop-title {
          font-size: 13px;
          font-weight: 600;
          letter-spacing: -0.01em;
        }
        .pop-mode {
          font-size: 11px;
          color: #A1A1AA;
        }
        .field { margin-bottom: 10px; }
        .field:last-child { margin-bottom: 0; }
        .field-label {
          display: flex;
          justify-content: space-between;
          font-size: 11.5px;
          color: #D4D4D8;
          margin-bottom: 5px;
        }
        .mono {
          font-family: "JetBrains Mono", ui-monospace, Menlo, monospace;
          font-variant-numeric: tabular-nums;
        }
        select {
          width: 100%;
          height: 32px;
          border-radius: 8px;
          border: 1px solid rgba(255, 255, 255, 0.14);
          background: rgba(39, 39, 42, 0.9);
          color: #F5F5F7;
          padding: 0 8px;
          font-size: 12px;
          outline: none;
        }
        input[type="range"] {
          width: 100%;
          accent-color: #0071E3;
          cursor: pointer;
        }
        .seg {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: 4px;
          padding: 3px;
          border-radius: 9px;
          background: rgba(255, 255, 255, 0.08);
        }
        .seg button {
          height: 26px;
          border: none;
          border-radius: 6px;
          background: transparent;
          color: #D4D4D8;
          font-size: 11.5px;
          font-weight: 500;
          cursor: pointer;
        }
        .seg button.active {
          background: #0071E3;
          color: #FFFFFF;
        }

        .loading-scrim {
          position: absolute;
          inset: 0;
          display: none;
          align-items: center;
          justify-content: center;
          background: rgba(12, 12, 14, 0.56);
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
          pointer-events: auto;
          z-index: 4;
        }
        .loading-scrim.visible { display: flex; }
        .loading-card {
          width: min(360px, 86%);
          padding: 18px 20px;
          border-radius: 14px;
          border: 1px solid rgba(255, 255, 255, 0.15);
          background: rgba(20, 20, 22, 0.9);
          text-align: center;
          box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45);
        }
        .spinner {
          width: 24px;
          height: 24px;
          margin: 0 auto 10px;
          border-radius: 50%;
          border: 2.5px solid rgba(255, 255, 255, 0.18);
          border-top-color: #0071E3;
          animation: spin 750ms linear infinite;
        }
        @keyframes spin { to { transform: rotate(360deg); } }
        .loading-title {
          font-size: 13.5px;
          font-weight: 600;
          color: #FFFFFF;
          line-height: 1.4;
        }
        .loading-sub {
          margin-top: 4px;
          font-size: 11.5px;
          color: #A1A1AA;
        }
        .loading-cancel {
          margin-top: 12px;
          height: 28px;
          padding: 0 12px;
          border-radius: 8px;
          border: 1px solid rgba(255, 255, 255, 0.16);
          background: transparent;
          color: #E4E4E7;
          font-size: 11.5px;
          font-weight: 500;
          cursor: pointer;
        }
        .loading-cancel:hover { background: rgba(255, 255, 255, 0.1); }

        .subtitle-wrap {
          position: absolute;
          left: 50%;
          bottom: 58px;
          transform: translateX(-50%);
          max-width: 82%;
          text-align: center;
          pointer-events: none;
          z-index: 3;
          display: none;
        }
        .subtitle-wrap.visible { display: block; }
        .subtitle-box {
          display: inline-block;
          padding: 8px 14px;
          border-radius: 10px;
          background: rgba(14, 14, 16, 0.82);
          backdrop-filter: blur(8px);
          -webkit-backdrop-filter: blur(8px);
          box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
        }
        .sub-translated {
          font-size: 17px;
          font-weight: 600;
          line-height: 1.4;
          color: #FFFFFF;
          text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
        }
        .sub-source {
          margin-top: 3px;
          font-size: 12.5px;
          font-weight: 400;
          line-height: 1.35;
          color: #D4D4D8;
        }

        .notice {
          position: absolute;
          top: 54px;
          left: 50%;
          transform: translateX(-50%);
          max-width: 80%;
          padding: 8px 14px;
          border-radius: 10px;
          border: 1px solid rgba(255, 255, 255, 0.16);
          background: rgba(20, 20, 22, 0.9);
          backdrop-filter: blur(12px);
          color: #F5F5F7;
          font-size: 12px;
          font-weight: 500;
          pointer-events: auto;
          display: none;
          z-index: 7;
          text-align: center;
        }
        .notice.visible { display: block; }
        .notice.error {
          border-color: rgba(239, 68, 68, 0.55);
          background: rgba(127, 29, 29, 0.92);
          color: #FEE2E2;
        }
      </style>

      <div class="corner-bar" id="corner-bar">
        <button type="button" class="btn" id="btn-toggle" title="Bật / Tắt lồng tiếng đồng bộ Lumina Dub">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
            <line x1="4" y1="9" x2="4" y2="15"></line>
            <line x1="8" y1="6" x2="8" y2="18"></line>
            <line x1="12" y1="3" x2="12" y2="21"></line>
            <line x1="16" y1="6" x2="16" y2="18"></line>
            <line x1="20" y1="9" x2="20" y2="15"></line>
          </svg>
          <span id="toggle-label">Lồng tiếng</span>
        </button>

        <button type="button" class="btn btn-icon" id="btn-sub" title="Bật / Tắt phụ đề (Tiếng Việt · Song ngữ · Tắt)" aria-label="Bật tắt phụ đề">
          CC
        </button>

        <button type="button" class="btn btn-icon" id="btn-settings" title="Cài đặt nhanh giọng đọc và âm lượng" aria-label="Cài đặt nhanh">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3"></circle>
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path>
          </svg>
        </button>
      </div>

      <div class="popover" id="popover">
        <div class="pop-head">
          <span class="pop-title">Lumina Dub Sync</span>
          <span class="pop-mode" id="pop-mode">Sẵn sàng</span>
        </div>

        <div class="field">
          <div class="field-label"><span>Ngôn ngữ đích</span></div>
          <select id="sel-lang">${LANGUAGES.map((l) => `<option value="${l.code}">${l.label}</option>`).join("")}</select>
        </div>

        <div class="field">
          <div class="field-label"><span>Giọng đọc lồng tiếng AI</span></div>
          <select id="sel-voice">${VOICES.map((v) => `<option value="${v.id}">${v.label}</option>`).join("")}</select>
        </div>

        <div class="field">
          <div class="field-label"><span>Đệm cuốn chiếu mỗi nhịp</span></div>
          <div class="seg" id="seg-chunk">
            <button type="button" data-chunk="15">15 giây</button>
            <button type="button" data-chunk="18">18 giây</button>
            <button type="button" data-chunk="20">20 giây</button>
          </div>
        </div>

        <div class="field">
          <div class="field-label"><span>Phụ đề trên video</span></div>
          <div class="seg" id="seg-sub">
            <button type="button" data-sub="off">Tắt</button>
            <button type="button" data-sub="translated">Bản dịch</button>
            <button type="button" data-sub="bilingual">Song ngữ</button>
          </div>
        </div>

        <div class="field">
          <div class="field-label">
            <span>Âm lượng gốc khi AI nói</span>
            <span class="mono" id="lbl-orig-vol">20%</span>
          </div>
          <input type="range" id="rng-orig-vol" min="0" max="60" step="5" value="20" />
        </div>

        <div class="field">
          <div class="field-label">
            <span>Âm lượng giọng lồng tiếng</span>
            <span class="mono" id="lbl-dub-vol">100%</span>
          </div>
          <input type="range" id="rng-dub-vol" min="20" max="100" step="5" value="100" />
        </div>
      </div>

      <div class="loading-scrim" id="loading-scrim">
        <div class="loading-card">
          <div class="spinner"></div>
          <div class="loading-title" id="loading-title">Đang chuẩn bị lồng tiếng...</div>
          <div class="loading-sub">Video sẽ tự chạy đồng bộ ngay khi đoạn đầu hoàn tất</div>
          <button type="button" class="loading-cancel" id="btn-cancel-load">Hủy</button>
        </div>
      </div>

      <div class="subtitle-wrap" id="subtitle-wrap">
        <div class="subtitle-box">
          <div class="sub-translated" id="sub-translated"></div>
          <div class="sub-source" id="sub-source"></div>
        </div>
      </div>

      <div class="notice" id="notice"></div>
    `;

    // Wire UI events inside Shadow DOM
    const btnToggle = shadow.getElementById("btn-toggle");
    const btnSub = shadow.getElementById("btn-sub");
    const btnSettings = shadow.getElementById("btn-settings");
    const btnCancelLoad = shadow.getElementById("btn-cancel-load");
    const selLang = shadow.getElementById("sel-lang");
    const selVoice = shadow.getElementById("sel-voice");
    const rngOrigVol = shadow.getElementById("rng-orig-vol");
    const rngDubVol = shadow.getElementById("rng-dub-vol");

    btnToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      if (state.mode === "idle") {
        startDubbingSession();
      } else {
        stopDubbingSession(false);
      }
    });

    btnSub.addEventListener("click", (e) => {
      e.stopPropagation();
      const order = ["translated", "bilingual", "off"];
      const next = order[(order.indexOf(state.settings.subtitleMode) + 1) % order.length];
      applyPartialSettings({ subtitleMode: next }, false);
      const labels = {
        translated: "Phụ đề: Bản dịch",
        bilingual: "Phụ đề: Song ngữ",
        off: "Đã ẩn phụ đề",
      };
      showNotice(labels[next], "info", 1800);
    });

    btnSettings.addEventListener("click", (e) => {
      e.stopPropagation();
      state.settingsOpen = !state.settingsOpen;
      renderOverlayUI();
    });

    btnCancelLoad.addEventListener("click", (e) => {
      e.stopPropagation();
      stopDubbingSession(false);
    });

    selLang.addEventListener("change", () => {
      applyPartialSettings({ targetLanguage: selLang.value }, true);
    });

    selVoice.addEventListener("change", () => {
      applyPartialSettings({ voiceName: selVoice.value }, true);
    });

    shadow.querySelectorAll("#seg-chunk button").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        applyPartialSettings({ chunkDurationSec: Number(b.dataset.chunk) }, true);
      });
    });

    shadow.querySelectorAll("#seg-sub button").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        applyPartialSettings({ subtitleMode: b.dataset.sub }, false);
      });
    });

    rngOrigVol.addEventListener("input", () => {
      const ratio = Number(rngOrigVol.value) / 100;
      applyPartialSettings({ originalVolumeRatio: ratio }, false);
      if (state.isDucking && state.video && state.savedOriginalVolume !== null) {
        state.video.volume = state.savedOriginalVolume * ratio;
      }
    });

    rngDubVol.addEventListener("input", () => {
      const vol = Number(rngDubVol.value) / 100;
      applyPartialSettings({ dubVolume: vol }, false);
      if (state.dubGain) {
        state.dubGain.gain.value = vol;
      }
    });

    // Subtle idle fade when user isn't hovering over the player
    const wakeBar = () => {
      const bar = shadow.getElementById("corner-bar");
      if (!bar) return;
      bar.classList.remove("idle-faded");
      if (state.idleFadeTimer) clearTimeout(state.idleFadeTimer);
      state.idleFadeTimer = setTimeout(() => {
        if (state.mode === "idle" && !state.settingsOpen) {
          bar.classList.add("idle-faded");
        }
      }, 3200);
    };
    container.addEventListener("mousemove", wakeBar, { passive: true });
    wakeBar();

    // Load persisted settings into controls
    sendRuntime({ type: "GET_SETTINGS" }).then((resp) => {
      if (resp.ok && resp.settings) {
        state.settings = { ...state.settings, ...resp.settings };
      }
      renderOverlayUI();
    });
  }

  async function applyPartialSettings(partial, needsRebuffer) {
    state.settings = { ...state.settings, ...partial };
    renderOverlayUI();
    await sendRuntime({ type: "SAVE_SETTINGS", payload: partial });

    if (needsRebuffer && state.mode === "rolling_sync" && state.video) {
      sendRuntime({ type: "ABORT_TAB_CHUNKS" }).catch(() => {});
      state.dubbedChunks.clear();
      state.pendingChunks.clear();
      state.spokenCueKeys.clear();
      // Rebuild windows if chunk duration changed
      if (partial.chunkDurationSec) {
        const allCues = [];
        for (const win of state.captionWindows.values()) {
          allCues.push(...win.cues);
        }
        state.captionWindows = buildWindows(allCues, state.settings.chunkDurationSec);
      }
      pauseAndBufferAt(Math.round(state.video.currentTime * 1000), true);
    }
  }

  function showNotice(text, variant = "info", durationMs = 3400) {
    if (!state.shadow) return;
    const el = state.shadow.getElementById("notice");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("error", variant === "error");
    el.classList.add("visible");
    if (state.noticeTimer) clearTimeout(state.noticeTimer);
    state.noticeTimer = setTimeout(() => {
      el.classList.remove("visible");
    }, durationMs);
  }

  function renderSubtitle(translatedText, sourceText) {
    if (!state.shadow) return;
    const wrap = state.shadow.getElementById("subtitle-wrap");
    const trEl = state.shadow.getElementById("sub-translated");
    const srcEl = state.shadow.getElementById("sub-source");
    if (!wrap || !trEl || !srcEl) return;

    const mode = state.settings.subtitleMode;
    if (mode === "off" || (!translatedText && !sourceText)) {
      wrap.classList.remove("visible");
      return;
    }

    trEl.textContent = translatedText || sourceText || "";
    if (mode === "bilingual" && sourceText && sourceText !== translatedText) {
      srcEl.textContent = sourceText;
      srcEl.style.display = "block";
    } else {
      srcEl.textContent = "";
      srcEl.style.display = "none";
    }
    wrap.classList.add("visible");
  }

  function renderOverlayUI(loadingText) {
    if (!state.shadow) return;
    const bar = state.shadow.getElementById("corner-bar");
    const btnToggle = state.shadow.getElementById("btn-toggle");
    const toggleLabel = state.shadow.getElementById("toggle-label");
    const btnSub = state.shadow.getElementById("btn-sub");
    const pop = state.shadow.getElementById("popover");
    const popMode = state.shadow.getElementById("pop-mode");
    const scrim = state.shadow.getElementById("loading-scrim");
    const loadTitle = state.shadow.getElementById("loading-title");

    const isActive = state.mode !== "idle";
    bar.classList.toggle("active", isActive);
    bar.classList.toggle("open", state.settingsOpen);
    btnToggle.classList.toggle("btn-primary-active", isActive);
    btnSub.classList.toggle("btn-sub-active", state.settings.subtitleMode !== "off");
    pop.classList.toggle("open", state.settingsOpen);

    if (state.mode === "rolling_sync") {
      toggleLabel.textContent =
        state.status === "buffering" ? "Đang đệm..." : "Đang lồng tiếng";
      popMode.textContent = "Cuốn chiếu 0s trễ";
    } else if (state.mode === "live_fallback") {
      toggleLabel.textContent = "Dịch trực tiếp";
      popMode.textContent = "Âm thanh tab trực tiếp";
    } else {
      toggleLabel.textContent = "Lồng tiếng";
      popMode.textContent = "Sẵn sàng";
    }

    const showLoading = state.status === "buffering";
    scrim.classList.toggle("visible", showLoading);
    if (loadingText && loadTitle) {
      loadTitle.textContent = loadingText;
    }

    // Sync popover inputs
    const selLang = state.shadow.getElementById("sel-lang");
    const selVoice = state.shadow.getElementById("sel-voice");
    const rngOrigVol = state.shadow.getElementById("rng-orig-vol");
    const lblOrigVol = state.shadow.getElementById("lbl-orig-vol");
    const rngDubVol = state.shadow.getElementById("rng-dub-vol");
    const lblDubVol = state.shadow.getElementById("lbl-dub-vol");

    if (selLang) selLang.value = state.settings.targetLanguage;
    if (selVoice) selVoice.value = state.settings.voiceName;
    if (rngOrigVol) {
      const pct = Math.round(state.settings.originalVolumeRatio * 100);
      rngOrigVol.value = String(pct);
      lblOrigVol.textContent = `${pct}%`;
    }
    if (rngDubVol) {
      const pct = Math.round(state.settings.dubVolume * 100);
      rngDubVol.value = String(pct);
      lblDubVol.textContent = `${pct}%`;
    }

    state.shadow.querySelectorAll("#seg-chunk button").forEach((b) => {
      b.classList.toggle(
        "active",
        Number(b.dataset.chunk) === Number(state.settings.chunkDurationSec)
      );
    });
    state.shadow.querySelectorAll("#seg-sub button").forEach((b) => {
      b.classList.toggle("active", b.dataset.sub === state.settings.subtitleMode);
    });
  }

  // --- Video Discovery & YouTube SPA Navigation Watcher ---

  function findPrimaryVideo() {
    const videos = Array.from(document.querySelectorAll("video"));
    let best = null;
    let bestArea = 0;
    for (const v of videos) {
      const rect = v.getBoundingClientRect();
      if (rect.width < 220 || rect.height < 120) continue;
      const area = rect.width * rect.height;
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    }
    return best;
  }

  function scanForVideo() {
    const primary = findPrimaryVideo();
    if (primary && primary !== state.video) {
      attachVideo(primary);
    } else if (!primary && state.video && !document.contains(state.video)) {
      detachVideo();
    }
  }

  const observer = new MutationObserver(() => {
    scanForVideo();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  // Reset cleanly on YouTube SPA navigation between videos
  window.addEventListener("yt-navigate-finish", () => {
    if (state.mode !== "idle") {
      stopDubbingSession(true);
    }
    setTimeout(scanForVideo, 450);
  });

  setInterval(() => {
    if (location.href !== state.lastKnownUrl) {
      state.lastKnownUrl = location.href;
      if (state.mode !== "idle") {
        stopDubbingSession(true);
      }
      setTimeout(scanForVideo, 450);
    } else {
      scanForVideo();
    }
  }, 1400);

  // Listen for Popup / Background commands
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === "GET_TAB_STATE") {
      sendResponse({
        ok: true,
        hasVideo: Boolean(state.video),
        mode: state.mode,
        status: state.status,
        title: document.title,
      });
      return false;
    }

    if (message.type === "TOGGLE_DUBBING") {
      if (!state.video) scanForVideo();
      if (!state.video) {
        sendResponse({ ok: false, error: "Không tìm thấy trình phát video trên tab này." });
        return false;
      }
      if (state.mode === "idle") {
        startDubbingSession();
      } else {
        stopDubbingSession(false);
      }
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === "SETTINGS_UPDATED" && message.settings) {
      state.settings = { ...state.settings, ...message.settings };
      if (state.dubGain) {
        state.dubGain.gain.value = state.settings.dubVolume;
      }
      renderOverlayUI();
      return false;
    }

    if (message.type === "OFFSCREEN_LIVE_TRANSCRIPT" && state.mode === "live_fallback") {
      const payload = message.payload || {};
      if (payload.kind === "source") {
        state.liveSubtitleSource = payload.text || "";
      } else if (payload.kind === "translated") {
        state.liveSubtitleTranslated = payload.text || "";
      }
      renderSubtitle(state.liveSubtitleTranslated, state.liveSubtitleSource);
      return false;
    }

    if (message.type === "OFFSCREEN_LIVE_ERROR" && state.mode === "live_fallback") {
      const msg = (message.payload && message.payload.error) || "Lỗi luồng dịch trực tiếp.";
      showNotice(msg, "error", 5000);
      return false;
    }

    if (message.type === "LIVE_FALLBACK_STOPPED" && state.mode === "live_fallback") {
      state.mode = "idle";
      state.status = "idle";
      renderSubtitle("", "");
      renderOverlayUI();
      return false;
    }

    return false;
  });

  scanForVideo();
})();
