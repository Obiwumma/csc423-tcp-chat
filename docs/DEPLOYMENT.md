# Cloud Deployment Guide (AWS EC2)

**Live deployment**

| | |
|---|---|
| Cloud / region | Amazon Web Services, Europe (Stockholm) `eu-north-1`, Availability Zone `eu-north-1b` |
| Instance | `chat-server` (`i-0543cb0add15730f1`), **t3.micro**, Ubuntu Server 24.04 LTS |
| Public IP | **13.60.236.188** (private IP 172.31.36.240) |
| Browser | `http://13.60.236.188:8080` |
| Terminal client | `node src/client.js --host 13.60.236.188 --port 5000 --name <yourname>` |
| Health check | `http://13.60.236.188:8080/health` |

**What we deploy:** one small Linux server (an EC2 instance) with a public IP address. A cloud firewall (security group `chat-sg`) lets in only three ports:
- TCP 5000: raw TCP chat
- TCP 8080: browser page and WebSocket
- TCP 22: SSH, for administration

The chat server runs as a `systemd` service, so it restarts itself if it crashes or the instance reboots.

**Why a plain EC2 instance** rather than a managed service such as Elastic Beanstalk or App Runner:
- Managed web platforms are built around HTTP/HTTPS on ports 80/443. They can't simply expose a **raw TCP port** like 5000, and a raw TCP socket is the core of this assignment.
- On an instance every transport-layer detail stays visible and explainable:
  - the public IP
  - the open ports
  - the listening sockets (`ss -ltnp`)
  - packet captures (`tcpdump`)
- t3.micro is free-tier eligible and more than enough for a chat server.

![Cloud architecture](cloud-architecture.png)

---

## 0. Before you start: account and cost safety

1. Create an AWS account at https://aws.amazon.com and choose the **Free plan** when asked.
   - Accounts created after 15 July 2025 get Free Tier credits. The Free plan lasts up to 6 months or until the credits run out, and doesn't charge your card.
   - If AWS asks you to add a card for verification, that is normal.
2. If you chose the **Paid plan** instead, set a spending alert first: search **Budgets** in the console → **Create budget** → monthly, $5, with an email alert.
3. **What uses credits:**
   - instance hours
   - the 8 GiB disk
   - the public IPv4 address (billed hourly)
   - outbound data

   Chat traffic is tiny, so expect a few dollars of credits at most.
4. After grading, **terminate** the instance (section 8). That stops all usage.

> The console may open an "AI assistant" panel. You don't need it. Close it and use the **Search** box at the top of the console.

## 1. Put the code on GitHub

The repository is already public at https://github.com/Obiwumma/csc423-tcp-chat. The server downloads the code from there, so it must stay **Public**. `.gitignore` keeps `node_modules`, `.env` files and `.pem` key files out of Git.

For a fresh copy of the project:
```bash
git add .
git commit -m "CSC 423 TCP multi-user chat"
git push
```

## 2. Launch the instance (EC2)

1. In the top-right of the console, pick the region. We used **Europe (Stockholm) eu-north-1**. Europe (London) or Europe (Ireland) work too. Some regions, such as Cape Town, are turned off by default on new accounts.
2. Search **EC2** → **Launch instance**.

| Setting | Value |
|---|---|
| Name | `chat-server` |
| Image (AMI) | **Ubuntu Server 24.04 LTS** (marked "Free tier eligible") |
| Instance type | **t3.micro** (free-tier eligible on new accounts) |
| Key pair | **Create new key pair** → name `chat-key`, type RSA, format `.pem`. It downloads to your PC. **Keep it safe and never commit it to Git.** |
| Network settings | **Edit** → **Create security group**, name `chat-sg` (rules in section 3) |
| Storage | Default 8 GiB gp3 |

3. Click **Launch instance** → **View all instances**. Wait for **Instance state: Running** and **Status check: 3/3 checks passed**. Then copy the **Public IPv4 address**.

## 3. Firewall: security group `chat-sg`

Inbound rules (EC2 → Instances → select `chat-server` → **Security** tab → click the `sg-...` link → **Edit inbound rules**):

| Type | Protocol | Port | Source | Why |
|---|---|---|---|---|
| SSH | TCP | 22 | see note below | Administration |
| Custom TCP | TCP | 5000 | Anywhere-IPv4 `0.0.0.0/0` | Raw TCP chat |
| Custom TCP | TCP | 8080 | Anywhere-IPv4 `0.0.0.0/0` | Browser page + WebSocket |

