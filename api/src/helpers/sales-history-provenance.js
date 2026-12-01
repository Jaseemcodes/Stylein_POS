'use strict';
const { channelFilter, CHANNEL_VALUES } = require('../utils/sales-channels');
const { BadRequestError } = require('../utils/appError');

const MAX_TEXT_LENGTH = 120;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function literalFieldFilter(field, value, label) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > MAX_TEXT_LENGTH) {
    throw new BadRequestError(`Invalid ${label}.`);
  }
  return { [field]: { $regex: escapeRegex(value.trim()), $options: 'i' } };
}

// Filter sales by staff, device, and order channel (all, counter/pos, shopify, etc.)
module.exports = function historyProvenance(query = {}) {
  const clauses = [];
  const staffFilter = literalFieldFilter('kitchen_actor.name', query.ordered_by, 'staff filter');
  if (staffFilter) clauses.push(staffFilter);

  const deviceFilter = literalFieldFilter('client.device_id', query.order_device, 'device filter');
  if (deviceFilter) clauses.push(deviceFilter);

  const orderSource = String(query.order_source || query.channel || '')
    .toLowerCase()
    .trim();
  if (orderSource && orderSource !== 'all') {
    if (orderSource === 'shopify') {
      clauses.push({
        $or: [
          { channel_partner: 'shopify' },
          { channel: 'ecommerce' },
          { sale_method: 'Ecommerce' },
        ],
      });
    } else if (orderSource === 'pos' || orderSource === 'counter') {
      clauses.push({
        $and: [
          { channel_partner: { $ne: 'shopify' } },
          { channel: { $ne: 'ecommerce' } },
          { sale_method: { $ne: 'Ecommerce' } },
        ],
      });
    } else if (CHANNEL_VALUES.includes(orderSource)) {
      clauses.push(channelFilter(orderSource));
    } else {
      throw new BadRequestError('Invalid order source.');
    }
  }
  return clauses;
};
