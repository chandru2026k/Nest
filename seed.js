const bcrypt = require('bcryptjs');
const { run, get, query } = require('./db');

async function seed() {
  console.log('🌱 Seeding database...');

  // Wait a moment for tables
  await new Promise(r => setTimeout(r, 500));

  const existingUsers = await query('SELECT count(*) as count FROM users');
  if (existingUsers[0].count > 0) {
    console.log('Database already has data. Skipping seed.');
    return;
  }

  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash('password123', salt);

  // 1. Create Users
  const users = [
    {
      username: 'sarah_bee',
      email: 'sarah@chatbees.com',
      name: 'Sarah Connor',
      bio: 'Fullstack Dev & Open-Source enthusiast 🐝 | Coffee & Code lover',
      avatar_url: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=150&auto=format&fit=crop&q=80'
    },
    {
      username: 'alex_tech',
      email: 'alex@chatbees.com',
      name: 'Alex Rivera',
      bio: 'Cloud Architect & Node.js ninja 🚀 | Building high-scale distributed systems',
      avatar_url: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150&auto=format&fit=crop&q=80'
    },
    {
      username: 'maya_design',
      email: 'maya@chatbees.com',
      name: 'Maya Patel',
      bio: 'Product Designer & CSS Artist ✨ | Crafting delightful experiences',
      avatar_url: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80'
    }
  ];

  const userIds = [];
  for (const u of users) {
    const res = await run(
      'INSERT INTO users (username, email, password, name, bio, avatar_url) VALUES (?, ?, ?, ?, ?, ?)',
      [u.username, u.email, passwordHash, u.name, u.bio, u.avatar_url]
    );
    userIds.push(res.id);
  }

  console.log(`Created ${userIds.length} users.`);

  // 2. Follow relationships
  // User 1 follows User 2 and 3
  await run('INSERT INTO followers (follower_id, following_id) VALUES (?, ?)', [userIds[0], userIds[1]]);
  await run('INSERT INTO followers (follower_id, following_id) VALUES (?, ?)', [userIds[0], userIds[2]]);
  // User 2 follows User 1
  await run('INSERT INTO followers (follower_id, following_id) VALUES (?, ?)', [userIds[1], userIds[0]]);
  // User 3 follows User 1
  await run('INSERT INTO followers (follower_id, following_id) VALUES (?, ?)', [userIds[2], userIds[0]]);

  // 3. Create Posts
  const posts = [
    {
      user_id: userIds[0],
      content: 'Excited to announce the launch of ChatBees! 🐝 A modern social network where developers and creators share their buzz. Welcome everyone to the hive!',
      image_url: 'https://images.unsplash.com/photo-1522071820081-009f0129c71c?w=800&auto=format&fit=crop&q=80'
    },
    {
      user_id: userIds[1],
      content: 'Just deployed our newest Express.js microservice architecture with SQLite persistent backend. Performance is snappy and lightning fast! ⚡️ #WebDev #NodeJS',
      image_url: ''
    },
    {
      user_id: userIds[2],
      content: 'Dark mode UI with golden amber accents looks stunning! What do you guys think of our new sleek aesthetic? Drop your feedback below! 👇',
      image_url: 'https://images.unsplash.com/photo-1507238691740-187a5b1d37b8?w=800&auto=format&fit=crop&q=80'
    }
  ];

  const postIds = [];
  for (const p of posts) {
    const res = await run(
      'INSERT INTO posts (user_id, content, image_url) VALUES (?, ?, ?)',
      [p.user_id, p.content, p.image_url]
    );
    postIds.push(res.id);
  }

  // 4. Create Comments
  await run('INSERT INTO comments (post_id, user_id, content) VALUES (?, ?, ?)', [
    postIds[0],
    userIds[1],
    'Congrats Sarah! The UI looks super clean and responsive. Amazing work! 🙌'
  ]);
  await run('INSERT INTO comments (post_id, user_id, content) VALUES (?, ?, ?)', [
    postIds[0],
    userIds[2],
    'Love the bee theme! Buzzing with excitement 🐝💛'
  ]);
  await run('INSERT INTO comments (post_id, user_id, content) VALUES (?, ?, ?)', [
    postIds[2],
    userIds[0],
    'The amber highlights and dark slate background are chef’s kiss! 🔥'
  ]);

  // 5. Create Likes
  await run('INSERT INTO likes (post_id, user_id) VALUES (?, ?)', [postIds[0], userIds[1]]);
  await run('INSERT INTO likes (post_id, user_id) VALUES (?, ?)', [postIds[0], userIds[2]]);
  await run('INSERT INTO likes (post_id, user_id) VALUES (?, ?)', [postIds[1], userIds[0]]);
  await run('INSERT INTO likes (post_id, user_id) VALUES (?, ?)', [postIds[2], userIds[0]]);
  await run('INSERT INTO likes (post_id, user_id) VALUES (?, ?)', [postIds[2], userIds[1]]);

  console.log('✅ Seed completed successfully! Demo accounts available:');
  console.log('sarah_bee / password123');
  console.log('alex_tech / password123');
  console.log('maya_design / password123');
}

if (require.main === module) {
  seed().then(() => process.exit(0)).catch(err => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = seed;
