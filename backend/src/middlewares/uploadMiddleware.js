const multer = require('multer');
const { UPLOAD_FORM_FIELD_NAME } = require('../constants/mediaConstants');
const { getMediaLimits } = require('../config/cloudinary');

function uploadSingleProductImage(req, res, next) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('multipart/form-data')) {
    return res.status(400).json({
      message: 'Content-Type must be multipart/form-data.',
    });
  }

  const limits = getMediaLimits();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: limits.maxUploadBytes,
      files: 1,
      fields: 0,
      parts: 1,
    },
  }).single(UPLOAD_FORM_FIELD_NAME);

  return upload(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({
            message: `Uploaded file exceeds the maximum allowed size of ${Math.round(limits.maxUploadBytes / (1024 * 1024))} MiB.`,
          });
        }
        if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_PART_COUNT') {
          return res.status(400).json({
            message: 'Only one image file per upload request is allowed.',
          });
        }
        if (err.code === 'LIMIT_FIELD_COUNT') {
          return res.status(400).json({
            message: 'Unexpected form fields are not permitted in image upload requests.',
          });
        }
        if (err.code === 'LIMIT_UNEXPECTED_FILE') {
          return res.status(400).json({
            message: `Unexpected file field or multiple files submitted. Submit a single file under field "${UPLOAD_FORM_FIELD_NAME}".`,
          });
        }
        return res.status(400).json({
          message: 'Invalid multipart upload payload.',
        });
      }

      return res.status(400).json({
        message: 'Malformed multipart/form-data request.',
      });
    }

    if (!req.file) {
      return res.status(400).json({
        message: `No image file was provided under field "${UPLOAD_FORM_FIELD_NAME}".`,
      });
    }

    if (!Buffer.isBuffer(req.file.buffer) || req.file.buffer.length === 0) {
      return res.status(400).json({
        message: 'Uploaded image file is empty.',
      });
    }

    return next();
  });
}

module.exports = {
  uploadSingleProductImage,
};
