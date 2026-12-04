class AppError extends Error {
  constructor(status, message, { committed = false } = {}) {
    super(message);
    this.status = status;
    this.isAppError = true;
    this.committed = committed;
  }
}

module.exports = { AppError };
