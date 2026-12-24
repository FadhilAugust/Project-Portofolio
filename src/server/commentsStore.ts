import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PublicComment,
  RawStoredComment,
  getInitials,
  sanitizePlainText,
  toPublicComment,
} from '../utils/commentsLogic.ts';

export interface StoredComment extends RawStoredComment {
  moderatedAt?: string;
  approveTokenHash?: string;
  rejectTokenHash?: string;
}

export interface ModerationTokenPair {
  approveToken: string;
  rejectToken: string;
}

export interface StoredAdminCredential {
  salt: string;
  hash: string;
  createdAt: string;
}

export interface CommentsDatabaseSchema {
  comments: StoredComment[];
  adminCredential: StoredAdminCredential | null;
}

export interface OtpChallenge {
  challengeId: string;
  otpHash: string;
  attempts: number;
  expiresAt: number;
  fullName: string;
  email: string;
  message: string;
  project: string;
  pageUrl: string;
}

export interface AdminSession {
  token: string;
  expiresAt: number;
}

const DEFAULT_SEED_COMMENTS: StoredComment[] = [];

const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_HITS = 3;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const ADMIN_SESSION_TTL_MS = 4 * 60 * 60 * 1000;

export function hashPasswordScrypt(password: string, salt?: string): { salt: string; hash: string } {
  const usedSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, usedSalt, 64).toString('hex');
  return { salt: usedSalt, hash: derived };
}

