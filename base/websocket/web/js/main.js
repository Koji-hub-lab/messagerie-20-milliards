import { debug } from "./logger.js";
import * as net from "./net.js";
import { state, keys, reset, conv, addMessage, notice, isMember, totalUnread } from "./store.js";

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

const INKS = ["#0d5c4b", "#c2591a", "#2563eb", "#7c3aed", "#be185d", "#0f766e", "#b45309"];
function inkFor(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return INKS[h % INKS.length];
}
function initial(name) {
  return ([...name][0] || "?").toUpperCase();
}
const timeFmt = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });

const EMOJIS = ["👍", "❤️", "😂", "🔥", "🎉", "😍", "🙏", "✅", "👏", "😎", "🤔", "🚀", "💯", "✨", "🙌", "😅", "👋", "💡"];

let loggedIn = false;
let quitting = false;
let resuming = false;
let retriesLeft = 0;
let retryTimer = null;
let pendingNick = "";
let convFilter = "all";
let searchTerm = "";

/* ================= Connexion ================= */

function remember(nick) {
  try { localStorage.setItem("causerie:nick", nick); } catch (e) { /* sans importance */ }
}
function recall() {
  try { return localStorage.getItem("causerie:nick") || ""; } catch (e) { return ""; }
}

function setLoginError(text) {
  $("loginError").textContent = text;
}

function setLoginBusy(busy) {
  const btn = $("loginForm").querySelector("button");
  btn.disabled = busy;
  btn.textContent = busy ? "Connexion…" : "Entrer dans le salon";
}

function showApp() {
  $("login").hidden = true;
  $("app").hidden = false;
  $("meName").textContent = state.me;
  $("meAvatar").textContent = initial(state.me);
  $("meAvatar").style.background = inkFor(state.me);
  render();
  $("composerInput").focus();
}

function endSession(message) {
  loggedIn = false;
  quitting = false;
  resuming = false;
  clearTimeout(retryTimer);
  $("slips").replaceChildren();
  $("app").classList.remove("chat-open");
  $("emojiPopover").hidden = true;
  document.title = "Causerie";
  $("app").hidden = true;
  $("login").hidden = false;
  setLoginError(message || "");
  setLoginBusy(false);
  $("nickname").focus();
}

$("nickname").value = recall();

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nick = $("nickname").value.trim();
  if (!nick) return;
  pendingNick = nick;
  setLoginError("");
  setLoginBusy(true);
  try {
    await net.connect(nick, { onMessage, onDisconnect, onError, onRetry, onGiveUp });
  } catch (err) {
    debug("chargement impossible", err);
    setLoginError("Serveur injoignable. Vérifie qu'il est lancé sur le port 3636.");
    setLoginBusy(false);
  }
});

/* ================= Notifications (slips) ================= */

function slip({ tag, text, kind, go }) {
  const box = $("slips");
  const s = el("button", "slip");
  s.type = "button";
  s.dataset.kind = kind || "general";
  s.append(el("span", "slip-tag", tag), el("span", "slip-text", text));
  s.addEventListener("click", () => {
    s.remove();
    if (go) go();
  });
  s.addEventListener("animationend", (e) => {
    if (e.animationName === "fuse") s.remove();
  });
  box.append(s);
  while (box.children.length > 3) box.firstElementChild.remove();
}

/* ================= Réception des messages ================= */