Everything else is denied by default, including UDP. Security groups are **stateful**: a reply to an allowed inbound connection is allowed out automatically.

**About the SSH source (what happened to us):**
- We first set it to **My IP**. The next day our ISP gave us a different public IP, and SSH timed out, because the rule only allowed the old address.
- We changed the source to **Anywhere-IPv4**. Logging in still requires the `chat-key.pem` private key, and Ubuntu on EC2 has password login disabled.
- **Tighter option (recommended):** set the SSH source to the prefix list **`com.amazonaws.eu-north-1.ec2-instance-connect`**. Choose "Custom", then type `com.amazonaws` and pick it from the list. EC2 Instance Connect (section 4) keeps working, and port 22 is closed to the rest of the Internet.

## 4. Open a terminal on the instance

**Option A: EC2 Instance Connect (what we use; works from any network).** EC2 → Instances → select `chat-server` → **Connect** → **EC2 Instance Connect** tab → username `ubuntu` → **Connect**. A Linux terminal opens in a new browser tab. This is still SSH, but it starts from inside AWS. It works even when your own network blocks outgoing port 22, as campus and hostel Wi-Fi often does.

**Option B: SSH from Windows PowerShell.**
```powershell
# fix key permissions once (Windows refuses keys that other users can read)
icacls "$HOME\Downloads\chat-key.pem" /inheritance:r
icacls "$HOME\Downloads\chat-key.pem" /grant:r "$($env:USERNAME):(R)"

ssh -i "$HOME\Downloads\chat-key.pem" ubuntu@13.60.236.188
```
The login user on AWS Ubuntu is **`ubuntu`**. Type `yes` the first time.

## 5. Install and start the chat server (on the instance)

```bash
curl -fsSL https://raw.githubusercontent.com/Obiwumma/csc423-tcp-chat/main/deploy/setup-vm.sh -o setup-vm.sh
sudo bash setup-vm.sh https://github.com/Obiwumma/csc423-tcp-chat.git
```
It takes 3–5 minutes. The script ([`deploy/setup-vm.sh`](../deploy/setup-vm.sh)):
1. installs Node.js 22, git, ufw, tcpdump and tshark
2. creates an unprivileged `chat` user
3. clones the repo to `/opt/tcp-chat` and runs `npm ci`
4. copies `.env.example` to `/etc/tcp-chat.env` (configuration lives outside Git)
5. turns on the host firewall `ufw` for ports 22, 5000 and 8080
6. installs and starts the `tcp-chat` systemd service ([`deploy/tcp-chat.service`](../deploy/tcp-chat.service))

When it finishes, it prints the browser link and the terminal command.

Check it's listening:
```bash
sudo systemctl status tcp-chat --no-pager     # active (running)
sudo ss -ltnp | grep node
# LISTEN 0 511 0.0.0.0:5000 ... users:(("node",pid=...))
# LISTEN 0 511 0.0.0.0:8080 ...
```

## 6. Test from your PC and collect evidence

**Are the ports reachable?** In PowerShell:
```powershell
Test-NetConnection 13.60.236.188 -Port 5000    # TcpTestSucceeded : True
Test-NetConnection 13.60.236.188 -Port 8080    # TcpTestSucceeded : True
Test-NetConnection 13.60.236.188 -Port 3000    # False: blocked by the security group
```

**Terminal user**, from the project folder on your PC:
```powershell
npm install
node src/client.js --host 13.60.236.188 --port 5000 --name Pas
```

**Browser users:** open `http://13.60.236.188:8080` on your laptop and on your phone. Use mobile data on the phone, so it really comes over the Internet from a different network.

**Automated tests against the cloud server** (16/16 passed on 2026-11-26):
```powershell
node tests/run-tests.js --host 13.60.236.188 --tcp 5000 --web 8080
node experiments/perf.js rtt --host 13.60.236.188 --port 5000 --count 50
```

**Watch the server log live** (in the EC2 Instance Connect terminal):
```bash
sudo journalctl -u tcp-chat -f        # Ctrl+C to stop watching
```

**Screenshots** (`Win + Shift + S`, saved in `docs/screenshots/` with these names so the report shows them):

| File | What to capture |
|---|---|
| `aws-instance.png` | EC2 Instances page: `chat-server` Running, t3.micro, 13.60.236.188 |
| `aws-security-group.png` | `chat-sg` inbound rules |
| `cloud-three-users.png` | Terminal client + laptop browser + phone chatting at once, including one `/msg` private message |
| `cloud-server-log.png` | `journalctl -f` showing their CONNECT / JOIN lines with remote IP:port |
| `cloud-disconnect.png` | `/quit` then rejoin, and `/crash`; the log shows `reason=closed` (FIN) and `ECONNRESET` (RST) |

