#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# setup-vm.sh - one-time setup of the chat server on a fresh Ubuntu VM
# (AWS EC2 t3.micro, Ubuntu 24.04). Run ON THE INSTANCE:
#
#   curl -fsSL https://raw.githubusercontent.com/Obiwumma/csc423-tcp-chat/main/deploy/setup-vm.sh -o setup-vm.sh
#   sudo bash setup-vm.sh https://github.com/Obiwumma/csc423-tcp-chat.git
# ---------------------------------------------------------------------------
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
REPO_URL=${1:?usage: sudo bash setup-vm.sh <git-repo-url>}

echo "== 1. Install Node.js 22 LTS, git, firewall and capture tools"
apt-get update -y
apt-get install -y ca-certificates curl git ufw tcpdump tshark iptables
curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
apt-get install -y nodejs
node -v

echo "== 2. Create an unprivileged user to run the server"
id chat >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin chat

echo "== 3. Get the code"
rm -rf /opt/tcp-chat
git clone "$REPO_URL" /opt/tcp-chat
cd /opt/tcp-chat
npm ci --omit=dev
chown -R chat:chat /opt/tcp-chat

echo "== 4. Configuration (environment file, not in Git)"
[ -f /etc/tcp-chat.env ] || cp .env.example /etc/tcp-chat.env
chmod 640 /etc/tcp-chat.env
mkdir -p /var/log/tcp-chat && chown chat:chat /var/log/tcp-chat

echo "== 5. Host firewall: allow only SSH and the two chat ports"
ufw allow 22/tcp
ufw allow 5000/tcp
ufw allow 8080/tcp
ufw --force enable

echo "== 6. Install and start the systemd service"
cp deploy/tcp-chat.service /etc/systemd/system/tcp-chat.service
systemctl daemon-reload
systemctl enable --now tcp-chat
sleep 2
systemctl --no-pager status tcp-chat | head -15
ss -ltnp | grep -E ':5000|:8080' || true

IP=$(curl -s https://api.ipify.org || echo "<public-ip>")
echo
echo "== Done."
echo "   Browser:  http://$IP:8080"
echo "   Terminal: node src/client.js --host $IP --port 5000 --name yourname"
