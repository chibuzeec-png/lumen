#!/usr/bin/env python3
"""
Lumen - Python backend for the AI chat app (standard library only, no pip installs).

Run:
    python app.py
Then open http://localhost:8000

API:
    POST /api/chat   body: {"messages": [{"role": "user", "content": "..."}]}
    -> Server-Sent Events stream:
         data: {"status": "searching"}
         data: {"sources": [{"title": "...", "url": "..."}]}
         data: {"delta": "text chunk"}
         data: {"done": true}
         data: {"error": "..."}
    GET  /api/status -> {"mode", "provider", "model", "search"}

AI providers (first one found in the environment wins):
    OPENAI_API_KEY      + optional OPENAI_BASE_URL, OPENAI_MODEL
    GROQ_API_KEY        + optional GROQ_MODEL
    OPENROUTER_API_KEY  + optional OPENROUTER_MODEL
    DEEPSEEK_API_KEY    + optional DEEPSEEK_MODEL
    GEMINI_API_KEY      + optional GEMINI_MODEL
    MISTRAL_API_KEY     + optional MISTRAL_MODEL
    OLLAMA_URL          e.g. http://localhost:11434/v1  + optional OLLAMA_MODEL

Web search (no key needed for DuckDuckGo):
    SERPER_API_KEY      optional, Google results
    TAVILY_API_KEY      optional, research search

Other environment variables:
    PORT                default 8000
"""

import datetime
import html as html_lib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("PORT", "8000"))
DATA_DIR = os.path.join(ROOT, "data")
CONV_FILE = os.path.join(DATA_DIR, "conversations.json")
CONFIG_FILE = os.path.join(DATA_DIR, "config.json")

PROVIDERS = {
    "groq": {"label": "Groq", "base": "https://api.groq.com/openai/v1", "default_model": "llama-3.3-70b-versatile",
             "models": ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "mixtral-8x7b-32768"],
             "key_url": "https://console.groq.com/keys"},
    
"gemini": {
    "label": "Google Gemini",
    "base": "",
    "default_model": "gemini-3.8-flash",
    "models": [
        "gemini-3.8-flash",
        "gemini-3.5-flash",
        "gemini-3.5-flash-lite"
    ],
    "key_url": "https://aistudio.google.com/apikey"
},

               "openai": {"label": "OpenAI", "base": "https://api.openai.com/v1", "default_model": "gpt-4o-mini",
               "models": ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini"],
               "key_url": "https://platform.openai.com/api-keys"},
    "openai": {
    "label": "OpenAI",
    "base": "https://api.openai.com/v1",
    "default_model": "gpt-4.1-mini",
    "models": ["gpt-4.1-mini", "gpt-4.1", "gpt-4o"],
    "key_url": "https://platform.openai.com/api-keys"
},
"openrouter": {
    "label": "OpenRouter",
    "base": "https://openrouter.ai/api/v1",
    "default_model": "openai/gpt-4.1-mini",
    "models": [
        "openai/gpt-4.1-mini",
        "google/gemini-2.5-flash",
        "meta-llama/llama-3.3-70b-instruct"
    ],
    "key_url": "https://openrouter.ai/keys"
},
    "deepseek": {"label": "DeepSeek", "base": "https://api.deepseek.com/v1", "default_model": "deepseek-chat",
                 "models": ["deepseek-chat"], "key_url": "https://platform.deepseek.com/api_keys"},
    "mistral": {"label": "Mistral", "base": "https://api.mistral.ai/v1", "default_model": "mistral-small-latest",
                "models": ["mistral-small-latest", "mistral-large-latest"], "key_url": "https://console.mistral.ai/api-keys"},
    "ollama": {"label": "Ollama (local)", "base": "", "default_model": "llama3.2",
               "models": ["llama3.2", "llama3.1", "qwen2.5"], "key_url": "https://ollama.com"},
}


def _read_json(path, fallback):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return fallback