**Demo video (recommended):** record about 2 minutes with the Windows **Xbox Game Bar** (`Win + G` → record) or OBS. Show:
- two users chatting
- one leaving and rejoining
- the live server log

## 7. Operate the service

```bash
sudo systemctl status tcp-chat --no-pager   # is it running?
sudo journalctl -u tcp-chat -f              # live log
sudo systemctl restart tcp-chat             # restart
sudo systemctl stop tcp-chat                # shut down (clients get a "shutting down" notice)
sudo systemctl start tcp-chat               # start

# deploy a code update
cd /opt/tcp-chat && sudo -u chat git pull && sudo systemctl restart tcp-chat
```

**Change the listening port live** (for example 5000 → 6000, if asked during the demo):
```bash
sudo sed -i 's/^TCP_PORT=.*/TCP_PORT=6000/' /etc/tcp-chat.env
sudo ufw allow 6000/tcp
sudo systemctl restart tcp-chat
sudo ss -ltnp | grep node                   # now shows 0.0.0.0:6000
```
Then add an inbound rule for **Custom TCP 6000, Anywhere-IPv4** in `chat-sg`, and connect with `node src/client.js --host 13.60.236.188 --port 6000 --name ada`.

Explain it like this: the server binds a new listening socket on 6000. Clients must target that port. Both firewalls (the security group and ufw) must allow it, or the SYN is dropped and the client times out.

