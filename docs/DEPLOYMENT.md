# Cloud Deployment Guide

This guide is written for **Microsoft Azure**. If you use **AWS**, see the notes in section 9; the idea is identical.

**What we deploy:** one small Linux virtual machine (VM) with a public IP address. A cloud firewall lets in only TCP 5000 (raw TCP chat), TCP 8080 (browser + WebSocket) and TCP 22 (SSH, from your own IP only). The chat server runs as a `systemd` service, so it restarts itself if it crashes or the VM reboots.

**Why a plain VM** rather than a managed service such as App Service or Container Apps:
- Managed web platforms usually only accept HTTP/HTTPS on ports 80/443. They can't expose a **raw TCP port** like 5000, and showing a raw TCP socket is the core of this assignment.
- On a VM every transport-layer detail stays visible and explainable: the public IP, the open ports, the listening sockets (`ss -ltnp`) and packet captures (`tcpdump`).
- A B1s VM is small and covered by free-tier amounts.

---

## 0. Before you start: cost safety

1. Create the account:
   - **Azure for Students** (school email, no card), or
   - a normal **Azure free account** (needs a card that accepts international payments, for identity verification).
2. In the portal, search **Cost Management → Budgets → Add**. Create a monthly budget of **$5** with an email alert at 50% and 100%.
3. Expected cost: the Standard_B1s VM is covered by the free-tier hours (750 hours a month for 12 months on new accounts). A small charge may still apply for the public IPv4 address and disk, roughly **under $5 for the few days this project needs**. Check the Azure pricing page for your region before you create anything.
4. When grading is finished, **delete the resource group** (section 8). That stops all charges.

## 1. Put the code on GitHub

From the project folder on your PC (PowerShell or Git Bash):
```bash
git init
git add .
git commit -m "CSC 423 TCP multi-user chat"
git branch -M main
git remote add origin https://github.com/<your-username>/csc423-tcp-chat.git
git push -u origin main
```
Make the repository **Public**, so the VM can clone it without a password and your lecturer can see it. `.gitignore` already keeps `node_modules`, `.env` files and key files out of Git.

## 2. Create the VM (Azure Portal)

Go to https://portal.azure.com → **Virtual machines → Create → Azure virtual machine**.

| Setting | Value |
|---|---|
| Resource group | **Create new** → `csc423-chat-rg` |
| Virtual machine name | `chat-vm` |
| Region | One close to Nigeria, e.g. **South Africa North**. If B1s isn't offered there, try **West Europe** or **UK South**. |
| Image | **Ubuntu Server 24.04 LTS – x64 Gen2** |
| Size | **Standard_B1s** (1 vCPU, 1 GiB RAM). Pick one marked "free services eligible" if shown. |
| Authentication type | **SSH public key** |
| Username | `azureuser` |
| SSH public key source | Generate new key pair, key pair name `chat-vm_key` |
| Public inbound ports | Allow selected ports → **SSH (22)** |
| Disks → OS disk type | **Standard SSD** |
| Networking | Keep the defaults (new virtual network, subnet, **public IP**, NIC network security group: Basic) |

Click **Review + create → Create → Download private key and create resource**. Keep the `.pem` file safe and **never commit it to Git**. When deployment finishes, open the VM and copy its **Public IP address**.

## 3. Open only the required ports (Network Security Group)

VM → **Networking → Network settings → Create port rule → Inbound port rule**:

| Name | Source | Destination port | Protocol | Action | Priority |
|---|---|---|---|---|---|
| `Allow-Chat-TCP-5000` | Any | 5000 | TCP | Allow | 310 |
| `Allow-Chat-Web-8080` | Any | 8080 | TCP | Allow | 320 |

Then click the existing **SSH (22)** rule and change **Source** to **My IP address**. Only your current IP can then log in. Every other inbound port stays blocked by Azure's default deny rule. UDP is not opened.

> If your internet IP changes (for example when you switch networks or your mobile data reconnects), update this rule before you SSH again.

## 4. Connect to the VM from Windows 10

Windows 10 already includes an SSH client. In **PowerShell**:
```powershell
# fix key permissions once (Windows refuses keys that other users can read)
icacls "$HOME\Downloads\chat-vm_key.pem" /inheritance:r
icacls "$HOME\Downloads\chat-vm_key.pem" /grant:r "$($env:USERNAME):(R)"

ssh -i "$HOME\Downloads\chat-vm_key.pem" azureuser@<PUBLIC_IP>
```
Type `yes` the first time. You're now on the VM's Linux shell.

## 5. Install and start the chat server (on the VM)

```bash
curl -fsSL https://raw.githubusercontent.com/<your-username>/csc423-tcp-chat/main/deploy/setup-vm.sh -o setup-vm.sh
sudo bash setup-vm.sh https://github.com/<your-username>/csc423-tcp-chat.git
```
The script:
1. installs Node.js 22, git, ufw, tcpdump and tshark
2. creates an unprivileged `chat` user
3. clones the repo to `/opt/tcp-chat` and runs `npm ci`
4. copies `.env.example` to `/etc/tcp-chat.env` (configuration lives outside Git)
5. turns on the host firewall `ufw` for ports 22, 5000 and 8080
6. installs and starts the `tcp-chat` systemd service

