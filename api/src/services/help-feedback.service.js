const pkg = require('../../package.json');
const demoMode = require('../config/demo-mode');
const BaseModel = require('../models/base.model');

const feedbackModel = new BaseModel('feedback_messages');

const CATEGORIES = new Set([
  'help',
  'feedback',
  'complaint',
  'suggestion',
  'customization',
  'other',
]);
const clean = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function context(req) {
  const user = req.user || {};
  const tenant = req.tenantContext || {};
  return {
    name: clean(user.name || user.username, 120),
    email: clean(user.email, 254),
    branch: clean(tenant.branchName, 160),
    account: clean(String(tenant.licenseId || ''), 100),
    version: pkg.version,
    demo: demoMode.isDemoMode(),
  };
}

function payload(req) {
  const body = req.body || {};
  if (body.website) throw new Error('Could not send your message.');
  const email = clean(body.email, 255);
  const comment = clean(body.comment, 7001);
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a valid reply email address.');
  }
  if (!CATEGORIES.has(body.category)) throw new Error('Choose a type.');
  if (!comment || comment.length > 7000)
    throw new Error('Enter a comment of up to 7,000 characters.');
  const details = context(req);
  return {
    name: clean(body.name, 120),
    email,
    kind: body.category,
    subject: `Socially Connect ${body.category}: ${comment.replace(/[\r\n]+/g, ' ').slice(0, 100)}`,
    detail: [
      details.branch ? `Shop / branch: ${details.branch}` : '',
      details.account ? `Account: ${details.account}` : '',
      `Version: ${details.version}`,
      '',
      comment,
    ]
      .filter((line) => line !== '')
      .join('\n'),
    system: {
      app: details.version,
      branch: details.branch,
      account: details.account,
    },
    created_at: new Date(),
  };
}

async function submit(req) {
  if (demoMode.isDemoMode()) {
    return { status: 403, message: demoMode.DEMO_BLOCKED_MESSAGE };
  }
  const data = payload(req);
  const reference =
    'SC-' +
    Date.now().toString(36).toUpperCase() +
    '-' +
    Math.random().toString(36).substring(2, 6).toUpperCase();
  data.reference = reference;

  try {
    await feedbackModel.insert(data);
  } catch (err) {
    console.error('[Feedback] Local storage error:', err.message);
  }

  return { status: 200, reference: reference };
}

module.exports = { context, payload, submit };
