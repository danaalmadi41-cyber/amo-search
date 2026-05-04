from __future__ import annotations

import asyncio
import html
import os
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus

import edge_tts
import feedparser
import requests
from flask import Flask, jsonify, request, send_file, send_from_directory

try:
    from openai import OpenAI
except Exception:
    OpenAI = None


BASE_DIR = Path(__file__).resolve().parent
AUDIO_DIR = BASE_DIR / "generated_audio"
AUDIO_DIR.mkdir(exist_ok=True)
os.environ.setdefault("PYTHONPYCACHEPREFIX", str(BASE_DIR / ".pycache"))


def sanitize_proxy_env() -> None:
    bad_markers = {"127.0.0.1:9", "http://127.0.0.1:9", "https://127.0.0.1:9"}
    for key in [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "GIT_HTTP_PROXY",
        "GIT_HTTPS_PROXY",
    ]:
        value = os.getenv(key, "").strip()
        if value in bad_markers:
            os.environ.pop(key, None)


sanitize_proxy_env()


def env_flag(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def load_dotenv_file() -> None:
    env_path = BASE_DIR / ".env"
    if not env_path.exists():
        return

    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip())


load_dotenv_file()

app = Flask(__name__, static_folder=str(BASE_DIR), static_url_path="")

OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "").strip()
OPENAI_MODEL = os.getenv("OPENAI_MODEL", "gpt-4.1-mini")
GOOGLE_API_KEY = os.getenv("GOOGLE_API_KEY", "").strip()
GOOGLE_CSE_ID = os.getenv("GOOGLE_CSE_ID", "").strip()
HTTP = requests.Session()
HTTP.trust_env = False
HTTP.headers.update({"User-Agent": "Mozilla/5.0"})


def today_greeting() -> dict[str, str]:
    now = datetime.now()
    period_label = "صباح الخير" if now.hour < 12 else "مساء الخير"
    date_text = f"{now.day}-{now.month}-{now.year}"
    title = f"{period_label}، اليوم تاريخ {date_text}، ماذا تريد؟"
    summary = "أنا العم أبو ناصر. اسألني عن الأخبار أو أي موضوع، وسأبحث لك وأرد عليك من هذا المجلس."
    speak_text = f"{period_label}. اليوم تاريخ {date_text}. ماذا تريد؟ أساعدك اليوم."
    return {
        "title": title,
        "summary": summary,
        "source": "التحية اليومية",
        "speak_text": speak_text,
        "period_label": period_label,
        "date_text": date_text,
    }


def iso_now() -> str:
    return datetime.now().isoformat()


def detect_mode(query: str, requested_mode: str) -> str:
    if requested_mode in {"news", "web"}:
        return requested_mode

    lowered = query.lower()
    triggers = ["خبر", "أخبار", "الاخبار", "اليوم", "news", "عاجل", "مايو", "may"]
    return "news" if any(trigger in lowered for trigger in triggers) else "web"


def clean_title(title: str) -> str:
    title = html.unescape(title or "")
    title = " ".join(title.split())
    if " - " in title:
        return title.rsplit(" - ", 1)[0].strip()
    return title.strip()


def source_from_title(title: str) -> str:
    if " - " in title:
        return title.rsplit(" - ", 1)[-1].strip()
    return "مصدر خبري"


def summarize_fallback(query: str, results: list[dict[str, Any]], mode: str) -> str:
    if not results:
        return f"بحثت عن {query} لكنني لم أجد نتائج مناسبة الآن."

    first = results[0]
    intro = "هذا أبرز ما وجدته لك" if mode == "web" else "هذا أبرز خبر وجدته لك اليوم"
    pieces = [intro, first["title"]]

    if first.get("summary"):
        pieces.append(first["summary"])

    if len(results) > 1:
        pieces.append(f"ويوجد أيضاً {len(results) - 1} نتائج إضافية في القائمة الجانبية.")

    return ". ".join(piece.strip().rstrip(".") for piece in pieces if piece).strip() + "."