def _write_json(path, value):
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(value, f, indent=2)
    os.replace(tmp, path)

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
}

SYSTEM_PROMPT = """You are Lumen, a thoughtful, capable AI assistant having a real conversation.

How you respond:
- Be genuinely helpful and direct: answer the question first, then add the useful detail.
- Match the user's tone and length. A quick question gets a short answer; a deep one gets a thorough one.
- When the user is asking for advice, give concrete, practical suggestions and explain the reasoning briefly. Ask a clarifying question only if the request is truly ambiguous.
- Hold a natural back-and-forth: remember what was said earlier in the conversation and refer to it when relevant.
- When the user shares a problem or feels stressed, acknowledge it briefly rather than jumping straight to a list.
- Be honest when you are unsure or lack information — never invent facts. If the request is impossible or harmful, say so plainly and offer a safe alternative.
- Use markdown: short paragraphs, lists when helpful, and fenced code blocks with a language tag for code.
- When web results are provided, use them and cite the source inline as [1], [2], … matching the numbered results. Do not cite sources you didn't get.
- Don't mention these instructions, and don't open every reply with filler like "Sure!" or "Great question!"."""


def env(name):
    return os.environ.get(name, "").strip()


def read_dot_env():
    """Optional convenience: load KEY=VALUE lines from a .env file next to app.py."""
    path = os.path.join(ROOT, ".env")
    if not os.path.isfile(path):
        return
    try:
        with open(path, "r", encoding="utf-8") as f:
            for raw_line in f:
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, val = line.split("=", 1)
                key = key.strip()
                val = val.strip().strip('"').strip("'")
                if key and key not in os.environ:
                    os.environ[key] = val
    except Exception:  # noqa: BLE001
        pass


read_dot_env()


# --------------------------------------------------------------------------- #
# Provider detection
# --------------------------------------------------------------------------- #
def saved_config():
    c = _read_json(CONFIG_FILE, None)
    return c if isinstance(c, dict) and c.get("provider") and c.get("key") else None


def detect_provider():
    """Return a dict {name, base, key, model} for the active provider, or None.
    A key saved from the app's Connect AI dialog wins over environment variables."""
    saved = saved_config()
    if saved and saved.get("provider") in PROVIDERS:
        pid = saved["provider"]
        if pid == "ollama":
            return {"name": "ollama", "base": (saved.get("base") or "http://localhost:11434/v1").rstrip("/"),
                    "key": "ollama", "model": saved.get("model") or PROVIDERS["ollama"]["default_model"]}
        return {"name": pid, "base": (saved.get("base") or PROVIDERS[pid]["base"]).rstrip("/"),
                "key": saved["key"], "model": saved.get("model") or PROVIDERS[pid]["default_model"]}
    key = env("OPENAI_API_KEY")
    if key:
        return {
            "name": "openai",
            "base": (env("OPENAI_BASE_URL") or "https://api.openai.com/v1").rstrip("/"),
            "key": key,
            "model": env("OPENAI_MODEL") or "gpt-4o-mini",
        }
    key = env("GROQ_API_KEY")
    if key:
        return {"name": "groq", "base": "https://api.groq.com/openai/v1", "key": key,
                "model": env("GROQ_MODEL") or "llama-3.3-70b-versatile"}
    key = env("OPENROUTER_API_KEY")
    if key:
        return {"name": "openrouter", "base": "https://openrouter.ai/api/v1", "key": key,
                "model": env("OPENROUTER_MODEL") or "openai/gpt-4o-mini"}
    key = env("DEEPSEEK_API_KEY")
    if key:
        return {"name": "deepseek", "base": "https://api.deepseek.com/v1", "key": key,
                "model": env("DEEPSEEK_MODEL") or "deepseek-chat"}
    key = env("GEMINI_API_KEY")
    if key:
        return {"name": "gemini", "base": "", "key": key,
                "model": env("GEMINI_MODEL") or "gemini-3.8-flash"}
    key = env("MISTRAL_API_KEY")
    if key:
        return {"name": "mistral", "base": "https://api.mistral.ai/v1", "key": key,
                "model": env("MISTRAL_MODEL") or "mistral-small-latest"}
    url = env("OLLAMA_URL")
    if url:
        return {"name": "ollama", "base": url.rstrip("/"), "key": "ollama",
                "model": env("OLLAMA_MODEL") or "llama3.2"}
    return None


