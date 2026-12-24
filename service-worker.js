// Passes messages between the Cinema page (top frame) and the player frames of the same tab.
// It has no account and no connection to the Love server of its own.
importScripts("shared.js");

const incognito = chrome.extension.inIncognitoContext;
const RULE_BASE = incognito ? 10 : 0; // session rule ids must not collide across split incognito

// tabs: Cinema tabs { [tabId]: { connected, seen } }; controller: the one tab that syncs.
// media: what each frame of the controller tab could play; playback: the one frame that does sync.
// resume: where the couple is in the film, for a player that has just loaded.
let state = { tabs: {}, controller: null, controlsFrame: null, controlsCount: 0, media: {}, playback: null, resume: null };
const settings = { extensionEnabled: true, videoSyncEnabled: true };

const ready = Promise.all([
  chrome.storage.local.get(settings).then((data) => Object.assign(settings, data)),
  chrome.storage.session.get("state").then((data) => data.state && (state = data.state)),
]);
const save = () => chrome.storage.session.set({ state });

// 1.x kept a sign-in token here.
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.remove(["token", "relationshipId", "serverUrl", "urlSyncEnabled"]);
});

const on = () => settings.extensionEnabled !== false;
const inControl = (tabId) => on() && state.controller === tabId;

function toTop(tabId, message) {
  chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => {});
}
// Every frame hears these; the page bridge ignores "player:" types.
function toFrames(tabId, message, options) {
  chrome.tabs.sendMessage(tabId, message, options).catch(() => {});
}

const statusFor = (tabId) => ({
  type: "status",
  active: inControl(tabId),
  videoSync: settings.videoSyncEnabled !== false,
});
const playerConfig = (tabId) => ({
  type: "player:config",
  enabled: on(),
  videoSync: settings.videoSyncEnabled !== false,
  film: state.controller === tabId && state.playback !== null,
});

function announce() {
  for (const id of Object.keys(state.tabs).map(Number)) {
    toTop(id, statusFor(id));
    toFrames(id, playerConfig(id));
  }
}

// --- Header rules: only inside Cinema tabs, only while switched on ---
let ruleQueue = Promise.resolve();
function applyRules() {
  ruleQueue = ruleQueue.then(async () => {
    const tabIds = on() ? Object.keys(state.tabs).map(Number) : [];
    const condition = {
      tabIds,
      resourceTypes: ["sub_frame"],
      excludedRequestDomains: ["love-weld-seven.vercel.app", "mylove-s5ea.onrender.com"],
    };
    const remove = (header) => ({ type: "modifyHeaders", responseHeaders: [{ header, operation: "remove" }] });
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [RULE_BASE + 1, RULE_BASE + 2, RULE_BASE + 3],
      addRules: tabIds.length
        ? [
            { id: RULE_BASE + 1, priority: 1, condition, action: remove("x-frame-options") },
            // A policy cannot be edited, only removed, so remove it only when it is the one blocking framing.
            {
              id: RULE_BASE + 2,
              priority: 1,
              condition: {
                ...condition,
                responseHeaders: [{ header: "content-security-policy", values: ["*frame-ancestors*"] }],
              },
              action: remove("content-security-policy"),
            },
            // The Cinema page looks film numbers up here, and this service does not allow other sites to read it.
            {
              id: RULE_BASE + 3,
              priority: 1,
              condition: { tabIds, resourceTypes: ["xmlhttprequest"], requestDomains: ["api2.imdb4.shop"] },
              action: {
                type: "modifyHeaders",
                responseHeaders: [{ header: "access-control-allow-origin", operation: "set", value: "*" }],
              },
            },
          ]
        : [],
    });
  }).catch((err) => console.error("Love Sync: could not update frame rules", err));
  return ruleQueue;
}

// --- Player frames ---
function inject(tabId, frameId) {
  const target = { tabId, frameIds: [frameId] };
  chrome.scripting.executeScript({ target, files: ["player.js"] }).catch(() => {});
  chrome.scripting.insertCSS({ target, files: ["cinema.css"] }).catch(() => {});
}

async function injectAll(tabId) {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null)) || [];
  for (const frame of frames) if (frame.frameId !== 0) inject(tabId, frame.frameId);
}

// --- Which frame has the film, and which lists the controls ---
const NO_CONTROLS = { servers: [], languages: [], episodes: [], quality: [] };

function resetControls() {
  if (state.controlsFrame === null) return;
  state.controlsFrame = null;
  state.controlsCount = 0;
  if (state.tabs[state.controller]) toTop(state.controller, { type: "controls", frame: 0, controls: NO_CONTROLS });
}

