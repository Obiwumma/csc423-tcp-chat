# Design, Implementation and Cloud Deployment of a Multi-User TCP Chat Application

**Course:** CSC 423 – Data Communication and Networking
**Department of Computer Science, Veritas University Abuja**
**Name:** ______________________  **Matric No.:** ______________________
**Repository:** https://github.com/Obiwumma/csc423-tcp-chat
**Deployed server (AWS EC2, eu-north-1 Stockholm):** `http://13.60.236.188:8080` (browser) · `13.60.236.188:5000` (raw TCP)

---

## 1. Introduction and objectives

This project is a real-time chat application in which several users connect to one server at the same time and exchange group and private messages. It was built to show how the **transport layer** of the TCP/IP suite works in practice. In particular it shows how IP addresses, port numbers, sockets and TCP connections give reliable **process-to-process** communication, and why the application still has to define its own message boundaries on top of TCP.

**Objectives:**
1. Implement client–server communication using TCP sockets.
2. Demonstrate IP addresses, ports, connections and application-level message framing.
3. Manage many concurrent users and the full connection life cycle: connect, join, disconnect, crash.
4. Compare TCP and UDP through analysis and measurement.
5. Deploy the server on a public cloud and validate it with users on the Internet.

## 2. System requirements

**Functional:**
- Multi-client server
- TCP client
- Unique usernames
- Real-time group chat **and** one-to-one private messages
- Join/leave notifications and an online-user list
- Graceful handling of normal disconnects, abrupt termination and malformed input
- A documented JSON message format
- A simple chatbot (`@bot`)

**Non-functional:**
- Low latency for small messages
- The server must never crash because of client input
- Connection and error logging
- No secrets in the repository
- Only the required ports exposed in the cloud

**Technology:**
- Node.js 22 (JavaScript): built-in `net` (TCP), `dgram` (UDP), `http`
- The `ws` library (WebSocket)
- Ubuntu 24.04 on an Amazon Web Services (AWS) EC2 t3.micro instance
- Wireshark, tcpdump and tshark for analysis

## 3. System architecture

![Application architecture](app-architecture.png)

*Figure 1 – Application architecture.*

One server process listens on **two TCP ports** and connects both to a single `ChatRoom` object.

| Component | File | Responsibility |
|---|---|---|
| TCP listener | `src/server.js` | `net.createServer()` on port **5000**. Accepts raw TCP connections, frames the byte stream into messages, handles `data`, `end` (FIN), `error` (RST) and `close`. |
| HTTP/WebSocket listener | `src/server.js` | `http` + `ws` on port **8080**. Serves the web page, accepts WebSocket upgrades. |
| Chat room | `src/room.js` | User list, validation, broadcast, private messages, join/leave events. It doesn't care which transport a user arrived on. |
| Protocol | `src/protocol.js` | `LineFramer` (framing), `encode`/`decode`, validation rules |
| Bot | `src/bot.js` | Replies to messages starting with `@bot` |
| Terminal client | `src/client.js` | `net.connect()` to port 5000; interactive commands |
| Browser client | `public/index.html` | `new WebSocket("ws://host:8080")` |

**Concurrency model.** Node.js runs on a single thread with an **event loop**. The operating system tells Node when a socket has a new connection, new data or has closed, and Node runs the matching callback. One process can therefore serve many clients without creating a thread for each one. Each accepted connection is its own socket object with its own framing buffer.

## 4. Implementation and message protocol

### 4.1 Connection establishment

```js
const tcpServer = net.createServer((socket) => { ... });  // called once per accepted connection
tcpServer.listen(5000, '0.0.0.0');
```

1. `listen()` creates a **listening socket** bound to port 5000 on every interface (`0.0.0.0`).
2. When a client calls `net.connect({host, port: 5000})`, its operating system picks a temporary **ephemeral port** (for example 45810) and sends a **SYN**. The server's kernel answers **SYN-ACK**, and the client replies **ACK**.
3. Only after this **three-way handshake** does Node run the callback, with a new **connected socket** for that client.

The listening socket keeps waiting for more clients. Each connection is identified by the four values (client IP, client port, server IP, server port), so many clients can share server port 5000.

### 4.2 Socket options used

| Option | Why |
|---|---|
| `setNoDelay(true)` | Turns off **Nagle's algorithm**. Small chat messages are sent at once instead of being held back to merge with later data. |
| `setKeepAlive(true, 30000)` | After 30 s of silence the OS sends **keep-alive probes**. If the peer has vanished (power loss, network gone) the probes fail and the socket errors, so dead users are removed. |
| `setTimeout(10 min)` | Application-level idle timeout as a second safety net |

### 4.3 Message framing

TCP delivers an **ordered stream of bytes** and keeps no message boundaries. Two `write()` calls on the client can arrive in one `data` event on the server, and one `write()` can arrive split over several events. The protocol therefore uses **newline-delimited JSON**: every message is one JSON object followed by `\n`. `JSON.stringify` never produces a raw newline (a newline inside a string is escaped as `\n`), so the newline can safely mark the end of a message.

```js
class LineFramer {
  push(chunk) {
    this.buffer += this.decoder.write(chunk);   // StringDecoder: safe for split UTF-8 characters
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop();                  // incomplete tail waits for more bytes
    if (Buffer.byteLength(this.buffer) > 8192) throw new Error('LINE_TOO_LONG');
    return lines;
  }
}
```

