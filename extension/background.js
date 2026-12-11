/**
 * Lumina Dub Sync — Manifest V3 Background Service Worker
 * Handles server communication (bypassing host page CORS), request cancellation on seek,
 * chrome.storage.local settings, and automatic tabCapture + Offscreen live audio fallback.
 */

const DEFAULT_SETTINGS = {
  serverUrl: "https://ais-pre-euw57fhrvx4g4k7t2uxro6-187070713208.asia-northeast1.run.app",
  targetLanguage: "vi",
  voiceName: "Kore",
  dubbingStyle: "Tự nhiên, mạch lạc, giàu cảm xúc, phù hợp lồng tiếng video",
  chunkDurationSec: 18,
  originalVolumeRatio: 0.2,
  dubVolume: 1.0,
  subtitleMode: "translated",
  glossary: "macOS, Lumina, AI",
};

// Track per-tab active AbortControllers so seeking immediately cancels stale chunk fetches
const tabAbortControllers = new Map();
// Track currently active Live Tab Audio Fallback tabId
let activeLiveTabId = null;

function normalizeServerUrl(url) {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "");
}

async function loadConfigDefaults() {
  try {
    const res = await fetch(chrome.runtime.getURL("config.json"));
    if (res.ok) {
      const json = await res.json();
      return { ...DEFAULT_SETTINGS, ...json };
    }
  } catch {
    // Use fallback defaults
  }
  return { ...DEFAULT_SETTINGS };
}

async function getSettings() {
  const defaults = await loadConfigDefaults();
  const stored = await chrome.storage.local.get("luminaSettings");
  return {
    ...defaults,
    ...(stored && stored.luminaSettings ? stored.luminaSettings : {}),
  };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = {
    ...current,
    ...partial,
    serverUrl: normalizeServerUrl(partial.serverUrl !== undefined ? partial.serverUrl : current.serverUrl),
  };
  await chrome.storage.local.set({ luminaSettings: next });
  return next;
}

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get("luminaSettings");
  if (!stored || !stored.luminaSettings) {
    const defaults = await loadConfigDefaults();
    await chrome.storage.local.set({ luminaSettings: defaults });
  }
});

function abortTabRequests(tabId) {
  const set = tabAbortControllers.get(tabId);
  if (!set) return;
  for (const ctrl of set) {
    try {
      ctrl.abort();
    } catch {
      // Ignore abort errors
    }
  }
  set.clear();
}

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL("offscreen.html");
  if (chrome.runtime.getContexts) {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [offscreenUrl],
    });
    if (existing.length > 0) return;
  }

  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
      justification:
        "Thu luồng âm thanh tab hiện tại và phát giọng lồng tiếng AI thời gian thực cho video không có phụ đề gốc.",
    });
  } catch (err) {
    // Document may already exist in older Chrome builds
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("Only a single offscreen document")) {
      throw err;
    }
  }
}

