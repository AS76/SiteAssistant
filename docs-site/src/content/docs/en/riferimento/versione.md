---
title: Demo version
description: Which application is deployed, which documentation describes it, and how to verify both values.
---

# Demo version

This page makes the documentation you are reading comparable with the application available on the demo.

With the `v0.1.0-beta.2` release candidate (new release candidate — **awaiting owner approval**; do not rename or republish the existing `v0.1.0-beta` release):

| Item | Value |
|---|---|
| Release candidate | `v0.1.0-beta.2` (proposed new tag; not created) |
| Candidate application commit | `127e8fe` (PR #266 merge, 2026-12-11) |
| Static assets | `siteassistant-v15-92` (unchanged — SW cache bump not yet done) |
| Database schema | `112` (in the repository; the application applies migrations at start-up) |
| Documentation version | candidate to commit `127e8fe` (PR #266) |
| Previously published release | `v0.1.0-beta` (`6abe52b`, 2026-12-09) |

> The `v0.1.0-beta` release (`6abe52b`) is preserved. The `v0.1.0-beta.2` release will be a **new** tag on `127e8fe`, not a retag. Owner approval is required before publication.

## How to verify

- Open `<DEMO_URL>/sw.js` and look for `siteassistant-v15-92`, where `<DEMO_URL>` is the demo address supplied by the operator.
- Open `<API_URL>/api/health`, where `<API_URL>` is the API base URL supplied by the operator along with the demo address: it should return `200` with `"status":"ok"` and `"auth_bypass":false`.
- Open the [REST API](../../riferimento/api/) page for the public contract.
- Open the [Release status](../../amministrazione/release-status/) page for current situation and known limits.

## Why it matters

The documentation describes behaviour, not a date. This panel lets people trying the demo see immediately whether they are using the documented version or a later one, without opening the repository.
