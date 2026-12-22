'use strict';

class AppError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details || null;
  }
}

function toPublicError(error) {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message, details: error.details || null };
  }
  const message = error && error.message ? String(error.message) : '未知错误';
  return { code: 'UNKNOWN', message, details: null };
}

module.exports = { AppError, toPublicError };
