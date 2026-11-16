| Protocol | Condition | Sent | Received | Lost | Missing seq numbers | Duplicates | Out of order | Latency min / avg / p95 / max (ms) |
|---|---|---|---|---|---|---|---|---|
| TCP | baseline | 100 | 100 | 0 | - | 0 | 0 | 0 / 0.08 / 1 / 1 |
| TCP | 10% loss | 100 | 100 | 0 | - | 0 | 0 | 0 / 47.11 / 195 / 226 |
| UDP | baseline | 100 | 100 | 0 | - | 0 | 0 | 0 / 0.14 / 1 / 2 |
| UDP | 10% loss | 100 | 90 | 10 | 24, 27, 35, 38, 49, 60, 62, 75, 86, 99 | 0 | 0 | 0 / 0.13 / 1 / 1 |
