// Runs in the top frame of the Love app. Carries messages between the Cinema page
// (which owns the signed-in connection) and the service worker. Does nothing off /cinema.
(() => {
  const TO_PAGE = ["status", "video", "controls", "resolved"];
  const ACTIONS = ["play", "pause", "seek", "switch_language", "switch_episode"];
  const CATEGORIES = ["servers", "languages", "episodes", "quality"];
  const text = (v, max) => typeof v === "string" && v.length > 0 && v.length <= max;

  const post = (message) =>
    window.postMessage({ ...message, love: 2, from: "extension" }, location.origin);

  // Only known message types with well-formed fields get through.
  function clean(d) {
    switch (d.type) {
      case "hello":
        return { type: "hello", connected: d.connected === true };
      case "bye":
      case "countdown":
      case "source":
      case "toggle":
      case "pause":
        return { type: d.type };
      case "video":
        // Playback needs a real time; a missing one would send the film back to the start.
        if (!ACTIONS.includes(d.action) || (!d.action.startsWith("switch_") && !Number.isFinite(d.time))) return null;
        if (d.action === "switch_language" && !text(d.language, 20)) return null;
        if (d.action === "switch_episode" && !text(d.episode, 20)) return null;
        return {
          type: "video", action: d.action, time: d.time ?? 0, language: d.language, episode: d.episode,
          length: Number.isFinite(d.length) ? d.length : undefined,
        };
      case "showing_started":
        return Number.isFinite(d.time) && d.time >= 0 && d.time < 15 && Number.isFinite(d.at)
          ? { type: d.type, time: d.time, at: d.at } : null;
      case "film":
        return {
          type: "film",
          reset: Number.isFinite(d.reset) ? d.reset : 0,
          reconcile: d.reconcile === true,
          episode: typeof d.episode === "string" && /^Ep [0-9]{1,4}$/.test(d.episode) ? d.episode : undefined,
          server: text(d.server, 40) ? d.server : undefined,
          length: Number.isFinite(d.length) ? d.length : undefined,
          ...(["playing", "paused"].includes(d.status) && Number.isFinite(d.time) && Number.isFinite(d.at)
            && { status: d.status, time: d.time, at: d.at }),
        };
      case "server":
        return text(d.server, 40) ? { type: "server", server: d.server } : null;
      case "resolve":
        return text(d.movieId, 100) && text(d.title, 300)
          ? { type: "resolve", movieId: d.movieId, title: d.title, mediaType: d.mediaType === "movie" ? "movie" : "tv" }
          : null;
      case "click":
        return CATEGORIES.includes(d.category) && Number.isInteger(d.index) && Number.isInteger(d.frame)
          ? { type: "click", category: d.category, index: d.index, frame: d.frame }
          : null;
      case "aspect":
        return ["contain", "cover", "fill"].includes(d.mode) ? { type: "aspect", mode: d.mode } : null;
      case "rescan":
        return { type: "rescan" };
      default:
        return null;
    }
  }

  window.addEventListener("message", (event) => {
    const d = event.data;
    if (event.source !== window || event.origin !== location.origin) return;
    if (!d || d.love !== 2 || d.from !== "page" || !TRUSTED_ORIGINS.includes(event.origin)) return;
    // "bye" is sent as the page leaves, when the address may already have changed.
    if (d.type !== "bye" && !isCinemaUrl(location.href)) return;
    const message = clean(d);
    if (!message) return;
    try {
      chrome.runtime.sendMessage(message, (reply) => {
        if (!chrome.runtime.lastError && reply) post(reply);
      });
    } catch {
      // The extension was reloaded; the page notices the silence.
    }
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (TO_PAGE.includes(message.type) && isCinemaUrl(location.href)) post(message);
  });
})();
