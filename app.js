// Avatar Assistant — a free, in-browser talking 3D assistant.
// Face: TalkingHead (three.js). Voice: Kokoro via HeadTTS, or the system voice.
// Ears: Web Speech API. Brain: Gemini API (free tier key, stored only on this device).

import { TalkingHead } from "./vendor/talkinghead/talkinghead.mjs";
import { HeadTTS } from "./vendor/headtts/modules/headtts.mjs";

// ---------- Config ----------

const AVATARS = {
  freya: {
    label: "Freya", url: "./avatars/avaturn.glb", body: "F", voice: "af_heart",
    retarget: {
      Hips: { y: 0.03 }, Spine: { y: 0.02 }, Spine1: { y: 0.02, z: 0.01 },
      Spine2: { y: 0.02, z: 0.01 }, Neck: { z: 0.02, y: 0.01 }, Head: { z: 0.02 },
      LeftShoulder: { rx: -0.5 }, RightShoulder: { rx: -0.5 },
      scaleToHipsLevel: 1.0
    },
    baseline: { headRotateX: -0.05, eyeBlinkLeft: 0.15, eyeBlinkRight: 0.15 },
  },
  leo: {
    label: "Leo", url: "./avatars/avatarsdk.glb", body: "M", voice: "bm_george",
    retarget: {
      Neck: { z: -0.01, rx: -0.15 }, Neck1: { z: -0.01, rx: -0.15 }, Neck2: { z: -0.01, rx: -0.15 },
      LeftShoulder: { rz: -0.3 }, RightShoulder: { rz: 0.3 },
      scaleToEyesLevel: 1.0, origin: { y: -0.1 }
    },
    baseline: { headRotateX: -0.04, eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 },
  },
  isla: {
    label: "Isla", url: "./avatars/brunette.glb", body: "F", voice: "bf_emma",
  },
};

const VOICES = [
  ["auto", "Match the avatar"],
  ["bf_emma", "Emma (British female)"],
  ["bf_isabella", "Isabella (British female)"],
  ["bf_alice", "Alice (British female)"],
  ["bf_lily", "Lily (British female)"],
  ["bm_george", "George (British male)"],
  ["bm_fable", "Fable (British male)"],
  ["bm_lewis", "Lewis (British male)"],
  ["bm_daniel", "Daniel (British male)"],
  ["af_heart", "Heart (American female)"],
  ["af_bella", "Bella (American female)"],
  ["af_nicole", "Nicole (American female)"],
  ["am_michael", "Michael (American male)"],
  ["am_fenrir", "Fenrir (American male)"],
  ["am_puck", "Puck (American male)"],
];

const MOODS = ["neutral", "happy", "sad", "angry", "fear", "love"];
const HISTORY_LIMIT = 30;     // messages sent to the model
const STORE = "avatar-assistant-v1";

const DEFAULTS = {
  key: "",
  model: "gemini-3.8-flash",
  modelCustom: "",
  avatar: "freya",
  engine: ("gpu" in navigator) ? "neural" : "system",
  voice: "auto",
  speed: 1.0,
  botName: "",
  userName: "",
  persona: "Warm, witty and down to earth. Talks like a helpful friend, not a call-centre agent.",
  notes: "",
  lang: "en-GB",
  stt: "gemini",
  handsFree: false,
  history: [],
};

// ---------- State ----------

let S = loadSettings();
let head = null;
let tts = null;
let ttsReady = false;
let ttsConnecting = null;
let recognition = null;
let listening = false;
let abortCtl = null;
let pendingTTS = 0;
let systemQueue = [];
let systemSpeaking = false;
let generation = 0;          // bumps on interrupt so stale output is dropped
let thinking = false;
let loadedAvatarKey = null;

const $ = (id) => document.getElementById(id);
const el = {
  stage: $("stage"), status: $("status"), nameLabel: $("name-label"),
  capUser: $("cap-user"), capBot: $("cap-bot"), log: $("log"),
  mic: $("btn-mic"), keyboard: $("btn-keyboard"), handsFree: $("btn-handsfree"),
  textForm: $("text-form"), textInput: $("text-input"), hint: $("hint"),
  start: $("start"), btnStart: $("btn-start"), progress: $("progress"),
  progressFill: $("progress-fill"), progressText: $("progress-text"),
  settings: $("settings"),
};

