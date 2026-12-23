// Which comments were handed to which conversation, kept in the item's responses.json (commentSends) before anything goes out:
//   { nonce, session, cids, text, at, state: 'sending' | 'sent' | 'uncertain' } (text only while it is 'sending')
// Each comment names the send that has it (agentDelivery.nonce). The claim is made under the responses lock, so two tabs, a retry or a
// restart cannot hand the same comment over twice. A retry gets the stored answer, or repeats the stored message to the stored conversation.
import { updateResponses, openComments } from './responses.mjs';

const KEPT = 50;
const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

// The conversation a comment was handed to still has it, or may have it. fate(session, nonce): 'unsent' (it certainly never left),
// 'stored' (it left, or may have) or 'none' (no trace of it); sending(nonce): this server is handing it over right now.
export function stillDelivered(comment, sends, { fate, sending = () => false }) {
  const d = comment.agentDelivery;
  if (!d) return false;
  if (!d.nonce || sending(d.nonce)) return true;
  const known = fate(d.session, d.nonce);
  // no trace is an answer only for a send that was cut off before it was handed over (the service stopped in between)
  return known === 'stored' || (known === 'none' && sends.find((x) => x.nonce === d.nonce)?.state !== 'sending');
}
// The comments as the page shows them: one whose message was cancelled, expired or refused is open again
export const shownComments = (responses, how) =>
  responses.comments.map((c) => {
    if (c.status !== 'open' || !c.agentDelivery || stillDelivered(c, responses.commentSends, how)) return c;
    const { agentDelivery, ...rest } = c;
    return rest;
  });

// build(comments, responses): { session, text } for these open comments, or null when no conversation may have them.
// { send } to hand over (replay: true when this very message was claimed before), or { refused, session? }: 'changed' (a comment is
// closed, gone, or this nonce no longer stands), 'sent' (another message has one of them) or 'unavailable'
export const claimComments = (p, s, { nonce, cids }, build, how) =>
  updateResponses(p, s, (r) => {
    const ids = [...new Set(cids)], prior = r.commentSends.find((x) => x.nonce === nonce);
    if (prior) {
      const held = ids.every((id) => r.comments.find((c) => c.id === id)?.agentDelivery?.nonce === nonce);
      if (!same(ids, prior.cids) || !held || how.fate(prior.session, nonce) === 'unsent') return { refused: 'changed' };
      return { send: { ...prior }, replay: true };
    }
    const comments = openComments(r).filter((c) => ids.includes(c.id));
    if (comments.length !== ids.length) return { refused: 'changed' };
    const taken = comments.find((c) => stillDelivered(c, r.commentSends, how));
    if (taken) return { refused: 'sent', session: taken.agentDelivery.session };
    const to = build(comments, r);
    if (!to) return { refused: 'unavailable' };
    const at = new Date().toISOString(), send = { nonce, session: to.session, cids: ids, text: to.text, at, state: 'sending' };
    r.commentSends = [...r.commentSends, send].slice(-KEPT);
    for (const c of comments) c.agentDelivery = { session: to.session, marker: '', at, nonce };
    return { send: { ...send } };
  });

// How the hand-over ended: 'sent', 'uncertain' (it may have arrived: the comments stay with it) or 'refused' (they are open again)
export const settleComments = (p, s, nonce, outcome) =>
  updateResponses(p, s, (r) => {
    const send = r.commentSends.find((x) => x.nonce === nonce);
    if (!send) return;
    const held = r.comments.filter((c) => c.agentDelivery?.nonce === nonce);
    if (outcome === 'refused') {
      r.commentSends = r.commentSends.filter((x) => x !== send);
      for (const c of held) delete c.agentDelivery;
      return;
    }
    send.state = outcome;
    delete send.text;
    for (const c of held) {
      if (outcome === 'uncertain') c.agentDelivery.uncertain = true;
      else delete c.agentDelivery.uncertain;
    }
  });
