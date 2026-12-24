// Injected by the service worker into the frames inside a Cinema tab, and nowhere else.
// It never listens to window messages: commands arrive only from the extension.
(() => {
if (window === window.top || window.__loveSync) return;
window.__loveSync = true;

let enabled = false;
let videoSync = false;
let leftCinemaMode = false; // Escape
let currentAspectMode = "cover";

// Advertisements are short or small, so only a long (or live) video that is on screen can be the film.
const MIN_FILM_SECONDS = 180;
// Also true while the length is not yet known.
const couldBeFilm = (video) => !(video.duration < MIN_FILM_SECONDS);
let chosenAmong = []; // the videos and frames present at the last choice
let filmInTab = false; // another frame, or this one, has been chosen as showing the film

function send(message, callback) {
  try {
    chrome.runtime.sendMessage(message, (reply) => {
      if (!chrome.runtime.lastError) callback?.(reply);
    });
  } catch {
    // The extension was reloaded.
  }
}

// Non-player iframe signatures to exclude from player finder
const NON_PLAYER_PATTERNS = [
  "disqus", "giscus", "facebook", "twitter", "google",
  "ads", "analytics", "tracking", "comment", "chat",
  "recaptcha", "cdn-cgi", "doubleclick", "adsense",
  "widget", "gravatar"
];

// --- SECTION 3: PlayerFinder Engine ---
// The same choice as playback: a video that could be the film wins, a short one (an advertisement) never counts,
// and a frame or box is only enlarged when it clearly dwarfs every other candidate.
function isNonPlayerIframe(src) {
  const lowerSrc = src.toLowerCase();
  return NON_PLAYER_PATTERNS.some(pattern => lowerSrc.includes(pattern));
}

const sizeOf = (el) => {
  const r = el.getBoundingClientRect();
  return r.width * r.height;
};
// Containers that hold a player together with its own controls.
const ENGINE = ".video-js, .plyr, .jwplayer, .artplayer-app, .art-video-player, .html5-video-player";

// What to enlarge. Players (videos and frames) are compared with each other, at the size the page gave them.
// One must be at least twice the size of every other; a video known to be long also beats smaller frames.
// Anything less certain enlarges nothing. Wrappers never compete, so one cannot vouch for a small video inside it.
function findMainPlayer() {
  const players = [
    ...[...document.querySelectorAll("video")].filter(couldBeFilm),
    ...[...document.querySelectorAll("iframe")].filter((el) => el.src && !isNonPlayerIframe(el.src)),
  ]
    .filter((el) => sizeOf(el) >= 10000 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }))
    .sort((a, b) => sizeOf(b) - sizeOf(a));
  const [best, ...rivals] = players;
  if (!best) return null;
  if (best.tagName === "VIDEO" && best.duration >= MIN_FILM_SECONDS && rivals.every((r) => r.tagName === "IFRAME")) return best;
  return rivals.some((r) => sizeOf(r) * 2 > sizeOf(best)) ? null : best;
}

// --- SECTION 4: ControlsFinder Engine ---
function findServers() {
  const results = [];
  const serverPatterns = [
    /server\s*\d*/i, /source/i, /vidcloud/i, /upcloud/i,
    /megacloud/i, /1hd/i, /vidsrc/i, /vidking/i,
    /vidmoly/i, /videasy/i, /vidfast/i, /filemoon/i, /streamtape/i, /doodstream/i, /mp4upload/i
  ];

  const clickables = document.querySelectorAll("a, button, [role='button'], [data-server]");
  for (const el of clickables) {
    const text = el.textContent.trim();
    if (text.length > 0 && text.length < 30) {
      for (const pattern of serverPatterns) {
        if (pattern.test(text)) {
          if (results.some(r => r.el === el)) continue;
          const isActive = el.classList.contains("active") ||
                           el.getAttribute("aria-selected") === "true" ||
                           el.classList.contains("selected");
          results.push({ el, label: text, active: isActive });
          break;
        }
      }
    }
  }
  return results;
}

