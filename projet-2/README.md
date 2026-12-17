# Projet 2 - Vérification côté client

Dans ce projet, le client garde une copie locale des faits du groupe et des règles Datalog du serveur. Ça lui permet de vérifier ses droits en local avec `why` sans interroger le serveur, et de contrôler si les événements envoyés par le serveur respectent bien les règles.

## Fichiers

- `scenario.js` : script de départ qui génère le scénario de test ou le rejoue sur TCP
- `src/common/policy/` : `domain.js`, `chat.dl` et `policy.js`
- `src/client/state.js` : vérification de la politique, copie locale des groupes, `why` et contrôle des événements
- `src/client/framing.js` : découpage des messages JSON ligne par ligne (pour les paquets TCP coupés ou collés)
- `src/client/session.js` : gestion des échanges (`client-hello`, `policy`, `facts`, `event`) et des commandes tapées au clavier
- `src/client.js` : lancement en mode rejeu (`--replay`) ou en mode TCP interactif
- `src/server.js` : serveur TCP interactif (port 7012)
- `src/web-server.js` : pont HTTP/WebSocket (port 3636) qui lance le serveur TCP et ouvre une vraie session client par onglet
- `web/` : interface web statique reliée au serveur en WebSocket via `web/js/net.js`
- `test/` : tests unitaires et tests TCP

## Comment ça fonctionne

À la connexion, le client envoie `client-hello` et le serveur répond `server-hello` avec le nom et le `fingerprint` de la politique utilisée. Le client demande ensuite les règles (`policy`) et reçoit `policy-ok`. Avant de charger la politique dans son propre moteur Datalog, il vérifie que `id` et `fingerprint` correspondent à `server-hello`, recalcule le `sha256` de `source`, puis compare le `fingerprint` calculé par `Policy.load`. Si quelque chose ne colle pas, aucune décision locale n'est autorisée.

Avec `facts;<groupe>`, le serveur vérifie en Datalog que l'utilisateur est bien membre du groupe (sinon il renvoie `facts-denied`), puis envoie `facts-ok` avec les faits publics et le numéro de révision. Le client garde un état par groupe. Quand un `event` arrive, il ignore les doublons (révision déjà vue) et suspend le groupe s'il manque une révision ou si l'empreinte change, le temps de redemander `facts`.

Avant d'appliquer un événement (`muted`, `kicked`, etc.) sur sa copie, le client reconstruit la commande correspondante et la teste avec `policy.decide` sur ses faits d'avant l'événement. Si la politique dit que c'est interdit (par exemple `bob` qui essaie de kick `carol`), le client signale l'incohérence et ne modifie pas sa copie.

La commande `why;<action>;<groupe>` (avec `;<dest>` si besoin) évalue directement la demande sur le moteur local sans rien envoyer sur le réseau. Si la copie n'est pas à jour ou si l'action dépend d'infos privées que le client n'a pas (comme `deliver`), il affiche `décision indisponible`.

Le serveur interactif (`src/server.js`) attend `client-hello` avant d'accepter d'autres commandes, vérifie que `sender` correspond au client connecté, sert `policy-ok` et `facts-ok`, vérifie les actions avec Datalog, incrémente la révision et envoie les `event` aux membres connectés.

L'interface web (`src/web-server.js` + `web/`) passe par ce serveur TCP via `createSession` : on peut discuter dans `atelier` et utiliser `/why gbroadcast`, `/why kick carol`, `/facts`, `/members`, `/mute bob`, `/kick carol`, etc.

## Lancer et tester

```bash
npm ci
npm test
```

Tester en mode rejeu :

```bash
npm run --silent scenario > scenario.ndjson
node src/client.js --replay scenario.ndjson --why "gbroadcast;atelier"
```

Tester en mode interactif :

```bash
node src/server.js
node src/client.js bob
```

Dans le client : `facts;atelier`, `why;gbroadcast;atelier`, ou une ligne JSON comme `{"action":"mute","group":"atelier","dest":"bob"}`.

Tester avec l'interface web :

```bash
npm run web
```

Puis ouvrir `http://127.0.0.1:3636` (avec `alice` et `bob`).
