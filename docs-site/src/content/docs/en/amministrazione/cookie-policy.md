---
title: Technical cookie policy
description: Cookies in the reviewed SiteAssistant configuration, with name, duration, purpose, attributes and distinction from browser local storage.
---

> **Scope.** This page describes the reviewed application code and demo configuration; it does not certify every deployment's configuration and is not a legal assessment. The controller must check its reverse proxy, hosting and added services, which may introduce other cookies, and assess its own notice and consent obligations.

## Cookies used

The only application cookie in the reviewed code is `sa_session`.

| Name | Purpose | Duration | Attributes and content |
| --- | --- | --- | --- |
| `sa_session` | Authentication: carries an opaque random token linking the browser to a valid server-side session | `Max-Age=604800` seconds (**7 days**) when issued; at logout the server sends the same name with an empty value and `Max-Age=0` | `Path=/api`; `HttpOnly`; `SameSite=Lax`; `Secure` in production or on a request recognised as HTTPS. The browser keeps the bearer; the database keeps its SHA-256 hash |

No other entries have the `cookie` surface in the application storage manifest. No analytics, advertising, profiling or third-party tracking cookies are set in the verified scope. This technical verification excludes cookies that infrastructure or customisations outside the checkout may add.

## Cookie duration and session duration

The cookie's seven days match the absolute session limit, but **do not guarantee seven days of access**:

- the server rejects a session after **12 hours without authenticated activity**, even if the cookie has not expired;
- logout, revocation, account deactivation or restriction can end server-side validity sooner;
- deleting the browser cookie does not necessarily revoke the server session; signing out while online sends the revocation and the clearing cookie;
- `Path=/api` restricts transmission of the cookie to matching API routes; `HttpOnly` prevents browser JavaScript from reading it; `SameSite=Lax` and `Secure` behave as stated in the table, with `Secure` absent during an ordinary non-production local HTTP run.

## Browser storage that is not a cookie

The PWA also uses `localStorage`, `sessionStorage`, IndexedDB and Cache Storage for preferences, offline copies, its write queue and caches; an attachment uploaded offline may remain in IndexedDB until synchronisation, explicit discard or quarantine expiry. Invitation and reset bearers moved from the URL fragment into tab memory are not cookies. These mechanisms and their limits are described in [Privacy and deployment responsibilities](../privacy-responsabilita/) and the [deployment checklist](../privacy-checklist/): they do not count as additional cookies.

## Controller assessment

`sa_session` is necessary for the technical authentication function. The cookie's legal classification and any need for a banner, other notices or controls for non-essential tools remain the controller's assessment for the actual deployment. If analytics, advertising or other tools are introduced, this table and the relevant configuration must be updated before use.

The application-generated `/cookie-policy` page uses the same storage manifest for its configurable representation; this manual page does not replace it as the instance notice.

## Technical sources

Checked in the checkout on **2026-12-20**:

- `server/auth.mjs:9–11` — absolute and idle session TTLs;
- `server/auth.mjs:17,378–395,411–438` — random token, hash and session verification;
- `server/auth.mjs:397–408` — `Path=/api`, `HttpOnly`, `SameSite=Lax`, `Max-Age=604800` and the `Secure` condition;
- `server/http.mjs:685,770,793,838,1272,1285` — cookie issuance and clearing at logout;
- `app/storage-manifest.mjs:58–78` — single `cookie` entry, purpose, API path and declared duration;
- `app/storage-manifest.mjs:79` and subsequent manifest entries — local-storage mechanisms distinct from cookies.
