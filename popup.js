// popup.js

document.addEventListener("DOMContentLoaded", async () => {
  const toggles = {
    extensionEnabled: document.getElementById("extensionEnabledToggle"),
    videoSyncEnabled: document.getElementById("videoSyncToggle"),
  };
  const statusDot = document.getElementById("statusDot");
  const statusText = document.getElementById("statusText");
  const statusHint = document.getElementById("statusHint");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  function show(state) {
    if (!state) return;
    for (const [key, input] of Object.entries(toggles)) input.checked = state[key] !== false;

    let [dot, label, hint] = ["dot disconnected", "Not connected", "Reload the Cinema page, and check you are signed in."];
    if (state.extensionEnabled === false) [dot, label, hint] = ["dot", "Off", ""];
    else if (!state.cinema) [dot, label, hint] = ["dot", "Not on Cinema", "Open the Cinema page in the Love app."];
    else if (!state.inControl) [dot, label, hint] = ["dot", "Another tab", "A different Cinema tab is syncing."];
    else if (state.connected) [dot, label, hint] = ["dot connected", "Connected", ""];
    statusDot.className = dot;
    statusText.textContent = label;
    statusHint.textContent = hint;
  }

  function ask(message) {
    chrome.runtime.sendMessage({ ...message, tabId: tab?.id }, (state) => {
      if (!chrome.runtime.lastError) show(state);
    });
  }

  for (const [key, input] of Object.entries(toggles)) {
    input.addEventListener("change", () => ask({ type: "set", key, value: input.checked }));
  }

  ask({ type: "get" });
  setInterval(() => ask({ type: "get" }), 2000);
});
