const express = require('express');
const { query, get, run } = require('../db');
const { authenticateToken } = require('../middleware/auth');

const router = express.Router();

// Get list of conversations for current user (recent chats)
router.get('/conversations', authenticateToken, async (req, res) => {
  try {
    const currentUserId = req.user.id;

    // Subquery to get distinct other users and the latest message with each
    const conversations = await query(`
      SELECT 
        u.id AS other_user_id,
        u.name,
        u.username,
        u.avatar_url,
        m.id AS last_message_id,
        m.content AS last_message,
        m.created_at AS last_message_time,
        m.sender_id AS last_sender_id,
        (
          SELECT COUNT(*) 
          FROM messages 
          WHERE sender_id = u.id AND recipient_id = ? AND is_read = 0
        ) AS unread_count
      FROM users u
      JOIN (
        SELECT 
          CASE WHEN sender_id = ? THEN recipient_id ELSE sender_id END AS partner_id,
          MAX(id) AS max_msg_id
        FROM messages
        WHERE sender_id = ? OR recipient_id = ?
        GROUP BY partner_id
      ) latest ON u.id = latest.partner_id
      JOIN messages m ON m.id = latest.max_msg_id
      ORDER BY m.created_at DESC
    `, [currentUserId, currentUserId, currentUserId, currentUserId]);

    res.json({
      conversations: conversations.map(c => ({
        ...c,
        unread_count: Number(c.unread_count || 0)
      }))
    });
  } catch (error) {
    console.error('Fetch conversations error:', error);
    res.status(500).json({ error: 'Failed to fetch conversations.' });
  }
});

// Get total unread messages count for current user
router.get('/unread-count', authenticateToken, async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const result = await get(
      'SELECT COUNT(*) as count FROM messages WHERE recipient_id = ? AND is_read = 0',
      [currentUserId]
    );
    res.json({ unread_count: result ? Number(result.count || 0) : 0 });
  } catch (error) {
    res.status(500).json({ error: 'Failed to count unread messages.' });
  }
});

// Get message history with a specific user (by username)
router.get('/chat/:username', authenticateToken, async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const targetUsername = req.params.username.toLowerCase();

    const targetUser = await get(
      'SELECT id, username, name, avatar_url, bio FROM users WHERE username = ?',
      [targetUsername]
    );

    if (!targetUser) {
      return res.status(404).json({ error: 'User not found.' });
    }

    // Mark incoming messages from this user as read
    await run(
      'UPDATE messages SET is_read = 1 WHERE sender_id = ? AND recipient_id = ? AND is_read = 0',
      [targetUser.id, currentUserId]
    );

    // Fetch conversation messages
    const messages = await query(`
      SELECT m.id, m.sender_id, m.recipient_id, m.content, m.is_read, m.created_at,
             s.username AS sender_username, s.name AS sender_name, s.avatar_url AS sender_avatar
      FROM messages m
      JOIN users s ON m.sender_id = s.id
      WHERE (m.sender_id = ? AND m.recipient_id = ?)
         OR (m.sender_id = ? AND m.recipient_id = ?)
      ORDER BY m.created_at ASC
      LIMIT 100
    `, [currentUserId, targetUser.id, targetUser.id, currentUserId]);

    res.json({
      targetUser,
      messages
    });
  } catch (error) {
    console.error('Fetch chat error:', error);
    res.status(500).json({ error: 'Failed to fetch messages.' });
  }
});

// Send a direct message to a user (by username)
router.post('/send', authenticateToken, async (req, res) => {
  try {
    const currentUserId = req.user.id;
    const { username, content } = req.body;

    if (!username || !content || !content.trim()) {
      return res.status(400).json({ error: 'Recipient username and message content are required.' });
    }

    const cleanContent = content.trim();
    if (cleanContent.length > 2000) {
      return res.status(400).json({ error: 'Message cannot exceed 2000 characters.' });
    }

    const targetUser = await get(
      'SELECT id, username, name, avatar_url, allow_dms_from FROM users WHERE username = ?',
      [username.toLowerCase().trim()]
    );

    if (!targetUser) {
      return res.status(404).json({ error: 'Recipient user not found.' });
    }

    if (targetUser.id === currentUserId) {
      return res.status(400).json({ error: 'You cannot send a message to yourself.' });
    }

    // Check DM Privacy Settings
    if (targetUser.allow_dms_from === 'nobody') {
      return res.status(403).json({ error: `@${targetUser.username} has disabled direct messages in their privacy settings.` });
    } else if (targetUser.allow_dms_from === 'following') {
      const isFollowedByTarget = await get(
        'SELECT 1 FROM followers WHERE follower_id = ? AND following_id = ?',
        [targetUser.id, currentUserId]
      );
      if (!isFollowedByTarget) {
        return res.status(403).json({ error: `@${targetUser.username} only accepts messages from people they follow.` });
      }
    }

    const currentUser = await get(
      'SELECT id, username, name, avatar_url FROM users WHERE id = ?',
      [currentUserId]
    );

    // Insert message into DB
    const result = await run(
      'INSERT INTO messages (sender_id, recipient_id, content) VALUES (?, ?, ?)',
      [currentUserId, targetUser.id, cleanContent]
    );

    const messageData = {
      id: result.id,
      sender_id: currentUserId,
      recipient_id: targetUser.id,
      content: cleanContent,
      is_read: 0,
      created_at: new Date().toISOString(),
      sender_username: currentUser.username,
      sender_name: currentUser.name,
      sender_avatar: currentUser.avatar_url,
      recipient_username: targetUser.username
    };

    // Emit Socket.IO real-time direct message event to both recipient and sender
    if (req.io) {
      // Direct message to recipient
      req.io.to(`user_${targetUser.id}`).emit('new_direct_message', messageData);
      // Also broadcast on personal notification channel
      req.io.to(`user_${targetUser.id}`).emit(`notification_${targetUser.id}`, {
        type: 'message',
        sender_username: currentUser.username,
        sender_name: currentUser.name,
        message: cleanContent
      });
    }

    res.status(201).json({
      message: 'Message sent successfully.',
      data: messageData
    });
  } catch (error) {
    console.error('Send message error:', error);
    res.status(500).json({ error: 'Failed to send message.' });
  }
});

module.exports = router;
