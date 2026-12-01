'use strict';
// A session id written where the agent's name belongs.
//
// post_message({ to: "<uuid>" }) is a mistake agents make often (#13759: to_agent = the helper's conversation id, toSession empty):
// the board stored the id as the addressee's NAME, no window is called that, the message was read by nobody and nobody was told.
// An id in `to` is an address, and `toSession` is where an address goes. So it is moved there, and the agent is worked out from the
// window by the caller (router.agentOf) the way it already is for any post that names only a session.
//
// Narrow on purpose: only a bare UUID or a `local_<hex>` id is moved; a name, "all" or anything else is left exactly as it was.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL = /^local_[0-9a-f]{6,}(-[0-9a-f]{4}){0,4}(-[0-9a-f]{12})?$/i;

const isSessionId = s => UUID.test(String(s || '').trim()) || LOCAL.test(String(s || '').trim());

// -> { toAgent, toSession, moved }
function fixTo(toAgent, toSession) {
  const to = String(toAgent || '').trim();
  const ses = String(toSession || '').trim();
  if (!isSessionId(to)) return { toAgent: toAgent || '', toSession: ses, moved: false };
  if (ses && ses !== 'all' && ses !== to) return { toAgent: '', toSession: ses, moved: true };   // the explicit address wins; the id is dropped
  return { toAgent: '', toSession: to, moved: true };
}

module.exports = { fixTo, isSessionId };