async function stopLiveFallback(targetTabId) {
  const tabIdToStop = targetTabId ?? activeLiveTabId;
  activeLiveTabId = null;
  try {
    await chrome.runtime.sendMessage({ type: "OFFSCREEN_STOP_LIVE" });
  } catch {
    // Offscreen document may already be closed
  }
  if (typeof tabIdToStop === "number") {
    try {
      await chrome.tabs.sendMessage(tabIdToStop, { type: "LIVE_FALLBACK_STOPPED" });
    } catch {
      // Tab may have closed
    }
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  abortTabRequests(tabId);
  if (activeLiveTabId === tabId) {
    stopLiveFallback(tabId);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  // Relay messages from Offscreen document back to active video tab's content script
  if (
    message.type === "OFFSCREEN_LIVE_STATUS" ||
    message.type === "OFFSCREEN_LIVE_TRANSCRIPT" ||
    message.type === "OFFSCREEN_LIVE_ERROR"
  ) {
    if (typeof activeLiveTabId === "number") {
      chrome.tabs
        .sendMessage(activeLiveTabId, {
          type: message.type,
          payload: message.payload,
        })
        .catch(() => {});
    }
    return false;
  }

  (async () => {
    try {
      switch (message.type) {
        case "GET_SETTINGS": {
          const settings = await getSettings();
          sendResponse({ ok: true, settings });
          return;
        }

        case "SAVE_SETTINGS": {
          const settings = await saveSettings(message.payload || {});
          // Broadcast updated settings to all tabs so content overlays stay synced
          const tabs = await chrome.tabs.query({});
          for (const t of tabs) {
            if (typeof t.id === "number") {
              chrome.tabs
                .sendMessage(t.id, { type: "SETTINGS_UPDATED", settings })
                .catch(() => {});
            }
          }
          // Update offscreen volume live if running
          if (activeLiveTabId !== null) {
            chrome.runtime
              .sendMessage({
                type: "OFFSCREEN_UPDATE_VOLUME",
                payload: {
                  originalVolumeRatio: settings.originalVolumeRatio,
                  dubVolume: settings.dubVolume,
                },
              })
              .catch(() => {});
          }
          sendResponse({ ok: true, settings });
          return;
        }

        case "HEALTH_CHECK": {
          const settings = await getSettings();
          const serverUrl = normalizeServerUrl(message.serverUrl || settings.serverUrl);
          if (!serverUrl) {
            sendResponse({ ok: false, error: "Chưa nhập địa chỉ máy chủ Lumina Dub." });
            return;
          }
          const resp = await fetch(`${serverUrl}/api/health`, {
            method: "GET",
            credentials: "include",
          });
          if (!resp.ok) {
            sendResponse({
              ok: false,
              error: `Máy chủ trả về mã ${resp.status}. Hãy kiểm tra lại địa chỉ Lumina Dub.`,
            });
            return;
          }
          const data = await resp.json();
          sendResponse({ ok: Boolean(data.ok), hasApiKey: Boolean(data.hasApiKey), serverUrl });
          return;
        }

        case "FETCH_CAPTION_URL": {
          const url = String(message.url || "");
          if (!url) {
            sendResponse({ ok: false, error: "Thiếu đường dẫn phụ đề." });
            return;
          }
          const resp = await fetch(url, { credentials: "include" });
          if (!resp.ok) {
            sendResponse({ ok: false, error: `Không thể tải phụ đề gốc (${resp.status}).` });
            return;
          }
          const text = await resp.text();
          sendResponse({ ok: true, text });
          return;
        }

        case "ABORT_TAB_CHUNKS": {
          const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : -1;
          abortTabRequests(tabId);
          sendResponse({ ok: true });
          return;
        }

        case "DUB_CHUNK": {
          const tabId = sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : -1;
          const settings = await getSettings();
          const serverUrl = normalizeServerUrl(settings.serverUrl);
          if (!serverUrl) {
            sendResponse({ ok: false, error: "Chưa cấu hình địa chỉ máy chủ Lumina Dub." });
            return;
          }

          const controller = new AbortController();
          if (!tabAbortControllers.has(tabId)) {
            tabAbortControllers.set(tabId, new Set());
          }
          tabAbortControllers.get(tabId).add(controller);

          try {
            const payload = message.payload || {};
            const resp = await fetch(`${serverUrl}/api/extension/dub-chunk`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              signal: controller.signal,
              body: JSON.stringify({
                cues: payload.cues || [],
                targetLanguage: payload.targetLanguage || settings.targetLanguage,
                voiceName: payload.voiceName || settings.voiceName,
                dubbingStyle: payload.dubbingStyle || settings.dubbingStyle,
                glossary: payload.glossary !== undefined ? payload.glossary : settings.glossary,
              }),
            });

            const contentType = resp.headers.get("content-type") || "";
            if (!contentType.includes("application/json")) {
              sendResponse({
                ok: false,
                error:
                  "Máy chủ yêu cầu mở lại tab Lumina Dub để xác thực phiên hoặc kiểm tra địa chỉ máy chủ trong biểu tượng Extension.",
              });
              return;
            }

            const data = await resp.json();
            if (!resp.ok) {
              sendResponse({
                ok: false,
                error: data.error || `Lỗi máy chủ (${resp.status}).`,
              });
              return;
            }
            sendResponse({ ok: true, cues: data.cues || [] });
          } catch (err) {
            if (err && err.name === "AbortError") {
              sendResponse({ ok: false, aborted: true });
              return;
            }
            sendResponse({
              ok: false,
              error:
                err instanceof Error
                  ? `Không kết nối được máy chủ Lumina Dub (${err.message}).`
                  : "Không kết nối được máy chủ Lumina Dub.",
            });
          } finally {
            const set = tabAbortControllers.get(tabId);
            if (set) set.delete(controller);
          }
          return;
        }

        case "START_LIVE_FALLBACK": {
          const tabId =
            (sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null) ??
            message.tabId;
          if (typeof tabId !== "number") {
            sendResponse({ ok: false, error: "Không xác định được tab đang phát video." });
            return;
          }

          // Stop any previous live tab capture first
          if (activeLiveTabId !== null) {
            await stopLiveFallback(activeLiveTabId);
          }

          const settings = await getSettings();
          const serverUrl = normalizeServerUrl(settings.serverUrl);
          if (!serverUrl) {
            sendResponse({ ok: false, error: "Chưa cấu hình địa chỉ máy chủ Lumina Dub." });
            return;
          }

          await ensureOffscreenDocument();

          let streamId;
          try {
            streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            sendResponse({
              ok: false,
              needsToolbarClick: true,
              error:
                msg.includes("activeTab") || msg.includes("invoked")
                  ? "Chrome yêu cầu bấm 1 lần vào biểu tượng Lumina Dub trên thanh công cụ để cấp quyền thu âm thanh tab này."
                  : `Không thể thu âm thanh tab (${msg}).`,
            });
            return;
          }

          activeLiveTabId = tabId;
          const wsUrl = serverUrl.replace(/^http/, "ws");
          const result = await chrome.runtime.sendMessage({
            type: "OFFSCREEN_START_LIVE",
            payload: {
              streamId,
              wsUrl,
              targetLanguage: settings.targetLanguage,
              voiceName: settings.voiceName === "Kore" ? "mirror" : settings.voiceName,
              glossary: settings.glossary,
              originalVolumeRatio: settings.originalVolumeRatio,
              dubVolume: settings.dubVolume,
            },
          });

          if (!result || !result.ok) {
            activeLiveTabId = null;
            sendResponse({
              ok: false,
              error: (result && result.error) || "Không khởi động được bộ dịch trực tiếp âm thanh tab.",
            });
            return;
          }

          sendResponse({ ok: true });
          return;
        }

        case "STOP_LIVE_FALLBACK": {
          const tabId =
            (sender.tab && typeof sender.tab.id === "number" ? sender.tab.id : null) ??
            message.tabId;
          await stopLiveFallback(tabId);
          sendResponse({ ok: true });
          return;
        }

        default:
          sendResponse({ ok: false, error: "Unknown command" });
      }
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Lỗi xử lý nền của Extension.",
      });
    }
  })();

  return true;
});
