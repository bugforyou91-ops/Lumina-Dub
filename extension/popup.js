const tabStatusEl = document.getElementById("tab-status");
const tabMsgEl = document.getElementById("tab-msg");
const btnToggleTab = document.getElementById("btn-toggle-tab");
const langEl = document.getElementById("lang");
const voiceEl = document.getElementById("voice");
const chunkEl = document.getElementById("chunk");
const subModeEl = document.getElementById("subMode");
const serverUrlEl = document.getElementById("serverUrl");
const btnTest = document.getElementById("btn-test");
const healthMsgEl = document.getElementById("health-msg");
const openAppEl = document.getElementById("open-app");

let activeTabId = null;
let currentMode = "idle";

function sendBg(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (resp) => {
      resolve(resp || { ok: false });
    });
  });
}

async function refreshTabState() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || typeof tab.id !== "number") {
    tabStatusEl.textContent = "Không có tab hoạt động";
    return;
  }
  activeTabId = tab.id;
  chrome.tabs.sendMessage(tab.id, { type: "GET_TAB_STATE" }, (resp) => {
    if (chrome.runtime.lastError || !resp || !resp.ok) {
      tabStatusEl.textContent = "Chưa thấy trình phát video";
      return;
    }
    currentMode = resp.mode || "idle";
    if (!resp.hasVideo) {
      tabStatusEl.textContent = "Chưa có video trên trang này";
    } else if (currentMode === "rolling_sync") {
      tabStatusEl.textContent = "Đang lồng tiếng cuốn chiếu";
      btnToggleTab.textContent = "Dừng lồng tiếng trên tab này";
      btnToggleTab.classList.add("stop");
    } else if (currentMode === "live_fallback") {
      tabStatusEl.textContent = "Đang dịch trực tiếp âm thanh tab";
      btnToggleTab.textContent = "Dừng dịch trực tiếp";
      btnToggleTab.classList.add("stop");
    } else {
      tabStatusEl.textContent = "Đã sẵn sàng đồng bộ video";
      btnToggleTab.textContent = "Bật lồng tiếng đồng bộ trên tab này";
      btnToggleTab.classList.remove("stop");
    }
  });
}

async function init() {
  const resp = await sendBg({ type: "GET_SETTINGS" });
  if (resp.ok && resp.settings) {
    const s = resp.settings;
    langEl.value = s.targetLanguage || "vi";
    voiceEl.value = s.voiceName || "Kore";
    chunkEl.value = String(s.chunkDurationSec || 18);
    subModeEl.value = s.subtitleMode || "translated";
    serverUrlEl.value = s.serverUrl || "";
  }
  await refreshTabState();
}

async function persistSettings() {
  await sendBg({
    type: "SAVE_SETTINGS",
    payload: {
      targetLanguage: langEl.value,
      voiceName: voiceEl.value,
      chunkDurationSec: Number(chunkEl.value),
      subtitleMode: subModeEl.value,
      serverUrl: serverUrlEl.value.trim(),
    },
  });
}

langEl.addEventListener("change", persistSettings);
voiceEl.addEventListener("change", persistSettings);
chunkEl.addEventListener("change", persistSettings);
subModeEl.addEventListener("change", persistSettings);
serverUrlEl.addEventListener("change", persistSettings);

btnToggleTab.addEventListener("click", async () => {
  await persistSettings();
  if (typeof activeTabId !== "number") return;
  tabMsgEl.textContent = "";
  chrome.tabs.sendMessage(activeTabId, { type: "TOGGLE_DUBBING" }, (resp) => {
    if (chrome.runtime.lastError || !resp || !resp.ok) {
      tabMsgEl.className = "msg err";
      tabMsgEl.textContent =
        (resp && resp.error) ||
        "Hãy tải lại trang video sau khi vừa cài Extension để kích hoạt nút đồng bộ.";
      return;
    }
    window.close();
  });
});

btnTest.addEventListener("click", async () => {
  await persistSettings();
  healthMsgEl.className = "msg";
  healthMsgEl.textContent = "Đang kiểm tra kết nối máy chủ...";
  const resp = await sendBg({
    type: "HEALTH_CHECK",
    serverUrl: serverUrlEl.value.trim(),
  });
  if (resp.ok) {
    healthMsgEl.className = "msg ok";
    healthMsgEl.textContent = resp.hasApiKey
      ? "Kết nối máy chủ Lumina Dub thành công · Sẵn sàng lồng tiếng."
      : "Kết nối được máy chủ nhưng chưa cấu hình GEMINI_API_KEY.";
  } else {
    healthMsgEl.className = "msg err";
    healthMsgEl.textContent = resp.error || "Không kết nối được tới máy chủ.";
  }
});

openAppEl.addEventListener("click", (e) => {
  e.preventDefault();
  const url = serverUrlEl.value.trim();
  if (url) {
    chrome.tabs.create({ url });
  }
});

init();
