/**
 * Chat interface controller.
 * Manages the fake chat interaction, section visibility, and localStorage persistence.
 *
 * Sections live in src/content/sections; chat copy and command words live in
 * src/data/content.json:
 *   - New menu option:   add an .mdx file to src/content/sections
 *   - New command alias: add a word to `chat.commands`
 *   - New command:       add it to `chat.commands`, then add a handler to `commandHandlers`
 */

const STORAGE_KEY = "chat_history";
const SECTION_KEY = "current_section";
const MODE_KEY = "chat_mode";

const LEAVE_MS = 280; // how long a section takes to fade out
const ENTER_DELAY_MS = 200; // wait before fading in its replacement

// Commands available while online. `restart` is handled separately, as it only
// applies while offline.
const commandHandlers = {
  exit: triggerExit,
  scroll: triggerScrollMode,
  chat: triggerChatMode,
};

// ─── State ──────────────────────────────────────────────────────────────────

let config; // `chat` from content.json, passed through ChatPanel's data-config

let state = {
  mode: "chat", // 'chat' | 'scroll'
  currentSection: null, // defaults to the first section
  isOffline: false,
  history: [], // [{type, text, ts}]
};

const fadeOutTimers = new WeakMap(); // element -> timer that will hide it
let jump; // AbortController for the latest scroll mode jump

// ─── DOM refs ────────────────────────────────────────────────────────────────

let $messages,
  $input,
  $clearBtn,
  $modeBadge,
  $statusDot,
  $statusText,
  $mainContent,
  $scrollBanner,
  $sections,
  $offlineSection,
  $headerLabel;

// ─── Init ────────────────────────────────────────────────────────────────────

export function initChat() {
  config = JSON.parse(document.getElementById("chat-panel").dataset.config);

  $messages = document.getElementById("chat-messages");
  $input = document.getElementById("chat-input");
  $clearBtn = document.getElementById("chat-clear-btn");
  $modeBadge = document.getElementById("mode-badge");
  $statusDot = document.getElementById("chat-status-dot");
  $statusText = document.getElementById("chat-status-text");
  $mainContent = document.getElementById("js-main__content");
  $scrollBanner = document.querySelector(".scroll-mode__banner");
  $sections = [...document.querySelectorAll(".content-section")];
  $offlineSection = document.getElementById("offline-section");
  $headerLabel = document.getElementById("header-section-label");

  state.currentSection = $sections[0].dataset.sectionId;
  loadState();

  if (state.history.length > 0) {
    restoreHistory();
    restoreView();
    updateClearBtn();
  } else {
    // Fresh start
    updateHeaderLabel(state.currentSection);
    reply(config.messages.welcome);
  }

  document.getElementById("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    handleInput();
  });

  $clearBtn.addEventListener("click", clearHistory);

  $mainContent.addEventListener("scroll", followScroll, { passive: true });

  $offlineSection
    .querySelector(".offline-cta")
    .addEventListener("click", triggerRestart);
}

// ─── Input Handler ───────────────────────────────────────────────────────────

function handleInput() {
  const raw = $input.value.trim();
  if (!raw) return;

  const input = raw.toLowerCase();
  $input.value = "";

  addMessage("user", raw);

  if (state.isOffline) {
    if (config.commands.restart.includes(input)) {
      triggerRestart();
    } else {
      reply(config.messages.offline, 400);
    }
    return;
  }

  // Commands win over section keywords
  const command = Object.keys(commandHandlers).find((name) =>
    config.commands[name].includes(input),
  );
  if (command) {
    commandHandlers[command]();
    return;
  }

  const matched = matchSection(input);
  if (matched) {
    const { sectionId } = matched.dataset;
    showTyping(() => {
      addMessage(
        "system",
        `${config.messages.accessing} ${sectionId.toUpperCase()}...`,
        false,
      );
      setTimeout(() => switchSection(sectionId), 150);
    });
    return;
  }

  // Unknown
  reply(config.messages.unknown, 400);
  reply(config.messages.options, 1000);
}

// ─── Section Matching ────────────────────────────────────────────────────────

function matchSection(input) {
  // The menu number on its own, then the menu label, then a keyword, then a
  // menu number inside a phrase like "open 2"
  if (/^\d+$/.test(input) && $sections[input]) return $sections[input];

  return (
    $sections.find((section) => section.dataset.menuLabel === input) ??
    $sections.find((section) =>
      section.dataset.keywords
        .split(",")
        .some((k) => k && input.includes(k)),
    ) ??
    $sections[input.match(/\b\d+\b/)?.[0]]
  );
}

// ─── Section Visibility ──────────────────────────────────────────────────────

