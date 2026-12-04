# CSC 423 – Multi-User Real-Time Chat over TCP

[![CI/CD](https://github.com/Obiwumma/csc423-tcp-chat/actions/workflows/ci-cd.yml/badge.svg)](https://github.com/Obiwumma/csc423-tcp-chat/actions/workflows/ci-cd.yml)

A multi-user chat application that demonstrates the TCP/IP transport layer. One Node.js server listens on two TCP ports:

| Port | Protocol | Used by | Who frames messages? |
|---|---|---|---|
| **5000** | Raw TCP socket, newline-delimited JSON | Terminal client (`src/client.js`) | **Our code** (`LineFramer` in `src/protocol.js`) |
| **8080** | HTTP + WebSocket (which runs over TCP) | Browser page (`public/index.html`) | The WebSocket protocol |

Terminal users and browser users share **one chat room**. The app has group chat, private messages, join/leave notices and an online list, plus a small `@bot` that answers commands.

Browser users can also make **one-to-one voice calls**. So the app now uses **both TCP and UDP**:

| What | Protocol | Why |
|---|---|---|
| Chat messages, call setup ("signaling") | **TCP** (raw socket or WebSocket) | Every message must arrive, in order |
| Voice audio | **UDP** (WebRTC, browser to browser) | Low delay matters more than resending a lost packet |

The voice audio does **not** pass through the server: the server only forwards the few setup messages, then the two browsers send audio straight to each other.

![Application architecture](docs/app-architecture.png)

---

## 1. Requirements

- **Node.js 18 or newer** (22 LTS recommended), from https://nodejs.org
- Windows, macOS or Linux
- For the experiments: Linux (or the cloud VM) with `tcpdump`, `tshark` and `iptables`, plus **Wireshark** on your PC to view the captures

## 2. Install

```bash
git clone https://github.com/Obiwumma/csc423-tcp-chat.git
cd csc423-tcp-chat
npm install
```

## 3. Run locally

**Start the server** (terminal 1):
```bash
npm start
```
You should see:
```
[INFO] TCP chat server listening on 0.0.0.0:5000
[INFO] HTTP/WebSocket server listening on 0.0.0.0:8080
```

**Connect terminal users** (terminal 2, terminal 3, ...):
```bash
node src/client.js --host 127.0.0.1 --port 5000 --name ada
node src/client.js --host 127.0.0.1 --port 5000 --name tobi
```

**Connect browser users:** open http://localhost:8080 in two browser tabs.

### Client commands

| Type this | Effect |
|---|---|
| `hello everyone` | Group message to every user |
| `/msg tobi hi` | Private (one-to-one) message |
| `/users` | List online users |
| `/ping` | Measure round-trip time to the server |
| `/quit` | Leave politely (TCP **FIN**) |
| `/crash` | Terminal client only: abrupt disconnect (TCP **RST**), for Experiment 3 |
| `@bot help` | Chatbot commands: `time`, `users`, `echo`, `tcp` |
| `/call tobi` or click 📞 | Browser only: start a voice call |

### Voice calls

1. Open http://localhost:8080 in two browser windows (or two computers) and join with two names.
2. Click the 📞 next to a name (or type `/call name`). Allow the microphone.
3. The other person sees **"ada is calling you"** with **Accept** / **Reject**.
4. During the call: **Mute** and **Hang up**, plus a timer.

Rules:
- Calls work between **browser** users only. The terminal client cannot play audio, so calling a terminal user gives an error.
- Browsers only allow the microphone on **`localhost`** or **`https://`**. On the cloud server, first run `deploy/enable-https.sh` (see [DEPLOYMENT.md §12](docs/DEPLOYMENT.md#12-https-for-voice-calls)).
- If someone is already in a call, the caller is told they are busy.

![Voice call](docs/screenshots/voice-call.png)

### Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `HOST` | `0.0.0.0` | Interface to listen on (`0.0.0.0` = all) |
| `TCP_PORT` | `5000` | Raw TCP chat port |
| `WEB_PORT` | `8080` | Browser page + WebSocket port |
| `IDLE_TIMEOUT_MS` | `600000` | Close TCP clients that are silent this long |
| `LOG_FILE` | (none) | Also write the log to this file |

To change the listening port (for example, if asked during the demo):
```bash
# Linux / macOS
TCP_PORT=6000 npm start
# Windows PowerShell
$env:TCP_PORT=6000; npm start
```
Then connect with `--port 6000`. The repository contains no secrets. See `.env.example`.

## 4. Message protocol

Every message is **one JSON object followed by `\n`** (newline-delimited JSON). TCP is a byte stream with no message boundaries, so the newline marks where each message ends. Over WebSocket the same JSON objects are sent, but without the `\n`, because WebSocket frames already mark the boundaries.

**Client → server**

| type | fields | example |
|---|---|---|
| `join` | `username` (2–16 chars, letters/digits/_) | `{"type":"join","username":"ada"}` |
| `chat` | `text` (1–500 chars) | `{"type":"chat","text":"hello"}` |
| `dm` | `to`, `text` | `{"type":"dm","to":"tobi","text":"hi"}` |
| `list` | – | `{"type":"list"}` |
| `ping` | `t` (client timestamp) | `{"type":"ping","t":1731772800000}` |
| `leave` | – | `{"type":"leave"}` |
| `call` | `to`, `action`, `data` | `{"type":"call","to":"tobi","action":"offer","data":{...}}` |

`call` actions: `offer` (start a call), `answer` (accept), `ice` (a network address where audio can be received), `reject`, `busy`, `end`. The server checks the target and forwards the message unchanged; `data` holds the WebRTC details.

**Server → client**

| type | fields |
|---|---|
| `welcome` | `username`, `users`, `text` |
| `chat` | `from`, `text`, `ts` |
| `dm` | `from`, `to`, `text`, `ts` |
| `system` | `event` (`join`/`leave`/`bye`/`shutdown`), `username`, `text`, `ts` |
| `users` | `users` (array) |
| `pong` | `t`, `serverTime` |
| `call` | `from`, `action`, `data` |
| `error` | `message` |

**Rules:** the client must `join` before anything except `ping`. Malformed JSON, unknown types, invalid usernames or text get an `error` reply and the connection stays open. A line over 8 KB without a newline closes only that connection.

## 5. Tests

```bash
npm test
```
This runs 20 automated tests against a fresh local server:
- framing (one message split byte-by-byte, three messages combined in one write, a UTF-8 character split between reads)
- malformed input and validation
- three simultaneous clients
- private messages
- reconnect while others stay connected
- abrupt RST disconnect
- WebSocket and TCP users chatting together
- voice call signaling (forwarded only to the called user; terminal users and bad actions refused)
- the bot and the HTTP page

The same tests run automatically on GitHub for every push (see §7, CI/CD).

To test the deployed server from your PC:
```bash
node tests/run-tests.js --host 13.60.236.188 --tcp 5000 --web 8080
```
Output: [`docs/test-output-local.txt`](docs/test-output-local.txt) (local) and [`docs/test-output-cloud.txt`](docs/test-output-cloud.txt) (AWS, 16/16). Full test log: [`docs/TEST-LOG.md`](docs/TEST-LOG.md).

## 6. TCP experiments and TCP/UDP comparison

On a Linux machine (for example the cloud VM), from the project folder:
```bash
sudo bash experiments/run-experiments.sh
```
This creates `captures/` containing `.pcap` files and results for:
1. Handshake
2. Packet loss and retransmission
3. FIN vs RST
4. RTT, throughput and flow control
5. The 100-message TCP vs UDP comparison

Open the `.pcap` files with Wireshark. The individual tools (`experiments/compare.js`, `perf.js`, `scripted-client.js`) can also be run by hand; usage is at the top of each file.

## 7. Deploy to the cloud

**Deployed on AWS EC2** (t3.micro, Ubuntu 24.04, region eu-north-1 Stockholm):

| | |
|---|---|
| Browser | **http://13.60.236.188:8080** |
| Terminal | `node src/client.js --host 13.60.236.188 --port 5000 --name yourname` |
| Health check | http://13.60.236.188:8080/health |

The connection is plain HTTP and raw TCP, with no TLS. See the report §8.4.

Full step-by-step guide: **[`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)**. Short version, on a fresh Ubuntu EC2 instance whose security group allows TCP 22, 5000 and 8080:
```bash
curl -fsSL https://raw.githubusercontent.com/Obiwumma/csc423-tcp-chat/main/deploy/setup-vm.sh -o setup-vm.sh
sudo bash setup-vm.sh https://github.com/Obiwumma/csc423-tcp-chat.git
```

![Cloud architecture](docs/cloud-architecture.png)

### CI/CD (GitHub Actions)

The pipeline is in [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml):

1. **CI, on every push and pull request:** install, `npm test`, start the server and check `/health`.
2. **CD, on a push to `main` only, if CI passed:** SSH to the EC2 server, pull the new code, restart the `tcp-chat` service, check `/health`.

CD needs three repository secrets (`EC2_HOST`, `EC2_USER`, `EC2_SSH_KEY`). Until they are added, the deploy step is skipped. Setup: [DEPLOYMENT.md §11](docs/DEPLOYMENT.md#11-cicd-automatic-test-and-deploy).

## 8. Project structure

```
src/
  server.js        TCP listener (5000) + HTTP/WebSocket listener (8080), connection lifecycle
  room.js          chat room logic: users, validation, broadcast, private messages, call signaling
  protocol.js      message framing (LineFramer), encode/decode, validation rules
  bot.js           @bot command handler
  logger.js        timestamped logs
  client.js        terminal client (raw TCP)
public/index.html  browser client (WebSocket chat + WebRTC voice calls)
tests/run-tests.js automated tests
experiments/       packet-capture experiments, TCP/UDP comparison, performance tools
deploy/            VM setup script, systemd service, HTTPS setup (enable-https.sh)
.github/workflows/ CI/CD pipeline
docs/              report, deployment guide, diagrams, test log, study guide
captures/          packet captures and raw experiment results
```

## 9. Documents

- [Technical report](docs/REPORT.md)
- [Deployment guide](docs/DEPLOYMENT.md)
- [Test log](docs/TEST-LOG.md)
- [Study guide / defence Q&A](docs/STUDY-GUIDE.md)