export function verifyPasswordScrypt(password: string, cred: StoredAdminCredential): boolean {
  const candidate = crypto.scryptSync(password, cred.salt, 64);
  const expected = Buffer.from(cred.hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hmacSha256Hex(secret: string, message: string): string {
  return crypto.createHmac('sha256', secret).update(message, 'utf8').digest('hex');
}

export function generateSecureSixDigitOtp(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

export function generateCompactModerationToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export class CommentsStore {
  private readonly filePath: string;
  private readonly signingSecret: string;
  private db: CommentsDatabaseSchema;
  private readonly otpChallenges = new Map<string, OtpChallenge>();
  private readonly rateHits = new Map<string, number[]>();
  private readonly adminSessions = new Map<string, AdminSession>();

  constructor(dataDir: string, signingSecret?: string) {
    const resolvedDir = path.resolve(dataDir);
    fs.mkdirSync(resolvedDir, { recursive: true });
    const candidateFile = path.resolve(resolvedDir, 'comments-store.json');
    if (!candidateFile.startsWith(resolvedDir + path.sep)) {
      throw new Error('Invalid comments store path');
    }
    this.filePath = candidateFile;
    this.signingSecret = signingSecret || crypto.randomBytes(32).toString('hex');
    this.db = this.loadFromDisk();
  }

  private loadFromDisk(): CommentsDatabaseSchema {
    if (!fs.existsSync(this.filePath)) {
      const initial: CommentsDatabaseSchema = {
        comments: [...DEFAULT_SEED_COMMENTS],
        adminCredential: null,
      };
      this.persist(initial);
      return initial;
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<CommentsDatabaseSchema>;
      return {
        comments: Array.isArray(parsed.comments) ? parsed.comments : [...DEFAULT_SEED_COMMENTS],
        adminCredential: parsed.adminCredential || null,
      };
    } catch {
      return {
        comments: [...DEFAULT_SEED_COMMENTS],
        adminCredential: null,
      };
    }
  }

  private persist(data: CommentsDatabaseSchema = this.db): void {
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getPublicComments(limit = 50): PublicComment[] {
    const result: PublicComment[] = [];
    for (const rec of this.db.comments) {
      const pub = toPublicComment(rec);
      if (pub) result.push(pub);
      if (result.length >= limit) break;
    }
    return result;
  }

  getAllCommentsForAdmin(
    limit = 100
  ): Array<Omit<StoredComment, 'approveTokenHash' | 'rejectTokenHash'> & { name: string; initials: string }> {
    return this.db.comments.slice(0, limit).map(c => ({
      id: c.id,
      fullName: c.fullName,
      email: c.email,
      project: c.project,
      message: c.message,
      pageUrl: c.pageUrl,
      createdAt: c.createdAt,
      status: c.status,
      moderatedAt: c.moderatedAt,
      name: c.fullName,
      initials: getInitials(c.fullName),
    }));
  }

  checkAndRecordRateLimit(bucketKey: string, nowMs = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const existing = this.rateHits.get(bucketKey) || [];
    const active = existing.filter(ts => nowMs - ts < RATE_WINDOW_MS);
    if (active.length >= RATE_MAX_HITS) {
      const oldest = active[0];
      const retryAfterSec = Math.max(1, Math.ceil((RATE_WINDOW_MS - (nowMs - oldest)) / 1000));
      this.rateHits.set(bucketKey, active);
      return { allowed: false, retryAfterSec };
    }
    active.push(nowMs);
    this.rateHits.set(bucketKey, active);
    return { allowed: true, retryAfterSec: 0 };
  }

  addPendingComment(input: {
    fullName: string;
    email: string;
    message: string;
    project: string;
    pageUrl: string;
  }): StoredComment {
    const record: StoredComment = {
      id: crypto.randomUUID(),
      fullName: sanitizePlainText(input.fullName, { maxLength: 80 }),
      email: sanitizePlainText(input.email, { maxLength: 160 }).toLowerCase(),
      project: sanitizePlainText(input.project || 'Studio Hero', { maxLength: 80 }) || 'Studio Hero',
      message: sanitizePlainText(input.message, { allowNewlines: true, maxLength: 1000 }),
      pageUrl: sanitizePlainText(input.pageUrl || '', { maxLength: 300 }),
      createdAt: new Date().toISOString(),
      status: 'pending',
    };
    this.db.comments.unshift(record);
    this.persist();
    return record;
  }

  createOtpChallenge(input: {
    fullName: string;
    email: string;
    message: string;
    project: string;
    pageUrl: string;
  }): { challengeId: string; otp: string; expiresInSec: number } {
    const challengeId = crypto.randomUUID();
    const otp = generateSecureSixDigitOtp();
    const challenge: OtpChallenge = {
      challengeId,
      otpHash: sha256Hex(`${challengeId}:${otp}`),
      attempts: 0,
      expiresAt: Date.now() + OTP_TTL_MS,
      fullName: sanitizePlainText(input.fullName, { maxLength: 80 }),
      email: sanitizePlainText(input.email, { maxLength: 160 }).toLowerCase(),
      message: sanitizePlainText(input.message, { allowNewlines: true, maxLength: 1000 }),
      project: sanitizePlainText(input.project || 'Studio Hero', { maxLength: 80 }) || 'Studio Hero',
      pageUrl: sanitizePlainText(input.pageUrl || '', { maxLength: 300 }),
    };
    this.otpChallenges.set(challengeId, challenge);
    return { challengeId, otp, expiresInSec: Math.round(OTP_TTL_MS / 1000) };
  }

  verifyOtpChallenge(challengeId: string, otp: string): { ok: true; comment: StoredComment } | { ok: false; status: number; error: string } {
    const record = this.otpChallenges.get(challengeId);
    if (!record || Date.now() > record.expiresAt) {
      this.otpChallenges.delete(challengeId);
      return { ok: false, status: 400, error: 'Kode OTP sudah kedaluwarsa atau tidak ditemukan. Silakan minta ulang.' };
    }
    if (record.attempts >= OTP_MAX_ATTEMPTS) {
      this.otpChallenges.delete(challengeId);
      return { ok: false, status: 429, error: 'Batas percobaan OTP terlampaui. Silakan kirim ulang kode baru.' };
    }
    const candidateHash = sha256Hex(`${challengeId}:${otp}`);
    if (!timingSafeEqualString(candidateHash, record.otpHash)) {
      record.attempts += 1;
      return {
        ok: false,
        status: 400,
        error: `Kode OTP salah. Sisa percobaan: ${Math.max(0, OTP_MAX_ATTEMPTS - record.attempts)}.`,
      };
    }
    this.otpChallenges.delete(challengeId);
    const comment = this.addPendingComment(record);
    return { ok: true, comment };
  }

  /**
   * Generates compact URL-safe moderation tokens for a comment and persists ONLY their
   * SHA-256 hashes on the stored comment record so email approve/reject links continue to
   * work reliably even after server restarts when MODERATOR_SECRET is not set.
   */
  createModerationTokens(commentId: string): ModerationTokenPair {
    const approveToken = generateCompactModerationToken();
    const rejectToken = generateCompactModerationToken();
    const target = this.db.comments.find(c => c.id === commentId);
    if (target) {
      target.approveTokenHash = sha256Hex(`approve:${commentId}:${approveToken}`);
      target.rejectTokenHash = sha256Hex(`reject:${commentId}:${rejectToken}`);
      this.persist();
      return { approveToken, rejectToken };
    }
    return {
      approveToken: hmacSha256Hex(this.signingSecret, `${commentId}:approve`),
      rejectToken: hmacSha256Hex(this.signingSecret, `${commentId}:reject`),
    };
  }

  verifyModerationToken(commentId: string, action: 'approve' | 'reject', token: string): boolean {
    if (!commentId || !token || token.length > 128) return false;
    const target = this.db.comments.find(c => c.id === commentId);
    if (target) {
      const storedHash = action === 'approve' ? target.approveTokenHash : target.rejectTokenHash;
      if (storedHash) {
        const candidateHash = sha256Hex(`${action}:${commentId}:${token}`);
        if (timingSafeEqualString(candidateHash, storedHash)) return true;
      }
    }
    const expectedHmac = hmacSha256Hex(this.signingSecret, `${commentId}:${action}`);
    return timingSafeEqualString(token, expectedHmac);
  }

  moderateComment(commentId: string, action: 'approve' | 'reject'): StoredComment | null {
    const target = this.db.comments.find(c => c.id === commentId);
    if (!target) return null;
    target.status = action === 'approve' ? 'approved' : 'rejected';
    target.moderatedAt = new Date().toISOString();
    this.persist();
    return target;
  }

  deleteComment(commentId: string): boolean {
    const idx = this.db.comments.findIndex(c => c.id === commentId);
    if (idx === -1) return false;
    this.db.comments.splice(idx, 1);
    this.persist();
    return true;
  }

  // Admin moderator passcode lifecycle (env passcode overrides claimed hash; one-time setup when unset)
  hasAdminConfigured(envPasscode?: string): boolean {
    return Boolean((envPasscode && envPasscode.trim().length > 0) || this.db.adminCredential);
  }

  claimFirstRunAdminPasscode(passcode: string, envPasscode?: string): { ok: true; token: string } | { ok: false; error: string } {
    if (this.hasAdminConfigured(envPasscode)) {
      return { ok: false, error: 'Kata sandi moderator sudah diatur sebelumnya.' };
    }
    if (typeof passcode !== 'string' || passcode.trim().length < 6) {
      return { ok: false, error: 'Kata sandi moderator minimal 6 karakter.' };
    }
    const { salt, hash } = hashPasswordScrypt(passcode.trim());
    this.db.adminCredential = {
      salt,
      hash,
      createdAt: new Date().toISOString(),
    };
    this.persist();
    return { ok: true, token: this.issueAdminSession() };
  }

  loginAdmin(passcode: string, envPasscode?: string): { ok: true; token: string } | { ok: false; error: string } {
    const clean = typeof passcode === 'string' ? passcode.trim() : '';
    if (!clean) return { ok: false, error: 'Masukkan kata sandi moderator.' };

    if (envPasscode && envPasscode.trim().length > 0) {
      if (!timingSafeEqualString(clean, envPasscode.trim())) {
        return { ok: false, error: 'Kata sandi moderator tidak cocok.' };
      }
      return { ok: true, token: this.issueAdminSession() };
    }

    if (!this.db.adminCredential) {
      return { ok: false, error: 'Kata sandi moderator belum dibuat. Silakan atur terlebih dahulu.' };
    }
    if (!verifyPasswordScrypt(clean, this.db.adminCredential)) {
      return { ok: false, error: 'Kata sandi moderator tidak cocok.' };
    }
    return { ok: true, token: this.issueAdminSession() };
  }

  private issueAdminSession(): string {
    const token = crypto.randomBytes(32).toString('hex');
    this.adminSessions.set(token, {
      token,
      expiresAt: Date.now() + ADMIN_SESSION_TTL_MS,
    });
    return token;
  }

  verifyAdminToken(token: string | null | undefined): boolean {
    if (!token) return false;
    const session = this.adminSessions.get(token);
    if (!session) return false;
    if (Date.now() > session.expiresAt) {
      this.adminSessions.delete(token);
      return false;
    }
    return true;
  }

  revokeAdminToken(token: string | null | undefined): void {
    if (token) this.adminSessions.delete(token);
  }
}
