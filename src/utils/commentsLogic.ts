/**
 * Pure validation, sanitization, anti-spam, rate-limiting, and privacy-redaction
 * helpers for the Portfolio Visitor Comments & OTP Verification flow.
 */

export interface CommentFormInput {
  fullName: string;
  email: string;
  message: string;
  project: string;
  privacyConsent: boolean;
  honeypot?: string;
}

export interface ValidationErrors {
  fullName?: string;
  email?: string;
  message?: string;
  privacyConsent?: string;
  general?: string;
}

export interface ValidationResult {
  valid: boolean;
  isBotTrap: boolean;
  errors: ValidationErrors;
  sanitized: {
    fullName: string;
    email: string;
    message: string;
    project: string;
  };
}

export interface RawStoredComment {
  id: string;
  fullName: string;
  email: string;
  project: string;
  pageUrl: string;
  message: string;
  createdAt: string;
  status: 'pending' | 'approved' | 'rejected';
}

export interface PublicComment {
  id: string;
  name: string;
  initials: string;
  project: string;
  message: string;
  createdAt: string;
}

export interface RateLimitState {
  lastSubmitAt: number;
  recentTimestamps: number[];
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  reason?: string;
}

export const DISPOSABLE_EMAIL_DOMAINS = new Set<string>([
  '10minutemail.com',
  '10minutemail.net',
  'dispostable.com',
  'fakeinbox.com',
  'getnada.com',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.net',
  'guerrillamail.org',
  'maildrop.cc',
  'mailinator.com',
  'mailnesia.com',
  'mintemail.com',
  'mohmal.com',
  'sharklasers.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempmail.com',
  'tempmail.net',
  'throwawaymail.com',
  'trashmail.com',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]);

const EMAIL_PATTERN =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;

/**
 * Strips HTML tags, script/style blocks, dangerous protocol payloads, and control characters
 * while preserving normal punctuation and multi-line paragraphs when allowNewlines is true.
 */
