const DEFAULT_SERVER = "https://sarvagyan-server.onrender.com";
const LOCAL_SERVER = "http://localhost:8787";

const FALLBACK_LANGUAGES = [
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

const els = {
  serverPill: document.getElementById("serverPill"),
  errorBanner: document.getElementById("errorBanner"),
  authSection: document.getElementById("authSection"),
  mainSection: document.getElementById("mainSection"),
  tabLogin: document.getElementById("tabLogin"),
  tabGuest: document.getElementById("tabGuest"),
  loginForm: document.getElementById("loginForm"),
  guestForm: document.getElementById("guestForm"),
  loginEmail: document.getElementById("loginEmail"),
  loginPassword: document.getElementById("loginPassword"),
  guestName: document.getElementById("guestName"),
  guestLang: document.getElementById("guestLang"),
  loginBtn: document.getElementById("loginBtn"),
  guestBtn: document.getElementById("guestBtn"),
  serverUrlInput: document.getElementById("serverUrlInput"),
  useCloudBtn: document.getElementById("useCloudBtn"),
  useLocalBtn: document.getElementById("useLocalBtn"),
  saveServerBtn: document.getElementById("saveServerBtn"),
  userName: document.getElementById("userName"),
  userSub: document.getElementById("userSub"),
  logoutBtn: document.getElementById("logoutBtn"),
  sourceLang: document.getElementById("sourceLang"),
  targetLang: document.getElementById("targetLang"),
  voiceToggle: document.getElementById("voiceToggle"),
  voiceControls: document.getElementById("voiceControls"),
  voiceSelect: document.getElementById("voiceSelect"),
  speedRange: document.getElementById("speedRange"),
  speedValue: document.getElementById("speedValue"),
  idleActions: document.getElementById("idleActions"),
  startBtn: document.getElementById("startBtn"),
  activePanel: document.getElementById("activePanel"),
  liveStatus: document.getElementById("liveStatus"),
  activeTabName: document.getElementById("activeTabName"),
  previewTr: document.getElementById("previewTr"),
  previewOrig: document.getElementById("previewOrig"),
  pauseBtn: document.getElementById("pauseBtn"),
  stopBtn: document.getElementById("stopBtn"),
};

let serverUrl = DEFAULT_SERVER;
let session = null;
let languages = FALLBACK_LANGUAGES;
let settings = {
  sourceLanguage: "auto",
  targetLanguage: "",
  translateAudio: true,
  voice: "",
  speed: 1.0,
};
let liveState = null;

function showError(msg) {
  if (!msg) {
    els.errorBanner.classList.add("hidden");
    els.errorBanner.textContent = "";
    return;
  }
  els.errorBanner.textContent = msg;
  els.errorBanner.classList.remove("hidden");
}

function updateServerPill() {
  const isLocal = serverUrl.includes("localhost") || serverUrl.includes("127.0.0.1");
  els.serverPill.textContent = isLocal ? "Local :8787" : "Render Cloud";
  els.serverUrlInput.value = serverUrl;
}

async function api(path, opts = {}, retryAuth = true) {
  const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
  if (session && session.token && !headers.Authorization) {
    headers.Authorization = `Bearer ${session.token}`;
  }
  const res = await fetch(`${serverUrl}${path}`, { ...opts, headers });
  if (res.status === 401 && retryAuth && session && session.refresh_token) {
    const ok = await refreshAccessToken();
    if (ok) return api(path, opts, false);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.detail || `Server error (${res.status})`);
  }
  return body;
}

