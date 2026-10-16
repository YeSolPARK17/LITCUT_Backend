// Deliberately no logs, API response code, fixed code, or public retrieval endpoint.
// Tests inject their own delivery spy. Manual local tests can inspect this object
// in an attached debugger; production may never instantiate it.
class MockSmsProvider {
  constructor() { this.lastDelivery = null; }
  async sendVerification({ phone, code, purpose }) {
    this.lastDelivery = { phone, code, purpose };
  }
}
module.exports = MockSmsProvider;
