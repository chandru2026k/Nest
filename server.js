const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');
const { initDb } = require('./db');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const postRoutes = require('./routes/posts');
const notificationRoutes = require('./routes/notifications');
const messageRoutes = require('./routes/messages');
const storyRoutes = require('./routes/stories');
const connectRoutes = require('./routes/connect');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 5000;

// Pass io instance to requests
app.use((req, res, next) => {
  req.io = io;
  next();
});

// Middleware
app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Ensure uploads directory exists on server startup
const uploadsDir = path.join(__dirname, 'public', 'uploads');
if (!require('fs').existsSync(uploadsDir)) {
  require('fs').mkdirSync(uploadsDir, { recursive: true });
}

// Serve Static Frontend
app.use(express.static(path.join(__dirname, 'public')));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/posts', postRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/stories', storyRoutes);
app.use('/api/connect', connectRoutes);

// Real-time connections
let activeOnlineUsers = new Set();

io.on('connection', (socket) => {
  socket.on('join_user', (userId) => {
    if (userId) {
      socket.userId = userId;
      socket.join(`user_${userId}`);
      activeOnlineUsers.add(userId);
      io.emit('online_count', activeOnlineUsers.size);
    }
  });

  // Typing indicators for direct messaging
  socket.on('typing_start', (data) => {
    if (data && data.recipient_id) {
      io.to(`user_${data.recipient_id}`).emit('user_typing', {
        sender_id: socket.userId,
        sender_username: data.sender_username
      });
    }
  });

  socket.on('typing_stop', (data) => {
    if (data && data.recipient_id) {
      io.to(`user_${data.recipient_id}`).emit('user_stop_typing', {
        sender_id: socket.userId
      });
    }
  });

  // WebRTC 1-on-1 Video Calling Signaling
  socket.on('call_user', (data) => {
    // data: { recipient_id, caller_id, caller_name, caller_username, caller_avatar, signalData, is_video }
    if (data && data.recipient_id) {
      io.to(`user_${data.recipient_id}`).emit('incoming_call', {
        caller_id: socket.userId || data.caller_id,
        caller_name: data.caller_name,
        caller_username: data.caller_username,
        caller_avatar: data.caller_avatar,
        signalData: data.signalData,
        is_video: data.is_video !== false
      });
    }
  });

  socket.on('accept_call', (data) => {
    // data: { caller_id, signalData }
    if (data && data.caller_id) {
      io.to(`user_${data.caller_id}`).emit('call_accepted', {
        signalData: data.signalData,
        responder_id: socket.userId
      });
    }
  });

  socket.on('reject_call', (data) => {
    // data: { caller_id }
    if (data && data.caller_id) {
      io.to(`user_${data.caller_id}`).emit('call_rejected', {
        reason: data.reason || 'User declined the call.'
      });
    }
  });

  socket.on('ice_candidate', (data) => {
    // data: { target_id, candidate }
    if (data && data.target_id) {
      io.to(`user_${data.target_id}`).emit('ice_candidate', {
        candidate: data.candidate,
        sender_id: socket.userId
      });
    }
  });

  socket.on('end_call', (data) => {
    // data: { target_id }
    if (data && data.target_id) {
      io.to(`user_${data.target_id}`).emit('call_ended');
    }
  });

  socket.on('disconnect', () => {
    if (socket.userId) {
      activeOnlineUsers.delete(socket.userId);
      io.emit('online_count', activeOnlineUsers.size);
    }
  });
});

// Health check / API status
app.get('/api/status', (req, res) => {
  res.json({ status: 'ok', app: 'Nest Social Platform API', online: activeOnlineUsers.size, version: '1.2.0' });
});

// Fallback to index.html for client-side single page navigation (excluding missing static files)
app.get('{*path}', (req, res) => {
  // If the path looks like a static file (e.g. /uploads/..., .css, .js, .png, .jpg), return 404 instead of index.html
  if (/\.[a-zA-Z0-9]+$/.test(req.path) || req.path.startsWith('/uploads/')) {
    return res.status(404).send('Not found');
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Start Server
server.listen(PORT, () => {
  console.log(`🪺 Nest real-time server is running on http://localhost:${PORT}`);
});

module.exports = { app, server, io };
