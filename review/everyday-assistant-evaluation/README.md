# Everyday assistant evaluation
Manual, offline scoring only. Run `python3 evaluate.py < observations.json` and
`python3 -B -m unittest -v`. Scoring compares a frozen case plan with manually
recorded outcomes. Keep case oracles and raw evidence outside the input; use
opaque reference IDs only. An independent reviewer marks criteria_met only
after verifying the answer, exact supporting passage for a sourced factual
claim, relevance/clarity, actual requested artifact or verified graceful limit
against the frozen oracle. A candidate statement is not independent evidence.
A live observation means a human recorded the actual run; the tool does not
authenticate that label, open evidence or run any software. Do not combine
fixture and live denominators. Verified correctness is correct ÷ verified;
verified coverage is verified ÷ planned; abstentions are counted separately.
Zero verified is no evidence, not perfect accuracy. Missing required evidence
is unverified, never a pass.
