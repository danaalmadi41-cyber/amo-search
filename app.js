/* ============================================================
   DOM REFERENCES
   ============================================================ */
const homePage      = document.getElementById("homePage");
const resultsPage   = document.getElementById("resultsPage");

// Home page elements
const elderImage    = document.getElementById("elderImage");
const greetSalutation = document.getElementById("greetSalutation");
const greetDate     = document.getElementById("greetDate");
const chatInput     = document.getElementById("chatInput");
const micBtn        = document.getElementById("micBtn");
const sendBtn       = document.getElementById("sendBtn");
const speakBtn      = document.getElementById("speakBtn");
const stopBtn       = document.getElementById("stopBtn");
const homeStatus    = document.getElementById("homeStatus");
const changePicBtn  = document.getElementById("changePicBtn");
const imageInput    = document.getElementById("imageInput");

// Results page elements
const elderImage2   = document.getElementById("elderImage2");
const resInput      = document.getElementById("resInput");
const resMicBtn     = document.getElementById("resMicBtn");
const resSearchBtn  = document.getElementById("resSearchBtn");
const backBtn       = document.getElementById("backBtn");
const answerText    = document.getElementById("answerText");
const replayBtn     = document.getElementById("replayBtn");
const resStatus     = document.getElementById("resStatus");
const resMeta       = document.getElementById("resMeta");
const resultsList   = document.getElementById("resultsList");

/* ============================================================
   STATE
   ============================================================ */
const state = {
  audio: null,
  imageUrl: null,
  lastReply: "",
  customImageSrc: null,
};

/* ============================================================
   HELPERS
   ============================================================ */
function setStatus(el, msg, isError = false) {
  el.textContent = msg;
  el.style.color = isError ? "#c0392b" : "#5f6368";
}

function setSpeaking(on) {
  document.body.classList.toggle("is-speaking", on);
}

function stopSpeaking() {
  if (state.audio) {
    state.audio.pause();
    state.audio.currentTime = 0;
    state.audio = null;
  }
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  setSpeaking(false);
}

function formatDateArabic() {
  try {
    return new Intl.DateTimeFormat("ar-SA", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    }).format(new Date());
  } catch {
    const d = new Date();
    return `${d.getDate()}-${d.getMonth() + 1}-${d.getFullYear()}`;
  }
}

/* ============================================================
   SPEAK
   ============================================================ */
async function speak(text) {
  if (!text) return;
  stopSpeaking();
  try {
    const res = await fetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw new Error("server");

    const blob = await res.blob();
    const url  = URL.createObjectURL(blob);
    const audio = new Audio(url);
    state.audio = audio;

    audio.addEventListener("play",  () => setSpeaking(true));
    audio.addEventListener("ended", () => {
      setSpeaking(false);
      URL.revokeObjectURL(url);
      state.audio = null;
    });
    audio.addEventListener("error", () => setSpeaking(false));

    await audio.play();
  } catch {
    speakFallback(text);
  }
}

function speakFallback(text) {
  if (!("speechSynthesis" in window)) return;
  stopSpeaking();
  const u = new SpeechSynthesisUtterance(text);
  u.lang  = "ar-SA";
  u.rate  = 0.96;
  u.pitch = 0.93;
  const voices = window.speechSynthesis.getVoices();
  const arVoice = voices.find(v => v.lang?.startsWith("ar"));
  if (arVoice) u.voice = arVoice;
  u.onstart = () => setSpeaking(true);
  u.onend   = () => setSpeaking(false);
  u.onerror = () => setSpeaking(false);
  window.speechSynthesis.speak(u);
}

/* ============================================================
   GREETING  (runs on page load)
   ============================================================ */
async function loadGreeting() {
  try {
    const res = await fetch("/api/greeting");
    if (!res.ok) throw new Error();
    const data = await res.json();

    greetSalutation.textContent = data.period_label || "أهلاً";
    greetDate.textContent       = formatDateArabic();
    state.lastReply             = data.speak_text || data.title || "أهلاً بك في مجلس العم";

    // Auto-speak the greeting after a short delay
    setTimeout(() => speak(state.lastReply), 900);
  } catch {
    greetSalutation.textContent = new Date().getHours() < 12 ? "صباح الخير" : "مساء الخير";
    greetDate.textContent       = formatDateArabic();
    state.lastReply             = `${greetSalutation.textContent}. اليوم ${greetDate.textContent}. كيف ممكن أخدمك؟`;
    setTimeout(() => speakFallback(state.lastReply), 900);
  }
}

/* ============================================================
   NAVIGATION  (home ↔ results)
   ============================================================ */
function showHome() {
  resultsPage.hidden = true;
  homePage.hidden    = false;
}

