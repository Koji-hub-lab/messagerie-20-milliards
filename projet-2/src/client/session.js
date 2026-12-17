'use strict';
const { createClientState } = require('./state');

// Gère le dialogue avec le serveur pour une connexion.
// send(msg) est appelé pour écrire un message vers le serveur (objet sérialisé en JSON).
// log(line) est appelé pour afficher une ligne à l'utilisateur.
function createSession(pseudo, send, log) {
  const state = createClientState();

  async function handleMessage(msg) {
    switch (msg.action) {
      case 'server-hello': {
        state.handleServerHello(msg);
        log(`bienvenue ${msg.sender}`);
        // Demande la politique immédiatement
        send({ sender: pseudo, action: 'policy' });
        break;
      }

      case 'policy-ok': {
        const result = await state.handlePolicyOk(msg);
        if (!result.ok) {
          log(`erreur politique : ${result.reason}`);
        } else {
          log(`politique vérifiée (${msg.id})`);
        }
        break;
      }

      case 'facts-ok': {
        const result = state.handleFactsOk(msg);
        if (!result.ok) {
          log(`erreur faits : ${result.reason}`);
        } else {
          const g = state.getGroup(msg.group);
          log(`groupe ${msg.group} synchronisé (révision ${g.revision}, ${g.facts.length} faits)`);
        }
        break;
      }

      case 'event': {
        const result = state.handleEvent(msg);
        if (result.applied) {
          const g = state.getGroup(msg.group);
          log(`event ${msg.type} appliqué (révision ${g.revision})`);
        } else {
          log(`event ignoré [${result.reason}] groupe ${msg.group}`);
          if (result.needFacts) {
            log(`resynchronisation de ${msg.group}...`);
            send({ sender: pseudo, action: 'facts', group: msg.group });
          }
        }
        break;
      }

      default:
        log(`message reçu : ${msg.action}`);
    }
  }

  // Commande why;<action>;<groupe>[;<dest>] — évaluation 100 % locale.
  function handleWhy(parts) {
    const [, action, groupName, dest] = parts;
    if (!action || !groupName) {
      log('usage : why;<action>;<groupe>[;<dest>]');
      return;
    }
    const result = state.why(action, groupName, dest ?? '-');
    log(result.text);
  }

  // Commande facts;<groupe> — envoie une demande au serveur.
  function handleFactsCmd(parts) {
    const groupName = parts[1];
    if (!groupName) { log('usage : facts;<groupe>'); return; }
    send({ sender: pseudo, action: 'facts', group: groupName });
  }

  // Traite une ligne saisie par l'utilisateur.
  function handleInput(line) {
    line = line.trim();
    if (!line) return;
    const parts = line.split(';');
    if (parts[0] === 'why') { handleWhy(parts); return; }
    if (parts[0] === 'facts') { handleFactsCmd(parts); return; }
    // Ligne JSON brute : ajoute sender si absent et envoie
    try {
      const msg = JSON.parse(line);
      if (!msg.sender) msg.sender = pseudo;
      send(msg);
    } catch {
      log('ligne inconnue (ni commande ni JSON)');
    }
  }

  function close() { state.close(); }

  return { handleMessage, handleInput, close, getState: () => state };
}

module.exports = { createSession };
