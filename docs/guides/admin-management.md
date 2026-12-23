# Admin and Team Management

How to manage accounts, research teams, and study permissions in a Qualis instance.

For initial bootstrap of the first admin account on a fresh deployment, see [`deployment.md`](deployment.md). For the page-by-page UI catalog, see [`../reference/admin-dashboard.md`](../reference/admin-dashboard.md).

---

## Create an account

A superuser creates an account from **Admin → Users → Invite user**. Qualis generates a single-use link, valid for 7 days, and the person chooses their own password when they open it. With SMTP configured the link is emailed; without SMTP it is shown on screen and the admin sends it.

---

## Account security (2FA)

Researchers are strongly encouraged to enable Two-Factor Authentication (TOTP).

1. Open **Profile → Two-Factor Authentication**.
2. Click **Setup 2FA**.
3. Scan the QR code with an authenticator app (Google Authenticator, Authy, Bitwarden, …).
4. Enter the 6-digit code to activate.

Once enabled, login takes the password first, then the TOTP code. To disable, you must re-enter the current password.

**2FA login channel.** After entering the password, the user is prompted for the 6-digit code from their authenticator app (TOTP).

**Lost authenticator (self-serve recovery).** If a user loses access to their authenticator app, they can initiate a 2FA disable flow from the login screen. A time-limited link (15 minutes by default) is sent to their registered email address. Opening the link disables 2FA on the account without admin involvement. A platform superuser can also manually clear a user's TOTP from the admin Users page (`POST /api/admin/users/{id}/reset-totp`), removing their second factor; this does not bump `password_changed_at` or revoke existing sessions. Email *verification*, by contrast, remains email-only — admins cannot mark an email verified through the admin UI.

## Email verification

When `EMAIL_VERIFICATION_REQUIRED` is enabled and SMTP is configured, new accounts must verify their email address before logging in. A verification link is sent on sign-up and can be resent from the login screen. Admins cannot manually verify a user's email — the flow is email-driven. In environments without SMTP, verification is automatically skipped (accounts are immediately active).

---

## Manage study teams

Project Owners can invite collaborators and set their role from **Project settings → Members**.

### Invite

1. Enter the collaborator's email.
2. Choose a role (**Member** or **Viewer**).
3. Click **Create & send invitation**.

Qualis generates a unique registration link. If SMTP is configured, the user receives an email; otherwise, the link is shown in the dashboard for manual sharing.

A person who already has an account signs in from the link, then clicks **Join project**; nothing is granted before that click. For a new user, the link pre-fills the registration form; access is granted once the account is created.

An account invited without a project (by a superuser, from the Users page) signs in on the researcher hub. With no project yet, the hub offers **New project**: the person creates their own project there and becomes its Owner. Project pages stay closed to them until they own or join a project.

The sign-in email address is case-sensitive. An account created from **Invite user** is stored in lowercase, so the person signs in with the lowercase address, whatever case the admin typed. An account invited from a project keeps the case entered at invitation, and the person must type it the same way.

### End of a collaboration

When someone leaves, **deactivate** the account from the Users page rather than deleting it. Deactivation keeps their work and their place in the project history. Deleting a user whose account is the Owner of a project is refused (the error lists the project slugs): delete those projects first, or deactivate the account instead.

### Roles

Project membership maps to study-level capability as follows:

| Capability | Owner | Member | Viewer |
| ---------- | :---: | :--------: | :----: |
| View configuration | ✓ | ✓ | ✓ |
| Update text / translations (Draft only) | ✓ | ✓ | — |
| Update structure (Draft only) | ✓ | ✓ | — |
| Change study state | ✓ | ✓ | — |
| Read individual responses, comments and recordings | ✓ | ✓ | — |
| Export study data | ✓ | ✓ | — |
| Manage project members | ✓ | — | — |
| Delete study [^delete] | ✓ | — | — |

[^delete]: Requires study Owner role **and** platform superuser, and the study must already be **Archived**.

Project Owners automatically have Owner-level access on every study in their project. Project deletion (separate from study deletion) is also Owner-only and requires the project to contain no studies.

For the role checks at the API level (and the equivalent endpoints), see [`../reference/api.md`](../reference/api.md).

---

## Study lifecycle

Studies progress through five states. The full transition rules are in [`../reference/admin-dashboard.md#general`](../reference/admin-dashboard.md#general); a quick summary:

| State | Public access | Editing |
| ----- | ------------- | ------- |
| Draft | None | Full structural editing. |
| Active | Open via recruitment links | Collection-window dates (start/end) only. Translations, grid, and statements are locked — switch back to Draft to edit them. |
| Paused | Suspended | Same as Active. |
| Closed | Revoked | Same as Active. Exports remain available. |
| Archived | Revoked | None. Long-term storage; hidden from the active list. |

Use **Paused** rather than **Closed** to temporarily suspend public access without ending the study. Fixing a typo in a statement is not possible from Paused — switch the study back to **Draft** to edit statements or translations, then re-activate. Use **Closed** when data collection is definitively over.