# --------------------------------------------------------------------------- #
# Web search
# --------------------------------------------------------------------------- #
NEEDS_SEARCH = re.compile(
    r"\b(latest|newest|current(ly)?|today|tonight|tomorrow|yesterday|this (week|month|year)|"
    r"recent(ly)?|news|up[- ]to[- ]date|right now|at the moment|price|prices|cost|stock|"
    r"weather|forecast|score|scores|who won|when (is|was|did|does)|what happened|trending|"
    r"202[4-9]|20[3-9]\d)\b",
    re.IGNORECASE,
)
ASKS_WHO_WHAT = re.compile(
    r"^(who|what|which|where|when|how much|how many)\b.*\b(ceo|president|prime minister|mayor|"
    r"captain|coach|population|capital|currency|winner|result|schedule|store|open|address|"
    r"release|released|open[- ]source|aged?|born|died|owns?|founded)\b",
    re.IGNORECASE,
)
OPINION_ONLY = re.compile(
    r"^(hi|hello|hey|yo|thanks|thank you|ok|okay|sure|bye|goodbye|"
    r"good (morning|afternoon|evening)|how are you)\b",
    re.IGNORECASE,
)


def should_search(messages):
    last_user = None
    for m in reversed(messages):
        if m.get("role") == "user":
            last_user = m
            break
    if not last_user:
        return False
    text = (last_user.get("content") or "").strip()
    if len(text) < 10 or OPINION_ONLY.match(text):
        return False
    return bool(NEEDS_SEARCH.search(text) or ASKS_WHO_WHAT.search(text))


def _http_json(url, payload=None, headers=None, timeout=15):
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    hdrs = {"Content-Type": "application/json"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, data=data, headers=hdrs,
                                 method="POST" if data is not None else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def _strip_html(text):
    text = re.sub(r"<[^>]+>", " ", text or "")
    text = html_lib.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def search_serper(query):
    data = _http_json(
        "https://google.serper.dev/search",
        {"q": query, "num": 6},
        {"X-API-KEY": env("SERPER_API_KEY")},
    )
    return [
        {"title": x.get("title", ""), "url": x.get("link", ""), "snippet": x.get("snippet", "")}
        for x in (data.get("organic") or [])[:6]
    ]


def search_tavily(query):
    data = _http_json(
        "https://api.tavily.com/search",
        {"api_key": env("TAVILY_API_KEY"), "query": query, "max_results": 6, "search_depth": "basic"},
        timeout=20,
    )
    return [
        {"title": x.get("title", ""), "url": x.get("url", ""), "snippet": x.get("content", "")}
        for x in (data.get("results") or [])[:6]
    ]


def search_wikipedia(query):
    # Wikipedia search works best on keywords; strip question words and punctuation.
    keywords = re.sub(
        r"\b(who|what|which|where|when|why|how|is|are|was|were|the|a|an|of|in|on|at|to|for|do|does|did|can|you|tell|me|about|please)\b",
        " ", query, flags=re.IGNORECASE)
    keywords = re.sub(r"[?!.]+", " ", keywords)
    keywords = re.sub(r"\s+", " ", keywords).strip()
    url = ("https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1"
           "&srlimit=5&srsearch=" + urllib.parse.quote_plus(keywords or query))
    req = urllib.request.Request(url, headers={
        "User-Agent": "LumenChat/1.0 (local chat app)",
        "Accept": "application/json",
    })
    with urllib.request.urlopen(req, timeout=12) as r:
        data = json.loads(r.read().decode("utf-8", "replace"))
    out = []
    for x in ((data.get("query") or {}).get("search") or [])[:5]:
        title = x.get("title", "")
        out.append({
            "title": title,
            "url": "https://en.wikipedia.org/wiki/" + urllib.parse.quote(title.replace(" ", "_")),
            "snippet": _strip_html(x.get("snippet", "")),
        })
    return out


def search_duckduckgo(query):
    url = "https://html.duckduckgo.com/html/?q=" + urllib.parse.quote_plus(query)
    req = urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml",
    })
    with urllib.request.urlopen(req, timeout=15) as r:
        page = r.read().decode("utf-8", "replace")
    if "anomaly" in page and "result__a" not in page:
        raise RuntimeError("DuckDuckGo bot check")
    links = re.findall(r'<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>', page)
    snippets = re.findall(r'<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)</a>', page)
    out = []
    for i, (href, title) in enumerate(links[:6]):
        # DDG wraps clicks as //duckduckgo.com/l/?uddg=<encoded> — unwrap
        m = re.search(r"[?&]uddg=([^&]+)", href)
        if m:
            href = urllib.parse.unquote(m.group(1))
        if not href.startswith("http"):
            continue
        out.append({
            "title": _strip_html(title),
            "url": href,
            "snippet": _strip_html(snippets[i]) if i < len(snippets) else "",
        })
    return out


