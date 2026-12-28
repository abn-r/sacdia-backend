/**
 * Runs the tasks given to it one after another, in call order. For work whose
 * memory peak must not multiply with concurrent requests: later callers wait
 * for their turn instead of failing. A failed task does not stop the next one.
 *
 * Per process: two instances of the API have one queue each.
 */
export function oneAtATime(): <T>(task: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (task) => {
    const run = last.then(task);
    last = run.catch(() => undefined);
    return run;
  };
}
