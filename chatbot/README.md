# Lumen — a local AI chat app

A ChatGPT-style chat interface that streams answers from a real language model,
holds multi-turn conversations, gives advice, and searches the web when a
question needs current information.

## Run it

```powershell
# Node (works right now on this machine)
node server.js

# or Python (standard library only, no pip installs)
python app.py
```

Then open **http://localhost:8000**.

## Give it real answers (add an AI key)

Without a key, Lumen runs in **offline mode** — it can only do a raw web lookup.
Pick one provider and set its key:

| Provider | Get a key | Env var |
|---|---|---|
| **Groq** (free tier, fast) | https://console.groq.com/keys | `GROQ_API_KEY` |
| **Google Gemini** (free tier) | https://aistudio.google.com/apikey | `GEMINI_API_KEY` |
| OpenAI | https://platform.openai.com/api-keys | `OPENAI_API_KEY` |
| OpenRouter | https://openrouter.ai/keys | `OPENROUTER_API_KEY` |
| DeepSeek | https://platform.deepseek.com/api_keys | `DEEPSEEK_API_KEY` |
| Ollama (local, no key) | https://ollama.com | `OLLAMA_URL` |

### Easiest way — connect from inside the app

The app starts in offline mode with a yellow notice and a pill reading
**Offline · no AI key**. Click the pill (or the **Connect AI** button):

1. Pick a provider (Groq or Gemini have free tiers)
2. Paste your key
3. Click **Save & test** — the key is verified and saved to `data/config.json`

The pill turns into **Connected · <model> · web search**. No files to edit.

### Or set it in PowerShell / `.env`

```powershell
$env:GROQ_API_KEY = "gsk_..."
node server.js
```

Or copy `.env.example` to `.env`, uncomment one key, and restart.

## Where conversations are stored

Conversations are saved **on the server** in `data/conversations.json` (and mirrored in
localStorage for instant loading). They survive closing the browser, clearing site
data, or opening the app from another browser. Earlier conversations are also
included as memory when you start a new chat, so Lumen can recall things you
told it before.

> `data/config.json` (your API key) and `data/conversations.json` are local files
> on this computer — don't commit them if you share the folder.

## What it does

- **Real answers** — streams replies from the model, with markdown and code blocks
- **Conversation** — remembers the whole thread (multi-turn context)
- **Advice** — a system prompt tuned to be direct, practical and honest about uncertainty
- **Web search** — automatically searches for current/factual questions
  (weather, news, prices, "who is…") and cites the sources it used
- **History** — conversations are saved in the browser and can be reopened
- **Web search keys are optional** — DuckDuckGo and Wikipedia are used without a key;
  add `SERPER_API_KEY` or `TAVILY_API_KEY` for better results

## Files

| File | Purpose |
|---|---|
| `index.html` | Page structure |
| `style.css` | Styling (light + violet theme) |
| `app.js` | Frontend logic (chat, history, streaming, markdown) |
| `server.js` | Node backend |
| `app.py` | Python backend (same API) |
| `.env.example` | Template for your API key |
| `.gitignore` | Keeps `.env`, `data/` (keys + chats) out of git |

## Putting it on GitHub

The repo is already initialized (`main` branch, initial commit made) and `.gitignore`
excludes `.env` and `data/` so your API keys and conversations never get pushed.

1. Create an **empty** repo on GitHub (no README, no .gitignore) — e.g. `lumen-chat`.
2. Point this folder at it and push:

   ```powershell
   git remote set-url origin https://github.com/<your-username>/lumen-chat.git
   git push -u origin main
   ```

3. When Git asks for a password, use a **Personal Access Token**
   (GitHub → Settings → Developer settings → Personal access tokens → *Fine-grained* →
   Repository access: your new repo → Permissions: *Contents: Read and write*).

Anyone who clones the repo just runs `node server.js` (or `python app.py`) and
connects their **own** AI key from the in-app dialog or a local `.env` file.