def build_speak_text(query: str, results: list[dict[str, Any]], mode: str) -> str:
    ai_text = summarize_with_openai(query, results, mode)
    if ai_text:
        return ai_text
    return summarize_fallback(query, results, mode)


def chat_reply_with_openai(message: str) -> str | None:
    if not OPENAI_API_KEY or OpenAI is None:
        return None

    try:
        client = OpenAI(api_key=OPENAI_API_KEY)
        prompt = (
            "أنت العم أبو ناصر، رجل عربي كبير يجلس في مجلس تراثي. "
            "تحدث بلطف وبساطة وبالعربية، واجب عن سؤال المستخدم بشكل مباشر وقصير ومفيد. "
            "إذا كان السؤال يحتاج معلومة حديثة جداً ولم تكن متأكدًا فقل ذلك بصراحة."
            f" سؤال المستخدم: {message}"
        )
        response = client.responses.create(
            model=OPENAI_MODEL,
            input=prompt,
            temperature=0.7,
            max_output_tokens=260,
        )
        text = (response.output_text or "").strip()
        return text or None
    except Exception:
        return None


def fallback_chat_reply(message: str) -> str:
    mode = detect_mode(message, "auto")
    try:
        results = search_news(message) if mode == "news" else search_web(message)
        if not results:
            return "بحثت لك، لكن لم أجد جواباً واضحاً الآن."
        return build_speak_text(message, results, mode)
    except Exception:
        return "أعتذر، لم أستطع الوصول للمعلومة الآن. حاول مرة أخرى بعد قليل."


def summarize_with_openai(query: str, results: list[dict[str, Any]], mode: str) -> str | None:
    if not OPENAI_API_KEY or OpenAI is None or not results:
        return None

    try:
        client = OpenAI(api_key=OPENAI_API_KEY)
        compact_results = [
            {
                "title": item["title"],
                "summary": item["summary"],
                "source": item["source"],
            }
            for item in results[:4]
        ]
        prompt = (
            "أنت راوٍ عربي كبير في مجلس تراثي. "
            "حوّل نتائج البحث إلى رد عربي واضح ودافئ ومختصر، "
            "كأن الشخصية في الصورة تتكلم. "
            "لا تبالغ، لا تختلق معلومات، وابق قريباً من النتائج فقط. "
            f"نوع السؤال: {mode}. "
            f"سؤال المستخدم: {query}. "
            f"النتائج: {compact_results}"
        )

        response = client.responses.create(
            model=OPENAI_MODEL,
            input=prompt,
            temperature=0.6,
            max_output_tokens=220,
        )
        text = (response.output_text or "").strip()
        return text or None
    except Exception:
        return None


def google_news_url(query: str) -> str:
    cleaned = query.strip()
    if not cleaned or cleaned == "أخبار اليوم":
        return "https://news.google.com/rss?hl=ar&gl=SA&ceid=SA:ar"

    return (
        "https://news.google.com/rss/search?q="
        f"{quote_plus(f'{cleaned} when:1d')}&hl=ar&gl=SA&ceid=SA:ar"
    )


def parse_news_results(feed_text: str) -> list[dict[str, Any]]:
    parsed = feedparser.parse(feed_text)
    items: list[dict[str, Any]] = []

    for entry in parsed.entries[:8]:
        raw_title = getattr(entry, "title", "") or ""
        title = clean_title(raw_title)
        if not title:
            continue

        summary = title if len(title) <= 180 else f"{title[:180]}..."
        items.append(
            {
                "title": title,
                "summary": summary,
                "source": source_from_title(raw_title),
                "date": getattr(entry, "published", "") or iso_now(),
                "link": getattr(entry, "link", "") or "#",
            }
        )

    return items


def search_news(query: str) -> list[dict[str, Any]]:
    if GOOGLE_API_KEY and GOOGLE_CSE_ID:
        return search_google_custom(query)

    response = HTTP.get(
        google_news_url(query),
        timeout=20,
    )
    response.raise_for_status()
    return parse_news_results(response.text)