function findSection(id) {
  return $sections.find((s) => s.dataset.sectionId === id);
}

function visibleSection() {
  return $sections.find((s) => s.classList.contains("is-visible"));
}

/** Fade an element in and scroll back to the top. */
function fadeIn(el, display = "block") {
  el.style.display = display;
  // Force reflow before adding class so transition fires
  void el.offsetHeight;
  el.classList.add("is-visible");
  $mainContent.scrollTop = 0;
}

/** Fade an element out, then remove it from the layout. */
function fadeOut(el) {
  el.classList.add("is-leaving");
  el.classList.remove("is-visible");
  const timer = setTimeout(() => {
    el.classList.remove("is-leaving");
    el.style.display = "none";
  }, LEAVE_MS);
  fadeOutTimers.set(el, timer);
}

/** Show the sections that pass the test and hide the rest, without a fade. */
function showSections(test) {
  $sections.forEach((s) => {
    const show = test(s);
    clearTimeout(fadeOutTimers.get(s)); // or a fade in progress would hide it
    s.classList.toggle("is-visible", show);
    s.classList.remove("is-leaving");
    s.style.display = show ? "block" : "none";
  });
}

function switchSection(newId) {
  if (state.isOffline) return;

  const next = findSection(newId);
  if (!next) return;

  // Every section is already showing in scroll mode, so go to this one
  if (state.mode === "scroll") {
    state.currentSection = newId;
    updateHeaderLabel(newId);
    saveState();
    scrollToSection(next);
    return;
  }

  if (state.currentSection === newId) return;

  const current = visibleSection();
  if (current) fadeOut(current);
  setTimeout(() => fadeIn(next), current ? ENTER_DELAY_MS : 0);

  state.currentSection = newId;
  updateHeaderLabel(newId);
  saveState();
}

/** Scroll mode only: bring a section to the top, just below the banner. */
function scrollToSection(section) {
  // Offsets, unlike getBoundingClientRect(), ignore the section's slide-in
  const align = () => {
    $mainContent.scrollTop = section.offsetTop - $scrollBanner.offsetHeight;
  };
  align();

  // Lazy images in or above the section shift it as they load, so line it up
  // again after each one, until the visitor scrolls or goes elsewhere
  cancelJump();
  jump = new AbortController();
  const { signal } = jump;
  ["wheel", "touchmove", "pointerdown", "keydown"].forEach((type) =>
    $mainContent.addEventListener(type, cancelJump, { signal, passive: true }),
  );
  $sections.slice(0, $sections.indexOf(section) + 1).forEach((s) =>
    s.querySelectorAll("img").forEach((img) => {
      img.addEventListener("load", align, { signal });
      img.loading = "eager";
    }),
  );
}

function cancelJump() {
  jump?.abort();
}

// ─── Mode Switching ───────────────────────────────────────────────────────────

/** Update the page to match state.mode. */
function applyMode() {
  cancelJump();
  const isScroll = state.mode === "scroll";
  showSections(
    (s) => isScroll || s.dataset.sectionId === state.currentSection,
  );
  $mainContent.classList.toggle("scroll-mode", isScroll);
  updateModeBadge();

  updateHeaderLabel(state.currentSection);
  if (isScroll) scrollToSection(findSection(state.currentSection));
}

function updateModeBadge() {
  $modeBadge.textContent = config.modeLabels[state.mode];
}

function triggerScrollMode() {
  state.mode = "scroll";
  applyMode();
  reply(config.messages.scroll);
  saveState();
}

function triggerChatMode() {
  state.mode = "chat";
  applyMode();
  $mainContent.scrollTop = 0;
  reply(config.messages.chat);
  saveState();
}

// ─── Exit / Restart ───────────────────────────────────────────────────────────

/** Update the status line and input hint to match state.isOffline. */
function updateStatus() {
  const { isOffline } = state;
  $statusDot.classList.toggle("active", !isOffline);
  $statusDot.classList.toggle("offline", isOffline);
  $statusText.textContent = isOffline
    ? config.statusOffline
    : config.statusLabel;
  $input.placeholder = isOffline
    ? config.placeholderOffline
    : config.placeholder;
}

function triggerExit() {
  cancelJump();
  state.isOffline = true;
  state.mode = "chat";

  // In scroll mode every section is visible, so hide them all
  $sections.filter((s) => s.classList.contains("is-visible")).forEach(fadeOut);
  setTimeout(() => fadeIn($offlineSection, "flex"), ENTER_DELAY_MS);

  // The offline section can't show while the scroll-mode class is on
  $mainContent.classList.remove("scroll-mode");
  updateModeBadge();
  updateStatus();
  updateHeaderLabel(null);
  reply(config.messages.exit);
  saveState();
}