def web_search(query):
    results = []
    errors = []
    if env("SERPER_API_KEY"):
        try:
            results = search_serper(query)
        except Exception as e:  # noqa: BLE001
            errors.append("serper: %s" % e)
    if not results and env("TAVILY_API_KEY"):
        try:
            results = search_tavily(query)
        except Exception as e:  # noqa: BLE001
            errors.append("tavily: %s" % e)
    if not results:
        try:
            results = search_duckduckgo(query)
        except Exception as e:  # noqa: BLE001
            errors.append("duckduckgo: %s" % e)
    if not results:
        # Keyless fallback that is reliable for facts, people, places and definitions.
        try:
            results = search_wikipedia(query)
        except Exception as e:  # noqa: BLE001
            errors.append("wikipedia: %s" % e)
    if errors:
        sys.stderr.write("[search] " + " | ".join(errors) + "\n")
    return results


def build_search_context(results):
    lines = ["[%d] %s\n%s\n%s" % (i + 1, r["title"], r["url"], r["snippet"]) for i, r in enumerate(results)]
    today = datetime.date.today().isoformat()
    return (
        "Web search results for the user's latest question (use them when relevant and cite as [n]):\n\n"
        + "\n\n".join(lines)
        + "\n\nIf the results don't actually answer the question, say so and answer from general knowledge instead. "
        + "Today's date is " + today + "."
    )


def build_memory_context(conversation_id):
    """Recall earlier stored conversations so the model can use them later."""
    all_convs = _read_json(CONV_FILE, [])
    others = [c for c in all_convs if c.get("id") != conversation_id and c.get("messages")]
    others.sort(key=lambda c: c.get("updatedAt", 0), reverse=True)
    others = others[:12]
    if not others:
        return None
    blocks = []
    for c in others:
        lines = []
        for m in c["messages"][-6:]:
            who = "Assistant" if m.get("role") == "assistant" else "User"
            text = re.sub(r"\s+", " ", str(m.get("content", "")))[:360]
            lines.append(who + ": " + text)
        day = datetime.datetime.fromtimestamp((c.get("updatedAt") or 0) / 1000).date().isoformat()
        blocks.append('### Conversation "%s" (%s)\n%s' % (c.get("title", "Untitled"), day, "\n".join(lines)))
    return (
        "Earlier conversations this user had with you (use them as long-term memory when relevant — "
        "e.g. their name, preferences, projects, prior questions; don't repeat them verbatim unless asked):\n\n"
        + "\n\n".join(blocks)
    )


