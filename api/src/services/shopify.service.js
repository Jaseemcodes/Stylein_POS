'use strict';

const https = require('https');
const mongoose = require('mongoose');
const { currentConnection } = require('../db/tenant-context');

function normalizeShopDomain(shopDomain) {
  const clean = String(shopDomain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  return clean && !clean.includes('.myshopify.com') ? `${clean}.myshopify.com` : clean;
}

class ShopifyService {
  /**
   * Helper to make Shopify Admin API HTTPS calls
   */
  requestShopify(shopDomain, accessToken, endpoint, method = 'GET', body = null) {
    return new Promise((resolve, reject) => {
      const cleanDomain = normalizeShopDomain(shopDomain);
      if (!cleanDomain) {
        return reject(new Error('Shopify store domain is missing'));
      }

      const postData = body ? JSON.stringify(body) : null;
      const cleanPath = endpoint.startsWith('/admin/')
        ? endpoint
        : `/admin/api/2024-01/${endpoint.replace(/^\//, '')}`;

      const options = {
        hostname: cleanDomain,
        path: cleanPath,
        method: method,
        headers: {
          'X-Shopify-Access-Token': (accessToken || '').trim(),
          'Content-Type': 'application/json',
          ...(postData ? { 'Content-Length': Buffer.byteLength(postData) } : {}),
        },
        timeout: 20000,
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch (e) {
            parsed = data;
          }

          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ statusCode: res.statusCode, data: parsed, headers: res.headers });
          } else {
            const errMsg =
              parsed && parsed.errors
                ? typeof parsed.errors === 'string'
                  ? parsed.errors
                  : JSON.stringify(parsed.errors)
                : parsed && parsed.error
                  ? parsed.error
                  : `Shopify API responded with status ${res.statusCode}`;
            const err = new Error(errMsg);
            err.statusCode = res.statusCode;
            err.response = parsed;
            reject(err);
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Shopify API request timed out after 20s'));
      });

      req.on('error', (err) => {
        reject(new Error(`Shopify connection error: ${err.message}`));
      });

      if (postData) {
        req.write(postData);
      }
      req.end();
    });
  }

  /**
   * Parse Shopify REST API Link header for rel="next" page URL
   */
  getNextPagePath(linkHeader) {
    if (!linkHeader) return null;
    const links = linkHeader.split(',');
    for (const link of links) {
      const match = link.match(/<([^>]+)>;\s*rel="([^"]+)"/);
      if (match && match[2] === 'next') {
        try {
          const nextUrl = new URL(match[1]);
          return nextUrl.pathname + nextUrl.search;
        } catch (e) {
          return match[1];
        }
      }
    }
    return null;
  }

  /**
   * Refresh access token via client credentials grant
   */
  async refreshAccessToken(shopDomain, clientId, clientSecret) {
    return new Promise((resolve, reject) => {
      let cleanDomain = (shopDomain || '')
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '');
      if (!cleanDomain.includes('.myshopify.com')) cleanDomain = `${cleanDomain}.myshopify.com`;

      const postData = JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'client_credentials',
      });

      const options = {
        hostname: cleanDomain,
        path: '/admin/oauth/access_token',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
        timeout: 15000,
      };

      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (res.statusCode === 200 && parsed.access_token) {
              resolve(parsed.access_token);
            } else {
              reject(
                new Error(
                  parsed.error_description || parsed.error || `OAuth error ${res.statusCode}`
                )
              );
            }
          } catch (e) {
            reject(new Error(`Invalid OAuth response: ${data.slice(0, 100)}`));
          }
        });
      });

      req.on('error', reject);
      req.write(postData);
      req.end();
    });
  }

  /**
   * Get MongoDB connection DB
   */
  getDb() {
    return currentConnection(mongoose.connection).db;
  }

  /**
   * Get active valid token (auto-refreshing if client secret exists)
   */
  async getValidToken(settings) {
    if (!settings) return null;
    let token = settings.accessToken;

    if (settings.clientId && settings.clientSecret) {
      try {
        const freshToken = await this.refreshAccessToken(
          settings.shopDomain,
          settings.clientId,
          settings.clientSecret
        );
        if (freshToken) {
          token = freshToken;
          const db = this.getDb();
          if (db) {
            await db
              .collection('shopify_settings')
              .updateOne(
                { key: 'main' },
                { $set: { accessToken: freshToken, tokenRefreshedAt: new Date() } }
              );
          }
        }
      } catch (err) {
        console.warn('[SHOPIFY TOKEN REFRESH WARN]', err.message);
      }
    }
    return token;
  }

  /**
   * Get saved Shopify settings
   */
  async getSettings() {
    const db = this.getDb();
    if (!db) return null;
    const doc = await db.collection('shopify_settings').findOne({ key: 'main' });
    if (!doc) {
      return {
        configured: false,
        shopDomain: '',
        accessTokenMasked: '',
        locationId: '',
        locationName: '',
        autoSync: true,
        lastSyncAt: null,
        lastSyncStats: null,
        status: 'Not Configured',
      };
    }

    const token = doc.accessToken || '';
    const masked =
      token.length > 8 ? `${token.slice(0, 7)}...${token.slice(-4)}` : token ? '******' : '';

    return {
      configured: Boolean(doc.shopDomain && (doc.accessToken || doc.clientSecret)),
      shopDomain: doc.shopDomain || '',
      accessTokenMasked: masked,
      locationId: doc.locationId || '',
      locationName: doc.locationName || '',
      autoSync: doc.autoSync !== false,
      lastSyncAt: doc.lastSyncAt || null,
      lastSyncStats: doc.lastSyncStats || null,
      status: doc.status || 'Configured',
    };
  }

  /**
   * Save or update Shopify settings
   */
  async saveSettings(data) {
    const db = this.getDb();
    if (!db) throw new Error('Database not connected');

    const cleanDomain = normalizeShopDomain(data.shopDomain);

    const existing = await db.collection('shopify_settings').findOne({ key: 'main' });
    const accessToken = data.accessToken
      ? data.accessToken.trim()
      : existing
        ? existing.accessToken
        : '';

    const updateDoc = {
      key: 'main',
      shopDomain: cleanDomain,
      accessToken: accessToken,
      locationId: (data.locationId || (existing && existing.locationId) || '').trim(),
      locationName: (data.locationName || (existing && existing.locationName) || '').trim(),
      autoSync: data.autoSync !== false,
      updatedAt: new Date(),
    };

    if (data.clientSecret) updateDoc.clientSecret = data.clientSecret;
    if (data.clientId) updateDoc.clientId = data.clientId;

    await db
      .collection('shopify_settings')
      .updateOne({ key: 'main' }, { $set: updateDoc }, { upsert: true });

    return this.getSettings();
  }

  /**
   * Test connection to Shopify with provided or saved credentials
   */
  async testConnection(customDomain, customToken) {
    const db = this.getDb();
    const saved = db ? await db.collection('shopify_settings').findOne({ key: 'main' }) : null;

    const domain = customDomain || (saved && saved.shopDomain);
    let token = customToken || (saved && saved.accessToken);

    if (saved && saved.clientId && saved.clientSecret) {
      try {
        const fresh = await this.refreshAccessToken(domain, saved.clientId, saved.clientSecret);
        if (fresh) token = fresh;
      } catch (e) {}
    }

    if (!domain || !token) {
      throw new Error('Please provide both Shopify Domain and Admin API Access Token');
    }

    const res = await this.requestShopify(domain, token, 'shop.json', 'GET');
    const shop = res.data && res.data.shop;
    if (!shop) {
      throw new Error('Failed to retrieve shop information from Shopify');
    }

    if (saved && db && shop.primary_location_id) {
      await db.collection('shopify_settings').updateOne(
        { key: 'main' },
        {
          $set: {
            locationId: String(shop.primary_location_id),
            locationName: `${shop.name} (Primary Location)`,
            status: 'Connected',
          },
        }
      );
    }

    return {
      success: true,
      shop: {
        id: shop.id,
        name: shop.name,
        email: shop.email,
        domain: shop.domain,
        myshopify_domain: shop.myshopify_domain,
        currency: shop.currency,
        plan_name: shop.plan_name,
        location_id: shop.primary_location_id,
      },
    };
  }

  /**
   * Fetch locations from Shopify for inventory tracking
   */
  async getLocations(customDomain, customToken) {
    const db = this.getDb();
    const saved = db ? await db.collection('shopify_settings').findOne({ key: 'main' }) : null;

    const domain = customDomain || (saved && saved.shopDomain);
    let token = customToken || (saved && saved.accessToken);

    if (saved && saved.clientId && saved.clientSecret) {
      try {
        token = await this.getValidToken(saved);
      } catch (e) {}
    }

    if (!domain || !token) {
      throw new Error('Please save Shopify settings first');
    }

    try {
      const res = await this.requestShopify(domain, token, 'locations.json', 'GET');
      const locations = (res.data && res.data.locations) || [];
      return locations.map((loc) => ({
        id: String(loc.id),
        name: loc.name,
        address: [loc.address1, loc.city, loc.province, loc.country].filter(Boolean).join(', '),
        active: loc.active,
      }));
    } catch (e) {
      // Fallback: return primary location if locations API scope is not granted
      if (saved && saved.locationId) {
        return [
          {
            id: String(saved.locationId),
            name: saved.locationName || 'Primary Store Location',
            address: '',
            active: true,
          },
        ];
      }
      throw e;
    }
  }

  /**
   * Import / Sync all products from Shopify into POS items collection
   */
  async syncProductsFromShopify() {
    const db = this.getDb();
    if (!db) throw new Error('Database not connected');

    const settings = await db.collection('shopify_settings').findOne({ key: 'main' });
    if (!settings || !settings.shopDomain) {
      throw new Error('Shopify is not configured. Please enter Domain and Access Token.');
    }

    const token = await this.getValidToken(settings);
    if (!token) throw new Error('No valid Shopify access token found.');

    console.log(`[SHOPIFY SYNC] Fetching all products from ${settings.shopDomain}...`);
    let products = [];
    let nextPath = 'products.json?limit=250';
    let page = 1;

    while (nextPath) {
      const res = await this.requestShopify(settings.shopDomain, token, nextPath, 'GET');
      const pageProducts = (res.data && res.data.products) || [];
      products = products.concat(pageProducts);
      console.log(
        `[SHOPIFY SYNC] Page ${page}: fetched ${pageProducts.length} products (total: ${products.length})`
      );
      nextPath = this.getNextPagePath(res.headers ? res.headers.link : null);
      page++;
    }

    console.log(`[SHOPIFY SYNC] Received total ${products.length} products from Shopify.`);

    let imported = 0;
    let updated = 0;
    const now = new Date();
    const activeShopifyVariantIds = new Set();

    const defaultUser = await db.collection('users').findOne({});
    const branch = await db.collection('branches').findOne({});
    const defaultBranchId = defaultUser
      ? defaultUser.branch_id || defaultUser.branch || branch?._id
      : branch?._id;
    const defaultBranchName = (branch && branch.name) || 'sociallyconnect';
    const licenseId = defaultUser ? defaultUser.license : null;

    for (const prod of products) {
      const isProdActive = prod.status === 'active' || !prod.status;
      const variants = prod.variants || [{}];
      const productImg =
        (prod.image && prod.image.src) ||
        (prod.images && prod.images[0] && prod.images[0].src) ||
        '';

      for (const variant of variants) {
        const variantName =
          variant.title && variant.title !== 'Default Title'
            ? `${prod.title} - ${variant.title}`
            : prod.title;

        const sellingPrice = Number(variant.price) || 0;
        const costPrice = Number(variant.compare_at_price) || 0;
        const availableQty = Number(variant.inventory_quantity) || 0;
        const barcode = (variant.barcode || '').trim();
        const sku = (variant.sku || '').trim();
        const shopifyVariantId = String(variant.id);
        const shopifyProductId = String(prod.id);
        const shopifyInventoryItemId = variant.inventory_item_id
          ? String(variant.inventory_item_id)
          : null;

        if (isProdActive) {
          activeShopifyVariantIds.add(shopifyVariantId);
        }

        const matchConditions = [{ shopify_variant_id: shopifyVariantId }];
        if (barcode) matchConditions.push({ barcode_id: barcode });
        if (sku) matchConditions.push({ sku_id: sku });

        const existing = await db.collection('items').findOne({ $or: matchConditions });

        const itemData = {
          name: variantName,
          selling_price: sellingPrice,
          company_price: costPrice,
          available_quantity: availableQty,
          itemid: sku || shopifyVariantId,
          barcode_id: barcode || sku || shopifyVariantId,
          sku_id: sku || shopifyVariantId,
          track_inventory: true,
          inventory: true,
          available_for_sale: isProdActive,
          isAvailable: isProdActive,
          show_on_menu: isProdActive,
          item_kind: 'product',
          ecommerce: true,
          channel: 'ecommerce',
          item_status: isProdActive ? 'regular' : prod.status || 'inactive',
          del_status: isProdActive ? 0 : 1,
          sync_source: 'shopify',
          shopify_product_id: shopifyProductId,
          shopify_variant_id: shopifyVariantId,
          shopify_inventory_item_id: shopifyInventoryItemId,
          image: productImg || (existing ? existing.image : ''),
          license: licenseId,
          branch_id: defaultBranchId,
          branch_name: defaultBranchName,
          branch_access: [{ branch_id: defaultBranchId, branch_name: defaultBranchName }],
          updated_date: now,
        };

        if (existing) {
          await db.collection('items').updateOne({ _id: existing._id }, { $set: itemData });
          updated++;
        } else if (isProdActive) {
          itemData.created_date = now;
          await db.collection('items').insertOne(itemData);
          imported++;
        }
      }
    }

    // Handle deleted products in Shopify:
    // If a product previously synced from Shopify is no longer in activeShopifyVariantIds, soft-delete it in POS
    let deletedCount = 0;
    if (activeShopifyVariantIds.size > 0) {
      const deleteResult = await db.collection('items').updateMany(
        {
          sync_source: 'shopify',
          shopify_variant_id: { $nin: Array.from(activeShopifyVariantIds) },
          del_status: { $ne: 1 },
        },
        {
          $set: {
            available_for_sale: false,
            isAvailable: false,
            show_on_menu: false,
            del_status: 1,
            item_status: 'deleted',
            deleted_date: now,
            updated_date: now,
          },
        }
      );
      deletedCount = deleteResult.modifiedCount || 0;
      if (deletedCount > 0) {
        console.log(
          `[SHOPIFY SYNC] Marked ${deletedCount} deleted/inactive Shopify items as del_status: 1 in POS.`
        );
      }
    }

    const stats = {
      imported,
      updated,
      deleted: deletedCount,
      total: products.length,
      timestamp: now,
    };

    await db.collection('shopify_settings').updateOne(
      { key: 'main' },
      {
        $set: {
          lastSyncAt: now,
          lastSyncStats: stats,
          status: 'Connected',
        },
      }
    );

    return stats;
  }

  /**
   * Import / Sync all orders from Shopify into POS sales collection
   */
  async syncOrdersFromShopify() {
    const db = this.getDb();
    if (!db) throw new Error('Database not connected');

    const settings = await db.collection('shopify_settings').findOne({ key: 'main' });
    if (!settings || !settings.shopDomain) {
      throw new Error('Shopify is not configured. Please enter Domain and Access Token.');
    }

    const token = await this.getValidToken(settings);
    if (!token) throw new Error('No valid Shopify access token found.');

    console.log(`[SHOPIFY ORDERS] Fetching orders from ${settings.shopDomain}...`);
    let orders = [];
    let nextPath = 'orders.json?status=any&limit=250';
    let page = 1;

    while (nextPath) {
      const res = await this.requestShopify(settings.shopDomain, token, nextPath, 'GET');
      const pageOrders = (res.data && res.data.orders) || [];
      orders = orders.concat(pageOrders);
      console.log(
        `[SHOPIFY ORDERS] Page ${page}: fetched ${pageOrders.length} orders (total: ${orders.length})`
      );
      nextPath = this.getNextPagePath(res.headers ? res.headers.link : null);
      page++;
    }

    console.log(`[SHOPIFY ORDERS] Received total ${orders.length} orders from Shopify.`);

    const defaultUser = await db.collection('users').findOne({});
    const branch = await db.collection('branches').findOne({});
    const defaultBranchId = defaultUser
      ? defaultUser.branch_id || defaultUser.branch || branch?._id
      : branch?._id;
    const defaultBranchName = (branch && branch.name) || 'sociallyconnect';
    const licenseId = defaultUser ? defaultUser.license : null;
    const now = new Date();

    let imported = 0;
    let updated = 0;
    let totalSales = 0;
    let paidSales = 0;
    let paidCount = 0;
    let pendingCount = 0;

    for (const order of orders) {
      const shopifyOrderId = String(order.id);
      const orderNumber = String(order.order_number || order.id);
      const salesId = order.name || `#${orderNumber}`;
      const orderDate = new Date(order.created_at || now);

      const totalPrice = parseFloat(order.total_price) || 0;
      const subtotalPrice = parseFloat(order.subtotal_price) || 0;
      const taxAmount = parseFloat(order.total_tax) || 0;
      const discountAmount = parseFloat(order.total_discounts) || 0;

      totalSales += totalPrice;
      if (order.financial_status === 'paid') {
        paidSales += totalPrice;
        paidCount++;
      } else {
        pendingCount++;
      }

      const customerName = order.customer
        ? `${order.customer.first_name || ''} ${order.customer.last_name || ''}`.trim()
        : order.shipping_address
          ? `${order.shipping_address.first_name || ''} ${order.shipping_address.last_name || ''}`.trim()
          : 'Online Customer';
      const customerPhone = order.customer?.phone || order.shipping_address?.phone || '';
      const customerEmail = order.customer?.email || order.email || '';
      const customerAddress = order.customer?.default_address
        ? `${order.customer.default_address.address1 || ''}, ${order.customer.default_address.city || ''}`.trim()
        : order.shipping_address
          ? `${order.shipping_address.address1 || ''}, ${order.shipping_address.city || ''}`.trim()
          : '';

      const paymentGateway =
        (order.payment_gateway_names && order.payment_gateway_names[0]) ||
        order.gateway ||
        'Online';
      const paymentStatus =
        order.financial_status === 'paid'
          ? 'Paid'
          : order.financial_status === 'refunded'
            ? 'Refunded'
            : 'Pending';

      const items = (order.line_items || []).map((line) => {
        const linePrice = parseFloat(line.price) || 0;
        const lineQty = parseInt(line.quantity, 10) || 1;
        return {
          item_id: String(line.variant_id || line.id),
          item_name: line.title,
          item_price: linePrice,
          unit_price: linePrice,
          sale_inline_item_price: linePrice,
          item_quantity: lineQty,
          total_amount: linePrice * lineQty,
          tax: 0,
          item_sku: line.sku || '',
          barcode_id: line.sku || String(line.variant_id || ''),
          track_inventory: true,
        };
      });

      const saleRecord = {
        sales_id: salesId,
        order_id: orderNumber,
        shopify_order_id: shopifyOrderId,
        sales_total: totalPrice,
        total: totalPrice,
        sales_sub_total: subtotalPrice,
        subtotal: subtotalPrice,
        items_total: totalPrice,
        items_subtotal: subtotalPrice,
        tax: taxAmount,
        discount: discountAmount,
        number_of_items: items.length,
        items: items,
        customer_name: customerName,
        customer_phone: customerPhone,
        customer_email: customerEmail,
        customer_address: customerAddress,
        payment_mode: paymentGateway,
        payment_status: paymentStatus,
        payment_description: `Shopify Order ${salesId}`,
        sale_method: 'Ecommerce',
        channel: 'ecommerce',
        channel_partner: 'shopify',
        fulfillment_status: order.fulfillment_status || 'unfulfilled',
        date: orderDate,
        created_date: orderDate,
        updated_date: now,
        branch_id: defaultBranchId,
        branch_name: defaultBranchName,
        license: licenseId,
        status: order.cancelled_at ? 'Cancelled' : 'Completed',
      };

      const existing = await db.collection('sales').findOne({ shopify_order_id: shopifyOrderId });
      if (existing) {
        await db.collection('sales').updateOne({ _id: existing._id }, { $set: saleRecord });
        updated++;
      } else {
        await db.collection('sales').insertOne(saleRecord);
        // Auto-sync customer to customers collection
        if (customerName && customerName.toLowerCase() !== 'walk-in customer') {
          const custFilter = customerEmail
            ? { email: customerEmail }
            : customerPhone
              ? { phone: customerPhone }
              : { name: customerName };
          await db.collection('customers').updateOne(
            custFilter,
            {
              $set: {
                name: customerName,
                phone: customerPhone,
                email: customerEmail,
                address: customerAddress,
                channel: 'shopify',
                source: 'shopify',
                sync_source: 'shopify',
                branch_id: defaultBranchId,
                branch_name: defaultBranchName,
                license: licenseId,
                updated_date: now,
              },
              $setOnInsert: {
                country: 'India',
                sortname: 'IN',
                country_id: '101',
                gst: 'disable',
                gst_number: '',
                gst_type: 'consumer',
                partial_balance: false,
                balance: 0,
                created_by: 'shopify-sync',
                created_date: orderDate,
                date: orderDate,
              },
            },
            { upsert: true }
          );
        }

        imported++;
      }
    }

    const analytics = {
      totalOrders: orders.length,
      totalSales: Math.round(totalSales * 100) / 100,
      paidOrders: paidCount,
      paidSales: Math.round(paidSales * 100) / 100,
      pendingOrders: pendingCount,
      pendingSales: Math.round((totalSales - paidSales) * 100) / 100,
      averageOrderValue:
        orders.length > 0 ? Math.round((totalSales / orders.length) * 100) / 100 : 0,
      imported,
      updated,
      lastSyncAt: now,
    };

    await db.collection('shopify_settings').updateOne(
      { key: 'main' },
      {
        $set: {
          lastOrdersSyncAt: now,
          ordersAnalytics: analytics,
        },
      }
    );

    return analytics;
  }

  /**
   * Get Shopify sales analytics and recent orders list from POS database
   */
  async getShopifySalesAnalytics() {
    const db = this.getDb();
    if (!db) throw new Error('Database not connected');

    const settings = await db.collection('shopify_settings').findOne({ key: 'main' });
    const orders = await db
      .collection('sales')
      .find({ channel_partner: 'shopify' })
      .sort({ date: -1 })
      .limit(50)
      .toArray();

    let totalSales = 0;
    let paidSales = 0;
    let paidCount = 0;
    let pendingCount = 0;

    const allShopifySales = await db
      .collection('sales')
      .find({ channel_partner: 'shopify' })
      .toArray();

    allShopifySales.forEach((o) => {
      const amt = Number(o.sales_total || o.total) || 0;
      totalSales += amt;
      if (o.payment_status === 'Paid') {
        paidSales += amt;
        paidCount++;
      } else {
        pendingCount++;
      }
    });

    return {
      totalOrders: allShopifySales.length,
      totalSales: Math.round(totalSales * 100) / 100,
      paidOrders: paidCount,
      paidSales: Math.round(paidSales * 100) / 100,
      pendingOrders: pendingCount,
      pendingSales: Math.round((totalSales - paidSales) * 100) / 100,
      averageOrderValue:
        allShopifySales.length > 0
          ? Math.round((totalSales / allShopifySales.length) * 100) / 100
          : 0,
      lastSyncAt: settings?.lastOrdersSyncAt || null,
      recentOrders: orders.map((o) => ({
        id: o._id,
        sales_id: o.sales_id,
        order_id: o.order_id,
        date: o.date || o.created_date,
        customer_name: o.customer_name,
        customer_phone: o.customer_phone,
        items_count: o.number_of_items || (o.items ? o.items.length : 0),
        items_summary: (o.items || []).map((i) => `${i.item_name} x ${i.item_quantity}`).join(', '),
        sales_total: o.sales_total || o.total,
        payment_mode: o.payment_mode,
        payment_status: o.payment_status,
        fulfillment_status: o.fulfillment_status || 'unfulfilled',
      })),
    };
  }

  /**
   * Adjust inventory in Shopify when a POS offline sale occurs
   */
  async adjustShopifyInventory(inventoryItemId, delta) {
    const db = this.getDb();
    if (!db) return;

    const settings = await db.collection('shopify_settings').findOne({ key: 'main' });
    if (!settings || !settings.shopDomain || !settings.locationId || !settings.autoSync) {
      return;
    }

    const token = await this.getValidToken(settings);
    if (!token) return;

    try {
      console.log(`[SHOPIFY INVENTORY] Adjusting Shopify item ${inventoryItemId} by ${delta}...`);
      await this.requestShopify(
        settings.shopDomain,
        token,
        'inventory_levels/adjust.json',
        'POST',
        {
          location_id: Number(settings.locationId),
          inventory_item_id: Number(inventoryItemId),
          available_adjustment: Number(delta),
        }
      );
      console.log(`[SHOPIFY INVENTORY] Successfully adjusted inventory in Shopify.`);
    } catch (err) {
      console.error(`[SHOPIFY INVENTORY ERROR] Failed to adjust Shopify stock:`, err.message);
    }
  }

  /**
   * Called when a sale is completed at POS counter
   */
  async onSaleCompleted(salePayload) {
    const db = this.getDb();
    if (!db) return;

    const rawItems = salePayload.items || salePayload.item_data || salePayload.cart || [];
    if (!Array.isArray(rawItems) || !rawItems.length) return;

    for (const line of rawItems) {
      const itemId = line.item_id || line.id || line._id;
      const qtySold = Number(line.quantity || line.qty || line.item_quantity || 1);

      if (!itemId) continue;

      let itemDoc = null;
      try {
        const { ObjectId } = mongoose.Types;
        if (ObjectId.isValid(String(itemId))) {
          itemDoc = await db.collection('items').findOne({ _id: new ObjectId(String(itemId)) });
        }
      } catch (e) {}

      if (!itemDoc) {
        itemDoc = await db.collection('items').findOne({
          $or: [{ itemid: itemId }, { sku_id: itemId }, { barcode_id: itemId }],
        });
      }

      if (itemDoc && itemDoc.shopify_inventory_item_id) {
        await this.adjustShopifyInventory(itemDoc.shopify_inventory_item_id, -Math.abs(qtySold));
      }
    }
  }

  /**
   * Called when a sales return / refund is completed at POS counter
   * Restores returned quantity back to Shopify inventory
   */
  async onReturnCompleted(returnPayload) {
    const db = this.getDb();
    if (!db) return;

    const rawItems =
      returnPayload.items_return || returnPayload.returned_items || returnPayload.items || [];
    if (!Array.isArray(rawItems) || !rawItems.length) return;

    for (const line of rawItems) {
      const itemId = line.item_id || line.id || line._id || line.product_id;
      const qtyReturned = Number(line.quantity || line.qty || line.item_quantity || 1);

      if (!itemId || isNaN(qtyReturned) || qtyReturned <= 0) continue;

      let itemDoc = null;
      try {
        const { ObjectId } = mongoose.Types;
        if (ObjectId.isValid(String(itemId))) {
          itemDoc = await db.collection('items').findOne({ _id: new ObjectId(String(itemId)) });
        }
      } catch (e) {}

      if (!itemDoc) {
        itemDoc = await db.collection('items').findOne({
          $or: [{ itemid: itemId }, { sku_id: itemId }, { barcode_id: itemId }],
        });
      }

      if (itemDoc && itemDoc.shopify_inventory_item_id) {
        console.log(
          `[SHOPIFY RETURN] Restoring ${qtyReturned} units of ${itemDoc.name} in Shopify...`
        );
        await this.adjustShopifyInventory(itemDoc.shopify_inventory_item_id, Math.abs(qtyReturned));
      }
    }
  }

  /**
   * Handle incoming Shopify Webhook for orders/create
   */
  async handleOrderWebhook(orderData) {
    const db = this.getDb();
    if (!db) throw new Error('Database not connected');

    console.log(`[SHOPIFY WEBHOOK] Processing order #${orderData.order_number || orderData.id}`);

    const lineItems = orderData.line_items || [];
    const now = new Date();

    for (const line of lineItems) {
      const variantId = String(line.variant_id);
      const inventoryItemId = line.inventory_item_id ? String(line.inventory_item_id) : null;
      const qty = Number(line.quantity) || 1;

      const posItem = await db.collection('items').findOne({
        $or: [
          { shopify_variant_id: variantId },
          ...(inventoryItemId ? [{ shopify_inventory_item_id: inventoryItemId }] : []),
          ...(line.sku ? [{ sku_id: line.sku }] : []),
        ],
      });

      if (posItem) {
        await db.collection('items').updateOne(
          { _id: posItem._id },
          {
            $inc: { available_quantity: -qty },
            $set: { updated_date: now },
          }
        );
        console.log(`[SHOPIFY WEBHOOK] Deducted ${qty} from POS item "${posItem.name}"`);
      }
    }

    const defaultUser = await db.collection('users').findOne({});
    const saleRecord = {
      sale_method: 'Ecommerce',
      channel: 'ecommerce',
      channel_partner: 'shopify',
      order_id: String(orderData.order_number || orderData.id),
      shopify_order_id: String(orderData.id),
      total_amount: Number(orderData.total_price) || 0,
      sub_total: Number(orderData.subtotal_price) || 0,
      tax_amount: Number(orderData.total_tax) || 0,
      customer_name: orderData.customer
        ? `${orderData.customer.first_name || ''} ${orderData.customer.last_name || ''}`.trim()
        : 'Online Customer',
      customer_phone: orderData.customer ? orderData.customer.phone || '' : '',
      customer_email: orderData.customer ? orderData.customer.email || '' : '',
      payment_type: orderData.gateway || 'Online',
      payment_status: orderData.financial_status === 'paid' ? 'Paid' : 'Pending',
      items: lineItems.map((l) => ({
        name: l.title,
        price: Number(l.price),
        quantity: Number(l.quantity),
        total: Number(l.price) * Number(l.quantity),
        shopify_variant_id: String(l.variant_id),
      })),
      created_date: now,
      created_by: 'Shopify Webhook',
      branch_id: defaultUser ? defaultUser.branch_id || defaultUser.branch : null,
    };

    await db.collection('sales').insertOne(saleRecord);
    console.log(
      `[SHOPIFY WEBHOOK] Sale record created for Shopify Order #${orderData.order_number}`
    );

    return { success: true };
  }

  /**
   * Start recurring background auto-sync worker
   */
  startAutoSync(intervalMs = 120000) {
    if (this._syncTimer) return;
    this._syncTimer = setInterval(async () => {
      try {
        const db = this.getDb();
        if (!db) return;
        const settings = await db.collection('shopify_settings').findOne({ key: 'main' });
        if (settings && settings.shopDomain && settings.autoSync && settings.locationId) {
          await this.syncProductsFromShopify();
          await this.syncOrdersFromShopify();
          console.log(
            '[SHOPIFY AUTO-SYNC] Inventory and Orders synced automatically from Shopify.'
          );
        }
      } catch (e) {
        console.warn('[SHOPIFY AUTO-SYNC] Background sync failed:', e && e.message);
      }
    }, intervalMs);
    if (this._syncTimer.unref) this._syncTimer.unref();
  }
}

module.exports = new ShopifyService();
