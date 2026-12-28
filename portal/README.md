# Portail des salons

Une page qui liste les tables ouvertes, et un proxy devant elles. Forge ne sait tenir qu'une table par processus : le portail démarre donc un processus Forge par table, et envoie chaque navigateur vers la sienne.

```
navigateur ──▶ portail (Node) ──▶ Forge, table 1 (Java)
                              └─▶ Forge, table 2 (Java)
```

## Lancer

Il faut Java 17 ou plus, Maven, et Node 20 ou plus. Depuis la racine du dépôt :

```bash
mvn -Pweb -pl forge-gui-web -am install -DskipTests
```

```bash
node portal/server.mjs
```

La page est alors sur http://localhost:8080.

## Réglages

Ce sont des variables d'environnement.

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT`, `HOST` | `8080`, `0.0.0.0` | Où le portail écoute |
| `PUBLIC_URL` | adresse de la requête | Adresse mise dans les liens d'invitation, par exemple `https://exemple.fr` |
| `TRUST_PROXY` | `0` | `1` derrière Caddy ou nginx, et seulement dans ce cas |
| `MAX_TABLES` | `5` | Nombre de tables en même temps |
| `TABLE_MEMORY` | `1g` | Mémoire Java d'une table |
| `EMPTY_MINUTES` | `5` | Durée avant de fermer une table où personne n'est connecté |
| `OPENS_PER_HOUR` | `20` | Tables qu'une même adresse IP peut ouvrir par heure |
| `DATA_DIR` | `portal/data` | Decks des hôtes et images des cartes |

## À savoir

- Il n'y a pas de comptes. Un cookie identifie le navigateur : s'il est effacé, l'hôte ne retrouve plus ses decks. Les decks des invités restent dans leur navigateur.
- Arrêter le portail arrête toutes les parties.
- Un navigateur n'est assis qu'à une table à la fois, même avec plusieurs onglets.

## Tests

```bash
cd portal && npm test
```
