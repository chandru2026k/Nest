const express = require('express');
const multer = require('multer');
const path = require('path');
const { query, get, run } = require('../db');
const { authenticateToken, optionalToken } = require('../middleware/auth');

const router = express.Router();

// Multer storage for image uploads
const uploadsDirectory = path.join(__dirname, '..', 'public', 'uploads');
if (!require('fs').existsSync(uploadsDirectory)) {
  require('fs').mkdirSync(uploadsDirectory, { recursive: true });
}

const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadsDirectory);
  },
  filename: function (req, file, cb) {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, 'spot-' + uniqueSuffix + ext);
  }
});

const upload = multer({
  storage: storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: function (req, file, cb) {
    const filetypes = /jpeg|jpg|png|gif|webp|mp4|mov/;
    const extname = filetypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = filetypes.test(file.mimetype);
    if (extname || mimetype) {
      return cb(null, true);
    }
    cb(new Error('Only image and video media files are supported!'));
  }
});

// Upload media endpoint
router.post('/upload', authenticateToken, upload.single('media'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No media file provided.' });
    }
    const mediaUrl = `/uploads/${req.file.filename}`;
    res.json({ url: mediaUrl });
  } catch (err) {
    console.error('Upload error:', err);
    res.status(500).json({ error: 'Media upload failed.' });
  }
});

// Get Feed (Public / Feed with filter: 'all', 'following', 'media', 'bookmarks')
router.get('/', optionalToken, async (req, res) => {
  try {
    const currentUserId = req.user ? req.user.id : 0;
    const filter = req.query.filter || 'all';

    let sql = `
      SELECT p.id, p.user_id, p.content, p.image_url, p.created_at,
             u.username, u.name, u.avatar_url, u.is_private,
             (SELECT COUNT(*) FROM likes WHERE post_id = p.id) AS likes_count,
             (SELECT COUNT(*) FROM comments WHERE post_id = p.id) AS comments_count,
             (SELECT COUNT(*) FROM reposts WHERE post_id = p.id) AS reposts_count,
             EXISTS(SELECT 1 FROM likes WHERE post_id = p.id AND user_id = ?) AS user_liked,
             EXISTS(SELECT 1 FROM reposts WHERE post_id = p.id AND user_id = ?) AS user_reposted,
             EXISTS(SELECT 1 FROM bookmarks WHERE post_id = p.id AND user_id = ?) AS user_bookmarked,
             EXISTS(SELECT 1 FROM followers WHERE follower_id = ? AND following_id = p.user_id) AS is_following
      FROM posts p
      JOIN users u ON p.user_id = u.id
    `;

    const params = [currentUserId, currentUserId, currentUserId, currentUserId];

    if (filter === 'following' && currentUserId > 0) {
      sql += ` WHERE (p.user_id IN (SELECT following_id FROM followers WHERE follower_id = ?) OR p.user_id = ?) `;
      params.push(currentUserId, currentUserId);
    } else if (filter === 'media') {
      sql += ` WHERE (p.image_url != '' AND p.image_url IS NOT NULL) AND (u.is_private = 0 OR p.user_id = ? OR p.user_id IN (SELECT following_id FROM followers WHERE follower_id = ?)) `;
      params.push(currentUserId, currentUserId);
    } else if (filter === 'bookmarks' && currentUserId > 0) {
      sql += ` WHERE p.id IN (SELECT post_id FROM bookmarks WHERE user_id = ?) `;
      params.push(currentUserId);
    } else {
      // 'all' feed: Show public posts OR posts from users the current user follows OR current user's own posts
      sql += ` WHERE (u.is_private = 0 OR p.user_id = ? OR p.user_id IN (SELECT following_id FROM followers WHERE follower_id = ?)) `;
      params.push(currentUserId, currentUserId);
    }

    sql += ` ORDER BY p.created_at DESC LIMIT 50`;

    const posts = await query(sql, params);

    res.json({
      posts: posts.map(p => ({
        ...p,
        likes_count: Number(p.likes_count || 0),
        comments_count: Number(p.comments_count || 0),
        reposts_count: Number(p.reposts_count || 0),
        user_liked: Boolean(p.user_liked),
        user_reposted: Boolean(p.user_reposted),
        user_bookmarked: Boolean(p.user_bookmarked),
        is_following: Boolean(p.is_following),
        is_owner: currentUserId === p.user_id
      }))
    });
  } catch (error) {
    console.error('Fetch feed error:', error);
    res.status(500).json({ error: 'Failed to fetch posts feed.' });
  }
});

