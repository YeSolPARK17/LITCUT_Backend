// Korean verification-code mails, one per purpose of authService.emailSendCode (EMAIL_PURPOSES):
// SIGNUP (email sign-up) and RESET (password reset). Plain text and HTML with the same content.
// No external image, link or tracking: only text, so spam filters have little to object to.
// The code appears only in the mail body; callers never log the result.

const TEMPLATES = Object.freeze({
  SIGNUP: {
    subject: (service) => `[${service}] 이메일 인증 코드 안내`,
    heading: '이메일 인증 코드',
    lead: (service) => `${service} 회원가입을 위한 이메일 인증 코드입니다.`,
    action: '앱의 인증 코드 입력란에 아래 6자리 숫자를 입력해 주세요.',
  },
  RESET: {
    subject: (service) => `[${service}] 비밀번호 재설정 인증 코드 안내`,
    heading: '비밀번호 재설정 인증 코드',
    lead: (service) => `${service} 비밀번호 재설정을 위한 인증 코드입니다.`,
    action: '앱의 인증 코드 입력란에 아래 6자리 숫자를 입력한 뒤 새 비밀번호를 설정해 주세요.',
  },
});

const escapeHtml = (value) => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// "10분", "1분 30초"
const durationText = (seconds) => {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  if (!minutes) return `${rest}초`;
  return rest ? `${minutes}분 ${rest}초` : `${minutes}분`;
};

// { subject, text, html } for one code. purpose: SIGNUP | RESET.
const buildVerificationMail = ({ purpose, code, expiresInSeconds, serviceName = 'LITCUT' }) => {
  const template = TEMPLATES[purpose];
  if (!template) throw new Error(`Unknown mail purpose: ${purpose}`);
  if (!/^\d{6}$/.test(String(code))) throw new Error('The code must be 6 digits.');
  const validity = durationText(expiresInSeconds);
  const ignore = '본인이 요청하지 않았다면 이 메일을 무시해 주세요. 인증 코드를 입력하지 않으면 아무것도 바뀌지 않습니다.';
  const noReply = '이 메일은 발신 전용입니다.';

  const text = [
    `[${serviceName}] ${template.heading}`,
    '',
    template.lead(serviceName),
    template.action,
    '',
    `인증 코드: ${code}`,
    `유효 시간: ${validity} (시간이 지나면 앱에서 인증 코드를 다시 받아 주세요)`,
    '',
    ignore,
    noReply,
    '',
    `- ${serviceName}`,
  ].join('\n');

  const s = escapeHtml(serviceName);
  const html = `<!doctype html>
<html lang="ko">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(template.subject(serviceName))}</title></head>
<body style="margin:0;padding:0;background:#f4f4f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:24px 0;">
<tr><td align="center">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;width:100%;background:#ffffff;border-radius:12px;font-family:'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#212121;">
<tr><td style="padding:32px 28px 8px;font-size:14px;font-weight:bold;color:#6f6f73;">${s}</td></tr>
<tr><td style="padding:0 28px 16px;font-size:22px;font-weight:bold;">${escapeHtml(template.heading)}</td></tr>
<tr><td style="padding:0 28px;font-size:15px;line-height:1.6;">${escapeHtml(template.lead(serviceName))}<br>${escapeHtml(template.action)}</td></tr>
<tr><td align="center" style="padding:24px 28px;">
<div style="display:inline-block;padding:16px 28px;background:#f4f4f5;border-radius:8px;font-size:36px;font-weight:bold;letter-spacing:8px;font-family:'Courier New',monospace;">${escapeHtml(code)}</div>
</td></tr>
<tr><td style="padding:0 28px;font-size:14px;line-height:1.6;color:#3b3b3e;">유효 시간: <strong>${escapeHtml(validity)}</strong><br>시간이 지나면 앱에서 인증 코드를 다시 받아 주세요.</td></tr>
<tr><td style="padding:24px 28px 32px;font-size:13px;line-height:1.6;color:#6f6f73;">${escapeHtml(ignore)}<br>${escapeHtml(noReply)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject: template.subject(serviceName), text, html };
};

module.exports = { MAIL_PURPOSES: Object.keys(TEMPLATES), buildVerificationMail, durationText, escapeHtml };