function onMessage(data) {
  if (!loggedIn && data.event !== "user.connected" && data.event !== "user.connectionFailed") return;

  switch (data.event) {
    case "user.connected":
      if (resuming) {
        resumeSession();
        break;
      }
      loggedIn = true;
      quitting = false;
      remember(pendingNick);
      reset(pendingNick);
      showApp();
      notice(keys.general, `Connecté en tant que ${state.me}.`);
      net.send({ action: "list" });
      net.send({ action: "group.list" });
      break;

    case "user.connectionFailed":
      if (resuming) {
        scheduleReopen();
        return;
      }
      setLoginError((data.msg || "Connexion refusée.").trim());
      setLoginBusy(false);
      net.close();
      return;

    case "user.list":
      state.users = data.users;
      break;

    case "user.new":
      if (!state.users.includes(data.user)) state.users.push(data.user);
      notice(keys.general, `${data.user} a rejoint le salon.`);
      if (state.current !== keys.general) {
        slip({
          tag: "Salon",
          text: `${data.user} a rejoint le salon`,
          kind: "general",
          go: () => open(keys.general, "general", "Général")
        });
      }
      break;

    case "user.quit":
      state.users = state.users.filter((u) => u !== data.user);
      notice(keys.general, `${data.user} a quitté le salon.`);
      if (state.current !== keys.general) {
        slip({
          tag: "Salon",
          text: `${data.user} a quitté le salon`,
          kind: "general",
          go: () => open(keys.general, "general", "Général")
        });
      }
      break;

    case "user.broadcast":
      addMessage(keys.general, { type: "msg", from: data.sender, text: data.msg });
      if (state.current !== keys.general) {
        slip({
          tag: `Salon · ${data.sender}`,
          text: data.msg,
          kind: "general",
          go: () => open(keys.general, "general", "Général")
        });
      }
      break;

    case "user.private": {
      const key = keys.dm(data.sender);
      conv(key, "dm", data.sender);
      addMessage(key, { type: "msg", from: data.sender, text: data.msg });
      if (state.current !== key) {
        slip({
          tag: `Privé · ${data.sender}`,
          text: data.msg,
          kind: "dm",
          go: () => open(key, "dm", data.sender)
        });
      }
      break;
    }

    case "user.privateSaved":
    case "group.inviteSent":
      notice(state.current, data.msg);
      break;

    case "group.created": {
      const key = keys.group(data.group);
      conv(key, "group", data.group);
      state.joined.add(data.group);
      notice(key, "Groupe créé. Invite des personnes avec le menu en haut.");
      open(key, "group", data.group);
      net.send({ action: "group.list" });
      break;
    }

    case "group.invited":
      state.invites.push({ group: data.group, from: data.sender });
      notice(keys.general, `${data.sender} t'invite dans le groupe ${data.group}.`);
      slip({ tag: "Invitation", text: `${data.sender} t'invite dans ${data.group}`, kind: "invite" });
      break;

    case "group.userJoined": {
      const key = keys.group(data.group);
      conv(key, "group", data.group);
      if (data.user === state.me) {
        state.joined.add(data.group);
        state.invites = state.invites.filter((i) => i.group !== data.group);
        notice(key, "Tu as rejoint le groupe.");
        open(key, "group", data.group);
      } else {
        notice(key, `${data.user} a rejoint le groupe.`);
      }
      net.send({ action: "group.list" });
      break;
    }

    case "group.userLeft": {
      const key = keys.group(data.group);
      conv(key, "group", data.group);
      if (data.user === state.me) {
        state.joined.delete(data.group);
        const g = state.groups.find((x) => x.name === data.group);
        if (g) g.member = false;
        notice(key, "Tu as quitté le groupe.");
      } else {
        notice(key, `${data.user} a quitté le groupe.`);
      }
      net.send({ action: "group.list" });
      break;
    }

    case "group.message": {
      const key = keys.group(data.group);
      conv(key, "group", data.group);
      addMessage(key, { type: "msg", from: data.sender, text: data.msg });
      if (state.current !== key) {
        slip({
          tag: `${data.group} · ${data.sender}`,
          text: data.msg,
          kind: "group",
          go: () => open(key, "group", data.group)
        });
      }
      break;
    }

    case "group.list":
      state.groups = data.groups;
      break;

    default:
      if (data.msg) {
        const isError = (data.event || "").startsWith("error.");
        notice(state.current, data.msg, isError ? "error" : undefined);
        if (isError) slip({ tag: "Erreur", text: data.msg, kind: "alert" });
      }
      break;
  }

  render();
}

function resumeSession() {
  resuming = false;
  clearTimeout(retryTimer);
  state.link = "ok";
  state.attempt = 0;
  notice(keys.general, "Connexion rétablie.");
  slip({ tag: "Connexion", text: "Connexion rétablie.", kind: "general" });
  net.send({ action: "list" });
  net.send({ action: "group.list" });
}

function scheduleReopen() {
  if (retriesLeft <= 0) {
    endSession("Impossible de rejoindre le serveur.");
    net.close();
    return;
  }
  retriesLeft -= 1;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => net.reopen(), 3000);
}

function onDisconnect(reason) {
  debug("déconnecté :", reason);
  if (!loggedIn) {
    setLoginBusy(false);
    return;
  }
  const final = reason === "io client disconnect" || reason === "io server disconnect";
  if (final) {
    if (!resuming) endSession(quitting ? "" : "Le serveur a fermé la connexion.");
    return;
  }
  resuming = true;
  retriesLeft = 12;
  state.link = "lost";
  state.attempt = 0;
  render();
}

function onRetry(n) {
  if (loggedIn && resuming) {
    state.link = "retry";
    state.attempt = n;
    render();
  }
}

