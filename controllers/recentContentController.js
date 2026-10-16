'use strict';

const { getCurrentUserId } = require('../utils/currentUser');
const errorResponse = require('../utils/errorResponse');
const databaseError = require('../utils/databaseError');
const { createRecentContentRepository } = require('../repositories/recentContentRepository');
const createRecentContentController = ({ repository, enabled = () => process.env.RECENT_CONTENT_ENABLED === 'true' } = {}) => {
  const getRepository = () => repository || createRecentContentRepository(require('../config/db'));
  const allowed = res => enabled() || (errorResponse(res, 503, 'RECENT_CONTENT_DISABLED', 'Recent content history is disabled.'), false);
  return {
    async list(req, res) {
      const userId = getCurrentUserId(req, res);
      if (userId === null || !allowed(res)) return;
      if (Object.keys(req.query || {}).some(key => key !== 'limit')) return errorResponse(res, 400, 'INVALID_REQUEST', 'Only limit is accepted.');
      const raw = req.query?.limit;
      const limit = raw === undefined ? 20 : typeof raw === 'string' && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) return errorResponse(res, 400, 'INVALID_LIMIT', 'limit must be between 1 and 50.');
      try { return res.json({ success: true, contents: await getRepository().list(userId, limit) }); }
      catch (error) { return databaseError(res, error, req); }
    },
    async record(req, res) {
      const userId = getCurrentUserId(req, res);
      if (userId === null || !allowed(res)) return;
      const contentId = req.params.contentId;
      const body = req.body;
      if (typeof contentId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(contentId)
        || BigInt(contentId) > 18446744073709551615n
        || Object.keys(req.query || {}).length || (body !== undefined && (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length))) {
        return errorResponse(res, 400, 'INVALID_REQUEST', 'Internal content ID and an empty body are required.');
      }
      try {
        const result = await getRepository().record(userId, contentId);
        if (result.status === 'INACTIVE_USER') return errorResponse(res, 401, 'INVALID_ACCESS_TOKEN', 'Inactive account.');
        if (result.status === 'CONTENT_NOT_FOUND') return errorResponse(res, 404, 'NOT_FOUND', 'Content unavailable.');
        return res.json({ success: true, contentId: result.contentId, lastViewedAt: result.lastViewedAt });
      } catch (error) { return databaseError(res, error, req); }
    },
  };
};
module.exports = { createRecentContentController };