function findSubDub() {
  const results = [];
  const allElements = document.querySelectorAll("button, a, span, div, li");

  for (const el of allElements) {
    if (el.children.length > 0) continue; // leaf nodes only
    const text = el.textContent.trim().toUpperCase();
    if (text === "SUB" || text === "DUB" ||
        text === "SUBBED" || text === "DUBBED" ||
        text === "JAPANESE" || text === "ENGLISH") {
      const clickTarget = el.closest("button") || el.closest("a") ||
                          el.closest("[role='button']") || el;
      if (results.some(r => r.el === clickTarget)) continue;
      
      const isActive = clickTarget.classList.contains("active") ||
                       clickTarget.getAttribute("aria-selected") === "true" ||
                       clickTarget.classList.contains("selected") ||
                       el.classList.contains("active") ||
                       el.classList.contains("selected");
      results.push({ el: clickTarget, label: text, active: isActive });
    }
  }
  return results;
}

// Some lists mark the chosen episode on the box around its link, when that box holds nothing else to press.
const isChosen = (el) =>
  [el, el.parentElement?.querySelectorAll("a, button, [role='button']").length === 1 && el.parentElement].some((box) =>
    box && (["active", "selected", "current"].some((name) => box.classList.contains(name)) ||
      box.getAttribute("aria-selected") === "true" || !["false", null].includes(box.getAttribute("aria-current"))));

function findEpisodes() {
  const results = [];
  const links = document.querySelectorAll("a, button, [role='button']");
  
  for (const el of links) {
    const text = el.textContent.trim();
    if (/^(ep(?:isode)?\.?\s*)?(\d{1,4})$/i.test(text)) {
      const container = el.closest("[class*='episode'], [class*='Episode'], [id*='episode'], .episodes");
      if (container) {
        if (results.some(r => r.el === el)) continue;
        const isActive = isChosen(el);
        results.push({ el, label: `Ep ${text.replace(/\D/g, "")}`, active: isActive });
      }
    }
    
    const lowerText = text.toLowerCase();
    if (/\bnext\b/.test(lowerText) && /\bep(isode)?\b/.test(lowerText)) {
      results.push({ el, label: "Next ▸", active: false });
    }
    if (/\bprev(ious)?\b/.test(lowerText) && /\bep(isode)?\b/.test(lowerText)) {
      results.push({ el, label: "◂ Prev", active: false });
    }
  }
  return results;
}

function findQuality() {
  const results = [];
  const qualityPatterns = [/\d{3,4}p/i, /4k/i, /hd/i, /fhd/i, /uhd/i, /auto/i];

  const clickables = document.querySelectorAll("a, button, [role='button'], li, span");
  for (const el of clickables) {
    const text = el.textContent.trim();
    if (text.length > 0 && text.length < 15) {
      for (const pattern of qualityPatterns) {
        if (pattern.test(text)) {
          if (results.some(r => r.el === el)) continue;
          const isActive = el.classList.contains("active") || el.classList.contains("selected");
          results.push({ el, label: text, active: isActive });
          break;
        }
      }
    }
  }
  return results;
}

// --- SECTION 5: CinemaMode Engine ---
function findPlayerSection(el) {
  if (!el) return el;
  // A player library's container keeps its controls.
  const engine = el.closest(ENGINE);
  if (engine) return engine;
  // Otherwise a player box, or the video's own parent (custom controls), but never one shared with another player.
  const others = [...document.querySelectorAll("video, iframe")].filter((m) => m !== el && sizeOf(m) >= 10000);
  const alone = (box) => box && box !== document.body && !others.some((m) => box.contains(m));
  const box = el.closest(
    "#player, .player-container, .watching-player, #player-holder, #iframe-embed, #video-player, [id*='player-box'], " +
    "[class*='player-wrapper'], [class*='PlayerWrapper'], [class*='player_wrapper'], [class*='playerContainer']"
  );
  if (alone(box)) return box;
  return el.tagName === "VIDEO" && alone(el.parentElement) ? el.parentElement : el;
}

function cleanNativeControlsFromSection(section, originalStylesMap) {
  if (!section) return;
  // Hide site-specific control bars, server bars, or episode bars that might be nested inside or around section
  const siteBars = section.querySelectorAll(
    "[class*='controls-bar'], [class*='control-bar'], [class*='server-list'], [class*='servers-list'], [class*='episodes-list'], [class*='player-footer'], [class*='player-bottom'], [class*='site-controls']"
  );
  siteBars.forEach(bar => {
    // Only hide if it's not part of ArtPlayer / Plyr / JWPlayer / VideoJS built-in player controls
    if (!bar.closest(".art-controls, .plyr__controls, .jw-controls, .vjs-control-bar")) {
      if (!originalStylesMap.has(bar)) {
        originalStylesMap.set(bar, bar.style.cssText);
      }
      bar.style.setProperty("display", "none", "important");
      bar.style.setProperty("visibility", "hidden", "important");
      bar.style.setProperty("opacity", "0", "important");
    }
  });
}

