---
title: Exercising your rights — SiteAssistant demo
description: Procedure for access, rectification, erasure, restriction, objection and portability of personal data in the demo configuration, and how already-registered users are informed.
---

> **Document status.** Draft pending legal review (Lex), technical verification (Max) and controller approval before publication. Collection of new registrations remains blocked until the complete notice is published and the checks are passed.

## 1. Single channel

All data-rights requests (Arts. 15–21 GDPR) must be sent to **privacy@asassi.cloud**, the mailbox read by the controller for privacy, cookie and rights matters, accessible only to persons authorised by the controller.

## 2. Receipt and logging

1. Each request is logged with date of receipt, channel, type of right requested and the minimum identifying data needed.
2. The requester's identity is verified with the minimum additional information needed (e.g. correspondence from the email address associated with the account). Passwords or credentials are never requested.
3. The request is forwarded to the controller, who decides. **No automated agent decides on privacy requests**: responsibility lies with the controller.

## 3. Response times

- Response within **one month** of receipt.
- For complex or numerous requests, the deadline may be extended by **two months**, with notice to the data subject within the first month and the reasons.
- The request and its outcome are tracked; in case of a reasoned refusal (manifestly unfounded or repeated requests) the reasons are given along with the right to complain.

## 4. Rights handled

| Right | Art. | How it is fulfilled |
| --- | --- | --- |
| Access | 15 | Extract of the account's personal data and associated activity, in readable form |
| Rectification | 16 | Correction of inaccurate data (e.g. email, display name) |
| Erasure | 17 | Deletion of the demo account and associated data per the retention criteria; erasure is performed by the controller even without automation; residual copies in backups removed when the backup expires |
| Restriction | 18 | Temporary restriction of processing when accuracy or lawfulness is contested |
| Objection | 21 | Cessation of processing based on legitimate interest |
| Portability | 20 | Export of data provided by the data subject in a structured format, where technically applicable |

## 5. Already-registered users: acknowledgment, not consent

- For existing accounts the software records an acknowledgement when the operator-declared class is `substantial` (or is missing or unknown): access to data stays blocked until the person explicitly confirms the current version of the notice. `editorial` and `non_substantial` changes do not block use; `new_consent` needs separate, specific, revocable consent and is not recorded as a generic acknowledgement. The class and the `notice.consent` metadata (version and purpose declared by the operator or controller) are operator policy, not a legal approval or a declaration of compliance. Acknowledgements are kept in append-only tables and recorded in a **minimal, versioned** way (date, version of the text, channel), with transparency purposes under Art. 12 GDPR and legal basis **Art. 6(1)(f) GDPR** (legitimate interest in transparency and accountability, with documented balancing): **it is not consent**. Separate consent grants and withdrawals are kept in a distinct append-only table (`privacy_consent_events`) with version, purpose, decision, method, date/time and user; from the blocking screen or from Settings the person can withdraw consent, and withdrawal restores the block on data access.
- The distinction between acknowledgment and consent must be clear in the interface and in the texts: the notice checkbox does not count as consent for a separate processing purpose.

## 6. Complaint to the authority

Every rights-related communication states the right to **lodge a complaint with the supervisory authority** — in Italy, the Garante per la protezione dei dati personali (www.garanteprivacy.it).

See also the [demo privacy notice](../privacy-demo-informativa/).
