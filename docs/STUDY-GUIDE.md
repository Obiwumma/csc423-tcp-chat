# Study Guide – understand and defend this project

Read this before the demo. It explains what every file does, what happens on the network when you use the app, and answers to the questions you're most likely to get.

---

## 1. The whole system in one story

1. systemd runs `node src/server.js` on the AWS EC2 instance. Node creates two **listening sockets**: `0.0.0.0:5000` and `0.0.0.0:8080`.
2. Ada runs `node src/client.js --host 13.60.236.188 --port 5000 --name ada` on her laptop.
   - Her OS picks a free **ephemeral port** (say 54321) and sends a **SYN** to 13.60.236.188:5000.
   - Her home or campus router **NATs** her private address (like 10.0.1.77) to its public IP.
   - The packet crosses the Internet to AWS. The **security group** `chat-sg` allows port 5000. The **Internet Gateway** NATs the public IP 13.60.236.188 to the instance's private IP 172.31.36.240, and `ufw` allows it.
   - The instance's kernel answers **SYN-ACK**, and Ada's laptop replies **ACK**. The connection is open.
   - Node calls our `net.createServer` callback with a new socket for `(Ada's public IP, her router's port, 172.31.36.240, 5000)`.
3. Ada's client writes `{"type":"join","username":"ada"}\n`. TCP may deliver it in one piece or several. Our `LineFramer` collects bytes until it sees `\n`, then `JSON.parse` gives `room.handleMessage()` an object.
4. `room.js` checks the name, stores it and replies `welcome`. It tells everyone else "ada joined".
5. Tobi opens `http://13.60.236.188:8080` in a browser.
   - That's a TCP connection to port 8080 carrying an HTTP request for the page.
   - The page's JavaScript opens `new WebSocket("ws://13.60.236.188:8080")`: another TCP connection, an HTTP `Upgrade` request, then a `101 Switching Protocols` reply.
   - From then on, WebSocket frames travel on that TCP connection.
6. Ada types "hi". `room.broadcast()` calls `client.send()` for each user. For Ada (TCP) that's `socket.write(json + "\n")`; for Tobi (WebSocket) it's `ws.send(json)`.
7. Ada types `/quit`. Her client sends `leave`, the server replies "Goodbye" and calls `socket.end()` (FIN), and the two sides exchange FIN/ACK. Node fires `close`, and `room.removeClient()` tells Tobi "ada left".

## 2. File by file

| File | What to say about it |
|---|---|
| `src/protocol.js` | "Our application-layer protocol. `LineFramer` turns the TCP byte stream into messages using `\n`. `StringDecoder` stops multi-byte characters from breaking when split. Also holds `encode`/`decode` and the validation rules." |
| `src/server.js` Part 1 | "Raw TCP server using Node's built-in `net` module. One callback per accepted connection. I listen for `data` (bytes arrived), `end` (FIN), `error` (e.g. ECONNRESET = RST), `timeout` and `close` (always last; I clean up there)." |
| `src/server.js` Part 2 | "HTTP server for the page plus a WebSocket server attached to it. WebSocket is on top of TCP; the `ws` library handles the upgrade and the framing." |
| `src/room.js` | "Transport-independent chat logic. Every user is an object with `send()` and `close()`, so TCP and WebSocket users share one room." |
| `src/bot.js` | "Rule-based bot: string matching on `@bot` commands. No AI, no API keys." |
| `src/client.js` | "Terminal client. `net.connect()`, the same `LineFramer`, `readline` for typing. `/crash` sends an RST on purpose for Experiment 3." |
| `public/index.html` | "Browser client using the browser's WebSocket API." |
| `tests/run-tests.js` | "16 automated tests: framing, validation, 3 clients, reconnect, RST, WS↔TCP." |
| `experiments/*` | "Separate tools for the captures and the TCP vs UDP comparison." |
| `deploy/*` | "VM setup script and systemd service, so the server restarts itself." |