// Create Post
router.post('/', authenticateToken, async (req, res) => {
  try {
    const { content, image_url } = req.body;
    const userId = req.user.id;

    if ((!content || !content.trim()) && !image_url) {
      return res.status(400).json({ error: 'Spot cannot be completely empty.' });
    }

    const result = await run(
      'INSERT INTO posts (user_id, content, image_url) VALUES (?, ?, ?)',
      [userId, content ? content.trim() : '', image_url || '']
    );

    const createdPost = await get(
      `SELECT p.id, p.user_id, p.content, p.image_url, p.created_at,
              u.username, u.name, u.avatar_url,
              0 AS likes_count,
              0 AS comments_count,
              0 AS reposts_count,
              0 AS user_liked,
              0 AS user_reposted,
              0 AS user_bookmarked,
              0 AS is_following
       FROM posts p
       JOIN users u ON p.user_id = u.id
       WHERE p.id = ?`,
      [result.id]
    );

    const formattedPost = {
      ...createdPost,
      likes_count: 0,
      comments_count: 0,
      reposts_count: 0,
      user_liked: false,
      user_reposted: false,
      user_bookmarked: false,
      is_following: false
    };

    // Broadcast new post in real-time
    if (req.io) {
      req.io.emit('new_post', {
        post: { ...formattedPost, is_owner: false }
      });
    }

    res.status(201).json({
      message: 'Post created successfully',
      post: { ...formattedPost, is_owner: true }
    });
  } catch (error) {
    console.error('Create post error:', error);
    res.status(500).json({ error: 'Failed to create post.' });
  }
});

// Delete Post
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const postId = req.params.id;
    const post = await get('SELECT * FROM posts WHERE id = ?', [postId]);

    if (!post) {
      return res.status(404).json({ error: 'Post not found.' });
    }

    if (post.user_id !== req.user.id) {
      return res.status(403).json({ error: 'You are not authorized to delete this post.' });
    }

    await run('DELETE FROM posts WHERE id = ?', [postId]);

    // Broadcast post deletion in real-time
    if (req.io) {
      req.io.emit('delete_post', { postId: Number(postId) });
    }

    res.json({ message: 'Post deleted successfully.' });
  } catch (error) {
    console.error('Delete post error:', error);
    res.status(500).json({ error: 'Failed to delete post.' });
  }
});

