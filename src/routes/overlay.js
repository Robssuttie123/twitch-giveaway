const express = require('express');
const router = express.Router();
const prisma = require('../db');
const { decrypt } = require('../utils/crypto');
const OverlayStyle = require('../../public/js/overlayStyle.js');

// The streamer's saved look. A database hiccup must never stop the overlay from loading,
// so any failure quietly falls back to the standard look.
async function loadStyle(twitchId) {
  try {
    const user = await prisma.user.findUnique({ where: { twitchId }, select: { overlayStyle: true } });
    return OverlayStyle.sanitize(user && user.overlayStyle);
  } catch (err) {
    console.error('❌ Could not load overlay style:', err.message || err);
    return OverlayStyle.sanitize(null);
  }
}

function styleForView(style) {
  const vars = OverlayStyle.toVars(style);
  return {
    style,
    cssText: Object.keys(vars).map(k => `${k}:${vars[k]}`).join(';'),
    attrs: OverlayStyle.toAttrs(style),
    fontUrl: OverlayStyle.fontUrl(style)
  };
}

// Overlay page render
router.get('/overlay/:encryptedId', async (req, res) => {
  const { encryptedId } = req.params;
  try {
    const twitchId = decrypt(encryptedId);

    if (!twitchId || typeof twitchId !== 'string') {
      throw new Error('Decryption returned invalid ID');
    }

    res.render('overlay', {
      twitchId: encryptedId, // still encrypted for socket room
      preview: req.query.preview === '1', // the dashboard's preview frame: sample data, no live connection
      still: req.query.preview === '1' && req.query.still === '1', // the dashboard's static picture: no animation, no page flipping
      ...styleForView(await loadStyle(twitchId))
    });
  } catch (err) {
    console.error(`❌ Failed to decrypt overlay ID (${encryptedId}):`, err.message);
    res.status(400).send("Invalid overlay URL.");
  }
});

// Overlay entries API
router.get('/api/overlay/:encryptedId/entries', async (req, res) => {
  try {
    const encryptedId = req.params.encryptedId;
    if (!encryptedId || encryptedId.length < 8) throw new Error('Too short');

    const twitchId = decrypt(encryptedId);

    const style = await loadStyle(twitchId);
    const activeGiveaway = await prisma.giveaway.findFirst({
      where: {
        user: {
          twitchId
        },
        isActive: true
      },
      include: {
        entries: true
      }
    });

    if (!activeGiveaway) {
      return res.json({ entries: [], command: null, style });
    }

    res.json({
      entries: activeGiveaway.entries.map(e => e.username),
      command: activeGiveaway.command,
      style
    });
  } catch (err) {
    if (process.env.NODE_ENV !== 'production') {
      console.warn("❌ Failed to decrypt overlay API request:", req.params.encryptedId, '->', err.message);
    }
    res.status(400).json({ entries: [], command: null });
  }
});

module.exports = router;