function onGiveUp() {
  if (loggedIn) {
    endSession("Impossible de rejoindre le serveur.");
    net.close();
  }
}

function onError(err) {
  debug("erreur de connexion", err);
  if (!loggedIn) {
    net.close();
    setLoginError("Impossible de joindre le serveur (port 3636). Est-il lancé ?");
    setLoginBusy(false);
  }
}

/* ================= Affichage ================= */

function render() {
  renderLink();
  renderSide();
  renderHead();
  renderFeed();
  const total = totalUnread();
  document.title = total > 0 ? `(${total}) Causerie` : "Causerie";
}

function renderLink() {
  const ok = state.link === "ok";
  const bar = $("linkBar");
  bar.hidden = ok;
  if (!ok) {
    bar.textContent = state.link === "retry"
      ? `Connexion perdue. Nouvelle tentative (${state.attempt})…`
      : "Connexion perdue. Nouvelle tentative en cours…";
  }
  const status = $("status");
  status.dataset.state = state.link;
  status.textContent = ok ? "en ligne" : "hors ligne";
}

function lastMessageInfo(key) {
  const c = state.convs[key];
  if (!c || !c.messages || c.messages.length === 0) return { preview: "", time: "" };
  const last = c.messages[c.messages.length - 1];
  const prefix = last.type === "msg" ? (last.mine ? "Vous : " : (c.kind !== "dm" ? `${last.from} : ` : "")) : "";
  return {
    preview: prefix + (last.text || ""),
    time: last.time ? timeFmt.format(last.time) : ""
  };
}

function convButton(key, label, opts = {}) {
  const li = el("li");
  const b = el("button", "item" + (state.current === key ? " active" : "") + (opts.muted ? " muted" : ""));
  b.type = "button";
  b.dataset.kind = opts.kind;

  const av = el("span", "avatar item-avatar" + (opts.online ? " is-online" : ""), opts.kind === "general" ? "#" : initial(label));
  av.style.background = opts.kind === "general" ? "#0d5c4b" : (opts.kind === "group" ? "#3b5998" : inkFor(label));

  const c = state.convs[key];
  const last = lastMessageInfo(key);
  const subText = last.preview || opts.meta || (opts.kind === "general" ? "Salon commun" : "Démarrer la discussion");
  const timeText = last.time || "";

  const content = el("div", "item-content");
  const top = el("div", "item-top");
  top.append(el("span", "item-label", label));
  if (timeText) top.append(el("span", "item-time", timeText));

  const bottom = el("div", "item-bottom");
  bottom.append(el("span", "item-preview", subText));
  if (c && c.unread > 0) bottom.append(el("span", "badge", String(c.unread)));

  content.append(top, bottom);
  b.append(av, content);
  b.addEventListener("click", () => open(key, opts.kind, label));
  li.append(b);
  return li;
}

function matchesSearch(label) {
  return !searchTerm || label.toLowerCase().includes(searchTerm);
}

