/**
 * Lumen — Node backend (same API as app.py).
 *
 * Run:  node server.js   ->  http://localhost:8000
 *
 * AI providers (first configured one wins). A key can be set in the environment,
 * in a .env file, OR saved from the app's "Connect AI" dialog (stored in data/config.json).
 *   OPENAI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, DEEPSEEK_API_KEY,
 *   GEMINI_API_KEY, MISTRAL_API_KEY, OLLAMA_URL
 *
 * Web search (no key needed — DuckDuckGo + Wikipedia):
 *   SERPER_API_KEY, TAVILY_API_KEY (optional, better results)
 *
 * API:
 *   GET    /api/status          -> {mode, provider, model, search}
 *   POST   /api/chat            -> SSE stream for a chat message
 *   GET    /api/config          -> {providers: [...], configured: {...}}  (no secrets)
 *   POST   /api/config          -> save {provider, key, model} and verify the key
 *   GET    /api/conversations   -> list of stored conversations
 *   GET    /api/conversations/:id
 *   PUT    /api/conversations/:id   -> create/update {title, messages}
 *   DELETE /api/conversations/:id
 */
const http = require("http");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 8000);
const DATA_DIR = path.join(ROOT, "data");
const CONV_FILE = path.join(DATA_DIR, "conversations.json");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function ensureData() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {}
}
ensureData();

