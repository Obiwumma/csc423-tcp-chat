#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# enable-https.sh - put HTTPS in front of the chat, so voice calls work.
#
# WHY: browsers only let a page use the microphone on https:// (or localhost).
#      http://13.60.236.188:8080 can chat, but cannot make voice calls.
#
# WHAT IT DOES:
#   - installs Caddy, a small web server that gets a free Let's Encrypt
#     certificate by itself and renews it automatically
#   - Caddy listens on 443 (HTTPS) and passes everything, WebSocket included,
#     to the chat server on 127.0.0.1:8080
#   - the domain name is free and needs no sign-up: sslip.io turns
#     13-60-236-188.sslip.io into the IP address 13.60.236.188
#
# BEFORE RUNNING: in the security group chat-sg, add inbound rules for
#   HTTP  TCP 80   Anywhere-IPv4   (Let's Encrypt checks the domain on port 80)
#   HTTPS TCP 443  Anywhere-IPv4
#
# RUN ON THE INSTANCE:
#   sudo bash /opt/tcp-chat/deploy/enable-https.sh            (uses <ip>.sslip.io)
#   sudo bash /opt/tcp-chat/deploy/enable-https.sh my.domain  (your own domain)
# ---------------------------------------------------------------------------
set -euo pipefail

IP=$(curl -s https://api.ipify.org)
DOMAIN=${1:-$(echo "$IP" | tr . -).sslip.io}

echo "== 1. Install Caddy"
apt-get update -y
apt-get install -y caddy

echo "== 2. Configure Caddy for $DOMAIN"
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
    reverse_proxy 127.0.0.1:8080
}
CADDY

echo "== 3. Open ports 80 and 443 in the host firewall"
ufw allow 80/tcp
ufw allow 443/tcp

echo "== 4. Start Caddy (it fetches the certificate now, this can take ~30 s)"
systemctl enable caddy
systemctl restart caddy
sleep 15
curl --fail --silent "https://$DOMAIN/health" && echo || echo "Not ready yet: check 'sudo journalctl -u caddy -n 50' and the security group rules"

echo
echo "== Done. Open https://$DOMAIN in two browsers and click the phone icon to call."
