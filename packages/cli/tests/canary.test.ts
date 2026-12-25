import { describe, expect, it } from 'vitest';
import { runCanarySelfTest } from '../src/canary.js';
import { runLiveDemo } from '../src/cli.js';

describe('Kavrail canary self-test & live demo', () => {
  it('passes all 10 canary leak checks with zero leaks', () => {
    const report = runCanarySelfTest();
    expect(report.failures).toEqual([]);
    expect(report.passed).toBe(10);
    expect(report.total).toBe(10);
  });

  it('runLiveDemo executes real loopback proxy, MCP rug-pull, loop breaker, and canary suite', async () => {
    const result = await runLiveDemo();
    expect(result.ok).toBe(true);
    expect(result.receipt).toContain('HTTP PROXY     : PASS');
    expect(result.receipt).toContain('MCP RUG-PULL   : BLOCKED (-32001)');
    expect(result.receipt).toContain('LOOP BREAKER   : BLOCKED (-32002)');
    expect(result.receipt).toContain('CANARY SUITE   : 10/10 PASS');
  });
});
