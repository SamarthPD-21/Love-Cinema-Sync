// The one list of places the Love app lives. Matched exactly, never by substring.
// Keep manifest.json's content_scripts "matches" in step (Chrome cannot read it from here).
const TRUSTED_ORIGINS = [
  "https://love-weld-seven.vercel.app",
  "https://mylove-s5ea.onrender.com",
  "http://localhost:3000",
  "http://localhost:3055",
];

function isCinemaUrl(url) {
  try {
    const { origin, pathname } = new URL(url);
    return TRUSTED_ORIGINS.includes(origin) && /^\/cinema\/?$/.test(pathname);
  } catch {
    return false;
  }
}
