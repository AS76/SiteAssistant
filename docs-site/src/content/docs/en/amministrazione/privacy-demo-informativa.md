---
title: Demo privacy notice (GDPR Arts. 13 and 14)
description: Notice on the processing of personal data of people who interact with the hosted SiteAssistant demo, and notice for directly invited users.
---

> **Document status.** This page is a draft pending legal review (Lex), technical verification (Max) and controller approval before publication on the demo. Use the demo only with synthetic, non-confidential data.

> **Operator statements (sections 4 and 5).** The providers, regions and contractual safeguards listed there are statements of the demo operator, reported as such: they cannot be verified from this public repository and must be confirmed contractually by the controller before publication. No other provider, region or transfer is asserted here.

- **Data controller:** the operator of the the demo (configured mode) (a natural person); the name is stated in the published version of this notice on the demo instance, outside this public repository.
- **Privacy contact and rights requests:** the email address stated in the published version of this notice on the demo instance.
- **Data protection officer (DPO):** not appointed.
- **Last updated:** 2026-12-05.

## 1. What this demo is

SiteAssistant is an open-source (AGPL-3.0) web application for managing industrial and intralogistics sites. The **the demo (configured mode)** lets you evaluate the product. The operational data shown in the demo (sites, people, companies, documents) is **synthetic and fictional**.

The demo **does not collect or display real project data**: do not enter real information, confidential documents, health data, contractual terms or third-party credentials. We do not process data falling under Art. 9 GDPR (special categories of data). The demo **is not intended for minors**.

This notice instead concerns the **personal data of real people who interact with the demo** (those requesting access, being invited, or registering), described below.

## 1bis. Public demo and self-hosted installations

This notice covers **only the publicly the demo (configured mode)**, whose controller is the operator of the instance (identified in the published version of this notice). For **self-hosted installations** of SiteAssistant, privacy responsibility lies with the organisation that installs and configures the software: see [Privacy and responsibilities](../privacy-responsabilita/).

## 2. Purposes and legal bases

| Purpose | Legal basis |
| --- | --- |
| Inviting a person to try the demo (invitation email, invitation management) before any acceptance | Art. 6(1)(f) GDPR — legitimate interest in letting specific contacts evaluate the service, with documented balancing (internal LIA): email and outcome only, notice included in the invitation, no marketing, simple objection by emailing privacy@asassi.cloud, unused invitations deleted |
| Providing the demo to those who accepted the terms of use (account, authentication, sessions, demo sites, transactional emails) | Art. 6(1)(b) GDPR — necessary for performing the accepted terms of use |
| Security, audit, abuse prevention (logs, rate limiting) | Art. 6(1)(f) GDPR — legitimate interest in the security and integrity of the service: logs only for security and diagnostics, restricted access |
| Recording acknowledgment of this notice (minimal and versioned: identifier, date/time, version, channel) | Art. 6(1)(f) GDPR — legitimate interest in documenting compliance (accountability, Art. 5(2)): minimal data, no profiling; not consent and not a condition of use |
| AI assistant | **Disabled on the the demo (configured mode)**: no data is sent to any AI provider, so no legal basis is needed for this purpose |

The **AI assistant is currently disabled** on the the demo (configured mode): no data is sent to an AI provider. For any future reactivation the planned provider is **a chosen AI provider (configured by the operator)**; before activation, entity, region and applicable safeguards (Arts. 45-49 GDPR) will be verified and stated here.

**No marketing, profiling or data selling.** No blanket consent is collected: reading this notice **is not consent** and is not required as a condition for using the demo.

## 3. What personal data we process

- **Account data:** email address (required), display name (at activation it equals the email address; it is not requested at registration and is not editable by the user in the current interface), sign-in credentials (stored only as a hash), account creation date, demo-account flag.
- **Invitation data:** recipient email, identity of the inviter, preferred language, optional site and role, expiry, delivery outcome, invitation token hash.
- **Browsing and security data:** IP address, user-agent, access timestamps, login attempt outcomes, audit logs of operations (actor, date, modified values).
- **AI assistant:** disabled on the the demo (configured mode), so no data is sent to an AI provider (see § 5).
- **Local technical data:** on your device the PWA caches the last viewed data and any queued offline changes; these stay on your device and are synchronised when connectivity returns.

## 4. Who we share data with (recipients)

- The demo operator selects and configures the hosting and database provider; specific provider, region, and transfer details must be verified and disclosed by the operator.
- The demo operator selects the email service provider for invitations and notifications; related provider and transfer details must be provided by the operator.
- No AI provider receives data: the assistant is disabled on the the demo (configured mode).
- The manager of the controller's mailbox handles invitations and data‑rights requests.