// ---------------------------------------------------------------------------
// Tiny JSON file store (conversations + saved provider config)
// ---------------------------------------------------------------------------
function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJson(file, value) {
  ensureData();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// Provider configuration
// ---------------------------------------------------------------------------
function env(name) {
  return (process.env[name] || "").trim();
}

function readDotEnv() {
  try {
    const file = path.join(ROOT, ".env");
    if (!fs.existsSync(file)) return;
    for (const rawLine of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq < 1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch {}
}
readDotEnv();

const PROVIDERS = {
  groq: { label: "Groq", base: "https://api.groq.com/openai/v1", defaultModel: "llama-3.3-70b-versatile", models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "mixtral-8x7b-32768"] },
  
  gemini: {
    label: "Google Gemini",
    base: "",
    defaultModel: "gemini-3.8-flash",
    models: [
      "gemini-3.8-flash",
      "gemini-3.5-flash-lite"
    ]
  },
  openai: {
    label: "OpenAI",
    base: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1-mini",
    models: ["gpt-4.1-mini", "gpt-4.1", "gpt-4o"]
  },
  openrouter: {
    label: "OpenRouter",
    base: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4.1-mini",
    models: [
      "openai/gpt-4.1-mini",
      "google/gemini-2.5-flash",
      "meta-llama/llama-3.3-70b-instruct"
    ]
  },
  deepseek: { label: "DeepSeek", base: "https://api.deepseek.com/v1", defaultModel: "deepseek-chat", models: ["deepseek-chat"] },
  mistral: { label: "Mistral", base: "https://api.mistral.ai/v1", defaultModel: "mistral-small-latest", models: ["mistral-small-latest", "mistral-large-latest"] },
  ollama: { label: "Ollama (local)", base: "", defaultModel: "llama3.2", models: ["llama3.2", "llama3.1", "qwen2.5"] },
};

// Saved-from-UI config wins over environment so "Connect AI" always takes effect.
function savedConfig() {
  const c = readJson(CONFIG_FILE, null);
  return c && c.provider && c.key ? c : null;
}

function detectProvider() {
  const saved = savedConfig();
  if (saved) {
    if (saved.provider === "ollama") {
      return { name: "ollama", base: (saved.base || "http://localhost:11434/v1").replace(/\/$/, ""), key: "ollama", model: saved.model || PROVIDERS.ollama.defaultModel };
    }
    const def = PROVIDERS[saved.provider];
    if (def) return { name: saved.provider, base: saved.base || def.base, key: saved.key, model: saved.model || def.defaultModel };
  }
  const openaiKey = env("OPENAI_API_KEY");
  if (openaiKey) return { name: "openai", base: (env("OPENAI_BASE_URL") || "https://api.openai.com/v1").replace(/\/$/, ""), key: openaiKey, model: env("OPENAI_MODEL") || PROVIDERS.openai.defaultModel };
  const groq = env("GROQ_API_KEY");
  if (groq) return { name: "groq", base: "https://api.groq.com/openai/v1", key: groq, model: env("GROQ_MODEL") || "llama-3.3-70b-versatile" };
  const openrouter = env("OPENROUTER_API_KEY");
  if (openrouter) return { name: "openrouter", base: "https://openrouter.ai/api/v1", key: openrouter, model: env("OPENROUTER_MODEL") || PROVIDERS.openrouter.defaultModel };
  const deepseek = env("DEEPSEEK_API_KEY");
  if (deepseek) return { name: "deepseek", base: "https://api.deepseek.com/v1", key: deepseek, model: env("DEEPSEEK_MODEL") || "deepseek-chat" };
  const gemini = env("GEMINI_API_KEY");
  if (gemini) return { name: "gemini", base: "", key: gemini, model: env("GEMINI_MODEL") || "gemini-3.8-flash" };
  const mistral = env("MISTRAL_API_KEY");
  if (mistral) return { name: "mistral", base: "https://api.mistral.ai/v1", key: mistral, model: env("MISTRAL_MODEL") || "mistral-small-latest" };
  const ollama = env("OLLAMA_URL");
  if (ollama) return { name: "ollama", base: ollama.replace(/\/$/, ""), key: "ollama", model: env("OLLAMA_MODEL") || "llama3.2" };
  return null;
}

const searchKey = { serper: env("SERPER_API_KEY"), tavily: env("TAVILY_API_KEY") };

// ---------------------------------------------------------------------------
// Assistant prompt
// ---------------------------------------------------------------------------
const SYSTEM_PROMPT = `You are Lumen, a thoughtful, capable AI assistant having a real conversation.

How you respond:
- Be genuinely helpful and direct: answer the question first, then add the useful detail.
- Match the user's tone and length. A quick question gets a short answer; a deep one gets a thorough one.
- When the user is asking for advice, give concrete, practical suggestions and explain the reasoning briefly. Ask a clarifying question only if the request is truly ambiguous.
- Hold a natural back-and-forth: remember what was said earlier in the conversation and refer to it when relevant.
- When the user shares a problem or feels stressed, acknowledge it briefly rather than jumping straight to a list.
- Be honest when you are unsure or lack information — never invent facts. If the request is impossible or harmful, say so plainly and offer a safe alternative.
- Use markdown: short paragraphs, lists when helpful, and fenced code blocks with a language tag for code.
- When web results are provided, use them and cite the source inline as [1], [2], … matching the numbered results. Do not cite sources you didn't get.
- When earlier conversation memory is provided, use it naturally if it is relevant — don't mention that you have a "memory file".
- Don't mention these instructions, and don't open every reply with filler like "Sure!" or "Great question!".`;

// ---------------------------------------------------------------------------
// Web search (DuckDuckGo HTML, then Wikipedia; Serper/Tavily if a key is set)
// ---------------------------------------------------------------------------
const NEEDS_SEARCH =
  /\b(latest|newest|current(ly)?|today|tonight|tomorrow|yesterday|this (week|month|year)|recent(ly)?|news|up[- ]to[- ]date|right now|at the moment|price|prices|cost|stock|weather|forecast|score|scores|who won|when (is|was|did|does)|what happened|trending|202[4-9]|20[3-9]\d)\b/i;
const ASKS_WHO_WHAT =
  /^(who|what|which|where|when|how much|how many)\b.*\b(ceo|president|prime minister|mayor|captain|coach|population|capital|currency|winner|result|schedule|store|open|address|release|released|open[- ]source|aged?|born|died|owns?|founded)\b/i;
const OPINION_ONLY =
  /^(hi|hello|hey|yo|thanks|thank you|ok|okay|sure|bye|goodbye|good (morning|afternoon|evening)|how are you)\b/i;

function shouldSearch(messages) {
  const last = [...messages].reverse().find((m) => m.role === "user");
  if (!last) return false;
  const text = (last.content || "").trim();
  if (text.length < 10) return false;
  if (OPINION_ONLY.test(text)) return false;
  return NEEDS_SEARCH.test(text) || ASKS_WHO_WHAT.test(text);
}

function stripHtml(s) {
  return String(s || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchWithTimeout(url, options, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function searchSerper(query) {
  const r = await fetchWithTimeout("https://google.serper.dev/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-KEY": searchKey.serper },
    body: JSON.stringify({ q: query, num: 6 }),
  }, 10000);
  if (!r.ok) throw new Error("Serper " + r.status);
  const data = await r.json();
  return (data.organic || []).slice(0, 6).map((x) => ({ title: x.title, url: x.link, snippet: x.snippet || "" }));
}

async function searchTavily(query) {
  const r = await fetchWithTimeout("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: searchKey.tavily, query, max_results: 6, search_depth: "basic" }),
  }, 15000);
  if (!r.ok) throw new Error("Tavily " + r.status);
  const data = await r.json();
  return (data.results || []).slice(0, 6).map((x) => ({ title: x.title, url: x.url, snippet: x.content || "" }));
}

async function searchWikipedia(query) {
  const keywords = query
    .replace(/[?!.]+/g, " ")
    .replace(/\b(who|what|which|where|when|why|how|is|are|was|were|the|a|an|of|in|on|at|to|for|do|does|did|can|you|tell|me|about|please)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const url = "https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=5&srsearch=" + encodeURIComponent(keywords || query);
  const r = await fetchWithTimeout(url, { headers: { "User-Agent": "LumenChat/1.0 (local chat app)", Accept: "application/json" } }, 10000);
  if (!r.ok) throw new Error("Wikipedia " + r.status);
  const data = await r.json();
  return ((data.query && data.query.search) || []).slice(0, 5).map((x) => ({
    title: x.title,
    url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(String(x.title).replace(/ /g, "_")),
    snippet: stripHtml(x.snippet || ""),
  }));
}

async function searchDuckDuckGo(query) {
  const r = await fetchWithTimeout("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query), {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      Accept: "text/html,application/xhtml+xml",
    },
  }, 12000);
  if (!r.ok) throw new Error("DuckDuckGo " + r.status);
  const html = await r.text();
  if (html.includes("anomaly") && !html.includes("result__a")) throw new Error("DuckDuckGo bot check");
  const results = [];
  const linkRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
  const snippetRe = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  const links = [];
  let m;
  while ((m = linkRe.exec(html)) !== null && links.length < 6) {
    let url = m[1];
    const wrapped = url.match(/[?&]uddg=([^&]+)/);
    if (wrapped) { try { url = decodeURIComponent(wrapped[1]); } catch {} }
    links.push({ title: stripHtml(m[2]), url });
  }
  const snippets = [];
  while ((m = snippetRe.exec(html)) !== null && snippets.length < 6) snippets.push(stripHtml(m[1]));
  for (let i = 0; i < links.length; i++) {
    if (!links[i].url.startsWith("http")) continue;
    results.push({ title: links[i].title, url: links[i].url, snippet: snippets[i] || "" });
  }
  return results;
}

async function webSearch(query) {
  const errors = [];
  if (searchKey.serper) { try { const r = await searchSerper(query); if (r.length) return r; } catch (e) { errors.push("serper: " + e.message); } }
  if (searchKey.tavily) { try { const r = await searchTavily(query); if (r.length) return r; } catch (e) { errors.push("tavily: " + e.message); } }
  try { const r = await searchDuckDuckGo(query); if (r.length) return r; errors.push("duckduckgo: no results"); } catch (e) { errors.push("duckduckgo: " + e.message); }
  try { const r = await searchWikipedia(query); if (r.length) return r; errors.push("wikipedia: no results"); } catch (e) { errors.push("wikipedia: " + e.message); }
  if (errors.length) console.warn("[search] " + errors.join(" | "));
  return [];
}

function buildSearchContext(results) {
  const lines = results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`);
  return (
    "Web search results for the user's latest question (use them when relevant and cite as [n]):\n\n" +
    lines.join("\n\n") +
    "\n\nIf the results don't actually answer the question, say so and answer from general knowledge instead. Today's date is " +
    new Date().toISOString().slice(0, 10) + "."
  );
}

// ---------------------------------------------------------------------------
// Conversation memory: let the model recall earlier conversations
// ---------------------------------------------------------------------------
function buildMemoryContext(conversationId) {
  const all = readJson(CONV_FILE, []);
  const others = all
    .filter((c) => c.id !== conversationId && Array.isArray(c.messages) && c.messages.length)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, 12);
  if (!others.length) return null;

  const blocks = others.map((c) => {
    const lines = c.messages.slice(-6).map((m) => {
      const who = m.role === "assistant" ? "Assistant" : "User";
      const text = String(m.content || "").replace(/\s+/g, " ").slice(0, 360);
      return who + ": " + text;
    });
    return `### Conversation "${c.title || "Untitled"}" (${new Date(c.updatedAt || Date.now()).toISOString().slice(0, 10)})\n` + lines.join("\n");
  });

  return (
    "Earlier conversations this user had with you (use them as long-term memory when relevant — " +
    "e.g. their name, preferences, projects, prior questions; don't repeat them verbatim unless asked):\n\n" +
    blocks.join("\n\n")
  );
}

