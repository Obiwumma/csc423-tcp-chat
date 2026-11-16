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

## B. Cloud tests (fill in after deployment)

**Server:** Azure VM Standard_B1s, public IP `__________`, ports 5000 / 8080
**Date/time:** `__________`

| # | Test | Steps | Expected | Result / evidence |
|---|---|---|---|---|
| C1 | Port reachability | `Test-NetConnection <IP> -Port 5000` and `-Port 8080` | `TcpTestSucceeded : True` | screenshot |
| C2 | Automated suite against cloud | `node tests/run-tests.js --host <IP>` | 16/16 (test 16 checks the page) | paste output |
| C3 | Two users, two directions | Terminal client on laptop + browser on phone (mobile data); each sends a message | Both see both messages | screenshot |
| C4 | Three simultaneous users | Add a browser tab | All three see each other | screenshot |
| C5 | Private message | `/msg <user> hi` | Only target sees it | screenshot |
| C6 | Reconnect | Close one client, others keep chatting, reopen with same name | Leave + join notices; chat continues | screenshot |
| C7 | Abrupt disconnect | `/crash` in terminal client | Server log shows `ECONNRESET`, user removed | `journalctl` screenshot |
| C8 | Malformed input on the deployed server | On the VM: `nc 127.0.0.1 5000`, then type `not json` | `{"type":"error","message":"Malformed JSON"}` and the connection stays open | screenshot |
| C9 | Server restart | `sudo systemctl restart tcp-chat` | Clients see "shutting down", can reconnect after restart | screenshot |
| C10 | Blocked port | `Test-NetConnection <IP> -Port 3000` | Fails (NSG blocks it) | screenshot |
