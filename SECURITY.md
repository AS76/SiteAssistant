# Security policy

SiteAssistant is an open-source project. This document says which versions
receive security fixes and how to report a vulnerability privately.

## Supported versions

Only the current state of the `main` branch is supported. Version tags and
GitHub releases are snapshots for reference; they are not maintained branches
and do not receive security fixes. Fixes land on `main`, and older commits are
not patched.

## Reporting a vulnerability

Please report security issues privately. **Do not open a public issue** for a
vulnerability.

Use GitHub Security Advisories: on the repository page choose **Security** →
**Report a vulnerability**.

A useful report contains:

- the affected commit (or commit range) you tested;
- reproduction steps that use synthetic data only — no real names, personal
  records, accounts, credentials or private files;
- the impact you expect (what an attacker could read, change or disrupt);
- a suggested fix, if you have one.

Do not put personal email addresses or private data in the report. There is
no promised response time.

## Scope

In scope: the source code, the GitHub Actions workflows and the documentation
in this repository.

Out of scope: third-party services, social engineering, physical attacks, and
denial-of-service reports without reproduction steps.

## Handling

Reports are handled by the maintainers as time allows. Fixed vulnerabilities
are announced through GitHub Security Advisories once the fix is public.
