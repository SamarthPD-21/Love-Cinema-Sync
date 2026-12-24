# 🔌 Love Cinema Sync — Browser Extension

<div align="center">

![Manifest V3](https://img.shields.io/badge/Manifest-V3-brightgreen?style=for-the-badge&logo=google-chrome&logoColor=white)
![Platform](https://img.shields.io/badge/Platform-Chrome%20%7C%20Brave-blue?style=for-the-badge&logo=google-chrome&logoColor=white)

The official browser extension for the **Cozy Cinema Hall** room. Real-time playback sync for two.

</div>

---

## ✨ What it does

While you both have the **Cinema** page open in the Love app, play, pause, skip and sub/dub choices in the embedded player reach your partner. The extension also shows the player's servers, languages and episodes under Cinema Sync Controls, changes its aspect ratio, and finds a watch link when the app asks for one.

It has no account or settings of its own: it uses the sign-in of the Cinema page you have open. Signing out of the app signs it out too. Films played by the app itself (your own file or a direct video link) are synced by the app, with or without the extension.

Nothing happens outside a Cinema tab. With two Cinema tabs open, only the one you used last is synced.

---

## 🔐 Why it asks for access to all websites

The players on the Cinema page come from streaming sites, which load further players from addresses that change often and cannot be listed in advance. The extension therefore needs access to any site so that it can:

* run its player script in the frames **inside a Cinema tab** (never in other tabs);
* remove `X-Frame-Options`, and a `Content-Security-Policy` that contains `frame-ancestors`, from frames **inside a Cinema tab**, so the player is allowed to appear there. Chrome cannot remove just that one directive, so that whole policy is dropped for the frame;
* let the Cinema page read film numbers from `api2.imdb4.shop`, which does not allow other sites by itself;
* search `1hd.art` for a watch link.

The other permissions: `storage` (your two switches), `scripting` and `webNavigation` (to find the player frames of a Cinema tab), and `declarativeNetRequestWithHostAccess` (the two header changes above).

---

## 📂 Files

* **`manifest.json`**: Manifest V3 configuration (Chrome or Brave 128 or newer).
* **`shared.js`**: the app addresses the extension trusts.
* **`bridge.js`**: talks to the Cinema page.
* **`player.js`** and **`cinema.css`**: run inside the player frames.
* **`service-worker.js`**: passes messages between the two and manages the frame rules.

---

## ⚙️ Installation & Setup

### 📥 1. Download or Clone the Repository
Clone the repository folder:
```bash
git clone https://github.com/SamarthPD-21/Love-Cinema-Sync.git
```
*(Or download the folder structure directly)*

### 🔌 2. Load the Unpacked Extension
1. Open Chrome or Brave and navigate to **`chrome://extensions/`**.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click the **"Load unpacked"** button in the top-left corner.
4. Select the cloned folder.

**Updating from 1.x:** pull the new files, press the reload button on the extension card, then reload your Cinema tab. The sign-in token that 1.x stored is deleted.

### 🔑 3. Configure Incognito Mode (Critical)
To test co-watching on a single machine side-by-side:
1. Click **"Details"** on the loaded **Love Cinema Sync** card.
2. Scroll down and enable **"Allow in incognito"** / **"Allow in private"**.
3. *This is required for the extension to work in your private browser window.*

---

## 🎨 Popup

* Switch the extension on or off.
* Switch video player sync on or off.
* See the state of the current tab:
  - 🟢 **Connected** (a Cinema tab, signed in and connected)
  - 🔴 **Not connected** (a Cinema tab that cannot reach the server; reload it)
  - ⚪ **Not on Cinema**, **Another tab**, or **Off**
