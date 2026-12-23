// The state of a session that no hook reports, read from its own records. A crash leaves a turn open there for good: after this long
// without a new entry, nothing is claimed about it.
const QUIET = { busy: 30 * 60_000, needs_input: 24 * 3600_000 };
export const quietState = (turn, at) => (QUIET[turn] && Date.now() - at > QUIET[turn] ? 'unknown' : turn || 'unknown');