// Like / Unlike Post Toggle
router.post('/:id/like', authenticateToken, async (req, res) => {
  try {
    const postId = req.params.id;
    const userId = req.user.id;

    const post = await get('SELECT id, user_id FROM posts WHERE id = ?', [postId]);
    if (!post) {
      return res.status(404).json({ error: 'Post not found.' });
    }

    const existingLike = await get('SELECT id FROM likes WHERE post_id = ? AND user_id = ?', [postId, userId]);

    let liked = false;
    if (existingLike) {
      await run('DELETE FROM likes WHERE post_id = ? AND user_id = ?', [postId, userId]);
      liked = false;
    } else {
      await run('INSERT INTO likes (post_id, user_id) VALUES (?, ?)', [postId, userId]);
      liked = true;
    }

    const countRes = await get('SELECT COUNT(*) AS count FROM likes WHERE post_id = ?', [postId]);
    const likesCount = countRes && countRes.count ? Number(countRes.count) : 0;

    // Send real-time notification to post author if liked
    if (liked && post.user_id !== userId) {
      try {
        await run(
          'INSERT INTO notifications (recipient_id, sender_id, type, post_id) VALUES (?, ?, ?, ?)',
          [post.user_id, userId, 'like', postId]
        );
        if (req.io) {
          req.io.emit(`notification_${post.user_id}`, {
            type: 'like',
            postId: Number(postId)
          });
        }
      } catch (notifErr) {
        console.warn('Like notification non-fatal error:', notifErr.message);
      }
    }

    // Broadcast real-time like update
    if (req.io) {
      req.io.emit('update_likes', {
        postId: Number(postId),
        likes_count: likesCount,
        userId: userId,
        liked: liked
      });
    }

    res.json({
      liked,
      likes_count: likesCount
    });
  } catch (error) {
    console.error('Like toggle error:', error);
    res.status(500).json({ error: 'Failed to like/unlike post.' });
  }
});

// Repost / Unrepost Toggle (X Retweet style)
router.post('/:id/repost', authenticateToken, async (req, res) => {
  try {
    const postId = req.params.id;
    const userId = req.user.id;

    const post = await get('SELECT * FROM posts WHERE id = ?', [postId]);
    if (!post) {
      return res.status(404).json({ error: 'Post not found.' });
    }

    const existingRepost = await get('SELECT id FROM reposts WHERE post_id = ? AND user_id = ?', [postId, userId]);

    let reposted = false;
    if (existingRepost) {
      await run('DELETE FROM reposts WHERE post_id = ? AND user_id = ?', [postId, userId]);
      reposted = false;
    } else {
      await run('INSERT INTO reposts (post_id, user_id) VALUES (?, ?)', [postId, userId]);
      reposted = true;

      if (post.user_id !== userId) {
        await run(
          'INSERT INTO notifications (recipient_id, sender_id, type, post_id) VALUES (?, ?, ?, ?)',
          [post.user_id, userId, 'repost', postId]
        );
        if (req.io) {
          req.io.emit(`notification_${post.user_id}`, {
            type: 'repost',
            postId: Number(postId)
          });
        }
      }
    }

    const repostCountRes = await get('SELECT COUNT(*) AS count FROM reposts WHERE post_id = ?', [postId]);
    const repostsCount = repostCountRes && repostCountRes.count ? Number(repostCountRes.count) : 0;

    if (req.io) {
      req.io.emit('update_reposts', {
        postId: Number(postId),
        reposts_count: repostsCount,
        userId: userId,
        reposted: reposted
      });
    }

    res.json({
      reposted,
      reposts_count: repostsCount,
      message: reposted ? 'Reposted to your profile!' : 'Removed repost'
    });
  } catch (error) {
    console.error('Repost error:', error);
    res.status(500).json({ error: 'Failed to repost.' });
  }
});

// Bookmark / Unbookmark Post Toggle
router.post('/:id/bookmark', authenticateToken, async (req, res) => {
  try {
    const postId = req.params.id;
    const userId = req.user.id;

    const post = await get('SELECT id FROM posts WHERE id = ?', [postId]);
    if (!post) {
      return res.status(404).json({ error: 'Post not found.' });
    }

    const existingBookmark = await get('SELECT id FROM bookmarks WHERE post_id = ? AND user_id = ?', [postId, userId]);

    let bookmarked = false;
    if (existingBookmark) {
      await run('DELETE FROM bookmarks WHERE post_id = ? AND user_id = ?', [postId, userId]);
      bookmarked = false;
    } else {
      await run('INSERT INTO bookmarks (post_id, user_id) VALUES (?, ?)', [postId, userId]);
      bookmarked = true;
    }

    res.json({
      bookmarked,
      message: bookmarked ? 'Saved to bookmarks' : 'Removed from bookmarks'
    });
  } catch (error) {
    console.error('Bookmark toggle error:', error);
    res.status(500).json({ error: 'Failed to bookmark post.' });
  }
});

