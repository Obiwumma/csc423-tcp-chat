# Test Log

## A. Automated tests (local)

**Command:** `npm test`
**Environment:** Node.js 22, Ubuntu Linux, server started automatically on 127.0.0.1 (TCP 5101, WebSocket 8181)
**Result:** 16 / 16 passed. Raw output and server log: [`test-output-local.txt`](test-output-local.txt)

| # | Test | What it proves | Result |
|---|---|---|---|
| 1 | One message fed to the framer one byte at a time | A message **split across many reads** is reassembled | PASS |
| 2 | Three messages in a single buffer | Messages **combined in one read** are separated | PASS |
| 3 | UTF-8 emoji split between two reads | Multi-byte characters are not corrupted by splits | PASS |
| 4 | `join` sent over real TCP 1 byte per write, 5 ms apart | Framing works across many real TCP segments | PASS |
| 5 | `join` + 2 `chat` messages in one `write()` | Combined messages processed **in order** | PASS |
| 6 | Six malformed inputs (not JSON, array, no `type`, chat before join, unknown type, truncated JSON) | Each gets an `error` reply; server doesn't crash; connection still usable | PASS |
| 7 | Usernames `a`, `has space`, 17 chars, `bot`, duplicate in different case | Validation refuses invalid, reserved and duplicate names | PASS |
| 8 | Empty and 501-character messages | Text validation | PASS |
| 9 | 9 000 bytes with no newline | Flooding connection is closed; other users unaffected | PASS |
| 10 | **Three simultaneous clients** each send a message | Every client receives all three messages | PASS |
| 11 | Private message A→B with C connected | Only B (and sender A) see it | PASS |
| 12 | **C disconnects (FIN) and reconnects** with the same name while A and B stay connected | Leave/join notices sent, name freed, C receives new messages | PASS |
| 13 | Client closes with **RST** (abrupt) | Server logs `ECONNRESET`, removes user, notifies others | PASS |
| 14 | WebSocket (browser) user and raw TCP user | Both transports share one room | PASS |
| 15 | `@bot echo ping-pong` | Bot replies | PASS |
| 16 | `GET /` on port 8080 | Browser page served | PASS |

Server log excerpt for test 13 (abrupt termination):
```
[INFO] JOIN       #20 kb_gcbqc via tcp 127.0.0.1:40314
[WARN] SOCKET-ERR #20 127.0.0.1:40314 ECONNRESET
[INFO] DISCONNECT #20 kb_gcbqc 127.0.0.1:40314 reason=error/reset (open connections: 1)
```

## B. Cloud tests

**Server:** AWS EC2 `chat-server`, t3.micro, Ubuntu 24.04, region eu-north-1 (Stockholm), public IP `13.60.236.188`, ports 5000 / 8080
**Client:** Windows 10 laptop on Wi-Fi (and a phone on mobile data for C3/C4)
**Dates:** deployed 2026-11-17; cloud suite and measurements run 2026-11-26

| # | Test | Steps | Expected | Result / evidence |
|---|---|---|---|---|
| C1 | Port reachability | `Test-NetConnection 13.60.236.188 -Port 5000` and `-Port 8080` | `TcpTestSucceeded : True` | **PASS**: both True (2026-11-26) |
| C2 | Automated suite against cloud | `node tests/run-tests.js --host 13.60.236.188 --tcp 5000 --web 8080` | 16/16 | **PASS**: 16/16, [`test-output-cloud.txt`](test-output-cloud.txt). The first run was 14/16 because two tests used fixed localhost-length waits; fixed (see REPORT §7). |
| C3 | Two users, two directions | Terminal client on laptop + browser; each sends a message | Both see both messages | **PASS**: `Pas` (raw TCP) and `lok` (browser) online together; `kick` and `joe` (two browsers) joined from 197.211.61.31:4209 / :4213. Screenshot `cloud-three-users.png` |
| C4 | Three simultaneous users | Terminal + laptop browser + phone on mobile data | All three see each other | Screenshot `cloud-three-users.png` |
| C5 | Private message | `/msg <user> hi` | Only target sees it | Screenshot `cloud-three-users.png`; also covered by C2 test 11 |
| C6 | Reconnect | Close one client, others keep chatting, reopen with same name | Leave + join notices; chat continues | Screenshot `cloud-disconnect.png`; also covered by C2 test 12 |
| C7 | Abrupt disconnect | `/crash` in terminal client | Server log shows `ECONNRESET`, user removed | Screenshot `cloud-disconnect.png`; also covered by C2 test 13 |
| C8 | Malformed input on the deployed server | Real Internet scanners sent non-JSON data to port 5000 | `Malformed JSON` error per line, server keeps running | **PASS**: log shows `ERROR #9 69.5.169.48:12256: Malformed JSON` → `ECONNRESET` → `DISCONNECT ... (not joined)`; the service stayed `active (running)`. Also covered by C2 test 6. |
| C9 | Server restart | `sudo systemctl restart tcp-chat` | Clients see "shutting down", can reconnect after restart | **Observed**: the service restarted on 2026-11-18 around 06:40 UTC (automatic Ubuntu updates); systemd brought it back and users joined afterwards |
| C10 | Blocked port | `Test-NetConnection 13.60.236.188 -Port 3000` | Fails (security group blocks it) | **PASS**: `TcpTestSucceeded : False` (2026-11-26) |
| C11 | Internet round-trip time | `node experiments/perf.js rtt --host 13.60.236.188 --port 5000 --count 50` | Measured | min 195.4 / avg 267.2 / p95 301.4 / max 746.7 ms, [`../captures/cloud-rtt.txt`](../captures/cloud-rtt.txt) |
