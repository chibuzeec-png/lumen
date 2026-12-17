/* =========================================================
   Lumen — frontend logic (vanilla JS)
   - Chat + History tabs (conversation cards)
   - Streaming replies from the backend (/api/chat, SSE)
   - Conversations persisted in localStorage
   - Minimal, safe markdown renderer (no external libs)
   ========================================================= */
(() => {
  "use strict";

  const STORAGE_KEY = "lumen:conversations:v1";
  const ACTIVE_KEY = "lumen:active:v1";

  // ---------- DOM ----------
  const $ = (sel) => document.querySelector(sel);
  const viewChat = $("#viewChat");
  const viewHistory = $("#viewHistory");
  const tabChat = $("#tabChat");
  const tabHistory = $("#tabHistory");
  const historyCount = $("#historyCount");
  const historyGrid = $("#historyGrid");
  const messagesEl = $("#messages");
  const welcomeEl = $("#welcome");
  const chatScrollEl = $("#chatScroll");
  const composerEl = $("#composer");
  const inputEl = $("#input");
  const sendBtn = $("#sendBtn");
  const stopBtn = $("#stopBtn");
  const newChatBtn = $("#newChatBtn");
  const brandBtn = $("#brandBtn");
  const statusPill = $("#statusPill");
  const statusText = $("#statusText");
  const suggestionsEl = $("#suggestions");
  const offlineBanner = $("#offlineBanner");
  const connectAiBtn = $("#connectAiBtn");
  const connectModal = $("#connectModal");
  const connectClose = $("#connectClose");
  const providerGrid = $("#providerGrid");
  const keyInput = $("#keyInput");
  const getKeyLink = $("#getKeyLink");
  const modelSelect = $("#modelSelect");
  const connectMsg = $("#connectMsg");
  const connectSave = $("#connectSave");
  const disconnectBtn = $("#disconnectBtn");

  // ---------- State ----------
  let conversations = loadConversations();
  let activeId = localStorage.getItem(ACTIVE_KEY);
  let isStreaming = false;
  let abortController = null;
  let configInfo = null; // from GET /api/config
  let selectedProvider = "groq";

  if (!activeId || !conversations.some((c) => c.id === activeId)) {
    activeId = conversations.length ? conversations[conversations.length - 1].id : null;
  }

  // ---------- Persistence ----------
  // Conversations live in localStorage (instant) AND on the server (data/conversations.json),
  // so they survive clearing the browser and can be used as memory in later chats.
  function loadConversations() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const data = raw ? JSON.parse(raw) : [];
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }
  function saveConversations() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(conversations));
      if (activeId) localStorage.setItem(ACTIVE_KEY, activeId);
    } catch {
      /* storage unavailable — ignore */
    }
  }

  function syncConversationToServer(conv) {
    if (!conv) return;
    fetch("/api/conversations/" + encodeURIComponent(conv.id), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: conv.title,
        messages: conv.messages.map((m) => ({ role: m.role, content: m.content || "", sources: m.sources || null })),
        updatedAt: conv.updatedAt,
      }),
    }).catch(() => {});
  }

  function deleteConversationOnServer(id) {
    fetch("/api/conversations/" + encodeURIComponent(id), { method: "DELETE" }).catch(() => {});
  }

  async function loadConversationsFromServer() {
    try {
      const res = await fetch("/api/conversations");
      if (!res.ok) return;
      const serverConvs = await res.json();
      if (!Array.isArray(serverConvs)) return;
      const byId = new Map(conversations.map((c) => [c.id, c]));
      for (const sc of serverConvs) {
        const local = byId.get(sc.id);
        if (!local || (sc.updatedAt || 0) > (local.updatedAt || 0)) {
          byId.set(sc.id, { id: sc.id, title: sc.title, messages: sc.messages || [], updatedAt: sc.updatedAt });
        }
      }
      conversations = [...byId.values()];
      if (!activeId || !conversations.some((c) => c.id === activeId)) {
        const newest = [...conversations].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
        activeId = newest ? newest.id : null;
      }
      saveConversations();
      renderMessages();
      renderHistory();
    } catch {
      /* server offline — localStorage still works */
    }
  }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }
  function currentConversation() {
    return conversations.find((c) => c.id === activeId) || null;
  }
  function createConversation() {
    const conv = { id: uid(), title: "New chat", messages: [], updatedAt: Date.now() };
    conversations.push(conv);
    activeId = conv.id;
    saveConversations();
    return conv;
  }

  // ---------- Status ----------
  function setStatus(state, text) {
    statusPill.classList.remove("error", "busy", "offline");
    if (state === "error") statusPill.classList.add("error");
    if (state === "busy") statusPill.classList.add("busy");
    if (state === "offline") statusPill.classList.add("offline");
    statusText.textContent = text;
  }

  // ---------- Views ----------
  function showView(name) {
    const chat = name === "chat";
    viewChat.classList.toggle("active", chat);
    viewHistory.classList.toggle("active", !chat);
    tabChat.classList.toggle("active", chat);
    tabHistory.classList.toggle("active", !chat);
    if (!chat) renderHistory();
  }

  tabChat.addEventListener("click", () => showView("chat"));
  tabHistory.addEventListener("click", () => showView("history"));

  // ---------- History ----------
  function timeAgo(ts) {
    const diff = Date.now() - ts;
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return mins + "m ago";
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + "h ago";
    const days = Math.floor(hrs / 24);
    return days + "d ago";
  }

  function renderHistory() {
    historyCount.textContent = String(conversations.length);
    historyGrid.innerHTML = "";

    if (conversations.length === 0) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.style.gridColumn = "1 / -1";
      empty.textContent = "No conversations yet. Start a chat and it will show up here.";
      historyGrid.appendChild(empty);
      return;
    }

    const sorted = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const conv of sorted) {
      const card = document.createElement("div");
      card.className = "history-card";

      const top = document.createElement("div");
      top.className = "hc-top";
      const title = document.createElement("span");
      title.className = "hc-title";
      title.textContent = conv.title || "New chat";
      const actions = document.createElement("div");
      actions.className = "hc-actions";

      const renameBtn = document.createElement("button");
      renameBtn.className = "hc-btn";
      renameBtn.title = "Rename";
      renameBtn.innerHTML = svgEdit();
      renameBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        renameConversation(conv.id);
      });

      const delBtn = document.createElement("button");
      delBtn.className = "hc-btn del";
      delBtn.title = "Delete";
      delBtn.innerHTML = svgTrash(14);
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        deleteConversation(conv.id);
      });

      actions.append(renameBtn, delBtn);
      top.append(title, actions);

      const preview = document.createElement("p");
      preview.className = "hc-preview";
      const lastAssistant = [...conv.messages].reverse().find((m) => m.role === "assistant" && m.content);
      const firstUser = conv.messages.find((m) => m.role === "user");
      const rawPreview =
        (lastAssistant && lastAssistant.content) ||
        (firstUser && firstUser.content) ||
        "Empty conversation";
      preview.textContent = rawPreview
        .replace(/```[\s\S]*?```/g, " [code] ")
        .replace(/[*`#>_]/g, "")
        .replace(/\s+/g, " ")
        .trim();

      const foot = document.createElement("div");
      foot.className = "hc-foot";
      const meta = document.createElement("span");
      const count = conv.messages.filter((m) => m.role === "user").length;
      meta.textContent = count + (count === 1 ? " message" : " messages");
      const time = document.createElement("span");
      time.textContent = timeAgo(conv.updatedAt);
      foot.append(meta, time);

      card.append(top, preview, foot);
      card.addEventListener("click", () => {
        if (isStreaming) return;
        activeId = conv.id;
        saveConversations();
        renderMessages();
        showView("chat");
      });

      historyGrid.appendChild(card);
    }
  }

  function renameConversation(id) {
    const conv = conversations.find((c) => c.id === id);
    if (!conv) return;
    const name = prompt("Rename conversation:", conv.title);
    if (name && name.trim()) {
      conv.title = name.trim().slice(0, 60);
      saveConversations();
      syncConversationToServer(conv);
      renderHistory();
    }
  }

  function deleteConversation(id) {
    if (isStreaming) return;
    conversations = conversations.filter((c) => c.id !== id);
    if (activeId === id) {
      activeId = conversations.length ? conversations[conversations.length - 1].id : null;
    }
    saveConversations();
    deleteConversationOnServer(id);
    renderMessages();
    renderHistory();
  }

  // ---------- Icons ----------
  const ICON_BRAND =
    '<svg viewBox="0 0 32 32" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M9 21c2.4-7 4.8-10.5 7-10.5S20.6 14 23 21"></path><circle cx="16" cy="23.5" r="1.6" fill="currentColor" stroke="none"></circle></svg>';
  function svgCopy() {
    return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
  }
  function svgEdit() {
    return '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>';
  }
  function svgTrash(size = 16) {
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>`;
  }

  // ---------- Messages ----------
  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
  }

  function renderSources(sources) {
    if (!sources || !sources.length) return "";
    let html = '<div class="sources"><div class="sources-head">Sources</div><ol>';
    for (const s of sources) {
      const url = escapeHtml(s.url || "");
      const title = escapeHtml(s.title || hostOf(s.url || ""));
      html += `<li><a href="${url}" target="_blank" rel="noopener">${title}</a><span class="src-host">${escapeHtml(hostOf(s.url || ""))}</span></li>`;
    }
    html += "</ol></div>";
    return html;
  }

  function createMessageElement(msg) {
    const row = document.createElement("div");
    row.className = "msg " + msg.role;

    const col = document.createElement("div");
    col.className = "msg-col";

    const who = document.createElement("div");
    who.className = "who";
    who.textContent = msg.role === "assistant" ? "Lumen" : "You";

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (msg.role === "assistant") {
      bubble.innerHTML = renderMarkdown(msg.content || "") + renderSources(msg.sources);
    } else {
      bubble.textContent = msg.content || "";
    }

    col.append(who, bubble);

    if (msg.role === "assistant") {
      const avatar = document.createElement("div");
      avatar.className = "avatar";
      avatar.innerHTML = ICON_BRAND;
      row.appendChild(avatar);

      const actions = document.createElement("div");
      actions.className = "msg-actions";
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.innerHTML = svgCopy() + "<span>Copy</span>";
      copyBtn.addEventListener("click", () => {
        copyText(msg.content || "");
        copyBtn.querySelector("span").textContent = "Copied";
        setTimeout(() => (copyBtn.querySelector("span").textContent = "Copy"), 1200);
      });
      actions.appendChild(copyBtn);
      col.appendChild(actions);
    }

    row.appendChild(col);
    return row;
  }

  function renderMessages() {
    const conv = currentConversation();
    messagesEl.innerHTML = "";

    if (!conv || conv.messages.length === 0) {
      welcomeEl.classList.remove("hidden");
      chatScrollEl.scrollTop = 0;
      return;
    }
    welcomeEl.classList.add("hidden");

    for (const msg of conv.messages) {
      messagesEl.appendChild(createMessageElement(msg));
    }
    scrollToBottom(true);
  }

  function scrollToBottom(force = false) {
    const nearBottom =
      chatScrollEl.scrollHeight - chatScrollEl.scrollTop - chatScrollEl.clientHeight < 140;
    if (force || nearBottom) {
      chatScrollEl.scrollTop = chatScrollEl.scrollHeight;
    }
  }

  function setBusy(busy) {
    isStreaming = busy;
    inputEl.disabled = busy;
    sendBtn.classList.toggle("hidden", busy);
    stopBtn.classList.toggle("hidden", !busy);
    if (busy) {
      setStatus("busy", "Thinking…");
    } else {
      setStatus("ok", statusText.dataset.ready || "Ready");
      inputEl.focus();
    }
  }

  // ---------- Markdown (safe, minimal) ----------
  function escapeHtml(s) {
    return s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderMarkdown(text) {
    const parts = [];
    const fence = /```(\w*)\n?([\s\S]*?)```/g;
    let last = 0;
    let m;
    while ((m = fence.exec(text)) !== null) {
      parts.push({ type: "text", value: text.slice(last, m.index) });
      parts.push({ type: "code", lang: m[1] || "", value: m[2].replace(/\n$/, "") });
      last = m.index + m[0].length;
    }
    parts.push({ type: "text", value: text.slice(last) });

    let html = "";
    for (const part of parts) {
      if (part.type === "code") {
        html +=
          `<div class="code-block"><div class="code-head"><span>${escapeHtml(
            part.lang || "code"
          )}</span><button class="copy-code" type="button">Copy</button></div>` +
          `<pre><code>${escapeHtml(part.value)}</code></pre></div>`;
      } else {
        html += renderTextBlock(part.value);
      }
    }
    return html;
  }

  function renderInline(s) {
    let out = escapeHtml(s);
    out = out.replace(/`([^`\n]+)`/g, '<code class="inline">$1</code>');
    out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return out;
  }

  function renderTextBlock(block) {
    if (!block.trim()) return "";
    const lines = block.replace(/\r\n/g, "\n").split("\n");
    let html = "";
    let para = [];
    let listType = null;
    let listItems = [];

    const flushPara = () => {
      if (para.length) {
        html += "<p>" + para.map(renderInline).join("<br>") + "</p>";
        para = [];
      }
    };
    const flushList = () => {
      if (listType) {
        html +=
          `<${listType}>` +
          listItems.map((li) => `<li>${renderInline(li)}</li>`).join("") +
          `</${listType}>`;
        listType = null;
        listItems = [];
      }
    };

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      const heading = line.match(/^(#{1,3})\s+(.*)$/);
      const ul = line.match(/^\s*[-*+]\s+(.*)$/);
      const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
      const quote = line.match(/^>\s?(.*)$/);
      const hr = /^\s*([-*_])\s*(\1\s*){2,}$/.test(line);

      if (heading) {
        flushPara(); flushList();
        const level = heading[1].length;
        html += `<h${level}>${renderInline(heading[2])}</h${level}>`;
      } else if (hr) {
        flushPara(); flushList();
        html += "<hr>";
      } else if (ul) {
        flushPara();
        if (listType && listType !== "ul") flushList();
        listType = "ul"; listItems.push(ul[1]);
      } else if (ol) {
        flushPara();
        if (listType && listType !== "ol") flushList();
        listType = "ol"; listItems.push(ol[1]);
      } else if (quote) {
        flushPara(); flushList();
        html += `<blockquote>${renderInline(quote[1])}</blockquote>`;
      } else if (line.trim() === "") {
        flushPara(); flushList();
      } else {
        flushList();
        para.push(line);
      }
    }
    flushPara(); flushList();
    return html;
  }

  messagesEl.addEventListener("click", (e) => {
    const copyCode = e.target.closest(".copy-code");
    if (copyCode) {
      const code = copyCode.closest(".code-block").querySelector("code");
      copyText(code ? code.textContent : "");
      copyCode.textContent = "Copied!";
      setTimeout(() => (copyCode.textContent = "Copy"), 1200);
    }
  });

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch { /* ignore */ }
      ta.remove();
    }
  }

  // ---------- Chat flow ----------
  function makeTitle(text) {
    const clean = text.replace(/\s+/g, " ").trim();
    const words = clean.split(" ").slice(0, 6).join(" ");
    return words.length < clean.length ? words + "…" : words;
  }

  async function sendMessage(text) {
    const content = (text ?? inputEl.value).trim();
    if (!content || isStreaming) return;

    let conv = currentConversation();
    if (!conv) conv = createConversation();

    if (conv.messages.length === 0) conv.title = makeTitle(content);

    // If the previous conversation already ended, start a fresh one
    if (conv.messages.length > 0 && conv.messages.every((m) => m.content !== "")) {
      // still continue the current conversation
    }

    conv.messages.push({ role: "user", content });
    conv.updatedAt = Date.now();
    saveConversations();
    syncConversationToServer(conv);

    inputEl.value = "";
    autoResizeInput();

    welcomeEl.classList.add("hidden");
    messagesEl.appendChild(createMessageElement({ role: "user", content }));

    const assistantMsg = { role: "assistant", content: "", sources: null };
    conv.messages.push(assistantMsg);
    const assistantRow = createMessageElement(assistantMsg);
    const bubble = assistantRow.querySelector(".bubble");
    bubble.innerHTML = '<span class="dots"><i></i><i></i><i></i></span>';
    messagesEl.appendChild(assistantRow);
    scrollToBottom(true);

    historyCount.textContent = String(conversations.length);
    setBusy(true);

    abortController = new AbortController();
    let firstDelta = true;

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: conv.id,
          messages: conv.messages
            .filter((m) => m.content)
            .map((m) => ({ role: m.role, content: m.content })),
        }),
        signal: abortController.signal,
      });

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(errText || "Request failed (" + response.status + ")");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let idx;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const chunk = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          for (const line of chunk.split("\n")) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const dataStr = trimmed.slice(5).trim();
            if (!dataStr) continue;
            let payload;
            try { payload = JSON.parse(dataStr); } catch { continue; }
            if (payload.status === "searching") {
              setStatus("busy", "Searching the web…");
            } else if (payload.sources) {
              assistantMsg.sources = payload.sources;
            } else if (payload.delta) {
              if (firstDelta) {
                firstDelta = false;
                bubble.innerHTML = "";
                setStatus("busy", "Writing…");
              }
              assistantMsg.content += payload.delta;
              bubble.innerHTML = renderMarkdown(assistantMsg.content) + renderSources(assistantMsg.sources);
              scrollToBottom();
            } else if (payload.error) {
              throw new Error(payload.error);
            }
          }
        }
      }

      if (!assistantMsg.content) {
        assistantMsg.content = "_(No response received.)_";
      }
      // Always end with the fully-rendered reply + sources, even if the stream was short.
      bubble.innerHTML = renderMarkdown(assistantMsg.content) + renderSources(assistantMsg.sources);
      setStatus("ok", statusText.dataset.ready || "Ready");
    } catch (err) {
      if (err.name === "AbortError") {
        if (!assistantMsg.content) assistantMsg.content = "_(Stopped)_";
        bubble.innerHTML = renderMarkdown(assistantMsg.content) + renderSources(assistantMsg.sources);
        setStatus("ok", "Stopped");
      } else {
        const message = String(err.message || err);
        // A provider error (bad key, quota) is not the same as the backend being down.
        const isProviderError = /Provider error|Gemini error|API error|rate limit|401|429/i.test(message);
        if (isProviderError) {
          assistantMsg.content =
            "**The AI provider returned an error.**\n\n" + message + "\n\n" +
            "Check the API key / model settings in the terminal where the server is running, then try again.";
          bubble.innerHTML = renderMarkdown(assistantMsg.content);
          setStatus("error", "Provider error");
        } else {
          assistantMsg.content =
            "**Could not reach the backend.**\n\n" +
            "Make sure `app.py` (or `node server.js`) is running and open the app at " +
            "`http://localhost:8000` — not by double-clicking `index.html`.\n\n" +
            "```\n" + message + "\n```";
          bubble.innerHTML = renderMarkdown(assistantMsg.content);
          setStatus("error", "Offline");
        }
      }
    } finally {
      abortController = null;
      conv.updatedAt = Date.now();
      saveConversations();
      syncConversationToServer(conv);
      setBusy(false);
      renderHistory();
    }
  }

  function stopStreaming() {
    if (abortController) abortController.abort();
  }

  // ---------- Input ----------
  function autoResizeInput() {
    inputEl.style.height = "auto";
    inputEl.style.height = Math.min(inputEl.scrollHeight, 200) + "px";
  }

  inputEl.addEventListener("input", autoResizeInput);
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });

  composerEl.addEventListener("submit", (e) => {
    e.preventDefault();
    sendMessage();
  });
  stopBtn.addEventListener("click", stopStreaming);

  suggestionsEl.addEventListener("click", (e) => {
    const card = e.target.closest(".card");
    if (card) sendMessage(card.dataset.prompt);
  });

  newChatBtn.addEventListener("click", () => {
    if (isStreaming) return;
    if (activeId) {
      const conv = currentConversation();
      if (conv && conv.messages.length === 0) {
        // already on an empty chat — just go back to it
        renderMessages();
        showView("chat");
        inputEl.focus();
        return;
      }
    }
    createConversation();
    renderMessages();
    showView("chat");
    inputEl.focus();
  });

  brandBtn.addEventListener("click", () => {
    if (isStreaming) return;
    showView("chat");
  });

  // ---------- Connect AI dialog ----------
  function setConnectMsg(kind, text) {
    connectMsg.className = "modal-msg" + (kind ? " " + kind : "");
    connectMsg.textContent = text || "";
  }

  function providerDef(id) {
    return (configInfo && configInfo.providers || []).find((p) => p.id === id) || null;
  }

  function renderProviderGrid() {
    providerGrid.innerHTML = "";
    const list = (configInfo && configInfo.providers) || [];
    for (const p of list) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "provider-btn" + (p.id === selectedProvider ? " selected" : "");
      btn.dataset.id = p.id;
      btn.innerHTML =
        (p.id === "groq" || p.id === "gemini" ? '<span class="pb-badge">Free</span>' : "") +
        `<span class="pb-label">${escapeHtml(p.label)}</span>` +
        `<span class="pb-sub">${p.needsKey ? "API key" : "No key needed"}</span>`;
      btn.addEventListener("click", () => {
        selectedProvider = p.id;
        renderProviderGrid();
        renderProviderFields();
        setConnectMsg("", "");
      });
      providerGrid.appendChild(btn);
    }
  }

  function renderProviderFields() {
    const p = providerDef(selectedProvider);
    if (!p) return;
    // model select
    modelSelect.innerHTML = "";
    for (const m of p.models || [p.defaultModel]) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = m;
      modelSelect.appendChild(opt);
    }
    modelSelect.value = p.defaultModel;
    // key field visibility
    keyInput.parentElement.style.display = p.needsKey ? "flex" : "none";
    keyInput.placeholder = p.needsKey ? "Paste your " + p.label + " API key…" : "";
    getKeyLink.style.display = p.needsKey ? "" : "none";
    getKeyLink.onclick = () => window.open(p.keyUrl, "_blank", "noopener");
  }

  async function openConnectModal() {
    selectedProvider = (configInfo && configInfo.provider) || "groq";
    keyInput.value = "";
    setConnectMsg("", "");
    disconnectBtn.style.display = configInfo && configInfo.connected ? "" : "none";
    if (!configInfo) {
      try {
        const res = await fetch("/api/config");
        if (res.ok) configInfo = await res.json();
      } catch {}
    }
    renderProviderGrid();
    renderProviderFields();
    connectModal.classList.remove("hidden");
    if (providerDef(selectedProvider) && providerDef(selectedProvider).needsKey) keyInput.focus();
  }

  function closeConnectModal() {
    connectModal.classList.add("hidden");
  }

  async function saveConnectForm() {
    const p = providerDef(selectedProvider);
    if (!p) return;
    const key = keyInput.value.trim();
    if (p.needsKey && !key) {
      setConnectMsg("error", "Please paste an API key.");
      keyInput.focus();
      return;
    }
    connectSave.disabled = true;
    setConnectMsg("busy", "Testing the connection…");
    try {
      const res = await fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: selectedProvider, key, model: modelSelect.value }),
      });
      const data = await res.json();
      if (!data.ok) {
        setConnectMsg("error", data.error || "Could not connect. Check the key and try again.");
        return;
      }
      setConnectMsg("ok", "Connected to " + p.label + "! You can start chatting.");
      await loadStatus();
      setTimeout(closeConnectModal, 700);
    } catch (e) {
      setConnectMsg("error", "Could not reach the server: " + (e.message || e));
    } finally {
      connectSave.disabled = false;
    }
  }

  async function disconnectProvider() {
    try {
      await fetch("/api/config", { method: "DELETE" });
      setConnectMsg("", "Disconnected.");
      await loadStatus();
      closeConnectModal();
    } catch {}
  }

  statusPill.addEventListener("click", openConnectModal);
  connectAiBtn.addEventListener("click", openConnectModal);
  connectClose.addEventListener("click", closeConnectModal);
  connectModal.addEventListener("click", (e) => { if (e.target === connectModal) closeConnectModal(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !connectModal.classList.contains("hidden")) closeConnectModal(); });
  connectSave.addEventListener("click", saveConnectForm);
  keyInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); saveConnectForm(); } });
  disconnectBtn.addEventListener("click", disconnectProvider);

  // ---------- Boot ----------
  async function loadStatus() {
    try {
      const res = await fetch("/api/status");
      if (!res.ok) throw new Error("status " + res.status);
      const info = await res.json();
      const isDemo = info.mode === "demo";
      const ready = isDemo
        ? "Offline · no AI key"
        : "Connected · " + info.model + (info.search ? " · web search" : "");
      statusText.dataset.ready = ready;
      setStatus(isDemo ? "offline" : "ok", ready);
      offlineBanner.classList.toggle("hidden", !isDemo);
      // keep the dialog's copy of config in sync
      try {
        const cres = await fetch("/api/config");
        if (cres.ok) configInfo = await cres.json();
      } catch {}
    } catch {
      statusText.dataset.ready = "Offline";
      setStatus("error", "Backend offline");
      offlineBanner.classList.add("hidden");
    }
  }

  function init() {
    historyCount.textContent = String(conversations.length);
    renderMessages();
    renderHistory();
    autoResizeInput();
    loadStatus();
    loadConversationsFromServer();
    inputEl.focus();
  }

  init();
})();
