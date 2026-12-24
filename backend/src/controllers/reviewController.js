const { Op } = require('sequelize');
const { sequelize, Review, Product, User, Order, OrderItem } = require('../models');
const {
  extractBearerToken,
  verifyAuthToken,
  isSessionVersionValid,
} = require('../utils/jwt');

/**
 * Helper: Recalculates product average rating (rounded to 1 decimal place)
 * and review count inside a transaction.
 */
async function recalculateProductRating(productId, transaction) {
  const reviews = await Review.findAll({
    where: { productId },
    attributes: ['rating'],
    raw: true,
    transaction,
  });

  const totalReviews = reviews.length;
  let averageRating = 0.0;
  if (totalReviews > 0) {
    const sum = reviews.reduce((acc, r) => acc + Number(r.rating || 0), 0);
    averageRating = parseFloat((sum / totalReviews).toFixed(1));
  }

  await Product.update(
    {
      averageRating,
      totalReviews,
      average_rating: averageRating,
      review_count: totalReviews,
    },
    {
      where: { id: productId },
      transaction,
    }
  );

  return { averageRating, totalReviews };
}

/**
 * Helper: Checks if the user has a completed/paid order containing this product.
 */
async function checkVerifiedPurchase(userId, productId) {
  try {
    const completedOrder = await Order.findOne({
      where: {
        userId,
        status: {
          [Op.in]: ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED'],
        },
      },
      include: [
        {
          model: OrderItem,
          as: 'items',
          where: { productId },
          required: true,
        },
      ],
    });

    return Boolean(completedOrder);
  } catch (err) {
    console.error('Error verifying purchase:', err);
    return false;
  }
}

/**
 * Helper: Extracts authenticated user ID from Authorization header if present and valid.
 * Never returns personalized identity for expired, revoked, deleted, or suspended users,
 * or when identity lookup fails (preserves public review reads safely).
 */
async function getOptionalUserId(req) {
  try {
    const bearer = extractBearerToken(req.headers?.authorization);
    if (!bearer.present || !bearer.validFormat) {
      return null;
    }

    const verification = verifyAuthToken(bearer.token);
    if (!verification.ok) {
      return null;
    }

    const user = await User.findByPk(verification.decoded.id, {
      attributes: ['id', 'isSuspended', 'sessionVersion'],
    });
    if (!user || user.isSuspended) {
      return null;
    }

    const versionCheck = isSessionVersionValid(
      verification.tokenSessionVersion,
      user.sessionVersion
    );
    if (!versionCheck.valid) {
      return null;
    }

    return user.id;
  } catch (error) {
    console.error('Optional Review Auth Error:', error?.name || 'Error');
    return null;
  }
}

/**
 * GET /products/:id/reviews?page=1&limit=3&sort=recent
 * Returns paginated reviews, summary distribution, hasMore, and optional userReview.
 */
