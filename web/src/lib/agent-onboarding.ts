import { apiPath } from './base-path.js';
import { parseResolvedConfig, type ResolvedConfig } from './config.js';

async function readCompletionConfig():Promise<ResolvedConfig> {
  const response=await fetch(apiPath('/api/config'),{cache:'no-store',signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw new Error('Setup unavailable');
  return parseResolvedConfig(await response.json());
}

/** Persist completion and the first default together. Reconcile before any
 * retry, including when an earlier acknowledgement and its read both stalled. */
export async function completeAgentOnboarding(harness?: ResolvedConfig['ai']['defaultHarness']): Promise<ResolvedConfig> {
  const matches = (config: ResolvedConfig) => config.ai.onboardingCompleted && (!harness || config.ai.defaultHarness === harness);
  const unavailable=()=>new Error('Couldn’t confirm setup — try again');
  // A failed observation cannot authorize another write of an uncertain save.
  let before:ResolvedConfig;
  try {
    before=await readCompletionConfig();
    if(before.ai.onboardingCompleted)return before;
  } catch {throw unavailable();}
  try {
    const response = await fetch(apiPath('/api/config'), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Chiso-Onboarding':'1', 'X-Chiso-Expected-Default':before.ai.defaultHarness }, signal:AbortSignal.timeout(10000),
      body: JSON.stringify({ ai: { onboarding_completed: true, ...(harness ? { default_harness: harness } : {}) } }),
    });
    if (!response.ok) throw unavailable();
    const config = parseResolvedConfig(await response.json());
    if (!matches(config) && !(config.ai.onboardingCompleted&&response.headers.get('X-Chiso-Onboarding-Outcome')==='retained')) throw unavailable();
    return config;
  } catch {
    try {
      const config=await readCompletionConfig();
      if(config.ai.onboardingCompleted)return config;
    } catch { /* Retain setup until durable state can be observed. */ }
    throw unavailable();
  }
}
