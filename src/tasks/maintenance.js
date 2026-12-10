const cron = require('node-cron');
const prisma = require('../db');
const { stopChatListenerForStreamer, unlockGiveaway, invalidateStreamerCache } = require('../chatBot');
const { getIO } = require('../socket');
const { encrypt } = require('../utils/crypto');
const { encryptToken, isEncrypted, PREFIX, encryptionAvailable } = require('../utils/tokenCrypto');

// Tunable from the Render environment without a code change.
const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const GIVEAWAY_MAX_AGE_HOURS = num(process.env.GIVEAWAY_MAX_AGE_HOURS, 24);
const STALE_USER_DAYS = num(process.env.STALE_USER_DAYS, 14);
const DRY_RUN = process.env.CLEANUP_DRY_RUN === 'true'; // log what would happen, change nothing

const tag = '🧹 [maintenance]';
const hoursAgo = h => new Date(Date.now() - h * 60 * 60 * 1000);

// 1. Giveaways that were already ended (restarted / replaced) and are over a day old.
async function purgeEndedGiveaways() {
  const old = await prisma.giveaway.findMany({
    where: { isActive: false, createdAt: { lt: hoursAgo(24) } },
    select: { id: true }
  });
  if (old.length === 0) return 0;
  if (DRY_RUN) {
    console.log(`${tag} DRY RUN: would delete ${old.length} ended giveaway(s).`);
    return old.length;
  }
  const ids = old.map(g => g.id);
  await prisma.$transaction([
    prisma.kickedUser.deleteMany({ where: { giveawayId: { in: ids } } }),
    prisma.entry.deleteMany({ where: { giveawayId: { in: ids } } }),
    prisma.giveaway.deleteMany({ where: { id: { in: ids } } })
  ]);
  console.log(`${tag} Deleted ${ids.length} ended giveaway(s).`);
  return ids.length;
}

// 2. Accounts that haven't logged in for STALE_USER_DAYS: delete the account,
//    its stored tokens, giveaways, entries and kicked users.
async function deleteStaleUsers() {
  const cutoff = new Date(Date.now() - STALE_USER_DAYS * 24 * 60 * 60 * 1000);

  // Never delete anyone who currently has a valid session, or the admin.
  let sessionUserIds = new Set();
  try {
    const rows = await prisma.$queryRaw`
      SELECT DISTINCT sess->'passport'->>'user' AS user_id
      FROM user_sessions
      WHERE expire > NOW() AND sess->'passport'->>'user' IS NOT NULL`;
    sessionUserIds = new Set(rows.map(r => r.user_id));
  } catch (err) {
    // Without the session list we can't be sure who is logged in, so do nothing.
    console.error(`${tag} Could not read sessions; skipping user cleanup:`, err.message || err);
    return 0;
  }

  const adminId = process.env.ADMIN_TWITCH_ID ? String(process.env.ADMIN_TWITCH_ID) : null;
  const candidates = (await prisma.user.findMany({
    where: { lastLoginAt: { lt: cutoff } },
    select: { id: true, twitchId: true, username: true }
  })).filter(u => !sessionUserIds.has(u.id) && String(u.twitchId) !== adminId);

  if (candidates.length === 0) return 0;
  if (DRY_RUN) {
    console.log(`${tag} DRY RUN: would delete ${candidates.length} user(s) inactive for over ${STALE_USER_DAYS} days.`);
    return candidates.length;
  }

  let deleted = 0;
  for (const user of candidates) {
    try {
      stopChatListenerForStreamer(user.username);
      unlockGiveaway(user.id);
      await prisma.$transaction([
        prisma.kickedUser.deleteMany({ where: { giveaway: { userId: user.id } } }),
        prisma.entry.deleteMany({ where: { giveaway: { userId: user.id } } }),
        prisma.giveaway.deleteMany({ where: { userId: user.id } }),
        prisma.user.delete({ where: { id: user.id } })
      ]);
      deleted++;
    } catch (err) {
      console.error(`${tag} Failed to delete an inactive user:`, err.message || err);
    }
  }
  console.log(`${tag} Deleted ${deleted} user(s) inactive for over ${STALE_USER_DAYS} days.`);
  return deleted;
}

