import { debug } from "./logger.js";

const HOST = location.hostname || "localhost";
const PORT = location.port || "3636";
export const SERVER_URL = `http://${HOST}:${PORT}`;

let ws = null;
let nickname = "";
let handlers = null;
let manualClose = false;

export async function connect(name, on) {
  if (ws) {
    manualClose = true;
    ws.close();
  }

  nickname = name;
  handlers = on;
  manualClose = false;

  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${HOST}:${PORT}`);

  ws.onopen = () => {
    debug("connecté en WebSocket");
    send({ action: "connection" });
  };

  ws.onmessage = (e) => {
    try {
      const data = JSON.parse(e.data);
      debug("←", data);
      handlers.onMessage(data);
    } catch (err) {
      debug("message invalide", err);
    }
  };

  ws.onerror = (err) => {
    handlers.onError(err);
  };

  ws.onclose = () => {
    handlers.onDisconnect(manualClose ? "io client disconnect" : "io server disconnect");
  };
}

export function send(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    debug("envoi ignoré (pas connecté)", payload);
    return;
  }
  const data = { sender: nickname, ...payload };
  debug("→", data);
  ws.send(JSON.stringify(data));
}

export function reopen() {
  if (nickname && handlers) {
    connect(nickname, handlers);
  }
}

export function close() {
  if (ws) {
    manualClose = true;
    ws.close();
    ws = null;
  }
}