- **Split message:** the first part stays in `buffer` until the bytes containing `\n` arrive.
- **Combined messages:** `split('\n')` returns several complete lines, which are handled in order.
- **Split multi-byte character:** an emoji is 4 bytes in UTF-8. `StringDecoder` holds back an incomplete character until the rest arrives.
- **Protection:** if 8 KB arrive without a newline, that client is sent an error and disconnected, so one client can't fill the server's memory.

Tests 1–5 (Section 7) prove each case, including a real TCP test that sends a message **one byte per write**.

On port 8080 framing is handled by the **WebSocket protocol**. Each WebSocket frame header carries the payload length, so the same JSON objects are sent without a trailing `\n`.

### 4.4 Message format

| Direction | type | Fields | Example |
|---|---|---|---|
| C→S | `join` | `username` | `{"type":"join","username":"ada"}` |
| C→S | `chat` | `text` | `{"type":"chat","text":"hello"}` |
| C→S | `dm` | `to`, `text` | `{"type":"dm","to":"tobi","text":"hi"}` |
| C→S | `list`, `leave` | – | `{"type":"leave"}` |
| C→S | `ping` | `t` | `{"type":"ping","t":1731772800000}` |
| S→C | `welcome` | `username`, `users`, `text` | |
| S→C | `chat` / `dm` | `from`, (`to`), `text`, `ts` | `{"type":"chat","from":"ada","text":"hello","ts":1731772800123}` |
| S→C | `system` | `event`, `username`, `text`, `ts` | `{"type":"system","event":"leave","username":"ada",...}` |
| S→C | `users` | `users` | |
| S→C | `pong` | `t`, `serverTime` | |
| S→C | `error` | `message` | `{"type":"error","message":"Username already taken"}` |

### 4.5 Validation and error handling

- Usernames must match `^[A-Za-z0-9_]{2,16}$`, must not be reserved (`bot`, `server`, `system`, `admin`) and must be unique ignoring case.
- Text must be a non-empty string of at most 500 characters.
- A client must `join` first. Unknown types are rejected.
- Every invalid input gets an `error` reply and **the connection stays open**. Only an oversized line closes a connection.
- The server logs every connect, join, FIN, reset, timeout, error and disconnect with the client's IP:port.

### 4.6 Disconnection handling

| Event (Node) | TCP meaning | Server action |
|---|---|---|
| `end` | Peer sent **FIN** (graceful close, e.g. `/quit`) | Log it, send our own FIN (`socket.end()`) |
| `error` with `ECONNRESET` | Peer sent **RST** (process killed, crashed, `/crash`) | Log the error code |
| `timeout` / keep-alive failure | Peer silent or unreachable | Destroy the socket |
| `close` | Always the last event | **One cleanup path:** remove the user, broadcast "left the chat", update the user list |

The `/crash` command in the terminal client calls `socket.resetAndDestroy()`, which sends an RST. This makes the abrupt case repeatable for Experiment 3.

### 4.7 WebSockets and their relationship with TCP

Browsers can't open raw TCP sockets, so the web client uses a WebSocket, in four steps:

1. The browser opens a normal **TCP connection** to port 8080 (three-way handshake).
2. It sends an HTTP request with `Upgrade: websocket`.
3. The server replies `101 Switching Protocols`.
4. From then on the **same TCP connection** carries WebSocket frames in both directions.

WebSocket is an application-layer protocol **on top of TCP**. TCP still provides reliability, ordering, flow control and congestion control. WebSocket adds message framing (and masking from browser to server). This is why browser users and terminal users can share one room: both are TCP connections, with different framing.

## 5. TCP versus UDP analysis

### Q1. Why is TCP suitable for normal chat messages?

Chat text must arrive **complete, exactly once and in the order it was written**. A lost or reordered message changes the meaning of a conversation ("yes" arriving before the question). TCP provides exactly these properties automatically. Chat messages are small and humans tolerate a few hundred milliseconds of delay, so the cost of TCP (handshake, ACKs, occasional retransmission delay) doesn't matter here. Our tests confirmed it: with 10% packet loss, TCP still delivered 100/100 numbered messages in order (Section 5.9).

### Q2. What transport-layer guarantees does TCP provide?

1. **Connection-oriented communication:** a three-way handshake before data, and a FIN or RST teardown.
2. **Reliable delivery:** every byte has a sequence number. The receiver sends cumulative ACKs, and unacknowledged data is **retransmitted** after a timeout or after three duplicate ACKs.
3. **In-order delivery:** out-of-order segments are buffered and handed to the application in sequence order.
4. **No duplicates:** sequence numbers let the receiver discard duplicate segments.
5. **Error detection:** a checksum covers header and data; corrupted segments are dropped and then retransmitted.
6. **Flow control:** the receiver advertises a **receive window** so a fast sender can't overflow a slow receiver.
7. **Congestion control:** slow start and congestion avoidance reduce the sending rate when the network is overloaded.
8. **Full-duplex byte stream** between two processes, identified by IP:port pairs.

TCP does **not** guarantee message boundaries, a delivery deadline, or delivery at all if the connection fails (see 5.8).

### Q3. Major differences between TCP and UDP

| Feature | TCP | UDP |
|---|---|---|
| Connection | Connection-oriented (handshake, teardown) | Connectionless |
| Reliability | ACKs and retransmission | None: a lost datagram is gone |
| Ordering | Guaranteed | Not guaranteed |
| Duplicates | Removed | Possible |
| Data unit | Byte stream (no boundaries) | Datagram (boundaries preserved) |
| Flow / congestion control | Yes | No |
| Header size | 20–60 bytes | 8 bytes |
| Latency | Handshake first; a loss stalls later data (head-of-line blocking) | No setup; each datagram independent |
| Communication pattern | One-to-one | One-to-one, broadcast, multicast |
| Typical uses | Web (HTTP/1.1, HTTP/2), email, SSH, file transfer, chat | DNS, VoIP, video calls, online games, streaming telemetry |
| In Node.js | `net` module | `dgram` module |

