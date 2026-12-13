import { apiPath } from './base-path.js';
import { parseResolvedConfig, type ResolvedConfig } from './config.js';

/** Persist completion and the first default together; reconcile a lost reply
 * against durable configuration before offering another save. */
export async function completeAgentOnboarding(harness?: ResolvedConfig['ai']['defaultHarness']): Promise<ResolvedConfig> {
  const matches = (config: ResolvedConfig) => config.ai.onboardingCompleted && (!harness || config.ai.defaultHarness === harness);
  try {
    const response = await fetch(apiPath('/api/config'), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ai: { onboarding_completed: true, ...(harness ? { default_harness: harness } : {}) } }),
    });
    if (!response.ok) throw new Error('Setup wasn’t saved');
    const config = parseResolvedConfig(await response.json());
    if (!matches(config)) throw new Error('Setup wasn’t confirmed');
    return config;
  } catch {
    try {
      const response = await fetch(apiPath('/api/config'), { cache: 'no-store' });
      if (response.ok) {
        const config = parseResolvedConfig(await response.json());
        if (matches(config)) return config;
      }
    } catch { /* Keep setup available until persistence can be confirmed. */ }
    throw new Error('Couldn’t confirm setup — try again');
  }
}
