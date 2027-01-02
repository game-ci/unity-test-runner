import * as fs from 'node:fs';
import yaml from 'js-yaml';

describe('the test workflow', () => {
  const { concurrency } = yaml.load(fs.readFileSync('.github/workflows/main.yml', 'utf8')) as {
    concurrency: Record<string, unknown>;
  };

  it('puts the runs of every branch in one queue', () => {
    expect(concurrency.group).toBe('${{ github.workflow }}');
  });

  it('keeps every waiting run and cancels none', () => {
    expect(concurrency.queue).toBe('max');
    expect(concurrency['cancel-in-progress']).toBeUndefined();
  });
});