### Q4. Which parts of a chat application could reasonably use UDP?

Data that is **frequent, short-lived and quickly replaced by a newer value**, where a late update is worse than a missing one:
- **Typing indicators** ("Ada is typing..."): if one is lost, the next replaces it a moment later.
- **Presence and heartbeat updates** (online/away).
- **Voice and video calls:** a retransmitted audio packet arrives too late to play, so real-time media uses UDP (usually through RTP, or WebRTC over UDP).
- **Live location sharing** or read cursors.

Messages, private messages, joins and file transfers should stay on TCP. Our application uses TCP for everything. UDP appears only in the separate comparison experiment, as the brief allows.

### Q5. What happens if a UDP message is lost or arrives out of order?

**Nothing at the transport layer.** UDP has no sequence numbers, no ACKs and no retransmission.
- A lost datagram is simply missing. Neither sender nor receiver is told.
- Datagrams that arrive out of order are delivered to the application in the order they arrived.
- A datagram can also arrive twice.

If the application needs reliability or order, it must add its own sequence numbers, ACKs, retransmission and reordering buffer (as QUIC does on top of UDP), or accept the loss (as VoIP does, hiding small gaps).

Our experiment showed this directly: with 10% loss, UDP delivered **90 of 100** messages, and messages 24, 27, 35, 38, 49, 60, 62, 75, 86 and 99 were never recovered (Section 5.9).

### Q6. How do sockets and port numbers enable communication between client and server processes?

An **IP address** identifies a host (network interface). A **port number** (16 bits, 0–65535) identifies a **process or service on that host**. Together they give process-to-process delivery, which is the transport layer's job. A **socket** is the operating-system object (and programming interface) for one end of a communication.

- The server creates a **listening socket** bound to a well-known port (`0.0.0.0:5000`).
- Each client's OS picks an **ephemeral port** (Linux uses 32768–60999; Windows uses 49152–65535 by default), and the connection becomes the 4-tuple **(client IP, client port, server IP, server port)**. For example, from the deployed server's log: `(197.211.61.31, 4209, 13.60.236.188, 8080)`.
- When a segment arrives, the kernel uses that 4-tuple to **demultiplex** it to the right connected socket, and so to the right process and buffer.
- Thousands of clients can therefore use server port 5000 at once. Each connection differs in client IP and/or client port.

In our deployment:
- Port 5000 is the raw TCP chat service and port 8080 the HTTP/WebSocket service, both in the same process.
- AWS translates the public IP 13.60.236.188 to the instance's private IP 172.31.36.240 using NAT at the Internet Gateway.
- The security group `chat-sg` allows only those destination ports.
- Two browser users, `kick` and `joe`, connected from the **same** public IP (197.211.61.31) but from different source ports (4209 and 4213). That is a home or campus NAT router sharing one IP. The server still told them apart, because their 4-tuples differ in the client port.

`ss -ltnp` on the VM shows the two listening sockets. `ss -tnp` shows one established socket per connected client.

### Q7. What happens when a client disconnects while using TCP?

**Graceful disconnect** (`/quit`, Ctrl+C, closing the browser tab):
1. The client sends **FIN**. The server's kernel ACKs it.
2. Node emits `end`. Our code calls `socket.end()`, which sends the server's FIN.
3. The client ACKs it, giving the four-way close FIN → ACK → FIN → ACK. In practice the middle ACK and FIN are often combined, which is what our capture shows.
4. The side that closed first enters **TIME_WAIT** (2×MSL) so that delayed segments of the old connection can't confuse a new one.
5. Node emits `close`. The server removes the user and broadcasts "left the chat".

**Abrupt termination:**
- If the client process is killed or crashes while data is unread, or the program resets the socket, the client's kernel sends **RST**. The server gets `ECONNRESET`, then `close`, and runs the same cleanup.
- If the client **vanishes without sending anything** (power cut, Wi-Fi lost), no packet arrives at all. The server only finds out when a write fails after retransmissions run out, or when **keep-alive probes** or the idle timeout fire. This is why the server enables keep-alive.

Anything the server had written to a dead connection but the client never received is lost. TCP doesn't deliver it later (see 5.8).

### 5.8 Additional questions

**Why does TCP need application-level message framing?** TCP is a **byte-stream** protocol. The sender's `write()` calls are not preserved as units: the kernel may merge them (Nagle, buffering) or split them (MSS, window limits), and the receiver's `read()` returns whatever bytes are available. Without a framing rule, the receiver can't tell where one message ends. We use a newline delimiter. The alternative is a **length prefix** (for example, 4 bytes giving the message length), which suits binary data.

**What TCP cannot guarantee after connection failure:**
- An ACK means only that the **peer's kernel** received the bytes, not that the application read or processed them. If the client crashes after its kernel ACKed a message but before the app displayed it, the message is lost and the server can't tell.
- Data still in the sender's buffer when the connection breaks is discarded.
- TCP doesn't resume or reconnect a broken connection. A new connection starts a new byte stream with new sequence numbers.
- TCP gives no delivery deadline: under heavy loss, retransmission back-off can delay data by seconds before failing.

