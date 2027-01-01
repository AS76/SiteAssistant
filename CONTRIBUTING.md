# How we work on SiteAssistant

This file describes the tracking model, not the code style. The rules apply to anyone working on the
repository, human or agent.

## The GitHub objects, and what they are for here

| Object | What it is for | Where it shows |
| --- | --- | --- |
| **Issue** (type `Bug`, `Feature`, `Task`) | a unit of work with an outcome and someone doing it | Project *SiteAssistant*, vault kanban |
| **Pull request** | a code change waiting for review | linked to the issue with `Closes #N` |
| **Discussion** | a proposal with no decision yet | *Ideas* category |
| **Project** (`Status`: Todo / In progress / Done, `Priority` field) | state and order of the work | board and table views |
| **Milestone** | a phase with an end | today only `Pilot` |

How to choose:

1. something must be done, with a verifiable outcome → **issue**, with the native type;
2. it is a code change to review before merging → **pull request** that closes the issue;
3. it is an idea nobody has decided on → **Discussion**, not an issue.

An issue is not a proposal. Backlog is a state of the work, not a type of object: an issue in `Todo`
is backlog, the same issue in `In progress` is work underway.

## Type, priority, area: three separate things

- **Type** (`Bug` / `Feature` / `Task`) is native to GitHub, set on the issue and filterable in
  Projects. It is not duplicated with a label.
- **Priority** (`P1` high, `P2` medium, `P3` low) lives **only** in the Project `Priority` field:
  one source, otherwise the two copies drift apart.
- **Area** is a label: `ingest`, `reporting`, `progress`, `ux`, `ops`, `auth`, `hr`, `logistics`,
  `planning`, `attachments`, plus `security`, `debt`, `documentation`.

Labels never state the status: the status is `Status` in the Project.

## When a pull request is required

Mandatory for:

- migrations and schema changes;
- authorisation, sessions, passwords, roles;
- deletions or transformations of data;
- changes another session must be able to review while I work.

Everything else — fixes, wording, interface, tests — also goes through a pull request. Direct pushes
to `main` are not accepted. `main` is protected and six checks are required: `Test (SQLite e PGlite)`,
`Test (PostgreSQL reale)`, `C03 browser regression`, `scan`, `codex-review`, `pr-language`. The branch
must be aligned with `main` (`strict`) and the history must be linear: no force push, no deletion.
The administrative bypass
exists only for documented emergencies and is still exercised through a pull request, with the reason
motivated in the merge message.

## Local test policy

In local only perimeter tests are run, always by explicit file list: `node --test tests/<file>.test.mjs` (several files may be listed) or `node --test --test-name-pattern "<name>" tests/<file>.test.mjs`. Test files must be indicated explicitly; there is no glob on `tests/*`.

The complete suite (all test files) is run by CI only (`ci.yml`, in shards); in local it is run only for a declared regression, with the explicit scripts `npm run test:ci` (and `npm run test:ci:pg` on real PostgreSQL). `npm test` and `npm run test:pg` remain aliases of the complete suite.

## Commits

One commit per accepted increment, message in English, body with the decisions and the test counts.
No amend after review: a fix is a new commit.

## Writing issues

- title states the result, not the activity ("The area filter hides legitimate work");
- body with the problem, the verification criterion and what is out of scope;
- `Closes #N` in the pull request, not "ref. #N" when the intent is to close;
- on closing: one line with the commit and the evidence.

## Documentation

The user manual is `docs-site/` and is edited by hand: changes to it go through a pull request like
any other content. There is no active automatic synchronisation generating it. Technical
documentation lives in `docs/`. Scope decisions live in the vault, not here.

### Documentation alignment in every pull request

Every pull request states, in its description, whether documentation needs updating. The minimum
duty:

1. **User-visible behaviour changed** (modules, roles, permissions, offline behaviour, limits,
   demo access): update the user manual in `docs-site/` in both languages and the product status
   page (`note/rilascio`) in the same pull request.
2. **Setup, configuration, commands or API changed**: update `README.md` and the relevant page in
   `docs/` in the same pull request.
3. **Public claims** (repository description, topics, landing text) must stay true to what is
   implemented: no overclaiming (for example, describing partial offline support as
   "offline-first").
4. **Blocking condition:** a pull request whose behaviour changes lack the matching documentation
   update is not merged until the update is added or the gap is explicitly accepted with a reason.

No scheduler or automation runs this check: it is the author's and reviewer's duty on every pull
request.

## Repository language

Everything in the repository is in English, including documentation, new comments, commit messages
and descriptions. Two documented exceptions exist: the user manual in `docs-site/`, published in
Italian and English as a product choice, and a small number of design notes that keep an Italian
section for historical reasons — `docs/places-c01-gap-matrix.md`, and the superseded archive note at
the top of `docs/development-handoff.md`.