function hideSiblings(section, hidden) {
  let current = section;
  while (current && current !== document.body) {
    const parent = current.parentElement;
    if (parent) {
      Array.from(parent.children).forEach(sibling => {
        if (sibling !== current && 
            sibling.id !== "love-sync-countdown" &&
            sibling.id !== "love-sync-trailer-blocked") {
          // Leave provider changes to inline styles intact while the sibling is hidden.
          hidden.add(sibling);
          const rival = sibling.matches("video, iframe") || sibling.querySelector("video, iframe");
          sibling.setAttribute("data-love-sync-hidden", rival ? "rival" : "");
        }
      });
    }
    current = parent;
  }
}

function maximizeElement(el, originalStylesMap) {
  if (!originalStylesMap.has(el)) {
    originalStylesMap.set(el, el.style.cssText);
  }
  
  el.setAttribute("data-love-sync-player", "true");
  el.style.setProperty("position", "fixed", "important");
  el.style.setProperty("top", "0", "important");
  el.style.setProperty("left", "0", "important");
  el.style.setProperty("width", "100vw", "important");
  el.style.setProperty("height", "100vh", "important");
  el.style.setProperty("z-index", "2147483646", "important");
  el.style.setProperty("background", "black", "important");
  el.style.setProperty("border", "none", "important");
  el.style.setProperty("margin", "0", "important");
  el.style.setProperty("padding", "0", "important");
  el.style.setProperty("box-shadow", "none", "important");
}

const cinemaMode = {
  active: false,
  originalStyles: new Map(),
  hidden: new Set(),
  playerEl: null,
  sectionEl: null,

  toggle() {
    if (this.active) {
      this.deactivate();
    } else {
      const player = findMainPlayer();
      if (player) {
        this.activate(player);
      } else {
        console.warn("Love Sync: Main video player element not found on page.");
      }
    }
  },

  activate(playerEl) {
    if (!playerEl) return;
    this.playerEl = playerEl;
    this.active = true;

    // 1. Walk up to section/container boundary
    const section = findPlayerSection(playerEl);
    this.sectionEl = section;
    
    // 2. Hide all siblings up the tree
    hideSiblings(section, this.hidden);

    // 3. Clean native website control bars nested inside or near section
    cleanNativeControlsFromSection(section, this.originalStyles);
    
    // 4. Maximize the section container to full screen
    maximizeElement(section, this.originalStyles);

    // 5. Ensure all video elements inside section stretch to 100% width/height with current aspect mode
    const videos = section.querySelectorAll ? section.querySelectorAll("video") : (playerEl.tagName === "VIDEO" ? [playerEl] : []);
    videos.forEach(v => {
      if (!this.originalStyles.has(v)) {
        this.originalStyles.set(v, v.style.cssText);
      }
      v.style.setProperty("width", "100%", "important");
      v.style.setProperty("height", "100%", "important");
      v.style.setProperty("max-height", "100vh", "important");
      v.style.setProperty("max-width", "100vw", "important");
      v.style.setProperty("object-fit", currentAspectMode || "cover", "important");
    });
    
    // 6. Save and lock body
    if (!this.originalStyles.has(document.body)) {
      this.originalStyles.set(document.body, document.body.style.cssText);
    }
    document.body.style.setProperty("overflow", "hidden", "important");
    document.body.style.setProperty("background", "black", "important");

    if (!this.originalStyles.has(document.documentElement)) {
      this.originalStyles.set(document.documentElement, document.documentElement.style.cssText);
    }
    document.documentElement.style.setProperty("overflow", "hidden", "important");

    // 7. Set global active state
    document.documentElement.setAttribute("data-love-sync-cinema", "active");
  },

  deactivate() {
    
    this.hidden.forEach((el) => el.removeAttribute("data-love-sync-hidden"));
    this.hidden.clear();
    // Restore original CSS styles
    this.originalStyles.forEach((original, el) => {
      if (el) el.style.cssText = original;
    });
    this.originalStyles.clear();

    if (this.playerEl) {
      this.playerEl.removeAttribute("data-love-sync-player");
      this.playerEl = null;
    }
    if (this.sectionEl) {
      this.sectionEl.removeAttribute("data-love-sync-player");
      this.sectionEl = null;
    }

    document.documentElement.removeAttribute("data-love-sync-cinema");
    this.active = false;
  },

  // Post detected controls to parent window (client page) instead of building a DOM panel
  showControlsPanel() {
    postControlsToParent();
  },
};

