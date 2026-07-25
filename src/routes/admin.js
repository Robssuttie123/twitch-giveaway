const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const { ensureAuthenticated, ensureAdmin } = require('../middleware/authMiddleware');

// GET /admin
router.get('/admin', ensureAuthenticated, ensureAdmin, async (req, res) => {
  try {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    // 1. Unique users who've used the site (logged in) in the past 7 days.
    // Naturally "prunes" itself each day as lastLoginAt ages out of the window -
    // no separate cleanup job needed.
    const recentUsers = await prisma.user.findMany({
      where: { lastLoginAt: { gte: sevenDaysAgo } },
      orderBy: { lastLoginAt: 'desc' },
      select: { twitchId: true, username: true, lastLoginAt: true, createdAt: true }
    });

    // 2. Users with a currently valid (non-expired) session, i.e. actually
    // logged in right now, sourced straight from connect-pg-simple's session table.
    const activeSessionRows = await prisma.$queryRaw`
      SELECT DISTINCT sess->'passport'->>'user' AS user_id
      FROM user_sessions
      WHERE expire > NOW()
        AND sess->'passport'->>'user' IS NOT NULL
    `;

    const activeUserIds = activeSessionRows
      .map(row => row.user_id)
      .filter(Boolean);

    const activeUsers = activeUserIds.length
      ? await prisma.user.findMany({
          where: { id: { in: activeUserIds } },
          select: { twitchId: true, username: true }
        })
      : [];

    res.render('admin', {
      recentUsers,
      activeUsers,
      recentCount: recentUsers.length,
      activeCount: activeUsers.length
    });
  } catch (err) {
    console.error('❌ Failed to load admin page:', err);
    res.status(500).send('Failed to load admin data.');
  }
});

module.exports = router;
