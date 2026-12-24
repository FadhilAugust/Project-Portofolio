import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CommentsStore } from './commentsStore.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'augusta-comments-test-'));
}

test('CommentsStore persists comments, strips emails publicly, and moderates with HMAC tokens', () => {
  const dir = makeTempDir();
  try {
    const store = new CommentsStore(dir, 'test-signing-secret');
    const initialPublic = store.getPublicComments();
    assert.equal(initialPublic.length, 0);

    const pending = store.addPendingComment({
      fullName: 'Alya Putri',
      email: 'alya.putri@gmail.com',
      project: 'VELL LOOKBOOK',
      message: 'Transisi 3D-nya keren sekali! <script>alert(1)</script>',
      pageUrl: 'https://fadhilaugust.github.io/Project-Portofolio/',
    });
    assert.equal(pending.status, 'pending');
    assert.ok(!pending.message.includes('<script>'));

    // Still hidden from public before approval
    assert.equal(store.getPublicComments().length, 0);

    // Persistent per-comment token verification
    const { approveToken, rejectToken } = store.createModerationTokens(pending.id);
    assert.equal(store.verifyModerationToken(pending.id, 'approve', approveToken), true);
    assert.equal(store.verifyModerationToken(pending.id, 'approve', rejectToken), false);
    assert.equal(store.verifyModerationToken(pending.id, 'approve', 'tampered'), false);

    // Simulate full server restart with a brand new random signing secret (no MODERATOR_SECRET env)
    const afterRestart = new CommentsStore(dir);
    assert.equal(afterRestart.verifyModerationToken(pending.id, 'approve', approveToken), true);
    assert.equal(afterRestart.verifyModerationToken(pending.id, 'reject', rejectToken), true);
    assert.equal(afterRestart.verifyModerationToken(pending.id, 'approve', rejectToken), false);

    // Approve after restart -> persists to disk and appears publicly WITHOUT email or token hashes
    const approved = afterRestart.moderateComment(pending.id, 'approve');
    assert.equal(approved?.status, 'approved');

    // Reload from disk in another fresh store instance to prove real persistence
    const reloaded = new CommentsStore(dir);
    const pub = reloaded.getPublicComments();
    assert.equal(pub.length, 1);
    assert.equal(pub[0].name, 'Alya Putri');
    assert.equal('email' in pub[0], false);
    assert.equal('approveTokenHash' in pub[0], false);

    // Admin list must also omit internal token hashes
    const adminList = reloaded.getAllCommentsForAdmin();
    assert.equal(adminList.length, 1);
    assert.equal('approveTokenHash' in adminList[0], false);
    assert.equal('rejectTokenHash' in adminList[0], false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CommentsStore enforces OTP verification, rate limiting, and scrypt admin claim/login', () => {
  const dir = makeTempDir();
  try {
    const store = new CommentsStore(dir, 'test-signing-secret');

    // Rate limit allows 3 hits, blocks 4th
    assert.equal(store.checkAndRecordRateLimit('ip:1', 1000).allowed, true);
    assert.equal(store.checkAndRecordRateLimit('ip:1', 2000).allowed, true);
    assert.equal(store.checkAndRecordRateLimit('ip:1', 3000).allowed, true);
    assert.equal(store.checkAndRecordRateLimit('ip:1', 4000).allowed, false);

    // OTP challenge flow
    const { challengeId, otp } = store.createOtpChallenge({
      fullName: 'Raka Mahendra',
      email: 'raka@gmail.com',
      project: 'VASARI SHELF',
      message: 'Suka dengan interaksi kaset VHS dan detail audionya.',
      pageUrl: 'https://fadhilaugust.github.io/Project-Portofolio/',
    });
    const badAttempt = store.verifyOtpChallenge(challengeId, '000000');
    assert.equal(badAttempt.ok, false);
    const goodAttempt = store.verifyOtpChallenge(challengeId, otp);
    assert.equal(goodAttempt.ok, true);
    // Replay fails once consumed
    assert.equal(store.verifyOtpChallenge(challengeId, otp).ok, false);

    // Admin first-run claim & login
    assert.equal(store.hasAdminConfigured(), false);
    const claim = store.claimFirstRunAdminPasscode('rahasia123');
    assert.equal(claim.ok, true);
    if (claim.ok) {
      assert.equal(store.verifyAdminToken(claim.token), true);
      store.revokeAdminToken(claim.token);
      assert.equal(store.verifyAdminToken(claim.token), false);
    }
    // Second claim must be rejected
    assert.equal(store.claimFirstRunAdminPasscode('lainnya123').ok, false);
    // Login with wrong vs right password
    assert.equal(store.loginAdmin('salah123').ok, false);
    assert.equal(store.loginAdmin('rahasia123').ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
