#!/usr/bin/env bash
# Installs the table portal on an Ubuntu 24.04 server, with HTTPS. Run it again to update. See README.md in this folder.
set -euo pipefail

REPO=${REPO:-https://github.com/Lipari1/forge.git}
BRANCH=${BRANCH:-salons}
APP=/opt/forge
DATA=/var/lib/forge
CONF=/etc/forge-portal.env

say() { printf '\n==> %s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "run this with sudo"
. /etc/os-release
[ "${ID:-}" = ubuntu ] && dpkg --compare-versions "${VERSION_ID:-0}" ge 24.04 || die "this needs Ubuntu 24.04 or later"

# An update needs no domain, because the first install saved it
domain=${1:-$(sed -n 's#^PUBLIC_URL=https://##p' "$CONF" 2>/dev/null || true)}
[[ "$domain" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "give the site's domain, without https://: sudo bash install.sh play.example.com"

# The forge user may not read the folder this was started from
cd /

say "Installing Java, Maven and Caddy"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq openjdk-21-jdk-headless maven caddy git ufw >/dev/null

say "Opening only SSH and the web in the firewall"
# The SSH port comes first, so turning the firewall on cannot lock you out
ssh_ports=$(sshd -T 2>/dev/null | awk '$1 == "port" { print $2 }' || true)
for port in ${ssh_ports:-22} 80 443; do ufw allow "$port/tcp" >/dev/null; done
ufw --force enable >/dev/null

id forge >/dev/null 2>&1 || useradd --system --create-home --home-dir "$DATA" --shell /usr/sbin/nologin forge
install -d -o forge -g forge -m 750 "$DATA"
install -d -o forge -g forge "$APP"
as_forge() { runuser -u forge -- env HOME="$DATA" "$@"; }

say "Getting the code"
if [ -d "$APP/.git" ]; then
  as_forge git -C "$APP" fetch -q --depth 1 origin "$BRANCH"
else
  as_forge git clone -q --depth 1 -b "$BRANCH" "$REPO" "$APP"
fi

# The build replaces files that open tables are using, so the site stops first
if systemctl is-active --quiet forge-portal; then
  say "Stopping the site. This ends the games in progress"
  systemctl stop forge-portal
fi
as_forge git -C "$APP" reset -q --hard "origin/$BRANCH"

say "Building. The first time takes several minutes"
cd "$APP"
as_forge mvn -q -B -Pweb -pl forge-gui-web -am install -DskipTests

if [ ! -f "$CONF" ]; then
  # Each table uses about 1.3 GB, and 1.5 GB is left for the system
  memory=$(awk '/^MemTotal/ { print int($2 / 1024) }' /proc/meminfo)
  tables=$(( (memory - 1500) / 1300 ))
  [ "$tables" -ge 1 ] || tables=1
  cat > "$CONF" <<EOF
# Settings of the table portal, explained in $APP/portal/README.md
# After a change: sudo systemctl restart forge-portal
MAX_TABLES=$tables
TABLE_MEMORY=1g
EMPTY_MINUTES=10
EOF
fi
sed -i '/^PUBLIC_URL=/d' "$CONF"
echo "PUBLIC_URL=https://$domain" >> "$CONF"

say "Starting the site"
install -m 644 deploy/forge-portal.service /etc/systemd/system/forge-portal.service
systemctl daemon-reload
systemctl enable -q forge-portal
systemctl restart forge-portal

if [ -f /etc/caddy/Caddyfile ] && ! grep -q 'Written by the forge portal' /etc/caddy/Caddyfile; then
  cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.before-forge"
fi
cat > /etc/caddy/Caddyfile <<EOF
# Written by the forge portal's deploy/install.sh, which replaces this file each time it runs
$domain {
	encode gzip
	reverse_proxy 127.0.0.1:8080
}
EOF
systemctl enable -q caddy
systemctl reload-or-restart caddy

for _ in $(seq 20); do
  if curl -fs -o /dev/null http://127.0.0.1:8080/; then
    say "Done. The site is at https://$domain"
    # Until an account exists, whoever has the code becomes the owner
    code=$(sed -n 's/^ *"invite": "\([A-Z0-9-]*\)".*/\1/p' "$DATA/portal/accounts.json" 2>/dev/null || true)
    if [ -n "$code" ]; then
      echo "Invite code: $code"
      echo "Create your own account first: the first account manages the others. Then give the code to your friends."
    fi
    echo "If it does not open, check that the domain points to this server. The certificate can take a minute."
    exit 0
  fi
  sleep 1
done
die "the site did not start. See: sudo journalctl -u forge-portal -n 50"
