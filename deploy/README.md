# Putting the site online

`install.sh` sets up an Ubuntu 24.04 server: Java, the build, a service that restarts by itself, a firewall, and Caddy for HTTPS.

1. Point your domain to the server, with an `A` record holding its IPv4 address. If there is an `AAAA` record, it must hold the server's IPv6 address.
2. On the server:

```bash
curl -fsSLO https://raw.githubusercontent.com/Lipari1/forge/salons/deploy/install.sh
```

```bash
sudo bash install.sh play.example.com
```

It replaces `/etc/caddy/Caddyfile`, so use a server that hosts no other site.

The script ends with an invite code. Create your own account first, because the first account manages the others. Then give the code to your friends.

## Afterwards

Update to the latest version. This ends the games in progress:

```bash
sudo bash /opt/forge/deploy/install.sh
```

See what the site is doing:

```bash
sudo journalctl -u forge-portal -f
```

The settings, such as how many tables can be open, are in `/etc/forge-portal.env`. The accounts and everyone's decks are in `/var/lib/forge/portal`: that is the folder to back up.
