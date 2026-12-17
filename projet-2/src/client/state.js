'use strict';
const { createHash } = require('node:crypto');
const { Policy } = require('../common/policy/policy');

// Gère la vérification de la politique et l'état local des groupes côté client.
// Un seul objet par connexion ; appeler close() en fin de session.
function createClientState() {
  let user = null;
  let expectedPolicy = null; // { id, fingerprint }
  let policy = null;
  let policyError = null;    // raison du dernier échec, ou null si tout va bien
  const groups = new Map();  // group -> { revision, policy, synced, facts }

  // Enregistre l'identité locale et l'annonce de politique reçue dans server-hello.
  function handleServerHello(msg) {
    user = msg.sender;
    expectedPolicy = msg.policy; // { id, fingerprint }
  }

  // Vérifie et charge la politique publiée par le serveur.
  async function handlePolicyOk(msg) {
    if (!expectedPolicy) {
      return fail('version-mismatch');
    }

    if (msg.id !== expectedPolicy.id || msg.fingerprint !== expectedPolicy.fingerprint) {
      return fail('version-mismatch');
    }

    const computed = createHash('sha256').update(msg.source, 'utf8').digest('hex');
    if (computed !== msg.sha256) {
      return fail('sha256-mismatch');
    }

    let loaded;
    try {
      loaded = await Policy.load(msg.domain, msg.source, msg.id);
    } catch (err) {
      return fail('load-error');
    }

    if (String(loaded.fingerprint) !== expectedPolicy.fingerprint) {
      loaded.close();
      return fail('fingerprint-mismatch');
    }

    closePolicy();
    policy = loaded;
    policyError = null;
    return { ok: true };
  }

  // Remplace l'état complet d'un groupe à partir d'un instantané facts-ok.
  function handleFactsOk(msg) {
    if (!policy) {
      markDesynced(msg.group);
      return { ok: false, reason: 'no-policy' };
    }
    if (msg.policy !== expectedPolicy.fingerprint) {
      markDesynced(msg.group);
      return { ok: false, reason: 'policy-mismatch' };
    }
    groups.set(msg.group, {
      revision: msg.revision,
      policy: msg.policy,
      synced: true,
      facts: msg.facts.slice(),
    });
    return { ok: true };
  }

  // Applique un événement reçu du serveur sur la copie locale du groupe.
  function handleEvent(msg) {
    if (!policy) {
      return { applied: false, reason: 'no-policy' };
    }
    const group = groups.get(msg.group);
    if (!group) {
      return { applied: false, reason: 'no-snapshot' };
    }
    if (!group.synced) {
      return { applied: false, reason: 'desynced' };
    }
    if (msg.policy !== group.policy) {
      group.synced = false;
      return { applied: false, reason: 'policy-mismatch' };
    }
    if (msg.revision <= group.revision) {
      return { applied: false, reason: 'duplicate' };
    }
    if (msg.revision > group.revision + 1) {
      group.synced = false;
      return { applied: false, reason: 'revision-gap', needFacts: true };
    }

    // msg.revision === group.revision + 1

    // Contrôle d'autorisation Datalog pour les types couverts par les règles.
    // Les autres types (join, leave, invite...) ne sont pas dans le domaine :
    // on fait confiance au serveur pour eux.
    const action = ACTION_DATALOG[msg.type];
    if (action) {
      const dest = (msg.type === 'joined' || msg.type === 'left') ? '-' : (msg.dest ?? '-');
      const req = { user: msg.by ?? msg.user, action, group: msg.group, dest };
      const verdict = policy.decide(req, group.facts);
      if (!verdict.allowed) {
        // Incohérence : le serveur a émis un événement que la politique refuse.
        // On suspend la copie mais on ne la détruit pas (les faits restent valides).
        group.synced = false;
        return { applied: false, reason: 'inconsistent-event', needFacts: true, event: msg };
      }
    }

    const newFacts = applyTransition(msg.group, msg.type, msg, group.facts.slice());
    if (newFacts === null) {
      group.synced = false;
      return { applied: false, reason: 'unknown-event', needFacts: true };
    }
    group.facts = newFacts;
    group.revision = msg.revision;
    return { applied: true };
  }

  // Ferme proprement le moteur WASM.
  function close() {
    closePolicy();
  }

  // --- Accesseurs ---

  function getUser() { return user; }
  function getPolicy() { return policy; }
  function getPolicyError() { return policyError; }
  function getGroup(name) { return groups.get(name); }

  // --- Helpers internes ---

  function closePolicy() {
    if (policy) { policy.close(); policy = null; }
  }

  function fail(reason) {
    closePolicy();
    policyError = reason;
    return { ok: false, reason };
  }

  function markDesynced(groupName) {
    const g = groups.get(groupName);
    if (g) g.synced = false;
  }

  // Retourne le nouveau tableau de faits ou null si le type est inconnu.
  function applyTransition(groupName, type, msg, facts) {
    // Auteur de l'action : champ by ou user selon le type.
    const actor = msg.by ?? msg.user;
    const dest = msg.dest;

    switch (type) {
      case 'muted':
        return addFact(facts, 'muted', [groupName, dest]);

      case 'unmuted':
        return removeFacts(facts, 'muted', [groupName, dest]);

      case 'joined': {
        // Ajoute member, retire invited, ajoute role 'member' si absent
        let f = addFact(facts, 'member', [groupName, actor]);
        f = removeFacts(f, 'invited', [groupName, actor]);
        // Ajoute role 'member' seulement si aucun rôle n'existe déjà
        const hasRole = f.some(x => x.predicate === 'role' && x.terms[0] === groupName && x.terms[1] === actor);
        if (!hasRole) f = addFact(f, 'role', [groupName, actor, 'member']);
        return f;
      }

      case 'left': {
        let f = removeFacts(facts, 'member', [groupName, actor]);
        f = removeFactsPrefix(f, 'role', [groupName, actor]);
        f = removeFacts(f, 'muted', [groupName, actor]);
        return f;
      }

      case 'kicked': {
        let f = removeFacts(facts, 'member', [groupName, dest]);
        f = removeFactsPrefix(f, 'role', [groupName, dest]);
        f = removeFacts(f, 'muted', [groupName, dest]);
        return f;
      }

      case 'invited':
        return addFact(facts, 'invited', [groupName, dest]);

      case 'banned': {
        let f = addFact(facts, 'banned', [groupName, dest]);
        f = removeFacts(f, 'member', [groupName, dest]);
        f = removeFactsPrefix(f, 'role', [groupName, dest]);
        f = removeFacts(f, 'muted', [groupName, dest]);
        f = removeFacts(f, 'invited', [groupName, dest]);
        return f;
      }

      case 'unbanned':
        return removeFacts(facts, 'banned', [groupName, dest]);

      case 'promoted': {
        let f = removeFactsPrefix(facts, 'role', [groupName, dest]);
        return addFact(f, 'role', [groupName, dest, 'admin']);
      }

      case 'demoted': {
        let f = removeFactsPrefix(facts, 'role', [groupName, dest]);
        return addFact(f, 'role', [groupName, dest, 'member']);
      }

      case 'setting': {
        // Retire tout fait setting(G, key, ...) puis ajoute le nouveau
        const key = msg.key;
        const filtered = facts.filter(x => !(x.predicate === 'setting' && x.terms[0] === groupName && x.terms[1] === key));
        return addFact(filtered, 'setting', [groupName, key, msg.value]);
      }

      default:
        return null;
    }
  }

  // Évalue localement si l'utilisateur connecté peut effectuer action dans groupName.
  // dest vaut '-' pour les actions sans cible (ex. gbroadcast).
  // Retourne { available, allowed?, revision?, reason?, text }.
  function why(action, groupName, dest = '-') {
    const INDISPONIBLE = { available: false, text: 'décision indisponible' };

    // Prérequis : politique chargée et identité confirmée
    if (!policy || !user) return INDISPONIBLE;

    // Prérequis : groupe connu et synchronisé
    const group = groups.get(groupName);
    if (!group || !group.synced) return INDISPONIBLE;

    // Actions qui dépendent de données privées absentes côté client :
    // - 'deliver' dépend de blocked(dest, user) que le client ne connaît pas.
    // Seules les actions déclarées dans les atomes du domaine et évaluables
    // avec les faits publics du groupe sont acceptées ici.
    const ACTIONS_PRIVEES = new Set(['deliver']);
    if (ACTIONS_PRIVEES.has(action)) return INDISPONIBLE;

    // Vérifie que l'action est un atome connu de la politique
    // (les atomes sont : '-', 'owner', 'admin', 'gbroadcast', 'kick', 'mute')
    const actionsConnues = new Set(['gbroadcast', 'kick', 'mute']);
    if (!actionsConnues.has(action)) return INDISPONIBLE;

    const verdict = policy.decide({ user, action, group: groupName, dest }, group.facts);
    const rev = group.revision;

    if (verdict.allowed) {
      return { available: true, allowed: true, revision: rev, text: `Autorisé (révision ${rev})` };
    }

    const reason = lireRaison(verdict.obstacles, action);
    return { available: true, allowed: false, revision: rev, reason, text: `Refusé (révision ${rev}) : ${reason}` };
  }

  return { handleServerHello, handlePolicyOk, handleFactsOk, handleEvent, why, close, getUser, getPolicy, getPolicyError, getGroup };
}

