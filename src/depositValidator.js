/**
 * Validates a deposit request using the uploaded receipt screenshot and optional transaction ID.
 * Currently returns { valid: true } unconditionally; plug in OCR / payment gateway verification here later.
 */
async function validateDeposit({ screenshot, transactionId = null, amount, userId }) {
  void screenshot;
  void transactionId;
  void amount;
  void userId;
  return { valid: true };
}

module.exports = { validateDeposit };