We do not sell or disclose data to third parties for their own purposes. We do not profile.

## 5. Transfers to third countries

Personal data is also processed by providers acting as processors. The hosting has servers in an EU region (the configured EU region, confirmed by the deployment configuration); the hosting provider (the hosting provider) states in its DPA that its **primary processing operations take place in the the configured third-country region**: the transfer to the USA therefore occurs with standard contractual clauses (Art. 46 GDPR) and, where applicable, the Data Privacy Framework adequacy decision. The **email service** (the email service provider) stores mailboxes in data centres in **EU data centers**, inside the EU: no transfer to third countries takes place for email. The **AI assistant is disabled** on the the demo (configured mode): no data is transferred to any AI provider. For any future reactivation the planned provider is **a chosen AI provider (configured by the operator)**; entity, region and contractual safeguards will be verified and stated here (Arts. 45-49 GDPR) before activation.

<!-- claim:demo-retention-manual -->
## 6. How long we keep data

Personal data is kept **for as long as necessary for the purposes described in section 2**. Demo accounts inactive for 30 days can be disabled by the retention procedure, when the operator runs it manually; it is not scheduled and there is no automatic account deletion.

## 7. Your rights

You may exercise the rights of **access** (Art. 15), **rectification** (Art. 16), **erasure** (Art. 17), **restriction** (Art. 18), **objection** (Art. 21) and, where applicable, **portability** (Art. 20), and withdraw any consent given at any time. To exercise them, email **privacy@asassi.cloud**: we will respond within **one month** (extendable by two months for complex requests, with notice). You also have the right to **lodge a complaint with the supervisory authority** — in Italy, the Garante per la protezione dei dati personali (www.garanteprivacy.it). See the [data-rights procedure](../privacy-demo-diritti/).

## 8. Nature of providing data

The email address is **required** to receive an invitation: without it we cannot create a demo account. The display name initially equals the email address; it is not requested at registration and is not editable by the user in the current interface. Do not provide third-party data without entitlement.

## 9. Automated decisions and cookies

On the the demo (configured mode) the **AI assistant is disabled**: no automated decisions with legal or similarly significant effects on the data subject are made (Art. 22 GDPR). The demo uses only **technical cookies necessary for the session** (`sa_session`, HttpOnly, SameSite, Secure). No profiling or analytics cookies.

## 10. Directly invited users (Art. 14 GDPR)

If you were **invited** to try the demo, your email address was not provided by you but by whoever created the invitation: in this case we inform you under **Art. 14 GDPR** at first contact and in any case within one month. The invitation email contains a link to this notice, before you enter any data. The legal basis for processing your email before any acceptance is legitimate interest (Art. 6(1)(f) GDPR), as described in section 2; upon acceptance, demo service processing falls under Art. 6(1)(b) GDPR. You can object at any time by emailing privacy@asassi.cloud. The purposes are those described in section 2. For data categories, recipients and retention see sections 3, 4 and 6. The source of the data is the inviter. You can exercise your rights by emailing privacy@asassi.cloud and lodge a complaint with the Garante (www.garanteprivacy.it).

## 11. Already-registered users and legacy data

<!-- claim:notice-ack -->
Existing accounts too can acknowledge a new version of the notice: the installation keeps append-only tables recording the version, the class declared by the operator, the date and time, the user and the channel (activation, invitation, new acknowledgement or migration from existing evidence), without inventing versions or registrations unsupported by evidence. When the class declared by the operator is `substantial` (or is missing or unknown), the signed-in person sees a blocking banner and must explicitly confirm the current version before accessing site data; `editorial` and `non_substantial` do not block use, while `new_consent` needs separate, specific, revocable consent, is not recorded as a generic acknowledgement and does not use the notice checkbox: the controller's configuration declares the consent version and purpose, the interface shows version, purpose and summary, consent is recorded in a separate append-only table (version, purpose, decision, method, date/time, user) and withdrawal restores the block on access to data. The classification and consent metadata are operator or controller policy, not a legal approval or a declaration of compliance. An acknowledgement records version, date/time, user and channel and is itself a processing recorded in a **minimal, versioned** way (date, version of the text, channel), with transparency purposes under Arts. 12-14 GDPR and legal basis the legitimate interest in documenting compliance (**Art. 6(1)(f) GDPR**, Art. 5(2)): **it is not consent** and is not a condition for using the demo beyond the notice the software provides. Legacy data remains subject to the same purposes and legal bases described above.

## 12. Changes to this notice

Any changes will be published on this page with the update date. Substantial changes (purposes, legal bases, retention, recipients) will be communicated to registered users through the re-acknowledgement banner in the application.