const largest = (kind) =>
  Object.keys(state.media)
    .map(Number)
    .filter((id) => state.media[id].kind === kind)
    .sort((a, b) => state.media[b].area - state.media[a].area)[0] ?? null;

// Forget frames that are gone, then choose again. The chosen frame stays unless another is clearly larger.
async function chooseFrames() {
  const tabId = state.controller;
  const frames = await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null);
  if (frames) {
    const alive = new Set(frames.map((f) => f.frameId));
    for (const id of Object.keys(state.media)) if (!alive.has(Number(id))) delete state.media[id];
    if (state.controlsFrame !== null && !alive.has(state.controlsFrame)) resetControls();
  }
  const before = state.playback === null;
  const best = largest("film");
  const current = state.media[state.playback];
  if (best === null || current?.kind !== "film" || state.media[best].area > current.area * 1.2) state.playback = best;
  if (before !== (state.playback === null)) toFrames(tabId, playerConfig(tabId));
  save();
}

function forgetPlayer() {
  state.media = {};
  state.playback = null;
  state.resume = null;
  resetControls();
}

function takeControl(tabId) {
  if (state.controller === tabId) return;
  forgetPlayer();
  state.controller = tabId;
}

async function addTab(tabId) {
  if (state.tabs[tabId]) return;
  state.tabs[tabId] = { connected: false, seen: 0 };
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!state.tabs[state.controller] || tab?.active) takeControl(tabId);
  await applyRules();
  if (on()) injectAll(tabId);
  save();
  announce();
}

async function removeTab(tabId) {
  if (!state.tabs[tabId]) return;
  delete state.tabs[tabId];
  if (state.controller === tabId) {
    const next = Object.keys(state.tabs)[0];
    takeControl(next ? Number(next) : null);
  }
  toFrames(tabId, { ...playerConfig(tabId), enabled: false });
  await applyRules();
  save();
  announce();
}

const onTopNavigation = (details) => {
  if (details.frameId !== 0) return;
  ready.then(() => (isCinemaUrl(details.url) ? addTab(details.tabId) : removeTab(details.tabId)));
};
chrome.webNavigation.onCommitted.addListener((details) => {
  onTopNavigation(details);
  ready.then(() => {
    if (details.tabId !== state.controller) return;
    if (details.frameId === 0) return forgetPlayer();
    delete state.media[details.frameId];
    if (details.frameId === state.controlsFrame) resetControls();
  });
});
chrome.webNavigation.onHistoryStateUpdated.addListener(onTopNavigation);
chrome.webNavigation.onDOMContentLoaded.addListener((details) => {
  if (details.frameId === 0) return;
  ready.then(() => on() && state.tabs[details.tabId] && inject(details.tabId, details.frameId));
});

function focusTab(tabId) {
  ready.then(() => {
    if (!state.tabs[tabId] || state.controller === tabId) return;
    takeControl(tabId);
    save();
    announce();
  });
}
chrome.tabs.onActivated.addListener(({ tabId }) => focusTab(tabId));
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  const [tab] = await chrome.tabs.query({ active: true, windowId }).catch(() => []);
  if (tab) focusTab(tab.id);
});
chrome.tabs.onRemoved.addListener((tabId) => ready.then(() => removeTab(tabId)));

// --- Where the couple is ---
function remember({ action, time }) {
  if (action === "switch_language" || !Number.isFinite(time)) return;
  const playing = action === "seek" ? !!state.resume?.playing : action === "play";
  state.resume = { time, playing, at: Date.now() };
  save();
}

const resumeNow = () =>
  state.resume && {
    playing: state.resume.playing,
    time: state.resume.time + (state.resume.playing ? Math.max(0, Date.now() - state.resume.at) / 1000 : 0),
  };

// --- Finding a film on 1hd for the page ---
async function resolveLink(title, mediaType) {
  const res = await fetch(`https://1hd.art/search?keyword=${encodeURIComponent(title)}`);
  if (!res.ok) throw new Error("Status: " + res.status);
  const results = (await res.text())
    .split('<div class="item-film">')
    .slice(1)
    .map((item) => {
      const link = /<a href="([^"]+)" title="([^"]+)"/.exec(item);
      const type = /<span class="item">([^<]+)<\/span>/.exec(item);
      return link && { href: link[1], title: link[2], type: (type?.[1] || "").trim().toLowerCase() };
    })
    .filter(Boolean);
  const normalize = (t) => t.toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
  const sameTitle = (r) => normalize(r.title) === normalize(title);
  const sameType = (r) => r.type.includes(mediaType);
  const best =
    results.find((r) => sameType(r) && sameTitle(r)) || results.find(sameTitle) || results.find(sameType) || results[0];
  return best ? new URL(best.href, "https://1hd.art").href : null;
}

