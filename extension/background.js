const DEFAULT_LANGUAGES = [
  { code: "ta-IN", name: "Tamil", native: "தமிழ்", voices: ["Trisha", "Asmita", "Brinda", "Vedika", "Noopur"] },
  { code: "en-IN", name: "English", native: "English", voices: ["Kaveri", "Pranav", "Trupti", "Devika", "Shlok", "Girish"] },
  { code: "hi-IN", name: "Hindi", native: "हिन्दी", voices: ["Nalini", "Deepak", "Bhavna", "Chitra", "Roopesh", "Urmila"] },
  { code: "te-IN", name: "Telugu", native: "తెలుగు", voices: ["Lavanya", "Suhana", "Lehara"] },
  { code: "kn-IN", name: "Kannada", native: "ಕನ್ನಡ", voices: ["Kavin", "Saanvi"] },
  { code: "ml-IN", name: "Malayalam", native: "മലയാളം", voices: ["Reshma", "Riyaan"] },
  { code: "mr-IN", name: "Marathi", native: "मराठी", voices: ["Ishaan"] },
  { code: "bn-IN", name: "Bengali", native: "বাংলা", voices: ["Kirra", "Dhruva"] },
  { code: "gu-IN", name: "Gujarati", native: "ગુજરાતી", voices: ["Falak"] },
  { code: "pa-IN", name: "Punjabi", native: "ਪੰਜਾਬੀ", voices: ["Mehuli"] },
];

let state = {
  active: false,
  paused: false,
  tabId: null,
  tabTitle: "",
  sttState: "idle",
  error: "",
  settings: {
    sourceLanguage: "auto",
    targetLanguage: "ta-IN",
    translateAudio: true,
    voice: "Trisha",
    speed: 1.0,
  },
  languages: DEFAULT_LANGUAGES,
  utterances: [], // latest 8 utterances
};

async function persistState() {
  try {
    await chrome.storage.session.set({ sarvagyanLiveState: state });
  } catch {}
}

function broadcastState() {
  persistState();
  chrome.runtime.sendMessage({ type: "SARVAGYAN_STATE", state }).catch(() => {});
  if (state.tabId !== null) {
    chrome.tabs.sendMessage(state.tabId, { type: "SARVAGYAN_STATE", state }).catch(() => {});
  }
}

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL("offscreen.html")],
  });
  if (contexts.length > 0) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
    justification: "Capture meeting tab audio for live speech translation and play translated audio.",
  });
}

async function injectOverlay(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["overlay.js"],
    });
  } catch (err) {
    console.warn("Could not inject Sarvagyan overlay:", err);
  }
}

function upsertUtterance(u) {
  const idx = state.utterances.findIndex((item) => item.id === u.id);
  if (idx >= 0) {
    state.utterances[idx] = { ...state.utterances[idx], ...u };
  } else {
    state.utterances.push(u);
    if (state.utterances.length > 8) state.utterances.shift();
  }
}

async function handleStart(msg) {
  const { tabId, tabTitle, streamId, serverUrl, token, settings, languages } = msg;
  if (languages && languages.length) state.languages = languages;
  state.settings = { ...state.settings, ...settings };
  state.tabId = tabId;
  state.tabTitle = tabTitle || "Browser Tab";
  state.paused = false;
  state.error = "";
  state.sttState = "connecting";
  state.utterances = [];
  state.active = true;

  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "OFFSCREEN_START",
    streamId,
    serverUrl,
    token,
    settings: state.settings,
  });

  if (!res || !res.ok) {
    state.active = false;
    state.sttState = "error";
    state.error = (res && res.error) || "Failed to capture tab audio.";
    broadcastState();
    return { ok: false, error: state.error };
  }

  await injectOverlay(tabId);
  broadcastState();
  return { ok: true };
}

async function handleStop() {
  const oldTab = state.tabId;
  state.active = false;
  state.paused = false;
  state.sttState = "idle";
  state.tabId = null;

  await chrome.runtime.sendMessage({ target: "offscreen", type: "OFFSCREEN_STOP" }).catch(() => {});
  if (oldTab !== null) {
    chrome.tabs.sendMessage(oldTab, { type: "SARVAGYAN_REMOVE" }).catch(() => {});
  }
  broadcastState();
}

chrome.tabs.onRemoved.addListener((closedTabId) => {
  if (state.active && state.tabId === closedTabId) {
    handleStop();
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target === "offscreen") return false;

  if (msg.type === "GET_STATE") {
    sendResponse({ state });
    return false;
  }

  if (msg.type === "START_TRANSLATE") {
    handleStart(msg).then(sendResponse);
    return true;
  }

  if (msg.type === "STOP_TRANSLATE") {
    handleStop().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "PAUSE_TRANSLATE") {
    state.paused = Boolean(msg.paused);
    chrome.runtime
      .sendMessage({ target: "offscreen", type: "OFFSCREEN_PAUSE", paused: state.paused })
      .catch(() => {});
    broadcastState();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "UPDATE_SETTINGS") {
    state.settings = { ...state.settings, ...msg.settings };
    chrome.storage.local.set({ sarvagyanSettings: state.settings }).catch(() => {});
    if (state.active) {
      chrome.runtime
        .sendMessage({ target: "offscreen", type: "OFFSCREEN_SETTINGS", settings: msg.settings })
        .catch(() => {});
    }
    broadcastState();
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === "OFFSCREEN_EVENT") {
    const ev = msg.event;
    if (ev.type === "pipeline") {
      state.sttState = ev.stt || state.sttState;
      if (ev.message) state.error = ev.message;
    } else if (ev.type === "speech_activity") {
      state.sttState = ev.active ? "hearing" : "ready";
    } else if (ev.type === "utterance") {
      state.error = "";
      upsertUtterance(ev);
    } else if (ev.type === "error") {
      state.error = ev.message || "Translation error";
    } else if (ev.type === "joined") {
      state.sttState = "ready";
    }
    broadcastState();
    return false;
  }

  if (msg.type === "OFFSCREEN_ENDED") {
    if (state.active && msg.reason !== "restarting") {
      const oldTab = state.tabId;
      state.active = false;
      state.paused = false;
      state.sttState = "idle";
      if (msg.reason && msg.reason !== "stopped") {
        state.error = msg.reason;
      }
      state.tabId = null;
      if (oldTab !== null) {
        chrome.tabs.sendMessage(oldTab, { type: "SARVAGYAN_REMOVE" }).catch(() => {});
      }
      broadcastState();
    }
    return false;
  }

  return false;
});
