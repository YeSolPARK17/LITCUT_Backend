const errorResponse = require('../utils/errorResponse');

const createOnboardingController = ({ getService }) => ({
  async get(req, res, next) {
    try {
      const result = await getService().get(req.user?.id);
      return res.json({ success: true, ...result });
    } catch (error) {
      return next(error);
    }
  },

  async save(req, res, next) {
    try {
      const result = await getService().save(req.user?.id, req.body);
      return res.json({ success: true, ...result });
    } catch (error) {
      return next(error);
    }
  },

  async options(req, res, next) {
    try {
      const options = await getService().options(req.user?.id, req.query);
      return res.json({ success: true, options });
    } catch (error) {
      return next(error);
    }
  },

  error(error, req, res, next) {
    if (res.headersSent) return next(error);
    const status = Number.isInteger(error.status) ? error.status : 500;
    const code = status === 500 ? 'INTERNAL_ERROR' : error.code || 'INVALID_REQUEST';
    return errorResponse(res, status, code, status === 500 ? 'Request could not be completed.' : code);
  },
});

module.exports = { createOnboardingController };