// --- Controls, listed by the Cinema page ---
let sentControls = false;
let lastDetectedControls = { servers: [], languages: [], episodes: [], quality: [] };

function postControlsToParent() {
  if (!enabled) return;
  lastDetectedControls = {
    servers: findServers(),
    languages: findSubDub(),
    episodes: findEpisodes(),
    quality: findQuality(),
  };
  const controls = {};
  for (const [category, items] of Object.entries(lastDetectedControls)) {
    controls[category] = items.map((item, index) => ({ label: item.label, active: item.active, index }));
  }
  const any = Object.values(controls).some((list) => list.length);
  if (any || sentControls) send({ type: "controls", controls }); // once more when they are gone
  sentControls = any;
}

// --- Video sync ---
// What we have just done for the partner, so that the resulting events are not sent back.
const expected = { play: 0, pause: 0, seek: null };

function visibleArea(video) {
  const r = video.getBoundingClientRect();
  const width = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
  const height = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
  if (width <= 0 || height <= 0 || getComputedStyle(video).visibility === "hidden") return 0;
  return width * height;
}

// "unloaded" is a player that has not fetched anything yet: it may be told to play, never listened to.
function videoKind(video) {
  if (video.closest("[data-love-sync-hidden]") || visibleArea(video) < 10000) return null;
  if (video.duration >= MIN_FILM_SECONDS) return "film";
  return video.readyState === 0 ? "unloaded" : null;
}

function filmVideo() {
  let best = null;
  for (const video of document.querySelectorAll("video")) {
    const kind = videoKind(video);
    if (!kind) continue;
    const candidate = { video, kind, area: visibleArea(video) };
    const better = !best || (kind === best.kind ? candidate.area > best.area : kind === "film");
    if (better) best = candidate;
  }
  return best;
}

// Tells the service worker what this frame could play, so it can pick one frame for the tab.
let reported = false;
function report() {
  if (!enabled) return;
  const best = filmVideo();
  if (best || reported) send({ type: "media", kind: best?.kind ?? null, area: Math.round(best?.area ?? 0) });
  reported = !!best;
  if (best?.kind === "film" && !joined.has(best.video)) join(best.video);
}

// A film that has just loaded starts from where the couple is, and says nothing until it has.
const joined = new WeakSet();
const joining = new WeakMap();
const heldUntil = new WeakMap();
const pausedByPerson = new WeakSet();
const settling = new WeakMap(); // the provider's own start-up moves are still being undone until then
const blocked = new WeakSet(); // the browser would not start these for us
const pressedAt = new WeakMap(); // when a person last started this video; kept when a pre-roll gives way to the film

const loads = new WeakMap(); // tells one loaded film from the next
const loadOf = (video) => loads.get(video) || loads.set(video, Math.random()).get(video);
const startsOver = new WeakMap(); // a new showing: the provider may still jump to a place it remembers
const lengthOf = (video) => (Number.isFinite(video.duration) ? video.duration : undefined);