// ---------- Storage ----------

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORE);
    return { ...DEFAULTS, ...(raw ? JSON.parse(raw) : {}) };
  } catch { return { ...DEFAULTS }; }
}
function saveSettings() {
  try { localStorage.setItem(STORE, JSON.stringify(S)); } catch { /* private mode */ }
}

const botName = () => S.botName.trim() || AVATARS[S.avatar].label;
const modelId = () => (S.model === "custom" ? S.modelCustom.trim() : S.model) || DEFAULTS.model;
const voiceId = () => (S.voice === "auto" ? AVATARS[S.avatar].voice : S.voice);

// ---------- UI helpers ----------

function setStatus(text, cls = "on") {
  el.status.textContent = text;
  el.status.className = cls;
}
function setMicState(state) {
  el.mic.classList.remove("listening", "speaking", "thinking");
  if (state) el.mic.classList.add(state);
  const hints = {
    listening: "Listening… tap to send",
    thinking: "Thinking… tap to cancel",
    speaking: "Tap to interrupt",
    "": recognitionSupported() ? "Tap the mic and talk" : "Voice input isn't supported in this browser, so type instead",
  };
  el.hint.textContent = hints[state || ""];
}
function showError(msg) {
  el.capBot.textContent = msg;
  el.capBot.classList.add("error");
}
function renderLog() {
  el.log.innerHTML = "";
  if (!S.history.length) {
    el.log.innerHTML = '<div class="empty">No conversation yet.</div>';
    return;
  }
  for (const m of S.history) {
    const d = document.createElement("div");
    d.className = "msg " + m.role;
    d.textContent = m.text;
    el.log.appendChild(d);
  }
  el.log.scrollTop = el.log.scrollHeight;
}

// ---------- Avatar ----------

async function initHead() {
  head = new TalkingHead(el.stage, {
    lipsyncModules: ["en"],
    lipsyncLang: "en",
    cameraView: "upper",
    cameraRotateEnable: false,
    modelPixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    modelFPS: 30,
    avatarMood: "neutral",
    lightAmbientIntensity: 2,
    lightDirectIntensity: 25,
  });
}

async function loadAvatar(key, onprogress) {
  const a = AVATARS[key] || AVATARS.freya;
  const cfg = {
    url: a.url, body: a.body, avatarMood: "neutral", lipsyncLang: "en",
  };
  if (a.retarget) cfg.retarget = a.retarget;
  if (a.baseline) cfg.baseline = a.baseline;
  await head.showAvatar(cfg, onprogress);
  loadedAvatarKey = key;
  el.nameLabel.textContent = botName();
}

// ---------- Voice ----------

function ensureTTS(onprogress) {
  if (S.engine !== "neural") return Promise.resolve(false);
  if (ttsReady) return Promise.resolve(true);
  if (ttsConnecting) return ttsConnecting;
  const isWebGPU = "gpu" in navigator;
  tts = new HeadTTS({
    endpoints: isWebGPU ? ["webgpu", "wasm"] : ["wasm"],
    audioCtx: head.audioCtx,
    languages: ["en-us"],
    voices: [voiceId()],
    defaultVoice: voiceId(),
    defaultSpeed: S.speed,
    dtypeWasm: "q4",
  });
  tts.onmessage = onTTSMessage;
  tts.onerror = (e) => console.warn("HeadTTS error", e);
  ttsConnecting = tts.connect(null, onprogress)
    .then(() => {
      ttsReady = true;
      return tts.setup({ voice: voiceId(), language: "en-us", speed: S.speed, audioEncoding: "wav" });
    })
    .then(() => true)
    .catch((err) => {
      console.warn("Neural voice unavailable, using system voice.", err);
      S.engine = "system"; saveSettings();
      ttsConnecting = null;
      return false;
    });
  return ttsConnecting;
}

function onTTSMessage(msg) {
  const gen = msg.userData?.gen;
  if (msg.type === "audio") {
    pendingTTS = Math.max(0, pendingTTS - 1);
    if (gen !== generation) return;
    try {
      head.speakAudio(msg.data, {});
    } catch (e) { console.warn(e); }
  } else if (msg.type === "error") {
    pendingTTS = Math.max(0, pendingTTS - 1);
    console.warn("TTS error", msg.data?.error);
  }
}

function speakSentence(text) {
  text = cleanForSpeech(text);
  if (!text) return;
  if (S.engine === "neural" && ttsReady) {
    pendingTTS++;
    tts.synthesize({ input: text, userData: { gen: generation } }).catch(() => {});
  } else {
    systemQueue.push({ text, gen: generation });
    pumpSystemVoice();
  }
}

