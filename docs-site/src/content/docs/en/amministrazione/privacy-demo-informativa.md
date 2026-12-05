---
title: Demo privacy notice (GDPR Arts. 13 and 14)
description: Notice on the processing of personal data of people who interact with the hosted SiteAssistant demo, and notice for directly invited users.
---

> **Document status.** This page is a draft pending legal review (Lex), technical verification (Max) and controller approval before publication on the demo. Use the demo only with synthetic, non-confidential data.

- **Data controller:** Andrea Sassi, natural person.
- **Privacy contact and rights requests:** asassi@asassi.cloud
- **Data protection officer (DPO):** not appointed.
- **Last updated:** 2026-12-04.

## 1. What this demo is

SiteAssistant is an open-source (AGPL-3.0) web application for managing industrial and intralogistics sites. The **hosted demo** lets you evaluate the product. The operational data shown in the demo (sites, people, companies, documents) is **synthetic and fictional**.

The demo **does not collect or display real project data**: do not enter real information, confidential documents, health data, contractual terms or third-party credentials. We do not process data falling under Art. 9 GDPR (special categories of data). The demo **is not intended for minors**.

This notice instead concerns the **personal data of real people who interact with the demo** (those requesting access, being invited, or registering), described below.

## 1bis. Public demo and self-hosted installations

This notice covers **only the publicly hosted demo**, whose controller is Andrea Sassi. For **self-hosted installations** of SiteAssistant, privacy responsibility lies with the organisation that installs and configures the software: see [Privacy and responsibilities](../privacy-responsabilita/).

## 2. Purposes and legal bases

| Purpose | Legal basis |
| --- | --- |
| Inviting a person to try the demo (invitation email, invitation management) before any acceptance | Art. 6(1)(f) GDPR — legitimate interest in letting specific contacts evaluate the service, with documented balancing (internal LIA): email and outcome only, notice included in the invitation, no marketing, simple objection by emailing asassi@asassi.cloud, unused invitations deleted |
| Providing the demo to those who accepted the terms of use (account, authentication, sessions, demo sites, transactional emails) | Art. 6(1)(b) GDPR — necessary for performing the accepted terms of use |
| Security, audit, abuse prevention (logs, rate limiting) | Art. 6(1)(f) GDPR — legitimate interest in the security and integrity of the service: logs only for security and diagnostics, restricted access |
| Recording acknowledgment of this notice (minimal and versioned: identifier, date/time, version, channel) | Art. 6(1)(f) GDPR — legitimate interest in documenting compliance (accountability, Art. 5(2)): minimal data, no profiling; not consent and not a condition of use |
| AI assistant, when used by the user | Art. 6(1)(b) GDPR — providing the function requested by the user, with sending limited to the question and the necessary context; no use for training models |

Use of the **AI assistant** is optional and not necessary to access the demo: data sent to the assistant is described in section 3 and transfers in section 5.

**No marketing, profiling or data selling.** No blanket consent is collected: reading this notice **is not consent** and is not required as a condition for using the demo.

## 3. What personal data we process

- **Account data:** email address (required), display name (at activation it equals the email address; it is not requested at registration and is not editable by the user in the current interface), sign-in credentials (stored only as a hash), account creation date, demo-account flag.
- **Invitation and access-request data:** recipient email, identity of the inviter, preferred language, optional site and role, expiry, delivery and decision outcome, invitation token hash.
- **Browsing and security data:** IP address, user-agent, access timestamps, login attempt outcomes, audit logs of operations (actor, date, modified values).
- **Data sent to the AI assistant:** when you use the assistant, your question and the relevant site context are sent to the AI provider configured by the instance administrator (see § 5). Do not enter personal, health or confidential data in the assistant: server-side filtering limits what can be sent.
- **Local technical data:** on your device the PWA caches the last viewed data and any queued offline changes; these stay on your device and are synchronised when connectivity returns.

## 4. Who we share data with (recipients)