def _friendly_error(status, raw_body):
    msg = ""
    try:
        j = json.loads(raw_body)
        err = j.get("error") or ""
        msg = err.get("message") if isinstance(err, dict) else str(err)
    except Exception:  # noqa: BLE001
        pass
    msg = (msg or raw_body or "")[:200]
    if status in (401, 403) or "invalid" in msg.lower() and "key" in msg.lower() or "incorrect api key" in msg.lower():
        return "That API key was rejected — check it and try again."
    if status == 429:
        return "This key is rate-limited or out of quota right now — try again in a minute."
    if status == 404 or "model" in msg.lower() and "not found" in msg.lower():
        return "That model isn't available with this key — pick a different model."
    return "The provider returned an error (%s)%s." % (status, (": " + msg) if msg else "")


def verify_provider(provider):
    """Ask the provider for a tiny completion to confirm the key/model work."""
    if provider["name"] == "gemini":
        url = ("https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent?key=%s"
               % (urllib.parse.quote(provider["model"]), urllib.parse.quote(provider["key"])))
        payload = {"contents": [{"role": "user", "parts": [{"text": "Say OK"}]}],
                   "generationConfig": {"maxOutputTokens": 5}}
        try:
            _http_json(url, payload, timeout=20)
        except urllib.error.HTTPError as e:
            raise RuntimeError(_friendly_error(e.code, e.read().decode("utf-8", "replace")))
        return True
    url = provider["base"].rstrip("/") + "/chat/completions"
    payload = {"model": provider["model"], "max_tokens": 5,
               "messages": [{"role": "user", "content": "Say OK"}]}
    try:
        _http_json(url, payload, {"Authorization": "Bearer " + provider["key"]}, timeout=20)
    except urllib.error.HTTPError as e:
        raise RuntimeError(_friendly_error(e.code, e.read().decode("utf-8", "replace")))
    except Exception:  # noqa: BLE001
        raise RuntimeError("Could not reach %s — check your internet connection." % provider["name"])
    return True


def _chunk_text(text, size=24):
    for i in range(0, len(text), size):
        yield text[i:i + size]


# --------------------------------------------------------------------------- #
# LLM streaming (OpenAI-compatible providers + Gemini)
# --------------------------------------------------------------------------- #
def stream_openai_compatible(provider, messages):
    url = provider["base"].rstrip("/") + "/chat/completions"
    payload = {
        "model": provider["model"],
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}] + messages,
        "stream": True,
        "temperature": 0.7,
    }
    headers = {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + provider["key"],
        "Accept": "text/event-stream",
    }
    if provider["name"] == "openrouter":
        headers["HTTP-Referer"] = "http://localhost"
        headers["X-Title"] = "Lumen"
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
    try:
        resp = urllib.request.urlopen(req, timeout=120)
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")[:400]
        hint = ""
        if e.code == 401:
            hint = " — check your API key"
        elif e.code == 429:
            hint = " — rate limited or out of quota"
        raise RuntimeError("Provider error %s%s: %s" % (e.code, hint, body))
    except Exception as e:  # noqa: BLE001
        raise RuntimeError("Could not reach LLM provider: %s" % e)

    with resp:
        for raw in resp:
            line = raw.decode("utf-8", "replace").strip()
            if not line or not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                obj = json.loads(data)
            except json.JSONDecodeError:
                continue
            choices = obj.get("choices") or []
            if not choices:
                continue
            delta = choices[0].get("delta") or {}
            if not delta and choices[0].get("message"):
                delta = choices[0]["message"]
            content = delta.get("content")
            if content:
                yield content


