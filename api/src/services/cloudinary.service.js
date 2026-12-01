'use strict';
const cloudinary = require('cloudinary').v2;

// Configure Cloudinary from environment variables
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME || '',
  api_key: process.env.CLOUDINARY_API_KEY || '',
  api_secret: process.env.CLOUDINARY_API_SECRET || '',
  secure: true,
});

const isConfigured = () => {
  return !!(
    process.env.CLOUDINARY_CLOUD_NAME &&
    process.env.CLOUDINARY_API_KEY &&
    process.env.CLOUDINARY_API_SECRET
  );
};

/**
 * Uploads a buffer directly to Cloudinary
 * @param {Buffer} buffer - File buffer
 * @param {Object} options - Custom Cloudinary options
 * @returns {Promise<Object>} Upload result with secure_url
 */
async function uploadBuffer(buffer, options = {}) {
  if (!isConfigured()) {
    console.warn('[Cloudinary] Keys not configured in .env. Skipping cloud upload.');
    return null;
  }

  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        folder: options.folder || 'socially_connect_pos',
        resource_type: options.resource_type || 'image',
        ...options,
      },
      (error, result) => {
        if (error) {
          console.error('[Cloudinary Upload Error]:', error);
          return reject(error);
        }
        resolve(result);
      }
    );
    uploadStream.end(buffer);
  });
}

/**
 * Uploads a local file path to Cloudinary
 * @param {string} filePath - Local absolute file path
 * @param {Object} options - Custom Cloudinary options
 * @returns {Promise<Object>} Upload result with secure_url
 */
async function uploadFile(filePath, options = {}) {
  if (!isConfigured()) {
    console.warn('[Cloudinary] Keys not configured in .env. Skipping cloud upload.');
    return null;
  }

  try {
    const result = await cloudinary.uploader.upload(filePath, {
      folder: options.folder || 'socially_connect_pos',
      resource_type: options.resource_type || 'image',
      ...options,
    });
    return result;
  } catch (error) {
    console.error('[Cloudinary File Upload Error]:', error);
    throw error;
  }
}

module.exports = {
  cloudinary,
  isConfigured,
  uploadBuffer,
  uploadFile,
};