export function sanitizePlainText(raw: string, options?: { allowNewlines?: boolean; maxLength?: number }): string {
  const allowNewlines = options?.allowNewlines ?? false;
  const maxLength = options?.maxLength ?? 1000;

  let text = String(raw ?? '')
    .normalize('NFKC')
    .replace(/<(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\b(?:javascript|vbscript|data)\s*:/gi, '');

  if (allowNewlines) {
    text = text
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } else {
    text = text
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  if (text.length > maxLength) {
    text = text.slice(0, maxLength).trim();
  }

  return text;
}

/**
 * Escapes HTML special characters for safe interpolation inside email HTML templates.
 */
export function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function extractEmailDomain(email: string): string {
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex === -1) return '';
  return normalized.slice(atIndex + 1);
}

export function isDisposableEmail(email: string): boolean {
  const domain = extractEmailDomain(email);
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  for (const blocked of DISPOSABLE_EMAIL_DOMAINS) {
    if (domain.endsWith('.' + blocked)) return true;
  }
  return false;
}

export function validateEmailFormat(email: string): { valid: boolean; reason?: string } {
  const normalized = email.trim().toLowerCase();
  if (!normalized) {
    return { valid: false, reason: 'Alamat email wajib diisi.' };
  }
  if (normalized.length > 254 || !EMAIL_PATTERN.test(normalized)) {
    return { valid: false, reason: 'Format email tidak valid. Contoh: nama@domain.com' };
  }
  if (isDisposableEmail(normalized)) {
    return {
      valid: false,
      reason: 'Email sementara (disposable) tidak didukung. Gunakan email pribadi atau kerja yang aktif.',
    };
  }
  return { valid: true };
}

export function validateCommentForm(input: CommentFormInput): ValidationResult {
  const honeypotValue = String(input.honeypot ?? '').trim();
  const sanitized = {
    fullName: sanitizePlainText(input.fullName, { allowNewlines: false, maxLength: 80 }),
    email: sanitizePlainText(input.email, { allowNewlines: false, maxLength: 254 }).toLowerCase(),
    message: sanitizePlainText(input.message, { allowNewlines: true, maxLength: 1000 }),
    project: sanitizePlainText(input.project || 'Studio Hero', { allowNewlines: false, maxLength: 80 }),
  };

  if (honeypotValue.length > 0) {
    return {
      valid: false,
      isBotTrap: true,
      errors: {},
      sanitized,
    };
  }

  const errors: ValidationErrors = {};

  if (!sanitized.fullName) {
    errors.fullName = 'Nama lengkap wajib diisi.';
  } else if (sanitized.fullName.length < 2) {
    errors.fullName = 'Nama lengkap minimal 2 karakter.';
  }

  const emailCheck = validateEmailFormat(sanitized.email);
  if (!emailCheck.valid) {
    errors.email = emailCheck.reason;
  }

  if (!sanitized.message) {
    errors.message = 'Isi komentar atau pesan wajib diisi.';
  } else if (sanitized.message.length < 10) {
    errors.message = 'Komentar terlalu singkat (minimal 10 karakter).';
  }

  if (!input.privacyConsent) {
    errors.privacyConsent = 'Centang persetujuan privasi & anti-spam sebelum melanjutkan.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    isBotTrap: false,
    errors,
    sanitized,
  };
}

export function isValidOtpCode(code: string): boolean {
  return /^\d{6}$/.test(code.trim());
}

/**
 * Generates a 6-digit numeric OTP using Web Crypto when available.
 */
export function generateSixDigitOtp(): string {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    return String(100000 + (arr[0] % 900000));
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

export function getInitials(name: string): string {
  const parts = sanitizePlainText(name, { allowNewlines: false, maxLength: 80 })
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'PG';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/**
 * Projects a stored comment into a public-safe object.
 * Guarantees raw email addresses, page internals, and moderation tokens are NEVER exposed.
 */
export function toPublicComment(raw: RawStoredComment): PublicComment | null {
  if (raw.status !== 'approved') {
    return null;
  }
  const safeName = sanitizePlainText(raw.fullName, { allowNewlines: false, maxLength: 80 }) || 'Pengunjung';
  return {
    id: sanitizePlainText(raw.id, { allowNewlines: false, maxLength: 64 }),
    name: safeName,
    initials: getInitials(safeName),
    project: sanitizePlainText(raw.project || 'Portofolio', { allowNewlines: false, maxLength: 80 }),
    message: sanitizePlainText(raw.message, { allowNewlines: true, maxLength: 1000 }),
    createdAt: raw.createdAt,
  };
}

export function evaluateRateLimit(
  state: RateLimitState,
  nowMs: number,
  options?: { cooldownMs?: number; windowMs?: number; maxInWindow?: number }
): RateLimitResult {
  const cooldownMs = options?.cooldownMs ?? 45_000;
  const windowMs = options?.windowMs ?? 15 * 60_000;
  const maxInWindow = options?.maxInWindow ?? 4;

  const sinceLast = nowMs - state.lastSubmitAt;
  if (state.lastSubmitAt > 0 && sinceLast < cooldownMs) {
    const retryAfterSeconds = Math.ceil((cooldownMs - sinceLast) / 1000);
    return {
      allowed: false,
      retryAfterSeconds,
      reason: `Mohon tunggu ${retryAfterSeconds} detik sebelum mengirim permintaan verifikasi lagi.`,
    };
  }

  const active = state.recentTimestamps.filter(ts => nowMs - ts < windowMs);
  if (active.length >= maxInWindow) {
    const oldest = Math.min(...active);
    const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (nowMs - oldest)) / 1000));
    return {
      allowed: false,
      retryAfterSeconds,
      reason: `Batas pengiriman sementara tercapai. Coba lagi dalam ${Math.ceil(retryAfterSeconds / 60)} menit.`,
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordRateLimitHit(
  state: RateLimitState,
  nowMs: number,
  windowMs = 15 * 60_000
): RateLimitState {
  const recent = state.recentTimestamps.filter(ts => nowMs - ts < windowMs);
  recent.push(nowMs);
  return {
    lastSubmitAt: nowMs,
    recentTimestamps: recent,
  };
}

export function formatIndonesianDate(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  try {
    return new Intl.DateTimeFormat('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(date);
  } catch {
    return isoString.slice(0, 10);
  }
}

export function maskEmailForConfirmation(email: string): string {
  const normalized = email.trim().toLowerCase();
  const [local, domain] = normalized.split('@');
  if (!local || !domain) return '***';
  if (local.length <= 2) return `${local[0] ?? '*'}*@${domain}`;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(5, local.length - 2))}@${domain}`;
}