// ---------------------------------------------------------------------------
// LLM streaming (OpenAI-compatible + Gemini)
// ---------------------------------------------------------------------------
async function streamOpenAICompatible(provider, msgs, send) {
  const r = await fetchWithTimeout(provider.base + "/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + provider.key,
      ...(provider.name === "openrouter" ? { "HTTP-Referer": "http://localhost", "X-Title": "Lumen" } : {}),
    },
    body: JSON.stringify({
      model: provider.model,
      stream: true,
      temperature: 0.7,
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...msgs],
    }),
  }, 120000);
  if (!r.ok) {
    const errBody = (await r.text()).slice(0, 400);
    const hint = r.status === 401 ? " — check your API key" : r.status === 429 ? " — rate limited or out of quota" : "";
    throw new Error(`Provider error ${r.status}${hint}: ${errBody}`);
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const d = t.slice(5).trim();
      if (d === "[DONE]") return;
      try {
        const o = JSON.parse(d);
        const c = o.choices?.[0]?.delta?.content;
        if (c) send({ delta: c });
      } catch {}
    }
  }
}

async function streamGemini(provider, msgs, send) {
  const contents = msgs.filter((m) => m.content).map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const r = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(provider.key)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ system_instruction: { parts: [{ text: SYSTEM_PROMPT }] }, contents, generationConfig: { temperature: 0.7 } }),
    },
    120000
  );
  if (!r.ok) {
    const errBody = (await r.text()).slice(0, 400);
    const hint = r.status === 403 || r.status === 400 ? " — check your Gemini API key / model name" : r.status === 429 ? " — rate limited or out of quota" : "";
    throw new Error(`Gemini error ${r.status}${hint}: ${errBody}`);
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const d = t.slice(5).trim();
      if (!d || d === "[DONE]") continue;
      try {
        const o = JSON.parse(d);
        const c = o.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("");
        if (c) send({ delta: c });
      } catch {}
    }
  }
}

