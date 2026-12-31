/**
 * Chat interface controller.
 * Manages the fake chat interaction, section visibility, and localStorage persistence.
 *
 * Sections live in src/content/sections; chat copy and command words live in
 * src/data/content.json:
 *   - New menu option:   add an .mdx file to src/content/sections
 *   - New command alias: add a word to `chat.commands`
 *   - New command:       add it to `chat.commands`, then add a handler to `commandHandlers`
 *
 * To find elements, use an ID or a class starting with `js-`, not a style class.
 * Style classes can then be renamed freely, unless they appear in this file: state
 * classes like `is-open`, and those on the messages it creates. Rename those here too.
 */

const STORAGE_KEY = "chat_history";
const SECTION_KEY = "current_section";
const MODE_KEY = "chat_mode";

const LEAVE_MS = 280; // how long a section takes to fade out
const ENTER_DELAY_MS = 200; // wait before fading in its replacement

// Below this width the chat is a drawer. Keep in step with the media queries in
// global.css and the components.
const smallScreen = window.matchMedia("(width < 900px)");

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
let drawerOpen = false; // only has an effect on small screens
let place = 0; // scroll mode: how far through the current section, 0 to 1

// ─── DOM refs ────────────────────────────────────────────────────────────────

let $page,
  $panel,
  $openBtn,
  $barText,
  $closeBtn,
  $messages,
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
  $page = document.querySelector(".js-l-page");
  $panel = document.getElementById("chat-panel");
  $openBtn = document.getElementById("chat-open-btn");
  $barText = document.getElementById("chat-bar-text");
  $closeBtn = document.getElementById("chat-close-btn");
  config = JSON.parse($panel.dataset.config);

  $messages = document.getElementById("chat-messages");
  $input = document.getElementById("chat-input");
  $clearBtn = document.getElementById("chat-clear-btn");
  $modeBadge = document.getElementById("mode-badge");
  $statusDot = document.getElementById("chat-status-dot");
  $statusText = document.getElementById("chat-status-text");
  $mainContent = document.getElementById("js-main__content");
  $scrollBanner = document.querySelector(".js-scroll-mode__banner");
  $sections = [...document.querySelectorAll(".js-content-section")];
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

  // Open on arrival, but out of the way for visitors who come back mid-article
  setDrawer(!state.history.some(({ type }) => type === "user"));
  initDrawer();
  keepPlaceOnResize();

  document.getElementById("chat-form").addEventListener("submit", (e) => {
    e.preventDefault();
    handleInput();
  });

  $clearBtn.addEventListener("click", clearHistory);

  $mainContent.addEventListener("scroll", followScroll, { passive: true });

  $offlineSection
    .querySelector(".js-offline-cta")
    .addEventListener("click", triggerRestart);
}

// ─── Input Handler ───────────────────────────────────────────────────────────

function handleInput() {
  const raw = $input.value.trim();
  if (!raw) return;

  $input.value = "";
  submit(raw);
}

/** Act on something the visitor typed, or on the menu item they tapped. */
function submit(raw) {
  const input = raw.toLowerCase();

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
      setTimeout(() => {
        switchSection(sectionId);
        setDrawer(false);
      }, 150);
    });
    return;
  }

  // Unknown
  reply(config.messages.unknown, 400);
  reply(config.messages.options, 1000);
}

// ─── Drawer (small screens) ──────────────────────────────────────────────────

function initDrawer() {
  $openBtn.addEventListener("click", () => setDrawer(true));
  $closeBtn.addEventListener("click", () => setDrawer(false));
  $panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape") setDrawer(false);
  });

  smallScreen.addEventListener("change", () => {
    $panel.classList.remove("is-sliding");
    setDrawer(drawerOpen);
    // Menu items are buttons on small screens and plain text on large ones
    $messages
      .querySelectorAll(".js-chat-menu-item")
      .forEach((el) => el.replaceWith(createMenuItem(el.textContent)));
  });

  // On-screen keyboards cover the page without resizing it, so lift the drawer
  let lastCovered = 0;
  const liftDrawer = () => {
    const { offsetTop, height, scale } = window.visualViewport;
    if (scale > 1.01) return; // pinch zoom, not a keyboard
    const covered = Math.max(
      0,
      Math.round($page.getBoundingClientRect().bottom - (offsetTop + height)),
    );
    // Also runs as the page shifts, which mustn't move the messages
    if (covered === lastCovered) return;
    lastCovered = covered;
    $page.style.setProperty("--keyboard-h", `${covered}px`);
    if (covered > 0) scrollMessages();
  };
  window.visualViewport?.addEventListener("resize", liftDrawer);
  window.visualViewport?.addEventListener("scroll", liftDrawer);
}

