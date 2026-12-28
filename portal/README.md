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

The page is then at http://localhost:8080. The first start prints an invite code: create your own account with it first, because the first account manages the others.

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
| `OPENS_PER_HOUR` | `20` | How many tables one account can open per hour |
| `DATA_DIR` | `portal/data` | The accounts, everyone's decks and the card images |

## Accounts

- A new player needs the invite code, a name and a password of at least 8 characters. Nothing but the sign-in page answers without an account.
- The owner sees the code on the portal's page, under "Players", and can change it, give a player a new password, or remove an account. A removed account's decks stay in `DATA_DIR`.
- A player's name at the table is the account's name. Only the account that opened a table can host it.

## Security

- Passwords are stored as scrypt hashes with a salt each, session cookies as SHA-256 hashes. The invite code is stored as it is, because the owner must be able to read it.
- After 10 wrong attempts in a quarter of an hour, an address has to wait. So does a name, after 30.
- Tables listen on `127.0.0.1` only, behind a token that no browser sees. The portal tells the table who is asking, in `X-Portal-*` headers that it removes from every browser's request.
- Use HTTPS outside your own computer. Without it, passwords cross the network in the clear.
- Players with an account are trusted to a point: one of them can still slow the server down on purpose. Give the code only to people you know.

## Good to know

- The decks a player makes at someone else's table are kept with their account (`DATA_DIR/saves`). The decks of a table's host are Forge's own files (`DATA_DIR/profiles`). They are two separate collections.
- Stopping the portal stops every game.
- A browser sits at only one table at a time, even with several tabs.

## Tests

```bash
cd portal && npm test
```
