let audioCtx = null;
let mediaStream = null;
let workletNode = null;
let tabGain = null;
let ws = null;
let paused = false;
let translateAudioEnabled = true;
let nextPlayAt = 0;
let restoreTimer = null;
let pingTimer = null;
const activeSources = new Set();

function notify(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

function setTabDuck(ducked) {
  if (!tabGain || !audioCtx) return;
  const target = ducked ? 0.2 : 1.0;
  try {
    tabGain.gain.setTargetAtTime(target, audioCtx.currentTime, 0.04);
  } catch {
    tabGain.gain.value = target;
  }
}

function scheduleRestoreDuck() {
  if (restoreTimer) clearTimeout(restoreTimer);
  if (!audioCtx) return;
  const remainingMs = Math.max(80, (nextPlayAt - audioCtx.currentTime) * 1000 + 120);
  restoreTimer = setTimeout(() => {
    if (activeSources.size === 0) setTabDuck(false);
  }, remainingMs);
}

function playPcm16(arrayBuffer, rate = 16000) {
  if (!audioCtx || !translateAudioEnabled) return;
  const int16 = new Int16Array(arrayBuffer);
  if (int16.length === 0) return;

  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 32768;
  }

  const buf = audioCtx.createBuffer(1, float32.length, rate);
  buf.getChannelData(0).set(float32);

  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  src.connect(audioCtx.destination);

  const now = audioCtx.currentTime;
  if (nextPlayAt < now + 0.01) nextPlayAt = now + 0.02;
  src.start(nextPlayAt);
  nextPlayAt += buf.duration;

  setTabDuck(true);
  activeSources.add(src);
  src.onended = () => {
    activeSources.delete(src);
    if (activeSources.size === 0) scheduleRestoreDuck();
  };
}

function stopPlayback() {
  if (restoreTimer) {
    clearTimeout(restoreTimer);
    restoreTimer = null;
  }
  for (const src of activeSources) {
    try {
      src.stop();
    } catch {}
  }
  activeSources.clear();
  nextPlayAt = 0;
  setTabDuck(false);
}

async function cleanup(reason = "stopped") {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  stopPlayback();
  if (ws) {
    try {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "leave" }));
      }
      ws.close();
    } catch {}
    ws = null;
  }
  if (workletNode) {
    try {
      workletNode.port.onmessage = null;
      workletNode.disconnect();
    } catch {}
    workletNode = null;
  }
  if (mediaStream) {
    for (const t of mediaStream.getTracks()) t.stop();
    mediaStream = null;
  }
  if (audioCtx) {
    try {
      await audioCtx.close();
    } catch {}
    audioCtx = null;
  }
  tabGain = null;
  paused = false;
  notify({ type: "OFFSCREEN_ENDED", reason });
}

async function startCapture({ streamId, serverUrl, token, settings }) {
  await cleanup("restarting");

  paused = false;
  translateAudioEnabled = settings.translateAudio !== false;

  mediaStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });

  audioCtx = new AudioContext();
  if (audioCtx.state === "suspended") await audioCtx.resume();

  const source = audioCtx.createMediaStreamSource(mediaStream);

  // Keep the meeting tab audio playing normally to the user's speakers (ducked under translated voice)
  tabGain = audioCtx.createGain();
  tabGain.gain.value = 1.0;
  source.connect(tabGain);
  tabGain.connect(audioCtx.destination);

  // Capture path: resample to 16 kHz PCM frames cleanly via AudioWorklet
  await audioCtx.audioWorklet.addModule(chrome.runtime.getURL("pcm-worklet.js"));
  workletNode = new AudioWorkletNode(audioCtx, "sarvagyan-pcm-processor");
  const muteSink = audioCtx.createGain();
  muteSink.gain.value = 0;
  source.connect(workletNode);
  workletNode.connect(muteSink);
  muteSink.connect(audioCtx.destination);

  workletNode.port.onmessage = (ev) => {
    if (paused || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(ev.data);
  };

  const wsBase = serverUrl.replace(/^http/, "ws").replace(/\/+$/, "");
  ws = new WebSocket(`${wsBase}/v1/translate/ws`, ["sarvagyan.v1", `auth.${token}`]);
  ws.binaryType = "arraybuffer";

  let ttsRate = 16000;
  let wsOpened = false;

  ws.onopen = () => {
    wsOpened = true;
    ws.send(
      JSON.stringify({
        type: "hello",
        source_language: settings.sourceLanguage || "auto",
        target_language: settings.targetLanguage || "ta-IN",
        auto_detect: (settings.sourceLanguage || "auto") === "auto",
        translate_audio: translateAudioEnabled,
        voice: settings.voice || undefined,
        speed: Number(settings.speed || 1.0),
      })
    );
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ping", t: Date.now() }));
      }
    }, 20000);
  };

  ws.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      playPcm16(ev.data, ttsRate);
      return;
    }
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === "tts_start") {
        ttsRate = Number(msg.sample_rate || 16000);
      } else if (msg.type === "tts_end") {
        scheduleRestoreDuck();
      } else if (msg.type !== "pong") {
        notify({ type: "OFFSCREEN_EVENT", event: msg });
      }
    } catch {}
  };

  ws.onerror = () => {
    notify({
      type: "OFFSCREEN_EVENT",
      event: {
        type: "error",
        scope: "ws",
        message: wsOpened
          ? "Lost connection to Sarvagyan server."
          : "Could not reach /v1/translate/ws on the server. Redeploy Render to the latest commit or use Local (:8787).",
      },
    });
  };

  ws.onclose = (ev) => {
    let msg = ev.reason || "Translation stopped.";
    if (ev.code === 4401) {
      msg = "Session expired. Please sign in again in the extension popup.";
    } else if (!wsOpened) {
      msg = "Server rejected /v1/translate/ws (not deployed on Render yet). Deploy latest commit on Render or switch to Local (:8787).";
    }
    cleanup(msg);
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.target !== "offscreen") return false;

  if (msg.type === "OFFSCREEN_START") {
    startCapture(msg)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        cleanup(err.message || "Could not capture tab audio");
        sendResponse({ ok: false, error: err.message || String(err) });
      });
    return true;
  }

  if (msg.type === "OFFSCREEN_STOP") {
    cleanup("stopped").then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "OFFSCREEN_PAUSE") {
    paused = Boolean(msg.paused);
    if (paused) stopPlayback();
    sendResponse({ ok: true, paused });
    return false;
  }

  if (msg.type === "OFFSCREEN_SETTINGS") {
    const s = msg.settings || {};
    if (typeof s.translateAudio === "boolean") {
      translateAudioEnabled = s.translateAudio;
      if (!translateAudioEnabled) stopPlayback();
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "settings",
          source_language: s.sourceLanguage,
          target_language: s.targetLanguage,
          auto_detect: s.sourceLanguage ? s.sourceLanguage === "auto" : undefined,
          translate_audio: s.translateAudio,
          voice: s.voice || undefined,
          speed: s.speed !== undefined ? Number(s.speed) : undefined,
        })
      );
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
