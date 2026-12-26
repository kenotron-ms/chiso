// The component owns payloads, routes, and I/O. These decisions use only
// input identity, transport observations, and the visible journal.
type InputAttempt = Readonly<{ id: string; sessionId: string; host: string }>;
type InputEffect = 'check-receipt' | 'keep-accepted' | 'keep-optimistic' | 'restore-draft' | 'release-files';

export type InputObservation =
  | { type: 'response'; outcome: 'ok' | 'not-sent' | 'unknown' }
  | { type: 'receipt'; accepted: readonly string[] };

type InputJournalEvent = Readonly<{ id?: string; type: string; inputId?: string; at?: string }>;
type InputRow = Readonly<{
  id?: string;
  key: number;
  kind: string;
  at?: string;
  optimistic?: Readonly<{ after?: string; afterInput?: string; generationId?: string }>;
}>;

export function startChatInput(attempt: InputAttempt, busy: boolean, generationId?: string) {
  return {
    type: 'post',
    attempt,
    kind: busy ? 'steer' : 'user',
    generationId: busy ? generationId : undefined,
  } as const;
}

export function settleChatInput(
  attempt: InputAttempt,
  current: Readonly<{ sessionId: string; host: string; events: readonly InputJournalEvent[] }>,
  observation: InputObservation,
): InputEffect {
  if (attempt.sessionId !== current.sessionId || attempt.host !== current.host) return 'release-files';
  if (current.events.some(event => event.type === 'input.accepted' && event.inputId === attempt.id)) return 'keep-accepted';
  if (observation.type === 'receipt') {
    // The lookup ends this request's recovery. A missing ID leaves the row
    // optimistic until the same input appears in the journal.
    return observation.accepted.includes(attempt.id) ? 'keep-accepted' : 'keep-optimistic';
  }
  switch (observation.outcome) {
    case 'ok': return 'keep-optimistic'; // Wait for the journal to replace the display row.
    case 'not-sent': return 'restore-draft';
    case 'unknown': return 'check-receipt';
  }
}

export function findChatInputRow(rows: readonly InputRow[], id?: string, pendingKey?: number) {
  const matches = (row: InputRow) => row.kind === 'user' && row.id === id;
  const pendingIndex = pendingKey === undefined ? -1 : rows.findIndex(row => row.key === pendingKey && matches(row));
  const index = pendingIndex >= 0 || !id ? pendingIndex : rows.findIndex(matches);
  return { index, wasPending: pendingIndex >= 0 };
}

export function placeOptimisticInputs<Row extends InputRow>(
  rows: readonly Row[],
  events: readonly InputJournalEvent[],
): ReadonlyMap<number, readonly Row[]> {
  const anchors = new Map<string, number>();
  const inputs = new Map<string, number>();
  for (const [index, event] of events.entries()) {
    if (event.id && !anchors.has(event.id)) anchors.set(event.id, index);
    if ((event.type === 'input.accepted' || event.type === 'input.submitted') && event.inputId && !inputs.has(event.inputId)) {
      inputs.set(event.inputId, index);
    }
  }
  const positions = new Map<number, Row[]>();
  for (const row of rows) {
    if (row.kind !== 'user' || !row.optimistic || !row.id || inputs.has(row.id)) continue;
    const time = row.at ? Date.parse(row.at) : NaN;
    const fallback = events.findIndex(event => event.at && time <= Date.parse(event.at));
    const after = anchors.get(row.optimistic.after || '') ?? (fallback < 0 ? events.length - 1 : fallback - 1);
    // Follow earlier inputs even while they are still optimistic.
    const position = Math.max(after, inputs.get(row.optimistic.afterInput || '') ?? -1);
    const atPosition = positions.get(position) ?? [];
    atPosition.push(row);
    positions.set(position, atPosition);
    inputs.set(row.id, position);
  }
  return positions;
}

export function chatReconnectAction(
  away: number,
  status: Readonly<{ suspended: boolean; failed: boolean; failures: number; hasTimer: boolean; streamOpen: boolean }>,
) {
  if (away < 250 && !status.suspended && !status.failed) return 'skip';
  if (status.suspended || status.failed || away > 60_000 || (status.failures > 0 && !status.hasTimer)) return 'reload-recent';
  return status.streamOpen ? 'reopen-cursor' : 'keep-connection';
}
