import type { ExecutionRequest, ExecutionJob, ExecutionResult } from '@codeprep/shared';

export type { ExecutionRequest, ExecutionResult, ExecutionJob, ExecutionStatus, LanguageKey } from '@codeprep/shared';

/**
 * The one abstraction the rest of the app is allowed to talk to.
 * Judge0 today, a custom sandbox tomorrow — nothing else changes.
 */
export interface CodeExecutor {
  submit(request: ExecutionRequest): Promise<ExecutionJob>;
  poll(job: ExecutionJob): Promise<ExecutionResult | 'pending'>;
}