exports.getProductReviews = async (req, res) => {
  try {
    const productId = req.params.id || req.params.productId;

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(productId);
    if (!isUuid) {
      return res.status(404).json({ message: 'Product not found.' });
    }

    // Verify product exists
    const product = await Product.findByPk(productId);
    if (!product) {
      return res.status(404).json({ message: 'Product not found.' });
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.max(1, parseInt(req.query.limit, 10) || 3);
    const sort = req.query.sort || 'recent';
    const offset = (page - 1) * limit;

    // Sort order definition
    let order = [['createdAt', 'DESC']];
    if (sort === 'highest') {
      order = [['rating', 'DESC'], ['createdAt', 'DESC']];
    } else if (sort === 'lowest') {
      order = [['rating', 'ASC'], ['createdAt', 'DESC']];
    }

    // 1. Fetch all reviews for rating summary calculation
    const allReviews = await Review.findAll({
      where: { productId },
      attributes: ['rating'],
      raw: true,
    });

    const totalReviews = allReviews.length;
    const distribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    let sum = 0;

    allReviews.forEach((r) => {
      const val = Number(r.rating);
      if (distribution[val] !== undefined) {
        distribution[val] += 1;
      }
      sum += val;
    });

    const averageRating = totalReviews > 0 ? parseFloat((sum / totalReviews).toFixed(1)) : 0.0;

    // 2. Fetch paginated reviews with safe user display attributes
    const reviews = await Review.findAll({
      where: { productId },
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['id', 'firstName', 'lastName'],
        },
      ],
      order,
      limit,
      offset,
    });

    const hasMore = offset + reviews.length < totalReviews;

    // 3. Optional user review check if requester is logged in
    let userReview = null;
    const optionalUserId = await getOptionalUserId(req);
    if (optionalUserId) {
      userReview = await Review.findOne({
        where: { productId, userId: optionalUserId },
        include: [
          {
            model: User,
            as: 'user',
            attributes: ['id', 'firstName', 'lastName'],
          },
        ],
      });
    }

    return res.status(200).json({
      reviews,
      summary: {
        averageRating,
        totalReviews,
        distribution,
      },
      page,
      limit,
      hasMore,
      userReview,
    });
  } catch (error) {
    console.error('Error fetching product reviews:', error);
    return res.status(500).json({ message: 'Failed to fetch reviews.' });
  }
};

/**
 * POST /products/:id/reviews
 * Creates a new review for the authenticated user.
 */
exports.addReview = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const productId = req.params.id || req.params.productId;
    const userId = req.user.id;
    const { rating, title, comment } = req.body;

    // 1. Validate Product Existence
    const product = await Product.findByPk(productId, { transaction });
    if (!product) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Product not found.' });
    }

    // 2. Validate Rating (Integer 1-5 strictly)
    if (
      rating === undefined ||
      rating === null ||
      typeof rating !== 'number' ||
      !Number.isInteger(rating) ||
      rating < 1 ||
      rating > 5
    ) {
      await transaction.rollback();
      return res.status(400).json({ message: 'Rating must be an integer between 1 and 5.' });
    }

    // 3. Validate Comment
    if (typeof comment !== 'string' || comment.trim().length === 0) {
      await transaction.rollback();
      return res.status(400).json({ message: 'Review comment cannot be empty.' });
    }
    if (comment.trim().length > 1000) {
      await transaction.rollback();
      return res.status(400).json({ message: 'Review comment cannot exceed 1000 characters.' });
    }

    // 4. Validate Optional Title
    if (title && (typeof title !== 'string' || title.trim().length > 100)) {
      await transaction.rollback();
      return res.status(400).json({ message: 'Review title cannot exceed 100 characters.' });
    }

    // 5. Duplicate Submission Prevention
    const existingReview = await Review.findOne({
      where: { productId, userId },
      transaction,
    });
    if (existingReview) {
      await transaction.rollback();
      return res.status(409).json({
        message: 'You have already reviewed this product. You can edit your existing review.',
        reviewId: existingReview.id,
      });
    }

    // 6. Check Verified Purchase Status
    const isVerifiedPurchase = await checkVerifiedPurchase(userId, productId);

    // 7. Create Review
    const newReview = await Review.create(
      {
        productId,
        userId,
        rating,
        title: title ? title.trim() : null,
        comment: comment.trim(),
        isVerifiedPurchase,
      },
      { transaction }
    );

    // 8. Recalculate Product Stats Atomic Update
    const stats = await recalculateProductRating(productId, transaction);

    await transaction.commit();

    // Fetch review with safe user relation
    const createdReview = await Review.findByPk(newReview.id, {
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['id', 'firstName', 'lastName'],
        },
      ],
    });

    return res.status(201).json({
      message: 'Review created successfully.',
      review: createdReview,
      stats,
    });
  } catch (error) {
    await transaction.rollback();
    if (error.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({
        message: 'You have already reviewed this product. You can edit your existing review.',
      });
    }
    console.error('Error adding review:', error);
    return res.status(500).json({ message: 'Failed to create review.' });
  }
};

/**
 * PUT /products/:id/reviews/:reviewId
 * Updates an existing review (owner only).
 */