**Run the TCP experiments on the instance** (they use loopback and test ports, so the live chat isn't affected):
```bash
cd /opt/tcp-chat && sudo bash experiments/run-experiments.sh
```

**Capture real Internet traffic** (a handshake that crosses the Internet):
```bash
sudo tcpdump -i any -w /tmp/cloud-handshake.pcap tcp port 5000
# connect from your PC with the terminal client, chat a bit, /quit, then Ctrl+C here
```
To get the file onto your PC, use PowerShell SSH:
```powershell
scp -i "$HOME\Downloads\chat-key.pem" ubuntu@13.60.236.188:/tmp/cloud-handshake.pcap .
```
If port 22 is blocked on your network, use EC2 Instance Connect instead (it has no download button). Run `sudo tcpdump -r /tmp/cloud-handshake.pcap -nn | head -20` there and screenshot the text output.

## 8. Shut down and clean up (after grading)

- **Do not stop the instance before grading.** Stopping and starting an EC2 instance gives it a **new public IP**, which breaks the address you submitted. (An Elastic IP would keep it fixed, but it is billed and isn't needed here.)
- **Restart only the app:** `sudo systemctl restart tcp-chat`. **Reboot the instance:** Instance state → Reboot. A reboot keeps the same public IP.
- **Clean up:**
  1. EC2 → Instances → select `chat-server` → **Instance state → Terminate instance**. This deletes the instance and its EBS volume and releases the public IP.
  2. EC2 → **Security Groups** → delete `chat-sg`.
  3. EC2 → **Key Pairs** → delete `chat-key`, and delete `chat-key.pem` from your PC.
  4. Check **Billing → Bills** a day later to confirm nothing is still running.

## 9. Troubleshooting (problems we actually hit)

| Symptom | Cause | Fix |
|---|---|---|
| `ssh: connect to host ... port 22: Connection timed out` | The SSH rule's "My IP" no longer matches your public IP (ISPs change it), **or** your Wi-Fi blocks outgoing port 22 | Use EC2 Instance Connect; set the SSH source as in section 3 |
| EC2 Instance Connect: "Failed to connect to your instance" | The SSH rule doesn't allow AWS's Instance Connect addresses | Add the `com.amazonaws.<region>.ec2-instance-connect` prefix list (or Anywhere-IPv4) to the SSH rule and **Save rules** |
| Browser shows `disconnected (code 1006)` | The WebSocket's TCP connection dropped with no close frame: a server restart, or a proxy or antivirus on your network | Check `journalctl` for a restart; try mobile data; refresh to rejoin. Ours happened once (likely an automatic update restart) and never again. |
| `TcpTestSucceeded : False` on 5000/8080 | Instance stopped, IP changed, or rule missing | Check the instance state and public IP; check `chat-sg` rules |
| Log full of `Malformed JSON` from unknown IPs | Internet scanners probing every public server | Expected and harmless; the server rejects them and keeps running |
| `grep: Usage...` after pasting a long command | The command was pasted twice on one line | Paste once and check the line before pressing Enter |
| "System restart required" at login | Ubuntu installed security updates | Harmless; reboot later if you want (Reboot keeps the IP) |

## 10. Security notes

- **Ports:** only 5000 and 8080 are public for the app, plus 22 for administration (see section 3 for restricting it). The rules are enforced twice: by the security group (cloud firewall) and by `ufw` on the instance. UDP is not opened on the server: voice-call audio (UDP) flows directly between the two browsers. After §12, ports 80 and 443 are also open for HTTPS.
- **No secrets in Git:** the app needs no passwords or keys. Configuration comes from environment variables in `/etc/tcp-chat.env`. The SSH private key stays on your PC. `.gitignore` blocks `.env`, `.pem` and `.key` files.
- **Least privilege:** the server runs as the unprivileged `chat` user (not root), with `NoNewPrivileges` and `ProtectSystem` in the systemd unit.
- **No TLS (a stated limitation):** chat traffic on 5000 and 8080 is **plaintext**, so anyone on the network path could read it. Don't type anything sensitive.
  - Why we left it out: browsers only trust TLS certificates issued for a **domain name**, and this deployment uses a bare IP address.
  - How it could be added: a domain plus a reverse proxy such as Caddy or Nginx with Let's Encrypt, giving HTTPS/WSS on 443. For the raw TCP port, Node's built-in `tls` module could wrap the same socket code.

---

## 11. CI/CD: automatic test and deploy

File: [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml). GitHub runs it for you; see the **Actions** tab of the repository.

| Stage | When | What |
|---|---|---|
| **CI** (test) | every push and pull request | `npm ci`, `npm test`, start the server and check `/health` |
| **CD** (deploy) | push to `main`, only if CI passed | SSH to EC2 → `git reset --hard origin/main` → `npm ci` → `systemctl restart tcp-chat` → check `/health` |

**One-time setup for CD** (CI needs no setup):

1. GitHub → repository → **Settings → Secrets and variables → Actions → New repository secret**. Add:

   | Name | Value |
   |---|---|
   | `EC2_HOST` | `13.60.236.188` |
   | `EC2_USER` | `ubuntu` |
   | `EC2_SSH_KEY` | the whole contents of `chat-key.pem`, including the `-----BEGIN` and `-----END` lines |

2. **Let GitHub reach SSH.** GitHub's servers connect from changing addresses, so the SSH rule in `chat-sg` must allow **Anywhere-IPv4** on port 22. This is safe enough here because login only works with the key, never a password.
3. Nothing else: the `ubuntu` user can already use `sudo` without a password on EC2.
4. Push a commit to `main` and watch **Actions**. The deploy log ends with `{"ok":true,...}` and `Deployed commit: ...`.

Until the three secrets exist, the deploy job prints "Deploy secrets not set" and is skipped, so the pipeline stays green.

**Recommended:** GitHub → Settings → **Branches** → add a rule for `main` → *Require status checks to pass* → choose `test`. Then broken code cannot be merged.

## 12. HTTPS for voice calls

Browsers only give a page the microphone on `https://` or `localhost`. Chat keeps working on `http://13.60.236.188:8080`, but voice calls need HTTPS.

1. In `chat-sg` add inbound rules: **HTTP TCP 80** and **HTTPS TCP 443**, source **Anywhere-IPv4**.
2. On the instance:
   ```bash
   sudo bash /opt/tcp-chat/deploy/enable-https.sh
   ```
   This installs **Caddy**, gets a free Let's Encrypt certificate for `13-60-236-188.sslip.io` (a free name that points to your IP, no sign-up), and forwards HTTPS and WebSocket traffic to the chat server on port 8080.
3. Open **https://13-60-236-188.sslip.io** in two browsers, join, click 📞.

**What travels where during a call:**

```
Browser A ──TCP (wss, port 443)──> Caddy ──> chat server ──> Browser B     call setup only
Browser A <════════════ UDP (RTP audio, peer to peer) ════════════> Browser B    the voice
```

The server opens no UDP port; the audio goes directly between the two browsers. A public STUN server (`stun.l.google.com`) tells each browser its public address. On a few strict networks (some university or company Wi-Fi) a direct UDP path is blocked and the call shows "Call failed". Fixing that needs a TURN relay server (for example `coturn`), which is not set up in this project.

**Capture the UDP audio for the report** (on one of the calling PCs, in Wireshark): filter `udp` while a call runs, then right-click a packet → *Decode As* → RTP, or just filter `rtp || stun`.
