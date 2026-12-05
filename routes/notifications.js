const express = require('express');
const { query, get, run } = require('../db');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

// Get current user's notifications
router.get('/', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const notifications = await query(
      `SELECT n.id, n.type, n.post_id, n.is_read, n.created_at,
              u.username, u.name, u.avatar_url,
              p.content as post_content
       FROM notifications n
       JOIN users u ON n.sender_id = u.id
       LEFT JOIN posts p ON n.post_id = p.id
       WHERE n.recipient_id = ?
       ORDER BY n.created_at DESC
       LIMIT 40`,
      [userId]
    );

    const unreadCount = await get(
      'SELECT COUNT(*) as count FROM notifications WHERE recipient_id = ? AND is_read = 0',
      [userId]
    );

    res.json({
      notifications,
      unread_count: unreadCount ? Number(unreadCount.count || 0) : 0
    });
  } catch (error) {
    console.error('Fetch notifications error:', error);
    res.status(500).json({ error: 'Failed to fetch notifications.' });
  }
});

// Mark all notifications as read
router.post('/mark-read', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    await run('UPDATE notifications SET is_read = 1 WHERE recipient_id = ?', [userId]);
    res.json({ message: 'Notifications marked as read.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to mark notifications.' });
  }
});

module.exports = router;
