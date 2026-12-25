// Passes messages between the Cinema page (top frame) and the player frames of the same tab.
// It has no account and no connection to the Love server of its own.
importScripts("shared.js");

const incognito = chrome.extension.inIncognitoContext;
const RULE_BASE = incognito ? 10 : 0; // session rule ids must not collide across split incognito

// tabs: Cinema tabs { [tabId]: { connected, seen } }; controller: the one tab that syncs.
// media: what each frame of the controller tab could play; playback: the one frame that does sync.
// resume: where the couple is in the film, for a player that has just loaded.
// mirror: the couple's saved server, still to be picked in a newly loaded provider.
let state = { tabs: {}, controller: null, controlsFrame: null, controlsCount: 0, media: {}, playback: null, resume: null, last: null, behind: false, declared: null, switched: 0, mirror: null, mirrorSet: false };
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
  const before = state.playback;
  const best = largest("film");
  const current = state.media[state.playback];
  if (best === null || current?.kind !== "film" || state.media[best].area > current.area * 1.2) state.playback = best;
  if (before !== state.playback && before !== null && state.last) {
    toFrames(tabId, { type: "player:invalidate", load: state.last?.load }, { frameId: before });
  }
  if ((before === null) !== (state.playback === null)) toFrames(tabId, playerConfig(tabId));
  save();
}

function forgetPlayer(tabId) {
  state.media = {};
  state.playback = null;
  state.resume = null;
  state.last = null;
  state.behind = false;
  state.declared = null;
  state.switched = 0;
  state.mirror = null;
  state.mirrorSet = false;
  state.receivedFilm = false;
  state.forgotAt = Date.now();
  state.chosen = null;
  state.restore = null;
  state.outgoing = null;
  state.activeEpisode = null;
  state.following = false;
  resetControls();
  if (tabId !== null) toFrames(tabId, { type: "player:invalidate" });
}

