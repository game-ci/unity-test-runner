#!/usr/bin/env node
// One verdict for the Windows half of the test matrix.
//
// The matrix jobs run on Ubuntu and Windows alike, so `needs.<job>.result` cannot tell them apart.
// This reads the jobs of the current run attempt and judges those on a Windows runner.

import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const attempts = 5;
const jobsPerPage = 30;

export function judgeWindowsJobs({ needs, jobs }) {
  const { unityCredentials, ...testJobs } = needs;
  const fail = (...lines) => ({ passed: false, lines });

  if (unityCredentials.result !== 'success') {
    return fail('The Unity credentials check did not pass, so the Windows jobs are unproven.');
  }

  if (unityCredentials.outputs.available !== 'true') {
    return fail(
      'No Unity credentials in this run, so no Windows job ran.',
      'A maintainer can run them on this branch with "Run workflow".',
    );
  }

  const skipped = Object.keys(testJobs).filter((id) => testJobs[id].result === 'skipped');
  if (skipped.length > 0) return fail(`Skipped as a whole: ${skipped.join(', ')}.`);

  const windowsJobs = jobs.filter((job) => job.labels.some((label) => label.startsWith('windows')));
  if (windowsJobs.length === 0) return fail('This run holds no Windows job.');

  const unpassed = windowsJobs.filter((job) => job.conclusion !== 'success');
  if (unpassed.length > 0) {
    return fail(
      `${unpassed.length} of ${windowsJobs.length} Windows jobs did not pass:`,
      ...unpassed.map((job) => `- ${job.name}: ${job.conclusion ?? 'not finished'}`),
    );
  }

  return { passed: true, lines: [`All ${windowsJobs.length} Windows jobs passed.`] };
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function fetchPage(url, token, { fetch, wait, log }) {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' };

  for (let attempt = 1; ; attempt++) {
    let failure;
    try {
      const response = await fetch(url, { headers });
      if (response.ok) return await response.json();

      failure = `GitHub answered ${response.status}`;
      if (response.status < 500) attempt = attempts;
    } catch (error) {
      failure = `GitHub could not be reached (${error.message})`;
    }

    if (attempt >= attempts) throw new Error(`${failure} for ${url}`);
    log(`${failure}; asking again (${attempt} of ${attempts}).`);
    await wait(attempt * 5000);
  }
}

export async function fetchJobs(
  { api, repository, runId, attempt, token },
  io = { fetch: globalThis.fetch, wait: sleep, log: console.log },
) {
  const url = `${api}/repos/${repository}/actions/runs/${runId}/attempts/${attempt}/jobs`;
  const jobs = [];

  for (let page = 1; ; page++) {
    const body = await fetchPage(`${url}?per_page=${jobsPerPage}&page=${page}`, token, io);
    jobs.push(...body.jobs);
    if (body.jobs.length === 0 || jobs.length >= body.total_count) return jobs;
  }
}

async function main(env) {
  const jobs = await fetchJobs({
    api: env.GITHUB_API_URL,
    repository: env.GITHUB_REPOSITORY,
    runId: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    token: env.GITHUB_TOKEN,
  });
  const { passed, lines } = judgeWindowsJobs({ needs: JSON.parse(env.NEEDS), jobs });
  const report = lines.join('\n');

  console.log(report);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${report}\n`);
  if (!passed) {
    console.log(`::error title=Windows tests::${lines[0]}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.env);
}