function setDrawer(open) {
  // Checked first, as making something inert takes its focus away
  const panelHadFocus = $panel.contains(document.activeElement);
  const barHadFocus = document.activeElement === $openBtn;
  const wasOpen = drawerOpen;
  drawerOpen = open;
  if (smallScreen.matches && open !== wasOpen) {
    $panel.classList.add("is-sliding");
  }
  $panel.classList.toggle("is-open", open);
  $openBtn.setAttribute("aria-expanded", open);
  // Keep keyboards and screen readers out of whichever part is hidden
  $panel.inert = smallScreen.matches && !open;
  $openBtn.inert = open;

  if (!smallScreen.matches || open === wasOpen) return;
  if (open) {
    scrollMessages();
    // Not the input, as that would bring up the on-screen keyboard. Nor on page
    // load, when the visitor hasn't asked for the chat.
    if (barHadFocus) $closeBtn.focus();
  } else if (panelHadFocus) {
    $openBtn.focus({ preventScroll: true });
  }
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
  place = 0; // may be left over from an earlier visit to scroll mode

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

/**
 * Scroll mode on small screens: text reflows when the screen is rotated, so go
 * back to the same point in the current section.
 */
function keepPlaceOnResize() {
  let width = $mainContent.clientWidth;
  let wasSmall = smallScreen.matches;

  new ResizeObserver(() => {
    // Switching layout reflows the text even if this column's width stays the
    // same, as it does when an 820 x 1180 tablet is rotated
    const changed =
      $mainContent.clientWidth !== width || smallScreen.matches !== wasSmall;
    const involvesSmall = wasSmall || smallScreen.matches;
    width = $mainContent.clientWidth;
    wasSmall = smallScreen.matches;
    if (!changed || !involvesSmall || state.mode !== "scroll") return;

    const section = findSection(state.currentSection);
    $mainContent.scrollTop =
      section.offsetTop -
      $scrollBanner.offsetHeight +
      place * section.offsetHeight;
  }).observe($mainContent);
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
  setDrawer(false);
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
  $barText.textContent = $input.placeholder;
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
  setDrawer(false);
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
  setDrawer(true);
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
  bubble.className = `chat-msg-bubble ${type === "user" ? "body--small" : "mono--medium"}`;
  if (type === "system") {
    // Each line keeps its line break, so the text reads the same either way
    const lines = text.match(/.*\n|.+$/g) ?? [];
    bubble.append(
      ...lines.map((line) => (menuLabel(line) ? createMenuItem(line) : line)),
    );
  } else {
    bubble.textContent = text;
  }

  const timestamp = document.createElement("div");
  timestamp.className = "chat-msg-timestamp mono--extra-small";
  timestamp.textContent = formatTime(ts);

  msg.appendChild(bubble);
  msg.appendChild(timestamp);
  $messages.appendChild(msg);
}

/** The label in a menu line like "  2 — INTRO", if that section still exists. */
function menuLabel(line) {
  const label = line.match(/^\s*\d+ — (.+)/)?.[1].trim();
  const exists = $sections.some(
    (s) => s.dataset.menuLabel === label?.toLowerCase(),
  );
  return exists ? label : null;
}

function createMenuItem(line) {
  const item = document.createElement(smallScreen.matches ? "button" : "span");
  item.className = "chat-menu-item js-chat-menu-item";
  item.textContent = line;
  if (smallScreen.matches) {
    item.type = "button";
    item.addEventListener("click", () => {
      // One at a time: ignore taps while the last choice is still opening
      if ($messages.querySelector(".js-typing-indicator")) return;
      submit(menuLabel(line));
    });
  }
  return item;
}

function showTyping(callback) {
  const indicator = document.createElement("div");
  indicator.className =
    "chat-msg chat-msg-system typing-indicator js-typing-indicator";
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

/** Show the latest message: its end, or its start if the drawer can't fit it. */
function scrollMessages() {
  requestAnimationFrame(() => {
    const latest = $messages.lastElementChild;
    const tooTall = latest?.offsetHeight > $messages.clientHeight;
    $messages.scrollTop =
      smallScreen.matches && tooTall
        ? latest.offsetTop - $messages.offsetTop - 16 // the panel's padding
        : $messages.scrollHeight;
  });
}

// ─── Header Label ─────────────────────────────────────────────────────────────

function updateHeaderLabel(sectionId) {
  if (!$headerLabel) return;
  const label = findSection(sectionId)?.querySelector(
    ".js-section-label",
  );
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
  place =
    ($mainContent.scrollTop + $scrollBanner.offsetHeight - section.offsetTop) /
    section.offsetHeight;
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
