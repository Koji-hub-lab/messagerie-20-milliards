# Messagerie de base (`base/`)

Première version de l'application de messagerie réalisée précédemment, avec un serveur Node.js temps réel (Socket.IO + SQLite), un client en ligne de commande et un frontend web statique.

## Structure du dossier

```text
base/websocket/
├── server/
│   ├── server.js       # Serveur Socket.IO (port 3636) et logique des commandes
│   ├── db.js           # Accès SQLite (création des tables et requêtes)
│   └── package.json
├── client/
│   ├── client.js       # Client terminal (socket.io-client)
│   └── package.json
└── web/
    ├── index.html      # Interface web statique
    ├── css/style.css
    └── js/             # main.js, net.js, store.js, logger.js


Fonctionnement du serveur

Le serveur (websocket/server/server.js) écoute sur le port 3636 avec socket.io.

    Initialisation de la base (db.js) : au démarrage, db.init() crée automatiquement le fichier SQLite tchat.db s'il n'existe pas, avec 6 tables :

        users : pseudos et date de dernière connexion (last_seen_at)

        chat_groups : groupes (name, type public ou private, owner_id)

        group_members : appartenance des utilisateurs aux groupes

        group_invitations : invitations en attente

        messages : historique des messages (broadcast, private, group)

        group_events : journal d'événements (created, invited, joined, left)

    Gestion des connexions et des salons :

        Les utilisateurs connectés sont mémorisés en RAM dans l'objet users[pseudo] = socket.id (ce qui empêche deux connexions simultanées avec le même pseudo).

        Chaque groupe correspond à une room Socket.IO (group:<nom>). Lorsqu'un utilisateur se connecte, le serveur le réinscrit automatiquement dans les rooms des groupes dont il est membre.

    Protocole d'échange :

        Le client envoie ses requêtes sur l'événement send avec un objet { sender, action, ... }.

        Le serveur route data.action via un switch vers les handlers correspondants :

            Messagerie globale / privée : connection, broadcast, private, list, quit

            Groupes : group.create, group.invite, group.join, group.leave, group.message, group.list

        Le serveur répond et diffuse les événements sur l'événement message.

    Frontend web statique (websocket/web/) :

        Le frontend ne contient aucune logique serveur : js/net.js charge dynamiquement la bibliothèque cliente depuis http://<host>:3636/socket.io/socket.io.js, puis ouvre une connexion Socket.IO vers le port 3636 et envoie { sender, action: "connection" } dès la connexion établie.

    Limites de cette version (ce qui motive projet-1/) :

        Toutes les vérifications de droits (isMember, hasInvitation, existence du groupe) sont mélangées directement dans le code JavaScript des handlers.

        Il n'y a ni hiérarchie de rôles (admin/member), ni modération (kick, ban, mute), ni réglages de groupe, ni blocage personnel.


Installation et lancement
1. Installer les dépendances

cd websocket/server && npm install
cd ../client && npm install


2. Lancer le serveur (Terminal 1)

cd websocket/server
npm start
# Affiche : "Base prête" et écoute sur le port 3636


3. Tester avec le frontend web (Terminal 2)
cd websocket/web
python3 -m http.server 5500

Puis ouvrir http://localhost:5500 dans le navigateur.


4. Ou tester avec le client terminal

cd websocket/client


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
node client.js --name alice
