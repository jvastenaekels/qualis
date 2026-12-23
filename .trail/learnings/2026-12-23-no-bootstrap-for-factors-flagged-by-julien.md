---
title: "No bootstrap for factors flagged by hand, and closest factors are paired first when comparing two results"
author: Julien
date: 2026-12-23
branch: fix/lot4-analysis
cost: { minutes: 67, tokens: 674600 }
id: l-162ca8f6
scope: repo
status: active
src: agent
touches:
  - docs/reference/admin-dashboard.md
  - openapi.json
  - src/backend/app/schemas/analysis.py
  - src/backend/app/services/analysis_run_service.py
  - src/backend/app/services/analysis_service.py
  - src/backend/tests/integration/test_analysis.py
  - src/frontend/openapi.json
  - src/frontend/public/locales/de/admin.json
  - src/frontend/public/locales/en/admin.json
  - src/frontend/public/locales/es/admin.json
---

## Decided

- A result whose sorts were flagged by hand gets no bootstrap error bars, and says so in its warnings. Confirmed by Julien on 2026-12-23.
- When two results are compared, the most similar factors are paired first, and a factor that no sort defines is left out.
- When hand-set flags are run again and the loadings are no longer those they were chosen on, the caution is written into the result, not shown as a passing message: "factor 1" can be another factor once a response came in or left.

## Tried and ruled out

- Showing the usual bootstrap beside hand-flagged factors. It flags each resample automatically, so it describes other factors: up to 14 of 30 z-scores fell outside their own 95% interval, against 0 with automatic flags.
- Making the bootstrap follow the hand flags. Possible, but not done: with one or two sorts kept by hand, the resampled error tends to zero and reads as certainty.
- Pairing factors in their order, each taking the best one left. A factor without a counterpart took another's twin, and every difference shown was then wrong.

## Watch out

- To compare with R's qmethod, turn the factors the same way first. R leaves some factors reflected, Qualis does not; without that, the consensus lists look different in 12 of 36 configurations when only 2 really are, both on a value at the threshold.
- A comparison noted down before this change may read differently.

In the code: `_run_bootstrap` and `_warn_if_flags_were_chosen_on_other_loadings` in `src/backend/app/services/analysis_run_service.py`; `matchFactorsByPhi` in `src/frontend/src/utils/tuckerPhi.ts`; request field `flags_run_id`.
