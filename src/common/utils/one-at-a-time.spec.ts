import { oneAtATime } from './one-at-a-time';

describe('oneAtATime', () => {
  it('never overlaps tasks, keeps the call order and returns each result', async () => {
    const run = oneAtATime();
    const events: string[] = [];
    const task = (name: string) => async () => {
      events.push(`start ${name}`);
      await new Promise((resolve) => setImmediate(resolve));
      events.push(`end ${name}`);
      return name;
    };

    await expect(
      Promise.all([run(task('a')), run(task('b')), run(task('c'))]),
    ).resolves.toEqual(['a', 'b', 'c']);
    expect(events).toEqual([
      'start a',
      'end a',
      'start b',
      'end b',
      'start c',
      'end c',
    ]);
  });

  it('gives the failure to its caller and goes on with the next task', async () => {
    const run = oneAtATime();
    const failed = run(() => Promise.reject(new Error('boom')));
    const next = run(() => Promise.resolve('ok'));

    await expect(failed).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
  });
});
