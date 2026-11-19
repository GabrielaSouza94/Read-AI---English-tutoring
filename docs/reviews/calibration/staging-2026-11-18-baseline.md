# Calibration report: staging

3 finished results, 19 attempts.

## Test 1 (A2, The Lost Umbrella): 0 results

No finished results yet.

## Test 2 (B1, A Market Morning): 2 results

Fewer than 10 results: read the rates as a rough guide only.

| Rules   | Values                                                       | Flagged | accuracy_gap | wcpm_gap | verdict_split | unreliable_input | Parts passed | First try | Tries per part | Retries not recorded |
| ------- | ------------------------------------------------------------ | ------- | ------------ | -------- | ------------- | ---------------- | ------------ | --------- | -------------- | -------------------- |
| Current | WCPM 80, accuracy 85, fluency 65, 3 tries, gaps 15 pts / 25% | 100%    | 50%          | 0%       | 100%          | 50%              | 100%         | 83%       | 1.17           | 0                    |

First attempts, best of the two scorers:

| Metric   | Threshold | P10 | P25 | P50 | P75 | P90 | Below threshold |
| -------- | --------- | --- | --- | --- | --- | --- | --------------- |
| WCPM     | 80        | 115 | 132 | 156 | 166 | 177 | 9%              |
| Accuracy | 85        | 90  | 92  | 94  | 97  | 97  | 9%              |
| Fluency  | 65        | 89  | 90  | 93  | 97  | 99  | 9%              |

Share of results flagged by mismatch limits (other rules: current; target 10%-25%):

| Accuracy gap (rows), WCPM gap (columns) | 15%  | 20%  | 25%  | 30%  | 35%  | 40%  |
| --------------------------------------- | ---- | ---- | ---- | ---- | ---- | ---- |
| 10 pts                                  | 100% | 100% | 100% | 100% | 100% | 100% |
| 12.5 pts                                | 100% | 100% | 100% | 100% | 100% | 100% |
| 15 pts                                  | 100% | 100% | 100% | 100% | 100% | 100% |
| 17.5 pts                                | 100% | 100% | 100% | 100% | 100% | 100% |
| 20 pts                                  | 100% | 100% | 100% | 100% | 100% | 100% |
| 25 pts                                  | 100% | 100% | 100% | 100% | 100% | 100% |

No pair of mismatch limits in the sweep gives 10-25% flagged; look at the flag reasons first.

## Test 3 (B2, The Night Shift): 1 result

Fewer than 10 results: read the rates as a rough guide only.

| Rules   | Values                                                        | Flagged | accuracy_gap | wcpm_gap | verdict_split | unreliable_input | Parts passed | First try | Tries per part | Retries not recorded |
| ------- | ------------------------------------------------------------- | ------- | ------------ | -------- | ------------- | ---------------- | ------------ | --------- | -------------- | -------------------- |
| Current | WCPM 100, accuracy 88, fluency 70, 2 tries, gaps 15 pts / 25% | 100%    | 100%         | 0%       | 100%          | 0%               | 100%         | 100%      | 1.00           | 0                    |

First attempts, best of the two scorers:

| Metric   | Threshold | P10 | P25 | P50 | P75 | P90 | Below threshold |
| -------- | --------- | --- | --- | --- | --- | --- | --------------- |
| WCPM     | 100       | 108 | 108 | 129 | 134 | 134 | 0%              |
| Accuracy | 88        | 94  | 94  | 96  | 96  | 96  | 0%              |
| Fluency  | 70        | 81  | 81  | 92  | 95  | 95  | 0%              |

Share of results flagged by mismatch limits (other rules: current; target 10%-25%):

| Accuracy gap (rows), WCPM gap (columns) | 15%  | 20%  | 25%  | 30%  | 35%  | 40%  |
| --------------------------------------- | ---- | ---- | ---- | ---- | ---- | ---- |
| 10 pts                                  | 100% | 100% | 100% | 100% | 100% | 100% |
| 12.5 pts                                | 100% | 100% | 100% | 100% | 100% | 100% |
| 15 pts                                  | 100% | 100% | 100% | 100% | 100% | 100% |
| 17.5 pts                                | 100% | 100% | 100% | 100% | 100% | 100% |
| 20 pts                                  | 100% | 100% | 100% | 100% | 100% | 100% |
| 25 pts                                  | 100% | 100% | 100% | 100% | 100% | 100% |

No pair of mismatch limits in the sweep gives 10-25% flagged; look at the flag reasons first.

## Test 4 (C1, The Mapmaker's Problem): 0 results

No finished results yet.
