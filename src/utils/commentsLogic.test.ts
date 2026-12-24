import test from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeHtml,
  evaluateRateLimit,
  generateSixDigitOtp,
  getInitials,
  isDisposableEmail,
  isValidOtpCode,
  maskEmailForConfirmation,
  recordRateLimitHit,
  sanitizePlainText,
  toPublicComment,
  validateCommentForm,
  validateEmailFormat,
} from './commentsLogic';

test('sanitizePlainText strips scripts, HTML tags, and javascript URLs', () => {
  const dirty = 'Halo <script>alert("xss")</script><b>Augusta</b>! Cek javascript:alert(1) <img src=x onerror=alert(2)>';
  const clean = sanitizePlainText(dirty, { allowNewlines: false });
  assert.equal(clean.includes('<script'), false);
  assert.equal(clean.includes('alert("xss")'), false);
  assert.equal(clean.includes('<img'), false);
  assert.equal(clean.includes('javascript:'), false);
  assert.equal(clean.includes('Augusta'), true);
});

test('escapeHtml safely encodes email template entities', () => {
  assert.equal(
    escapeHtml(`<a href="x">Tom & 'Jerry'</a>`),
    '&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;'
  );
});

test('validateEmailFormat accepts valid emails and blocks malformed or disposable domains', () => {
  assert.equal(validateEmailFormat('fadhil.augusta@gmail.com').valid, true);
  assert.equal(validateEmailFormat('client@studio.co.id').valid, true);
  assert.equal(validateEmailFormat('not-an-email').valid, false);
  assert.equal(validateEmailFormat('user@localhost').valid, false);
  assert.equal(isDisposableEmail('throwaway@mailinator.com'), true);
  assert.equal(isDisposableEmail('alias@sub.yopmail.com'), true);
  assert.equal(validateEmailFormat('spam@tempmail.com').valid, false);
});

test('validateCommentForm enforces required fields and consent', () => {
  const empty = validateCommentForm({
    fullName: '',
    email: '',
    message: '',
    project: 'Studio Hero',
    privacyConsent: false,
  });
  assert.equal(empty.valid, false);
  assert.equal(empty.isBotTrap, false);
  assert.ok(empty.errors.fullName);
  assert.ok(empty.errors.email);
  assert.ok(empty.errors.message);
  assert.ok(empty.errors.privacyConsent);
});

test('validateCommentForm flags honeypot trap silently when filled', () => {
  const bot = validateCommentForm({
    fullName: 'Bot User',
    email: 'bot@gmail.com',
    message: 'Check out my spam link right now please!',
    project: 'Studio Hero',
    privacyConsent: true,
    honeypot: 'https://spam.example',
  });
  assert.equal(bot.valid, false);
  assert.equal(bot.isBotTrap, true);
});

test('validateCommentForm accepts valid submission and sanitizes fields', () => {
  const ok = validateCommentForm({
    fullName: '  Raka <b>Pratama</b>  ',
    email: '  Raka.Pratama@Gmail.com ',
    message: 'Karya motion design dan transisi laptop 3D-nya sangat halus!',
    project: 'VELL LOOKBOOK',
    privacyConsent: true,
    honeypot: '',
  });
  assert.equal(ok.valid, true);
  assert.equal(ok.sanitized.fullName, 'Raka Pratama');
  assert.equal(ok.sanitized.email, 'raka.pratama@gmail.com');
  assert.equal(ok.sanitized.project, 'VELL LOOKBOOK');
});

test('toPublicComment only exposes approved comments and strips private email', () => {
  const pending = toPublicComment({
    id: 'c-1',
    fullName: 'Nadia Kusuma',
    email: 'nadia.private@gmail.com',
    project: 'VASARI SHELF',
    pageUrl: 'https://fadhilaugust.github.io/Project-Portofolio/',
    message: 'Keren banget animasinya!',
    createdAt: '2026-12-20T10:00:00.000Z',
    status: 'pending',
  });
  assert.equal(pending, null);

  const approved = toPublicComment({
    id: 'c-2',
    fullName: 'Nadia Kusuma',
    email: 'nadia.private@gmail.com',
    project: 'VASARI SHELF',
    pageUrl: 'https://fadhilaugust.github.io/Project-Portofolio/',
    message: 'Keren banget animasinya!',
    createdAt: '2026-12-20T10:00:00.000Z',
    status: 'approved',
  });
  assert.ok(approved);
  assert.equal('email' in approved, false);
  assert.equal(JSON.stringify(approved).includes('nadia.private@gmail.com'), false);
  assert.equal(approved.initials, 'NK');
});

test('OTP generation and validation enforce 6 digits', () => {
  const otp = generateSixDigitOtp();
  assert.equal(isValidOtpCode(otp), true);
  assert.equal(isValidOtpCode('12345'), false);
  assert.equal(isValidOtpCode('12345a'), false);
});

test('evaluateRateLimit enforces cooldown and sliding window cap', () => {
  let state = { lastSubmitAt: 0, recentTimestamps: [] as number[] };
  const t0 = 1_700_000_000_000;

  assert.equal(evaluateRateLimit(state, t0).allowed, true);
  state = recordRateLimitHit(state, t0);

  const duringCooldown = evaluateRateLimit(state, t0 + 10_000);
  assert.equal(duringCooldown.allowed, false);
  assert.equal(duringCooldown.retryAfterSeconds, 35);

  assert.equal(evaluateRateLimit(state, t0 + 50_000).allowed, true);

  state = recordRateLimitHit(state, t0 + 50_000);
  state = recordRateLimitHit(state, t0 + 100_000);
  state = recordRateLimitHit(state, t0 + 150_000);
  const capped = evaluateRateLimit(state, t0 + 210_000);
  assert.equal(capped.allowed, false);
});

test('getInitials and maskEmailForConfirmation behave predictably', () => {
  assert.equal(getInitials('Fadhil Augusta'), 'FA');
  assert.equal(getInitials('Augusta'), 'AU');
  assert.equal(maskEmailForConfirmation('raka.pratama@gmail.com'), 'ra*****@gmail.com');
});