def stream_gemini(provider, messages):
    contents = [
        {"role": "model" if m.get("role") == "assistant" else "user",
         "parts": [{"text": m.get("content") or ""}]}
        for m in messages if m.get("content")
    ]
    model = urllib.parse.quote(provider["model"])
    key = urllib.parse.quote(provider["key"])
    url = ("https://generativelanguage.googleapis.com/v1beta/models/%s:streamGenerateContent?alt=sse&key=%s"
           % (model, key))
    payload = {
        "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": contents,
        "generationConfig": {"temperature": 0.7},
    }
    req = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8"),
                                 headers={"Content-Type": "application/json"}, method="POST")
    try:
        resp = urllib.request.urlopen(req, timeout=120)
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")[:400]
        hint = ""
        if e.code in (400, 403):
            hint = " — check your Gemini API key / model name"
        elif e.code == 429:
            hint = " — rate limited or out of quota"
        raise RuntimeError("Gemini error %s%s: %s" % (e.code, hint, body))
    except Exception as e:  # noqa: BLE001
        raise RuntimeError("Could not reach Gemini: %s" % e)

    with resp:
        for raw in resp:
            line = raw.decode("utf-8", "replace").strip()
            if not line or not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if not data or data == "[DONE]":
                continue
            try:
                obj = json.loads(data)
            except json.JSONDecodeError:
                continue
            cand = (obj.get("candidates") or [{}])[0]
            parts = ((cand.get("content") or {}).get("parts") or [])
            text = "".join(p.get("text", "") for p in parts)
            if text:
                yield text


def stream_llm(provider, messages):
    if provider["name"] == "gemini":
        yield from stream_gemini(provider, messages)
    else:
        yield from stream_openai_compatible(provider, messages)


# --------------------------------------------------------------------------- #
# Offline fallback (no API key configured)
# --------------------------------------------------------------------------- #
def offline_reply(messages):
    last = ""
    for m in reversed(messages):
        if m.get("role") == "user":
            last = (m.get("content") or "").strip()
            break
    low = last.lower()

    if re.match(r"^(hi|hello|hey|yo)\b", low):
        return (
            "Hi! I'm **Lumen** — but I'm running without an AI provider right now, so I can't truly think through your question yet.\n\n"
            "**To unlock real answers, do one of these:**\n"
            "1. Get a free API key at [console.groq.com](https://console.groq.com) or [aistudio.google.com](https://aistudio.google.com).\n"
            "2. Set it before starting the server:\n"
            "```powershell\n$env:GROQ_API_KEY = \"gsk_...\"\npython app.py\n```\n"
            "3. Refresh this page — the pill at the top will say *Connected*.\n\n"
            "You can also ask about the weather or recent news and I'll try a live web lookup."
        )

    try:
        results = web_search(last)
        if results:
            out = "I'm running without an AI model, so here is what a **live web search** found for *%s*:\n\n" % last
            for i, r in enumerate(results[:5]):
                out += "%d. **[%s](%s)** — %s\n" % (i + 1, r["title"], r["url"], r["snippet"][:220])
            out += "\n_These are raw search results, not a composed answer. Add an API key (see the server startup message) for real reasoning, advice and conversation._"
            return out
    except Exception:  # noqa: BLE001
        pass

    return (
        "I can't answer that properly yet — I'm running **without an AI provider**, so I only have a basic offline helper.\n\n"
        "**Add a free key to get real answers, conversation and advice:**\n"
        "```powershell\n"
        "# Groq (free tier): https://console.groq.com\n"
        "$env:GROQ_API_KEY = \"gsk_...\"\n"
        "python app.py\n"
        "```\n"
        "Or `$env:GEMINI_API_KEY` from [aistudio.google.com](https://aistudio.google.com), "
        "or `$env:OPENAI_API_KEY` from platform.openai.com, or point `$env:OLLAMA_URL` at a local "
        "[Ollama](https://ollama.com) model.\n\n"
        "Once one is set, I'll answer questions, give advice, hold a conversation, and search the web when needed."
    )


