export const MAX_OUTPUT_BYTES = 64 * 1024;

// Normalize transport wrappers only. Never invent an empty result from prose,
// repair truncated edits, or choose between multiple proposals.
export function parseMemoryOutput(answer, purpose) {
  if (typeof answer !== 'string' || !answer.trim()) throw new Error('Invalid learning result: empty response');
  if (Buffer.byteLength(answer) > MAX_OUTPUT_BYTES) throw new Error('Learning output exceeded bound');
  const text = answer.trim();
  let output;
  try {
    output = JSON.parse(text);
  } catch {
    const fences = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (fences.length > 1) throw new Error('Invalid learning result: multiple responses');
    const candidate = fences[0]?.[1] ?? (first >= 0 && last > first ? text.slice(first, last + 1) : '');
    if (candidate !== text && /[{}]/.test(text.replace(fences[0]?.[0] ?? candidate, '')))
      throw new Error('Invalid learning result: multiple responses');
    try { output = JSON.parse(candidate); }
    catch { throw new Error('Invalid learning result: malformed JSON'); }
  }
  if (purpose === 'dream') {
    if (typeof output === 'string') {
      try { output = JSON.parse(output); }
      catch { throw new Error('Invalid learning result: malformed JSON'); }
    }
    // Some providers return the edits array directly. All edits still pass
    // the server's path, evidence, revision and protected-page checks.
    if (Array.isArray(output)) output = { pages: output };
  }
  if (!Array.isArray(output?.pages)) throw new Error('Invalid learning result: missing pages');
  if (output.pages.length > 12) throw new Error('Invalid learning result: too many pages');
  return output;
}