exports.updateReview = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const productId = req.params.id || req.params.productId;
    const reviewId = req.params.reviewId;
    const userId = req.user.id;
    const { rating, title, comment } = req.body;

    const review = await Review.findByPk(reviewId, { transaction });
    if (!review || review.productId !== productId) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Review not found.' });
    }

    // Ownership Verification
    if (review.userId !== userId) {
      await transaction.rollback();
      return res.status(403).json({ message: 'You are not authorized to edit this review.' });
    }

    // Validate Rating if provided
    if (rating !== undefined) {
      if (
        typeof rating !== 'number' ||
        !Number.isInteger(rating) ||
        rating < 1 ||
        rating > 5
      ) {
        await transaction.rollback();
        return res.status(400).json({ message: 'Rating must be an integer between 1 and 5.' });
      }
      review.rating = rating;
    }

    // Validate Comment if provided
    if (comment !== undefined) {
      if (typeof comment !== 'string' || comment.trim().length === 0) {
        await transaction.rollback();
        return res.status(400).json({ message: 'Review comment cannot be empty.' });
      }
      if (comment.trim().length > 1000) {
        await transaction.rollback();
        return res.status(400).json({ message: 'Review comment cannot exceed 1000 characters.' });
      }
      review.comment = comment.trim();
    }

    // Validate Title if provided
    if (title !== undefined) {
      if (title && (typeof title !== 'string' || title.trim().length > 100)) {
        await transaction.rollback();
        return res.status(400).json({ message: 'Review title cannot exceed 100 characters.' });
      }
      review.title = title ? title.trim() : null;
    }

    await review.save({ transaction });

    // Recalculate Product Stats Atomic Update
    const stats = await recalculateProductRating(productId, transaction);

    await transaction.commit();

    const updatedReview = await Review.findByPk(review.id, {
      include: [
        {
          model: User,
          as: 'user',
          attributes: ['id', 'firstName', 'lastName'],
        },
      ],
    });

    return res.status(200).json({
      message: 'Review updated successfully.',
      review: updatedReview,
      stats,
    });
  } catch (error) {
    await transaction.rollback();
    console.error('Error updating review:', error);
    return res.status(500).json({ message: 'Failed to update review.' });
  }
};

/**
 * DELETE /products/:id/reviews/:reviewId
 * Deletes an existing review (owner or admin only).
 */
exports.deleteReview = async (req, res) => {
  const transaction = await sequelize.transaction();
  try {
    const productId = req.params.id || req.params.productId;
    const reviewId = req.params.reviewId;
    const userId = req.user.id;

    const review = await Review.findByPk(reviewId, { transaction });
    if (!review || review.productId !== productId) {
      await transaction.rollback();
      return res.status(404).json({ message: 'Review not found.' });
    }

    // Ownership Verification (Owner or Admin)
    if (review.userId !== userId && req.user.role !== 'ADMIN') {
      await transaction.rollback();
      return res.status(403).json({ message: 'You are not authorized to delete this review.' });
    }

    await review.destroy({ transaction });

    // Recalculate Product Stats Atomic Update
    const stats = await recalculateProductRating(productId, transaction);

    await transaction.commit();

    return res.status(200).json({
      message: 'Review deleted successfully.',
      stats,
    });
  } catch (error) {
    await transaction.rollback();
    console.error('Error deleting review:', error);
    return res.status(500).json({ message: 'Failed to delete review.' });
  }
};

/**
 * Legacy support for GET /reviews/:productId
 */
exports.getProductReviewsLegacy = async (req, res) => {
  try {
    const { productId } = req.params;
    const reviews = await Review.findAll({
      where: { productId },
      include: [{ model: User, as: 'user', attributes: ['id', 'firstName', 'lastName'] }],
      order: [['createdAt', 'DESC']],
    });
    return res.status(200).json(reviews);
  } catch (error) {
    console.error('Error in legacy getProductReviews:', error);
    return res.status(500).json({ message: 'Failed to fetch reviews.' });
  }
};
