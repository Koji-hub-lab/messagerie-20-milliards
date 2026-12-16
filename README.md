# messagerie-20-milliards

Ce dépôt regroupe l'évolution de notre application de messagerie en JavaScript / Node.js :

- **`base/`** : première version de la messagerie (serveur Socket.IO + base SQLite + client terminal + frontend web statique). Les règles d'accès sont écrites directement en JavaScript dans les handlers du serveur.
- **`projet-1/`** : refonte du contrôle d'accès autour d'un moteur de règles déclaratives (**Maelys Datalog**). Le serveur délègue toutes les décisions d'autorisation à une politique externe (`chat.dl`), avec gestion des rôles, réglages de groupe, capacité limitée, blocage personnel, motifs de refus et empreinte de version.
- **`projet-2/`** : *(à venir)*.

## Prérequis

- Node.js (v22+ recommandé pour `projet-1`) et npm
- Python 3 (uniquement pour servir le frontend statique de `base/` en local)

Chaque dossier contient son propre `README.md` détaillant le fonctionnement du serveur et les commandes pour le lancer et le tester.