// Correspondance type d'événement -> action Datalog couverte par les règles.
// Les types absents de cette table ne sont pas vérifiés par le moteur.
const ACTION_DATALOG = {
  muted:   'mute',
  kicked:  'kick',
};

// Ajoute un fait s'il n'existe pas déjà (évite les doublons).
function addFact(facts, predicate, terms) {
  const exists = facts.some(f => f.predicate === predicate && termsEqual(f.terms, terms));
  if (exists) return facts;
  return [...facts, { predicate, terms }];
}

// Retire les faits dont le prédicat et les termes correspondent exactement.
function removeFacts(facts, predicate, terms) {
  return facts.filter(f => !(f.predicate === predicate && termsEqual(f.terms, terms)));
}

// Retire les faits dont le prédicat correspond et les termes commencent par le préfixe donné.
function removeFactsPrefix(facts, predicate, prefix) {
  return facts.filter(f => {
    if (f.predicate !== predicate) return true;
    return !prefix.every((t, i) => f.terms[i] === t);
  });
}

function termsEqual(a, b) {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

// Produit un motif lisible en français à partir des obstacles décodés par policy.js.
// On cherche d'abord l'obstacle le plus précis (depth 0 en priorité, puis plus profond).
function lireRaison(obstacles, action) {
  // Cherche un obstacle correspondant à un prédicat donné, au depth le plus faible.
  function trouver(predicate, kind) {
    return obstacles.find(o => o.predicate === predicate && (!kind || o.kind === kind));
  }

  // Sourdine : not(muted(...)) contredit
  if (trouver('muted', 'negative-contradicted')) {
    return 'vous êtes en sourdine dans ce groupe.';
  }

  // Non membre
  if (trouver('member', 'positive-no-match')) {
    return 'vous n\'êtes pas membre de ce groupe.';
  }

  // Rang insuffisant pour modérer (kick / mute) : can_moderate absent
  if (trouver('can_moderate', 'positive-no-match')) {
    return 'rang insuffisant pour modérer.';
  }

  // Rôle insuffisant (rule de depth 0 sur role owner/admin pour gbroadcast)
  if (trouver('role', 'positive-no-match')) {
    return 'rôle insuffisant.';
  }

  // Invitation requise
  if (trouver('invited', 'positive-no-match')) {
    return 'une invitation est requise.';
  }

  // Groupe complet
  if (trouver('has_room', 'positive-no-match')) {
    return 'le groupe est complet.';
  }

  // Réglage restreint aux admins
  if (trouver('setting', 'positive-no-match')) {
    return 'réglage restreint aux administrateurs.';
  }

  return 'action non autorisée.';
}

module.exports = { createClientState };
