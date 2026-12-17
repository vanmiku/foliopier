// A custom network address only changes the links FolioPier AI writes; it renames
// nothing. So it has to open this installation already, and that is checked from
// here before it is saved: the name resolves, the server accepts it as its own
// name, and the answer carries this installation's id.
// Returns null when the address opens this workbench, otherwise the reason:
// 'name' (cannot be resolved), 'unreachable', 'certificate', 'host' (the server
// answered but does not accept that name) or 'identity' (something else answered).
export async function checkNetworkAddress(origin, { installationId, fetch = globalThis.fetch, timeoutMs = 3000 } = {}) {
  let r;
  try {
    // Never follow a redirect: the answer has to come from the address itself.
    r = await fetch(origin + '/healthz', { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    r.body?.cancel().catch(() => {});
  } catch (e) {
    const code = String(e?.cause?.code || e?.code || '');
    if (/^(ENOTFOUND|EAI_AGAIN|EAI_NONAME|EAI_NODATA|EAI_FAIL)$/.test(code)) return 'name';
    if (/CERT|TLS|SSL|ISSUER|SELF_SIGNED/.test(code)) return 'certificate';
    return 'unreachable';
  }
  // The content port answers with the same id but no workbench marker: its address opens no workbench pages.
  if (r.status === 200 && installationId && r.headers.get('x-mydash-id') === installationId && r.headers.get('x-mydash-side') === 'workbench') return null;
  return r.status === 421 ? 'host' : 'identity';
}
