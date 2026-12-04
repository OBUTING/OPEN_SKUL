// Staff messaging endpoints. The rules live in services/messaging.js.
const { query } = require('../config/db');
const asyncHandler = require('../utils/asyncHandler');
const { logAction } = require('../middleware/audit');
const messaging = require('../services/messaging');

// The people (and broadcast channels) I can write to, arranged by section, with unread counts.
const getContacts = asyncHandler(async (req, res) => {
  res.json(await messaging.buildContacts({ query }, req.user));
});

const getUnreadCount = asyncHandler(async (req, res) => {
  res.json({ unread: await messaging.unreadTotal({ query }, req.user.id) });
});

// One conversation, by thread id, by the other person (?userId=) or by channel (?group=). ?before=, ?after= and ?limit= page through it.
const getConversation = asyncHandler(async (req, res) => {
  const { threadId, userId, group, before, after, limit } = req.query;
  res.json(await messaging.loadConversation({ query }, req.user, { threadId, userId, groupKey: group, before, after, limit }));
});

const markThreadRead = asyncHandler(async (req, res) => {
  await messaging.markRead({ query }, req.user, req.params.id);
  res.json({ ok: true, unread: await messaging.unreadTotal({ query }, req.user.id) });
});

const sendDirect = asyncHandler(async (req, res) => {
  const { message, threadId } = await messaging.sendDirect({ query }, req.user, req.params.userId, req.body.body);
  res.status(201).json({ message: { ...message, sender_name: req.user.full_name }, threadId });
});

// Only the administration posts to a whole group; everyone else replies privately.
const postToGroup = asyncHandler(async (req, res) => {
  const { message, threadId, recipients } = await messaging.postToGroup({ query }, req.user, req.params.key, req.body.body);
  // the audit trail records that a broadcast happened, never what it said
  await logAction(req, { action: 'message.broadcast', entityType: 'message_group', entityId: req.params.key, details: { recipients } });
  res.status(201).json({ message: { ...message, sender_name: req.user.full_name }, threadId, recipients });
});

module.exports = { getContacts, getUnreadCount, getConversation, markThreadRead, sendDirect, postToGroup };
