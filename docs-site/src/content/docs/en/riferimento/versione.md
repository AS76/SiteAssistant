---
title: Demo version
description: Which application is deployed, which documentation describes it, and how to verify both values.
---

# Demo version

This page makes the documentation you are reading comparable with the application available on the demo.

As of **9 December 2026**, with the publication of the `v0.1.0-beta` release:

| Item | Value |
|---|---|
| Published release | `v0.1.0-beta` |
| Release application commit | `6abe52b` |
| Static assets | `siteassistant-v15-92` |
| Database schema | `108` (in the repository; the application applies migrations at start-up) |
| Documentation updated to commit | `6abe52b` (at release publication) |

## How to verify

- Open `<DEMO_URL>/sw.js` and look for `siteassistant-v15-92`, where `<DEMO_URL>` is the demo address supplied by the operator.
- Open `<API_URL>/api/health`, where `<API_URL>` is the API base URL supplied by the operator along with the demo address: it should return `200` with `"status":"ok"` and `"auth_bypass":false`.
- Open the [REST API](../../riferimento/api/) page for the public contract.

If the values do not match, the demo was updated after this page: the newer release prevails. The page is updated at release time, without a new versioning system.

## Why it matters

The documentation describes behaviour, not a date. This panel lets people trying the demo see immediately whether they are using the documented version or a later one, without opening the repository.
