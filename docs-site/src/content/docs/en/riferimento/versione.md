---
title: Installation version
description: Which application the installation runs, which documentation describes it, and how to verify both values.
---

# Installation version

This page makes the documentation you are reading comparable with the installation you are using, whose address is provided by its operator.

With the `v0.2.0` stable release (tag created on 2026-12-12):

| Item | Value |
|---|---|
| Release | `v0.2.0` (stable release) |
| Release application commit | `e3132a15` (v0.1.1 `e7ff44cf` + Rev2 refresh #290 + polish #292) |
| Static assets | `siteassistant-v15-153` (current value in `app/sw.js`) |
| Database schema | `127` (latest migration in the repository; the application applies migrations at start-up) |
| Release documentation | aligned to commit `e3132a15` |
| Previously published release | `v0.1.1` (`e7ff44cf`, 2026-12-12) |

> The `v0.1.1` release (`e7ff44cf`) is preserved entirely. `v0.2.0` is a **new** tag on the Rev2 refresh commit, not a retag.

The **Static assets** and **Database schema** rows report the current repository values and may therefore be later than the published release: the release stays `v0.2.0`. An installation may run a build later than the release build, and those two values are exactly what tells you which one.

## How to verify

- Open `<INSTALLATION_URL>/sw.js` and look for `siteassistant-v15-153`, where `<INSTALLATION_URL>` is the installation address supplied by the operator.
- Open `<API_URL>/api/health`, where `<API_URL>` is the API base URL supplied by the operator along with the installation address: it should return `200` with `"status":"ok"` and `"auth_bypass":false`.
- Read the schema applied to the environment by querying the migration table, `select max(version) from schema_migrations` (with PostgreSQL the table lives in the schema configured for the connection): the number in the repository is `127`, and an environment's number may be the same or lower, because migrations are applied at start-up.
- Open the [REST API](../../riferimento/api/) page for the public contract.
- Open the [Release status](../../amministrazione/release-status/) page for current situation and known limits.
- Open the [Feature matrix](../../riferimento/matrice-funzioni/) page to see which features are available, switchable off or absent.

## Why it matters

The documentation describes behaviour, not a date. This panel lets people using the installation see immediately whether they are using the documented version or a later one, without opening the repository.
