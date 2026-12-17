// Le debug s'active avec ?debug dans l'adresse (http://localhost:5173/?debug)
// ou en tapant dans la console : localStorage.setItem("debug", "1")

function readFlag() {
  try {
    return localStorage.getItem("debug") === "1";
  } catch (e) {
    return false;
  }
}

const ENABLED = new URLSearchParams(location.search).has("debug") || readFlag();

export function debug(...args) {
  if (ENABLED) console.log("%c[causerie]", "color:#1e3a34;font-weight:bold", ...args);
}