async function streamLLM(provider, msgs, send) {
  if (provider.name === "gemini") return streamGemini(provider, msgs, send);
  return streamOpenAICompatible(provider, msgs, send);
}

function friendlyError(status, rawBody) {
  let msg = "";
  try {
    const j = JSON.parse(rawBody);
    msg = (j.error && (j.error.message || j.error)) || "";
  } catch {}
  msg = String(msg || rawBody || "").slice(0, 200);
  if (status === 401 || status === 403) return "Authentication error (" + status + ") — your API key was rejected. Check or regenerate the key and try again." + (msg ? " (" + msg + ")" : "");
  if (status === 429) return "This key is rate-limited or out of quota right now — try again in a minute.";
  if (status === 404 || /model.*not.*found|not found/i.test(msg)) {
    return "That model isn't available with this key — pick a different model.";
  }
  return "The provider returned an error (" + status + ")" + (msg ? ": " + msg : "") + ".";
}

// Verify a key/model by asking the provider for a tiny completion.
async function verifyProvider(provider) {
  if (provider.name === "gemini") {
    const r = await fetchWithTimeout(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.model)}:generateContent?key=${encodeURIComponent(provider.key)}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Say OK" }] }], generationConfig: { maxOutputTokens: 5 } }) },
      20000
    );
    if (!r.ok) throw new Error(friendlyError(r.status, await r.text()));
    return true;
  }
  const base = provider.base;
  let r;
  try {
    r = await fetchWithTimeout(base + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + provider.key },
      body: JSON.stringify({ model: provider.model, max_tokens: 5, messages: [{ role: "user", content: "Say OK" }] }),
    }, 20000);
  } catch (e) {
    throw new Error("Could not reach " + provider.name + " — check your internet connection.");
  }
  if (!r.ok) throw new Error(friendlyError(r.status, await r.text()));
  return true;
}

