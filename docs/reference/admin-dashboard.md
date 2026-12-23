# Admin Dashboard Reference

Page-by-page catalog of the admin dashboard. Each section maps a sidebar entry to the controls and data it surfaces.

For task-oriented walkthroughs ("how do I…?") see [`../guides/conducting-studies.md`](../guides/conducting-studies.md). For team and account management at the project level, see [`../guides/admin-management.md`](../guides/admin-management.md).

---

## Sidebar layout

The dashboard is scoped to a single study at a time. The active study is selected via the study switcher; the active project is selected via the project switcher.

| Page | Path | Purpose |
| ---- | ---- | ------- |
| Overview | `/app/{projectSlug}/studies/{studySlug}` | Study state, headline counts, recent activity |
| Design | `/app/{projectSlug}/studies/{studySlug}/design` | Study configuration (7 tabs) |
| Recruitment | `/app/{projectSlug}/studies/{studySlug}/recruitment` | Access links, per-link usage |
| Data | `/app/{projectSlug}/studies/{studySlug}/data` | Participant table, charts, individual sessions, exports |
| Analysis | `/app/{projectSlug}/studies/{studySlug}/analysis` | Factor analysis runs, scree plot, results tabs |
| Members | `/app/{projectSlug}/members` | Project-level: invitations, roles, removal |
| Account | `/app/{projectSlug}/account` | Account settings, 2FA |

The `/admin/...` paths are legacy redirects retained for old bookmarks only; they rewrite to the canonical `/app/...` routes above.