function join(video) {
  if (!enabled || !videoSync || joining.has(video) || Date.now() < heldUntil.get(video)) return;
  const about = { load: loadOf(video), duration: lengthOf(video), playing: !video.paused && !video.loop };
  joining.set(video, about);
  send({ type: "join", area: Math.round(visibleArea(video)), held: heldUntil.has(video), ...about }, (reply) => {
    if (joining.get(video) !== about) return;
    joining.delete(video);
    if (loads.get(video) !== about.load) return;
    if (!enabled || !reply || reply.wait) return;
    // Keep asking while the episode list is still loading.
    if (reply.skip) return;
    heldUntil.delete(video);
    if (!joined.has(video)) pausedByPerson.delete(video);
    joined.add(video);
    if (reply.fresh) {
      startsOver.set(video, Date.now() + 8000);
      if (!about.playing && !video.paused && !video.loop) {
        send({ type: "video", action: "play", load: about.load, time: video.currentTime, auto: true });
      }
      if (video.currentTime > 1.5) seekTo(video, 0);
      return;
    }
    const to = reply.resume;
    const pressed = video.paused ? undefined : pressedAt.get(video);
    if (!to) {
      // A new showing starts as it likes, and that is noted as where the couple is. A looping video is no film.
      if (!video.paused && !video.loop) send({ type: "video", action: "play", load: about.load, time: video.currentTime });
      return;
    }
    if (!settling.has(video)) settling.set(video, Date.now() + 8000);
    if (Math.abs(video.currentTime - to.time) > 1.5) seekTo(video, to.time);
    if (to.playing) playForPartner(video);
    else if (Date.now() - pressed < 8000) send({ type: "video", action: "play", load: about.load, time: to.time });
    else pauseForPartner(video);
  });
}

function seekTo(video, time) {
  expected.seek = { time, until: Date.now() + 15000 };
  video.currentTime = time;
}

function playForPartner(video) {
  expected.pause = 0;
  if (!video.paused) return;
  expected.play = Date.now() + 8000;
  video.play().catch(() => {
    expected.play = 0;
    blocked.add(video);
  });
}

function pauseForPartner(video) {
  expected.play = 0;
  if (video.paused) return;
  expected.pause = Date.now() + 8000;
  video.pause();
}

// Back after a lost connection: go where the couple is, whatever was done here meanwhile.
function resume({ time, playing, load }) {
  const video = filmVideo()?.video;
  if (!video || !videoSync) return;
  if (load !== undefined && (loads.get(video) !== load || !joined.has(video) || pausedByPerson.has(video))) return;
  if (Math.abs(video.currentTime - time) > 1.5) seekTo(video, time);
  if (playing) playForPartner(video);
  else pauseForPartner(video);
}

function applyPartnerEvent({ action, time, language, episode }) {
  if (!videoSync) return;
  if (action === "switch_language") return switchLanguageOnPage(language);
  if (action === "switch_episode") {
    const number = Number(episode.slice(3));
    return findEpisodes().find(({ label }) => label === episode ||
      (label.startsWith("Ep ") && Number(label.slice(3)) === number))?.el.click();
  }
  const video = filmVideo()?.video;
  if (!video) return;
  settling.delete(video);
  const drift = Math.abs(video.currentTime - time);
  if (action === "seek") {
    if (drift > 0.5) seekTo(video, time);
    return;
  }
  if (drift > 1.5) seekTo(video, time);
  if (action === "play") playForPartner(video);
  else pauseForPartner(video);
}

for (const [event, action] of [["play", "play"], ["pause", "pause"], ["seeked", "seek"]]) {
  // Media events do not bubble, so listen on the way down; this also covers videos added later.
  document.addEventListener(event, ({ target: video }) => {
    if (!enabled || !videoSync || video.tagName !== "VIDEO") return;
    report(); // ahead of the event, so the worker knows this frame first
    if (action === "seek") {
      const seek = expected.seek;
      if (seek && Date.now() < seek.until && Math.abs(video.currentTime - seek.time) < 2) {
        expected.seek = null;
        return;
      }
    } else if (Date.now() < expected[action]) {
      expected[action] = 0;
      return;
    }
    if (action === "play" && navigator.userActivation.isActive) pressedAt.set(video, Date.now());
    // The person did the opposite: whatever was still awaited no longer applies.
    if (action !== "seek") expected[action === "play" ? "pause" : "play"] = 0;
    const best = filmVideo();
    if (best?.video !== video || best.kind !== "film") return;
    // Pressing play on a film the browser held back catches up with the couple first.
    if (action === "play" && blocked.delete(video)) joined.delete(video);
    // Not yet placed, or the provider moving itself just after loading: place it instead of telling the partner.
    if (!joined.has(video) || (Date.now() < settling.get(video) && !navigator.userActivation.isActive)) return join(video);
    const auto = !navigator.userActivation.isActive;
    if (action === "pause" && !auto) pausedByPerson.add(video);
    if (action === "play") pausedByPerson.delete(video);
    if (action === "seek" && auto && Date.now() < startsOver.get(video) && video.currentTime > 1.5) return seekTo(video, 0);
    // The pause at the very end is the film finishing, not a person.
    if (action === "pause" && video.ended) return;
    send({ type: "video", action, load: loadOf(video), time: video.currentTime, length: lengthOf(video), auto });
  }, true);
}

