import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';

export function temporaryHome(): void {
  let path: string;
  beforeEach(async () => {
    path = await mkdtemp(join(tmpdir(), 'flowagent-test-'));
    vi.stubEnv('FLOWAGENT_HOME', path);
    vi.stubEnv('FLOWAGENT_ACTOR', undefined);
    vi.stubEnv('FLOWAGENT_LANG', 'en');
    vi.stubEnv('FLOWAGENT_ORCA', 'off');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(path, { recursive: true, force: true });
  });
}