A **Memos** drawer is available on every study and concourse page via a toolbar icon (see [Memos](#memos)).

---

## Overview

| Element | Notes |
| ------- | ----- |
| State badge | Draft / Active / Paused / Closed / Archived. |
| Participant count | Total starts and submissions. |
| Recent activity | Last submissions chronologically. |
| Quick actions | Shortcuts to Design, Recruitment, Data. |

---

## Design

Seven tabs.

### General

| Field | Notes |
| ----- | ----- |
| Slug | Globally unique across all studies (column-level unique constraint). Editable in Draft. |
| Default language | ISO 639-1 fallback locale. |
| Study state | One of Draft, Active, Paused, Closed, Archived. State transitions are constrained (see below). |
| Show statement codes | Toggles `S1`, `S2`, … visibility on cards. |
| Randomize statements | Per-session deterministic shuffle. |

State transitions:

| From | To | Constraints |
| ---- | -- | ----------- |
| Draft | Active | Validation must pass (`POST /api/admin/studies/{slug}/validate`). |
| Active | Paused | Allowed any time; halts new submissions. |
| Paused | Active | Allowed any time. |
| Active / Paused | Closed | Definitive end of collection; exports remain. |
| Closed | Archived | Long-term storage state. |
| Archived | (deleted) | Superuser only, via `DELETE /api/admin/studies/{slug}`. |

### Presort, Postsort

Survey field types: `text`, `textarea`, `number`, `select`, `radio`, `checkbox`, `date`, `email`, `rating`, and `text_audio` (audio-recording field; surfaced in the post-sort UI when S3 audio storage is configured).

Per-question features: localized labels and placeholders, required validation, conditional visibility (`equals`, `not_equals`, `contains`, `greater_than`, `less_than`), drag-to-reorder.

### Instruction

Markdown editor for the welcome page, condition of instruction, and consent text. Rendered with DOMPurify XSS protection.

### Grid & Q-Set

| Control | Notes |
| ------- | ----- |
| Grid columns | Editable score and capacity per column. Sum of capacities must equal statement count. |
| Symmetry lock | Enforces symmetric capacities (e.g. `-3` capacity equals `+3`). |
| Statements list | Add / edit / remove statements. Each statement has a code and per-language translations. |

Once the study is Active, grid and statements become read-only. Translations and metadata remain editable.

### Branding

Logo URL, accent colour, primary colour, partner logos. See [`study-configuration-format.md`](study-configuration-format.md#branding-object) for the field schema.

### Interface

Customizes participant-facing wording: navigation/button labels, terminology (`ui_labels`), methodology tips, and per-step help text (`step_help`). (No interaction-mode or interface-style toggle exists.)

### Import / Export

| Action | Notes |
| ------ | ----- |
| Export configuration | JSON; excludes participant data. Filename `{slug}_config_{YYYYMMDD}.json`. |
| Import study | Validates JSON via `POST /api/admin/studies/validate-import`, then creates a new DRAFT study with an editable slug. |
| Test run | Opens the participant view with `?mode=test` in a tab of its own, in the language being edited, loading the current draft from local storage. Consent, progress, drafts, audio and submit are all short-circuited locally; nothing reaches the backend. Disabled until the checklist is complete. |

---

## Recruitment

| Control | Notes |
| ------- | ----- |
| Create link | Three types: public (unlimited), individual (single-use token), limited (capped uses). |
| QR code | Generated per link for printed materials. |
| Per-link usage | Each link shows its own Started and Submitted counts. |
| Revoke | `DELETE /api/admin/recruitment/links/{link_id}`. |

---

## Data

### Participant table

Columns: anonymous ID, status, submission timestamp, duration, language, device type, discard status. Searchable and sortable; pagination is server-side.

### Charts

- Submissions timeline (daily counts).
- Device breakdown (desktop / mobile / tablet).

### Participant detail

Click any row to open the inspector (four tabs: Session Metadata, Pre-Sort, Q-Sort Grid, Post-Sort).

| Tab | Content |
| --- | ------- |
| Session Metadata | Device, browser, language, IP-hash, durations, timestamps. |
| Pre-Sort | Presort answers (audio playback when present). |
| Q-Sort Grid | Reconstructed Q-grid (`GridSort` in read-only mode). |
| Post-Sort | Postsort answers + card comments (audio playback when present). |

### Discard / restore

Discarding a participant lets you record an optional reason. Discarded rows are excluded from analysis and exports but are preserved for audit.

### Test runs

Sessions opened with Test run never reach the database: the frontend short-circuits every write, and the end screen shows no confirmation code. The Data page therefore never lists a test.

### Exports

| Format | Endpoint | Notes |
| ------ | -------- | ----- |
| CSV (wide) | `/export/csv` | One row per non-discarded participant. |
| PQMethod | `/export/pqmethod` | `.dat` + `.sta` ZIP. Completed only. |
| R-Kit | `/export/r-kit` | CSV + auto-generated `qmethod` script. |
| Research package | `/export/package` | All formats + codebook + metadata. |
| Single participant CSV | `.../participants/{id}/export/csv` | |
| Single participant JSON | `.../participants/{id}/export/json` | |
| Single participant audio | `.../participants/{id}/export/audio` | ZIP. |

See [`../guides/data-export.md`](../guides/data-export.md) for the workflow.

---

## Analysis

### Scree plot

Eigenvalues with a Kaiser reference line at `λ = 1`. Source: `GET /api/admin/studies/{slug}/analysis/eigenvalues`.

### Configuration

| Setting | Values | Notes |
| ------- | ------ | ----- |
| Extraction | PCA / Centroid | Centroid follows Brown 1980. |
| Number of factors | Integer | Default suggested from Kaiser criterion. |
| Rotation | Varimax / None | Varimax uses Kaiser normalization. |

### Flagging

A new analysis flags sorts automatically: significance at `1.96 / sqrt(n_statements)`, plus dominance (highest loading on a single factor).

To flag by hand, open a result, go to **Overview → Loadings** and click **Adjust flags**. Click a loading to flag that participant on the factor, and again to remove the flag. **Run again with these flags** creates a new result with the same extraction, number of factors and rotation; the original is kept. There is no bootstrap for flags set by hand: it flags each resample automatically, so it would describe other factors. Viewers cannot do this. The run is refused, with the participant's code, if a flagged participant has since been discarded. If the loadings have changed since the original result, for example because a response came in, the new result carries a warning asking you to check the flags.

### Explorer panel

Diagnostic block surfaced at the top of the Analysis page. Source: `POST /api/admin/studies/{slug}/analysis/preview-range`.

- **Eigenvalue / variance preview** for a configurable factor-count range (range starts at 2; default `2..min(6, max factors)`, capped at 8 by the backend), so you can scan how variance breaks down without committing to a full run per candidate.
- **Cumulative variance** and **scree-line context** alongside the Kaiser λ = 1 reference.
- **Recommended factor count** based on the Kaiser criterion, with a manual override that drives the next run.

### Results tabs

| Tab | Content |
| --- | ------- |
| Loadings | Participant × factor loadings, with significance highlighting and **Adjust flags**. |
| Factor Arrays | Composite Q-sort per factor (weighted z-scores of flagged participants). |
| Statements | Z-scores, factor positions, distinguishing/consensus classifications at p < 0.05, 0.01, 0.001 (Standard Error of Differences). |
| Characteristics | Eigenvalues, variance explained, composite reliability (Spearman-Brown), factor correlation matrix. |

### Compare

When two analysis runs exist, the Compare bar aligns them via Tucker φ congruence (computed client-side; see `src/frontend/src/utils/tuckerPhi.ts`).

- **φ matrix**: pairwise congruence between factors of the two runs.
- **Aligned arrays**: factors of the second run reordered + sign-flipped to maximise congruence with the first.
- **Delta columns**: per-statement difference between aligned arrays.

Use it to check that two runs produce the same factor structure after a perturbation: a different N, a switch in rotation, or a manual flag override. Threshold rule of thumb: φ ≥ 0.95 = identical, 0.90 ≤ φ < 0.95 = equivalent, φ < 0.90 = the perturbation mattered.

### Factor canvas

A focus-mode view for one factor at a time. The factor array sits on the left; a **voices panel** on the right pulls participant material for the highest-loading flagged participants — post-sort comments, audio playback, distinguishing statements at the column extremes — that you can pin onto the canvas to ground each interpretive claim in specific participant voices. Comments and recordings are individual responses, so only Owners and Members see them; a Viewer sees the results without them. Per-factor researcher notes save back to the run.

Each run is persisted to the audit trail (`AnalysisRun`); past runs are accessible from the history panel and can be reloaded or deleted. Notes on a run are editable; results are immutable.

Discarded participants are excluded automatically. Minimum: 2 non-discarded participants.

---

## Memos

A drawer of structured notes attached to a parent (study or concourse), available on every admin page of that parent via a toolbar icon. Source: `GET /api/admin/{studies|concourses}/{id}/memo` and related endpoints.

### Entries

A memo is a list of titled entries, each with a markdown body (up to 10 000 chars). Entries are reorderable and may be added or deleted by any project member with edit rights. The drawer remembers position and read state per user.

### Threaded comments

Each entry has a comment thread. Comments support `@user` mentions stored as a `mentions: int[]` array on the comment; mentioned users see an unread badge on the toolbar icon until they open the drawer. Comments can be marked **resolved** (resolution is reversible) or soft-deleted.

### Templates

The **Methodology memo** template appears as a dedicated entry on the Study Designer toolbar, so you can log design decisions next to the controls that produced them. Source: `GET /api/admin/memo/templates`.

### Export

Memos are included in the Research Package export. See [Data Export](../guides/data-export.md).

---

## Members

Project-scoped page (path: `/app/{projectSlug}/members`). Lists project members with their role and supports invitations and removals. Source: `GET /api/admin/projects/{slug}/members`.

### Member table

| Column | Notes |
| ------ | ----- |
| Member | Name + email; current user marked. |
| Role | `Owner` / `Member` / `Viewer` (see [API roles](api.md#roles)). Editable inline by Owners via a select. |
| Actions | Remove member (Owners only; cannot self-remove). |

### Invitations

The **Invite member** dialog accepts an email and role. It always returns and displays a shareable invitation link in a confirmation dialog, and additionally attempts to email the invitee (the email is silently skipped — with a server-side warning — when SMTP is not configured). Pending invitations are listed alongside the member table.

This page replaces the previous embedded members list inside Project Settings.

---

## Account

Email, full name, password change.

### 2FA (TOTP)

`Setup 2FA` → scan the provisioning QR with an authenticator app → enter the 6-digit code to enable. Disabling requires the current password.

---

## Keyboard shortcuts

| Shortcut | Action |
| -------- | ------ |
| `Cmd+K` / `Ctrl+K` | Command menu (quick navigation across studies, projects, actions). |
