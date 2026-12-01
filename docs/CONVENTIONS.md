# Repository language conventions

Binding for this repository. It applies to everyone who contributes, human or agent, and to every automated tool that writes here.

## English is the working language

All repository-facing text is written in English:

- pull request titles and bodies;
- commit messages, including conventional-commit scopes and descriptions;
- review comments, thread replies and issue text;
- technical documentation under `docs/`;
- code comments and test names.

Conversation language with the owner does not change this. A discussion held in Italian, or any other language, still produces an English PR, an English commit and an English review reply.

## What this rule does not cover

- **`docs-site/`**: the published user manual is bilingual by product requirement. Italian lives in `docs-site/src/content/docs`, English in `docs-site/src/content/docs/en`. Both stay, and every change keeps the two versions aligned.
- **UI copy and i18n strings** in `app/i18n.mjs`: these follow the product, not the repository. The application is IT/EN for its users.
- **Owner-facing working notes** that never enter the repository.

## Why

The history, the reviews and the documentation are read out of context: by reviewers, by tooling, and by anyone opening the repository for the first time. A mixed-language history forces every reader to translate before understanding, and it costs more the longer the history gets. Consistency is worth more than expressing each change in the language it was discussed in.

## Check before publishing

Before opening or updating a pull request, verify the language of the title and the body. Before pushing, verify the commit message. A merged commit cannot be rewritten; an open PR can, and should be corrected rather than left inconsistent.
