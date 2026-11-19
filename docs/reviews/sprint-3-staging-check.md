# Sprint 3 check: a full test on staging

One full run of test 2 (B1, 6 sentences, 8 steps) on staging on 2026-11-12, 00:59-01:06 UTC, by the owner, with the real Deepgram, Azure and Gemini. Read from staging D1 (`attempts`, `test_results`, `usage_daily`, `metrics_hourly`). Some attempts were read badly on purpose.

## Result

| Check                                    | Target                                            | Measured                                                                                     |      |
| ---------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---- |
| Scoring time per attempt (`duration_ms`) | P95 under 12 s for a 30 s recording               | P95 9.3 s over 12 attempts (nearest rank); the two full reads of about 32 s: 8.8 s and 8.5 s | Pass |
| Errors                                   | none                                              | 0 server errors, 0 provider errors, 51 provider calls in the two hours                       | Pass |
| Speech minutes                           | about 8 per test with retries (TRD §11)           | 2.7 minutes, with 6 retries                                                                  | Pass |
| Cost of the test                         | about $0.15 per test (TRD §11: $15 for 100 tests) | about $0.08: Azure about $0.06, Deepgram about $0.01, Gemini (24 calls) about $0.01          | Pass |
| Finalize                                 | one result, same on reload                        | WCPM 145, accuracy 89.9, fluency 90.5; agreement 86.2; `needs_review`                        | Pass |

## Attempts

| Step | Try | Passed | ms   | Deepgram WCPM / acc / flu | Azure WCPM / acc / flu / completeness | Flags                          |
| ---- | --- | ------ | ---- | ------------------------- | ------------------------------------- | ------------------------------ |
| 1    | 1   | yes    | 4419 | 112 / 90 / 81             | 132 / 92 / 99 / 100                   | --                             |
| 2    | 1   | yes    | 4123 | 147 / 90 / 62             | 148 / 87 / 94 / 88                    | verdict_split                  |
| 3    | 1   | yes    | 5029 | 168 / 94 / 84             | 177 / 91 / 92 / 98                    | --                             |
| 4    | 1   | yes    | 8161 | 156 / 98 / 91             | 155 / 96 / 95 / 100                   | --                             |
| 5    | 1   | yes    | 9181 | 166 / 95 / 83             | 166 / 95 / 93 / 96                    | --                             |
| 6    | 1   | yes    | 8763 | 149 / 97 / 87             | 150 / 95 / 89 / 97                    | --                             |
| 7    | 1   | no     | 9309 | 0 / 0 / 0 (nothing heard) | 0 / 0 / 0 / 0                         | unreliable_input               |
| 7    | 2   | no     | 3930 | 137 / 90 / 12             | 123 / 12 / 99 / 12                    | accuracy_gap, unreliable_input |
| 7    | 3   | no     | 4693 | 142 / 93 / 13             | 153 / 14 / 100 / 15                   | accuracy_gap, unreliable_input |
| 8    | 1   | no     | 2777 | 115 / 96 / 2              | 101 / 2 / 100 / 2                     | accuracy_gap, unreliable_input |
| 8    | 2   | no     | 3518 | 129 / 88 / 11             | 153 / 14 / 100 / 15                   | accuracy_gap, unreliable_input |
| 8    | 3   | yes    | 8483 | 169 / 98 / 91             | 166 / 96 / 89 / 99                    | --                             |

## Findings

1. **The read-in-full rule (option D) works on real reads.** Steps 7 and 8, tries 2-3 and 1-2, read only the first sentence. Best-of alone would have passed them: Deepgram accuracy 88-96 and Azure fluency 99-100, because neither metric counts the missing text. Azure completeness (2-15) and Deepgram similarity failed them, as intended.
2. **A silent recording counts as a try.** Step 7, try 1: neither scorer heard a word. It used one of the 3 tries, 9.3 s, about 30 s of speech budget and 4 provider calls. Gemini's feedback was right ("your reading was not recorded"), but it highlighted 8 words that were never read. Proposed: when both scorers hear no words, return "We could not hear you" without counting or saving the try. Needs an owner decision.
3. **Unread words are highlighted.** On the partial reads, the highlights are words from the sentences that were not read (for example "vegetables", "kitchen"). The feedback text itself says to read the whole text. Same family as finding 2: highlights should only come from words that were read.
4. **One bad try makes the whole result `needs_review`.** The flags from the failed tries carry over to the result, as specified (T3.7: any step flag). Expect many real results in the review queue.
5. **Scoring time grows with the text,** from about 4 s for one sentence to about 9 s for the whole story. Gemini runs after both scorers, so it adds to every attempt; it is the first place to save time if needed.
