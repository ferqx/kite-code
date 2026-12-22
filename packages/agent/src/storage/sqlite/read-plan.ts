import type { Row } from './operations/contracts';
export type ReadPlan<T> = Generator<Promise<Row[]>, T, Row[]>;

// Resume the same transaction, including its rollback handler, on success or failure.
// Synchronous drivers run to completion without an asynchronous boundary.
export function runReadPlan<T>(plan: ReadPlan<T>): T | Promise<T> {
  function advance(step: IteratorResult<Promise<Row[]>, T>): T | Promise<T> {
    if (step.done) return step.value;
    return step.value.then(
      (rows) => advance(plan.next(rows)),
      (error) => advance(plan.throw(error)),
    );
  }
  return advance(plan.next());
}
