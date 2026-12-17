'use strict';

// Parseur NDJSON pour flux TCP : accumule les morceaux reçus et émet
// un objet JSON par ligne complète (délimitée par \n).
// onMessage(msg) est appelé de façon synchrone pour chaque ligne valide.
// onError(err, line) est appelé si une ligne ne se parse pas.
function createFramer(onMessage, onError) {
  let buf = '';

  function push(chunk) {
    buf += chunk;
    let pos;
    while ((pos = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, pos).trim();
      buf = buf.slice(pos + 1);
      if (!line) continue;
      try {
        onMessage(JSON.parse(line));
      } catch (err) {
        if (onError) onError(err, line);
      }
    }
  }

  return { push };
}

module.exports = { createFramer };