End-to-end guarantees (message IDs, application ACKs, message history on reconnect) would have to be added by the application. This is listed under limitations.

**How the packet captures support the conclusions:** see Section 6. The SYN/SYN-ACK/ACK capture shows connection setup and the initial sequence numbers. The loss capture shows retransmitted segments and duplicate ACKs, yet every chat message was delivered. The FIN and RST captures show the two teardown types and match the server log. The flow-control capture shows the receive window falling to zero while the receiver was paused.

### 5.9 TCP versus UDP practical comparison

**Tool:** `experiments/compare.js`, a separate program from the chat app.

**Method:**
- 100 numbered messages, one every 10 ms. Each message carries its sequence number and send time.
- Sender and receiver on the same Linux host (loopback), so they share one clock for latency.
- Loss introduced with `iptables -m statistic --mode random --probability 0.10 -j DROP` on the test port only. This is equivalent to `tc qdisc add dev lo root netem loss 10%`.

**Reproduce:**
```bash
node experiments/compare.js local --proto udp --port 6001 --count 100 --label baseline
node experiments/compare.js local --proto tcp --port 6002 --count 100 --label baseline
sudo iptables -A INPUT -i lo -p udp -m multiport --ports 6001 -m statistic --mode random --probability 0.1 -j DROP
sudo iptables -A INPUT -i lo -p tcp -m multiport --ports 6002 -m statistic --mode random --probability 0.1 -j DROP
# repeat the two commands with --label "10% loss", then remove the rules with iptables -D ...
```
The whole sequence is automated in `experiments/run-experiments.sh`. Raw results: `captures/compare-results.jsonl`.

| Protocol | Condition | Sent | Received | Lost | Missing seq numbers | Duplicates | Out of order | Latency min / avg / p95 / max (ms) |
|---|---|---|---|---|---|---|---|---|
| TCP | baseline | 100 | 100 | 0 | – | 0 | 0 | 0 / 0.08 / 1 / 1 |
| TCP | 10% loss | 100 | **100** | 0 | – | 0 | 0 | 0 / **47.11 / 195 / 226** |
| UDP | baseline | 100 | 100 | 0 | – | 0 | 0 | 0 / 0.14 / 1 / 2 |
| UDP | 10% loss | 100 | **90** | **10** | 24, 27, 35, 38, 49, 60, 62, 75, 86, 99 | 0 | 0 | 0 / 0.13 / 1 / 1 |

