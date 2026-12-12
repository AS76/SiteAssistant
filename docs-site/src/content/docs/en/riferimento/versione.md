---
title: Demo version
description: Which application is deployed, which documentation describes it, and how to verify both values.
---

# Demo version

This page makes the documentation you are reading comparable with the application available on the demo.

With the `v0.1.1` stable release (tag created on 2026-12-12):

| Item | Value |
|---|---|
| Release | `v0.1.1` (stable patch) |
| Release application commit | `43d4f9d3` (slice 1 #279, slice 2 #282, checkbox fix #283) |
| Static assets | `siteassistant-v15-101` |
| Database schema | `112` (in the repository; the application applies migrations at start-up) |
| Documentation version | aligned to commit `e7ff44cf` |
| Previously published release | `v0.1.0` (`43d4f9d3`, 2026-12-12) |

> The `v0.1.0` release (`43d4f9d3`) is preserved entirely. `v0.1.1` is a **new** tag on the Today fix commit, not a retag.

## How to verify

- Open `<DEMO_URL>/sw.js` and look for `siteassistant-v15-101`, where `<DEMO_URL>` is the demo address supplied by the operator.
- Open `<API_URL>/api/health`, where `<API_URL>` is the API base URL supplied by the operator along with the demo address: it should return `200` with `"status":"ok"` and `"auth_bypass":false`.
- Open the [REST API](../../riferimento/api/) page for the public contract.
- Open the [Release status](../../amministrazione/release-status/) page for current situation and known limits.

## Why it matters

The documentation describes behaviour, not a date. This panel lets people trying the demo see immediately whether they are using the documented version or a later one, without opening the repository.
