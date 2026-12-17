# messagerie-20-milliards

Ce dépôt regroupe l'évolution (les differentes versions) de notre application de messagerie en JavaScript / Node.js :

- **base/** : première version faite en novembre 2025 (serveur Socket.IO, base SQLite, client en ligne de commande et interface web statique). Les vérifications d'accès sont écrites directement dans le code JavaScript du serveur.

- **projet-1/** :  version TCP avec gestion des droits externalisée en Datalog (`@maelys-dev/datalog`). Le serveur gère les rôles, les réglages de groupe, la capacité max, les blocages, la commande `can` et les motifs de refus.

- **projet-2/** : version où le client récupère la politique Datalog et l'état public du groupe auprès du serveur pour vérifier ses droits localement (`why`) et contrôler la cohérence des événements reçus, ce qui permet au serveur d'etre plus rapide et moins sature'.

## Prérequis

- Node.js (v22+ recommandé pour `projet-1`) et npm
- Python 3 (uniquement pour servir le frontend statique de `base/` en local)

Chaque dossier contient son propre `README.md` détaillant le fonctionnement du serveur et les commandes pour le lancer et le tester.