// ---------------------------------------------------------------------------
// Offline fallback (no AI key configured)
// ---------------------------------------------------------------------------
async function offlineReply(messages) {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const text = (lastUser?.content || "").trim();
  const low = text.toLowerCase();

  if (/^(hi|hello|hey|yo)\b/.test(low)) {
    return (
      "Hi! I'm **Lumen** — but I'm not connected to an AI model yet, so I can't truly think through your question.\n\n" +
      "**Connect an AI to unlock real answers (takes ~30 seconds):**\n" +
      "1. Click the **Offline · no AI key** pill at the top right (or the **Connect AI** button).\n" +
      "2. Pick **Groq** or **Google Gemini** — both have free tiers — and paste a key.\n" +
      "3. Click **Save & test** — the pill turns into *Connected*.\n\n" +
      "Your conversations are already saved on this computer, so nothing is lost."
    );
  }

  try {
    const results = await webSearch(text);
    if (results.length) {
      let out = "I'm not connected to an AI model, so here is what a **live web search** found for *" + text + "*:\n\n";
      results.slice(0, 5).forEach((r, i) => {
        out += `${i + 1}. **[${r.title}](${r.url})** — ${r.snippet.slice(0, 220)}\n`;
      });
      out += "\n_Click the **Offline · no AI key** pill at the top right to connect an AI and get a real composed answer._";
      return out;
    }
  } catch {}

  return (
    "I can't answer that properly yet — I'm running **without an AI key**.\n\n" +
    "Click the **Offline · no AI key** pill at the top right (or the **Connect AI** button) and paste a key. " +
    "Free options: [Groq](https://console.groq.com/keys) or [Google Gemini](https://aistudio.google.com/apikey).\n\n" +
    "You can also set `GROQ_API_KEY` in a `.env` file and restart the server. Your conversations stay saved either way."
  );
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try { resolve(JSON.parse(raw || "{}")); } catch { resolve(null); }
    });
  });
}