**Interpretation:**
- **TCP under loss:** every message still arrived, in order. The cost was **latency**. Average latency rose from 0.08 ms to 47 ms, with spikes of about 200 ms. When a segment is lost, TCP waits for a retransmission (Linux's minimum retransmission timeout is 200 ms, unless fast retransmit fires first). Later messages that had already arrived are **held back** until the gap is filled. That is **head-of-line blocking**.
- **UDP under loss:** 10% of messages were simply missing, with no recovery and no signal. Messages that did arrive had the same low latency as the baseline, because nothing waits for anything.

**What the results do and do not prove:**
- They show the **mechanisms**: TCP trades delay for completeness, UDP trades completeness for low delay.
- They do **not** measure real Internet behaviour. Loopback has almost zero delay and **never reorders** packets, so "out of order" was 0 for UDP. On a real multi-path network, reordering can happen.
- Random drops by iptables are independent. Real losses often come in bursts.
- 100 messages is a small sample. Exact loss counts vary between runs (about 10 ± 3).
- The latency numbers depend on the Linux timer settings of this machine.

## 6. TCP investigations (packet captures)

All four experiments run with `sudo bash experiments/run-experiments.sh`. It starts a test copy of the server on 127.0.0.1:5055 and captures with `tcpdump`. Results are in `captures/`. Open the `.pcap` files in Wireshark.

Each `.pcap` can be opened in Wireshark with the display filter given in its subsection. The screenshots below show those filtered views.

### 6.1 Experiment 1 – Connection establishment

**File:** `captures/exp1-handshake.pcap` · **Wireshark filter:** `tcp.flags.syn==1 || frame.number<=3`

| # | Source | Destination | Flags | Raw seq | Raw ack | Relative seq/ack | Window |
|---|---|---|---|---|---|---|---|
| 1 | 127.0.0.1:**45810** (client, ephemeral) | 127.0.0.1:**5055** (server) | SYN | 2148173 | 0 | 0 / 0 | 65495 |
| 2 | 127.0.0.1:5055 | 127.0.0.1:45810 | SYN, ACK | 1442194744 | 2148174 | 0 / 1 | 65483 |
| 3 | 127.0.0.1:45810 | 127.0.0.1:5055 | ACK | 2148174 | 1442194745 | 1 / 1 | 65536 (scaled) |

**Explanation:**
- The client picks a random **initial sequence number** (ISN = 2148173) and sends SYN.
- The server picks its own ISN (1442194744) and acknowledges the client's ISN + 1 (2148174), because the SYN flag uses one sequence number.
- The client acknowledges the server's ISN + 1. The connection is now ESTABLISHED and the first chat byte will have relative sequence number 1.
- The SYN options carried **MSS** (65495 here because loopback MTU is 65536; about 1460 on Ethernet), **SACK permitted**, **timestamps** and **window scale** (factor 1024), which is why the third packet's window appears as 65536 after scaling.
- The ports show demultiplexing: the server port is fixed, the client port is ephemeral.

![Experiment 1 – three-way handshake in Wireshark](screenshots/exp1-handshake.png)

*Figure 3 – Experiment 1: SYN, SYN-ACK, ACK with ports and sequence/acknowledgment numbers.*

### 6.2 Experiment 2 – Packet loss and retransmission

**File:** `captures/exp2-loss.pcap` · **Filter:** `tcp.analysis.retransmission || tcp.analysis.fast_retransmission || tcp.analysis.duplicate_ack`

**Condition:** 20% of packets on port 5055 dropped in both directions (`iptables ... --probability 0.2 -j DROP`). The scripted client joined and sent 30 messages, 50 ms apart.

**Result:**
- **10 retransmitted segments** and **5 duplicate ACKs** were captured (`captures/exp2-summary.txt`).
- The client still received **all 32 expected server messages** (welcome, user list, and its 30 chat echoes), in order.
- The server log shows every message processed.

Example lines (`captures/exp2-retransmissions.txt`):
```
16 0.155951 [TCP Retransmission] 45818 → 5055 [PSH, ACK] Seq=116 Ack=206 Len=41
19 0.156310 [TCP Retransmission] 5055 → 45818 [PSH, ACK] Seq=206 Ack=157 Len=73
32 0.363882 [TCP Spurious Retransmission] 45818 → 5055 [PSH, ACK] Seq=280 Ack=498 Len=41
```

**Explanation:**
- When a data segment is dropped, the receiver gets no new data (or later data with a gap), so it keeps acknowledging the last in-order byte. Wireshark labels those repeats **duplicate ACKs**.
- After three duplicate ACKs the sender performs **fast retransmit**. Otherwise its **retransmission timer (RTO)** expires and it resends the segment with the **same sequence number**.
- A "spurious" retransmission happens when the original wasn't lost but its ACK was (we also dropped packets in the reverse direction). The receiver discards the duplicate using the sequence number.
- The application never saw any of this. It received a complete, ordered stream, only later.

![Experiment 2 – retransmissions under 20% loss](screenshots/exp2-retransmission.png)

*Figure 4 – Experiment 2: retransmissions and duplicate ACKs under 20% packet loss.*

### 6.3 Experiment 3 – Connection termination: normal vs abrupt

**Files:** `captures/exp3-fin.pcap`, `captures/exp3-rst.pcap` · **Filter:** `tcp.flags.fin==1 || tcp.flags.reset==1`

**Graceful close** (client calls `socket.end()`):
```
13  client:40502 → server:5055  [FIN, ACK]  seq=76  ack=213
14  server:5055 → client:40502  [FIN, ACK]  seq=213 ack=77
15  client:40502 → server:5055  [ACK]       seq=77  ack=214
```
The server's ACK of the client's FIN and its own FIN were sent together, so the four-way close shows as three packets. Each FIN uses one sequence number, which is why the ACKs are 77 and 214. Server log: `FIN #3 ... closed its side gracefully` → `DISCONNECT #3 carol ... reason=closed`.

**Abrupt close** (client calls `socket.resetAndDestroy()`, as a crash would):
```
13  client:40516 → server:5055  [RST, ACK]  seq=75  ack=209
```
There is no FIN exchange: a single RST tears the connection down at once and any unsent or unread data is discarded. Server log: `SOCKET-ERR #4 ... ECONNRESET` → `DISCONNECT #4 dave ... reason=error/reset`.

**Server-side cleanup:** in both cases Node emits `close`. That handler is the single cleanup point: it removes the user from the map, frees the username and tells the remaining users. Automated test 13 confirms the other users received the "left the chat" notice after an RST.

**Observation:** killing a client process normally (e.g. `kill`/Ctrl+C) usually produces a **FIN**, not an RST, because the OS closes the process's sockets gracefully. An RST appears when unread data is discarded, when a program resets the socket, or when a packet arrives for a connection that no longer exists. If the client machine loses power, **neither** is sent. Only keep-alive or the idle timeout detects it.

![Experiment 3 – graceful close with FIN](screenshots/exp3-fin.png)

*Figure 5 – Experiment 3a: graceful close (FIN, FIN-ACK, ACK).*

![Experiment 3 – abrupt close with RST](screenshots/exp3-rst.png)

*Figure 6 – Experiment 3b: abrupt close (a single RST).*

### 6.4 Experiment 4 – Flow control and performance

**Raw results:** `captures/exp4-results.jsonl`

**(a) Round-trip time:** 100 `ping`/`pong` messages to the chat server (`experiments/perf.js rtt`).

| Condition | min | avg | p95 | max (ms) |
|---|---|---|---|---|
| Baseline (loopback) | 0.146 | 0.307 | 0.421 | 1.028 |
| 5% packet loss | 0.218 | 13.722 | 223.946 | 227.206 |
| Laptop (Wi-Fi) → AWS EC2 Stockholm, 50 pings | 195.409 | 267.244 | 301.445 | 746.671 |

Most pings were unaffected by 5% loss. The few that lost a segment waited about 200 ms for a retransmission, which pulls up the average and p95. This matches Linux's 200 ms minimum RTO.

The Internet row (`node experiments/perf.js rtt --host 13.60.236.188 --port 5000 --count 50`, raw output in `captures/cloud-rtt.txt`) is roughly 1 000 times the loopback value. That is propagation delay over several thousand kilometres plus queuing in Wi-Fi and ISP networks. The minimum (195 ms) approximates the path's base delay. The single 747 ms outlier is most likely a Wi-Fi delay or a retransmission on the real path. For a chat user, ~0.27 s per round trip still feels instant.

**(b) Throughput:** bulk transfer over one TCP connection (`perf.js bulk` → `perf.js sink`).

| Condition | Data | Time | Throughput |
|---|---|---|---|
| Baseline | 100 MB | 0.069 s | ≈ 1 520 MB/s |
| 1% loss | 20 MB | 0.029 s | ≈ 723 MB/s |
| Slow receiver (paused 3 s) | 50 MB | 3.04 s | ≈ 17 MB/s |

Loss roughly halved throughput, because each loss makes TCP's congestion control reduce its sending window. These loopback numbers are memory-speed and far above any real network. They show the **trend**, not real Internet capacity.

**(c) Flow control – advertised receive window.** **File:** `captures/exp4-flowcontrol.pcap` (headers only) · **Filter:** `tcp.analysis.zero_window || tcp.analysis.window_full`. Window values over time: `captures/exp4-receiver-window.csv`.

The receiver called `socket.pause()` and stopped reading for 3 seconds while the sender pushed 50 MB:
- The receiver's kernel buffer filled, and the window it advertised in each ACK shrank until it reached **0**.
- Wireshark marked **108 "TCP ZeroWindow"** packets from the receiver and **117 "TCP Window Full"** packets from the sender.
- During the pause the sender stopped and sent only small **zero-window probes**.
- Its `write()` calls returned `false`, and the program waited for `drain`: back-pressure reaching the application.
- When reading resumed, the window opened again (a "window update") and the transfer finished.

This is TCP **flow control** protecting a slow receiver, and it is why the transfer took 3.04 s instead of a fraction of a second.

![Experiment 4 – TCP ZeroWindow and Window Full](screenshots/exp4-zero-window.png)

*Figure 7 – Experiment 4: the receiver advertises a zero window while paused; the sender sends window probes.*

## 7. Testing and results

`npm test` runs 16 automated tests against a fresh server: **16/16 passed**. Full table in `docs/TEST-LOG.md`, raw output in `docs/test-output-local.txt`.

| Area | Tests | Result |
|---|---|---|
| Framing: split, combined, split UTF-8, byte-by-byte over real TCP | 1–5 | Pass |
| Malformed input (6 kinds), username rules, text rules, oversized line | 6–9 | Pass: server never crashed |
| **Three simultaneous clients** | 10 | Pass |
| Private messages | 11 | Pass |
| **Reconnect** while others stay connected | 12 | Pass |
| Abrupt RST | 13 | Pass |
| Browser (WebSocket) ↔ terminal (TCP) | 14 | Pass |
| Bot, HTTP page | 15–16 | Pass |

**Against the deployed AWS server:** `node tests/run-tests.js --host 13.60.236.188 --tcp 5000 --web 8080`, run from the laptop over the Internet: **16/16 passed** (`docs/test-output-cloud.txt`). Cloud tests C1–C10 are in the test log.

On the first cloud run, 2 tests failed while passing locally. Both had waited a fixed 200–300 ms for the server's error replies. With a 195–300 ms round trip to Stockholm, the replies simply hadn't arrived yet. The server was correct; the tests had assumed localhost timing. They now wait until the expected replies arrive (up to 3 s), and pass in both places. This is a small, real example of a transport-layer lesson: TCP guarantees the data *will* arrive, not *when*.

## 8. Cloud deployment

![Cloud architecture](cloud-architecture.png)

*Figure 2 – Cloud deployment architecture.*

### 8.1 Services used and why

| Service | Role | Reason |
|---|---|---|
| **Amazon EC2** (instance `chat-server`, type **t3.micro**: 2 vCPU, 1 GiB; Ubuntu Server 24.04 LTS; Availability Zone eu-north-1b) | Runs the Node.js server | Full control of TCP ports and sockets; can run `ss` and `tcpdump`; free-tier eligible; more than enough for a chat server |
| **Public IPv4 address** (13.60.236.188, auto-assigned) | Network entry point | Gives Internet clients an address to connect to; NAT maps it to the private IP 172.31.36.240 |
| **Default VPC + public subnet** | Private network for the instance | Every EC2 instance lives in a VPC; the default one has a route to the Internet |
| **Internet Gateway** | Connects the VPC to the Internet | Performs the public ↔ private address translation |
| **Security group `chat-sg`** | Stateful cloud firewall | Allows inbound TCP 5000, 8080 and 22; everything else is denied by default. Return traffic is allowed automatically because it is stateful. |
| **EBS volume** (8 GiB gp3) | OS and code storage | Default root disk |
| **EC2 Instance Connect** | Browser-based SSH from the AWS console | Used to administer the server when the local network blocked outbound SSH |
| **Key pair `chat-key`** | SSH authentication | Public key on the instance, private `.pem` only on the owner's PC; no passwords |

Inside the instance: `systemd` keeps the server running and restarts it after a crash or reboot; `ufw` is a second firewall layer; configuration lives in `/etc/tcp-chat.env`.

A managed platform (Elastic Beanstalk, App Runner) was **not** chosen because those are built around HTTP/HTTPS on ports 80/443 behind a load balancer. They can't simply publish a raw TCP port such as 5000, which is the core of this assignment. A plain EC2 instance keeps every transport-layer detail visible: the public IP, the listening sockets and the firewall rules.

### 8.2 Connection details

| | |
|---|---|
| **Cloud / region** | AWS, Europe (Stockholm) `eu-north-1` |
| **Public IP** | `13.60.236.188` (DNS: `ec2-13-60-236-188.eu-north-1.compute.amazonaws.com`) |
| **Browser** | `http://13.60.236.188:8080` |
| **Terminal client** | `node src/client.js --host 13.60.236.188 --port 5000 --name <yourname>` |
| **Health check** | `http://13.60.236.188:8080/health` returns `{"ok":true,"users":N}` |

Step-by-step provisioning, deployment and operation are in **`docs/DEPLOYMENT.md`**.

### 8.3 Evidence of users communicating

**Server log, excerpts** (`sudo journalctl -u tcp-chat`):

A terminal user on raw TCP and a browser user were online together. From the terminal client's own output:
```
Connected: local 10.0.1.77:7986  ->  server 13.60.236.188:5000
*** Joined as Pas. Online: Pas, lok. Welcome! Type @bot help for commands.
```
`10.0.1.77` is the laptop's private Wi-Fi address. The server sees the router's public address instead (NAT).

Two browser users over WebSocket, from the same public IP but different source ports:
```
CONNECT    #10 websocket from 197.211.61.31:4209 (open connections: 1)
JOIN       #10 kick via websocket 197.211.61.31:4209
CONNECT    #11 websocket from 197.211.61.31:4213 (open connections: 2)
JOIN       #11 joe via websocket 197.211.61.31:4213
```

**Automated suite over the Internet:** 16/16 passed against 13.60.236.188. This includes three simultaneous clients, reconnect, RST cleanup, and a WebSocket user chatting with a TCP user (`docs/test-output-cloud.txt`).

![EC2 instance running](screenshots/aws-instance.png)

*Figure 8 – The EC2 instance `chat-server`: Running, t3.micro, public IP 13.60.236.188.*

![Security group inbound rules](screenshots/aws-security-group.png)

*Figure 9 – Inbound rules of security group `chat-sg`.*

![Three users chatting through the deployed server](screenshots/cloud-three-users.png)

*Figure 10 – Three users at once through the AWS server: terminal client (raw TCP 5000), laptop browser and phone on mobile data (WebSocket 8080).*

![Server log of the deployed server](screenshots/cloud-server-log.png)

*Figure 11 – Live server log: CONNECT/JOIN lines with each user's remote IP:port.*

![Disconnect and reconnect](screenshots/cloud-disconnect.png)

*Figure 12 – `/quit` (FIN, `reason=closed`) and `/crash` (RST, `ECONNRESET`) on the deployed server.*

### 8.4 Security

- **Exposed ports:** only TCP 5000 (chat), TCP 8080 (web and WebSocket) and TCP 22 (SSH) are allowed in `chat-sg`. UDP is not exposed. A check of port 3000 from the Internet fails, as expected (test C10). `ufw` on the instance enforces the same rules as a second layer.
- **Administrative access:** SSH was first limited to the owner's IP ("My IP"). The owner's ISP changed the public IP the next day, which locked out SSH, so the rule was widened to 0.0.0.0/0. SSH still needs the `chat-key` private key; password login is disabled on Ubuntu EC2 images. The tighter fix is to set the SSH source to the AWS-managed prefix list `com.amazonaws.eu-north-1.ec2-instance-connect`. EC2 Instance Connect keeps working and port 22 is closed to everyone else.
- **Real-world hostile input:** within hours of deployment, automated Internet scanners (for example 69.5.169.48, 147.185.x.x, 194.50.x.x) connected to port 5000 and sent non-chat data. The server replied `Malformed JSON` to each line, logged it, cleaned up when they reset the connection, and kept running:
  ```
  [WARN] ERROR      #9 69.5.169.48:12256: Malformed JSON
  [WARN] SOCKET-ERR #9 69.5.169.48:12256 ECONNRESET
  [INFO] DISCONNECT #9 (not joined) 69.5.169.48:12256 reason=error/reset (open connections: 0)
  ```
  This is the input validation and connection-error logging required by the assignment, demonstrated on real Internet traffic.
- **Credentials:** none are needed by the app. The SSH private key stays on the owner's PC. `.gitignore` excludes `.env`, `.pem` and `.key`. Configuration is supplied through environment variables.
- **Least privilege:** the service runs as an unprivileged `chat` user with `NoNewPrivileges` and `ProtectSystem` in systemd.
- **Input hardening:** validation, an 8 KB line limit, a WebSocket `maxPayload` of 8 KB, and an idle timeout.
- **TLS (not used, a stated limitation):** traffic is plaintext, so chat content can be read on the network path, and packet captures show message text. Test messages were kept non-sensitive. TLS was not configured because browsers only trust certificates issued for a domain name, and this deployment uses a bare IP. With a domain, a reverse proxy (Caddy or Nginx with Let's Encrypt) would provide HTTPS/WSS on 443, and Node's `tls` module could wrap the raw TCP port with the same framing code.

### 8.5 Cost

- **Account type:** a new AWS account on the **Free plan**. New accounts receive Free Tier credits; the Free plan lasts up to 6 months or until the credits run out, and does not charge the owner's card.
- **What uses credits:** the t3.micro instance hours, the 8 GiB gp3 volume, the public IPv4 address (AWS bills public IPv4 addresses hourly) and outbound data transfer. Chat traffic is a few kilobytes per message, so data transfer is negligible.
- **Estimate:** **$0 out of pocket**. Running the instance for the assignment period uses a few dollars of credits at most.
- **Safeguards:**
  - The instance is **not stopped** before grading, because stopping and starting an EC2 instance assigns a new public IP and would break the submitted address.
  - After grading, the instance is **terminated**. That deletes the instance and its EBS volume and releases the public IP, so all usage stops. The security group and key pair are then deleted too.
  - On a paid plan, a $5 monthly budget alert (Billing → Budgets) would be set first.

## 9. Challenges and limitations

**Challenges:**
- **Message framing:** the obvious approach, treating each `data` event as one message, breaks as soon as messages are split or combined. The tests that send a message one byte at a time make this visible. A buffered newline framer solved it, plus `StringDecoder` for split UTF-8 characters.
- **Telling FIN from RST:** killing a client process normally produced a FIN, not an RST. To show an abrupt close reliably, the client's `/crash` command uses `resetAndDestroy()`.
- **Packet loss tooling:** `tc netem` wasn't available in the first test environment, so loss was produced with `iptables`' `statistic` match, limited to the test ports.
- **SSH lock-out after an IP change:** the SSH rule was set to "My IP". The next day the ISP had assigned a different public IP, and SSH timed out. This shows that a stateful firewall rule is keyed on the source address. The fix was EC2 Instance Connect (browser SSH launched from inside AWS) and widening the SSH rule; see 8.4 for the tighter alternative.
- **One unexplained browser disconnect:** on the first day, a browser user was cut off after sending a message, with WebSocket close code **1006** (connection dropped with no close frame). The server had restarted itself around then, most likely because Ubuntu's automatic security updates restarted services. Later browser users stayed connected for many minutes, and the problem could not be reproduced. The cause was therefore **never confirmed**. This illustrates a point from 5.8: when a TCP connection dies, the application only learns that it ended, not which messages arrived.
- **Tests that assumed localhost timing:** two tests failed over the Internet only, because they waited a fixed 200–300 ms on a path with a ~270 ms round trip (Section 7).

**Limitations:**
- Single server and single room; no horizontal scaling.
- No message history or persistence. A user who reconnects doesn't see earlier messages, and there are no application-level delivery receipts (see 5.8).
- No authentication: usernames are first come, first served.
- No TLS (see 8.4).
- Experiments ran on loopback, so absolute latency and throughput values aren't representative of the Internet. Loopback never reorders packets.
- Latency measurement in `compare.js` relies on sender and receiver sharing a clock (same machine).

## 10. Reflection

Building the application made clear the difference between the guarantees TCP gives and the ones an application still needs. TCP made reliable, ordered delivery effortless: even with 20% packet loss the chat stayed complete. But TCP knows nothing about "messages", and getting framing right was the most instructive part of the code. The captures turned textbook diagrams into evidence: real sequence numbers in the handshake, retransmissions under loss, FIN versus RST, and a receive window falling to zero. The UDP comparison showed the trade-off in numbers: TCP paid in latency to deliver 100%, while UDP stayed fast and silently lost 10%. Deploying on AWS showed how ports, firewalls and NAT decide whether a socket is reachable at all. The SSH lock-out, two users arriving from one public IP, and Internet scanners hitting port 5000 within hours were all transport-layer behaviour seen first-hand rather than read about.

## 11. Conclusion

The project delivers a working multi-user chat system on TCP sockets, deployed on an Amazon Web Services EC2 instance and reachable from the Internet at 13.60.236.188.
- It has two access paths: raw TCP with newline-delimited JSON, and WebSocket over TCP for browsers.
- It supports group and private messaging, and handles connection, graceful disconnection, abrupt termination and malformed input.
- Automated tests, four packet-capture experiments and a TCP/UDP measurement support the analysis.
- The findings: TCP is the right transport for chat messages; UDP suits only loss-tolerant, time-sensitive extras; and an application on TCP must still define message boundaries and its own end-to-end guarantees.

## 12. References

1. J. Postel, *RFC 793 – Transmission Control Protocol*, 1981; W. Eddy (ed.), *RFC 9293 – Transmission Control Protocol (TCP)*, IETF, 2022.
2. J. Postel, *RFC 768 – User Datagram Protocol*, 1980.
3. I. Fette, A. Melnikov, *RFC 6455 – The WebSocket Protocol*, IETF, 2011.
4. B. A. Forouzan, *Data Communications and Networking*, 5th ed., McGraw-Hill.
5. J. F. Kurose, K. W. Ross, *Computer Networking: A Top-Down Approach*, 8th ed., Pearson.
6. Node.js documentation: `net`, `dgram`, `http` modules – https://nodejs.org/api/
7. `ws` WebSocket library – https://github.com/websockets/ws
8. Amazon Web Services documentation: Amazon EC2 User Guide, security groups, EC2 Instance Connect, AWS Free Tier – https://docs.aws.amazon.com/ec2/
9. Wireshark User's Guide – https://www.wireshark.org/docs/

## Appendix A – Key commands

```bash
npm install && npm start                                  # run server
node src/client.js --host <IP> --port 5000 --name ada     # terminal client
npm test                                                  # automated tests
node tests/run-tests.js --host <IP>                       # tests against cloud
sudo bash experiments/run-experiments.sh                  # all captures + comparison
sudo ss -ltnp | grep node                                 # listening sockets
sudo ss -tnp  | grep :5000                                # one line per connected client
sudo journalctl -u tcp-chat -f                            # live server log
sudo tcpdump -i any -w cloud.pcap tcp port 5000           # capture real traffic on the EC2 instance
```

## Appendix B – Screenshots

All screenshots are in `docs/screenshots/` and are shown in the sections above (Figures 3–12). The local screenshots `local-browser-ada.png` and `local-browser-tobi.png` show two browser users chatting during development.
