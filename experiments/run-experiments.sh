#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# run-experiments.sh - runs the four TCP investigations + the TCP/UDP
# comparison on ONE Linux machine (loopback interface), and saves packet
# captures (.pcap) and results into ./captures/
#
# Requirements (Ubuntu):  sudo apt install -y tcpdump tshark iptables nodejs npm
# Run from the project root:   sudo bash experiments/run-experiments.sh
#
# Packet loss is introduced with iptables' "statistic" match, which randomly
# drops a percentage of packets on our test ports only. (The brief suggests
# "tc netem"; it does the same job. Use either. iptables is used here because
# it only touches our test ports and works on more machines.)
#
# Everything runs on 127.0.0.1 on test ports, so it never disturbs a deployed
# server and never touches anyone else's network.
# ---------------------------------------------------------------------------
set -u
cd "$(dirname "$0")/.."
OUT=captures
mkdir -p "$OUT"
TCP_PORT=${EXP_TCP_PORT:-5055}
WEB_PORT=${EXP_WEB_PORT:-8085}
NODE=$(command -v node)

if [ "$(id -u)" -ne 0 ]; then echo "Please run with sudo (tcpdump and iptables need root)."; exit 1; fi

RULES=()
add_loss() {   # add_loss <tcp|udp> <port> <percent>
  local proto=$1 port=$2 pct=$3
  local prob; prob=$(awk "BEGIN{print $pct/100}")
  local rule=(INPUT -i lo -p "$proto" -m multiport --ports "$port" -m statistic --mode random --probability "$prob" -j DROP)
  iptables -A "${rule[@]}"
  RULES+=("${rule[*]}")
  echo "    + dropping ${pct}% of $proto packets on port $port"
}
clear_loss() {
  for r in "${RULES[@]:-}"; do [ -n "$r" ] && iptables -D $r 2>/dev/null; done
  RULES=()
}
CAP_PID=""
start_cap() {  # start_cap <file> <filter> [snaplen]
  tcpdump -i lo -s "${3:-0}" -w "$OUT/$1" $2 >/dev/null 2>&1 &
  CAP_PID=$!
  sleep 1
}
stop_cap() { sleep 1; kill "$CAP_PID" 2>/dev/null; wait "$CAP_PID" 2>/dev/null; }
SERVER_PID=""
cleanup() { clear_loss; [ -n "$SERVER_PID" ] && kill "$SERVER_PID" 2>/dev/null; [ -n "$CAP_PID" ] && kill "$CAP_PID" 2>/dev/null; }
trap cleanup EXIT

FIELDS="-T fields -E header=y -E separator=, -e frame.number -e frame.time_relative -e ip.src -e tcp.srcport -e ip.dst -e tcp.dstport -e tcp.flags.str -e tcp.seq_raw -e tcp.ack_raw -e tcp.seq -e tcp.ack -e tcp.len -e tcp.window_size"

echo "== Starting chat server on 127.0.0.1:$TCP_PORT (log: $OUT/server-experiments.log)"
TCP_PORT=$TCP_PORT WEB_PORT=$WEB_PORT HOST=127.0.0.1 "$NODE" src/server.js > "$OUT/server-experiments.log" 2>&1 &
SERVER_PID=$!
sleep 1

# ---------------------------------------------------------------------------
echo "== Experiment 1: connection establishment (3-way handshake)"
start_cap exp1-handshake.pcap "tcp port $TCP_PORT"
"$NODE" experiments/scripted-client.js --port "$TCP_PORT" --name alice --messages 2 --close fin | tee "$OUT/exp1-client.txt"
stop_cap
tshark -r "$OUT/exp1-handshake.pcap" $FIELDS > "$OUT/exp1-packets.csv" 2>/dev/null
echo "    first 3 packets (SYN, SYN-ACK, ACK):"; head -4 "$OUT/exp1-packets.csv" | sed 's/^/    /'

# ---------------------------------------------------------------------------
echo "== Experiment 2: packet loss and retransmission (20% loss on port $TCP_PORT)"
add_loss tcp "$TCP_PORT" 20
start_cap exp2-loss.pcap "tcp port $TCP_PORT"
"$NODE" experiments/scripted-client.js --port "$TCP_PORT" --name bob --messages 30 --interval 50 --close fin | tee "$OUT/exp2-client.txt"
sleep 2
stop_cap
clear_loss
tshark -r "$OUT/exp2-loss.pcap" $FIELDS > "$OUT/exp2-packets.csv" 2>/dev/null
RETX=$(tshark -r "$OUT/exp2-loss.pcap" -Y "tcp.analysis.retransmission || tcp.analysis.fast_retransmission" 2>/dev/null | wc -l)
DUPACK=$(tshark -r "$OUT/exp2-loss.pcap" -Y "tcp.analysis.duplicate_ack" 2>/dev/null | wc -l)
tshark -r "$OUT/exp2-loss.pcap" -Y "tcp.analysis.retransmission || tcp.analysis.fast_retransmission" 2>/dev/null > "$OUT/exp2-retransmissions.txt"
echo "    retransmitted segments: $RETX   duplicate ACKs: $DUPACK" | tee "$OUT/exp2-summary.txt"