function triggerRestart() {
  const [firstSection] = $sections;
  state.isOffline = false;
  state.currentSection = firstSection.dataset.sectionId;
  state.mode = "chat";

  fadeOut($offlineSection);
  setTimeout(() => fadeIn(firstSection), ENTER_DELAY_MS);

  $mainContent.classList.remove("scroll-mode");
  updateModeBadge();
  updateStatus();
  updateHeaderLabel(state.currentSection);
  reply(config.messages.restart);
  saveState();
}

// ─── Message Rendering ────────────────────────────────────────────────────────

/** Send a system message after a short pause. */
function reply(text, delay = 300) {
  setTimeout(() => addMessage("system", text), delay);
}

function addMessage(type, text, save = true) {
  const message = { type, text, ts: Date.now() };
  renderMessage(message);
  if (save) {
    state.history.push(message);
    updateClearBtn();
    saveState();
  }
  scrollMessages();
}

function renderMessage({ type, text, ts }) {
  const msg = document.createElement("div");
  msg.className = `chat-msg chat-msg-${type}`;

  const bubble = document.createElement("div");
  bubble.className = "chat-msg-bubble mono--medium";
  bubble.textContent = text;

  const timestamp = document.createElement("div");
  timestamp.className = "chat-msg-timestamp mono--extra-small";
  timestamp.textContent = formatTime(ts);

  msg.appendChild(bubble);
  msg.appendChild(timestamp);
  $messages.appendChild(msg);
}

function showTyping(callback) {
  const indicator = document.createElement("div");
  indicator.className = "chat-msg chat-msg-system typing-indicator";
  indicator.innerHTML = `
    <div class="chat-msg-bubble">
      <span class="typing-dot"></span>
      <span class="typing-dot"></span>
      <span class="typing-dot"></span>
    </div>`;
  $messages.appendChild(indicator);
  scrollMessages();

  setTimeout(() => {
    // Not removeChild: clearing the history may already have removed it
    indicator.remove();
    callback();
  }, 700);
}

function scrollMessages() {
  requestAnimationFrame(() => {
    $messages.scrollTop = $messages.scrollHeight;
  });
}

// ─── Header Label ─────────────────────────────────────────────────────────────

function updateHeaderLabel(sectionId) {
  if (!$headerLabel) return;
  const label = findSection(sectionId)?.querySelector(".section-label");
  $headerLabel.textContent = label ? label.textContent : "";
}

/**
 * In scroll mode, the section in the middle of the view is the current one: the
 * header shows its label, CHAT opens it, and a reload comes back to it.
 */
function followScroll() {
  if (state.mode !== "scroll") return;
  const { top, height } = $mainContent.getBoundingClientRect();
  const middle = top + height / 2;
  const section =
    $sections.findLast((s) => s.getBoundingClientRect().top <= middle) ??
    $sections[0];
  const { sectionId } = section.dataset;
  if (sectionId === state.currentSection) return;

  state.currentSection = sectionId;
  updateHeaderLabel(sectionId);
  saveState();
}

// ─── Clear History ────────────────────────────────────────────────────────────

function clearHistory() {
  state.history = [];
  $messages.innerHTML = "";
  updateClearBtn();
  saveState();
  reply(config.messages.welcome, 100);
}

function updateClearBtn() {
  $clearBtn.classList.toggle("has-history", state.history.length > 0);
}

// ─── Persistence ──────────────────────────────────────────────────────────────

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.history));
    localStorage.setItem(SECTION_KEY, state.currentSection);
    localStorage.setItem(
      MODE_KEY,
      JSON.stringify({
        mode: state.mode,
        isOffline: state.isOffline,
      }),
    );
  } catch (e) {
    // localStorage unavailable
  }
}

function loadState() {
  try {
    const history = localStorage.getItem(STORAGE_KEY);
    const section = localStorage.getItem(SECTION_KEY);
    const modeData = localStorage.getItem(MODE_KEY);

    if (history) state.history = JSON.parse(history);
    // The saved section may have been renamed or removed since
    if (section && findSection(section)) state.currentSection = section;
    if (modeData) {
      const parsed = JSON.parse(modeData);
      state.mode = parsed.mode || "chat";
      state.isOffline = parsed.isOffline || false;
    }
  } catch (e) {
    // Start fresh
  }
}

function restoreHistory() {
  state.history.forEach((msg) => renderMessage(msg));
  scrollMessages();
}

function restoreView() {
  if (state.isOffline) {
    showSections(() => false);
    fadeIn($offlineSection, "flex");
    updateStatus();
    updateModeBadge();
    return;
  }

  applyMode();
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