## 3. Key terms – say them in one sentence

- **Transport layer:** delivers data **process-to-process** using port numbers. IP alone only gets packets host-to-host.
- **Port:** 16-bit number that identifies a process or service on a host. 5000 = our TCP chat, 8080 = web/WebSocket, 22 = SSH.
- **Socket:** the OS handle for one endpoint of communication. A TCP connection is identified by **(src IP, src port, dst IP, dst port)**.
- **Listening socket vs connected socket:** the listening socket only accepts new connections. Each accepted client gets its own connected socket.
- **Ephemeral port:** a temporary port the client OS picks automatically.
- **Three-way handshake:** SYN → SYN-ACK → ACK. Agrees initial sequence numbers and options (MSS, window scale, SACK).
- **Sequence / acknowledgment numbers:** number every byte; the ACK says "I've received everything up to byte N-1, send N next".
- **Retransmission:** resending unacknowledged data after a timeout (RTO) or 3 duplicate ACKs (fast retransmit).
- **Flow control:** the receiver advertises a window (free buffer space). Window = 0 means "stop sending".
- **Congestion control:** the sender slows down when loss suggests the network is overloaded.
- **FIN vs RST:** FIN = "I'm done sending", graceful, data delivered. RST = "abort now", unread data discarded.
- **TIME_WAIT:** the side that closes first waits 2×MSL so old delayed packets can't confuse a new connection.
- **Nagle's algorithm:** bundles small writes; we disable it with `setNoDelay(true)` for low chat latency.
- **Keep-alive:** OS probes on an idle connection to detect a peer that vanished.
- **Message framing:** the rule for where one message ends in a byte stream (we use `\n`; the alternative is a length prefix).
- **Head-of-line blocking:** in TCP, one lost segment delays everything after it until it's retransmitted.
- **WebSocket:** a full-duplex protocol that starts as an HTTP Upgrade and then runs over the same TCP connection.
- **NAT:** address translation. AWS maps the public IP 13.60.236.188 to the instance's private IP 172.31.36.240. Your router maps your laptop's private IP to one public IP.
- **Security group:** AWS's **stateful** cloud firewall (allow rules per port and source). Replies to allowed connections are let out automatically.
- **VPC / Internet Gateway:** the instance's private network, and the door between that network and the Internet.
- **EC2 Instance Connect:** SSH started from the AWS console in the browser, so it doesn't depend on your own network allowing port 22.

## 4. Likely questions and good answers

**"Show me where TCP is used in your code."**
`server.js`: `net.createServer(...)` and `tcpServer.listen(TCP_PORT, HOST)`. `client.js`: `net.connect({host, port})`. Node's `net` module is TCP. (UDP would be `dgram`, used only in `experiments/compare.js`.)

**"Why do you need the newline? Isn't TCP reliable?"**
Reliable and ordered, yes, but it's a **byte stream with no boundaries**. Two messages can arrive in one read, or one message can be split across reads. The newline tells us where each message ends. Show the test that sends a join **one byte at a time** (`npm test`, test 4), or demo it live (section 5).

