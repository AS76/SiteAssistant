---
title: Demo terms of use
description: "Terms for using the SiteAssistant demo configuration on a self-hosted installation: purpose, allowed use, limits, responsibilities, suspension and applicable law. Separate from the privacy notice."
---

> **Document status.** Draft pending legal review (Lex) and controller approval before publication. It is separate from the [privacy notice](../privacy-demo-informativa/) and does not assert invented legal bases: legal points are pending Lex and the controller.

- **Last updated:** 2026-12-20.

## 1. Purpose of the demo

The SiteAssistant demo configuration exists solely to **evaluate the product** on a self-hosted installation before any adoption. It is not a production service and is not offered for real site operations. The project does not operate or host a public demo service.

## 2. Allowed use

- Use the demo only with **synthetic, fictional data** provided by the system or created for testing.
- Do not enter **real project data**, confidential documents, third-party personal data, health data, contractual terms or third-party credentials.
- Do not use the demo for unlawful or abusive purposes, or to compromise the security of the service or of others.

## 3. Service limits

- SiteAssistant is a **working demo, not a production-ready product**: features may change or be removed without notice.
- Offline support is limited to **tasks and the site diary**; other modules require a connection.
- The HSE register and other modules do not replace mandatory procedures, certifications or the organisation's professional judgement.

## 4. Responsibilities

- The user is responsible for what they enter in the demo and for complying with these terms.
- No data entered for testing is guaranteed to be preserved: the demo may be reset or rebuilt without notice.

## 5. Notice, terms and consent

- These terms are **descriptive**: there is no acceptance checkbox and no acceptance is recorded; activating an account does not constitute acceptance of these terms.
- **Acknowledging the privacy notice** is an action **separate from consent**: the notice does not require consent and acknowledging it is not a condition of use.
- In the demo configuration the **AI assistant is disabled by default**: no data is sent to AI providers. Where an owner enables it on their own installation, the authorisation controls described in the [privacy notice](../privacy-demo-informativa/) apply.

## 6. Access and suspension

- Access is **by personal invitation**: there is no public form to request an account (see the [privacy notice](../privacy-demo-informativa/)). The single-use link is valid for **72 hours**, unless used or revoked earlier (`server/token-links.mjs:4`; `server/invitations.mjs:242–254`, checked on 2026-12-20).
- The controller may **suspend or revoke access at any time**, without notice, in case of breach of these terms or for security reasons.
- Demo accounts inactive for 30 days can be disabled by the manually run retention procedure; there is no scheduled automatic deactivation (`server/retention.mjs:13,43` and `scripts/retention-cleanup.mjs`, checked on 2026-12-20).

## 7. Applicable law

- **Italian law**, confirmed by the controller.
- Any **mandatory applicable rules** (for example on liability and consumer protection) remain applicable regardless of the chosen law.

## 8. Changes

These terms may be changed; changes will be published on this page with the update date and communicated to registered users.
