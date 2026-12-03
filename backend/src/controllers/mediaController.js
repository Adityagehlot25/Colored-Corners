const mediaService = require('../services/mediaService');

exports.uploadProductImage = async (req, res) => {
  try {
    const result = await mediaService.uploadProductImage({
      sellerId: req.user.id,
      file: req.file,
      signal: req._uploadAbortController?.signal,
      admissionAlreadyAcquired: Boolean(req._uploadAdmissionAcquired),
    });
    if (res.headersSent || res.writableEnded) return;
    return res.status(201).json(result);
  } catch (error) {
    if (res.headersSent || res.writableEnded) return;
    if (error.isAppError) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Upload Product Image Error:', error.message);
    return res.status(500).json({ message: 'Failed to process image upload.' });
  }
};

exports.getProductImage = async (req, res) => {
  try {
    const result = await mediaService.getSellerProductImage({
      imageId: req.params.imageId,
      sellerId: req.user.id,
    });
    return res.status(200).json(result);
  } catch (error) {
    if (error.isAppError) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Get Product Image Error:', error.message);
    return res.status(500).json({ message: 'Failed to retrieve image metadata.' });
  }
};

exports.discardProductImage = async (req, res) => {
  try {
    const result = await mediaService.discardUnattachedImage({
      imageId: req.params.imageId,
      sellerId: req.user.id,
    });
    return res.status(200).json({
      message: result.deleted
        ? 'Image discarded and removed from cloud storage.'
        : 'Image marked for cleanup.',
      ...result,
    });
  } catch (error) {
    if (error.isAppError) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Discard Product Image Error:', error.message);
    return res.status(500).json({ message: 'Failed to discard image.' });
  }
};