for (const event of ["loadedmetadata", "durationchange", "emptied", "loadstart"]) {
  document.addEventListener(event, ({ target: video }) => {
    if (!enabled || video.tagName !== "VIDEO") return;
    if (event === "emptied" || event === "loadstart") {
      heldUntil.delete(video);
      joining.delete(video);
      startsOver.delete(video);
      blocked.delete(video);
      joined.delete(video);
      settling.delete(video);
      loads.delete(video);
    }
    report();
  }, true);
}

const audioOf = (label) =>
  ["SUB", "SUBBED", "JAPANESE"].includes(label) ? "sub" : ["DUB", "DUBBED", "ENGLISH"].includes(label) ? "dub" : null;

function switchLanguageOnPage(targetLang) {
  if (!targetLang) return;
  const target = targetLang.toUpperCase();
  const item = findSubDub().find(({ label }) => {
    return audioOf(label) === targetLang || label.includes(target);
  });
  if (item) item.el.click();
}

function clickControl(category, index) {
  const item = lastDetectedControls[category]?.[index];
  if (!item) return;
  // Said before the click: the player it replaces must not start where the old episode was.
  // The one already playing is no change.
  if (videoSync && category === "episodes" && !item.active) send({ type: "video", action: "switch_episode", episode: item.label, time: 0 });
  item.el.click();

  const language = audioOf(item.label.toUpperCase());
  if (videoSync && category === "languages" && language) {
    send({ type: "video", action: "switch_language", language, time: 0 });
  }

  // Re-scan after the click takes effect
  setTimeout(postControlsToParent, 1500);
}

function switchServer(server) {
  const target = server.toLowerCase().replace(/[^a-z0-9]/g, "");
  const found = findServers().find((s) => s.label.toLowerCase().replace(/[^a-z0-9]/g, "").includes(target));
  if (found) found.el.click();
}

function setAspect(mode) {
  currentAspectMode = mode;
  const target = cinemaMode.sectionEl || cinemaMode.playerEl || document;
  (target.querySelectorAll ? target : document).querySelectorAll("video").forEach((v) => {
    v.style.setProperty("object-fit", mode, "important");
    v.style.setProperty("width", "100%", "important");
    v.style.setProperty("height", "100%", "important");
  });
}

// --- Overlays ---
let countdownTimer = null;

function cancelCountdown() {
  clearInterval(countdownTimer);
  document.getElementById("love-sync-countdown")?.remove();
}

function showCountdownOverlay() {
  cancelCountdown();

  const overlay = document.createElement("div");
  overlay.id = "love-sync-countdown";
  overlay.style.position = "fixed";
  overlay.style.inset = "0";
  overlay.style.backgroundColor = "rgba(0, 0, 0, 0.75)";
  overlay.style.backdropFilter = "blur(8px)";
  overlay.style.zIndex = "9999999";
  overlay.style.display = "flex";
  overlay.style.flexDirection = "column";
  overlay.style.alignItems = "center";
  overlay.style.justifyContent = "center";
  overlay.style.color = "#f59e0b";
  overlay.style.fontFamily = "sans-serif";
  overlay.style.pointerEvents = "none";

  const numEl = document.createElement("div");
  numEl.style.fontSize = "120px";
  numEl.style.fontWeight = "900";
  numEl.style.textShadow = "0 4px 20px rgba(245, 158, 11, 0.4)";
  overlay.appendChild(numEl);

  const textEl = document.createElement("div");
  textEl.style.fontSize = "16px";
  textEl.style.fontWeight = "bold";
  textEl.style.color = "#e4e4e7";
  textEl.style.textTransform = "uppercase";
  textEl.style.letterSpacing = "2px";
  textEl.style.marginTop = "20px";
  textEl.textContent = "Get ready to watch...";
  overlay.appendChild(textEl);

  document.body.appendChild(overlay);

  let count = 5;
  numEl.textContent = count;

  countdownTimer = setInterval(() => {
    count--;
    if (count > 0) {
      numEl.textContent = count;
    } else if (count === 0) {
      numEl.textContent = "PLAY! 🍿";
      textEl.textContent = "Enjoy the movie!";
      const video = enabled && filmVideo()?.video;
      if (video) playForPartner(video);
    } else {
      cancelCountdown();
    }
  }, 1000);
}

