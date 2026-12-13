# Benchmark results

Machine: Intel(R) Xeon(R) Processor, 4 vCPU, Node v22.23.5, single thread. One run per row after a warm-up. Synthetic registry (seed 7).

| donors | keys sent by bank | requests n | p | padded | doctor s | bank s | hospital s | total s | total KB | bank reply KB | same reply with GT elements KB | wrong answers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 3000 | 368 | 1 | 0.25 | no | 0.02 | 7.80 | 1.44 | 9.26 | 44.0 | 8.8 | 207.1 | 0 / 1 |
| 3000 | 368 | 10 | 0.25 | no | 0.09 | 7.93 | 1.68 | 9.71 | 45.2 | 8.8 | 207.1 | 0 / 10 |
| 3000 | 368 | 50 | 0.25 | no | 0.39 | 7.67 | 2.54 | 10.61 | 50.4 | 8.8 | 207.1 | 0 / 50 |
| 3000 | 368 | 10 | 1 | no | 0.14 | 7.80 | 1.68 | 9.62 | 46.1 | 8.8 | 207.1 | 0 / 10 |
| 3000 | 640 | 10 | 0.25 | yes | 0.09 | 8.08 | 2.72 | 10.88 | 77.0 | 15.2 | 360.1 | 0 / 10 |
| 10000 | 464 | 10 | 0.25 | no | 0.09 | 10.03 | 2.01 | 12.13 | 56.4 | 11.0 | 261.1 | 0 / 10 |

Bytes per message for donors = 3000, n = 10, p = 0.25:

| message | up B | down B |
|---|---|---|
| judge/begin | 557 | 60 |
| judge/finish | 573 | 519 |
| bank/start | 63 | 17734 |
| bank/finish | 17736 | 9004 |

Chance the doctor opens at least one request that has no lab result (20 honest requests + k bad ones):

| p | bad k | opened | formula | simulated (20 000 runs) |
|---|---|---|---|---|
| 0.1 | 1 | 3 | 0.143 | 0.143 |
| 0.1 | 3 | 3 | 0.356 | 0.354 |
| 0.1 | 10 | 3 | 0.719 | 0.720 |
| 0.25 | 1 | 6 | 0.286 | 0.283 |
| 0.25 | 3 | 6 | 0.616 | 0.614 |
| 0.25 | 10 | 8 | 0.978 | 0.979 |
| 0.5 | 1 | 11 | 0.524 | 0.526 |
| 0.5 | 3 | 12 | 0.907 | 0.908 |
| 0.5 | 10 | 15 | 1.000 | 1.000 |
