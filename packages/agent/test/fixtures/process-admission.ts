import { createRuntime, type RuntimeOptions } from '../../src';
import type { ExecutionResources } from '../../src/execution/resources';

export interface AdmissionFixture {
  processAdmission?: { acquire(signal: AbortSignal): Promise<() => void> };
}

/** Delay a process slot on this test runtime only, after authorization and before dispatch. */
export function createAdmissionRuntime({
  processAdmission,
  ...options
}: RuntimeOptions & AdmissionFixture) {
  const runtime = createRuntime(options);
  if (!processAdmission) return runtime;
  const resources = Reflect.get(
    Reflect.get(Reflect.get(runtime, 'execution'), 'options'),
    'resources',
  ) as ExecutionResources;
  const acquire = resources.acquire.bind(resources);
  resources.acquire = async (request, scope, signal) => {
    const release = await acquire(request, scope, signal);
    if (request?.slot !== 'process') return release;
    try {
      const resume = await processAdmission.acquire(signal);
      return () => {
        resume();
        release();
      };
    } catch (error) {
      release();
      throw error;
    }
  };
  return runtime;
}
