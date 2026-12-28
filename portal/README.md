# Table portal

A page that lists the open tables, and a proxy in front of them. Forge can hold only one table per process, so the portal starts one Forge process per table and sends each browser to its own.

```
browser ──▶ portal (Node) ──▶ Forge, table 1 (Java)
                          └─▶ Forge, table 2 (Java)
```

## Run it

You need Java 17 or later, Maven, and Node 20 or later. From the root of the repository:

```bash
mvn -Pweb -pl forge-gui-web -am install -DskipTests
```

```bash
node portal/server.mjs
```

The page is then at http://localhost:8080.

## Settings

These are environment variables.

| Variable | Default | What it does |
|---|---|---|
| `PORT`, `HOST` | `8080`, `0.0.0.0` | Where the portal listens |
| `PUBLIC_URL` | the request's address | The address put in invite links, such as `https://example.com` |
| `TRUST_PROXY` | `0` | `1` behind Caddy or nginx, and only then |
| `MAX_TABLES` | `5` | How many tables can be open at once |
| `TABLE_MEMORY` | `1g` | Java memory for one table |
| `EMPTY_MINUTES` | `5` | How long a table with nobody connected stays open |
| `OPENS_PER_HOUR` | `20` | How many tables one IP address can open per hour |
| `DATA_DIR` | `portal/data` | The hosts' decks and the card images |

## Good to know

- There are no accounts. A cookie identifies the browser. If it is cleared, the host no longer finds their decks. Guests' decks stay in their own browser.
- Stopping the portal stops every game.
- A browser sits at only one table at a time, even with several tabs.

## Tests

```bash
cd portal && npm test
```