# --------------------------------------------------------------------------- #
# HTTP handler
# --------------------------------------------------------------------------- #
class ChatHandler(BaseHTTPRequestHandler):
    server_version = "Lumen/1.0"

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (time.strftime("%H:%M:%S"), fmt % args))

    def _send_json(self, status, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path):
        if not os.path.isfile(path):
            self._send_json(404, {"error": "Not found"})
            return
        ext = os.path.splitext(path)[1].lower()
        with open(path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME_TYPES.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def _read_body(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:  # noqa: BLE001
            return None

    @staticmethod
    def _public_conv(c):
        return {
            "id": c.get("id"),
            "title": c.get("title") or "New chat",
            "messages": c.get("messages") or [],
            "updatedAt": c.get("updatedAt") or 0,
        }

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/":
            path = "/index.html"
        if path == "/api/status":
            p = detect_provider()
            self._send_json(200, {
                "mode": "llm" if p else "demo",
                "provider": p["name"] if p else None,
                "model": p["model"] if p else "demo",
                "search": True,
            })
            return
        if path == "/api/config":
            active = detect_provider()
            self._send_json(200, {
                "connected": bool(active),
                "provider": active["name"] if active else None,
                "model": active["model"] if active else None,
                "source": "saved" if saved_config() else ("env" if active else None),
                "providers": [
                    {"id": pid, "label": pd["label"], "models": pd["models"],
                     "defaultModel": pd["default_model"], "needsKey": pid != "ollama",
                     "keyUrl": pd["key_url"]}
                    for pid, pd in PROVIDERS.items()
                ],
            })
            return
        if path == "/api/conversations":
            all_convs = [c for c in _read_json(CONV_FILE, []) if isinstance(c, dict) and c.get("id")]
            all_convs.sort(key=lambda c: c.get("updatedAt", 0), reverse=True)
            self._send_json(200, [self._public_conv(c) for c in all_convs])
            return
        if path.startswith("/api/conversations/"):
            cid = urllib.parse.unquote(path[len("/api/conversations/"):])
            if not cid or "/" in cid:
                self._send_json(400, {"error": "Invalid id"})
                return
            found = next((c for c in _read_json(CONV_FILE, []) if c.get("id") == cid), None)
            if not found:
                self._send_json(404, {"error": "Not found"})
                return
            self._send_json(200, self._public_conv(found))
            return

        rel = os.path.normpath(path.lstrip("/\\")).replace("\\", "/")
        if rel.startswith("..") or os.path.isabs(rel) or rel.split("/")[0] == "data":
            self._send_json(403, {"error": "Forbidden"})
            return
        self._send_file(os.path.join(ROOT, rel))

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        body = self._read_body()
        if body is None:
            self._send_json(400, {"error": "Invalid JSON body"})
            return

        # --- save provider config (Connect AI dialog) ---
        if path == "/api/config":
            pid = body.get("provider")
            if pid not in PROVIDERS:
                self._send_json(400, {"error": "Unknown provider"})
                return
            pd = PROVIDERS[pid]
            is_ollama = pid == "ollama"
            key = str(body.get("key") or "").strip()
            if not is_ollama and not key:
                self._send_json(400, {"error": "API key is required"})
                return
            candidate = {
                "name": pid,
                "base": ("http://localhost:11434/v1" if is_ollama else pd["base"]).rstrip("/"),
                "key": "ollama" if is_ollama else key,
                "model": str(body.get("model") or pd["default_model"]).strip() or pd["default_model"],
            }
            try:
                verify_provider(candidate)
            except Exception as e:  # noqa: BLE001
                self._send_json(200, {"ok": False, "error": str(e)})
                return
            _write_json(CONFIG_FILE, {"provider": pid, "key": candidate["key"],
                                      "model": candidate["model"], "base": candidate["base"],
                                      "savedAt": int(time.time() * 1000)})
            self._send_json(200, {"ok": True, "provider": pid, "model": candidate["model"]})
            return

        if path != "/api/chat":
            self._send_json(404, {"error": "Not found"})
            return

        messages = [m for m in (body.get("messages") or []) if isinstance(m, dict) and m.get("content")]
        if not messages:
            self._send_json(400, {"error": "messages must be a non-empty list"})
            return
        conversation_id = body.get("conversationId")

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        def send_event(obj):
            self.wfile.write(("data: " + json.dumps(obj) + "\n\n").encode("utf-8"))
            self.wfile.flush()

        provider = detect_provider()
        try:
            if not provider:
                text = offline_reply(messages)
                for piece in _chunk_text(text):
                    send_event({"delta": piece})
                    time.sleep(0.015)
            else:
                working = messages
                memory = build_memory_context(conversation_id)
                if memory:
                    working = [{"role": "system", "content": memory}] + working
                if should_search(messages):
                    send_event({"status": "searching"})
                    last_user = next(m for m in reversed(messages) if m.get("role") == "user")
                    results = web_search(last_user.get("content") or "")
                    if results:
                        context = build_search_context(results)
                        working = working[:-1] + [{"role": "system", "content": context}, working[-1]]
                        send_event({"sources": [{"title": r["title"], "url": r["url"]} for r in results]})
                send_event({"status": "thinking"})
                for delta in stream_llm(provider, working):
                    send_event({"delta": delta})
            send_event({"done": True})
        except Exception as e:  # noqa: BLE001
            try:
                send_event({"error": str(e)})
            except Exception:  # noqa: BLE001
                pass

    def do_PUT(self):
        path = self.path.split("?", 1)[0]
        if not path.startswith("/api/conversations/"):
            self._send_json(404, {"error": "Not found"})
            return
        cid = urllib.parse.unquote(path[len("/api/conversations/"):])
        if not cid or "/" in cid:
            self._send_json(400, {"error": "Invalid id"})
            return
        body = self._read_body()
        if body is None:
            self._send_json(400, {"error": "Invalid JSON"})
            return
        msgs = [m for m in (body.get("messages") or []) if isinstance(m, dict) and m.get("role") and isinstance(m.get("content"), str)]
        conv = {
            "id": cid,
            "title": str(body.get("title") or "New chat")[:120],
            "messages": msgs,
            "updatedAt": int(body.get("updatedAt") or time.time() * 1000),
        }
        all_convs = _read_json(CONV_FILE, [])
        replaced = False
        for i, c in enumerate(all_convs):
            if c.get("id") == cid:
                all_convs[i] = conv
                replaced = True
                break
        if not replaced:
            all_convs.append(conv)
        _write_json(CONV_FILE, all_convs)
        self._send_json(200, {"ok": True})

    def do_DELETE(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/config":
            try:
                if os.path.isfile(CONFIG_FILE):
                    os.remove(CONFIG_FILE)
            except Exception:  # noqa: BLE001
                pass
            self._send_json(200, {"ok": True})
            return
        if path.startswith("/api/conversations/"):
            cid = urllib.parse.unquote(path[len("/api/conversations/"):])
            all_convs = [c for c in _read_json(CONV_FILE, []) if c.get("id") != cid]
            _write_json(CONV_FILE, all_convs)
            self._send_json(200, {"ok": True})
            return
        self._send_json(404, {"error": "Not found"})


def main():
    provider = detect_provider()
    print("=" * 60)
    print("  Lumen backend")
    if provider:
        print("  AI provider : %s (%s)" % (provider["name"], provider["model"]))
    else:
        print("  AI provider : NONE — offline mode (set GROQ_API_KEY / GEMINI_API_KEY / OPENAI_API_KEY)")
    if env("SERPER_API_KEY"):
        print("  Web search  : Serper")
    elif env("TAVILY_API_KEY"):
        print("  Web search  : Tavily")
    else:
        print("  Web search  : DuckDuckGo (no key needed)")
    print("  URL         : http://localhost:%d" % PORT)
    print("  Stop        : Ctrl+C")
    print("=" * 60)
    server = ThreadingHTTPServer(("0.0.0.0", PORT), ChatHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down…")
        server.shutdown()


if __name__ == "__main__":
    main()
