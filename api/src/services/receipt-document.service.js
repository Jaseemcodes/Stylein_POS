'use strict';

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function str(value, fallback = '') {
  if (value === null || value === undefined) return fallback;
  return String(value).trim();
}

function buildDraftSale(rawDraft = {}, branch = null, user = null) {
  const rawItems = Array.isArray(rawDraft.items) ? rawDraft.items : [];
  const items = rawItems.slice(0, 200).map((item) => ({
    item_name: str(item.item_name || item.name, 'Item').slice(0, 200),
    item_quantity: Math.max(0, num(item.item_quantity ?? item.quantity, 0)),
    item_unit: str(item.item_unit || item.unit).slice(0, 32),
    item_price: Math.max(0, num(item.item_price ?? item.price, 0)),
    item_discount: Math.max(0, num(item.item_discount ?? item.discount, 0)),
    item_discount_percentage: Math.max(0, num(item.item_discount_percentage, 0)),
    total_amount: Math.max(0, num(item.total_amount ?? item.total, 0)),
    tax: Math.max(0, num(item.tax, 0)),
    tax_type: str(item.tax_type).slice(0, 24),
    tax_name: str(item.tax_name).slice(0, 64),
    cgst_tax: Math.max(0, num(item.cgst_tax, 0)),
    sgst_tax: Math.max(0, num(item.sgst_tax, 0)),
    igst_tax: Math.max(0, num(item.igst_tax, 0)),
    hsn_code: str(item.hsn_code).slice(0, 32),
  }));

  const itemsTotalSum = items.reduce((sum, item) => sum + item.total_amount, 0);
  const subtotal = num(rawDraft.sales_sub_total ?? rawDraft.items_subtotal, itemsTotalSum);
  const total = num(rawDraft.sales_total ?? rawDraft.items_total ?? rawDraft.grand_total, subtotal);
  const partialBalance = Math.max(0, num(rawDraft.partial_balance, 0));
  const isPartial = rawDraft.partial_check === true || rawDraft.partial_check === 'true';
  const paymentPending = isPartial
    ? Math.max(0, num(rawDraft.payment_pending, total - partialBalance))
    : 0;
  const rawMulti =
    rawDraft.multi_payment && typeof rawDraft.multi_payment === 'object'
      ? rawDraft.multi_payment
      : {};
  const multiPayment = {};
  for (const [method, amount] of Object.entries(rawMulti)) {
    const val = num(amount, 0);
    if (val > 0) multiPayment[str(method, 'Payment').slice(0, 40)] = val;
  }

  return {
    sales_id: str(rawDraft.sales_id, 'PREVIEW').slice(0, 64),
    date: rawDraft.date ? new Date(rawDraft.date) : new Date(),
    created_date: str(rawDraft.created_date).slice(0, 64),
    createdAt: new Date(),
    dine_type: str(rawDraft.dine_type).slice(0, 40),
    charges: Array.isArray(rawDraft.charges) ? rawDraft.charges : [],
    branch_id: branch?._id || null,
    branch_name: str(branch?.branch_name),
    branch_gstin_number: str(branch?.branch_gstin_number),
    customer_name: str(rawDraft.customer_name, 'Walk-in Customer').slice(0, 200),
    customer_phone: str(rawDraft.customer_phone).slice(0, 40),
    customer_email: str(rawDraft.customer_email).slice(0, 254),
    customer_address: str(rawDraft.customer_address).slice(0, 500),
    customer_gst_number: str(rawDraft.customer_gst_number).slice(0, 32),
    customer_gst_type: str(rawDraft.customer_gst_type).slice(0, 32),
    items,
    sales_sub_total: subtotal,
    items_subtotal: subtotal,
    sales_total: total,
    items_total: total,
    discount: Math.max(0, num(rawDraft.discount, 0)),
    tax: Math.max(0, num(rawDraft.tax, 0)),
    sale_extra_discount: Math.max(
      0,
      num(rawDraft.sale_extra_discount ?? rawDraft.extra_discount, 0)
    ),
    round_off: num(rawDraft.round_off, 0),
    payment_mode: str(rawDraft.payment_mode, 'Cash').slice(0, 64),
    multi_payment: multiPayment,
    payment_status: str(rawDraft.payment_status, isPartial ? 'Partial' : 'Pending').slice(0, 32),
    partial_check: isPartial,
    partial_balance: partialBalance,
    payment_pending: paymentPending,
    user_name: str(user?.username || user?.name).slice(0, 120),
  };
}

async function generatePdfBuffer({
  sale,
  branch,
  wording,
  title = 'Sales Invoice.',
  filenamePrefix = 'invoice',
}) {
  const { PassThrough } = require('stream');
  const sink = new PassThrough();
  sink.setHeader = () => {};
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    sink.on('data', (chunk) => chunks.push(chunk));
    sink.on('end', resolve);
    sink.on('error', reject);
  });
  require('../utils/pdfGenerator').generateInvoicePDF({
    data: sale,
    branch,
    res: sink,
    wording,
    config: {
      title,
      layout: branch?.print_type === 'a4' ? 'a4' : 'thermal',
      idField: 'sales_id',
      itemsField: 'items',
      customerField: 'customer',
      dateField: 'date',
    },
  });
  await done;
  const buffer = Buffer.concat(chunks);
  const safeId = String(sale.sales_id || 'receipt').replace(/[^\w.-]/g, '_');
  const filename = `${filenamePrefix}-${safeId}.pdf`;
  const { s3Config, getS3Client, publicUrlFor } = require('../utils/s3');
  let url = null;
  if (s3Config().bucket) {
    // Generate a fresh snapshot: a previous invoice_key can predate a payment
    // correction. Do not overwrite a link already sent to another recipient.
    const key = `${process.env.SHARE_LINK_PREFIX || ''}i/${require('crypto').randomBytes(16).toString('base64url')}`;
    const { PutObjectCommand } = require('@aws-sdk/client-s3');
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: s3Config().bucket,
        Key: key,
        Body: buffer,
        ContentType: 'application/pdf',
        ContentDisposition: `inline; filename="${filename}"`,
      })
    );
    url = publicUrlFor(key);
  }
  return { buffer, filename, url };
}

// Receipt files are generated from the current tenant's sale. Never accept a
// caller-supplied file URL or filesystem path for a customer document.
async function prepare(saleId, branchId) {
  const sales = require('./sale.service');
  const sale = await sales.getSaleForPdf(saleId);
  const saleBranch = sale && (sale.branch_id || sale.branch || sale.branchId);
  if (!sale || String(saleBranch?._id || saleBranch) !== String(branchId)) {
    throw new Error('Receipt not found in this outlet.');
  }
  const branch = await sales.getBranchById(branchId);
  return generatePdfBuffer({ sale, branch });
}

async function prepareDraft(rawDraft, branchId, user = null) {
  if (!rawDraft || !Array.isArray(rawDraft.items) || !rawDraft.items.length) {
    throw new Error('Add at least one item before sending the bill PDF.');
  }
  const sales = require('./sale.service');
  const branch = branchId ? await sales.getBranchById(branchId) : null;
  const sale = buildDraftSale(rawDraft, branch, user);
  const wording = await require('./document-wording').loadDocumentWording({
    document: sale,
    branchId,
    licenseId: branch?.license || user?.license || user?.licenseId,
    locale: 'en',
  });
  return generatePdfBuffer({
    sale,
    branch,
    wording,
    title: 'Bill Preview.',
    filenamePrefix: 'bill',
  });
}

module.exports = { prepare, prepareDraft, buildDraftSale };