function renderSide() {
  const genConv = state.convs[keys.general];
  const showGen = convFilter !== "groups"
    && matchesSearch("Général")
    && (convFilter !== "unread" || (genConv && genConv.unread > 0));
  $("titleGeneral").hidden = !showGen;
  $("listGeneral").hidden = !showGen;
  if (showGen) {
    $("listGeneral").replaceChildren(convButton(keys.general, "Général", { kind: "general" }));
  } else {
    $("listGeneral").replaceChildren();
  }

  const others = state.users.filter((u) => u !== state.me);
  const names = new Set(others);
  for (const c of Object.values(state.convs)) {
    if (c.kind === "dm") names.add(c.label);
  }
  $("usersCount").textContent = String(others.length);

  const usersList = $("listUsers");
  usersList.replaceChildren();
  const showUsersSection = convFilter !== "groups";
  let dmVisible = 0;

  if (showUsersSection) {
    for (const name of names) {
      if (!matchesSearch(name)) continue;
      const c = state.convs[keys.dm(name)];
      if (convFilter === "unread" && (!c || c.unread <= 0)) continue;
      const online = state.users.includes(name);
      usersList.append(
        convButton(keys.dm(name), name, {
          kind: "dm",
          muted: !online,
          online,
          meta: online ? "en ligne" : "hors ligne"
        })
      );
      dmVisible++;
    }
    if (dmVisible === 0 && !searchTerm && convFilter === "all") {
      usersList.append(el("li", "empty", "Personne d'autre en ligne."));
    }
  }
  $("titleUsers").hidden = !showUsersSection || (dmVisible === 0 && (!!searchTerm || convFilter === "unread"));
  usersList.hidden = $("titleUsers").hidden;

  const groupsList = $("listGroups");
  groupsList.replaceChildren();
  let grpVisible = 0;
  for (const g of state.groups) {
    if (!matchesSearch(g.name)) continue;
    const c = state.convs[keys.group(g.name)];
    if (convFilter === "unread" && (!c || c.unread <= 0)) continue;

    if (isMember(g.name)) {
      groupsList.append(
        convButton(keys.group(g.name), g.name, {
          kind: "group",
          meta: g.type === "private" ? "Groupe privé" : "Groupe public"
        })
      );
      grpVisible++;
    } else if (convFilter !== "unread") {
      const li = el("li", "item muted static");
      li.dataset.kind = "group";
      const av = el("span", "avatar item-avatar", initial(g.name));
      av.style.background = "#94a3b8";
      const content = el("div", "item-content");
      const top = el("div", "item-top");
      top.append(el("span", "item-label", g.name));
      const bottom = el("div", "item-bottom");
      bottom.append(el("span", "item-preview", "Sur invitation"));
      content.append(top, bottom);
      li.append(av, content);
      groupsList.append(li);
      grpVisible++;
    }
  }
  if (grpVisible === 0 && !searchTerm && convFilter !== "unread") {
    groupsList.append(el("li", "empty", "Aucun groupe pour l'instant."));
    grpVisible = 1;
  }
  $("titleGroups").hidden = grpVisible === 0;
  groupsList.hidden = grpVisible === 0;

  $("invitesBox").hidden = state.invites.length === 0;
  const invites = $("listInvites");
  invites.replaceChildren();
  for (const inv of state.invites) {
    const li = el("li", "invite");
    li.append(el("span", "item-label", `${inv.group} · de ${inv.from}`));
    const b = el("button", "pill-btn accent", "Rejoindre");
    b.type = "button";
    b.addEventListener("click", () => net.send({ action: "group.join", group: inv.group }));
    li.append(b);
    invites.append(li);
  }
}

function renderHead() {
  const c = state.convs[state.current];
  $("main").dataset.kind = c.kind;
  $("convTitle").textContent = c.label;

  const av = $("convAvatar");
  av.textContent = c.kind === "general" ? "#" : initial(c.label);
  av.style.background = c.kind === "general" ? "#0d5c4b" : (c.kind === "group" ? "#3b5998" : inkFor(c.label));

  let sub = "";
  if (c.kind === "general") {
    const n = state.users.length;
    sub = `Salon commun · ${n} ${n > 1 ? "connectés" : "connecté"}`;
  } else if (c.kind === "dm") {
    sub = state.users.includes(c.label) ? "En ligne · discussion privée" : "Hors ligne · discussion privée";
  } else {
    const g = state.groups.find((x) => x.name === c.label);
    sub = g ? `Groupe ${g.type === "private" ? "privé" : "public"} · ${g.members} membre(s)` : "Groupe";
  }
  $("convSub").textContent = sub;

  const isGroupMember = c.kind === "group" && isMember(c.label);
  $("groupTools").hidden = !isGroupMember;
  if (isGroupMember) {
    const sel = $("inviteSelect");
    const previous = sel.value;
    sel.replaceChildren();
    for (const u of state.users.filter((x) => x !== state.me)) {
      const o = el("option", null, u);
      o.value = u;
      sel.append(o);
    }
    sel.value = previous;
    $("inviteBtn").disabled = sel.options.length === 0;
  }

  const online = state.link === "ok";
  const canWrite = online && (c.kind !== "group" || isMember(c.label));
  $("composerInput").disabled = !canWrite;
  $("emojiBtn").disabled = !canWrite;
  $("sendBtn").disabled = !canWrite;
  $("composerInput").placeholder = !online
    ? "Connexion perdue…"
    : canWrite ? "Écrire un message…" : "Tu n'es plus membre de ce groupe";
}

