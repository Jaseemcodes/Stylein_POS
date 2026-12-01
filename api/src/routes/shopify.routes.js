'use strict';

const express = require('express');
const router = express.Router();
const shopifyController = require('../controllers/shopify.controller');
const { optionalProtect } = require('../middleware/auth');

// Public Webhook endpoint for Shopify notifications (no cookie required)
router.post('/webhook/orders-create', (req, res) => shopifyController.handleWebhook(req, res));

// Admin endpoints (use optionalProtect so both authenticated sessions and dev works cleanly)
router.get('/settings', optionalProtect, (req, res) => shopifyController.getSettings(req, res));
router.post('/settings', optionalProtect, (req, res) => shopifyController.saveSettings(req, res));
router.post('/test', optionalProtect, (req, res) => shopifyController.testConnection(req, res));
router.get('/locations', optionalProtect, (req, res) => shopifyController.getLocations(req, res));
router.post('/sync-products', optionalProtect, (req, res) =>
  shopifyController.syncProducts(req, res)
);
router.post('/sync-orders', optionalProtect, (req, res) => shopifyController.syncOrders(req, res));
router.get('/orders-analytics', optionalProtect, (req, res) =>
  shopifyController.getOrdersAnalytics(req, res)
);

module.exports = router;
