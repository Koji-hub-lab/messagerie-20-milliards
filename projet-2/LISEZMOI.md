# ESTLC · Cycle 2 · Projet 2

Avec Node.js 22 ou plus récent, lancer `npm ci`, puis `npm test`. Le test vérifie la politique de référence et le scénario fourni. Le code du client reste à écrire.

`npm run --silent scenario > scenario.ndjson` génère un fichier d’essai, à lire ligne par ligne. Il contient les réponses qui suivent la présentation de Bob et décrit le groupe fictif `atelier`. `npm run serve` transmet les mêmes lignes à chaque client qui ouvre une connexion TCP sur `127.0.0.1:7012`. Le banc de rejeu envoie les réponses directement. Vous ajouterez le dialogue interactif à l’étape 5. La variable `PORT` permet de changer le port.

`src/common/policy/policy.js` est l’adaptateur Datalog. `src/common/policy/chat.dl` est la politique de référence du scénario, indépendante du projet 1. Les messages du scénario, leurs révisions et le travail à réaliser sont décrits dans l’énoncé du projet 2.
