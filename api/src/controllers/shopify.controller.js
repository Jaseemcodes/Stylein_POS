'use strict';

const shopifyService = require('../services/shopify.service');

class ShopifyController {
  async getSettings(req, res) {
    try {
      const settings = await shopifyService.getSettings();
      res.json({
        type: 'success',
        data: settings,
      });
    } catch (err) {
      res.status(500).json({
        type: 'error',
        message: err.message,
      });
    }
  }

  async saveSettings(req, res) {
    try {
      const { shopDomain, accessToken, locationId, locationName, autoSync } = req.body;
      const settings = await shopifyService.saveSettings({
        shopDomain,
        accessToken,
        locationId,
        locationName,
        autoSync,
      });
      res.json({
        type: 'success',
        message: 'Shopify settings saved successfully',
        data: settings,
      });
    } catch (err) {
      res.status(400).json({
        type: 'error',
        message: err.message,
      });
    }
  }

  async testConnection(req, res) {
    try {
      const { shopDomain, accessToken } = req.body;
      const result = await shopifyService.testConnection(shopDomain, accessToken);
      res.json({
        type: 'success',
        message: `Successfully connected to Shopify store "${result.shop.name}" (${result.shop.domain})`,
        data: result.shop,
      });
    } catch (err) {
      res.status(400).json({
        type: 'error',
        message: err.message,
      });
    }
  }

  async getLocations(req, res) {
    try {
      const { shopDomain, accessToken } = req.query;
      const locations = await shopifyService.getLocations(shopDomain, accessToken);
      res.json({
        type: 'success',
        data: locations,
      });
    } catch (err) {
      res.status(400).json({
        type: 'error',
        message: err.message,
      });
    }
  }

  async syncProducts(req, res) {
    try {
      const stats = await shopifyService.syncProductsFromShopify();
      res.json({
        type: 'success',
        message: `Sync completed: ${stats.imported} imported, ${stats.updated} updated (${stats.total} total products).`,
        data: stats,
      });
    } catch (err) {
      res.status(400).json({
        type: 'error',
        message: err.message,
      });
    }
  }

  async syncOrders(req, res) {
    try {
      const stats = await shopifyService.syncOrdersFromShopify();
      res.json({
        type: 'success',
        message: `Orders synced: ${stats.totalOrders} orders, ₹${stats.totalSales.toLocaleString()} total sales.`,
        data: stats,
      });
    } catch (err) {
      res.status(400).json({
        type: 'error',
        message: err.message,
      });
    }
  }

  async getOrdersAnalytics(req, res) {
    try {
      const analytics = await shopifyService.getShopifySalesAnalytics();
      res.json({
        type: 'success',
        data: analytics,
      });
    } catch (err) {
      res.status(500).json({
        type: 'error',
        message: err.message,
      });
    }
  }

  async handleWebhook(req, res) {
    try {
      // Shopify order created webhook
      await shopifyService.handleOrderWebhook(req.body);
      res.status(200).send('OK');
    } catch (err) {
      console.error('[SHOPIFY WEBHOOK ERROR]', err.message);
      res.status(500).send('Webhook processing error');
    }
  }
}

module.exports = new ShopifyController();