// What the trailer block changed, so it can be put back.
const trailerHidden = new Map();

function clearTrailerBlock() {
  document.getElementById("love-sync-trailer-blocked")?.remove();
  trailerHidden.forEach((style, el) => (el.style.cssText = style));
  trailerHidden.clear();
}

function checkForTrailers() {
  if (/cineby|miruro/.test(location.host)) return;
  // Words on the page are no reason to stop a film: never act where a video could be it.
  if (filmInTab || [...document.querySelectorAll("video")].some(couldBeFilm)) return clearTrailerBlock();
  const words = /Background Trailer|Trailer Playing|Playing Trailer/;
  // The block itself can hide those words, so what it hid is still read.
  const hiddenWords = [...trailerHidden.keys()].some((el) => el.isConnected && words.test(el.textContent));
  if (!hiddenWords && !words.test(document.body.innerText || "")) return clearTrailerBlock();
  // There must be a short video to blame, and no frame that may yet turn out to be the film.
  const frameMayBeFilm = [...document.querySelectorAll("iframe")].some(
    (f) => !isNonPlayerIframe(f.src) && f.offsetWidth * f.offsetHeight >= 10000
  );
  if (frameMayBeFilm || !document.querySelector("video")) return clearTrailerBlock();
  if (cinemaMode.active) cinemaMode.deactivate();

  document
    .querySelectorAll("video, #player, .player-container, #player-holder, .watching-player, #iframe-embed")
    .forEach((el) => {
      if (el.querySelector("iframe")) return;
      if (!trailerHidden.has(el)) trailerHidden.set(el, el.style.cssText);
      el.pause?.();
      el.style.display = "none";
    });

    let overlay = document.getElementById("love-sync-trailer-blocked");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "love-sync-trailer-blocked";
      overlay.style.cssText = `
        position: fixed !important;
        top: 0 !important;
        left: 0 !important;
        width: 100vw !important;
        height: 100vh !important;
        background: #05050f !important;
        display: flex !important;
        flex-direction: column !important;
        align-items: center !important;
        justify-content: center !important;
        text-align: center !important;
        color: #F0EAF4 !important;
        font-family: system-ui, -apple-system, sans-serif !important;
        z-index: 99999999 !important;
        padding: 20px !important;
        box-sizing: border-box !important;
      `;
      
      overlay.innerHTML = `
        <div style="max-width: 400px; padding: 30px; border-radius: 24px; background: rgba(255,255,255,0.01); border: 1px solid rgba(232,88,122,0.15); box-shadow: 0 12px 40px 0 rgba(232,88,122,0.12); backdrop-filter: blur(12px); -webkit-backdrop-filter: blur(12px);">
          <div style="font-size: 48px; margin-bottom: 24px; display: inline-block; animation: pulse-scale 2s infinite ease-in-out;">🎬</div>
          <h3 style="margin: 0 0 12px 0; font-size: 20px; font-weight: 800; color: #FFF; font-family: serif; letter-spacing: 0.5px;">Trailer Blocked</h3>
          <p style="margin: 0 0 24px 0; font-size: 13px; color: #94a3b8; line-height: 1.6; font-weight: 500;">
            This server is currently only hosting the trailer. Please select a different source (like <strong>1HD</strong> or <strong>VidSrc</strong>) from the controls bar to play the full movie.
          </p>
          <div style="font-size: 10px; font-weight: 700; color: #E8587A; text-transform: uppercase; letter-spacing: 1px; border: 1px dashed rgba(232,88,122,0.3); padding: 8px 16px; border-radius: 10px; display: inline-block; background: rgba(232,88,122,0.05);">
            Select Another Source
          </div>
        </div>
        <style>
          @keyframes pulse-scale {
            0% { transform: scale(1); opacity: 0.8; }
            50% { transform: scale(1.08); opacity: 1; }
            100% { transform: scale(1); opacity: 0.8; }
          }
        </style>
      `;
      document.documentElement.appendChild(overlay);
    }
}

