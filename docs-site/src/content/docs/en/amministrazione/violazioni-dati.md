---
title: Personal data breach procedure
description: Operational procedure to detect, contain, assess and record a personal data breach in an independent SiteAssistant deployment, with notification to the Garante or ICO where applicable.
---

> **Status and limits.** This is a documented procedure for the organisation operating the deployment, not an automatic product feature, compliance certification or legal advice. The controller must approve it with its privacy, legal and security contacts, identify contacts and competent authorities, and test it through exercises before using real data. Completeness of this page does not demonstrate the deployment's GDPR or UK GDPR compliance.

## 1. Activation and responsibilities

Anyone receiving a report must pass it promptly to the technical incident lead and the controller, without forwarding personal content more than necessary or putting real data in public issues or channels. The controller assigns an internal identifier, an owner and a chronological record, involving the DPO or privacy adviser where applicable and the suppliers concerned.

| Role | Operational task |
| --- | --- |
| Reporter | Preserve the original report and state when and how it was discovered, without independently conducting intrusive checks. |
| Technical lead | Coordinate containment, evidence collection, recovery and checks with administrators and suppliers. |
| Controller | Decide risk assessment, notifications and communications with competent advisers; approve closure. |
| Any processor | Inform the controller without undue delay of a breach detected in data processed on its behalf and assist under the applicable arrangements. |

## 2. Detection and initial record

Record immediately, with an explicit time zone:

- incident identifier, report date/time and the time the controller first became aware;
- alert source, person or service that detected it and contact for updates;
- deployments, environments, sites, services, accounts and suppliers potentially involved;
- observed event and initial available evidence, without copying unnecessary personal data or secrets into the register;
- urgent measures already taken and decisions still outstanding.

Authentication events (`auth_events`) and application audit (`audit_events`) are two separate registers useful for reconstruction; alone they are not a complete detection system and do not replace infrastructure, object-storage, email, backup and device logs. Do not alter or delete events to “clean up” the incident. Evidence preservation and any suspension of ordinary retention follow the investigations and legal holds already documented in the [record of processing activities](../inventario-trattamenti/) and [deployment responsibilities](../privacy-responsabilita/).

## 3. Containment and evidence preservation

Take proportionate action, assigning an owner and outcome to each step:

1. isolate the compromised service, device or access path and stop further unauthorised disclosures;
2. revoke affected sessions, invitations, credentials, keys or grants using deployment and supplier controls; for account restriction or deactivation use the administration procedure already described in [Privacy and deployment responsibilities](../privacy-responsabilita/#invitations-and-single-account-erasure);
3. preserve originals, timestamps, logs, audit records, forensic copies and relevant configurations with restricted access and acquisition tracking;
4. stop synchronisation or distribution that would extend the compromise, including attachments, object storage, offline devices, exports and backups where relevant;
5. avoid deletion or destruction of evidence: later disposal follows only the authorised retention procedure and any holds.

Technical containment does not itself prove that risk to people has been eliminated.

## 4. Assess the breach and risk

The technical lead reconstructs the facts; the controller, with necessary privacy/legal support, assesses and documents risk to individuals' rights and freedoms. Check at least:

- whether accidental or unlawful destruction, loss, alteration, unauthorised disclosure of, or access to, personal data occurred;
- which confidentiality, integrity and availability properties were compromised and whether recovery is genuinely possible;
- data categories and volume, individuals concerned and approximate number, any special-category data, children or vulnerable groups;
- cause, duration, actual or potential recipients, access performed and further dissemination;
- identifiability, reversibility, credibility of misuse and measures already present or applied;
- likely consequences and severity for people, not merely technical or financial impact on the organisation;
- remaining uncertainties, outstanding checks and the deadline for resolving them.

Do not infer “no risk” merely from the absence of an alert or deletion of a file. Do not put extracts of breached content in the summary register: use controlled references to evidence.

## 5. Notify the authority within 72 hours, where applicable

For processing subject to the GDPR, where assessment confirms a notifiable breach, the controller must notify the competent supervisory authority **without undue delay and, where feasible, not later than 72 hours after becoming aware of it**, unless the breach is unlikely to result in a risk to individuals' rights and freedoms. If all information is not yet available, assess an initial notification followed by further phases rather than waiting beyond the deadline. A notification after 72 hours must state the reasons for the delay.

- **Italy / EU:** use the channel of the **Garante per la protezione dei dati personali** or of the competent Member State authority for the actual processing. Do not select the authority based only on interface language or the technical `jurisdiction` field.
- **United Kingdom:** where the UK regime requires it, notify the **Information Commissioner's Office (ICO)** within the same applicable time frame; check the channel published by the ICO when the incident occurs.
- Where multiple regimes or organisations are involved, identify distinct controllers, processors, authorities and duties with the competent adviser; one notification does not automatically replace the others.

Prepare, so far as available: the nature of the breach, categories and approximate numbers of individuals and records, the DPO's name and contact details or another contact point, likely consequences and measures taken or proposed to address the breach and mitigate its effects.

The controller also assesses whether the breach is likely to result in a **high risk** to rights and freedoms and therefore requires communication to affected individuals without undue delay, in clear and plain language. Recipients, timing, content and any exceptions to that communication require a controller decision with competent assistance; this page establishes no new legal exceptions.

## 6. Documented criteria for not notifying

Not notifying the authority is permissible only after a case-specific assessment documents that risk to rights and freedoms is unlikely; for the UK regime, verify the applicable equivalent criterion. It is not an automatic software decision.

The decision not to notify must record:

- established facts and uncertainties supporting the conclusion;
- data categories and individuals, possible recipients and consequences considered;
- technical and organisational measures actually effective and verified, not merely planned;
- why risk is assessed as unlikely, the decision-maker's name and role, date and adviser involved;
- conditions requiring reassessment, such as new evidence, further dissemination or changed consequences.

**Not notifying does not remove internal registration or the need to assess communication to individuals.** This page provides an operational template; applying the criteria and exceptions to a specific case remains an external legal assessment.

## 7. Internal breach register

Keep a restricted deployment register for **all** breaches, including those not notified. The repository does not create this register: the controller selects its tool, access, retention and protection.

| Group | Minimum fields |
| --- | --- |
| Timeline | Identifier; detection; controller awareness; updates; closure; time zone. |
| Facts | Systems and processing; cause; nature; data and individuals; approximate quantities; recipients; consequences; preserved evidence. |
| Response | Containment; recovery; contacts; suppliers; checks and updates. |
| Decisions | Risk assessment; notification or reason for non-notification; communication to individuals or its reason; owner and date of each decision. |
| Notifications | Authority and channel; date/time; initial and phased content; reasons for any delay; outcomes and requests received. |

Retain documentation under an approved policy and any holds; do not turn the register into an unnecessary copy of breached data.

## 8. Recovery, closure and review

Before closure, verify controlled recovery, data integrity, credential rotation, removal of inappropriate access, monitoring for recurrence and reconciliation with backups and suppliers. Record corrective actions with an action owner, deadline and completion evidence; update the record of processing, risk assessment, notices and procedures if actual processing changes.

Retention and erasure operations remain the existing ones: `scripts/retention-cleanup.mjs`, privileged `scripts/retention-auth-events.mjs` maintenance and `scripts/erasure-request.mjs`, all used under their already documented procedures and dry runs. An incident authorises no new deletion and does not remove the need to verify effects on copies, devices and suppliers.

## Sources and verification

- **Technical behaviour cited:** `server/auth-events.mjs` (authentication event recording), `server/data-map.mjs`, entries `auth_events`, `audit_events`, `attachments`, `users`, `sessions` and `correspondence` (classification and processing), `server/admin.mjs` and `server/invitations.mjs` (administrative controls); `scripts/retention-cleanup.mjs`, `scripts/retention-auth-events.mjs` and `scripts/erasure-request.mjs` (existing procedures), checked in the checkout on **2026-12-20**. Containment choices for infrastructure, suppliers and devices must be adapted to the deployment and are not automatic functions claimed by the repository.
- **General legal references:** [GDPR, Article 4(12) and Articles 33–34 — EUR-Lex](https://eur-lex.europa.eu/eli/reg/2016/679/oj), [Garante per la protezione dei dati personali](https://www.garanteprivacy.it/) and [ICO — Personal data breaches](https://ico.org.uk/for-organisations/report-a-breach/personal-data-breach/personal-data-breaches/). Applicability, territorial competence, risk and exceptions require assessment by the controller and competent adviser; this documented procedure does not certify them.