Check it's listening:
```bash
sudo ss -ltnp | grep node
# LISTEN 0 511 0.0.0.0:5000 ... users:(("node",pid=...))
# LISTEN 0 511 0.0.0.0:8080 ...
```

## 6. Test from your PC and collect evidence

**Is the port reachable?** In PowerShell:
```powershell
Test-NetConnection <PUBLIC_IP> -Port 5000
Test-NetConnection <PUBLIC_IP> -Port 8080
# TcpTestSucceeded : True
```

**Terminal user**, from the project folder on your PC:
```powershell
npm install
node src/client.js --host <PUBLIC_IP> --port 5000 --name ada
```

**Browser users:** open `http://<PUBLIC_IP>:8080` on your laptop and on your phone (use mobile data, so it really comes over the Internet).

**Automated test against the cloud server:**
```powershell
node tests/run-tests.js --host <PUBLIC_IP> --tcp 5000 --web 8080
```

**Screenshots to take** (save them in `docs/screenshots/`):
1. Azure portal: VM overview showing the public IP, size B1s and status "Running"
2. Azure portal: the NSG inbound rules (5000, 8080, and 22 from your IP)
3. Two or three users chatting at the same time (terminal + browser + phone), with group and private messages
4. The server log on the VM showing those connections: `sudo journalctl -u tcp-chat -n 50 --no-pager`
5. `Test-NetConnection` succeeding
6. A user disconnecting and reconnecting while the others stay connected

**Demo video (optional but recommended):** record about 2 minutes with the Windows **Xbox Game Bar** (`Win + G` → record) or OBS. Show two users chatting, one leaving, rejoining, and the server log.

## 7. Operate the service

```bash
sudo systemctl status tcp-chat        # is it running?
sudo journalctl -u tcp-chat -f        # live log (Ctrl+C to stop watching)
sudo systemctl restart tcp-chat       # restart
sudo systemctl stop tcp-chat          # shut down (clients get a "shutting down" notice)
sudo systemctl start tcp-chat         # start

# deploy a code update
cd /opt/tcp-chat && sudo -u chat git pull && sudo systemctl restart tcp-chat

# change the listening port live (e.g. 5000 -> 6000)
sudo sed -i 's/^TCP_PORT=.*/TCP_PORT=6000/' /etc/tcp-chat.env
sudo ufw allow 6000/tcp
sudo systemctl restart tcp-chat
# ...and add an NSG inbound rule for 6000 in the portal, then: node src/client.js --host <IP> --port 6000
```

**Run the TCP experiments on the VM** (they use loopback and test ports, so the live chat isn't affected):
```bash
cd /opt/tcp-chat && sudo bash experiments/run-experiments.sh
```
Then download the captures to your PC from PowerShell:
```powershell
scp -i "$HOME\Downloads\chat-vm_key.pem" -r azureuser@<PUBLIC_IP>:/opt/tcp-chat/captures .\captures-vm
```

**Capture real Internet traffic for the report** (a handshake that crosses the Internet):
```bash
sudo tcpdump -i eth0 -w /tmp/cloud-handshake.pcap tcp port 5000
# connect from your PC with the terminal client, chat a bit, /quit, then Ctrl+C here
```

## 8. Clean up (stop all charges)

Portal → **Resource groups → csc423-chat-rg → Delete resource group**, then type the name to confirm. This deletes the VM, disk, public IP, network and NSG together. Do it **after** your work has been graded.

## 9. Using AWS instead

| Azure | AWS equivalent |
|---|---|
| Resource group | (none needed; use tags) |
| VM Standard_B1s | **EC2** instance **t3.micro** or t2.micro (free-tier eligible), **Ubuntu Server 24.04 LTS** |
| Network Security Group | **Security group**: inbound TCP 5000 and 8080 from `0.0.0.0/0`, TCP 22 from **My IP** |
| SSH key pair | EC2 **key pair** (.pem), login user `ubuntu` |
| Public IP | Auto-assigned public IPv4 (optionally an Elastic IP so it doesn't change) |
| Budget alert | **Billing → Budgets** |
| Delete resource group | **Terminate** the instance, then release any Elastic IP and delete the volume if it remains |

Steps: EC2 → **Launch instance** → choose the settings above → Launch. Then:
```powershell
ssh -i key.pem ubuntu@<PUBLIC_IP>
```
Then run the same `setup-vm.sh` command from section 5.

## 10. Security notes

- **Ports:** only 5000 and 8080 are public. SSH is restricted to one IP address. The rules are enforced twice, by the NSG (cloud firewall) and by `ufw` on the VM.
- **No secrets in Git:** the app uses environment variables (`/etc/tcp-chat.env`). The SSH private key stays on your PC. `.gitignore` blocks `.env`, `.pem` and `.key` files.
- **Least privilege:** the server runs as the unprivileged `chat` user, not as root.
- **No TLS (a stated limitation):** chat traffic on 5000 and 8080 is **plaintext**, so anyone on the network path could read it. Don't type anything sensitive.
  - Why we left it out: TLS needs a certificate, and browsers only trust certificates issued for a **domain name**, which this project doesn't have.
  - How it could be added: a domain plus a reverse proxy such as Caddy or Nginx, giving HTTPS/WSS on 443. For the raw TCP port, Node's built-in `tls` module could wrap the same socket code.
