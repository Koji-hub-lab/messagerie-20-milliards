// L'état de l'application : ce que l'interface affiche, sans aucun code d'affichage.

export const state = {
  me: "",
  link: "ok",           // état de la connexion : "ok" | "lost" | "retry"
  attempt: 0,           // numéro de la tentative de reconnexion en cours
  users: [],            // pseudos actuellement en ligne
  groups: [],           // groupes visibles : [{ name, type, members, member }]
  joined: new Set(),    // groupes dont je sais que je suis membre
  invites: [],          // invitations reçues : [{ group, from }]
  convs: {},            // conversations, par clé
  current: "general"    // clé de la conversation affichée
};

// Clés des conversations : "general", "dm:brice", "group:devs"
export const keys = {
  general: "general",
  dm: (user) => `dm:${user}`,
  group: (name) => `group:${name}`
};

export function conv(key, kind, label) {
  if (!state.convs[key]) {
    state.convs[key] = {
      key, kind, label,
      messages: [],
      unread: 0,        // messages non lus
      firstUnread: -1,  // position du premier message non lu
      divider: -1,      // position où afficher le trait « nouveaux »
      dividerCount: 0   // nombre affiché sur ce trait
    };
  }
  return state.convs[key];
}

export function reset(me) {
  state.me = me;
  state.link = "ok";
  state.attempt = 0;
  state.users = [];
  state.groups = [];
  state.joined = new Set();
  state.invites = [];
  state.convs = {};
  state.current = keys.general;
  conv(keys.general, "general", "Général");
}

export function addMessage(key, item) {
  const c = state.convs[key];
  if (!c) return;
  c.messages.push({ time: new Date(), ...item });
  if (key !== state.current && item.type === "msg" && !item.mine) {
    if (c.unread === 0) c.firstUnread = c.messages.length - 1;
    c.unread += 1;
  }
}

export function notice(key, text, tone) {
  addMessage(key, { type: "notice", text, tone });
}

export function isMember(name) {
  if (state.joined.has(name)) return true;
  const g = state.groups.find((x) => x.name === name);
  return !!(g && g.member === true);
}

export function totalUnread() {
  return Object.values(state.convs).reduce((n, c) => n + c.unread, 0);
}