// Get Comments for a post
router.get('/:id/comments', async (req, res) => {
  try {
    const postId = req.params.id;
    const comments = await query(
      `SELECT c.id, c.post_id, c.content, c.created_at,
              u.id as user_id, u.username, u.name, u.avatar_url
       FROM comments c
       JOIN users u ON c.user_id = u.id
       WHERE c.post_id = ?
       ORDER BY c.created_at ASC`,
      [postId]
    );

    res.json({ comments });
  } catch (error) {
    console.error('Fetch comments error:', error);
    res.status(500).json({ error: 'Failed to fetch comments.' });
  }
});

// Add Comment
router.post('/:id/comments', authenticateToken, async (req, res) => {
  try {
    const postId = req.params.id;
    const { content } = req.body;
    const userId = req.user.id;

    if (!content || !content.trim()) {
      return res.status(400).json({ error: 'Comment content cannot be empty.' });
    }

    const post = await get('SELECT id, user_id FROM posts WHERE id = ?', [postId]);
    if (!post) {
      return res.status(404).json({ error: 'Post not found.' });
    }

    const result = await run(
      'INSERT INTO comments (post_id, user_id, content) VALUES (?, ?, ?)',
      [postId, userId, content.trim()]
    );

    const comment = await get(
      `SELECT c.id, c.post_id, c.content, c.created_at,
              u.id as user_id, u.username, u.name, u.avatar_url
       FROM comments c
       JOIN users u ON c.user_id = u.id
       WHERE c.id = ?`,
      [result.id]
    );

    const commentCountRes = await get('SELECT COUNT(*) AS count FROM comments WHERE post_id = ?', [postId]);
    const commentsCount = commentCountRes && commentCountRes.count ? Number(commentCountRes.count) : 0;

    // Send real-time notification to post author if commented by someone else
    if (post.user_id !== userId) {
      try {
        await run(
          'INSERT INTO notifications (recipient_id, sender_id, type, post_id) VALUES (?, ?, ?, ?)',
          [post.user_id, userId, 'comment', postId]
        );
        if (req.io) {
          req.io.emit(`notification_${post.user_id}`, {
            type: 'comment',
            postId: Number(postId)
          });
        }
      } catch (notifErr) {
        console.warn('Comment notification non-fatal error:', notifErr.message);
      }
    }

    // Broadcast new comment in real-time
    if (req.io) {
      req.io.emit('new_comment', {
        postId: Number(postId),
        comment,
        comments_count: commentsCount
      });
    }

    res.status(201).json({
      message: 'Comment added',
      comment,
      comments_count: commentsCount
    });
  } catch (error) {
    console.error('Add comment error:', error);
    res.status(500).json({ error: 'Failed to add comment.' });
  }
});

// Delete Comment
router.delete('/:id/comments/:commentId', authenticateToken, async (req, res) => {
  try {
    const { commentId, id: postId } = req.params;
    const comment = await get('SELECT * FROM comments WHERE id = ? AND post_id = ?', [commentId, postId]);

    if (!comment) {
      return res.status(404).json({ error: 'Comment not found.' });
    }

    if (comment.user_id !== req.user.id) {
      return res.status(403).json({ error: 'You are not authorized to delete this comment.' });
    }

    await run('DELETE FROM comments WHERE id = ?', [commentId]);
    const commentCountRes = await get('SELECT COUNT(*) AS count FROM comments WHERE post_id = ?', [postId]);
    const commentsCount = commentCountRes && commentCountRes.count ? Number(commentCountRes.count) : 0;

    res.json({ message: 'Comment deleted.', comments_count: commentsCount });
  } catch (error) {
    console.error('Delete comment error:', error);
    res.status(500).json({ error: 'Failed to delete comment.' });
  }
});

module.exports = router;