def flatten_related_topics(topics: list[dict[str, Any]]) -> list[dict[str, Any]]:
    flattened: list[dict[str, Any]] = []
    for item in topics:
        if item.get("Text"):
            flattened.append(item)
        else:
            flattened.extend(item.get("Topics", []))
    return flattened


def search_web(query: str) -> list[dict[str, Any]]:
    if GOOGLE_API_KEY and GOOGLE_CSE_ID:
        return search_google_custom(query)

    response = HTTP.get(
        "https://api.duckduckgo.com/",
        params={
            "q": query,
            "format": "json",
            "no_html": 1,
            "no_redirect": 1,
            "kl": "sa-ar",
        },
        timeout=20,
    )
    response.raise_for_status()
    data = response.json()

    results: list[dict[str, Any]] = []
    if data.get("AbstractText"):
        results.append(
            {
                "title": data.get("Heading") or query,
                "summary": data["AbstractText"],
                "source": "DuckDuckGo",
                "date": iso_now(),
                "link": data.get("AbstractURL") or "#",
            }
        )

    for item in flatten_related_topics(data.get("RelatedTopics", []))[:6]:
        text = item.get("Text", "").strip()
        if not text:
            continue
        title = text.split(" - ")[0].strip()
        results.append(
            {
                "title": title or query,
                "summary": text,
                "source": "DuckDuckGo",
                "date": iso_now(),
                "link": item.get("FirstURL") or "#",
            }
        )

    if results:
        return results

    return [
        {
            "title": f"لم أجد جواباً مختصراً عن: {query}",
            "summary": "يمكنك فتح البحث الكامل من الزر المجاور لرؤية نتائج أوسع.",
            "source": "بحث ويب",
            "date": iso_now(),
            "link": f"https://www.google.com/search?q={quote_plus(query)}",
        }
    ]


def search_google_custom(query: str) -> list[dict[str, Any]]:
    response = HTTP.get(
        "https://www.googleapis.com/customsearch/v1",
        params={
            "key": GOOGLE_API_KEY,
            "cx": GOOGLE_CSE_ID,
            "q": query,
            "hl": "ar",
            "safe": "active",
            "num": 6,
        },
        timeout=20,
    )
    response.raise_for_status()
    data = response.json()

    items = data.get("items", [])
    results: list[dict[str, Any]] = []
    for item in items:
        title = clean_title(item.get("title", ""))
        snippet = html.unescape((item.get("snippet") or "").strip())
        if not title and not snippet:
            continue
        results.append(
            {
                "title": title or query,
                "summary": snippet or "وجدت لك نتيجة من Google.",
                "source": item.get("displayLink") or "Google",
                "date": iso_now(),
                "link": item.get("link") or "#",
            }
        )

    if results:
        return results

    return [
        {
            "title": f"لم أجد نتائج مباشرة عن: {query}",
            "summary": "يمكنك فتح Google من الزر في الواجهة لرؤية نتائج أوسع.",
            "source": "Google",
            "date": iso_now(),
            "link": f"https://www.google.com/search?q={quote_plus(query)}",
        }
    ]


def fallback_results_for_error(query: str, mode: str, error_text: str) -> list[dict[str, Any]]:
    title = f"تعذر الوصول للمصادر الخارجية الآن"
    summary = (
        f"بحثت عن: {query}. لكن الاتصال الخارجي لم يكتمل حالياً. "
        "يمكنك إعادة المحاولة أو فتح Google من الزر داخل الصفحة."
    )
    speak_text = (
        f"عذراً. حاولت البحث عن {query} لكن الاتصال الخارجي غير متاح الآن. "
        "أعد المحاولة بعد قليل أو افتح جوجل مباشرة."
    )
    return [
        {
            "title": title,
            "summary": summary,
            "source": "وضع احتياطي",
            "date": iso_now(),
            "link": f"https://www.google.com/search?q={quote_plus(query)}",
            "speak_text": speak_text,
            "debug_error": error_text,
        }
    ]


