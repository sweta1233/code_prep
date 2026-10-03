import type { CodeExecutor } from './CodeExecutor.js';
import { Judge0Executor } from './Judge0Executor.js';
import { LocalExecutor } from './LocalExecutor.js';
import { config } from '../../config.js';

export const executor: CodeExecutor = config.executor === 'judge0' ? new Judge0Executor() : new LocalExecutor();
export const executorIsLocal = config.executor !== 'judge0';
export type { CodeExecutor } from './CodeExecutor.js';
