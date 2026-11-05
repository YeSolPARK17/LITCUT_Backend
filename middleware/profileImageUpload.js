const multer = require('multer');
const { AuthError } = require('../utils/authError');

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_CONCURRENT_UPLOADS = 2;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 5, parts: 6 },
}).single('image');

// Runs after authenticate. Everything that can refuse the request comes before the file is read:
// each upload holds up to 5 MB in memory, so the number of them in progress is limited too.
const createProfileImageUpload = (getService, { maxConcurrent = MAX_CONCURRENT_UPLOADS } = {}) => {
  let active = 0;
  const admit = async (req, res, next) => {
    if (active >= maxConcurrent) return next(new AuthError(429, 'RATE_LIMITED'));
    active += 1;
    res.once('close', () => { active -= 1; });
    try {
      await getService().prepareProfileImageUpload(req.user);
      return next();
    } catch (error) {
      return next(error);
    }
  };
  const receive = (req, res, next) => upload(req, res, error => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') return next(new AuthError(413, 'IMAGE_TOO_LARGE'));
    // Another field name, several files or a broken multipart body.
    return next(new AuthError(400, 'IMAGE_REQUIRED'));
  });
  return [admit, receive];
};

module.exports = { createProfileImageUpload, MAX_FILE_SIZE, MAX_CONCURRENT_UPLOADS };