// --- Messages from the service worker ---
function configure(config) {
  enabled = config?.enabled === true;
  videoSync = config?.videoSync !== false;
  filmInTab = config?.film === true;
  if (!enabled) {
    if (cinemaMode.active) cinemaMode.deactivate();
    chosenAmong = [];
    clearTrailerBlock();
    cancelCountdown();
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.type === "player:config") return configure(message);
  if (!enabled) return;
  if (message.type === "player:release") {
    for (const video of document.querySelectorAll("video")) {
      if (heldUntil.has(video)) heldUntil.set(video, 0);
    }
  } else if (message.type === "player:invalidate") {
    for (const video of document.querySelectorAll("video")) {
      if (message.load !== undefined && loads.get(video) !== message.load) continue;
      // Controls can be ready before this frame has reported its first load.
      if (message.until && video.readyState) heldUntil.set(video, message.until);
      else heldUntil.delete(video);
      joining.delete(video);
      joined.delete(video);
      settling.delete(video);
    }
  } else if (message.type === "player:video") applyPartnerEvent(message);
  else if (message.type === "player:toggle" || message.type === "player:pause") actForPerson(message.type);
  else if (message.type === "player:resume") resume(message);
  else if (message.type === "player:countdown") showCountdownOverlay();
  else if (message.type === "player:server") switchServer(message.server);
  else if (message.type === "player:click") clickControl(message.category, message.index);
  else if (message.type === "player:aspect") setAspect(message.mode);
  else if (message.type === "player:rescan") postControlsToParent();
});

// An episode picked on the provider's own list. Our own clicks are not "trusted", so they are not repeated.
document.addEventListener("click", (e) => {
  if (!e.isTrusted || !enabled || !videoSync) return;
  const hit = ({ el }) => el.contains(e.target);
  const item = findEpisodes().find(hit);
  if (item) {
    if (!item.active) send({ type: "video", action: "switch_episode", episode: item.label, time: 0 });
  } else {
    const audio = findSubDub().find(hit);
    if (audio) send({ type: "video", action: "switch_language", language: audioOf(audio.label), time: 0 });
    else if (findServers().some(hit) || findQuality().some(hit)) send({ type: "switching" });
  }
}, true);

// Space and tab switching on the Cinema page: act like the person, and let the events tell the partner.
function actForPerson(type) {
  const video = filmVideo()?.video;
  if (!video) return;
  settling.delete(video);
  if (!video.paused) {
    pausedByPerson.add(video);
    video.pause();
  } else if (type === "player:toggle") video.play().catch(() => {});
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !enabled) return;
  leftCinemaMode = cinemaMode.active;
  cinemaMode.toggle();
});

// Compare the layout left after maximizing, so our own changes never trigger another choice.
function playerLayout(players) {
  return players.flatMap((el) => {
    const kind = el.tagName === "IFRAME" ? el.src : couldBeFilm(el) && el.duration >= MIN_FILM_SECONDS;
    if (players.length === 1 && cinemaMode.active) return [el, kind];
    const { width, height } = el.getBoundingClientRect();
    return [el, kind, width, height, el.checkVisibility({ visibilityProperty: true, opacityProperty: true })];
  });
}

send({ type: "player-ready" }, configure);

setInterval(() => {
  if (!enabled) return;
  // Choose again when the players on the page change (a larger one may have appeared), with the page put back as
  // it was so sizes are the original ones. This all happens between two paints, so nothing flickers.
  const players = [...document.querySelectorAll("video, iframe")];
  const layout = playerLayout(players);
  const changed = layout.length !== chosenAmong.length || layout.some((v, i) => v !== chosenAmong[i]);
  if (!leftCinemaMode && !trailerHidden.size && changed) {
    if (cinemaMode.active) cinemaMode.deactivate();
    const player = findMainPlayer();
    if (player) cinemaMode.activate(player);
    chosenAmong = playerLayout(players);
  }
  checkForTrailers();
  report();
}, 1500);
setInterval(postControlsToParent, 3000);
})();
