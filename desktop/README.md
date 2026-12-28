# Desktop app

A Windows app that hosts tables from your own computer. It starts the [portal](../portal/README.md), opens a free public address with a [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/), and shows the game in a window. Friends join with a link, in their browser. A friend who has the app too can join from it instead, with **Join a friend**.

- The installer is on the repository's Releases page. `.github/workflows/desktop-app.yml` builds it on each push to `salons`.
- The public address changes each time the app starts. The app checks it from outside, shows it only once it works, and replaces it if it dies. The host's decks do not: they are in `%APPDATA%\Commander Tables\data`.
- The bar's "Get a fixed link" uses [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) instead, if the host installs Tailscale and signs in. The address then stays the same, holds the computer's Tailscale name, and closes with the app.
- The host's window signs itself in. Friends create an account with the invite code shown in the bar, and their decks come back with it when the address changes. See [Accounts](../portal/README.md#accounts).
- Closing the app ends its games.

## Build it yourself

On Windows, with a JDK 21 in `JAVA_HOME`, Maven and Node 22. From the root of the repository:

```bash
mvn -Pweb -pl forge-gui-web -am install -DskipTests
```

Then in `desktop`:

```bash
npm ci
```

```bash
npm run prepare-files
```

```bash
npm run dist
```

`npm start` runs the app without building an installer. It needs the first two steps.
