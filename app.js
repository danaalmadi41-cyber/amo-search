const avatarCard = document.getElementById("avatarCard");
const elderImage = document.getElementById("elderImage");
const imageInput = document.getElementById("imageInput");
const speakButton = document.getElementById("speakButton");
const stopButton = document.getElementById("stopButton");
const micButton = document.getElementById("micButton");
const sendButton = document.getElementById("sendButton");
const chatInput = document.getElementById("chatInput");
const chatBubble = document.getElementById("chatBubble");
const welcomeTitle = document.getElementById("welcomeTitle");
const welcomeText = document.getElementById("welcomeText");
const statusMessage = document.getElementById("statusMessage");

const fallbackGreeting = {
  title: "صباح الخير، ماذا تريد أن أساعدك اليوم؟",
  summary: "أنا العم أبو ناصر، موجود هنا وأتكلم معك وقت ما تريد.",
  speak_text: "صباح الخير. ماذا تريد أن أساعدك اليوم؟"
};

const state = {
  audio: null,
  imageUrl: null,
  greeting: fallbackGreeting,
  lastReply: fallbackGreeting.speak_text
};

function setStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.style.color = isError ? "#a64a1f" : "#7a563d";
}

function stopSpeaking() {
  if (state.audio) {
    state.audio.pause();
    state.audio.currentTime = 0;
    state.audio = null;
  }

  if ("speechSynthesis" in window) {
    window.speechSynthesis.cancel();
  }

  avatarCard.classList.remove("is-speaking");
}

function speakWithBrowser(text) {
  if (!("speechSynthesis" in window)) {
    throw new Error("هذا المتصفح لا يدعم نطق المتصفح.");
  }

  stopSpeaking();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "ar-SA";
  utterance.rate = 0.97;
  utterance.pitch = 0.95;

  const voices = window.speechSynthesis.getVoices();
  const arabicVoice = voices.find((voice) => voice.lang?.startsWith("ar"));
  if (arabicVoice) {
    utterance.voice = arabicVoice;
  }

  utterance.onstart = () => avatarCard.classList.add("is-speaking");
  utterance.onend = () => avatarCard.classList.remove("is-speaking");
  utterance.onerror = () => avatarCard.classList.remove("is-speaking");

  window.speechSynthesis.speak(utterance);
}

async function playGreeting() {
  const text = state.lastReply || state.greeting.speak_text || fallbackGreeting.speak_text;

  try {
    stopSpeaking();
    setStatus("جارٍ تشغيل صوت العم...");

    const response = await fetch("/api/speak", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text })
    });

    if (!response.ok) {
      throw new Error("تعذر توليد الصوت من الخادم.");
    }

    const blob = await response.blob();
    const audioUrl = URL.createObjectURL(blob);
    const audio = new Audio(audioUrl);
    state.audio = audio;

    audio.addEventListener("play", () => avatarCard.classList.add("is-speaking"));
    audio.addEventListener("ended", () => {
      avatarCard.classList.remove("is-speaking");
      URL.revokeObjectURL(audioUrl);
      state.audio = null;
    });
    audio.addEventListener("error", () => {
      avatarCard.classList.remove("is-speaking");
      setStatus("حصل خطأ أثناء تشغيل الصوت.", true);
    });

    await audio.play();
    setStatus("العم يتكلم الآن.");
  } catch (error) {
    try {
      speakWithBrowser(text);
      setStatus("تم تشغيل صوت المتصفح كبديل.");
    } catch {
      setStatus(error.message || "تعذر تشغيل الصوت.", true);
    }
  }
}

async function loadGreeting() {
  try {
    const response = await fetch("/api/greeting");
    if (!response.ok) {
      throw new Error("تعذر جلب التحية.");
    }

    const payload = await response.json();
    state.greeting = payload;
    state.lastReply = payload.speak_text || fallbackGreeting.speak_text;
    welcomeTitle.textContent = payload.title || fallbackGreeting.title;
    welcomeText.textContent = payload.summary || fallbackGreeting.summary;
    chatBubble.textContent = payload.summary || fallbackGreeting.summary;
    setStatus("العم جاهز.");
  } catch {
    welcomeTitle.textContent = fallbackGreeting.title;
    welcomeText.textContent = fallbackGreeting.summary;
    chatBubble.textContent = fallbackGreeting.summary;
    setStatus("تم تشغيل التحية الافتراضية.");
  }
}

async function sendChat(message = chatInput.value.trim()) {
  const finalMessage = message.trim();
  if (!finalMessage) {
    setStatus("اكتب رسالة أو استخدم المايك أولاً.", true);
    return;
  }

  chatInput.value = finalMessage;
  stopSpeaking();
  setStatus("العم يفكر الآن...");
  chatBubble.textContent = "جارٍ تجهيز الرد...";

  try {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: finalMessage })
    });

    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.message || "تعذر تجهيز الرد.");
    }

    const replyText = payload.reply || "لم أستطع تجهيز الرد الآن.";
    chatBubble.textContent = replyText;
    state.lastReply = payload.speak_text || replyText;
    setStatus("تم تجهيز الرد.");
    playGreeting();
  } catch (error) {
    chatBubble.textContent = "تعذر تجهيز الرد الآن. جرّب مرة أخرى.";
    setStatus(error.message || "تعذر تجهيز الرد.", true);
  }
}

function startListening() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    setStatus("هذا المتصفح لا يدعم الاستماع الصوتي المباشر.", true);
    return;
  }

  const recognition = new SpeechRecognition();
  recognition.lang = "ar-SA";
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  micButton.classList.add("is-listening");
  setStatus("أنا أستمع الآن... تكلّم.");

  recognition.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript?.trim() || "";
    if (transcript) {
      chatInput.value = transcript;
      sendChat(transcript);
    }
  };

  recognition.onerror = () => {
    setStatus("لم أسمعك بوضوح. حاول مرة أخرى.", true);
  };

  recognition.onend = () => {
    micButton.classList.remove("is-listening");
  };

  recognition.start();
}

function applyImage(file) {
  if (state.imageUrl) {
    URL.revokeObjectURL(state.imageUrl);
  }

  state.imageUrl = URL.createObjectURL(file);
  elderImage.src = state.imageUrl;
  setStatus("تم تحديث صورة العم.");
}

imageInput.addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (file) {
    applyImage(file);
  }
});

speakButton.addEventListener("click", playGreeting);
stopButton.addEventListener("click", () => {
  stopSpeaking();
  setStatus("تم إيقاف الكلام.");
});
sendButton.addEventListener("click", () => sendChat());
micButton.addEventListener("click", startListening);
chatInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    sendChat();
  }
});

window.addEventListener("beforeunload", stopSpeaking);

loadGreeting();