function takeControl(tabId) {
  if (state.controller === tabId) return;
  forgetPlayer(tabId);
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
    if (details.frameId === 0) {
      forgetPlayer(details.tabId);
      return save();
    }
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
const NUMBERED = /^Ep [0-9]{1,4}$/;
const sameEpisode = (a, b) =>
  a === b || (a?.startsWith("Ep ") && b?.startsWith("Ep ") && Number(a.slice(3)) === Number(b.slice(3)));

// A provider can pause the old video long after accepting the click.
function invalidateLoad(active = false) {
  const load = state.last?.load ?? state.outgoing?.load;
  const until = Date.now() + (active ? 3000 : 30000);
  state.outgoing = { load, until };
  toFrames(state.controller, { type: "player:invalidate", load, until });
  state.last = null;
  state.declared = null;
  state.behind = false;
  state.following = false;
}

function remember({ action, time, length, episode }) {
  if (action === "switch_episode") {
    state.resume = null; // a new showing, chosen by name: nothing to judge the next load against
    state.restore = null;
    invalidateLoad(sameEpisode(episode, state.activeEpisode));
    state.activeEpisode = null;
    state.chosen = NUMBERED.test(episode) ? episode : null;
    return save();
  }
  if (action === "switch_language") state.switched = Date.now();
  if (action === "switch_language" || !Number.isFinite(time)) return;
  const playing = action === "seek" ? !!state.resume?.playing : action === "play";
  state.resume = { time, playing, at: Date.now(), duration: length || state.resume?.duration };
  save();
}

const resumeNow = () =>
  state.resume && {
    playing: state.resume.playing,
    time: state.resume.time + (state.resume.playing ? Math.max(0, Date.now() - state.resume.at) / 1000 : 0),
  };

// --- When a newly loaded film is another showing ---
// The same film from another mirror differs by seconds, or by 4.1% at the faster European frame rate.
const otherLength = (a, b) => !!a && !!b && Math.abs(a - b) > Math.max(90, a * 0.05);
const endingFrom = (duration) => duration - Math.max(180, duration * 0.05);
const ending = () => !!state.last?.duration && !!state.resume && resumeNow().time >= endingFrom(state.last.duration);

// Called for the film's frame as a player in it asks where to be. Answers true when the couple has moved on to
// something new: the last film was over or nearly so, or this one is clearly another length.
function newShowing({ load, duration }) {
  const previous = state.last;
  if (previous?.load === load) return false;
  const known = previous?.duration ?? state.resume?.duration;
  const moved = !state.behind // the partner already moved on: just follow
    && Date.now() - state.switched > 60000 // our own language or mirror switch keeps the film
    && (otherLength(known, duration) || ending());
  if (moved) {
    state.declared = { at: Date.now(), from: known ? endingFrom(known) : Infinity };
    state.following = false;
    state.chosen = null;
  }
  state.last = { load, duration };
  state.behind = false;
  save();
  return moved;
}

// The partner's player moved on by itself. Ours, if it is still on the old one, neither sends nor follows
// until it has loaded something new: their positions belong to different films.
function partnerMovedOn({ length }) {
  if (state.declared && Date.now() - state.declared.at < 60000) return; // we both did, at about the same time
  // A correction can only start a load that joined after this announcement.
  state.following = { previous: state.last?.load };
  state.chosen = null;
  state.behind = ending() || otherLength(state.last?.duration, length);
  if (!state.behind) state.resume = null;
  save();
}

// Just after moving on, the other side's last words about the old film, or its start-up "play", change nothing.
function outdated({ action, time }) {
  const since = state.declared ? Date.now() - state.declared.at : Infinity;
  if (since < 30000 && time >= state.declared.from) return true;
  return since < 20000 && action === "play" && time < 15 && !!state.resume && resumeNow().time > time + 1.5;
}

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
  if (message.type === "source") {
    forgetPlayer(tabId);
    return save();
  }
  if (message.type === "film") {
    if (message.server && !state.mirrorSet) state.mirror = message.server;
    // Only restore on entry, or on a reconnect that finds another episode. Live switches have their own event.
    if (!sameEpisode(state.restore?.label, message.episode)) state.restore = null;
    if (NUMBERED.test(message.episode) && (!state.receivedFilm || (message.reconcile && !sameEpisode(state.chosen, message.episode))) && settings.videoSyncEnabled !== false) {
      state.restore ??= { label: message.episode, expires: Date.now() + 45000 };
      state.chosen = message.episode;
      if (state.last) toFrames(tabId, { type: "player:invalidate", load: state.last.load });
      toFrames(tabId, { type: "player:rescan" });
    }
    state.receivedFilm = true;
    // What the server kept wins over anything here from before its last reset, or from while offline.
    if (state.resume && (message.reconcile || state.resume.at < message.reset)) state.resume = null;
    if (message.status && (!state.resume || message.at > state.resume.at)) {
      state.resume = { time: message.time, playing: message.status === "playing", at: message.at, duration: message.length };
    }
    save();
    if (!message.reconcile || state.restore || (state.outgoing && !state.last) || !state.resume || state.behind || settings.videoSyncEnabled === false) return;
    return chooseFrames().then(() => {
      if (state.playback !== null) toFrames(tabId, { type: "player:resume", ...resumeNow() }, { frameId: state.playback });
    });
  }
  if (message.type === "showing_started") {
    if (!state.following || state.behind || state.restore || !state.last || state.last.load === state.following.previous ||
        state.playback === null || settings.videoSyncEnabled === false) return;
    state.following = false;
    state.resume = { time: message.time, at: message.at, playing: true, duration: state.last.duration };
    save();
    return toFrames(tabId, { type: "player:resume", load: state.last.load, ...resumeNow() }, { frameId: state.playback });
  }
  if (message.type === "click" && message.category !== "episodes") state.switched = Date.now();
  if (message.type === "server") {
    state.switched = Date.now();
    state.mirror = message.server;
    state.mirrorSet = false;
    save();
    return toFrames(tabId, { type: "player:rescan" });
  }
  if (message.type === "click") return forward({ frameId: message.frame });
  if (message.type === "video" && settings.videoSyncEnabled === false) return;
  if (message.type === "video" && message.episode === "auto") return partnerMovedOn(message);
  if (message.type === "video") {
    const playback = !message.action.startsWith("switch_");
    if (playback && outdated(message)) return;
    remember(message);
    if (message.action === "switch_episode" && NUMBERED.test(message.episode)) {
      // Clicked as soon as the list shows it: ours may still be loading.
      state.restore = { label: message.episode, expires: Date.now() + 45000 };
      save();
      return toFrames(tabId, { type: "player:rescan" });
    }
    if (playback && (state.behind || state.restore || (state.outgoing && !state.last))) return;
  }
  // Playback goes to the film's frame alone; language, episode and server buttons may be anywhere.
  const playback = message.type === "video" && !message.action.startsWith("switch_");
  if (playback || ["countdown", "toggle", "pause"].includes(message.type)) {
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
    if (!inControl(tabId) || frameId !== state.playback) return { wait: true };
    // Nothing may start before the page has said where the couple is.
    if (!state.receivedFilm && Date.now() - state.forgotAt < 5000) return { wait: true };
    if (state.behind && state.last?.load === message.load) return { wait: true };
    const outgoing = message.held || state.outgoing?.load === message.load;
    if (outgoing && Date.now() < state.outgoing?.until) return { wait: true };
    // Replaced, or the click changed nothing in all that time: the wish is not kept for ever.
    if (state.restore?.switching) state.restore = null;
    // No list, or one that never shows it (a long one in pages): better together than waiting for ever.
    if (state.restore && Date.now() >= state.restore.expires) {
      state.restore = null;
    }
    if (state.last && state.last.load !== message.load) {
      toFrames(tabId, { type: "player:invalidate", load: state.last.load });
    }
    if (state.restore) {
      state.restore.until ??= Date.now() + 6000;
      state.last = { load: message.load, duration: message.duration };
      save();
      return Date.now() < state.restore.until ? { wait: true } : { skip: true };
    }
    if (state.outgoing || outgoing) {
      if (!outgoing) toFrames(tabId, { type: "player:release" });
      state.outgoing = null;
      state.last = { load: message.load, duration: message.duration };
      save();
      // The old player may still be at the previous episode's position.
      return { resume: resumeNow() ?? (outgoing ? { time: 0, playing: message.playing } : undefined) };
    }
    if (!newShowing(message) || settings.videoSyncEnabled === false) return { resume: resumeNow() };
    const { duration: length, playing } = message;
    state.resume = { time: 0, playing, at: Date.now(), duration: length };
    save();
    toTop(tabId, { type: "video", action: "switch_episode", episode: "auto", time: 0, length, playing });
    return { fresh: true };
  }
  if (!inControl(tabId)) return;
  if (message.type === "switching") {
    state.switched = Date.now();
    return save();
  }
  if (message.type === "media") {
    if (message.kind) state.media[frameId] = { kind: message.kind, area: message.area };
    else delete state.media[frameId];
    await chooseFrames();
  } else if (message.type === "video" && settings.videoSyncEnabled !== false) {
    if (!message.action.startsWith("switch_")) {
      if (frameId !== state.playback || !state.last || state.behind || state.restore || message.load !== state.last.load) return;
      if (message.action === "pause") state.following = false;
      // Retain startup playback without commanding a partner still on the old episode.
      if (message.auto && message.action === "play" && message.time < 15 && Date.now() - state.declared?.at < 15000) {
        remember(message);
        return toTop(tabId, { type: "video", action: "play", time: message.time, retainOnly: true });
      }
    }
    const { action, time, language, episode, length } = message;
    if (action === "switch_episode" && NUMBERED.test(episode) && sameEpisode(episode, state.restore?.label ?? state.chosen)) {
      // Found by hand, on another page of the list or after waiting for it: the couple is already there.
      if (state.restore) state.restore.switching = true;
      invalidateLoad();
      return save();
    }
    remember(message);
    toTop(tabId, { type: "video", action, time, language, episode, length });
  } else if (message.type === "controls") {
    await chooseFrames();
    const episodes = message.controls.episodes;
    if (episodes.length) state.activeEpisode = episodes.find((e) => e.active)?.label;
    if (state.restore && !state.restore.switching) {
      const item = episodes.find((e) => sameEpisode(e.label, state.restore.label));
      if (item) {
        if (!item.active) {
          state.restore.switching = true;
          state.chosen = item.label;
          invalidateLoad();
          toFrames(tabId, { type: "player:video", action: "switch_episode", episode: item.label }, { frameId });
        } else {
          state.restore = null;
          if (state.last) toFrames(tabId, { type: "player:invalidate", load: state.last.load });
        }
        save();
      }
    }
    const saved = state.mirror?.toLowerCase().replace(/[^a-z0-9]/g, "");
    const server = saved && message.controls.servers.find((s) => s.label.toLowerCase().replace(/[^a-z0-9]/g, "").includes(saved));
    if (server) {
      state.switched = Date.now();
      if (!server.active) toFrames(tabId, { type: "player:server", server: state.mirror }, { frameId });
      state.mirror = null;
      state.mirrorSet = true;
      save();
    }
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
