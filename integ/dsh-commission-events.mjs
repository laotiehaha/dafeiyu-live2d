const validTurn = value => (Number.isSafeInteger(value) && value >= 0) ||
  (typeof value === 'string' && /^[\w.:-]{1,128}$/.test(value));
const validSeq = value => Number.isSafeInteger(value) && value >= 0;

export function isCommissionSource(events, sessionId, petSessionId) {
  const head = events?.[0], meta = head?.data || head;
  return head?.type === 'session' && meta.id === sessionId && sessionId !== petSessionId &&
    meta.origin !== 'subagent' && !(Number(meta.delegationDepth) > 0) && meta.agentPreset !== 'bigfish-pet';
}

function roundEvent(row) {
  const turn = row?.data?.turn;
  const at = Number(row?.time);
  if (!validSeq(row?.seq) || !validTurn(turn) || !Number.isSafeInteger(at) || at < 0 ||
      !['turn/start', 'turn/end'].includes(row.type)) return null;
  // DSH end reason has no verified task-level success semantics.
  return { type: row.type, seq: row.seq, at, turn };
}

export function selectedRound(events) {
  let cursor = -1, round = null;
  for (const row of events) {
    if (validSeq(row?.seq)) cursor = Math.max(cursor, row.seq);
    const event = roundEvent(row);
    if (!event) continue;
    if (event.type === 'turn/start') round = { seq: event.seq, turn: event.turn };
    else if (round && String(round.turn) === String(event.turn) && event.seq > round.seq) round = null;
  }
  return { cursor, round };
}

export function commissionEvents(events, scope) {
  const selected = [];
  let turn = scope.turn;
  let after = scope.afterSeq;
  if (turn !== null && !events.some(row => row?.type === 'turn/start' && row.seq === after && String(row.data?.turn) === String(turn))) return [];
  for (const row of events) {
    if (!(row?.seq > after)) continue;
    const event = roundEvent(row);
    if (!event) continue;
    if (turn === null && event.type === 'turn/start' && event.at >= scope.afterAt) {
      selected.push(event);
      turn = event.turn;
      after = event.seq;
    } else if (turn !== null && event.type === 'turn/end' && String(turn) === String(event.turn)) {
      selected.push(event);
      break;
    } else if (turn !== null && event.type === 'turn/start' && String(turn) === String(event.turn)) break;
  }
  return selected.map(event => ({ ...event, sessionId: scope.sessionId }));
}
