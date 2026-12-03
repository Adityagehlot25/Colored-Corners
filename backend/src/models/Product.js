const { DataTypes } = require('sequelize');
const seq = require('../config/database');
const { serializeProductImage } = require('../utils/mediaDelivery');

const Product = seq.define('Product', {
    id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
    },
    sellerId: {
        type: DataTypes.UUID,
        allowNull: false,
    },
    sku: {
        type: DataTypes.STRING,
        allowNull: false,
        unique: true,
    },
    name: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    desc: {
        type: DataTypes.TEXT,
        allowNull: true,
    },
    price: {
        type: DataTypes.DECIMAL(10, 2),
        allowNull: false,
        validate: { min: 0 }
    },
    pStock: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
        validate: { min: 0 }
    },
    status: {
        type: DataTypes.ENUM('DRAFT', 'ACTIVE', 'OUT_OF_STOCK'),
        defaultValue: 'DRAFT',
    },
    isFinalSale: {
        type: DataTypes.BOOLEAN,
        defaultValue: false,
    },
    category: {
        type: DataTypes.STRING,
        allowNull: false,
    },
    isPre: {
        type: DataTypes.BOOLEAN,
        defaultValue: false,
    },
    inventoryMode: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: 'LEGACY',
        validate: {
            isIn: [['LEGACY', 'VARIANT']],
        },
    },
    imageMode: {
        type: DataTypes.STRING(16),
        allowNull: false,
        defaultValue: 'LEGACY',
        validate: {
            isIn: [['LEGACY', 'MANAGED']],
        },
    },
    imgs: {
        type: DataTypes.ARRAY(DataTypes.STRING),
        defaultValue: [],
    },
    facets: {
        type: DataTypes.JSONB,
        defaultValue: {},
    },
    averageRating: {
        type: DataTypes.DECIMAL(3, 1),
        defaultValue: 0.0,
    },
    totalReviews: {
        type: DataTypes.INTEGER,
        defaultValue: 0,
    },
    average_rating: {
        type: DataTypes.DECIMAL(3, 1),
        defaultValue: 0.0,
    },
    review_count: {
        type: DataTypes.INTEGER,
        defaultValue: 0,
    }
}, {
    timestamps: true,
    tableName: 'products',
});

Product.prototype.toJSON = function () {
    const values = { ...this.get() };
    const rawAvg = values.averageRating !== undefined && values.averageRating !== null 
        ? values.averageRating 
        : values.average_rating;
    const avg = rawAvg !== undefined && rawAvg !== null ? parseFloat(Number(rawAvg).toFixed(1)) : 0.0;
    
    const rawCount = values.totalReviews !== undefined && values.totalReviews !== null 
        ? values.totalReviews 
        : values.review_count;
    const count = rawCount !== undefined && rawCount !== null ? parseInt(rawCount, 10) : 0;
    
    values.averageRating = avg;
    values.average_rating = avg;
    values.totalReviews = count;
    values.review_count = count;

    if (Array.isArray(values.images)) {
        values.images = values.images.map(serializeProductImage);
    }

    return values;
};

module.exports = Product;