# ---------------------------------------------------------------------------
echo "== Experiment 3: normal (FIN) vs abrupt (RST) termination"
start_cap exp3-fin.pcap "tcp port $TCP_PORT"
"$NODE" experiments/scripted-client.js --port "$TCP_PORT" --name carol --messages 1 --close fin | tee "$OUT/exp3-fin-client.txt"
stop_cap
start_cap exp3-rst.pcap "tcp port $TCP_PORT"
"$NODE" experiments/scripted-client.js --port "$TCP_PORT" --name dave --messages 1 --close rst | tee "$OUT/exp3-rst-client.txt"
stop_cap
tshark -r "$OUT/exp3-fin.pcap" $FIELDS > "$OUT/exp3-fin-packets.csv" 2>/dev/null
tshark -r "$OUT/exp3-rst.pcap" $FIELDS > "$OUT/exp3-rst-packets.csv" 2>/dev/null
echo "    last packets, graceful close:"; tail -4 "$OUT/exp3-fin-packets.csv" | sed 's/^/    /'
echo "    last packets, abrupt close:";   tail -2 "$OUT/exp3-rst-packets.csv" | sed 's/^/    /'
grep -E "carol|dave|FIN |SOCKET-ERR" "$OUT/server-experiments.log" > "$OUT/exp3-server-log.txt"

# ---------------------------------------------------------------------------
echo "== Experiment 4: latency, throughput and flow control"
: > "$OUT/exp4-results.jsonl"
"$NODE" experiments/perf.js rtt --port "$TCP_PORT" --count 100 --label "baseline" | tee -a "$OUT/exp4-results.jsonl"
add_loss tcp "$TCP_PORT" 5
"$NODE" experiments/perf.js rtt --port "$TCP_PORT" --count 100 --label "5% loss" | tee -a "$OUT/exp4-results.jsonl"
clear_loss

"$NODE" experiments/perf.js sink --port 6003 --label "baseline" >> "$OUT/exp4-results.jsonl" & SINK=$!
sleep 0.5; "$NODE" experiments/perf.js bulk --port 6003 --mb 100; wait $SINK
add_loss tcp 6003 1
"$NODE" experiments/perf.js sink --port 6003 --label "1% loss" >> "$OUT/exp4-results.jsonl" & SINK=$!
sleep 0.5; "$NODE" experiments/perf.js bulk --port 6003 --mb 20; wait $SINK
clear_loss

# Flow control: slow receiver -> advertised window shrinks to zero.
start_cap exp4-flowcontrol.pcap "tcp port 6004" 96   # headers only (96 bytes) keeps the file small
"$NODE" experiments/perf.js sink --port 6004 --pause-ms 3000 --label "slow receiver" >> "$OUT/exp4-results.jsonl" & SINK=$!
sleep 0.5; "$NODE" experiments/perf.js bulk --port 6004 --mb 50; wait $SINK
stop_cap
ZW=$(tshark -r "$OUT/exp4-flowcontrol.pcap" -Y "tcp.analysis.zero_window" 2>/dev/null | wc -l)
WF=$(tshark -r "$OUT/exp4-flowcontrol.pcap" -Y "tcp.analysis.window_full" 2>/dev/null | wc -l)
tshark -r "$OUT/exp4-flowcontrol.pcap" -Y "tcp.srcport==6004" -T fields -E header=y -E separator=, \
  -e frame.time_relative -e tcp.window_size -e tcp.analysis.zero_window > "$OUT/exp4-receiver-window.csv" 2>/dev/null
echo "    zero-window packets: $ZW   window-full packets: $WF" | tee "$OUT/exp4-flowcontrol-summary.txt"
cat "$OUT/exp4-results.jsonl" | sed 's/^/    /'

# ---------------------------------------------------------------------------
echo "== TCP vs UDP: 100 numbered messages, baseline and 10% loss"
: > "$OUT/compare-results.jsonl"
for proto in tcp udp; do
  port=$([ $proto = udp ] && echo 6001 || echo 6002)
  "$NODE" experiments/compare.js local --proto $proto --port $port --count 100 --label baseline --out "$OUT/compare-results.jsonl" > /dev/null
  add_loss $proto $port 10
  start_cap "compare-$proto-loss.pcap" "port $port"
  "$NODE" experiments/compare.js local --proto $proto --port $port --count 100 --label "10% loss" --out "$OUT/compare-results.jsonl" > /dev/null
  stop_cap
  clear_loss
done
"$NODE" experiments/make-table.js "$OUT/compare-results.jsonl" | tee "$OUT/compare-table.md"

kill "$SERVER_PID" 2>/dev/null; SERVER_PID=""
chmod -R a+r "$OUT"
echo "== Done. Open the .pcap files in $OUT/ with Wireshark."
