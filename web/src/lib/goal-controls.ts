/** Reset is the existing restart of a finished goal via resume. It keeps the
 * approved objective and ledger history; native counter behavior is adapter-owned. */
export function goalControl(state:string, humanPaused:boolean): {action:'pause'|'resume';label:'Pause'|'Resume'|'Reset'} {
  if (humanPaused || state === 'paused' || state === 'blocked') return {action:'resume',label:'Resume'};
  if (['complete','completed','achieved','ended','stalled','cancelled','error','uncertain','usage_limited','budget_limited','cap_hit'].includes(state)) return {action:'resume',label:'Reset'};
  return {action:'pause',label:'Pause'};
}
