# Privacy notice states, validation and publication gate

Status: IMPLEMENTED — the state machine and publication gate are in the code; the notice text itself still requires the controller's legal review.
Scope: how SiteAssistant decides whether a privacy or cookie notice may be shown, and in what form.

## The problem this solves

A notice rendered from configuration can be in three very different conditions, and the software
currently distinguishes only two: configured and not configured (`server/privacy.mjs`, `configured`).
A configuration that is technically complete — controller name, address, contact, legal bases — would be
published as if it were final. It is not: completeness is not approval.

The distinction is not cosmetic. A notice that looks final but has never been reviewed is worse than an
honest "not yet available", because it tells users something the operator has not actually verified.

## Three states

The configuration carries an explicit state. Absence of the field means `example`: silence never
publishes anything.

| State | Meaning | HTTP | Rendered |
| --- | --- | --- | --- |
| `example` | Sample or incomplete configuration. Not a notice. | 503 | Neutral "Notices not configured" page. It does not list the missing fields; the operator checks the state with `npm run privacy:check`. |
| `pending-legal-review` | Complete per Article 13, not yet approved by the controller. | 200 + `X-Robots-Tag: noindex` | Full notice, with a persistent banner: pending legal review, not a final notice |
| `approved` | Complete and explicitly approved by the controller. | 200 | Full notice, with version and update date |

`approved` additionally requires `approvedBy`, `approvedAt` and `reviewRef` (the reference of the legal
review that backed the approval). A state without them falls back to `pending-legal-review`, never to
`approved`.

## Notice scope

The state says whether a notice may be published. The scope says **which notice** is published, because
the software ships two different narratives from one renderer (`server/privacy.mjs`, `noticeScope()`):

| `notice.scope` | Narrative | Rendered text |
| --- | --- | --- |
| `demo` | The public demonstration | Demo scope note, synthetic site records, demo warnings, the dated state of the demo instance |
| `instance` | A self-hosted installation | Generic installation scope, operational (not synthetic) site records, controller duties, provider and retention rows as configured |
| absent | `instance` | Same as `instance`: silence is the safe default |

Absence of the field defaults to `instance`, not to `demo`, so an operator who copies
`config/privacy.example.json` never publishes the demo narrative by accident. Any other value — an
unknown string, a capitalised variant, a number, `null`, an array — fails validation closed: the state
becomes `example` with reason `unknown-scope`, the pages answer 503 and onboarding stays closed. The
scope selects text, it never grants publication on its own.

The controller must not publish demo text for an instance, and must not publish installation text for the
demo: neither narrative is a legal approval. The `instance` text deliberately states no dated claim and
does not call the records synthetic; the AI paragraph names the default-off state and the per-site
toggle, and requires the controller to document the provider, its transfers and its safeguards before
activation. Retention refers to the configured rows and to the privileged manual maintenance that exists
today, not to a demo-specific period: audit retention and backups are decisions of the controller and of
the installation operator.

`config/privacy.demo.json` declares `notice.scope: "demo"` and `config/privacy.example.json` declares
`notice.scope: "instance"`. Both stay in the `example` state and publish nothing.

## Required fields (Article 13 checklist)

A notice is *complete* only when every item below is present. The validation reports the **names** of the
missing items, never their values, so an incomplete page cannot leak configuration content.

- controller: name and a contactable address, or the documented alternative chosen by the operator;
- privacy contact: a syntactically valid address, not on a reserved domain (`example`, `invalid`,
  `localhost`) once the state is above `example`;
- purposes: at least one, each with its legal basis;
- legal bases: at least one, non-empty;
- recipients and processors: each service with name, purpose, role, location;
- transfers outside the EEA: declared per service, including "none declared" as an explicit value;
- retention: each category with a period and a basis;
- rights: the data subject rights section present;
- complaint authority: present;
- version and `updatedAt`.

Placeholder detection is structural, not textual: the check verifies presence, type and plausibility of
each field. Reserved domains are rejected because they cannot receive mail, not because of the word used.

## Self-hosted installations

`PRIVACY_CONFIG_FILE` already allows an operator to point at a configuration outside the repository.
That stays the mechanism: no new module, no parallel system.

The repository keeps a synthetic example only. The public demo's real configuration lives outside the
source tree, injected at deploy time, so the controller's name, postal address and personal contact
details are never committed. The tracked demo notice pages do publish the demo contact mailbox used for
demo and data-rights requests: that is a published contact channel, not the controller's identity. A
negative assertion in `tests/privacy-notice.test.mjs` keeps that mailbox and the controller's name out of
the shipped client assets; it guards the client bundle, not the whole repository. A self-hosted
installation inherits nothing from the demo: if it does not provide its own configuration, its state is
`example` and it publishes no notice.

