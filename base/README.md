# Messagerie de base (premiere version base/)

Première version de l'application de messagerie réalisée en novembre 2025, avec un serveur Node.js temps réel (Socket.IO + SQLite), un client en ligne de commande et un frontend web statique.

## Structure du dossier

```text
base/websocket/
├── server/
│   ├── server.js       # Serveur Socket.IO (qui ecoute le port 3636) et logique des commandes
│   ├── db.js           # Accès SQLite (création des tables et requêtes)
│   └── package.json
├── client/
│   ├── client.js       # Client terminal (socket.io-client)
│   └── package.json
└── web/
    ├── index.html      # Interface web statique
    ├── css/style.css
    └── js/             # main.js, net.js, store.js, logger.js


## Fonctionnement du serveur

Au demarrage du serveur (server.js), `db.init()` crée le fichier `tchat.db` s'il n'existe pas encore avec les tables pour les utilisateurs, les groupes, les membres, les invitations, les messages et les événements.

Le serveur écoute sur le port 3636 avec Socket.IO. Il garde les personnes connectées dans un objet `users` (un pseudo = un `socket.id`) et utilise une room Socket.IO (`group:<nom>`) pour chaque groupe. Quand un utilisateur se connecte, le serveur regarde dans SQLite de quels groupes il est membre et le remet dans les rooms correspondantes.

Côté protocole, le client envoie ses requêtes sur l'événement `send` avec un champ `action` (`connection`, `broadcast`, `private`, `list`, `quit`, et pour les groupes `group.create`, `group.invite`, `group.join`, `group.leave`, `group.message`, `group.list`). Le serveur renvoie les réponses et les messages sur l'événement `message`.

Toutes les vérifications (est-ce que le groupe existe, est-ce que l'utilisateur est membre ou invité, etc.) sont codées directement avec des `if` dans les fonctions de `server.js`.

Le front web (`websocket/web/`) sert juste d'interface : dans `js/net.js`, il charge le script `socket.io.js` depuis le serveur sur le port 3636 et envoie les mêmes requêtes `send`.

## Lancement

Installer les dépendances (serveur et client) :

cd websocket/server && npm install
cd ../client && npm install


Démarrer le serveur :

cd websocket/server
npm start


Lancer le frontend web dans un autre terminal :

cd websocket/web
python3 -m http.server 5500


Puis ouvrir http://localhost:5500 dans un navigateur.


Pour utiliser le client terminal à la place du navigateur :

cd websocket/client
node client.js --name alice

Raccourcis du client terminal : `b;<msg>`, `s;<dest>;<msg>`, `ls;`, `gc;<groupe>;<public|private>`, `gi;<groupe>;<dest>`, `gj;<groupe>`, `gl;<groupe>`, `gm;<groupe>;<msg>`, `gls;`, `q;`.


Commandes disponibles dans le client terminal :

    b;<message> : broadcast global

    s;<dest>;<message> : message privé

    ls; : liste des utilisateurs connectés

    gc;<groupe>;<public|private> : créer un groupe

    gi;<groupe>;<dest> : inviter dans un groupe

    gj;<groupe> : rejoindre un groupe

    gl;<groupe> : quitter un groupe

    gm;<groupe>;<message> : message dans un groupe

    gls; : lister les groupes visibles

    q; : quitter
