'use strict';
const { BadRequestError } = require('../utils/appError');

module.exports = function salesListCriteria(query, user) {
  const clauses = [];
  if (query.tender) {
    const methods = {
      Cash: ['Cash', 'cash'],
      Card: ['Card', 'card', 'Credit Card', 'Debit Card', 'CreditCard', 'DebitCard'],
      UPI: ['UPI', 'upi', 'Upi-Pay', 'UPI-Pay'],
    };
    if (!Object.hasOwn(methods, query.tender)) throw new BadRequestError('Invalid payment method');
    const values = methods[query.tender];
    clauses.push({
      $or: [
        { payment_mode: { $in: values } },
        { 'multi_payment.method': { $in: values } },
        { 'captain_payments.tenders.method': { $in: values } },
        ...values.map((m) => ({
          $expr: {
            $gt: [
              { $convert: { input: '$multi_payment.' + m, to: 'double', onNull: 0, onError: 0 } },
              0,
            ],
          },
        })),
      ],
    });
  }
  return clauses;
};