## Onboarding gate

Publishing a notice and opening onboarding are different decisions. The notice pages answer from
`validatePrivacyNotice()`; onboarding answers from `onboardingNotice(config, env)` in
`server/privacy.mjs`, which is stricter on purpose.

| Notice condition | `/privacy`, `/cookie-policy` | Invitation create/reissue/retry, activation |
| --- | --- | --- |
| `example` or incomplete | 503, not configured | 503 `PRIVACY_NOTICE_UNAVAILABLE` |
| `pending-legal-review` | 200, review banner, `noindex` | 503 `PRIVACY_NOTICE_UNAVAILABLE` |
| `approved` without `PRIVACY_NOTICE_URL` | 200 | 503 `PRIVACY_NOTICE_UNAVAILABLE` |
| `approved` with a non-HTTPS or unparsable URL | 200 | 503 `PRIVACY_NOTICE_UNAVAILABLE` |
| `approved`, versioned, HTTPS `PRIVACY_NOTICE_URL` | 200 | Allowed |

`onboardingNotice` returns `approved: true` only when the notice is complete, its state is exactly
`approved`, `notice.version` is non-empty, and `PRIVACY_NOTICE_URL` parses as an `https:` URL. The
result also carries the accepted `url`, the configured `version` and the validation `state`, so callers
do not reinterpret the configuration themselves.

The gate is applied at the entry points that collect identity data or send mail: invitation creation over HTTP, the `retry` and `reissue` commands of the invitation CLI, and both
activation paths (`GET /attiva` and `POST /api/auth/activate`). The legacy public access-request endpoints (`POST /api/auth/request` and `GET`/`POST /api/auth/request/decide`) are not part of this gate: they are disabled in code and always answer 403 `ACCESS_REQUESTS_CLOSED` before the notice state is read; `ACCESS_REQUESTS_OPEN` is an inert forbidden legacy flag and access is invite-only. A blocked request answers 503 before
the body or the token is read, so it creates no row, sends no mail and leaves the invitation unused; the
activation page shows the IT/EN explanation and never the password form. `list` and `revoke` in the CLI
remain available, because revoke is a safety action and not onboarding.

Existing users are not affected: login, password recovery and password reset keep working under the
existing policy, whatever the notice state. Nothing here approves a notice. Approval is a human act
recorded in `approvedBy`, `approvedAt` and `reviewRef`; this gate only refuses to collect new data or
send onboarding mail while that approval and its public HTTPS address are missing.

When the optional acknowledgement checkbox on the activation page is used, the
`privacy_notice_acknowledged` event records `notice_url`, `source: "activation"` and `notice_version`:
the version of the approved notice the page displayed, so a later change of text can be traced to the
version the person actually saw. The version is taken from the validated configuration, never from the
request, and the event exists only when a notice is published. Acknowledgement is not consent and not
acceptance of terms, and activation succeeds without it. Re-acknowledgement for existing users is not
implemented in this slice (residual H3-3b).

## What this does not do

- It does not make a notice legally correct. Approval is a human act, recorded in `approvedBy`,
  `approvedAt` and `reviewRef`.
- It does not decide whether a consent banner is needed. Today no non-essential storage is in use; if
  that changes, consent needs its own design, with prior blocking and withdrawal.
- It does not replace the review of the text. It only stops unreviewed text from being presented as final.

## Tests

- state resolution: absent state means `example`; `approved` without approval metadata degrades to
  `pending-legal-review`;
- scope resolution: `demo` keeps the demo narrative; `instance` renders generic installation text with no
  demo or synthetic-data wording; absent scope renders `instance`; an unknown or non-string scope is
  `example`/not publishable;
- acknowledgement records `notice_url`, `notice_version` and `source`, and only with a published notice;
- missing-field reporting: names listed, no values echoed;
- reserved-domain contact rejected above `example`;
- `pending-legal-review` renders the banner and sets `X-Robots-Tag: noindex`;
- onboarding is blocked with 503 `PRIVACY_NOTICE_UNAVAILABLE` for `example`, `pending-legal-review`,
  `approved` without `PRIVACY_NOTICE_URL` and `approved` with a non-HTTPS URL, leaving no row, no mail
  and an unused invitation token;
- onboarding proceeds only with a complete, approved, versioned notice and an HTTPS notice URL;
- `approved` renders version and update date, no banner;
- Italian and English are generated from the same configuration and expose the same sections;
- no controller name or personal address in the shipped client assets; the demo notice pages publish only
  the demo contact mailbox, and the count of published addresses is fixed by a test.