async def generate_speech_file(text: str, voice: str = "ar-SA-HamedNeural") -> Path:
    filename = f"{uuid.uuid4().hex}.mp3"
    filepath = AUDIO_DIR / filename
    communicate = edge_tts.Communicate(text, voice)
    await communicate.save(str(filepath))
    return filepath


@app.get("/")
def root() -> Any:
    return send_from_directory(BASE_DIR, "index.html")


@app.get("/assets/<path:filename>")
def assets(filename: str) -> Any:
    return send_from_directory(BASE_DIR / "assets", filename)


@app.get("/styles.css")
def styles() -> Any:
    return send_from_directory(BASE_DIR, "styles.css")


@app.get("/app.js")
def script() -> Any:
    return send_from_directory(BASE_DIR, "app.js")


@app.get("/api/health")
def health() -> Any:
    return jsonify(
        {
            "ok": True,
            "openai_enabled": bool(OPENAI_API_KEY),
            "audio_engine": "edge-tts",
            "google_search_enabled": bool(GOOGLE_API_KEY and GOOGLE_CSE_ID),
        }
    )


@app.get("/api/greeting")
def greeting() -> Any:
    return jsonify(today_greeting())


@app.post("/api/search")
def api_search() -> Any:
    payload = request.get_json(silent=True) or {}
    query = str(payload.get("query", "")).strip() or "أخبار اليوم"
    requested_mode = str(payload.get("mode", "auto")).strip().lower()
    mode = detect_mode(query, requested_mode)

    try:
        results = search_news(query) if mode == "news" else search_web(query)
        if not results:
            results = fallback_results_for_error(query, mode, "empty-results")
        speech_text = build_speak_text(query, results, mode)
        if results:
            results[0]["summary"] = speech_text
            results[0]["speak_text"] = speech_text

        if OPENAI_API_KEY:
            message = f"تم جلب {len(results)} نتائج مع تحسين الصياغة بالذكاء الاصطناعي."
        else:
            message = f"تم جلب {len(results)} نتائج بوضع التلخيص المحلي."

        return jsonify(
            {
                "ok": True,
                "query": query,
                "mode": mode,
                "results": results,
                "message": message,
            }
        )
    except Exception as exc:
        results = fallback_results_for_error(query, mode, str(exc))
        return jsonify(
            {
                "ok": False,
                "query": query,
                "mode": mode,
                "results": results,
                "message": "تعذر تنفيذ البحث الخارجي حالياً، فتم عرض رد احتياطي داخل الصفحة.",
            }
        )


@app.post("/api/chat")
def api_chat() -> Any:
    payload = request.get_json(silent=True) or {}
    message = str(payload.get("message", "")).strip()
    if not message:
        return jsonify({"ok": False, "message": "الرسالة فارغة."}), 400

    reply = chat_reply_with_openai(message) or fallback_chat_reply(message)
    return jsonify(
        {
            "ok": True,
            "reply": reply,
            "speak_text": reply,
        }
    )


@app.post("/api/speak")
def api_speak() -> Any:
    payload = request.get_json(silent=True) or {}
    text = str(payload.get("text", "")).strip()
    if not text:
        return jsonify({"ok": False, "message": "النص المطلوب للصوت فارغ."}), 400

    try:
        filepath = asyncio.run(generate_speech_file(text))
        return send_file(filepath, mimetype="audio/mpeg", as_attachment=False)
    except Exception as exc:
        return jsonify({"ok": False, "message": f"تعذر توليد الصوت: {exc}"}), 502


if __name__ == "__main__":
    host = os.getenv("HOST", "0.0.0.0").strip() or "0.0.0.0"
    port = int(os.getenv("PORT", "5000"))
    debug = env_flag("FLASK_DEBUG", default=False)
    app.run(debug=debug, host=host, port=port)
