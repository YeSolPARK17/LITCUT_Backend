// Development only (see mailProvider.js): prints the code to the server console instead of
// sending mail. The address is masked; nothing goes to the log files.
const maskEmail = (email) => {
  const [local, domain] = String(email).split('@');
  return `${local.slice(0, 1)}***@${domain || ''}`;
};

const createLogMailProvider = ({ write = (line) => process.stdout.write(`${line}\n`) } = {}) => ({
  async sendVerificationCode({ email, code, purpose }) {
    write(`[mail:dev] ${purpose} code for ${maskEmail(email)}: ${code}`);
  },
});

module.exports = { createLogMailProvider, maskEmail };
