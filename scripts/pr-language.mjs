// Pull request language check.
//
// CONTRIBUTING.md, "Repository language": everything in the repository is in English,
// including commit messages and pull request descriptions. The squash merge turns the
// pull request title into the commit subject, so both title and body are checked here.
//
// The check is a stopword ratio, not a language identifier: it is deliberately blunt and
// explains the correction instead of guessing. A body written in Italian scores Italian
// stopwords several times more often than English ones; English prose rarely does.
//
// Usage: node scripts/pr-language.mjs pr.json
//   pr.json is the GitHub API object with at least { title, body }.
// Exit: 0 English, 1 Italian, 2 unreadable input.

import { readFileSync } from 'node:fs';

// Words that carry no weight in English prose but appear constantly in Italian.
const ITALIAN = ['il', 'lo', 'la', 'gli', 'le', 'che', 'della', 'dello', 'degli', 'delle',
  'delle', 'sono', 'anche', 'più', 'nel', 'nella', 'nelle', 'sul', 'sulla', 'quindi',
  'perché', 'così', 'quando', 'dove', 'essere', 'stato', 'fatto', 'dopo', 'prima', 'senza',
  'ogni', 'già', 'questo', 'questa', 'questi', 'con', 'per', 'non', 'una', 'uno', 'del',
  'dei', 'di', 'da', 'al', 'alla', 'alle', 'dal', 'dai', 'sui', 'come', 'tra', 'fra',
  'molto', 'poco', 'tanto', 'solo', 'ancora', 'sempre', 'mai', 'adesso', 'allora', 'ora',
  'viene', 'vanno', 'deve', 'può', 'cui', 'chi', 'si'];
const ENGLISH = ['the', 'and', 'that', 'this', 'with', 'from', 'not', 'are', 'is', 'was',
  'were', 'been', 'have', 'has', 'had', 'when', 'after', 'without', 'every', 'already',
  'only', 'still', 'never', 'always', 'then', 'now', 'what', 'which', 'while', 'into',
  'about', 'than', 'their', 'there', 'they', 'will', 'would', 'should', 'must', 'its'];

const MIN_ITALIAN_SCORE = 4;
const MIN_TITLE_SCORE = 2;
const RATIO = 1.5;

// Code, commands and URLs are English by construction and say nothing about the prose.
export function prose(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
}

export function score(text) {
  const words = prose(text).toLowerCase().match(/[a-zàèéìòùç']+/g) || [];
  let italian = 0;
  let english = 0;
  for (const word of words) {
    if (ITALIAN.includes(word)) italian += 1;
    if (ENGLISH.includes(word)) english += 1;
  }
  return { italian, english };
}

// A title is short: two Italian stopwords out of six words already say more than the
// ratio can. The body keeps the stricter threshold, so a quotation cannot sink it.
export function classify(title, body) {
  const inTitle = score(title || '');
  const inBody = score(body || '');
  const titleIsItalian = inTitle.italian >= MIN_TITLE_SCORE && inTitle.italian > inTitle.english;
  const bodyIsItalian = inBody.italian >= MIN_ITALIAN_SCORE && inBody.italian > inBody.english * RATIO;
  return {
    italian: titleIsItalian || bodyIsItalian,
    where: [titleIsItalian ? 'title' : null, bodyIsItalian ? 'body' : null].filter(Boolean).join(' and '),
    title: inTitle,
    body: inBody,
    italianCount: inTitle.italian + inBody.italian,
    englishCount: inTitle.english + inBody.english,
  };
}

const CORRECTION = `This pull request is written in Italian.

CONTRIBUTING.md, "Repository language": everything in the repository is in English,
including commit messages and descriptions. The merge is a squash, so the title becomes
the commit subject in main and the body becomes its message: an Italian title here is an
Italian commit there.

Fix it with the same text in English:
  gh pr edit <number> --title "<english title>" --body-file <english body>

If the change is a translation or a manual page, say so in English and quote the
translated text inside a fenced code block: code blocks are not scored.`;

function main() {
  const path = process.argv[2];
  if (!path) {
    console.error('usage: node scripts/pr-language.mjs <pr.json>');
    process.exit(2);
  }
  let pull;
  try {
    pull = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    console.error(`cannot read ${path}: ${error.message}`);
    process.exit(2);
  }
  const verdict = classify(pull.title, pull.body);
  const detail = `Italian in the ${verdict.where}: title ${verdict.title.italian}/${verdict.title.english}, body ${verdict.body.italian}/${verdict.body.english} (Italian/English stopwords).`;
  if (verdict.italian) {
    console.error(`${CORRECTION}\n\nEvidence: ${detail}`);
    process.exit(1);
  }
  console.log(`Pull request language: English. ${detail}`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
