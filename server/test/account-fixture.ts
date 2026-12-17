import { it } from 'vitest';
import { accountModule } from '../src/ai/account.js';

export const withAccount = it.runIf(Boolean(accountModule));
export const streamResponse = accountModule?.streamResponse!;