async function refreshAccessToken() {
  if (!session || !session.refresh_token) return false;
  try {
    const res = await fetch(`${serverUrl}/v1/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: session.refresh_token }),
    });
    if (!res.ok) return false;
    const data = await res.json();
    session = data;
    await chrome.storage.local.set({ sarvagyanSession: session });
    return true;
  } catch {
    return false;
  }
}

async function loadLanguages() {
  try {
    const data = await fetch(`${serverUrl}/v1/languages`).then((r) => (r.ok ? r.json() : null));
    if (Array.isArray(data) && data.length > 0) {
      languages = data;
    }
  } catch {}
  populateLanguageSelects();
}

function populateLanguageSelects() {
  els.guestLang.innerHTML = `<option value="" disabled>Tap to select language</option>`;
  els.sourceLang.innerHTML = `<option value="auto">Auto-detect (Gnani)</option>`;
  els.targetLang.innerHTML = `<option value="" disabled>Tap to select language</option>`;

  for (const lang of languages) {
    const label = `${lang.native} · ${lang.name}`;
    els.guestLang.add(new Option(label, lang.code));
    els.sourceLang.add(new Option(label, lang.code));
    els.targetLang.add(new Option(label, lang.code));
  }

  els.guestLang.value = settings.targetLanguage || "";
  els.sourceLang.value = settings.sourceLanguage || "auto";
  els.targetLang.value = settings.targetLanguage || "";
  populateVoices();
}

function populateVoices() {
  const selectedCode = els.targetLang.value;
  if (!selectedCode) {
    els.voiceSelect.innerHTML = `<option value="">Select language first</option>`;
    els.voiceControls.classList.add("hidden");
    return;
  }
  const target = languages.find((l) => l.code === selectedCode) || languages[0];
  const voices = (target && target.voices) || ["Kaveri"];
  els.voiceSelect.innerHTML = "";
  for (const v of voices) {
    els.voiceSelect.add(new Option(v, v));
  }
  if (voices.includes(settings.voice)) {
    els.voiceSelect.value = settings.voice;
  } else {
    settings.voice = voices[0];
    els.voiceSelect.value = settings.voice;
  }
  els.voiceControls.classList.toggle("hidden", !els.voiceToggle.checked);
}

function renderAuthOrMain() {
  if (!session || !session.token) {
    els.authSection.classList.remove("hidden");
    els.mainSection.classList.add("hidden");
    return;
  }
  els.authSection.classList.add("hidden");
  els.mainSection.classList.remove("hidden");

  const u = session.user || {};
  els.userName.textContent = u.display_name || "Sarvagyan User";
  els.userSub.textContent = u.username ? `@${u.username}` : u.is_demo ? "Guest session" : u.email || "Signed in";
}

function renderLiveState(st) {
  liveState = st;
  if (!st) return;

  if (st.settings) {
    const mergedTarget = st.settings.targetLanguage || settings.targetLanguage || "";
    settings = { ...settings, ...st.settings, targetLanguage: mergedTarget };
    els.sourceLang.value = settings.sourceLanguage || "auto";
    els.targetLang.value = settings.targetLanguage;
    els.voiceToggle.checked = settings.translateAudio !== false;
    populateVoices();
    els.speedRange.value = String(settings.speed || 1.0);
    els.speedValue.textContent = `${Number(settings.speed || 1.0).toFixed(2)}x`;
  }

  if (st.error) showError(st.error);

  const active = Boolean(st.active);
  els.idleActions.classList.toggle("hidden", active);
  els.activePanel.classList.toggle("hidden", !active);

  if (!active) return;

  els.activeTabName.textContent = st.tabTitle || "Active Tab";
  els.pauseBtn.textContent = st.paused ? "Resume" : "Pause";
  els.liveStatus.textContent = st.paused
    ? "Paused"
    : st.sttState === "hearing"
      ? "Hearing speech"
      : st.sttState === "ready"
        ? "Listening"
        : st.sttState || "Connecting";

  const utts = st.utterances || [];
  if (utts.length > 0) {
    const last = utts[utts.length - 1];
    els.previewTr.textContent = last.translation || last.original || "Translating...";
    els.previewOrig.textContent = last.original || "";
  } else {
    els.previewTr.textContent = "Waiting for speech...";
    els.previewOrig.textContent = "Subtitles appear here and floating over your call tab.";
  }
}

function saveSettingsAndSync(partial) {
  settings = { ...settings, ...partial };
  chrome.storage.local.set({ sarvagyanSettings: settings }).catch(() => {});
  chrome.runtime.sendMessage({ type: "UPDATE_SETTINGS", settings: partial }).catch(() => {});
}

// Tabs in Auth
els.tabLogin.addEventListener("click", () => {
  els.tabLogin.classList.add("active");
  els.tabGuest.classList.remove("active");
  els.loginForm.classList.remove("hidden");
  els.guestForm.classList.add("hidden");
  showError("");
});

els.tabGuest.addEventListener("click", () => {
  els.tabGuest.classList.add("active");
  els.tabLogin.classList.remove("active");
  els.guestForm.classList.remove("hidden");
  els.loginForm.classList.add("hidden");
  showError("");
});

els.serverPill.addEventListener("click", () => {
  const cfg = document.getElementById("serverConfig");
  if (cfg) cfg.open = !cfg.open;
});

els.useCloudBtn.addEventListener("click", () => {
  els.serverUrlInput.value = DEFAULT_SERVER;
});

els.useLocalBtn.addEventListener("click", () => {
  els.serverUrlInput.value = LOCAL_SERVER;
});

els.saveServerBtn.addEventListener("click", async () => {
  const val = els.serverUrlInput.value.trim().replace(/\/+$/, "");
  if (!val) return;
  if (val !== serverUrl && session) {
    session = null;
    await chrome.storage.local.remove("sarvagyanSession");
    renderAuthOrMain();
  }
  serverUrl = val;
  await chrome.storage.local.set({ sarvagyanServerUrl: serverUrl });
  updateServerPill();
  await loadLanguages();
  showError("");
});

els.loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("");
  els.loginBtn.disabled = true;
  try {
    const data = await api(
      "/v1/auth/login",
      {
        method: "POST",
        body: JSON.stringify({
          email: els.loginEmail.value.trim(),
          password: els.loginPassword.value,
          device: "Chrome Extension",
        }),
      },
      false
    );
    session = data;
    await chrome.storage.local.set({ sarvagyanSession: session, sarvagyanSettings: settings });
    populateLanguageSelects();
    renderAuthOrMain();
  } catch (err) {
    showError(err.message);
  } finally {
    els.loginBtn.disabled = false;
  }
});

els.guestForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  showError("");
  els.guestBtn.disabled = true;
  try {
    const lang = els.guestLang.value;
    if (!lang) {
      showError("Please select your language.");
      els.guestLang.focus();
      return;
    }
    const data = await api(
      "/v1/auth/demo",
      {
        method: "POST",
        body: JSON.stringify({
          display_name: els.guestName.value.trim(),
          language: lang,
          device: "Chrome Extension",
        }),
      },
      false
    );
    session = data;
    settings.targetLanguage = lang;
    await chrome.storage.local.set({ sarvagyanSession: session, sarvagyanSettings: settings });
    populateLanguageSelects();
    renderAuthOrMain();
  } catch (err) {
    showError(err.message);
  } finally {
    els.guestBtn.disabled = false;
  }
});

els.logoutBtn.addEventListener("click", async () => {
  if (liveState && liveState.active) {
    await chrome.runtime.sendMessage({ type: "STOP_TRANSLATE" }).catch(() => {});
  }
  session = null;
  settings.targetLanguage = "";
  settings.voice = "";
  await chrome.storage.local.remove(["sarvagyanSession", "sarvagyanSettings"]);
  populateLanguageSelects();
  showError("");
  renderAuthOrMain();
});

els.sourceLang.addEventListener("change", () => {
  saveSettingsAndSync({ sourceLanguage: els.sourceLang.value });
});

els.targetLang.addEventListener("change", () => {
  settings.targetLanguage = els.targetLang.value;
  populateVoices();
  saveSettingsAndSync({ targetLanguage: settings.targetLanguage, voice: els.voiceSelect.value });
});

els.voiceToggle.addEventListener("change", () => {
  const on = els.voiceToggle.checked;
  els.voiceControls.classList.toggle("hidden", !on || !els.targetLang.value);
  saveSettingsAndSync({ translateAudio: on });
});

els.voiceSelect.addEventListener("change", () => {
  saveSettingsAndSync({ voice: els.voiceSelect.value });
});

els.speedRange.addEventListener("input", () => {
  const sp = Number(els.speedRange.value);
  els.speedValue.textContent = `${sp.toFixed(2)}x`;
  saveSettingsAndSync({ speed: sp });
});

els.startBtn.addEventListener("click", async () => {
  showError("");
  if (!els.targetLang.value) {
    showError("Tap 'Translate to' and select a language first.");
    els.targetLang.focus();
    return;
  }
  els.startBtn.disabled = true;
  try {
    // Proactively verify/refresh access token so WebSocket handshake never hits 4401
    try {
      await api("/v1/me");
    } catch (err) {
      if (String(err.message).includes("sign in") || String(err.message).includes("401")) {
        session = null;
        await chrome.storage.local.remove("sarvagyanSession");
        renderAuthOrMain();
        throw new Error("Session expired. Please sign in again.");
      }
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) throw new Error("No active browser tab found.");
    if (tab.url && (tab.url.startsWith("chrome://") || tab.url.startsWith("edge://") || tab.url.startsWith("chrome-extension://"))) {
      throw new Error("Open a Google Meet, Zoom Web, or regular website tab first.");
    }

    const streamId = await new Promise((resolve, reject) => {
      chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (id) => {
        if (chrome.runtime.lastError || !id) {
          reject(new Error((chrome.runtime.lastError && chrome.runtime.lastError.message) || "Tab audio permission denied."));
        } else {
          resolve(id);
        }
      });
    });

    const res = await chrome.runtime.sendMessage({
      type: "START_TRANSLATE",
      tabId: tab.id,
      tabTitle: tab.title || tab.url || "Meeting Tab",
      streamId,
      serverUrl,
      token: session.token,
      settings,
      languages,
    });

    if (!res || !res.ok) {
      throw new Error((res && res.error) || "Could not start live translation.");
    }
  } catch (err) {
    showError(err.message || String(err));
  } finally {
    els.startBtn.disabled = false;
  }
});

els.pauseBtn.addEventListener("click", () => {
  if (!liveState) return;
  chrome.runtime.sendMessage({ type: "PAUSE_TRANSLATE", paused: !liveState.paused });
});

els.stopBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "STOP_TRANSLATE" });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg && msg.type === "SARVAGYAN_STATE") {
    renderLiveState(msg.state);
  }
});

(async function init() {
  const stored = await chrome.storage.local.get(["sarvagyanServerUrl", "sarvagyanSession", "sarvagyanSettings"]);
  if (stored.sarvagyanServerUrl) serverUrl = stored.sarvagyanServerUrl;
  if (stored.sarvagyanSession) session = stored.sarvagyanSession;
  if (stored.sarvagyanSettings) settings = { ...settings, ...stored.sarvagyanSettings };

  updateServerPill();
  await loadLanguages();
  renderAuthOrMain();

  chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
    if (res && res.state) renderLiveState(res.state);
  });
})();
