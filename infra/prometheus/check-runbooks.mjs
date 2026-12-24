// Fails when an alert rule has no runbook: every rule in alerts*.yml
// and slo.yml must carry a runbook_url pointing at docs/runbooks.md, and
// that page must have the section it points at (a `### <AlertName>` heading).
// Run in CI (Infra job); `node infra/prometheus/check-runbooks.mjs` locally.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const runbooks = readFileSync(join(here, '../../docs/runbooks.md'), 'utf8');
// GitHub's anchor for a heading of one word: the word in lower case.
const anchors = new Set(
  [...runbooks.matchAll(/^###\s+(\S+)\s*$/gm)].map((m) => m[1].toLowerCase()),
);

const problems = [];
let rules = 0;
for (const file of [
  'alerts.yml',
  'slo.yml',
  'alerts-k8s.yml',
  'alerts-data.yml',
]) {
  const text = readFileSync(join(here, file), 'utf8');
  // One chunk per rule: from its `- alert:` line to the next.
  const chunks = text.split(/^\s*- alert:\s*/m).slice(1);
  for (const chunk of chunks) {
    rules++;
    const name = chunk.split(/\s/, 1)[0];
    const url = /runbook_url:\s*'([^']+)'/.exec(chunk)?.[1];
    if (!url) {
      problems.push(`${file}: ${name} has no runbook_url`);
      continue;
    }
    const anchor = url.split('#')[1] ?? '';
    if (!url.includes('docs/runbooks.md#') || anchor !== name.toLowerCase()) {
      problems.push(
        `${file}: ${name} runbook_url should end docs/runbooks.md#${name.toLowerCase()}`,
      );
    } else if (!anchors.has(anchor)) {
      problems.push(
        `${file}: ${name} has no "### ${name}" section in docs/runbooks.md`,
      );
    }
  }
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`${rules} alert rules, each with its runbook section`);
