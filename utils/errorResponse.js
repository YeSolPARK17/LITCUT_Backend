const errorResponse = (res, status, code, message) => res.status(status).json({
  success: false,
  code,
  message,
});

module.exports = errorResponse;