// --- Messages ---
function fromPage(message, tabId) {
  switch (message.type) {
    case "hello":
      return addTab(tabId).then(() => {
        if (!state.tabs[tabId]) return null;
        state.tabs[tabId] = { connected: message.connected, seen: Date.now() };
        save();
        return statusFor(tabId);
      });
    case "bye":
      return removeTab(tabId);
    case "resolve":
      if (on()) {
        resolveLink(message.title, message.mediaType)
          .then((watchLink) => watchLink && toTop(tabId, { type: "resolved", movieId: message.movieId, watchLink }))
          .catch((err) => console.error("Love Sync: failed to resolve search link", err));
      }
      return;
  }
  if (!inControl(tabId)) return;
  const forward = (options) => toFrames(tabId, { ...message, type: "player:" + message.type }, options);
  if (message.type === "source") return forgetPlayer();
  if (message.type === "film") {
    // What the server kept, unless something newer has passed through here since.
    if (!state.resume || message.at > state.resume.at) {
      state.resume = { time: message.time, playing: message.status === "playing", at: message.at };
      save();
    }
    return;
  }
  if (message.type === "click") return forward({ frameId: message.frame });
  if (message.type === "video" && settings.videoSyncEnabled === false) return;
  if (message.type === "video") remember(message);
  // Playback goes to the film's frame alone; language and server buttons may be anywhere.
  if (message.type === "countdown" || (message.type === "video" && message.action !== "switch_language")) {
    return chooseFrames().then(() => {
      const frameId = state.playback ?? largest("unloaded");
      if (frameId !== null) forward({ frameId });
    });
  }
  forward();
}

async function fromPlayer(message, tabId, frameId) {
  if (message.type === "player-ready") return { ...playerConfig(tabId), ...(!state.tabs[tabId] && { enabled: false }) };
  if (message.type === "join") {
    if (!inControl(tabId)) return { wait: true };
    state.media[frameId] = { kind: "film", area: message.area };
    await chooseFrames();
    return frameId === state.playback ? { resume: resumeNow() } : { wait: true };
  }
  if (!inControl(tabId)) return;
  if (message.type === "media") {
    if (message.kind) state.media[frameId] = { kind: message.kind, area: message.area };
    else delete state.media[frameId];
    await chooseFrames();
  } else if (message.type === "video" && settings.videoSyncEnabled !== false) {
    if (message.action !== "switch_language" && frameId !== state.playback) return;
    remember(message);
    toTop(tabId, { type: "video", action: message.action, time: message.time, language: message.language });
  } else if (message.type === "controls") {
    await chooseFrames();
    // Several nested frames may report; show the one with the most controls.
    const count = Object.values(message.controls).reduce((sum, list) => sum + list.length, 0);
    if (frameId !== state.controlsFrame && count <= state.controlsCount) return;
    state.controlsFrame = frameId;
    state.controlsCount = count;
    save();
    toTop(tabId, { type: "controls", frame: frameId, controls: message.controls });
  }
}

async function fromPopup(message) {
  if (message.type === "set" && message.key in settings) {
    settings[message.key] = message.value === true;
    await chrome.storage.local.set({ [message.key]: settings[message.key] });
    await applyRules();
    if (on()) Object.keys(state.tabs).forEach((id) => injectAll(Number(id)));
    announce();
  }
  const tab = state.tabs[message.tabId];
  return {
    ...settings,
    cinema: !!tab,
    connected: !!tab?.connected && Date.now() - tab.seen < 15000,
    inControl: state.controller === message.tabId,
  };
}

// One at a time, so a frame's report is handled before the event that follows it.
let playerQueue = Promise.resolve();
function queued(task) {
  const result = playerQueue.then(task);
  playerQueue = result.catch(() => {});
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  ready
    .then(() => {
      if (sender.id !== chrome.runtime.id) return;
      if (sender.url?.startsWith(chrome.runtime.getURL(""))) return fromPopup(message);
      if (!sender.tab) return;
      if (sender.frameId === 0) {
        // After leaving Cinema the only thing still listened to is "bye".
        if (message.type !== "bye" && !isCinemaUrl(sender.tab.url)) return;
        return fromPage(message, sender.tab.id);
      }
      return queued(() => fromPlayer(message, sender.tab.id, sender.frameId));
    })
    .then((reply) => sendResponse(reply ?? null), () => sendResponse(null));
  return true;
});
