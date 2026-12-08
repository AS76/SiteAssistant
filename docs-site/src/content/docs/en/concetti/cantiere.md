---
title: Site and operational day
description: What a site is in SiteAssistant and how the operational day is defined.
---

The **site** is SiteAssistant's organisational unit: it collects tasks, the diary, places, assets, the registry and all the other modules. Every view works on the **selected site**, the one chosen in the header selector (see [Common features](../../guida/funzioni-comuni/)). The terminology is in the [Glossary](../../riferimento/glossario/).

## The site

A site has a **code**, a **name**, a location and start/end dates; it also carries a jurisdiction, a time zone (`time_zone`, default **Europe/Rome**, **Europe/London** for UK sites) and a cutoff time (`day_cutoff_time`, default **06:00**) used for the operational day.

People join the site as members with a role — `owner`, `editor`, `verifier`, `viewer` — and each member can be granted or denied per-module access by the owner: see [Users and roles](../utenti-ruoli/). Without a role on the site, the site does not exist for that account.

## The operational day

The operational day does not start at midnight: it starts at the site's **cutoff time** in its own time zone. With the default settings, an instant before 06:00 local time belongs to the previous day. The operational day is computed by the server from the site's `time_zone` and `day_cutoff_time`.

In the diary the operational day is the label **Operational day**.

## The shifts

Each operational day has two shifts, in the site's local time:

- **Day shift** (`day`): from the site **cutoff time** to 18:00 local — with the default 06:00, that is 06:00–18:00;
- **Night shift** (`night`): the rest of the day, from 18:00 to the next day's cutoff.

If the site sets a different cutoff, the boundary moves with it: with an 08:00 cutoff, 07:30 is still the night shift.

The rule is **One operational day, two shifts**: one diary contribution per site, operational day and shift. The night shift belongs to the day you choose, even when it ends after midnight. A second contribution for the same site, day and shift is rejected as a duplicate. See [Site diary](../../moduli/diario/).
