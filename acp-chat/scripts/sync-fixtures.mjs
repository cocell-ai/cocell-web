import { readFile, writeFile } from 'node:fs/promises';
import { projectFixture } from './project-fixture.mjs';

const sources = [
  {
    family: 'codex',
    repository: 'agentclientprotocol/codex-acp',
    revision: '39db6945183e308712631e1f2ecec94f2ce4139c',
    directories: {
      plain: 'src/__tests__/scenarios/data/baseline/plain/',
      air: 'src/__tests__/scenarios/data/air/',
      zed: 'src/__tests__/scenarios/data/baseline/zed/',
    },
    count: 72,
  },
  {
    family: 'claude',
    repository: 'agentclientprotocol/claude-agent-acp',
    revision: '37be4f3713172c663ab048485f34e683e117bdc7',
    directories: { air: 'src/tests/acp-scenarios/__snapshots__/air/' },
    count: 41,
  },
];

const check = process.argv.includes('--check');
const fixtures = new URL('../fixtures/', import.meta.url);

async function fetchText(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response.text();
}

async function sourceFiles(source) {
  const { repository, revision, directories, count } = source;
  const raw = `https://raw.githubusercontent.com/${repository}/${revision}/`;
  const tree = JSON.parse(
    await fetchText(`https://api.github.com/repos/${repository}/git/trees/${revision}?recursive=1`),
  );
  if (!Array.isArray(tree.tree) || tree.truncated)
    throw new Error(`Incomplete file list for ${repository}`);
  const files = [];
  for (const [profile, directory] of Object.entries(directories)) {
    for (const { path, type } of tree.tree) {
      if (type !== 'blob' || !path.startsWith(directory)) continue;
      if (!/^[^/]+\.jsonl$/.test(path.slice(directory.length))) continue;
      files.push({ ...source, profile, path });
    }
  }
  if (files.length !== count)
    throw new Error(`Expected ${count} fixtures for ${repository}, found ${files.length}`);

  const cases = [];
  for (let first = 0; first < files.length; first += 12) {
    const batch = await Promise.all(
      files
        .slice(first, first + 12)
        .map(async (file) => projectFixture(file, await fetchText(raw + file.path))),
    );
    cases.push(...batch);
  }
  const license = await fetchText(raw + 'LICENSE');
  if (!license.includes('Apache License')) {
    throw new Error(`Unexpected license for ${repository}`);
  }
  return { cases, license };
}

async function output(path, content) {
  const file = new URL(path, fixtures);
  if (check) {
    if ((await readFile(file, 'utf8')) !== content)
      throw new Error(`Fixture data is stale: ${path}`);
  } else {
    await writeFile(file, content);
  }
}

const results = await Promise.all(sources.map(sourceFiles));
const cases = results.flatMap((result) => result.cases);
const licenseNotice = [
  'The generated upstream.json includes modified material from:',
  ...sources.map(
    ({ repository, revision }) => `  https://github.com/${repository}/tree/${revision}`,
  ),
  '',
  'The upstream snapshots were projected into ACP Chat events. Source lines and',
  'original digests identify the source records. Synthetic events are marked.',
  'See the respective Apache License, Version 2.0, texts in this directory.',
  '',
].join('\n');

await Promise.all([
  output(
    'upstream.json',
    `[\n${cases.map((scenario) => JSON.stringify(scenario)).join(',\n')}\n]\n`,
  ),
  output('licenses/NOTICE', licenseNotice),
  ...sources.map((source, index) =>
    output(`licenses/${source.repository.split('/')[1]}.LICENSE`, results[index].license),
  ),
]);
console.log(`${check ? 'Verified' : 'Updated'} ${cases.length} pinned ACP v1 fixtures.`);