// 3. Giveaways still open after GIVEAWAY_MAX_AGE_HOURS: clear their entries and
//    start them fresh (same command, still active) so a streamer who is live keeps
//    a working giveaway but entries never sit around for longer than the limit.
async function resetExpiredActiveGiveaways() {
  const expired = await prisma.giveaway.findMany({
    where: { isActive: true, createdAt: { lt: hoursAgo(GIVEAWAY_MAX_AGE_HOURS) } },
    select: { id: true, userId: true, user: { select: { twitchId: true } } }
  });
  if (expired.length === 0) return 0;
  if (DRY_RUN) {
    console.log(`${tag} DRY RUN: would clear ${expired.length} giveaway(s) older than ${GIVEAWAY_MAX_AGE_HOURS}h.`);
    return expired.length;
  }

  let cleared = 0;
  for (const g of expired) {
    try {
      await prisma.$transaction([
        prisma.kickedUser.deleteMany({ where: { giveawayId: g.id } }),
        prisma.entry.deleteMany({ where: { giveawayId: g.id } }),
        prisma.giveaway.update({ where: { id: g.id }, data: { createdAt: new Date() } })
      ]);
      unlockGiveaway(g.userId);
      invalidateStreamerCache(g.user.twitchId);
      cleared++;
      try {
        // Tell any open overlay to redraw (it refetches the now-empty list).
        getIO().to(encrypt(g.user.twitchId)).emit('giveawayReset');
      } catch (_) { /* socket not ready; overlay refreshes itself on reconnect */ }
    } catch (err) {
      console.error(`${tag} Failed to clear a giveaway:`, err.message || err);
    }
  }
  console.log(`${tag} Cleared ${cleared} giveaway(s) older than ${GIVEAWAY_MAX_AGE_HOURS}h.`);
  return cleared;
}

// 4. One-off style migration: encrypt any token still stored as plain text.
//    Safe to run repeatedly; rows that are already encrypted are skipped.
async function encryptLegacyTokens() {
  if (!encryptionAvailable()) return 0;
  const rows = await prisma.user.findMany({
    where: { OR: [{ NOT: { accessToken: { startsWith: PREFIX } } }, { NOT: { refreshToken: { startsWith: PREFIX } } }] },
    select: { id: true, accessToken: true, refreshToken: true, lastLoginAt: true }
  });
  if (rows.length === 0) return 0;
  if (DRY_RUN) {
    console.log(`${tag} DRY RUN: would encrypt tokens for ${rows.length} user(s).`);
    return rows.length;
  }
  let done = 0;
  for (const row of rows) {
    try {
      await prisma.user.update({
        where: { id: row.id },
        data: {
          accessToken: isEncrypted(row.accessToken) ? row.accessToken : encryptToken(row.accessToken),
          refreshToken: isEncrypted(row.refreshToken) ? row.refreshToken : encryptToken(row.refreshToken),
          lastLoginAt: row.lastLoginAt // encrypting a token is not a login
        }
      });
      done++;
    } catch (err) {
      console.error(`${tag} Failed to encrypt a token:`, err.message || err);
    }
  }
  console.log(`${tag} Encrypted stored tokens for ${done} user(s).`);
  return done;
}

let running = false;
async function runMaintenance() {
  if (running) return;
  running = true;
  console.log(`${tag} Starting${DRY_RUN ? ' (DRY RUN)' : ''}.`);
  const steps = [
    ['ended giveaways', purgeEndedGiveaways],
    ['inactive users', deleteStaleUsers],
    ['expired giveaways', resetExpiredActiveGiveaways],
    ['token encryption', encryptLegacyTokens]
  ];
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (err) {
      console.error(`${tag} Step "${name}" failed:`, err.message || err);
    }
  }
  console.log(`${tag} Finished.`);
  running = false;
}

function startMaintenance() {
  // Every day at 03:30 UTC, plus once shortly after each start-up as a catch-up
  // (so a restart at the wrong moment can never skip a day).
  cron.schedule('30 3 * * *', runMaintenance, { timezone: 'UTC' });
  setTimeout(runMaintenance, 60 * 1000).unref();
  console.log(`${tag} Scheduled daily at 03:30 UTC (giveaways ${GIVEAWAY_MAX_AGE_HOURS}h, inactive users ${STALE_USER_DAYS}d${DRY_RUN ? ', DRY RUN' : ''}).`);
}

module.exports = {
  startMaintenance,
  runMaintenance,
  purgeEndedGiveaways,
  deleteStaleUsers,
  resetExpiredActiveGiveaways,
  encryptLegacyTokens
};
