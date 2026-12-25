import * as fs from 'node:fs';
import yaml from 'js-yaml';
import { fetchJobs, judgeWindowsJobs } from '../scripts/windows-gate.mjs';

const needs = (overrides = {}) => ({
  unityCredentials: { result: 'success', outputs: { available: 'true' } },
  testRunnerInPlayMode: { result: 'success' },
  ...overrides,
});

const job = (runner: string, conclusion: string | null = 'success') => ({
  name: `Test play mode (${runner})`,
  labels: [runner],
  conclusion,
});

describe('judgeWindowsJobs', () => {
  it('passes when every Windows job succeeded', () => {
    const verdict = judgeWindowsJobs({ needs: needs(), jobs: [job('windows-2022')] });

    expect(verdict).toEqual({ passed: true, lines: ['All 1 Windows jobs passed.'] });
  });

  it('ignores a failed job on another runner', () => {
    const verdict = judgeWindowsJobs({
      needs: needs({ testRunnerInPlayMode: { result: 'failure' } }),
      jobs: [job('windows-2022'), job('ubuntu-latest', 'failure')],
    });

    expect(verdict.passed).toBe(true);
  });

  it.each(['failure', 'cancelled', 'timed_out', 'skipped', null])(
    'fails on a Windows job that concluded %s',
    (conclusion) => {
      const verdict = judgeWindowsJobs({
        needs: needs(),
        jobs: [job('windows-2022'), job('windows-2022', conclusion)],
      });

      expect(verdict.passed).toBe(false);
      expect(verdict.lines).toContain(
        `- Test play mode (windows-2022): ${conclusion ?? 'not finished'}`,
      );
    },
  );

  it('fails with the way to run them when the run has no Unity credentials', () => {
    const verdict = judgeWindowsJobs({
      needs: needs({ unityCredentials: { result: 'success', outputs: { available: 'false' } } }),
      jobs: [],
    });

    expect(verdict.passed).toBe(false);
    expect(verdict.lines.join(' ')).toContain('Run workflow');
  });

  it('fails when the credentials check itself did not pass', () => {
    const verdict = judgeWindowsJobs({
      needs: needs({ unityCredentials: { result: 'failure', outputs: {} } }),
      jobs: [],
    });

    expect(verdict.passed).toBe(false);
    expect(verdict.lines.join(' ')).toContain('credentials check');
  });

  it('fails when a test job was skipped as a whole', () => {
    const verdict = judgeWindowsJobs({
      needs: needs({ testRunnerInStandalone: { result: 'skipped' } }),
      jobs: [job('windows-2022')],
    });

    expect(verdict.passed).toBe(false);
    expect(verdict.lines.join(' ')).toContain('testRunnerInStandalone');
  });

  it('fails when the run holds no Windows job', () => {
    const verdict = judgeWindowsJobs({ needs: needs(), jobs: [job('ubuntu-latest')] });

    expect(verdict.passed).toBe(false);
  });
});

describe('fetchJobs', () => {
  const run = { api: 'https://api.test', repository: 'o/r', runId: '7', attempt: '2', token: 't' };
  const page = (names: string[], total: number) =>
    Response.json({ total_count: total, jobs: names.map((name) => ({ name })) });
  const noWait = async () => {};
  const log = () => {};

  it('reads every page of the attempt', async () => {
    const urls: string[] = [];
    const pages = [page(['a'], 2), page(['b'], 2)];
    const fetch = async (url: string) => {
      urls.push(url);
      return pages.shift()!;
    };

    const jobs = await fetchJobs(run, { fetch, wait: noWait, log });

    expect(jobs.map(({ name }) => name)).toEqual(['a', 'b']);
    expect(urls).toEqual([
      'https://api.test/repos/o/r/actions/runs/7/attempts/2/jobs?per_page=30&page=1',
      'https://api.test/repos/o/r/actions/runs/7/attempts/2/jobs?per_page=30&page=2',
    ]);
  });

  it('asks again after a server error and says so', async () => {
    const answers = [new Response('', { status: 502 }), page(['a'], 1)];
    const said: string[] = [];
    const io = {
      fetch: async () => answers.shift()!,
      wait: noWait,
      log: (line: string) => said.push(line),
    };

    const jobs = await fetchJobs(run, io);

    expect(jobs).toHaveLength(1);
    expect(said).toEqual(['GitHub answered 502; asking again (1 of 5).']);
  });

  it('asks again after a dropped connection', async () => {
    const answers = [new TypeError('fetch failed'), page(['a'], 1)];
    const fetch = async () => {
      const answer = answers.shift()!;
      if (answer instanceof Error) throw answer;
      return answer;
    };

    const jobs = await fetchJobs(run, { fetch, wait: noWait, log });

    expect(jobs).toHaveLength(1);
  });

  it('asks again when the connection drops while the answer is read', async () => {
    const dropped = Response.json({});
    vi.spyOn(dropped, 'json').mockRejectedValue(new TypeError('terminated'));
    const answers = [dropped, page(['a'], 1)];

    const jobs = await fetchJobs(run, { fetch: async () => answers.shift()!, wait: noWait, log });

    expect(jobs).toHaveLength(1);
  });

  it('gives up with the reason when the connection stays down', async () => {
    let asked = 0;
    const fetch = async () => {
      asked++;
      throw new TypeError('fetch failed');
    };

    await expect(fetchJobs(run, { fetch, wait: noWait, log })).rejects.toThrow('fetch failed');
    expect(asked).toBe(5);
  });

  it('does not ask again after a refusal', async () => {
    let asked = 0;
    const fetch = async () => {
      asked++;
      return new Response('', { status: 403 });
    };

    await expect(fetchJobs(run, { fetch, wait: noWait, log })).rejects.toThrow('403');
    expect(asked).toBe(1);
  });

  it('gives up with the status when the error stays', async () => {
    const fetch = async () => new Response('', { status: 502 });

    await expect(fetchJobs(run, { fetch, wait: noWait, log })).rejects.toThrow('502');
  });
});

describe('the Windows tests job', () => {
  const { jobs } = yaml.load(fs.readFileSync('.github/workflows/main.yml', 'utf8')) as {
    jobs: Record<string, any>;
  };
  const windowsMatrixJobs = Object.keys(jobs).filter((id) =>
    jobs[id].strategy?.matrix?.baseRunner?.some((runner: string) => runner.startsWith('windows')),
  );

  it('waits for every job that runs on Windows', () => {
    expect(windowsMatrixJobs.length).toBeGreaterThan(0);
    expect(jobs.windowsTests.needs).toEqual(['unityCredentials', ...windowsMatrixJobs]);
  });

  it('is handed none of the Unity credentials', () => {
    const { env } = yaml.load(fs.readFileSync('.github/workflows/main.yml', 'utf8')) as {
      env: Record<string, string>;
    };
    const credentials = Object.keys(env).filter((name) => name.startsWith('UNITY_'));

    expect(credentials.length).toBeGreaterThan(0);
    expect(jobs.windowsTests.env).toEqual(
      Object.fromEntries(credentials.map((name) => [name, ''])),
    );
  });

  it('reports even when a job it waits for failed or was skipped', () => {
    expect(jobs.windowsTests.if).toBe('always()');
    expect(jobs.windowsTests.name).toBe('Windows tests');
  });
});