function renderFeed() {
  const c = state.convs[state.current];
  const feed = $("feed");
  feed.replaceChildren();

  if (c.messages.length === 0) {
    feed.append(el("div", "notice empty-feed", "Aucun message ici pour le moment. Lancez la conversation !"));
    return;
  }

  let prev = null;

  c.messages.forEach((m, i) => {
    if (i === c.divider) {
      const n = c.dividerCount;
      feed.append(el("div", "divider", `${n} nouveau${n > 1 ? "x" : ""} message${n > 1 ? "s" : ""}`));
      prev = null;
    }

    if (m.type === "notice") {
      feed.append(el("div", "notice" + (m.tone === "error" ? " error" : ""), m.text));
      prev = null;
      return;
    }

    const author = m.mine ? state.me : m.from;
    const cont = prev !== null && prev.author === author && m.time - prev.time < 5 * 60 * 1000;
    prev = { author, time: m.time };

    const article = el("article", "msg" + (m.mine ? " mine" : "") + (cont ? " cont" : ""));
    article.style.setProperty("--u", inkFor(author));

    if (!m.mine) {
      const stamp = el("span", "stamp", cont ? "" : initial(author));
      article.append(stamp);
    }

    const bubble = el("div", "msg-bubble");
    if (!cont && !m.mine && c.kind !== "dm") {
      bubble.append(el("span", "who", m.from));
    }

    const row = el("div", "msg-row");
    const text = el("p", "msg-text", m.text);
    const meta = el("span", "msg-meta");
    meta.append(el("time", null, timeFmt.format(m.time)));
    if (m.mine) {
      meta.append(el("span", "ticks", "✓✓"));
    }

    row.append(text, meta);
    bubble.append(row);
    article.append(bubble);
    feed.append(article);
  });

  feed.scrollTop = feed.scrollHeight;
}

/* ================= Actions utilisateur ================= */

function open(key, kind, label) {
  const previous = state.convs[state.current];
  if (previous && previous.key !== key) previous.divider = -1;

  const c = conv(key, kind, label);
  c.divider = c.unread > 0 ? c.firstUnread : -1;
  c.dividerCount = c.unread;
  c.unread = 0;
  state.current = key;
  $("app").classList.add("chat-open");

  render();
  $("composerInput").focus();
}

$("mobileBackBtn").addEventListener("click", () => {
  $("app").classList.remove("chat-open");
});

$("searchConv").addEventListener("input", (e) => {
  searchTerm = e.target.value.trim().toLowerCase();
  renderSide();
});

$("filterTabs").addEventListener("click", (e) => {
  const btn = e.target.closest(".filter-btn");
  if (!btn) return;
  convFilter = btn.dataset.filter;
  for (const b of $("filterTabs").querySelectorAll(".filter-btn")) {
    b.classList.toggle("active", b === btn);
  }
  renderSide();
});

const popover = $("emojiPopover");
for (const em of EMOJIS) {
  const btn = el("button", "emoji-item", em);
  btn.type = "button";
  btn.addEventListener("click", () => {
    const input = $("composerInput");
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = input.value.slice(0, start) + em + input.value.slice(end);
    input.focus();
    const pos = start + em.length;
    input.setSelectionRange(pos, pos);
    popover.hidden = true;
  });
  popover.append(btn);
}

$("emojiBtn").addEventListener("click", (e) => {
  e.stopPropagation();
  popover.hidden = !popover.hidden;
});

document.addEventListener("click", (e) => {
  if (!popover.hidden && !popover.contains(e.target) && e.target !== $("emojiBtn")) {
    popover.hidden = true;
  }
});

$("composer").addEventListener("submit", (e) => {
  e.preventDefault();
  if (state.link !== "ok") return;
  const input = $("composerInput");
  const text = input.value.trim();
  if (!text) return;

  const c = state.convs[state.current];
  if (c.kind === "general") net.send({ action: "broadcast", msg: text });
  else if (c.kind === "dm") net.send({ action: "private", dest: c.label, msg: text });
  else net.send({ action: "group.message", group: c.label, msg: text });

  addMessage(c.key, { type: "msg", from: state.me, text, mine: true });
  input.value = "";
  popover.hidden = true;
  render();
});

$("quitBtn").addEventListener("click", () => {
  quitting = true;
  if (resuming) {
    resuming = false;
    net.close();
    return;
  }
  net.send({ action: "quit" });
  setTimeout(() => {
    if (loggedIn) net.close();
  }, 1500);
});

$("newGroupBtn").addEventListener("click", () => {
  $("groupDialog").showModal();
  $("groupName").focus();
});
$("groupCancel").addEventListener("click", () => $("groupDialog").close());
$("groupForm").addEventListener("submit", () => {
  const name = $("groupName").value.trim();
  const type = new FormData($("groupForm")).get("gtype");
  if (name) net.send({ action: "group.create", group: name, type });
  $("groupName").value = "";
});

$("inviteBtn").addEventListener("click", () => {
  const c = state.convs[state.current];
  const dest = $("inviteSelect").value;
  if (c.kind === "group" && dest) net.send({ action: "group.invite", group: c.label, dest });
});
$("leaveBtn").addEventListener("click", () => {
  const c = state.convs[state.current];
  if (c.kind === "group") net.send({ action: "group.leave", group: c.label });
});