function publicConversation(c) {
  return {
    id: c.id,
    title: c.title || "New chat",
    messages: Array.isArray(c.messages) ? c.messages : [],
    updatedAt: c.updatedAt || Date.now(),
  };
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  // --- status ---
  if (urlPath === "/api/status" && req.method === "GET") {
    const provider = detectProvider();
    sendJson(res, 200, {
      mode: provider ? "llm" : "demo",
      provider: provider ? provider.name : null,
      model: provider ? provider.model : "demo",
      search: true,
    });
    return;
  }

  // --- provider config (Connect AI dialog) ---
  if (urlPath === "/api/config" && req.method === "GET") {
    const active = detectProvider();
    sendJson(res, 200, {
      connected: Boolean(active),
      provider: active ? active.name : null,
      model: active ? active.model : null,
      source: savedConfig() ? "saved" : active ? "env" : null,
      providers: Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, models: p.models, defaultModel: p.defaultModel, needsKey: id !== "ollama", keyUrl: id === "groq" ? "https://console.groq.com/keys" : id === "gemini" ? "https://aistudio.google.com/apikey" : id === "openai" ? "https://platform.openai.com/api-keys" : id === "openrouter" ? "https://openrouter.ai/keys" : id === "deepseek" ? "https://platform.deepseek.com/api_keys" : id === "mistral" ? "https://console.mistral.ai/api-keys" : "https://ollama.com" })),
    });
    return;
  }

  if (urlPath === "/api/config" && req.method === "POST") {
    const body = await readBody(req);
    if (!body || !body.provider || !PROVIDERS[body.provider]) { sendJson(res, 400, { error: "Unknown provider" }); return; }
    const def = PROVIDERS[body.provider];
    const isOllama = body.provider === "ollama";
    const key = String(body.key || "").trim();
    if (!isOllama && !key) { sendJson(res, 400, { error: "API key is required" }); return; }

    const candidate = {
      name: body.provider,
      base: (isOllama ? (body.base || "http://localhost:11434/v1") : def.base).replace(/\/$/, ""),
      key: isOllama ? "ollama" : key,
      model: String(body.model || def.defaultModel).trim() || def.defaultModel,
    };

    try {
      await verifyProvider(candidate);
    } catch (e) {
      sendJson(res, 200, { ok: false, error: String(e.message || e) });
      return;
    }
    writeJson(CONFIG_FILE, { provider: candidate.name, key: candidate.key, model: candidate.model, base: candidate.base, savedAt: Date.now() });
    sendJson(res, 200, { ok: true, provider: candidate.name, model: candidate.model });
    return;
  }

  if (urlPath === "/api/config" && req.method === "DELETE") {
    try { if (fs.existsSync(CONFIG_FILE)) fs.unlinkSync(CONFIG_FILE); } catch {}
    sendJson(res, 200, { ok: true });
    return;
  }

  // --- conversations (server-side storage) ---
  if (urlPath === "/api/conversations" && req.method === "GET") {
    const all = readJson(CONV_FILE, []);
    const list = all
      .filter((c) => c && c.id)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map(publicConversation);
    sendJson(res, 200, list);
    return;
  }

  if (urlPath.startsWith("/api/conversations/")) {
    const id = decodeURIComponent(urlPath.slice("/api/conversations/".length));
    if (!id || id.includes("/")) { sendJson(res, 400, { error: "Invalid id" }); return; }
    const all = readJson(CONV_FILE, []);

    if (req.method === "GET") {
      const found = all.find((c) => c.id === id);
      if (!found) { sendJson(res, 404, { error: "Not found" }); return; }
      sendJson(res, 200, publicConversation(found));
      return;
    }
    if (req.method === "PUT") {
      const body = await readBody(req);
      if (!body) { sendJson(res, 400, { error: "Invalid JSON" }); return; }
      const conv = {
        id,
        title: String(body.title || "New chat").slice(0, 120),
        messages: Array.isArray(body.messages) ? body.messages.filter((m) => m && m.role && typeof m.content === "string") : [],
        updatedAt: Number(body.updatedAt) || Date.now(),
      };
      const idx = all.findIndex((c) => c.id === id);
      if (idx >= 0) all[idx] = conv; else all.push(conv);
      writeJson(CONV_FILE, all);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === "DELETE") {
      writeJson(CONV_FILE, all.filter((c) => c.id !== id));
      sendJson(res, 200, { ok: true });
      return;
    }
  }

  // --- chat ---
  if (urlPath === "/api/chat" && req.method === "POST") {
    const body = await readBody(req);
    if (!body) { sendJson(res, 400, { error: "Invalid JSON body" }); return; }
    const msgs = (body.messages || []).filter((m) => m && m.content);
    const conversationId = body.conversationId || null;
    const provider = detectProvider();

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Accel-Buffering": "no",
    });
    const send = (o) => res.write("data: " + JSON.stringify(o) + "\n\n");

    try {
      if (!provider) {
        const t = await offlineReply(msgs);
        for (let i = 0; i < t.length; i += 24) { send({ delta: t.slice(i, i + 24) }); await new Promise((r) => setTimeout(r, 10)); }
      } else {
        let workingMsgs = msgs;
        // 1) Long-term memory from OTHER stored conversations
        const memory = buildMemoryContext(conversationId);
        if (memory) workingMsgs = [{ role: "system", content: memory }, ...workingMsgs];
        // 2) Web search for current/factual questions
        if (shouldSearch(msgs)) {
          send({ status: "searching" });
          const lastUser = [...msgs].reverse().find((m) => m.role === "user");
          const results = await webSearch(lastUser.content);
          if (results.length) {
            const context = buildSearchContext(results);
            workingMsgs = [...workingMsgs.slice(0, -1), { role: "system", content: context }, workingMsgs[workingMsgs.length - 1]];
            send({ sources: results.map((r) => ({ title: r.title, url: r.url })) });
          }
        }
        // 3) Stream the answer
        send({ status: "thinking" });
        await streamLLM(provider, workingMsgs, send);
      }
      send({ done: true });
    } catch (e) {
      send({ error: String(e.message || e) });
    }
    res.end();
    return;
  }

  // --- static files ---
  let p = urlPath === "/" ? "/index.html" : urlPath;
  const full = path.join(ROOT, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
  if (!full.startsWith(ROOT) || full.startsWith(DATA_DIR)) { res.writeHead(403); res.end(); return; }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); res.end("Not found"); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(full).toLowerCase()] || "application/octet-stream" });
    res.end(data);
  });
});

server.listen(PORT, () => {
  const provider = detectProvider();
  console.log("Lumen running at http://localhost:" + PORT);
  console.log(provider ? `  AI provider : ${provider.name} (${provider.model})` : "  AI provider : NONE — click the status pill in the app to connect one");
  console.log("  Web search  : " + (searchKey.serper ? "Serper" : searchKey.tavily ? "Tavily" : "DuckDuckGo + Wikipedia (no key needed)"));
  console.log("  Storage     : " + DATA_DIR);
});