- The **hosting and database provider** of the demo instance (cloud infrastructure with servers in an EU region — Amsterdam), acting as processor.
- The **email service provider** used for invitations, notifications and rights-related correspondence.
- The **AI model provider** configured for the assistant, limited to what is described in § 3.
- The **manager of the asassi@asassi.cloud mailbox**, who handles access requests and data-rights requests.

We do not sell or disclose data to third parties for their own purposes. We do not profile.

## 5. Transfers to third countries

Personal data is also processed by providers acting as processors. The hosting has servers in an EU region (Amsterdam, confirmed by the deployment configuration); the hosting provider (Railway) states in its DPA that its **primary processing operations take place in the United States**: the transfer to the USA therefore occurs with standard contractual clauses (Art. 46 GDPR) and, where applicable, the Data Privacy Framework adequacy decision. The **email service** (Hostinger Mail) stores mailboxes in data centres in **France and Germany**, inside the EU: no transfer to third countries takes place for email. For the **AI provider** of the assistant: entity, seat, region and DPA are under verification and will be stated here with the applicable safeguards (Arts. 45-49 GDPR) before publication; no provider name is published until verified.

## 6. How long we keep data

Personal data is kept **for as long as necessary for the purposes described in section 2**. Inactive demo accounts are **deactivated after 30 days from last access**; permanent deletion of accounts is not active. When the expiry process is implemented, the retention periods or criteria will be stated here. Substantial changes require an update of this notice.

## 7. Your rights

You may exercise the rights of **access** (Art. 15), **rectification** (Art. 16), **erasure** (Art. 17), **restriction** (Art. 18), **objection** (Art. 21) and, where applicable, **portability** (Art. 20), and withdraw any consent given at any time. To exercise them, email **asassi@asassi.cloud**: we will respond within **one month** (extendable by two months for complex requests, with notice). You also have the right to **lodge a complaint with the supervisory authority** — in Italy, the Garante per la protezione dei dati personali (www.garanteprivacy.it). See the [data-rights procedure](../privacy-demo-diritti/).

## 8. Nature of providing data

The email address is **required** to request access and receive an invitation: without it we cannot create a demo account. The display name initially equals the email address; it is not requested at registration and is not editable by the user in the current interface. Do not provide third-party data without entitlement.

## 9. Automated decisions and cookies

The AI assistant **does not make automated decisions** with legal or similarly significant effects on the data subject (Art. 22 GDPR): it only provides supporting answers based on site data. The demo uses only **technical cookies necessary for the session** (`sa_session`, HttpOnly, SameSite, Secure). No profiling or analytics cookies.

## 10. Directly invited users (Art. 14 GDPR)

If you were **invited** to try the demo, your email address was not provided by you but by whoever created the invitation: in this case we inform you under **Art. 14 GDPR** at first contact and in any case within one month. The invitation email contains a link to this notice, before you enter any data. The legal basis for processing your email before any acceptance is legitimate interest (Art. 6(1)(f) GDPR), as described in section 2; upon acceptance, demo service processing falls under Art. 6(1)(b) GDPR. You can object at any time by emailing asassi@asassi.cloud. The purposes are those described in section 2. For data categories, recipients and retention see sections 3, 4 and 6. The source of the data is the inviter. You can exercise your rights by emailing asassi@asassi.cloud and lodge a complaint with the Garante (www.garanteprivacy.it).

## 11. Already-registered users and legacy data

Users already registered before this notice is published will receive a communication asking them to **acknowledge** it. Acknowledgment is itself a processing recorded in a **minimal, versioned** way (date, version of the text, channel), with transparency purposes under Arts. 12-14 GDPR and legal basis the legitimate interest in documenting compliance (**Art. 6(1)(f) GDPR**, Art. 5(2)): **it is not consent** and is not a condition for continuing to use the demo. Legacy data remains subject to the same purposes and legal bases described above.

## 12. Changes to this notice

Any changes will be published on this page with the update date. Substantial changes (purposes, legal bases, retention, recipients) will be communicated to registered users.
