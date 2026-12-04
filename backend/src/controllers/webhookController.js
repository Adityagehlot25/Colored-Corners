const webhookService = require('../services/webhookService');

exports.handleRazorpayWebhook = async (req, res) => {
  try {
    const signature = req.headers?.['x-razorpay-signature'];
    const providerEventId = req.headers?.['x-razorpay-event-id'] || null;

    const result = await webhookService.processRazorpayWebhook({
      rawBodyBuffer: req.body,
      signature,
      providerEventId,
    });

    return res.status(result.httpStatus).json(result.body);
  } catch (error) {
    if (error && error.isAppError) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Razorpay Webhook Processing Error:', error?.message || error);
    return res.status(500).json({ message: 'Failed to process webhook event.' });
  }
};
