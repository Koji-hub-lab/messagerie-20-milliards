cat << 'EOF' > ~/projets/messagerie-20-milliards/projet-1/README.md
# Projet 1 - Gestion des droits en Datalog

Dans cette version, le serveur ne code plus les règles d'autorisation dans les handlers JavaScript. Tout passe par le moteur Maelys Datalog (`@maelys-dev/datalog`) et le fichier `chat.dl`.

## Fichiers

- `src/common/policy/domain.js` : liste des prédicats et des mots-clés reconnus par la politique
- `src/common/policy/chat.dl` : les règles Datalog (rangs, modération, réglages, capacité, blocage)
- `src/common/policy/policy.js` : charge le moteur WASM et exécute `policy.decide`
- `src/common/policy/reasons.js` : transforme les obstacles du moteur en messages de refus lisibles
- `src/server/server.js` : serveur TCP sur le port 7011
- `src/client.js` : client TCP en ligne de commande
- `src/web-server.js` : serveur HTTP/WebSocket (port 3636) pour brancher l'interface web sur `dispatch`
- `web/` : frontend statique repris du projet de base et adapté en WebSocket dans `web/js/net.js`
- `test/unit/` : tests unitaires (`commands.test.js`, `dispatch.test.js`, `facts.test.js`, `policy.test.js`)

## Comment fonctionne le serveur

Au démarrage, `server.js` charge `chat.dl` et `domain.js` avec `Policy.load`. Si le fichier de règles a une erreur, le serveur s'arrête sans écouter sur le port. Le moteur calcule aussi un `fingerprint` qui change dès qu'on modifie une règle dans `chat.dl`.

Les groupes et les blocages sont stockés en mémoire dans des `Map` (au lancement, le groupe `atelier` existe déjà avec `alice` en `owner` et `bob` en `member`).

Quand une commande JSON arrive sur TCP, elle passe par `dispatch()` :
1. `parseCommand` vérifie que le JSON est bien formé et qu'il a tous les champs demandés (`block` et `unblock` n'ont pas de groupe).
2. `dispatch` prépare les faits du groupe (`factsFor`) plus les blocages qui visent l'utilisateur (`blockFactsAgainst`), et appelle `policy.decide`. Le serveur affiche une ligne de log JSON avec la décision et le `fingerprint`. Si l'action est `can`, on renvoie directement la réponse sans rien modifier. Si c'est refusé, `reasonsFor` utilise `visibleTo` pour ne donner que les motifs que la personne a le droit de voir (rien pour quelqu'un hors du groupe, et jamais les blocages).
3. Si c'est autorisé, le handler correspondant modifie le groupe et enregistre l'événement dans `events` avec le `fingerprint`.

Les règles ajoutées dans `chat.dl` gèrent les rôles (`owner`, `admin`, `member`) avec des rangs numériques pour éviter que deux admins puissent s'exclure ou se muter, les réglages par groupe (`set`), la limite de 3 membres (`capacity(3)` avec `count`), et le blocage privé qui filtre les destinataires dans `deliver` (sans renvoyer `count` dans la réponse de `gbroadcast`).

L'interface web (`web/`) utilise le même `dispatch` à travers `src/web-server.js` : les actions de groupe (`group.create`, `group.invite`, `group.join`, `group.leave`, `group.message`) et les commandes slash dans le chat (`/members`, `/states`, `/mute`, `/unmute`, `/kick`, `/ban`, `/unban`, `/promote`, `/demote`, `/set`, `/block`, `/unblock`, `/can`) passent toutes par les règles Datalog.

## Lancer et tester

```bash
npm install
npm test