**"What if the message text itself contains a newline?"**
`JSON.stringify` escapes it as the two characters `\` and `n`, so a raw newline byte only ever appears at the end of a message.

**"How does the server handle many clients at once?"**
Node's event loop: one thread, and the OS notifies Node when any socket has data. Each client has its own socket object and its own framer buffer, and the `ChatRoom` keeps a `Map` of clients.

**"How does the server know which client sent a message?"**
Each connection is its own socket (unique 4-tuple). The `data` handler for that socket is a closure that knows its `client` object.

**"What happens if a client's Wi-Fi dies?"**
No FIN or RST is sent. The server finds out when TCP keep-alive probes fail (`setKeepAlive(true, 30000)`), when a write fails after retransmissions run out, or when the 10-minute idle timeout fires. Then `close` runs and the user is removed.

**"What's the difference between `end`, `error` and `close`?"**
- `end`: the peer sent FIN.
- `error`: something failed, e.g. `ECONNRESET` from an RST.
- `close`: always last, whatever happened. That's where cleanup lives, so it runs exactly once.

**"Why WebSocket for the browser? Is that still TCP?"**
Browsers can't open raw TCP sockets for security reasons. WebSocket begins as an HTTP request on a TCP connection, upgrades, then sends frames on that **same TCP connection**. So yes, it's TCP underneath; WebSocket just adds its own framing.

**"Why didn't you use UDP?"**
Chat messages must not be lost or reordered. UDP gives neither guarantee. My experiment: at 10% loss UDP lost 10 of 100 messages, while TCP delivered all 100, at the cost of up to about 200 ms extra delay.

**"Which features could use UDP?"**
Typing indicators, presence, voice/video calls: things where a newer update replaces a lost one, or where a late packet is useless.

**"What does 0.0.0.0 mean?"**
Listen on **all** network interfaces. 127.0.0.1 would accept only connections from the same machine.

**"Why can two clients both use port 5000?"**
The server port is the same, but each connection has a different client IP and/or client port, so the 4-tuples differ.

**"What did the RST capture show?"**
A single `[RST, ACK]` from the client, no FIN exchange. The server log showed `ECONNRESET`, then the user was removed.

**"Why is the third handshake packet's window 65536 when the SYN said 65495?"**
Window scaling. The SYN negotiated a scale factor (×1024 here); after the handshake the window field is multiplied by it. Wireshark shows the calculated value.

**"What is the ACK number in the SYN-ACK?"**
The client's ISN + 1, because a SYN uses one sequence number.

**"Is your chat encrypted?"**
No. Plaintext, as stated in the report. TLS needs a domain-name certificate. With a domain, I'd put Caddy/Nginx in front for HTTPS/WSS on 443, and could use Node's `tls` module for the raw port.

**"Which cloud services did you use and why?"**
- **AWS EC2**, one t3.micro instance running Ubuntu 24.04 in Stockholm (eu-north-1): full control of raw TCP ports, can run `ss` and `tcpdump`, free-tier eligible.
- A **public IPv4 address**, 13.60.236.188 (the entry point).
- The **default VPC** and its **Internet Gateway**.
- **Security group `chat-sg`** allowing only TCP 5000, 8080 and 22.
- **EC2 Instance Connect** for administration.
- I didn't use Elastic Beanstalk or App Runner because they're built for HTTP on 80/443 behind a load balancer, not a raw TCP port.

**"Why did your SSH time out?"**
The SSH rule allowed only "My IP", the address I had when I created it. My ISP gave me a new public IP the next day, so the security group silently dropped my SYN. No RST is sent, which is why it showed as a **timeout** rather than "connection refused". I switched to EC2 Instance Connect and widened the rule. Login still requires my private key. The tighter fix is the `ec2-instance-connect` prefix list.

**"Your log shows two users with the same IP. How?"**
`kick` and `joe` both came from 197.211.61.31, on ports 4209 and 4213. They were behind one NAT router, which shares one public IP and gives each connection a different source port. The server tells them apart by the full 4-tuple, not just the IP.

**"Who are these IPs sending Malformed JSON?"**
Automated Internet scanners. Every public IP gets probed within hours. They connected to port 5000 and sent non-chat data. My decoder rejected every line with an error, logged it, and cleaned up when they reset the connection. The server never crashed. That's my input validation working on real traffic.

**"What was the 1006 disconnect in the browser?"**
1006 means the WebSocket's TCP connection ended without a WebSocket close frame. Something dropped the connection underneath it. It happened once, around the time Ubuntu's automatic updates restarted the service, and never again. I couldn't reproduce it, so I state the cause as **unconfirmed**.

**"Why did two tests fail against the cloud but not locally?"**
They waited a fixed 200–300 ms for replies, but the round trip to Stockholm is about 270 ms. TCP guarantees the replies arrive, not how fast. I changed them to wait until the replies arrive (up to 3 s), and the cloud run passed 16/16.

**"What happens if you stop the instance?"**
It gets a new public IP when started again, so the submitted address would break. That's why I only restart the service, or reboot (a reboot keeps the IP). After grading I'll terminate it.

## 5. Live tasks you may be asked to do

**Change the listening port (e.g. to 6000).** Locally:
```powershell
$env:TCP_PORT=6000; npm start
node src/client.js --port 6000 --name ada
```
On the EC2 instance (in the EC2 Instance Connect terminal), follow DEPLOYMENT.md §7: edit `/etc/tcp-chat.env`, run `sudo ufw allow 6000/tcp`, add a Custom TCP 6000 rule to `chat-sg`, then `sudo systemctl restart tcp-chat`. Explain: the server binds the new port; clients must connect to it; both firewalls must allow it.

**Diagnose a failed connection.** Work up the layers:
1. Is the server running? `systemctl status tcp-chat`
2. Is it listening on the right port and interface? `sudo ss -ltnp | grep node`. `0.0.0.0:5000` is good; `127.0.0.1:5000` means only local connections work.
3. Is the port open in **ufw**? `sudo ufw status`
4. Is it open in the **security group** `chat-sg`? EC2 console → instance → Security tab → Inbound rules.
5. Is it reachable from your PC? `Test-NetConnection 13.60.236.188 -Port 5000`
6. Right IP and port in the client command?

Reading the error:

| Error | Meaning |
|---|---|
| `ECONNREFUSED` | The host was reached but **nothing is listening** on that port. The kernel replied with RST. |
| `ETIMEDOUT` | No reply at all. A **firewall is dropping** the SYN, or the IP is wrong. |
| `ENOTFOUND` | DNS name problem |
| `EADDRINUSE` on server start | Another process already uses that port. Find it with `ss -ltnp`. |

**Demonstrate framing live.** Connect with a raw tool and send two messages in one write:
```bash
# run on the VM (Ubuntu's nc); use 127.0.0.1 there, or the public IP from another Linux machine
printf '{"type":"join","username":"raw1"}\n{"type":"chat","text":"two messages, one write"}\n' | nc -q 1 <IP> 5000
```
Both are processed. Then send half a message, wait, and send the rest:
```bash
(printf '{"type":"join","user'; sleep 2; printf 'name":"raw2"}\n'; sleep 1) | nc -q 1 <IP> 5000
```
The welcome only arrives after the newline. Or point to tests 1–5 in `npm test`.

**Explain a packet capture.** Open `captures/exp1-handshake.pcap` in Wireshark. Click the SYN, expand "Transmission Control Protocol" and point to:
- source/destination ports
- sequence number (raw and relative)
- the flags
- options: MSS, SACK, window scale

Then the SYN-ACK (ack = client ISN + 1) and the ACK. Then a data packet: `[PSH, ACK]`, `Len=41`, the JSON visible in the bytes pane.

## 6. Numbers worth remembering

- **Tests:** 16/16 passing locally **and** against the AWS server.
- **Deployment:** AWS EC2 t3.micro, eu-north-1 (Stockholm), public 13.60.236.188, private 172.31.36.240, ports 5000 / 8080.
- **Internet RTT to AWS:** min 195 ms, average 267 ms (about 1 000 times the loopback value).
- **Experiment 2:** 20% loss gave 10 retransmissions and 5 duplicate ACKs, but all 32 messages arrived.
- **RTT:** 0.31 ms average on loopback; with 5% loss, p95 about 224 ms (the 200 ms minimum RTO).
- **Flow control:** 108 ZeroWindow packets while the receiver paused for 3 s.
- **Comparison at 10% loss:** TCP 100/100 (average 47 ms); UDP 90/100 (0.13 ms).
