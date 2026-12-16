import { debug } from "./logger.js";

const HOST = location.hostname || "localhost";
export const SERVER_URL = `http://${HOST}:3636`;

let socket = null;
let nickname = "";

// Charge le client Socket.IO fourni par le serveur lui-même.
function loadClientLib() {
  if (window.io) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = `${SERVER_URL}/socket.io/socket.io.js`;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Serveur injoignable"));
    document.head.appendChild(s);
  });
}

export async function connect(name, on) {
  await loadClientLib();

  if (socket) {
    socket.off();
    socket.close();
  }

  nickname = name;
  socket = window.io(SERVER_URL, {
    forceNew: true,
    reconnection: true,
    reconnectionAttempts: 20,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 4000
  });

  // « connect » se produit à la première connexion ET à chaque reconnexion :
  // on se ré-annonce donc au serveur avec le même pseudo.
  socket.on("connect", () => {
    debug("connecté, id =", socket.id);
    send({ action: "connection" });
  });
  socket.on("message", (data) => {
    debug("←", data);
    on.onMessage(data);
  });
  socket.on("disconnect", (reason) => on.onDisconnect(reason));
  socket.on("connect_error", (err) => on.onError(err));
  socket.on("reconnect_attempt", (n) => on.onRetry(n));
  socket.on("reconnect_failed", () => on.onGiveUp());
}

export function send(payload) {
  if (!socket || !socket.connected) {
    debug("envoi ignoré (pas connecté)", payload);
    return;
  }
  const data = { sender: nickname, ...payload };
  debug("→", data);
  socket.emit("send", data);
}

// Rouvre une connexion que le serveur a fermée (utile quand le pseudo est encore retenu).
export function reopen() {
  if (socket) socket.connect();
}

export function close() {
  if (socket) socket.close();
}