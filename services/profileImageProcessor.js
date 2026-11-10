const FileType = require('file-type');
const { fail } = require('../utils/authError');
const { logWarning } = require('../utils/logger');

const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const OUTPUT_SIZE = 512;
const MAX_INPUT_PIXELS = 40_000_000;

// Loaded on first use: a native binary that cannot load on a server must fail only this API (503),
// not the whole app at startup.
let sharp;
const defaultLoadSharp = () => {
  if (!sharp) {
    sharp = require('sharp');
    sharp.cache(false);
    sharp.concurrency(1);
  }
  return sharp;
};

// Re-encoding drops every metadata block (EXIF GPS included) and anything hidden around the pixels.
const processProfileImage = async (buffer, { loadSharp = defaultLoadSharp } = {}) => {
  // By content, not by the client's file name or Content-Type.
  const detected = await FileType.fromBuffer(buffer);
  if (!detected || !ALLOWED_TYPES.has(detected.mime)) fail(415, 'UNSUPPORTED_IMAGE_TYPE');

  let load;
  try {
    load = loadSharp();
  } catch (error) {
    logWarning('profile_image_processor_unavailable', { reason: error?.code === 'MODULE_NOT_FOUND' ? 'MODULE_NOT_FOUND' : 'LOAD_FAILED' });
    fail(503, 'IMAGE_STORAGE_UNAVAILABLE');
  }

  try {
    return await load(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error', animated: false })
      .rotate()
      .resize(OUTPUT_SIZE, OUTPUT_SIZE, { fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer();
  } catch (error) {
    if (/pixel limit/i.test(String(error?.message))) fail(413, 'IMAGE_TOO_LARGE');
    fail(400, 'INVALID_IMAGE');
  }
};

module.exports = { processProfileImage, OUTPUT_SIZE };