let systemVoiceCache = null;
function pickSystemVoice() {
  const voices = speechSynthesis.getVoices();
  if (!voices.length) return null;
  const wantMale = AVATARS[S.avatar].body === "M";
  const langPref = S.lang.slice(0, 5);
  const score = (v) => {
    let s = 0;
    if (v.lang.replace("_", "-").startsWith(langPref)) s += 4;
    else if (v.lang.startsWith("en")) s += 2;
    const n = v.name.toLowerCase();
    if (/natural|neural|premium|enhanced|online/.test(n)) s += 3;
    const male = /male|daniel|george|arthur|oliver|james|rishi|aaron|fred|guy|ryan|thomas/.test(n) && !/female/.test(n);
    const female = /female|serena|kate|martha|libby|sonia|samantha|karen|moira|tessa|emma|jenny|aria|susan|hazel/.test(n);
    if (wantMale ? male : female) s += 2;
    return s;
  };
  return voices.slice().sort((a, b) => score(b) - score(a))[0];
}

function pumpSystemVoice() {
  if (systemSpeaking || !systemQueue.length) return;
  const item = systemQueue.shift();
  if (item.gen !== generation) { pumpSystemVoice(); return; }
  if (!systemVoiceCache) systemVoiceCache = pickSystemVoice();
  const u = new SpeechSynthesisUtterance(item.text);
  if (systemVoiceCache) u.voice = systemVoiceCache;
  u.lang = systemVoiceCache?.lang || S.lang;
  u.rate = S.speed;
  systemSpeaking = true;
  u.onstart = () => {
    if (item.gen === generation) {
      try { head.speakText(item.text, { avatarMute: true, lipsyncLang: "en" }); } catch {}
    }
  };
  const done = () => { systemSpeaking = false; pumpSystemVoice(); };
  u.onend = done;
  u.onerror = done;
  speechSynthesis.speak(u);
}
if ("speechSynthesis" in window) {
  speechSynthesis.onvoiceschanged = () => { systemVoiceCache = null; };
}

