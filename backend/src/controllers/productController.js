const { Op } = require('sequelize');
const { Product, ProductVariant, ProductImage } = require('../models');
const { IMAGE_STATES } = require('../constants/mediaConstants');
const productService = require('../services/productService');
const publicProductService = require('../services/publicProductService');

// 1. PUBLIC: Get public products with Search, Filters, and Sold-Out sorting (BR-SRCH-01)
exports.getAllProducts = async (req, res) => {
  try {
    const { q, category } = req.query;
    const products = await publicProductService.listPublicProducts({ q, category });
    return res.status(200).json(products);
  } catch (error) {
    console.error('Search Engine Error:', error);
    return res.status(500).json({ message: 'Failed to fetch the catalogue.' });
  }
};

// 2. PUBLIC: Get a single public non-draft product by ID
exports.getProductById = async (req, res) => {
  try {
    const product = await publicProductService.getPublicProductById(req.params.id);

    if (!product) {
      return res.status(404).json({ message: 'Product not found.' });
    }

    return res.status(200).json(product);
  } catch (error) {
    console.error('Error in getProductById:', error);
    return res.status(500).json({ message: 'Failed to fetch product details.' });
  }
};

// 3. PROTECTED: Get only the logged-in seller's inventory (with variants included)
exports.getSellerInventory = async (req, res) => {
  try {
    const products = await Product.findAll({
      where: { sellerId: req.user.id },
      include: [
        {
          model: ProductVariant,
          as: 'variants',
          required: false,
        },
        {
          model: ProductImage,
          as: 'images',
          where: { state: IMAGE_STATES.ATTACHED },
          required: false,
        },
      ],
      order: [
        ['createdAt', 'DESC'],
        [{ model: ProductVariant, as: 'variants' }, 'createdAt', 'ASC'],
        [{ model: ProductVariant, as: 'variants' }, 'id', 'ASC'],
        [{ model: ProductImage, as: 'images' }, 'sortOrder', 'ASC'],
        [{ model: ProductImage, as: 'images' }, 'id', 'ASC'],
      ],
    });

    const enriched = await productService.attachSellerAvailabilityMetrics(products);
    return res.status(200).json(enriched);
  } catch (error) {
    console.error('Seller Inventory Fetch Error:', error);
    return res.status(500).json({ message: 'Failed to fetch inventory.' });
  }
};

// 4. PROTECTED: Get private seller product detail with variants
exports.getSellerProductById = async (req, res) => {
  try {
    const product = await productService.getSellerProductById({
      productId: req.params.id,
      sellerId: req.user.id,
    });
    return res.status(200).json(product);
  } catch (error) {
    if (error.isAppError) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Seller Product Detail Error:', error);
    return res.status(500).json({ message: 'Failed to fetch product details.' });
  }
};

// 5. PROTECTED: Create a new variant-managed draft product
exports.createProduct = async (req, res) => {
  try {
    const createdProduct = await productService.createManagedProduct({
      sellerId: req.user.id,
      payload: req.body,
    });
    return res.status(201).json(createdProduct);
  } catch (error) {
    if (error.isAppError) {
      return res.status(error.status).json({
        message: error.message,
        ...(error.committed ? { committed: true } : {}),
      });
    }
    console.error('Create Product Error:', error);
    return res.status(500).json({ message: 'Failed to create product.' });
  }
};

// 6. PROTECTED: Update an existing product and/or its variants
exports.updateProduct = async (req, res) => {
  try {
    const updatedProduct = await productService.updateManagedProduct({
      productId: req.params.id,
      sellerId: req.user.id,
      payload: req.body,
    });
    return res.status(200).json(updatedProduct);
  } catch (error) {
    if (error.isAppError) {
      return res.status(error.status).json({
        message: error.message,
        ...(error.committed ? { committed: true } : {}),
      });
    }
    console.error('Update Product Error:', error);
    return res.status(500).json({ message: 'Failed to update product.' });
  }
};

// 7. PROTECTED: Safely delete an eligible draft product with no protected dependencies
exports.deleteProduct = async (req, res) => {
  try {
    const result = await productService.deleteManagedProduct({
      productId: req.params.id,
      sellerId: req.user.id,
    });
    return res.status(200).json({
      message: 'Product permanently deleted.',
      ...result,
    });
  } catch (error) {
    if (error.isAppError) {
      return res.status(error.status).json({ message: error.message });
    }
    console.error('Delete Product Error:', error);
    return res.status(500).json({ message: 'Failed to delete product.' });
  }
};
