(() => {
  if (window.__sarvagyanOverlayLoaded) {
    chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
      if (res && res.state) window.__sarvagyanRenderState(res.state);
    });
    return;
  }
  window.__sarvagyanOverlayLoaded = true;

  const HOST_ID = "sarvagyan-live-subtitle-host";
  let host = document.getElementById(HOST_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = HOST_ID;
    document.documentElement.appendChild(host);
  }
  const shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Segoe UI", system-ui, -apple-system, sans-serif; }
      .wrap {
        position: fixed;
        bottom: 24px;
        left: 50%;
        transform: translateX(-50%);
        width: min(640px, calc(100vw - 32px));
        background: rgba(7, 27, 32, 0.94);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        border: 1px solid rgba(0, 203, 160, 0.35);
        border-radius: 16px;
        box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55);
        color: #eef7f5;
        z-index: 2147483647;
        overflow: hidden;
        transition: opacity 0.2s ease;
      }
      .bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 14px;
        background: rgba(13, 40, 47, 0.9);
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        cursor: grab;
        user-select: none;
      }
      .bar:active { cursor: grabbing; }
      .brand {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 12px;
        font-weight: 600;
        letter-spacing: 0.2px;
        color: #eef7f5;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #00cba0;
        box-shadow: 0 0 8px #00cba0;
      }
      .dot.paused { background: #f59e0b; box-shadow: 0 0 8px #f59e0b; }
      .dot.hearing { background: #22d3ee; box-shadow: 0 0 10px #22d3ee; transform: scale(1.2); }
      .dot.error { background: #ef4444; box-shadow: 0 0 8px #ef4444; }
      .status-txt {
        font-size: 11px;
        font-weight: 500;
        color: #8eb0aa;
      }
      .controls {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      select {
        background: #071b20;
        color: #eef7f5;
        border: 1px solid rgba(0, 203, 160, 0.35);
        border-radius: 8px;
        padding: 3px 6px;
        font-size: 11px;
        outline: none;
        cursor: pointer;
      }
      button {
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(255, 255, 255, 0.06);
        color: #d7ebe7;
        border-radius: 8px;
        padding: 4px 8px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease, border-color 0.15s ease;
      }
      button:hover { background: rgba(0, 203, 160, 0.18); border-color: rgba(0, 203, 160, 0.5); }
      button.on { background: rgba(0, 203, 160, 0.22); border-color: #00cba0; color: #00f0bd; }
      button.stop { color: #ff8796; border-color: rgba(255, 107, 129, 0.35); }
      button.stop:hover { background: rgba(239, 68, 68, 0.2); }
      .body {
        padding: 12px 16px 14px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .wrap.minimized .body { display: none; }
      .history {
        display: flex;
        flex-direction: column;
        gap: 4px;
        max-height: 76px;
        overflow-y: auto;
        opacity: 0.72;
        font-size: 12px;
        color: #9ec0b9;
        border-bottom: 1px solid rgba(255, 255, 255, 0.06);
        padding-bottom: 6px;
      }
      .history:empty { display: none; }
      .live-tr {
        font-size: 18px;
        line-height: 1.38;
        font-weight: 600;
        color: #ffffff;
        word-break: break-word;
      }
      .live-orig {
        font-size: 12.5px;
        line-height: 1.35;
        color: #8eb0aa;
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 10px;
      }
      .meta {
        font-size: 11px;
        color: #00cba0;
        white-space: nowrap;
      }
      .err {
        font-size: 12px;
        color: #ff8796;
        background: rgba(239, 68, 68, 0.12);
        padding: 6px 10px;
        border-radius: 8px;
      }
      .err:empty { display: none; }
    </style>
    <div class="wrap" id="wrap">
      <div class="bar" id="dragBar">
        <div class="brand">
          <span class="dot" id="dot"></span>
          <span>Sarvagyan</span>
          <span class="status-txt" id="statusTxt">Connecting...</span>
        </div>
        <div class="controls">
          <select id="targetSelect" title="Translate into"></select>
          <button id="voiceBtn" title="Toggle translated voice playback">Voice</button>
          <button id="pauseBtn" title="Pause/resume capture">Pause</button>
          <button id="minBtn" title="Minimize">–</button>
          <button id="stopBtn" class="stop" title="Close &amp; stop translating">✕</button>
        </div>
      </div>
      <div class="body">
        <div class="err" id="errBox"></div>
        <div class="history" id="historyBox"></div>
        <div class="live-tr" id="liveTr">Listening to meeting audio...</div>
        <div class="live-orig">
          <span id="liveOrig">Speak or play audio in this tab to see live translations.</span>
          <span class="meta" id="liveMeta"></span>
        </div>
      </div>
    </div>
  `;

  const wrap = shadow.getElementById("wrap");
  const dragBar = shadow.getElementById("dragBar");
  const dot = shadow.getElementById("dot");
  const statusTxt = shadow.getElementById("statusTxt");
  const targetSelect = shadow.getElementById("targetSelect");
  const voiceBtn = shadow.getElementById("voiceBtn");
  const pauseBtn = shadow.getElementById("pauseBtn");
  const minBtn = shadow.getElementById("minBtn");
  const stopBtn = shadow.getElementById("stopBtn");
  const errBox = shadow.getElementById("errBox");
  const historyBox = shadow.getElementById("historyBox");
  const liveTr = shadow.getElementById("liveTr");
  const liveOrig = shadow.getElementById("liveOrig");
  const liveMeta = shadow.getElementById("liveMeta");

  let currentState = null;

  // Dragging support
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let boxX = 0;
  let boxY = 0;

  dragBar.addEventListener("mousedown", (e) => {
    if (e.target.tagName === "BUTTON" || e.target.tagName === "SELECT") return;
    dragging = true;
    const rect = wrap.getBoundingClientRect();
    wrap.style.left = `${rect.left}px`;
    wrap.style.top = `${rect.top}px`;
    wrap.style.bottom = "auto";
    wrap.style.transform = "none";
    startX = e.clientX;
    startY = e.clientY;
    boxX = rect.left;
    boxY = rect.top;
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    const x = Math.max(8, Math.min(window.innerWidth - wrap.offsetWidth - 8, boxX + (e.clientX - startX)));
    const y = Math.max(8, Math.min(window.innerHeight - wrap.offsetHeight - 8, boxY + (e.clientY - startY)));
    wrap.style.left = `${x}px`;
    wrap.style.top = `${y}px`;
  });

  window.addEventListener("mouseup", () => {
    dragging = false;
  });

  targetSelect.addEventListener("change", () => {
    if (!currentState) return;
    const langObj = (currentState.languages || []).find((l) => l.code === targetSelect.value);
    const voice = langObj && langObj.voices && langObj.voices[0];
    chrome.runtime.sendMessage({
      type: "UPDATE_SETTINGS",
      settings: { targetLanguage: targetSelect.value, voice },
    });
  });

  voiceBtn.addEventListener("click", () => {
    if (!currentState) return;
    chrome.runtime.sendMessage({
      type: "UPDATE_SETTINGS",
      settings: { translateAudio: !currentState.settings.translateAudio },
    });
  });

  pauseBtn.addEventListener("click", () => {
    if (!currentState) return;
    chrome.runtime.sendMessage({
      type: "PAUSE_TRANSLATE",
      paused: !currentState.paused,
    });
  });

  minBtn.addEventListener("click", () => {
    wrap.classList.toggle("minimized");
    minBtn.textContent = wrap.classList.contains("minimized") ? "+" : "–";
  });

  stopBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "STOP_TRANSLATE" });
    host.remove();
    window.__sarvagyanOverlayLoaded = false;
  });

  function langLabel(code) {
    const l = (currentState?.languages || []).find((x) => x.code === code);
    return l ? l.name : code;
  }

  window.__sarvagyanRenderState = (st) => {
    currentState = st;
    if (!st || !st.active) {
      host.remove();
      window.__sarvagyanOverlayLoaded = false;
      return;
    }

    if (targetSelect.options.length !== (st.languages || []).length) {
      targetSelect.innerHTML = "";
      for (const l of st.languages || []) {
        const opt = document.createElement("option");
        opt.value = l.code;
        opt.textContent = `${l.native} (${l.name})`;
        targetSelect.appendChild(opt);
      }
    }
    targetSelect.value = st.settings.targetLanguage;

    voiceBtn.classList.toggle("on", Boolean(st.settings.translateAudio));
    voiceBtn.textContent = st.settings.translateAudio ? "Voice ON" : "Subtitles";
    pauseBtn.textContent = st.paused ? "Resume" : "Pause";

    dot.className = "dot";
    if (st.error) {
      dot.classList.add("error");
      statusTxt.textContent = "Attention";
    } else if (st.paused) {
      dot.classList.add("paused");
      statusTxt.textContent = "Paused";
    } else if (st.sttState === "hearing") {
      dot.classList.add("hearing");
      statusTxt.textContent = "Hearing speech...";
    } else if (st.sttState === "ready") {
      statusTxt.textContent =
        st.settings.sourceLanguage === "auto"
          ? `Auto → ${langLabel(st.settings.targetLanguage)}`
          : `${langLabel(st.settings.sourceLanguage)} → ${langLabel(st.settings.targetLanguage)}`;
    } else {
      statusTxt.textContent = st.sttState || "Connecting...";
    }

    errBox.textContent = st.error || "";

    const utts = st.utterances || [];
    if (utts.length > 0) {
      const latest = utts[utts.length - 1];
      const prev = utts.slice(-4, -1);
      historyBox.innerHTML = prev
        .map((u) => `<div>${escapeHtml(u.translation || u.original || "")}</div>`)
        .join("");

      liveTr.textContent = latest.translation || (latest.stage === "translating" ? "Translating..." : latest.original);
      liveOrig.textContent = `${langLabel(latest.source_lang)}: ${latest.original || ""}`;
      const ms = latest.metrics && (latest.metrics.translate_ms || latest.metrics.stt_ms);
      liveMeta.textContent = ms ? `${ms} ms` : "";
    }
  };

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === "SARVAGYAN_STATE") {
      window.__sarvagyanRenderState(msg.state);
    } else if (msg.type === "SARVAGYAN_REMOVE") {
      host.remove();
      window.__sarvagyanOverlayLoaded = false;
    }
  });

  chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
    if (res && res.state) window.__sarvagyanRenderState(res.state);
  });
})();