function cleanForSpeech(t) {
  return t
    .replace(/<remember>[\s\S]*?<\/remember>/gi, "")
    .replace(/\[mood:\s*\w+\]/gi, "")
    .replace(/```[\s\S]*?```/g, " (I've put the code in the chat) ")
    .replace(/https?:\/\/\S+/g, "the link in the chat")
    .replace(/[*_#`>~|]/g, "")
    .replace(/\[(.*?)\]\(.*?\)/g, "$1")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function avatarBusy() {
  return thinking || pendingTTS > 0 || systemSpeaking || systemQueue.length > 0 ||
    (head && head.isSpeaking) || (("speechSynthesis" in window) && speechSynthesis.speaking);
}

function interrupt() {
  generation++;
  if (abortCtl) { abortCtl.abort(); abortCtl = null; }
  thinking = false;
  pendingTTS = 0;
  systemQueue = [];
  try { tts?.clear(); } catch {}
  try { if ("speechSynthesis" in window) speechSynthesis.cancel(); } catch {}
  systemSpeaking = false;
  try { head?.stopSpeaking(); } catch {}
}

// Watch for "finished speaking" to update UI and continue hands-free mode
let wasBusy = false;
setInterval(() => {
  if (!head) return;
  const busy = avatarBusy();
  if (busy && !listening) {
    setMicState(thinking && !(head.isSpeaking || systemSpeaking) ? "thinking" : "speaking");
    setStatus(thinking ? "Thinking…" : "Speaking", "busy");
  }
  if (wasBusy && !busy && !listening) {
    setMicState("");
    setStatus("Online");
    if (S.handsFree && recognitionSupported()) setTimeout(() => { if (!avatarBusy() && !listening) startListening(); }, 350);
  }
  wasBusy = busy;
}, 150);

// ---------- Ears ----------
// Two ways to listen:
//  "gemini"  – record raw audio with the mic and let Gemini hear it (works in every modern browser,
//              including iPhone home-screen apps). This is the default.
//  "browser" – the browser's own speech recognition (Chrome/Safari only; faster when it works).

function browserSRSupported() {
  return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}
function recorderSupported() {
  return !!(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode);
}
function recognitionSupported() {
  return recorderSupported() || browserSRSupported();
}
function sttMode() {
  if (S.stt === "browser" && browserSRSupported()) return "browser";
  return recorderSupported() ? "gemini" : (browserSRSupported() ? "browser" : "none");
}

function startListening() {
  if (listening) return;
  const mode = sttMode();
  if (mode === "gemini") return startRecording();
  if (mode === "browser") return startBrowserSR();
  showError("This browser can't use the microphone, so please type instead.");
  toggleKeyboard(true);
}
function stopListening(cancel = false) {
  if (!listening) return;
  if (rec) stopRecording(cancel);
  else if (recognition) cancel ? recognition.abort() : recognition.stop();
}

// --- Recorder (mic -> WAV -> Gemini) ---

let rec = null;
let workletReady = null;
const WORKLET = `
class RecTap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor("rec-tap", RecTap);`;

function setAudioSession(type) {
  try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {}
}

async function startRecording() {
  listening = true;               // claim immediately so double taps don't start two
  setMicState("listening");
  setStatus("Starting mic…", "busy");
  el.capUser.textContent = "";
  el.capBot.classList.remove("error");
  let stream;
  try {
    setAudioSession("play-and-record");
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (e) {
    listening = false;
    setAudioSession("auto");
    setMicState(""); setStatus("Online");
    S.handsFree = false; syncHandsFree();
    const msg = (e && e.name === "NotAllowedError")
      ? "Microphone access is blocked. Allow the microphone for this site in your browser settings (on iPhone: Settings → Apps → Safari → Microphone, or the aA menu → Website Settings), then try again."
      : (e && e.name === "NotFoundError") ? "No microphone was found on this device."
      : "Couldn't start the microphone: " + (e?.message || e);
    showError(msg);
    return;
  }
  try {
    const ctx = head.audioCtx;
    await ctx.resume();
    if (!workletReady) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
      workletReady = ctx.audioWorklet.addModule(url);
    }
    await workletReady;
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "rec-tap");
    const mute = ctx.createGain(); mute.gain.value = 0;
    src.connect(node); node.connect(mute); mute.connect(ctx.destination);

    const r = rec = {
      stream, src, node, mute, chunks: [], rate: ctx.sampleRate,
      t0: performance.now(), heard: false, lastLoud: 0, floor: 0.004, done: false,
    };
    node.port.onmessage = (ev) => {
      if (r.done) return;
      const f = ev.data;
      r.chunks.push(f);
      let sum = 0;
      for (let i = 0; i < f.length; i++) sum += f[i] * f[i];
      const rms = Math.sqrt(sum / f.length);
      const now = performance.now();
      const el_ = now - r.t0;
      if (el_ < 400) { r.floor = Math.max(r.floor, rms); return; }   // learn background noise
      const thresh = Math.max(0.015, r.floor * 2.5);
      if (rms > thresh) { r.heard = true; r.lastLoud = now; }
      el.mic.style.transform = `scale(${1 + Math.min(0.25, rms * 4)})`;
      if (r.heard && now - r.lastLoud > 1300) stopRecording(false);       // you stopped talking
      else if (!r.heard && el_ > 9000) stopRecording(true);               // nothing said
      else if (el_ > 45000) stopRecording(false);                        // safety limit
    };
    setStatus("Listening", "busy");
    el.hint.textContent = "Listening… I'll send when you pause, or tap to send now";
    try { head.lookAtCamera(1500); } catch {}
  } catch (e) {
    console.warn(e);
    stream.getTracks().forEach((t) => t.stop());
    listening = false; rec = null;
    setMicState(""); setStatus("Online");
    showError("Couldn't start recording: " + (e?.message || e));
  }
}

function stopRecording(cancel) {
  const r = rec;
  if (!r || r.done) return;
  r.done = true;
  rec = null;
  listening = false;
  try { r.src.disconnect(); r.node.disconnect(); r.mute.disconnect(); } catch {}
  r.stream.getTracks().forEach((t) => t.stop());   // release the mic so iPhone audio goes back to the speaker
  setAudioSession("auto");
  el.mic.style.transform = "";
  setMicState(""); setStatus("Online");
  if (cancel || !r.heard) {
    el.hint.textContent = "I didn't hear anything. Tap the mic and try again.";
    if (S.handsFree) { S.handsFree = false; syncHandsFree(); }
    return;
  }
  const wav = encodeWav(r.chunks, r.rate, 16000);
  send({ audio: wav });
}

function encodeWav(chunks, inRate, outRate) {
  let len = 0;
  for (const c of chunks) len += c.length;
  const input = new Float32Array(len);
  let o = 0;
  for (const c of chunks) { input.set(c, o); o += c.length; }
  const ratio = inRate / outRate;
  const outLen = Math.floor(len / ratio);
  const pcm = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const a = Math.floor(i * ratio), b = Math.min(len, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += input[j];
    const v = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const dv = new DataView(buf);
  const w = (p, str) => { for (let i = 0; i < str.length; i++) dv.setUint8(p + i, str.charCodeAt(i)); };
  w(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); w(8, "WAVE");
  w(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, outRate, true); dv.setUint32(28, outRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  w(36, "data"); dv.setUint32(40, pcm.length * 2, true);
  new Int16Array(buf, 44).set(pcm);
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// --- Browser speech recognition ---

function startBrowserSR() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  recognition = new SR();
  recognition.lang = S.lang;
  recognition.interimResults = true;
  recognition.continuous = false;
  recognition.maxAlternatives = 1;
  let finalText = "";
  let failed = false;
  recognition.onresult = (ev) => {
    let interim = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    el.capUser.textContent = (finalText + interim).trim();
  };
  recognition.onerror = (ev) => {
    if (ev.error === "aborted" || ev.error === "no-speech") return;
    failed = true;
    if (recorderSupported()) {
      S.stt = "gemini"; saveSettings();
      showError(`Browser speech recognition failed (${ev.error}), so I've switched to "Gemini hears the audio". Tap the mic again.`);
    } else {
      showError(`Speech recognition failed (${ev.error}). Please type instead.`);
    }
  };
  recognition.onend = () => {
    listening = false;
    recognition = null;
    setMicState(""); setStatus("Online");
    const text = finalText.trim();
    if (text) send(text);
    else if (!failed) el.hint.textContent = "I didn't hear anything. Tap the mic and try again.";
  };
  try {
    recognition.start();
    listening = true;
    el.capUser.textContent = "";
    setMicState("listening");
    setStatus("Listening", "busy");
    try { head.lookAtCamera(1500); } catch {}
  } catch (e) {
    console.warn(e);
    recognition = null;
    if (recorderSupported()) { S.stt = "gemini"; saveSettings(); startRecording(); }
  }
}

// ---------- Brain ----------

function systemPrompt() {
  const now = new Date();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const when = now.toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return [
    `You are ${botName()}, a personal assistant who appears as a lifelike 3D person on the user's screen and talks out loud.`,
    S.userName.trim() ? `The user's name is ${S.userName.trim()}.` : "",
    `Personality: ${S.persona.trim() || DEFAULTS.persona}`,
    `It is currently ${when} (time zone ${tz}).`,
    "",
    "How to reply:",
    "- Everything you write is spoken aloud, so write the way people talk. Usually 1 to 3 short sentences. Go longer only when asked for detail.",
    "- No markdown, bullet points, headings, tables or emoji. Spell things out naturally. Avoid reading out long URLs.",
    "- Be honest when you don't know something or can't check live information such as news, weather or the user's calendar.",
    "- You may start a reply with one mood tag that sets your facial expression: [mood:happy], [mood:sad], [mood:neutral], [mood:love], [mood:fear] or [mood:angry]. Use it sparingly.",
    "- If the user tells you something lasting about themselves that's worth remembering, or asks you to remember something, put it at the very end of your reply as <remember>short fact</remember>. Never mention this tag.",
    "",
    S.notes.trim() ? `What you know about the user:\n${S.notes.trim()}` : "You don't know anything about the user yet.",
  ].filter((x) => x !== null).join("\n");
}

async function send(input) {
  const audio = typeof input === "object" ? input.audio : null;
  let text = typeof input === "string" ? input.trim() : "";
  if (!text && !audio) return;
  if (!S.key) {
    showError("Add your free Gemini API key in Settings first.");
    openSettings();
    return;
  }
  interrupt();
  const myGen = generation;
  el.capUser.textContent = audio ? "🎤 …" : text;
  el.capBot.textContent = "";
  el.capBot.classList.remove("error");
  const userTurn = { role: "user", text: audio ? "(voice message)" : text };
  S.history.push(userTurn);
  saveSettings();
  renderLog();

  thinking = true;
  setMicState("thinking");
  setStatus("Thinking…", "busy");

  if (S.engine === "neural" && !ttsReady) await ensureTTS();

  const contents = S.history.slice(-HISTORY_LIMIT).map((m) => ({
    role: m.role === "model" ? "model" : "user",
    parts: [{ text: m.text }],
  }));
  if (audio) {
    contents[contents.length - 1].parts = [
      { inlineData: { mimeType: "audio/wav", data: audio } },
      { text: "(This is the user speaking to you. Start your reply with an exact transcript of what they said inside <heard>…</heard>, then answer them.)" },
    ];
  }
  const body = {
    systemInstruction: { parts: [{ text: systemPrompt() }] },
    contents,
    generationConfig: { temperature: 0.9, maxOutputTokens: 1024 },
  };

  abortCtl = new AbortController();
  let full = "";
  let spokenUpTo = 0;
  let moodHandled = false;

  const flush = (final) => {
    let visible = full;
    // Voice turns start with <heard>transcript</heard>
    const hm = visible.match(/<heard>([\s\S]*?)<\/heard>/i);
    if (hm) {
      if (!userTurn.heard) { userTurn.heard = hm[1].trim(); el.capUser.textContent = userTurn.heard; }
      visible = visible.replace(hm[0], "").replace(/^\s+/, "");
    } else if (/^\s*<(h(e(a(r(d)?)?)?)?)?$|^\s*<heard>/i.test(visible)) {
      if (!final) return;
      visible = visible.replace(/^\s*<heard>/i, "");
    }
    // Hold back anything from a <remember> tag onwards
    const tagAt = visible.search(/<rem/i);
    if (tagAt >= 0) visible = visible.slice(0, tagAt);
    else if (!final) {
      const lt = visible.lastIndexOf("<");
      if (lt >= 0 && lt > visible.length - 10) visible = visible.slice(0, lt);
    }
    if (!moodHandled) {
      const m = visible.match(/^\s*\[mood:\s*(\w+)\]/i);
      if (m) {
        moodHandled = true;
        const mood = m[1].toLowerCase();
        if (MOODS.includes(mood)) { try { head.setMood(mood); } catch {} }
      } else if (visible.trim().length > 12 || final) {
        moodHandled = true;
      } else if (/^\s*\[/.test(visible)) {
        return; // wait for the tag to complete
      }
    }
    el.capBot.textContent = visible.replace(/\[mood:\s*\w+\]/gi, "").trim();
    // Speak complete sentences
    const rest = visible.slice(spokenUpTo);
    const re = /[.!?…]+["')\]]*(?=\s)|\n+/g;
    let m, start = 0;
    while ((m = re.exec(rest))) {
      const end = m.index + m[0].length;
      const chunk = rest.slice(start, end);
      if (chunk.trim().length >= 25) { speakSentence(chunk); start = end; }
    }
    spokenUpTo += start;
    if (final) {
      const tail = visible.slice(spokenUpTo);
      if (tail.trim()) speakSentence(tail);
      spokenUpTo = visible.length;
    }
  };

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId())}:streamGenerateContent?alt=sse`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": S.key },
      body: JSON.stringify(body),
      signal: abortCtl.signal,
    });
    if (!res.ok) {
      let detail = "";
      try { detail = (await res.json())?.error?.message || ""; } catch {}
      throw new Error(friendlyError(res.status, detail));
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (myGen !== generation) return;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let j;
        try { j = JSON.parse(payload); } catch { continue; }
        const parts = j?.candidates?.[0]?.content?.parts || [];
        for (const p of parts) if (p.text && !p.thought) full += p.text;
        if (j?.error) throw new Error(j.error.message || "The model returned an error.");
        thinking = false;
        flush(false);
      }
    }
    if (myGen !== generation) return;
    thinking = false;
    flush(true);

    if (!full.trim()) {
      showError("No reply came back. The model may have blocked the response, or you've hit the free-tier limit. Try again in a minute.");
      return;
    }

    // Save memories
    const remembers = [...full.matchAll(/<remember>([\s\S]*?)<\/remember>/gi)].map((m) => m[1].trim()).filter(Boolean);
    if (remembers.length) {
      const existing = S.notes.trim();
      const add = remembers.filter((r) => !existing.toLowerCase().includes(r.toLowerCase()));
      if (add.length) S.notes = (existing ? existing + "\n" : "") + add.map((r) => "- " + r).join("\n");
    }
    if (audio && userTurn.heard) { userTurn.text = userTurn.heard; delete userTurn.heard; }
    else if (audio) delete userTurn.heard;
    const clean = full.replace(/<heard>[\s\S]*?<\/heard>/gi, "").replace(/<remember>[\s\S]*?<\/remember>/gi, "").replace(/\[mood:\s*\w+\]/gi, "").trim();
    S.history.push({ role: "model", text: clean });
    if (S.history.length > 200) S.history = S.history.slice(-200);
    saveSettings();
    renderLog();
  } catch (err) {
    if (err.name === "AbortError") return;
    thinking = false;
    console.warn(err);
    showError(err.message || String(err));
    // Drop the unanswered user turn so history stays alternating
    if (S.history.at(-1)?.role === "user") { S.history.pop(); saveSettings(); renderLog(); }
    setMicState("");
    setStatus("Online");
  } finally {
    if (myGen === generation) abortCtl = null;
  }
}

function friendlyError(status, detail) {
  if (status === 400 && /api key/i.test(detail)) return "That Gemini API key doesn't look right. Check it in Settings.";
  if (status === 403) return "Gemini refused the key (403). Check that it's an AI Studio key with the Gemini API enabled.";
  if (status === 404) return `The model "${modelId()}" wasn't found. Pick another model in Settings.`;
  if (status === 429) return "You've hit the free-tier rate limit. Wait a minute and try again, or switch to Flash-Lite in Settings.";
  return `Gemini error ${status}${detail ? ": " + detail : ""}`;
}

// ---------- Settings UI ----------

function fillSettings() {
  $("s-key").value = S.key;
  const modelSel = $("s-model");
  const known = [...modelSel.options].some((o) => o.value === S.model);
  modelSel.value = known ? S.model : "custom";
  $("s-model-custom").value = S.model === "custom" ? S.modelCustom : (known ? "" : S.model);
  $("s-model-custom-wrap").hidden = modelSel.value !== "custom";

  const av = $("s-avatar");
  av.innerHTML = Object.entries(AVATARS).map(([k, a]) => `<option value="${k}">${a.label} (${a.body === "M" ? "man" : "woman"})</option>`).join("");
  av.value = S.avatar;

  $("s-engine").value = S.engine;
  $("s-voice").innerHTML = VOICES.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  $("s-voice").value = S.voice;
  $("s-voice").disabled = S.engine !== "neural";
  $("s-speed").value = S.speed;
  $("s-speed-val").textContent = `(${Number(S.speed).toFixed(2)}×)`;
  $("s-botname").value = S.botName;
  $("s-botname").placeholder = AVATARS[S.avatar].label;
  $("s-username").value = S.userName;
  $("s-persona").value = S.persona;
  $("s-notes").value = S.notes;
  $("s-lang").value = S.lang;
  $("s-stt").value = S.stt;
}

function openSettings() {
  fillSettings();
  if (!el.settings.open) el.settings.showModal();
}

async function applySettings() {
  const prevAvatar = S.avatar, prevEngine = S.engine, prevVoice = voiceId(), prevSpeed = S.speed;
  S.key = $("s-key").value.trim();
  S.model = $("s-model").value;
  S.modelCustom = $("s-model-custom").value.trim();
  S.avatar = $("s-avatar").value;
  S.engine = $("s-engine").value;
  S.voice = $("s-voice").value;
  S.speed = parseFloat($("s-speed").value) || 1;
  S.botName = $("s-botname").value.trim();
  S.userName = $("s-username").value.trim();
  S.persona = $("s-persona").value;
  S.notes = $("s-notes").value;
  S.lang = $("s-lang").value;
  S.stt = $("s-stt").value;
  saveSettings();
  el.nameLabel.textContent = botName();
  systemVoiceCache = null;

  if (!head) return;
  if (S.avatar !== prevAvatar) {
    interrupt();
    setStatus("Changing avatar…", "busy");
    try { await loadAvatar(S.avatar); setStatus("Online"); }
    catch (e) { showError("Couldn't load that avatar."); console.warn(e); }
  }
  if (S.engine === "neural") {
    if (!ttsReady) {
      setStatus("Loading neural voice…", "busy");
      const ok = await ensureTTS();
      setStatus("Online");
      if (!ok) showError("The neural voice couldn't start on this device, so I'm using the system voice.");
    } else if (voiceId() !== prevVoice || S.speed !== prevSpeed) {
      tts.setup({ voice: voiceId(), speed: S.speed });
    }
  }
  if (prevEngine !== S.engine) interrupt();
}

// ---------- Wiring ----------

function toggleKeyboard(force) {
  const show = typeof force === "boolean" ? force : el.textForm.hidden;
  el.textForm.hidden = !show;
  document.body.classList.toggle("typing", show);
  el.keyboard.setAttribute("aria-pressed", String(show));
  if (show) el.textInput.focus();
}
function syncHandsFree() {
  el.handsFree.setAttribute("aria-pressed", String(!!S.handsFree));
  saveSettings();
}

el.mic.addEventListener("click", () => {
  if (listening) { stopListening(false); return; }
  if (avatarBusy()) { interrupt(); wasBusy = false; }
  startListening();
});
el.keyboard.addEventListener("click", () => toggleKeyboard());
el.handsFree.addEventListener("click", () => {
  S.handsFree = !S.handsFree;
  syncHandsFree();
  el.hint.textContent = S.handsFree ? "Hands-free on: I'll listen again after each reply" : "Hands-free off";
  if (S.handsFree && !listening && !avatarBusy()) startListening();
});
el.textForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const t = el.textInput.value;
  el.textInput.value = "";
  send(t);
});
$("btn-settings").addEventListener("click", openSettings);
$("btn-log").addEventListener("click", () => {
  el.log.hidden = !el.log.hidden;
  if (!el.log.hidden) renderLog();
});
$("s-model").addEventListener("change", (e) => { $("s-model-custom-wrap").hidden = e.target.value !== "custom"; });
$("s-engine").addEventListener("change", (e) => { $("s-voice").disabled = e.target.value !== "neural"; });
$("s-speed").addEventListener("input", (e) => { $("s-speed-val").textContent = `(${Number(e.target.value).toFixed(2)}×)`; });
$("s-avatar").addEventListener("change", (e) => { $("s-botname").placeholder = AVATARS[e.target.value].label; });
$("btn-clear").addEventListener("click", () => {
  if (!confirm("Clear the conversation history? What it knows about you is kept.")) return;
  S.history = []; saveSettings(); renderLog();
  el.capUser.textContent = ""; el.capBot.textContent = "";
});
el.settings.addEventListener("close", applySettings);

// ---------- Start ----------

function progress(frac, text) {
  el.progressFill.style.width = `${Math.round(Math.max(0, Math.min(1, frac)) * 100)}%`;
  if (text) el.progressText.textContent = text;
}

el.btnStart.addEventListener("click", async () => {
  el.btnStart.disabled = true;
  el.progress.hidden = false;
  try {
    if (!head) await initHead();
    try { await head.audioCtx.resume(); } catch {}
    // Unlock speech synthesis on iOS with a silent utterance
    try { if ("speechSynthesis" in window) { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } } catch {}

    progress(0, "Loading avatar…");
    await loadAvatar(S.avatar, (ev) => {
      if (ev.lengthComputable) progress(0.5 * ev.loaded / ev.total, "Loading avatar…");
    });

    if (S.engine === "neural") {
      progress(0.5, "Loading neural voice (first time only, can take a minute)…");
      const ok = await ensureTTS((ev) => {
        if (ev.total > 0) progress(0.5 + 0.5 * (ev.loaded / ev.total));
      });
      if (!ok) progress(1, "Neural voice not available here, so I'll use the system voice.");
    }
    progress(1, "Ready");
    el.start.hidden = true;
    setStatus("Online");
    setMicState("");
    syncHandsFree();
    renderLog();
    if (!S.key) {
      el.capBot.textContent = "Hi! Open Settings (the gear, top right) and paste your free Gemini API key so I can think.";
      openSettings();
    } else {
      const greet = S.userName ? `Hi ${S.userName}. What can I do for you?` : "Hi! What can I do for you?";
      el.capBot.textContent = greet;
      speakSentence(greet);
    }
  } catch (err) {
    console.error(err);
    el.progressText.textContent = "Something went wrong: " + (err.message || err);
    el.btnStart.disabled = false;
  }
});

// Pause rendering when hidden to save battery
document.addEventListener("visibilitychange", () => {
  if (!head) return;
  if (document.hidden) { try { head.stop(); } catch {} }
  else { try { head.start(); head.audioCtx.resume(); } catch {} }
});

el.nameLabel.textContent = botName();
setMicState("");