function showResults() {
  homePage.hidden    = true;
  resultsPage.hidden = false;
}

/* ============================================================
   SEARCH
   ============================================================ */
async function doSearch(query) {
  query = (query || "").trim();
  if (!query) {
    setStatus(homeStatus, "اكتب سؤالاً أولاً.", true);
    return;
  }

  stopSpeaking();

  // Navigate to results page immediately
  resInput.value = query;
  answerText.textContent = "العم يفكر...";
  resultsList.innerHTML  = "";
  resMeta.textContent    = "";
  setStatus(resStatus, "جارٍ البحث...");
  showResults();

  try {
    const res = await fetch("/api/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    const data = await res.json();

    const items   = data.results || [];
    const reply   = items[0]?.speak_text || items[0]?.summary || "لم أجد إجابة واضحة.";
    state.lastReply = reply;

    answerText.textContent = reply;
    resMeta.textContent    = `${items.length} نتيجة`;
    setStatus(resStatus, "");

    renderResults(items);
    speak(reply);
  } catch (err) {
    const fallback = "تعذر الاتصال الآن. حاول مرة أخرى.";
    answerText.textContent = fallback;
    setStatus(resStatus, fallback, true);
  }
}

/* ============================================================
   RENDER RESULT CARDS  (Google-style)
   ============================================================ */
function renderResults(items) {
  resultsList.innerHTML = "";
  items.forEach((item, i) => {
    if (i === 0) return; // first item is shown in the answer card

    const card = document.createElement("div");
    card.className = "result-card";

    const link  = item.link  || "#";
    const title = item.title || "نتيجة";
    const snip  = item.summary || "";
    const src   = item.source || "";

    card.innerHTML = `
      <div class="result-source-line">
        <span class="result-favicon"></span>
        <span class="result-source-name">${escHtml(src)}</span>
      </div>
      <a class="result-title" href="${escHtml(link)}" target="_blank" rel="noopener noreferrer">${escHtml(title)}</a>
      <p class="result-snippet">${escHtml(snip)}</p>
    `;
    resultsList.appendChild(card);
  });
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* ============================================================
   SPEECH RECOGNITION
   ============================================================ */
function startListening(inputEl, micBtnEl, onResult) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    setStatus(homeStatus, "المتصفح لا يدعم الاستماع الصوتي.", true);
    return;
  }
  const rec = new SR();
  rec.lang             = "ar-SA";
  rec.interimResults   = false;
  rec.maxAlternatives  = 1;

  micBtnEl.classList.add("is-listening");
  setStatus(homeStatus, "أنا أستمع... تكلّم.");

  rec.onresult = (e) => {
    const t = e.results?.[0]?.[0]?.transcript?.trim() || "";
    if (t) { inputEl.value = t; onResult(t); }
  };
  rec.onerror = () => setStatus(homeStatus, "لم أسمعك. حاول مرة أخرى.", true);
  rec.onend   = () => micBtnEl.classList.remove("is-listening");
  rec.start();
}

/* ============================================================
   IMAGE UPLOAD
   ============================================================ */
function applyImage(file) {
  if (state.customImageSrc) URL.revokeObjectURL(state.customImageSrc);
  state.customImageSrc = URL.createObjectURL(file);
  elderImage.src  = state.customImageSrc;
  elderImage2.src = state.customImageSrc;
  setStatus(homeStatus, "تم تحديث صورة العم.");
}

/* ============================================================
   EVENT LISTENERS
   ============================================================ */
// Home page
sendBtn.addEventListener("click", () => doSearch(chatInput.value));
chatInput.addEventListener("keydown", (e) => { if (e.key === "Enter") doSearch(chatInput.value); });
micBtn.addEventListener("click", () => startListening(chatInput, micBtn, doSearch));
speakBtn.addEventListener("click", () => speak(state.lastReply));
stopBtn.addEventListener("click", () => { stopSpeaking(); setStatus(homeStatus, "توقف الكلام."); });
changePicBtn.addEventListener("click", () => imageInput.click());
imageInput.addEventListener("change", (e) => { const f = e.target.files?.[0]; if (f) applyImage(f); });

// Results page
backBtn.addEventListener("click", showHome);
resSearchBtn.addEventListener("click", () => doSearch(resInput.value));
resInput.addEventListener("keydown", (e) => { if (e.key === "Enter") doSearch(resInput.value); });
resMicBtn.addEventListener("click", () => startListening(resInput, resMicBtn, doSearch));
replayBtn.addEventListener("click", () => speak(state.lastReply));

window.addEventListener("beforeunload", stopSpeaking);

/* ============================================================
   INIT
   ============================================================ */
loadGreeting();
