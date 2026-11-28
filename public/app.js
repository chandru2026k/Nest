// State Management
const state = {
  token: localStorage.getItem('zest_token') || null,
  currentUser: JSON.parse(localStorage.getItem('zest_user')) || null,
  theme: localStorage.getItem('zest_theme') || 'dark',
  activeFilter: 'all', // 'all' | 'following' | 'media' | 'bookmarks'
  currentView: 'feed', // 'feed' | 'profile' | 'explore' | 'messages'
  viewingProfileUsername: null,
  activeChatUsername: null,
  allPosts: [],
  incomingRealtimePosts: [],
  selectedMediaUrl: null,
  socket: null,
  // WebRTC Video Calling state
  call: {
    peerConnection: null,
    localStream: null,
    remoteStream: null,
    partner: null, // { id, name, username, avatar_url }
    isCaller: false,
    timer: null,
    durationSec: 0,
    isMicMuted: false,
    isCamOff: false,
    pendingCandidates: []
  }
};

// API Base URL
const API_BASE = '/api';
const GOOGLE_CLIENT_ID = '679576777730-r3om9cbrloncgneitb0effo2b3695t2t.apps.googleusercontent.com';

// Helper Fetch wrapper with auth header
async function api(endpoint, options = {}) {
  const headers = {
    ...(options.headers || {})
  };

  // If not FormData, default to application/json
  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  if (state.token) {
    headers['Authorization'] = `Bearer ${state.token}`;
  }

  const response = await fetch(`${API_BASE}${endpoint}`, {
    ...options,
    headers
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || 'Something went wrong');
  }
  return data;
}

// App Logic
const app = {
  async init() {
    this.initTheme();
    this.initRealtimeSocket();
    this.updateAuthUI();
    await this.verifyAuth();
    await this.loadSuggestions();
    this.fetchUnreadNotificationsCount();
    this.fetchUnreadMessagesCount();
    this.renderStories();
    this.showFeed('all');
    this.initGoogleAuth();
  },

  // Socket.IO Real-time Engine
  initRealtimeSocket() {
    try {
      if (typeof io !== 'undefined') {
        state.socket = io();

        state.socket.on('connect', () => {
          if (state.currentUser && state.currentUser.id) {
            state.socket.emit('join_user', state.currentUser.id);
          }
        });

        // Online count updates
        state.socket.on('online_count', (count) => {
          const counterEl = document.getElementById('liveOnlineCount');
          if (counterEl) {
            counterEl.innerText = `${count} Live`;
          }
        });

        // Real-time new post received
        state.socket.on('new_post', (data) => {
          if (!data || !data.post) return;
          if (state.currentUser && state.currentUser.id === data.post.user_id) return; // already added locally

          state.incomingRealtimePosts.unshift(data.post);
          const pill = document.getElementById('newPostsPill');
          const pillCount = document.getElementById('newPostsPillCount');
          if (pill && pillCount && state.currentView === 'feed') {
            pillCount.innerText = `${state.incomingRealtimePosts.length} new spot${state.incomingRealtimePosts.length > 1 ? 's' : ''}`;
            pill.style.display = 'block';
          }
        });

        // Real-time post deleted
        state.socket.on('delete_post', (data) => {
          const postEl = document.getElementById(`post-${data.postId}`);
          if (postEl) {
            postEl.style.transition = 'opacity 0.3s, transform 0.3s';
            postEl.style.opacity = '0';
            postEl.style.transform = 'scale(0.95)';
            setTimeout(() => postEl.remove(), 300);
          }
        });

        // Real-time like counter sync
        state.socket.on('update_likes', (data) => {
          const likesCountEl = document.getElementById(`likes-count-${data.postId}`);
          if (likesCountEl) {
            likesCountEl.innerText = data.likes_count;
          }
        });

        // Real-time repost counter sync
        state.socket.on('update_reposts', (data) => {
          const repostsCountEl = document.getElementById(`reposts-count-${data.postId}`);
          if (repostsCountEl) {
            repostsCountEl.innerText = data.reposts_count;
          }
        });

        // Real-time personal notification received
        if (state.currentUser && state.currentUser.id) {
          state.socket.on(`notification_${state.currentUser.id}`, (data) => {
            this.fetchUnreadNotificationsCount();
            if (data.type === 'like') {
              this.toast('Someone liked your spot! ❤️');
            } else if (data.type === 'comment') {
              this.toast('Someone replied to your spot! 💬');
            } else if (data.type === 'repost') {
              this.toast('Someone reposted your spot! 🔁');
            } else if (data.type === 'follow') {
              this.toast('You have a new follower! 👤');
            } else if (data.type === 'message') {
              this.fetchUnreadMessagesCount();
              this.toast(`💬 New message from @${data.sender_username}: ${data.message.substring(0, 30)}...`);
            }
          });
        }

        // Real-time direct message event
        state.socket.on('new_direct_message', (msg) => {
          this.fetchUnreadMessagesCount();
          // If we have an active chat open with the sender
          if (state.currentView === 'messages' && state.activeChatUsername === msg.sender_username) {
            this.appendChatMessage(msg, false);
            // Mark as read in backend
            api(`/messages/chat/${msg.sender_username}`).catch(() => {});
          } else {
            // Update conversation list if in messages view
            if (state.currentView === 'messages') {
              this.loadConversationsList();
            }
          }
        });

        // Typing events
        state.socket.on('user_typing', (data) => {
          if (state.currentView === 'messages' && state.activeChatUsername === data.sender_username) {
            const indicator = document.getElementById('chatTypingIndicator');
            if (indicator) {
              indicator.innerText = `@${data.sender_username} is typing...`;
              indicator.style.display = 'block';
            }
          }
        });

        state.socket.on('user_stop_typing', () => {
          const indicator = document.getElementById('chatTypingIndicator');
          if (indicator) indicator.style.display = 'none';
        });

        // WebRTC Real-Time Video Call Signaling Listeners
        state.socket.on('incoming_call', (data) => {
          this.handleIncomingCall(data);
        });

        state.socket.on('call_accepted', async (data) => {
          await this.handleCallAccepted(data);
        });

        state.socket.on('call_rejected', (data) => {
          this.handleCallRejected(data);
        });

        state.socket.on('ice_candidate', async (data) => {
          await this.handleRemoteIceCandidate(data);
        });

        state.socket.on('call_ended', () => {
          this.cleanupCall('Call ended by the other person.');
        });
        // Real-time comments sync
        state.socket.on('update_comments', (data) => {
          const commentsCountEl = document.getElementById(`comments-count-${data.postId}`);
          if (commentsCountEl) {
            commentsCountEl.innerText = data.comments_count;
          }

          // If comments section is open, append real-time comment
          const list = document.getElementById(`comments-list-${data.postId}`);
          if (list && list.style.display !== 'none' && (!state.currentUser || state.currentUser.id !== data.comment.user_id)) {
            const avatar = data.comment.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${data.comment.username}`;
            const commentHTML = `
              <div class="comment-item" id="comment-${data.comment.id}" style="animation: modalEnter 0.2s ease;">
                <img src="${avatar}" class="comment-avatar" onclick="app.showProfile('${data.comment.username}')">
                <div class="comment-body">
                  <div class="comment-header">
                    <span class="comment-author" onclick="app.showProfile('${data.comment.username}')">${app.escapeHTML(data.comment.name)} <span style="font-size:0.75rem; color:var(--text-muted); font-weight:normal;">@${app.escapeHTML(data.comment.username)}</span></span>
                  </div>
                  <div class="comment-text">${app.escapeHTML(data.comment.content)}</div>
                </div>
              </div>
            `;
            list.insertAdjacentHTML('beforeend', commentHTML);
          }
        });
      }
    } catch (e) {
      console.warn('Real-time connection unavailable:', e);
    }
  },

  loadNewRealtimePosts() {
    const pill = document.getElementById('newPostsPill');
    if (pill) pill.style.display = 'none';

    const stream = document.getElementById('postsStream');
    const emptyState = stream.querySelector('.empty-state');
    if (emptyState) stream.innerHTML = '';

    while (state.incomingRealtimePosts.length > 0) {
      const p = state.incomingRealtimePosts.pop();
      stream.insertAdjacentHTML('afterbegin', this.renderPostCard(p));
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  },

  // Google Sign In Integration
  initGoogleAuth() {
    const checkGoogleInterval = setInterval(() => {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        clearInterval(checkGoogleInterval);
        try {
          window.google.accounts.id.initialize({
            client_id: GOOGLE_CLIENT_ID,
            callback: (response) => this.handleGoogleCredentialResponse(response)
          });

          this.renderGoogleButton();
        } catch (e) {
          console.error('Google Auth init error:', e);
        }
      }
    }, 200);
  },

  renderGoogleButton() {
    const btnContainer = document.getElementById('googleSignInBtn');
    if (!btnContainer || !window.google || !window.google.accounts) return;

    btnContainer.innerHTML = '';
    window.google.accounts.id.renderButton(btnContainer, {
      theme: state.theme === 'dark' ? 'filled_black' : 'outline',
      size: 'large',
      type: 'standard',
      shape: 'pill',
      text: 'continue_with',
      width: 320
    });
  },

  async handleGoogleCredentialResponse(response) {
    if (!response || !response.credential) return;

    try {
      const data = await api('/auth/google', {
        method: 'POST',
        body: JSON.stringify({ credential: response.credential })
      });

      state.token = data.token;
      state.currentUser = data.user;
      localStorage.setItem('zest_token', data.token);
      localStorage.setItem('zest_user', JSON.stringify(data.user));

      if (data.user.theme) {
        this.applyTheme(data.user.theme);
      }

      if (state.socket) {
        state.socket.emit('join_user', data.user.id);
      }

      this.closeAuthModal();
      this.updateAuthUI();
      this.renderStories();
      this.toast(`Signed in as ${data.user.name}! 🍋`);
      this.showFeed('all');
      this.loadSuggestions();
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  // Theme Management
  initTheme() {
    const savedTheme = localStorage.getItem('zest_theme') || (state.currentUser && state.currentUser.theme) || 'dark';
    this.applyTheme(savedTheme);
  },

  applyTheme(theme) {
    state.theme = theme;
    localStorage.setItem('zest_theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
    const themeIcon = document.getElementById('themeIcon');
    if (themeIcon) {
      if (theme === 'light') {
        themeIcon.className = 'fa-solid fa-moon';
      } else {
        themeIcon.className = 'fa-solid fa-sun';
      }
    }
    this.renderGoogleButton();
  },

  async toggleTheme() {
    const nextTheme = state.theme === 'dark' ? 'light' : 'dark';
    this.applyTheme(nextTheme);

    if (state.token && state.currentUser) {
      state.currentUser.theme = nextTheme;
      localStorage.setItem('zest_user', JSON.stringify(state.currentUser));
      try {
        await api('/users/me/theme', {
          method: 'PUT',
          body: JSON.stringify({ theme: nextTheme })
        });
      } catch (e) {
        console.error('Failed to sync theme preference:', e);
      }
    }
  },

  async verifyAuth() {
    if (!state.token) return;
    try {
      const { user } = await api('/auth/me');
      state.currentUser = user;
      localStorage.setItem('zest_user', JSON.stringify(user));
      if (user.theme && user.theme !== state.theme) {
        this.applyTheme(user.theme);
      }
      this.updateAuthUI();
    } catch (e) {
      this.logout();
    }
  },

  updateAuthUI() {
    const navActions = document.getElementById('navActions');
    const authOnlyElements = document.querySelectorAll('.auth-only');
    const feedTabs = document.getElementById('feedTabsContainer');

    if (state.currentUser && state.token) {
      authOnlyElements.forEach(el => el.style.display = '');
      if (feedTabs) feedTabs.style.display = 'flex';

      const avatar = state.currentUser.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${state.currentUser.username}`;
      const composerAvatar = document.getElementById('currentComposerAvatar');
      if (composerAvatar) composerAvatar.src = avatar;

      navActions.innerHTML = `
        <button class="btn btn-secondary" onclick="app.showMyProfile()">
          <img src="${avatar}" class="avatar" style="width:24px; height:24px; margin-right:4px;">
          <span>${state.currentUser.name.split(' ')[0]}</span>
        </button>
        <button class="btn btn-secondary" title="Logout" onclick="app.logout()">
          <i class="fa-solid fa-arrow-right-from-bracket"></i>
        </button>
      `;

      // Sidebar user card
      const sidebarCard = document.getElementById('sidebarUserCard');
      if (sidebarCard) {
        sidebarCard.innerHTML = `
          <img src="${avatar}" class="avatar" style="width:38px; height:38px;">
          <div style="overflow:hidden;">
            <div style="font-weight:700; font-size:0.9rem; white-space:nowrap; text-overflow:ellipsis; overflow:hidden;">${state.currentUser.name}</div>
            <div style="font-size:0.75rem; color:var(--text-muted)">@${state.currentUser.username}</div>
          </div>
        `;
        sidebarCard.onclick = () => app.showMyProfile();
      }
    } else {
      authOnlyElements.forEach(el => el.style.display = 'none');
      if (feedTabs) feedTabs.style.display = 'none';

      navActions.innerHTML = `
        <button class="btn btn-secondary" onclick="app.openAuthModal('login')">Sign In</button>
        <button class="btn btn-primary" onclick="app.openAuthModal('register')">Sign Up</button>
      `;
    }
  },

  // Stories Bar (Instagram Style) with Live Stories
  async renderStories() {
    const container = document.getElementById('storiesContainer');
    if (!container) return;

    const myAvatar = state.currentUser
      ? (state.currentUser.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${state.currentUser.username}`)
      : 'https://api.dicebear.com/7.x/bottts/svg?seed=guest';

    let storyGroups = [];
    try {
      const data = await api('/stories');
      storyGroups = data.storyGroups || [];
    } catch (e) {}

    const myGroup = storyGroups.find(g => g.is_self);
    const otherGroups = storyGroups.filter(g => !g.is_self);

    container.innerHTML = `
      <!-- Add Spot / My Spot -->
      <div class="story-item" onclick="app.handleClickMyStory()">
        <div class="story-avatar-wrap ${myGroup ? 'has-story' : 'create-story'}" style="position:relative;">
          <img src="${myAvatar}" class="story-avatar">
          ${myGroup ? `
            <div onclick="event.stopPropagation(); app.openCreateStoryModal();" title="Add another spot" style="position:absolute; bottom:0; right:0; background:var(--primary); color:#fff; width:20px; height:20px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:12px; border:2px solid #000; cursor:pointer;">
              <i class="fa-solid fa-plus"></i>
            </div>
          ` : `
            <div style="position:absolute; bottom:0; right:0; background:var(--primary); color:#fff; width:20px; height:20px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:12px; border:2px solid #000;">
              <i class="fa-solid fa-plus"></i>
            </div>
          `}
        </div>
        <span class="story-username">${myGroup ? 'Your Spot' : 'Add Spot'}</span>
      </div>

      <!-- Other creators spots -->
      ${otherGroups.map((g) => {
        const uAvatar = g.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${g.username}`;
        const realIdx = storyGroups.findIndex(grp => grp.user_id === g.user_id);
        return `
          <div class="story-item" onclick="app.openStoryViewer(${realIdx})">
            <div class="story-avatar-wrap has-story">
              <img src="${uAvatar}" class="story-avatar">
            </div>
            <span class="story-username">@${this.escapeHTML(g.username)}</span>
          </div>
        `;
      }).join('')}
    `;

    // Save for viewer navigation
    state.activeStoryGroups = storyGroups;
  },

  handleClickMyStory() {
    if (!state.token) return this.openAuthModal('login');
    const myGroup = (state.activeStoryGroups || []).find(g => g.is_self);
    if (myGroup && myGroup.stories && myGroup.stories.length > 0) {
      // Find index of myGroup in activeStoryGroups
      const groupIdx = (state.activeStoryGroups || []).findIndex(g => g.is_self);
      this.openStoryViewer(groupIdx >= 0 ? groupIdx : 0);
    } else {
      this.openCreateStoryModal();
    }
  },

  openCreateStoryModal() {
    if (!state.token) return this.openAuthModal('login');
    const modal = document.getElementById('createStoryModal');
    if (!modal) return;
    
    modal.style.display = 'flex';
    document.getElementById('storyMediaUrl').value = '';
    document.getElementById('storyCaption').value = '';
    const imgPreview = document.getElementById('storyMediaImgPreview');
    if (imgPreview) {
      imgPreview.src = '';
      imgPreview.style.display = 'none';
    }
    const placeholder = document.getElementById('storyUploadPlaceholder');
    if (placeholder) placeholder.style.display = 'block';
    const fileInput = document.getElementById('storyFileInput');
    if (fileInput) fileInput.value = '';
  },

  closeCreateStoryModal() {
    const modal = document.getElementById('createStoryModal');
    if (modal) modal.style.display = 'none';
    const fileInput = document.getElementById('storyFileInput');
    if (fileInput) fileInput.value = '';
  },

  async handleStoryFileUpload(e) {
    const file = e.target.files[0];
    if (!file) return;

    if (!state.token) {
      return this.openAuthModal('login');
    }

    const formData = new FormData();
    formData.append('media', file);

    try {
      this.toast('Uploading spot media...');
      const data = await api('/posts/upload', {
        method: 'POST',
        body: formData
      });

      if (!data || !data.url) {
        throw new Error(data && data.error ? data.error : 'Failed to obtain upload URL');
      }

      this.updateStoryMediaUrlPreview(data.url);
      this.toast('Spot media ready! Click "Share to Spot" to publish 📸');
    } catch (err) {
      console.error('Spot upload error:', err);
      this.toast(err.message || 'Failed to upload media', true);
    }
  },

  updateStoryMediaUrlPreview(url) {
    const input = document.getElementById('storyMediaUrl');
    const img = document.getElementById('storyMediaImgPreview');
    const placeholder = document.getElementById('storyUploadPlaceholder');
    if (input) input.value = url;

    if (url && url.trim()) {
      if (img) {
        img.src = url.trim();
        img.style.display = 'block';
      }
      if (placeholder) placeholder.style.display = 'none';
    } else {
      if (img) img.style.display = 'none';
      if (placeholder) placeholder.style.display = 'block';
    }
  },

  async handlePublishStory(e) {
    e.preventDefault();
    const media_url = document.getElementById('storyMediaUrl').value.trim();
    const caption = document.getElementById('storyCaption').value.trim();

    if (!media_url) {
      return this.toast('Please select or upload media for your spot', true);
    }

    try {
      const res = await api('/stories', {
        method: 'POST',
        body: JSON.stringify({ media_url, caption })
      });

      this.closeCreateStoryModal();
      this.toast('Spot posted! Viewable for 24 hours ✨');
      await this.renderStories();
    } catch (err) {
      console.error('Publish spot error:', err);
      this.toast(err.message || 'Failed to publish spot', true);
    }
  },

  // Fullscreen Story Viewer (Instagram-style timer + tap to next)
  openStoryViewer(groupIndex = 0) {
    const groups = state.activeStoryGroups || [];
    if (!groups || groups.length === 0 || !groups[groupIndex]) {
      return this.openCreateStoryModal();
    }

    state.currentStoryGroupIndex = groupIndex;
    state.currentStoryIndex = 0;

    const modal = document.getElementById('storyViewerModal');
    if (modal) {
      modal.style.display = 'flex';
      modal.style.opacity = '1';
      modal.style.visibility = 'visible';
    }

    this.displayCurrentStory();
  },

  closeStoryViewer() {
    if (state.storyTimer) {
      clearInterval(state.storyTimer);
      state.storyTimer = null;
    }
    const modal = document.getElementById('storyViewerModal');
    if (modal) {
      modal.style.display = 'none';
      modal.style.opacity = '';
      modal.style.visibility = '';
    }
  },

  displayCurrentStory() {
    if (state.storyTimer) clearInterval(state.storyTimer);

    const groups = state.activeStoryGroups || [];
    const group = groups[state.currentStoryGroupIndex];
    if (!group) return this.closeStoryViewer();

    const story = group.stories[state.currentStoryIndex];
    if (!story) return this.nextStoryGroup();

    // Setup Header
    const avatar = group.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${group.username}`;
    document.getElementById('storyViewerAvatar').src = avatar;
    document.getElementById('storyViewerName').innerText = group.name || group.username;
    document.getElementById('storyViewerTime').innerText = new Date(story.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    // Show delete button if own story
    const deleteBtn = document.getElementById('storyDeleteBtn');
    if (deleteBtn) deleteBtn.style.display = group.is_self ? 'flex' : 'none';

    // Media and caption
    const imgEl = document.getElementById('storyViewerImg');
    if (imgEl) {
      imgEl.src = story.media_url;
      imgEl.style.display = 'block';
    }

    const captionEl = document.getElementById('storyViewerCaption');
    if (captionEl) {
      if (story.caption && story.caption.trim()) {
        captionEl.innerText = story.caption;
        captionEl.style.display = 'block';
      } else {
        captionEl.style.display = 'none';
      }
    }

    // Progress bars
    const progressContainer = document.getElementById('storyProgressBarContainer');
    progressContainer.innerHTML = group.stories.map((s, idx) => {
      let fillWidth = '0%';
      if (idx < state.currentStoryIndex) fillWidth = '100%';
      return `
        <div class="story-progress-bar">
          <div class="story-progress-fill" id="story-progress-${idx}" style="width: ${fillWidth};"></div>
        </div>
      `;
    }).join('');

    // Animate current progress bar over 5 seconds
    let progress = 0;
    const fillEl = document.getElementById(`story-progress-${state.currentStoryIndex}`);
    state.storyTimer = setInterval(() => {
      progress += 2;
      if (fillEl) fillEl.style.width = `${progress}%`;

      if (progress >= 100) {
        clearInterval(state.storyTimer);
        this.nextStory();
      }
    }, 100);
  },

  nextStory() {
    const groups = state.activeStoryGroups || [];
    const group = groups[state.currentStoryGroupIndex];
    if (!group) return this.closeStoryViewer();

    if (state.currentStoryIndex < group.stories.length - 1) {
      state.currentStoryIndex++;
      this.displayCurrentStory();
    } else {
      this.nextStoryGroup();
    }
  },

  prevStory() {
    if (state.currentStoryIndex > 0) {
      state.currentStoryIndex--;
      this.displayCurrentStory();
    } else if (state.currentStoryGroupIndex > 0) {
      state.currentStoryGroupIndex--;
      const prevGroup = state.activeStoryGroups[state.currentStoryGroupIndex];
      state.currentStoryIndex = prevGroup.stories.length - 1;
      this.displayCurrentStory();
    }
  },

  nextStoryGroup() {
    const groups = state.activeStoryGroups || [];
    if (state.currentStoryGroupIndex < groups.length - 1) {
      state.currentStoryGroupIndex++;
      state.currentStoryIndex = 0;
      this.displayCurrentStory();
    } else {
      this.closeStoryViewer();
    }
  },

  async deleteCurrentStory() {
    const groups = state.activeStoryGroups || [];
    const group = groups[state.currentStoryGroupIndex];
    if (!group) return;
    const story = group.stories[state.currentStoryIndex];
    if (!story) return;

    if (!confirm('Delete this spot?')) return;

    try {
      await api(`/stories/${story.id}`, { method: 'DELETE' });
      this.toast('Spot deleted');
      this.closeStoryViewer();
      await this.renderStories();
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  // GIF and Stickers System
  toggleGifPicker(targetType = 'composer', targetRecipient = null) {
    state.gifPickerTarget = { type: targetType, recipient: targetRecipient };
    const modal = document.getElementById('gifPickerModal');
    if (modal) {
      modal.style.display = 'flex';
      this.loadGifs('trending');
    }
  },

  closeGifPicker() {
    const modal = document.getElementById('gifPickerModal');
    if (modal) modal.style.display = 'none';
  },

  async searchGifs(query) {
    if (!query || !query.trim()) {
      return this.loadGifs('trending');
    }
    this.loadGifs(query.trim());
  },

  filterGifs(category) {
    document.querySelectorAll('.gif-tag-btn').forEach(btn => btn.classList.remove('active'));
    event.target.classList.add('active');
    this.loadGifs(category);
  },

  loadGifs(category = 'trending') {
    const grid = document.getElementById('gifGridContainer');
    if (!grid) return;

    // Curated high-performance animated GIF / Sticker library
    const gifLibrary = {
      trending: [
        'https://media.giphy.com/media/ICOgUNjpvO0PC/giphy.gif', // Cat pop
        'https://media.giphy.com/media/3o7TKSjRrfIPjeiVyM/giphy.gif', // Party
        'https://media.giphy.com/media/26AHONQ79FdWZhAI0/giphy.gif', // Sparkle heart
        'https://media.giphy.com/media/l0HlBO7eyXzSZkJri/giphy.gif', // Cheers
        'https://media.giphy.com/media/artj92V8o75VPL7AeQ/giphy.gif', // Cute high five
        'https://media.giphy.com/media/xT0xezQGU5xCDJuCPe/giphy.gif'  // Wow
      ],
      reactions: [
        'https://media.giphy.com/media/3o7abKhOpu0NwenH3O/giphy.gif', // Mind blown
        'https://media.giphy.com/media/l3q2K5jinAlChoCLS/giphy.gif', // Blink
        'https://media.giphy.com/media/111ebonMs90YLu/giphy.gif', // Thumbs up
        'https://media.giphy.com/media/d31w24psGYeekCZy/giphy.gif', // Applause
        'https://media.giphy.com/media/5GoVLqeAOo6PK/giphy.gif', // Happy dance
        'https://media.giphy.com/media/l41YkxvU8c7J7Bba0/giphy.gif' // Smile
      ],
      vibe: [
        'https://media.giphy.com/media/3oEjI6SIIHBdRxXI40/giphy.gif', // Neon aura
        'https://media.giphy.com/media/xUPGcqeQjKzeWRxX8s/giphy.gif', // Chill lo-fi
        'https://media.giphy.com/media/26BRv0ThflsHCqDrG/giphy.gif', // Sunset vibes
        'https://media.giphy.com/media/3o7aD2saalBwwftBIY/giphy.gif', // Aesthetic glow
        'https://media.giphy.com/media/l0MYt5jPR6QX5pnqM/giphy.gif', // City rain
        'https://media.giphy.com/media/3o6Zt6ML6Jkl5NZ44g/giphy.gif'  // Wave
      ],
      nature: [
        'https://media.giphy.com/media/26AHG5KGFxSkUWw1i/giphy.gif', // Nature leaves
        'https://media.giphy.com/media/l0MYEqEzwMWFCg8rm/giphy.gif', // Green forest
        'https://media.giphy.com/media/xT9IgzoKnwFNmISR8I/giphy.gif', // Sunbeam
        'https://media.giphy.com/media/3o7TKtnuHOHHUjR38Y/giphy.gif', // Waterfall
        'https://media.giphy.com/media/26BRrE4UM0PjNLdCA/giphy.gif', // Ocean waves
        'https://media.giphy.com/media/3oEjI8vagntG7EDSp2/giphy.gif'  // Blossom
      ],
      love: [
        'https://media.giphy.com/media/26FLdmIp6wJr91JAI/giphy.gif', // Heart pulse
        'https://media.giphy.com/media/l0K450c5gGphJ9mZG/giphy.gif', // Big hug
        'https://media.giphy.com/media/3o7TKoWXm3okO1kgHC/giphy.gif', // Sending love
        'https://media.giphy.com/media/l2JJDrBCgQ2P5YgVO/giphy.gif', // Cute bear
        'https://media.giphy.com/media/xT0xeJpnrWC4XWblEk/giphy.gif', // Sweet kiss
        'https://media.giphy.com/media/3o7bu3XilJ5BOiSGic/giphy.gif'  // Sparkling heart
      ]
    };

    const items = gifLibrary[category] || gifLibrary.trending;

    grid.innerHTML = items.map(url => `
      <div class="gif-grid-item" onclick="app.selectGif('${url}')">
        <img src="${url}" loading="lazy" alt="GIF">
      </div>
    `).join('');
  },

  selectGif(gifUrl) {
    this.closeGifPicker();
    const target = state.gifPickerTarget || { type: 'composer' };

    if (target.type === 'composer') {
      state.selectedMediaUrl = gifUrl;
      const previewContainer = document.getElementById('composerPreviewContainer');
      const previewImg = document.getElementById('composerPreviewImg');
      if (previewContainer && previewImg) {
        previewImg.src = gifUrl;
        previewContainer.style.display = 'inline-block';
      }
      this.toast('GIF attached to post! ✨');
    } else if (target.type === 'chat') {
      // Send directly as chat message
      const chatInput = document.getElementById('chatMessageInput');
      if (chatInput && target.recipient) {
        chatInput.value = gifUrl;
        const form = chatInput.closest('form');
        if (form) form.dispatchEvent(new Event('submit', { cancelable: true }));
      }
    }
  },

  openAuthModal(tab = 'login') {
    document.getElementById('authModal').classList.add('active');
    this.switchAuthTab(tab);
    this.renderGoogleButton();
  },

  closeAuthModal() {
    document.getElementById('authModal').classList.remove('active');
  },

  switchAuthTab(tab) {
    const isLogin = tab === 'login';
    document.getElementById('loginTabBtn').classList.toggle('active', isLogin);
    document.getElementById('registerTabBtn').classList.toggle('active', !isLogin);
    document.getElementById('loginForm').style.display = isLogin ? 'block' : 'none';
    document.getElementById('registerForm').style.display = isLogin ? 'none' : 'block';
  },

  async handleLogin(e) {
    e.preventDefault();
    const login = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value;

    try {
      const data = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ login, password })
      });

      state.token = data.token;
      state.currentUser = data.user;
      localStorage.setItem('zest_token', data.token);
      localStorage.setItem('zest_user', JSON.stringify(data.user));

      if (data.user.theme) {
        this.applyTheme(data.user.theme);
      }

      if (state.socket) {
        state.socket.emit('join_user', data.user.id);
      }

      this.closeAuthModal();
      this.updateAuthUI();
      this.toast(`Welcome back, ${data.user.name}! 🍋`);
      this.showFeed('all');
      this.loadSuggestions();
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  usernameTimer: null,

  async checkUsernameAvailability(val) {
    const msgEl = document.getElementById('usernameCheckMsg');
    if (!msgEl) return;

    const username = val.trim().toLowerCase();
    if (!username) {
      msgEl.innerText = '';
      return;
    }

    if (username.length < 3) {
      msgEl.innerHTML = `<span style="color:var(--text-dim);">Min 3 chars</span>`;
      return;
    }

    clearTimeout(this.usernameTimer);
    this.usernameTimer = setTimeout(async () => {
      try {
        const res = await api(`/auth/check-username/${encodeURIComponent(username)}`);
        if (res.available) {
          msgEl.innerHTML = `<span style="color:var(--success); font-weight:700;"><i class="fa-solid fa-check"></i> Available</span>`;
        } else {
          msgEl.innerHTML = `<span style="color:var(--danger); font-weight:700;"><i class="fa-solid fa-xmark"></i> Already taken</span>`;
        }
      } catch (e) {
        msgEl.innerText = '';
      }
    }, 250);
  },

  async handleRegister(e) {
    e.preventDefault();
    const name = document.getElementById('regName').value.trim();
    const username = document.getElementById('regUsername').value.trim();
    const email = document.getElementById('regEmail').value.trim();
    const password = document.getElementById('regPassword').value;
    const bio = document.getElementById('regBio').value.trim();

    try {
      const data = await api('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ name, username, email, password, bio })
      });

      state.token = data.token;
      state.currentUser = data.user;
      localStorage.setItem('zest_token', data.token);
      localStorage.setItem('zest_user', JSON.stringify(data.user));

      this.closeAuthModal();
      this.updateAuthUI();
      this.toast('Account created! Welcome to Nest 🪺');
      this.showFeed('all');
      this.loadSuggestions();
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  logout() {
    state.token = null;
    state.currentUser = null;
    localStorage.removeItem('zest_token');
    localStorage.removeItem('zest_user');
    this.updateAuthUI();
    this.toast('Logged out successfully');
    this.showFeed('all');
    this.loadSuggestions();
  },

  // View navigation
  showFeed(filter = 'all') {
    state.currentView = 'feed';
    state.activeFilter = filter;
    state.activeChatUsername = null;

    document.getElementById('postsStream').style.display = 'block';
    document.getElementById('profileView').style.display = 'none';
    document.getElementById('exploreView').style.display = 'none';
    const notifView = document.getElementById('notificationsView');
    if (notifView) notifView.style.display = 'none';
    const msgView = document.getElementById('messagesView');
    if (msgView) msgView.style.display = 'none';
    const connView = document.getElementById('connectView');
    if (connView) connView.style.display = 'none';

    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.mobile-nav-btn').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.tab-btn').forEach(el => el.classList.remove('active'));

    document.getElementById('mobMenuHome')?.classList.add('active');

    if (filter === 'following') {
      document.getElementById('menuFollowing')?.classList.add('active');
      document.getElementById('tabFollowing')?.classList.add('active');
    } else if (filter === 'media') {
      document.getElementById('menuMedia')?.classList.add('active');
    } else if (filter === 'bookmarks') {
      document.getElementById('menuBookmarks')?.classList.add('active');
    } else {
      document.getElementById('menuHome')?.classList.add('active');
      document.getElementById('tabAll')?.classList.add('active');
    }

    this.loadPosts(filter);
  },

  async loadPosts(filter = 'all') {
    const stream = document.getElementById('postsStream');
    stream.innerHTML = '<div class="loading-spinner"><i class="fa-solid fa-spinner fa-spin"></i> Loading spots...</div>';

    try {
      const data = await api(`/posts?filter=${filter}`);
      state.allPosts = data.posts;
      this.renderPosts(data.posts, stream, filter);
    } catch (err) {
      stream.innerHTML = `<div class="empty-state"><i class="fa-solid fa-circle-exclamation"></i><p>${err.message}</p></div>`;
    }
  },

  renderPosts(posts, container, filter = 'all') {
    if (!posts || posts.length === 0) {
      let icon = 'fa-bullseye';
      let title = 'No posts yet';
      let desc = 'Be the first to share an update or photo!';

      if (filter === 'following') {
        icon = 'fa-user-group';
        title = 'No posts from people you follow';
        desc = 'Discover other creators and follow them to see their content here.';
      } else if (filter === 'bookmarks') {
        icon = 'fa-bookmark';
        title = 'Save spots for later';
        desc = 'Tap the bookmark icon on any post to save it here for quick access.';
      } else if (filter === 'media') {
        icon = 'fa-photo-film';
        title = 'No visual media yet';
        desc = 'Upload exciting photos or videos to showcase on Nest.';
      }

      container.innerHTML = `
        <div class="empty-state">
          <i class="fa-solid ${icon}"></i>
          <h3>${title}</h3>
          <p>${desc}</p>
          ${!state.token ? '<button class="btn btn-primary" onclick="app.openAuthModal(\'register\')">Join Nest & Share</button>' : ''}
        </div>
      `;
      return;
    }

    container.innerHTML = posts.map(post => this.renderPostCard(post)).join('');
  },

  renderPostCard(post) {
    const avatar = post.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${post.username}`;
    const formattedDate = new Date(post.created_at).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });

    const isLiked = post.user_liked;
    const isReposted = post.user_reposted;
    const isBookmarked = post.user_bookmarked;
    const isOwner = state.currentUser && state.currentUser.id === post.user_id;

    return `
      <article class="post-card" id="post-${post.id}">
        <div class="post-header">
          <div class="author-info" onclick="app.showProfile('${post.username}')">
            <img src="${avatar}" alt="${post.name}" class="avatar">
            <div class="author-names">
              <span class="author-name">${this.escapeHTML(post.name)}</span>
              <span class="author-username">@${this.escapeHTML(post.username)}</span>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:0.6rem;">
            ${!isOwner ? `
              <button class="btn-follow-small ${post.is_following ? 'following' : ''}" onclick="event.stopPropagation(); app.quickToggleFollow('${post.username}', this)" title="Follow/Unfollow @${this.escapeHTML(post.username)}">
                ${post.is_following ? 'Following' : 'Follow'}
              </button>
            ` : ''}
            <span class="post-date">${formattedDate}</span>
          </div>
        </div>

        ${post.content ? `<div class="post-content">${this.escapeHTML(post.content)}</div>` : ''}

        ${post.image_url ? `
          <div class="post-image-container" onclick="app.openImageFull('${this.escapeHTML(post.image_url)}')">
            <img src="${this.escapeHTML(post.image_url)}" class="post-image" alt="Post attachment" loading="lazy">
          </div>
        ` : ''}

        <div class="post-actions">
          <div class="action-btn-group">
            <button class="action-btn ${isLiked ? 'liked' : ''}" onclick="app.toggleLike(${post.id})" title="Like">
              <i class="${isLiked ? 'fa-solid' : 'fa-regular'} fa-heart"></i>
              <span id="likes-count-${post.id}">${post.likes_count}</span>
            </button>
            <button class="action-btn ${isReposted ? 'reposted' : ''}" onclick="app.toggleRepost(${post.id})" title="Repost">
              <i class="fa-solid fa-repeat"></i>
              <span id="reposts-count-${post.id}">${post.reposts_count || 0}</span>
            </button>
            <button class="action-btn" onclick="app.toggleComments(${post.id})" title="Reply">
              <i class="fa-regular fa-comment"></i>
              <span id="comments-count-${post.id}">${post.comments_count}</span>
            </button>
            <button class="action-btn ${isBookmarked ? 'bookmarked' : ''}" onclick="app.toggleBookmark(${post.id})" title="Bookmark">
              <i class="${isBookmarked ? 'fa-solid' : 'fa-regular'} fa-bookmark"></i>
            </button>
            <button class="action-btn" onclick="app.sharePost(${post.id}, '${post.username}')" title="Share">
              <i class="fa-solid fa-arrow-up-from-bracket"></i>
            </button>
          </div>

          ${isOwner ? `
            <button class="action-btn post-delete-btn" title="Delete Spot" onclick="app.deletePost(${post.id})">
              <i class="fa-regular fa-trash-can"></i>
            </button>
          ` : ''}
        </div>

        <!-- Comments Container -->
        <div class="comments-section" id="comments-${post.id}" style="display: none;">
          <div class="comment-input-wrap">
            <input type="text" id="comment-input-${post.id}" placeholder="Write a reply..." onkeydown="if(event.key === 'Enter') app.addComment(${post.id})">
            <button class="btn btn-primary" onclick="app.addComment(${post.id})" style="padding: 0.38rem 0.95rem; font-size: 0.82rem;">Reply</button>
          </div>
          <div class="comments-list" id="comments-list-${post.id}">
            <div class="loading-spinner"><i class="fa-solid fa-spinner fa-spin"></i></div>
          </div>
        </div>
      </article>
    `;
  },

  // Media Attachment Handling
  async handleFileUpload(e) {
    const file = e.target.files[0];
    if (!file) return;

    if (!state.token) {
      return this.openAuthModal('login');
    }

    const formData = new FormData();
    formData.append('media', file);

    try {
      this.toast('Uploading media...');
      const data = await api('/posts/upload', {
        method: 'POST',
        body: formData
      });

      state.selectedMediaUrl = data.url;
      this.showMediaPreview(data.url);
      this.toast('Media attached! 📸');
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  promptImageUrl() {
    const url = prompt('Enter image URL:');
    if (url && url.trim()) {
      state.selectedMediaUrl = url.trim();
      this.showMediaPreview(url.trim());
    }
  },

  showMediaPreview(url) {
    const previewContainer = document.getElementById('composerPreviewContainer');
    const previewImg = document.getElementById('composerPreviewImg');
    if (previewContainer && previewImg) {
      previewImg.src = url;
      previewContainer.style.display = 'block';
    }
  },

  clearMediaAttachment() {
    state.selectedMediaUrl = null;
    const previewContainer = document.getElementById('composerPreviewContainer');
    const fileInput = document.getElementById('mediaFileInput');
    if (previewContainer) previewContainer.style.display = 'none';
    if (fileInput) fileInput.value = '';
  },

  openImageFull(url) {
    window.open(url, '_blank');
  },

  insertEmoji(emoji) {
    const input = document.getElementById('postContentInput');
    input.value += ` ${emoji} `;
    input.focus();
  },

  async createPost() {
    if (!state.token) {
      return this.openAuthModal('login');
    }

    const contentInput = document.getElementById('postContentInput');
    const content = contentInput.value.trim();
    const image_url = state.selectedMediaUrl || '';

    if (!content && !image_url) {
      return this.toast('Please write something or attach media!', true);
    }

    const btn = document.getElementById('publishPostBtn');
    btn.disabled = true;

    try {
      const data = await api('/posts', {
        method: 'POST',
        body: JSON.stringify({ content, image_url })
      });

      contentInput.value = '';
      this.clearMediaAttachment();

      this.toast('Shared to Nest! 🪺');
      
      // Prepend post to feed
      if (state.currentView === 'feed') {
        const stream = document.getElementById('postsStream');
        const emptyState = stream.querySelector('.empty-state');
        if (emptyState) stream.innerHTML = '';
        stream.insertAdjacentHTML('afterbegin', this.renderPostCard(data.post));
      } else if (state.currentView === 'profile' && state.viewingProfileUsername === state.currentUser.username) {
        this.showProfile(state.currentUser.username);
      }
    } catch (err) {
      this.toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  },

  async toggleRepost(postId) {
    if (!state.token) {
      return this.openAuthModal('login');
    }

    try {
      const data = await api(`/posts/${postId}/repost`, { method: 'POST' });
      const postCard = document.getElementById(`post-${postId}`);
      if (postCard) {
        const repostBtn = postCard.querySelectorAll('.action-btn')[1];
        const countEl = document.getElementById(`reposts-count-${postId}`);
        if (countEl) countEl.innerText = data.reposts_count;
        if (repostBtn) repostBtn.classList.toggle('reposted', data.reposted);
      }
      this.toast(data.message);
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  sharePost(postId, username) {
    const shareUrl = `${window.location.origin}/#post-${postId}`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(shareUrl).then(() => {
        this.toast(`Link copied to clipboard! 📋`);
      }).catch(() => {
        prompt('Copy post link:', shareUrl);
      });
    } else {
      prompt('Copy post link:', shareUrl);
    }
  },
  async deletePost(postId) {
    if (!confirm('Are you sure you want to delete this spot?')) return;
    try {
      await api(`/posts/${postId}`, { method: 'DELETE' });
      const postCard = document.getElementById(`post-${postId}`);
      if (postCard) postCard.remove();
      this.toast('Spot deleted');

      const stream = document.getElementById('postsStream');
      if (stream && stream.children.length === 0) {
        this.renderPosts([], stream, state.activeFilter);
      }
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  async toggleLike(postId) {
    if (!state.token) {
      return this.openAuthModal('login');
    }

    try {
      const data = await api(`/posts/${postId}/like`, { method: 'POST' });
      const postCard = document.getElementById(`post-${postId}`);
      const likeBtn = postCard.querySelector('.action-btn');
      const countEl = document.getElementById(`likes-count-${postId}`);

      countEl.innerText = data.likes_count;
      likeBtn.classList.toggle('liked', data.liked);
      const icon = likeBtn.querySelector('i');
      if (data.liked) {
        icon.className = 'fa-solid fa-heart';
      } else {
        icon.className = 'fa-regular fa-heart';
      }
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  async toggleBookmark(postId) {
    if (!state.token) {
      return this.openAuthModal('login');
    }

    try {
      const data = await api(`/posts/${postId}/bookmark`, { method: 'POST' });
      const postCard = document.getElementById(`post-${postId}`);
      const bookmarkBtn = postCard.querySelectorAll('.action-btn')[2];

      bookmarkBtn.classList.toggle('bookmarked', data.bookmarked);
      const icon = bookmarkBtn.querySelector('i');
      if (data.bookmarked) {
        icon.className = 'fa-solid fa-bookmark';
      } else {
        icon.className = 'fa-regular fa-bookmark';
      }

      this.toast(data.message);
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  async toggleComments(postId) {
    const sec = document.getElementById(`comments-${postId}`);
    const isHidden = sec.style.display === 'none';
    sec.style.display = isHidden ? 'block' : 'none';

    if (isHidden) {
      this.loadComments(postId);
    }
  },

  async loadComments(postId) {
    const list = document.getElementById(`comments-list-${postId}`);
    try {
      const data = await api(`/posts/${postId}/comments`);
      if (!data.comments || data.comments.length === 0) {
        list.innerHTML = `<div style="font-size:0.82rem; color:var(--text-muted); padding:0.5rem 0;">No replies yet. Join the conversation!</div>`;
        return;
      }

      list.innerHTML = data.comments.map(c => {
        const avatar = c.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${c.username}`;
        const isOwner = state.currentUser && state.currentUser.id === c.user_id;

        return `
          <div class="comment-item" id="comment-${c.id}">
            <img src="${avatar}" class="comment-avatar" onclick="app.showProfile('${c.username}')">
            <div class="comment-body">
              <div class="comment-header">
                <span class="comment-author" onclick="app.showProfile('${c.username}')">${this.escapeHTML(c.name)} <span style="font-size:0.75rem; color:var(--text-muted); font-weight:normal;">@${this.escapeHTML(c.username)}</span></span>
                ${isOwner ? `
                  <button class="comment-delete-btn" onclick="app.deleteComment(${postId}, ${c.id})" title="Delete reply">
                    <i class="fa-solid fa-xmark"></i>
                  </button>
                ` : ''}
              </div>
              <div class="comment-text">${this.escapeHTML(c.content)}</div>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      list.innerHTML = `<div style="color:var(--danger); font-size:0.8rem;">Failed to load comments</div>`;
    }
  },

  async addComment(postId) {
    if (!state.token) {
      return this.openAuthModal('login');
    }

    const input = document.getElementById(`comment-input-${postId}`);
    const content = input.value.trim();
    if (!content) return;

    try {
      const data = await api(`/posts/${postId}/comments`, {
        method: 'POST',
        body: JSON.stringify({ content })
      });

      input.value = '';
      const commentsCount = document.getElementById(`comments-count-${postId}`);
      if (commentsCount) commentsCount.innerText = data.comments_count;

      this.loadComments(postId);
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  async deleteComment(postId, commentId) {
    try {
      const data = await api(`/posts/${postId}/comments/${commentId}`, { method: 'DELETE' });
      const commentEl = document.getElementById(`comment-${commentId}`);
      if (commentEl) commentEl.remove();

      const commentsCount = document.getElementById(`comments-count-${postId}`);
      if (commentsCount) commentsCount.innerText = data.comments_count;

      this.toast('Reply deleted');
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  // Profiles
  showMyProfile() {
    if (!state.currentUser) return this.openAuthModal('login');
    this.showProfile(state.currentUser.username);
  },

  async showProfile(username) {
    state.currentView = 'profile';
    state.viewingProfileUsername = username;

    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.mobile-nav-btn').forEach(el => el.classList.remove('active'));
    if (state.currentUser && state.currentUser.username === username) {
      document.getElementById('menuProfile')?.classList.add('active');
      document.getElementById('mobMenuProfile')?.classList.add('active');
    }

    document.getElementById('postsStream').style.display = 'none';
    document.getElementById('exploreView').style.display = 'none';
    const notifView = document.getElementById('notificationsView');
    if (notifView) notifView.style.display = 'none';
    const msgView = document.getElementById('messagesView');
    if (msgView) msgView.style.display = 'none';
    const connView = document.getElementById('connectView');
    if (connView) connView.style.display = 'none';
    const profileView = document.getElementById('profileView');
    profileView.style.display = 'block';
    profileView.innerHTML = '<div class="loading-spinner"><i class="fa-solid fa-spinner fa-spin"></i> Loading profile...</div>';

    try {
      const data = await api(`/users/${username}`);
      const p = data.profile;
      const avatar = p.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${p.username}`;

      let actionBtn = '';
      if (p.is_self) {
        actionBtn = `<button class="btn btn-secondary" onclick="app.openEditProfileModal()"><i class="fa-solid fa-pen-to-square"></i> Edit Profile</button>`;
      } else {
        let followBtnText = '<i class="fa-solid fa-user-plus"></i> Follow';
        let followBtnClass = 'btn btn-primary';

        if (p.is_following) {
          followBtnText = '<i class="fa-solid fa-user-check"></i> Following';
          followBtnClass = 'btn btn-secondary';
        } else if (p.follow_request_pending) {
          followBtnText = '<i class="fa-solid fa-clock"></i> Requested';
          followBtnClass = 'btn btn-secondary';
        }

        actionBtn = `
          <div style="display:flex; gap:0.5rem; align-items:center;">
            <button class="${followBtnClass}" id="profileFollowBtn" onclick="app.toggleFollow('${p.username}')">
              ${followBtnText}
            </button>
            ${p.can_view_content ? `
              <button class="btn btn-secondary" onclick="app.startDirectMessage('${p.username}')" title="Send direct message">
                <i class="fa-regular fa-paper-plane"></i> Message
              </button>
              <button class="btn btn-primary" onclick="app.startCall(${p.id}, '${p.username}', '${app.escapeHTML(p.name)}', '${p.avatar_url || ''}', true)" title="Start Video Call">
                <i class="fa-solid fa-video"></i> Video Call
              </button>
            ` : ''}
          </div>
        `;
      }

      const privacyBadge = p.is_private ? `<span style="display:inline-flex; align-items:center; gap:0.3rem; background:rgba(99,102,241,0.15); color:var(--primary); font-size:0.75rem; padding:2px 8px; border-radius:9999px; margin-left:0.5rem;"><i class="fa-solid fa-lock" style="font-size:0.7rem;"></i> Private</span>` : '';

      profileView.innerHTML = `
        <div class="profile-card">
          <div class="profile-banner"></div>
          <div class="profile-details">
            <div class="profile-avatar-row">
              <img src="${avatar}" alt="${p.name}" class="profile-big-avatar">
              <div>${actionBtn}</div>
            </div>
            <h2 class="profile-name">${this.escapeHTML(p.name)} ${privacyBadge}</h2>
            <div class="profile-username">@${this.escapeHTML(p.username)}</div>
            <p class="profile-bio">${this.escapeHTML(p.bio || 'Welcome to my corner of Nest 🪺!')}</p>
            <div class="profile-stats">
              <div class="stat-item"><span class="stat-val" id="profilePostsCount">${p.post_count}</span> <span class="stat-lbl">Posts</span></div>
              <div class="stat-item"><span class="stat-val" id="profileFollowersCount">${p.followers_count}</span> <span class="stat-lbl">Followers</span></div>
              <div class="stat-item"><span class="stat-val">${p.following_count}</span> <span class="stat-lbl">Following</span></div>
            </div>
          </div>
        </div>

        ${!p.can_view_content ? `
          <div class="empty-state" style="padding:4rem 2rem; margin-top:1.5rem;">
            <i class="fa-solid fa-lock" style="font-size:3rem; margin-bottom:1rem; color:var(--primary);"></i>
            <h3>This Account is Private</h3>
            <p>Follow @${this.escapeHTML(p.username)} to see their spots and moments.</p>
          </div>
        ` : `
          <h3 style="margin-bottom:1.1rem; font-size:1.15rem; font-weight:800; display:flex; align-items:center; gap:0.5rem;">
            <i class="fa-solid fa-bolt" style="color:var(--primary)"></i> Spots by ${this.escapeHTML(p.name)}
          </h3>
          <div id="profilePostsStream" class="posts-stream"></div>
        `}
      `;

      if (p.can_view_content) {
        const profileStream = document.getElementById('profilePostsStream');
        if (data.posts.length === 0) {
          profileStream.innerHTML = `
            <div class="empty-state">
              <i class="fa-regular fa-comment-dots"></i>
              <h3>No spots yet</h3>
              <p>${p.is_self ? 'You haven’t posted any spots yet. Share something fresh!' : `${p.name} hasn’t posted any spots yet.`}</p>
            </div>
          `;
        } else {
          this.renderPosts(data.posts, profileStream);
        }
      }
    } catch (err) {
      profileView.innerHTML = `<div class="empty-state"><i class="fa-solid fa-circle-exclamation"></i><p>${err.message}</p></div>`;
    }
  },

  async toggleFollow(username) {
    if (!state.token) return this.openAuthModal('login');

    const btn = document.getElementById('profileFollowBtn');
    const isFollowing = btn && btn.innerText.includes('Following');
    const endpoint = `/users/${username}/${isFollowing ? 'unfollow' : 'follow'}`;

    try {
      const data = await api(endpoint, { method: 'POST' });
      if (btn) {
        if (data.is_following) {
          btn.className = 'btn btn-secondary';
          btn.innerHTML = '<i class="fa-solid fa-user-check"></i> Following';
        } else if (data.request_pending) {
          btn.className = 'btn btn-secondary';
          btn.innerHTML = '<i class="fa-solid fa-clock"></i> Requested';
        } else {
          btn.className = 'btn btn-primary';
          btn.innerHTML = '<i class="fa-solid fa-user-plus"></i> Follow';
        }
      }

      const followersCountEl = document.getElementById('profileFollowersCount');
      if (followersCountEl && data.followers_count !== undefined) {
        followersCountEl.innerText = data.followers_count;
      }

      this.loadSuggestions();
      this.toast(data.message);
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  openEditProfileModal() {
    if (!state.currentUser) return;
    document.getElementById('editUsername').value = state.currentUser.username || '';
    document.getElementById('editName').value = state.currentUser.name || '';
    document.getElementById('editBio').value = state.currentUser.bio || '';
    const currentAvatar = state.currentUser.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${state.currentUser.username}`;
    document.getElementById('editAvatar').value = state.currentUser.avatar_url || '';
    document.getElementById('editAvatarPreview').src = currentAvatar;
    document.getElementById('editThemeSelect').value = state.theme || 'dark';
    document.getElementById('editPrivacySelect').value = state.currentUser.is_private ? '1' : '0';
    document.getElementById('editProfileModal').classList.add('active');
  },

  async handleAvatarUpload(e) {
    const file = e.target.files[0];
    if (!file) return;

    const formData = new FormData();
    formData.append('media', file);

    try {
      this.toast('Uploading profile photo...');
      const data = await api('/posts/upload', {
        method: 'POST',
        body: formData
      });

      document.getElementById('editAvatar').value = data.url;
      document.getElementById('editAvatarPreview').src = data.url;
      this.toast('Photo ready! Click Save Changes to apply 📸');
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  generateRandomAvatar() {
    const randomSeed = Math.random().toString(36).substring(7);
    const newAvatar = `https://api.dicebear.com/7.x/bottts/svg?seed=${randomSeed}`;
    document.getElementById('editAvatar').value = newAvatar;
    document.getElementById('editAvatarPreview').src = newAvatar;
    this.toast('Generated new avatar style! 🎲');
  },

  closeEditProfileModal() {
    document.getElementById('editProfileModal').classList.remove('active');
  },

  async handleUpdateProfile(e) {
    e.preventDefault();
    const username = document.getElementById('editUsername').value.trim();
    const name = document.getElementById('editName').value.trim();
    const bio = document.getElementById('editBio').value.trim();
    const avatar_url = document.getElementById('editAvatar').value.trim();
    const theme = document.getElementById('editThemeSelect').value;
    const is_private = parseInt(document.getElementById('editPrivacySelect').value, 10);

    try {
      const data = await api('/users/me', {
        method: 'PUT',
        body: JSON.stringify({ username, name, bio, avatar_url, theme, is_private })
      });

      state.currentUser = { ...state.currentUser, ...data.user };
      localStorage.setItem('zest_user', JSON.stringify(state.currentUser));

      this.applyTheme(theme);
      this.closeEditProfileModal();
      this.updateAuthUI();
      this.renderStories();
      this.toast('Profile updated successfully!');
      this.showProfile(state.currentUser.username);
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  // Privacy & Safety Settings
  openPrivacySettingsModal() {
    if (!state.currentUser) return this.openAuthModal('login');
    const u = state.currentUser;

    document.getElementById('privTogglePrivate').checked = Boolean(u.is_private);
    document.getElementById('privSelectDMs').value = u.allow_dms_from || 'everyone';
    document.getElementById('privToggleOnline').checked = u.show_online_status !== 0;
    document.getElementById('privToggleHideSearch').checked = Boolean(u.hide_from_search);
    document.getElementById('privToggleTagging').checked = u.allow_tagging !== 0;

    document.getElementById('privacySettingsModal').style.display = 'flex';
  },

  closePrivacySettingsModal() {
    document.getElementById('privacySettingsModal').style.display = 'none';
  },

  async handleSavePrivacySettings(e) {
    e.preventDefault();
    if (!state.currentUser) return;

    const is_private = document.getElementById('privTogglePrivate').checked ? 1 : 0;
    const allow_dms_from = document.getElementById('privSelectDMs').value;
    const show_online_status = document.getElementById('privToggleOnline').checked ? 1 : 0;
    const hide_from_search = document.getElementById('privToggleHideSearch').checked ? 1 : 0;
    const allow_tagging = document.getElementById('privToggleTagging').checked ? 1 : 0;

    const saveBtn = e.target.querySelector('button[type="submit"]');
    const originalText = saveBtn ? saveBtn.innerHTML : '';
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Saving...';
    }

    try {
      const data = await api('/users/me', {
        method: 'PUT',
        body: JSON.stringify({
          name: state.currentUser.name || state.currentUser.username,
          username: state.currentUser.username,
          bio: state.currentUser.bio || '',
          avatar_url: state.currentUser.avatar_url || '',
          theme: state.currentUser.theme || 'dark',
          is_private,
          allow_dms_from,
          show_online_status,
          hide_from_search,
          allow_tagging
        })
      });

      state.currentUser = { ...state.currentUser, ...data.user };
      localStorage.setItem('zest_user', JSON.stringify(state.currentUser));

      this.closePrivacySettingsModal();
      this.toast('Privacy settings saved! 🛡️');

      if (state.currentView === 'profile' && state.viewingProfileUsername === state.currentUser.username) {
        this.showProfile(state.currentUser.username);
      }
    } catch (err) {
      console.error('Save privacy error:', err);
      this.toast(err.message || 'Failed to save settings', true);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = originalText;
      }
    }
  },
      this.toast(err.message, true);
    }
  },

  // Notifications System
  async fetchUnreadNotificationsCount() {
    if (!state.token) return;
    try {
      const data = await api('/notifications');
      const badge = document.getElementById('notifBadge');
      if (badge) {
        if (data.unread_count > 0) {
          badge.innerText = data.unread_count > 99 ? '99+' : data.unread_count;
          badge.style.display = 'inline-block';
        } else {
          badge.style.display = 'none';
        }
      }
    } catch (e) {}
  },

  async showNotifications() {
    if (!state.token) return this.openAuthModal('login');

    state.currentView = 'notifications';
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.mobile-nav-btn').forEach(el => el.classList.remove('active'));
    document.getElementById('menuNotifications')?.classList.add('active');
    document.getElementById('mobMenuNotifications')?.classList.add('active');

    document.getElementById('postsStream').style.display = 'none';
    document.getElementById('profileView').style.display = 'none';
    document.getElementById('exploreView').style.display = 'none';
    const msgView = document.getElementById('messagesView');
    if (msgView) msgView.style.display = 'none';
    const notifView = document.getElementById('notificationsView');
    notifView.style.display = 'block';
    notifView.innerHTML = '<div class="loading-spinner"><i class="fa-solid fa-spinner fa-spin"></i> Loading notifications...</div>';

    try {
      const data = await api('/notifications');
      // Mark as read in backend
      await api('/notifications/mark-read', { method: 'POST' });
      const badge = document.getElementById('notifBadge');
      const mobBadge = document.getElementById('mobNotifBadge');
      if (badge) badge.style.display = 'none';
      if (mobBadge) mobBadge.style.display = 'none';

      // Check pending follow requests if current account is private
      let followRequestsHTML = '';
      if (state.currentUser && state.currentUser.is_private) {
        try {
          const reqData = await api('/users/requests/pending');
          if (reqData.requests && reqData.requests.length > 0) {
            followRequestsHTML = `
              <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:var(--radius-xl); padding:1.25rem; margin-bottom:1.5rem;">
                <h3 style="font-size:1.05rem; font-weight:700; margin-bottom:0.85rem; display:flex; align-items:center; gap:0.5rem;">
                  <i class="fa-solid fa-user-clock" style="color:var(--primary)"></i> Follow Requests (${reqData.requests.length})
                </h3>
                <div style="display:flex; flex-direction:column; gap:0.75rem;">
                  ${reqData.requests.map(r => {
                    const rAvatar = r.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${r.username}`;
                    return `
                      <div class="user-snippet" id="req-card-${r.request_id}">
                        <div class="user-snippet-info" onclick="app.showProfile('${r.username}')">
                          <img src="${rAvatar}" class="avatar" style="width:38px; height:38px;">
                          <div>
                            <h4>${this.escapeHTML(r.name)}</h4>
                            <span>@${this.escapeHTML(r.username)}</span>
                          </div>
                        </div>
                        <div style="display:flex; gap:0.4rem;">
                          <button class="btn btn-primary" style="padding:0.35rem 0.85rem; font-size:0.8rem;" onclick="app.acceptFollowRequest(${r.request_id}, '${r.username}')">Confirm</button>
                          <button class="btn btn-secondary" style="padding:0.35rem 0.85rem; font-size:0.8rem;" onclick="app.declineFollowRequest(${r.request_id})">Delete</button>
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>
              </div>
            `;
          }
        } catch (e) {}
      }

      if ((!data.notifications || data.notifications.length === 0) && !followRequestsHTML) {
        notifView.innerHTML = `
          <div class="empty-state">
            <i class="fa-regular fa-bell"></i>
            <h3>No notifications yet</h3>
            <p>When people like, comment, or repost your spots, you'll see them right here!</p>
          </div>
        `;
        return;
      }

      notifView.innerHTML = `
        <h2 style="margin-bottom:1.25rem; font-weight:800; font-size:1.4rem; display:flex; align-items:center; gap:0.5rem;">
          <i class="fa-solid fa-bell" style="color:var(--primary)"></i> Notifications
        </h2>
        ${followRequestsHTML}
        <div style="display:flex; flex-direction:column; gap:0.75rem;">
          ${data.notifications.map(n => {
            const avatar = n.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${n.username}`;
            let icon = 'fa-heart';
            let iconColor = 'var(--like)';
            let actionText = 'liked your spot';

            if (n.type === 'comment') {
              icon = 'fa-comment';
              iconColor = 'var(--primary)';
              actionText = 'replied to your spot';
            } else if (n.type === 'repost') {
              icon = 'fa-repeat';
              iconColor = 'var(--repost)';
              actionText = 'reposted your spot';
            } else if (n.type === 'follow') {
              icon = 'fa-user-plus';
              iconColor = 'var(--primary)';
              actionText = 'started following you';
            } else if (n.type === 'follow_request') {
              icon = 'fa-user-clock';
              iconColor = 'var(--primary)';
              actionText = 'requested to follow you';
            } else if (n.type === 'follow_accept') {
              icon = 'fa-user-check';
              iconColor = 'var(--primary)';
              actionText = 'accepted your follow request';
            }

            const formattedDate = new Date(n.created_at).toLocaleDateString(undefined, {
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit'
            });

            return `
              <div class="post-card" style="padding:1rem 1.25rem; display:flex; align-items:center; gap:1rem; cursor:pointer;" onclick="${n.post_id ? `app.showFeed('all')` : `app.showProfile('${n.username}')`}">
                <div style="font-size:1.2rem; width:28px; text-align:center; color:${iconColor}; flex-shrink:0;">
                  <i class="fa-solid ${icon}"></i>
                </div>
                <img src="${avatar}" class="avatar" style="width:40px; height:40px;" onclick="event.stopPropagation(); app.showProfile('${n.username}')">
                <div style="flex:1; overflow:hidden;">
                  <div style="font-size:0.92rem; color:var(--text-main);">
                    <strong>${this.escapeHTML(n.name)}</strong> <span style="color:var(--text-muted);">@${this.escapeHTML(n.username)}</span> ${actionText}
                  </div>
                  ${n.post_content ? `<div style="font-size:0.84rem; color:var(--text-dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-top:2px;">"${this.escapeHTML(n.post_content)}"</div>` : ''}
                  <div style="font-size:0.75rem; color:var(--text-dim); margin-top:3px;">${formattedDate}</div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    } catch (err) {
      notifView.innerHTML = `<div class="empty-state"><i class="fa-solid fa-circle-exclamation"></i><p>${err.message}</p></div>`;
    }
  },

  async acceptFollowRequest(requestId, username) {
    try {
      await api(`/users/requests/${requestId}/accept`, { method: 'POST' });
      document.getElementById(`req-card-${requestId}`)?.remove();
      this.toast(`Accepted follow request from @${username}! 🎉`);
      this.fetchUnreadNotificationsCount();
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  async declineFollowRequest(requestId) {
    try {
      await api(`/users/requests/${requestId}/decline`, { method: 'POST' });
      document.getElementById(`req-card-${requestId}`)?.remove();
      this.toast('Declined follow request.');
      this.fetchUnreadNotificationsCount();
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  // Direct Messaging (DMs) System
  async fetchUnreadMessagesCount() {
    if (!state.token) return;
    try {
      const data = await api('/messages/unread-count');
      const badge = document.getElementById('messagesBadge');
      const mobBadge = document.getElementById('mobMessagesBadge');
      if (badge) {
        if (data.unread_count > 0) {
          badge.innerText = data.unread_count > 99 ? '99+' : data.unread_count;
          badge.style.display = 'inline-block';
        } else {
          badge.style.display = 'none';
        }
      }
      if (mobBadge) {
        if (data.unread_count > 0) {
          mobBadge.innerText = data.unread_count > 99 ? '99+' : data.unread_count;
          mobBadge.style.display = 'inline-block';
        } else {
          mobBadge.style.display = 'none';
        }
      }
    } catch (e) {}
  },

  async showMessages(openChatWithUsername = null) {
    if (!state.token) return this.openAuthModal('login');

    state.currentView = 'messages';
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.mobile-nav-btn').forEach(el => el.classList.remove('active'));
    document.getElementById('menuMessages')?.classList.add('active');
    document.getElementById('mobMenuMessages')?.classList.add('active');

    document.getElementById('postsStream').style.display = 'none';
    document.getElementById('profileView').style.display = 'none';
    document.getElementById('exploreView').style.display = 'none';
    const notifView = document.getElementById('notificationsView');
    if (notifView) notifView.style.display = 'none';

    const msgView = document.getElementById('messagesView');
    msgView.style.display = 'block';

    msgView.innerHTML = `
      <div class="messages-layout">
        <!-- Sidebar with Conversations List -->
        <div class="messages-sidebar" id="messagesSidebar">
          <div class="messages-sidebar-header">
            <h2><i class="fa-regular fa-paper-plane" style="color:var(--primary)"></i> Messages</h2>
          </div>
          <div class="conversations-list" id="conversationsList">
            <div class="loading-spinner"><i class="fa-solid fa-spinner fa-spin"></i> Loading chats...</div>
          </div>
        </div>

        <!-- Main Chat Pane -->
        <div class="chat-pane" id="chatPane">
          <div class="empty-state" style="margin: auto; border: none; background: transparent;">
            <i class="fa-regular fa-comments" style="font-size:3rem; margin-bottom:1rem;"></i>
            <h3>Your Messages</h3>
            <p>Select an existing conversation or start a new message directly from any user profile.</p>
          </div>
        </div>
      </div>
    `;

    await this.loadConversationsList(openChatWithUsername);
    if (openChatWithUsername) {
      await this.openChat(openChatWithUsername);
    }
  },

  async loadConversationsList(activeUsername = null) {
    const listEl = document.getElementById('conversationsList');
    if (!listEl) return;

    try {
      const data = await api('/messages/conversations');
      if (!data.conversations || data.conversations.length === 0) {
        listEl.innerHTML = `
          <div style="padding: 2.5rem 1.25rem; text-align: center; color: var(--text-muted); font-size: 0.88rem;">
            <p>No messages yet.</p>
            <p style="font-size:0.8rem; margin-top:0.4rem; color:var(--text-dim);">Visit Explore to discover people and say hello!</p>
          </div>
        `;
        return;
      }

      listEl.innerHTML = data.conversations.map(c => {
        const avatar = c.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${c.username}`;
        const isActive = (activeUsername && activeUsername.toLowerCase() === c.username.toLowerCase()) ? 'active' : '';
        const isUnread = c.unread_count > 0;
        const timeFormatted = new Date(c.last_message_time).toLocaleDateString(undefined, {
          month: 'short',
          day: 'numeric'
        });

        return `
          <div class="conversation-item ${isActive}" id="conv-item-${c.username}" onclick="app.openChat('${c.username}')">
            <img src="${avatar}" class="avatar" alt="${this.escapeHTML(c.name)}" onerror="this.onerror=null; this.src='https://api.dicebear.com/7.x/bottts/svg?seed=${c.username}';">
            <div class="conversation-info">
              <div class="conversation-header-row">
                <span class="conversation-name">${this.escapeHTML(c.name)}</span>
                <span class="conversation-time">${timeFormatted}</span>
              </div>
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <span class="conversation-preview ${isUnread ? 'unread' : ''}">
                  ${c.last_sender_id === state.currentUser.id ? '<span style="color:var(--text-dim);">You: </span>' : ''}${this.escapeHTML(c.last_message)}
                </span>
                ${isUnread ? `<span class="conversation-badge">${c.unread_count}</span>` : ''}
              </div>
            </div>
          </div>
        `;
      }).join('');
    } catch (err) {
      listEl.innerHTML = `<p style="padding:1rem; color:var(--danger); font-size:0.85rem;">Failed to load conversations</p>`;
    }
  },

  async startDirectMessage(username) {
    if (!state.token) return this.openAuthModal('login');
    await this.showMessages(username);
  },

  async openChat(username) {
    state.activeChatUsername = username;

    // Highlight conversation item
    document.querySelectorAll('.conversation-item').forEach(el => el.classList.remove('active'));
    document.getElementById(`conv-item-${username}`)?.classList.add('active');

    const pane = document.getElementById('chatPane');
    const sidebar = document.getElementById('messagesSidebar');
    if (window.innerWidth <= 768 && sidebar && pane) {
      sidebar.style.display = 'none';
      pane.style.display = 'flex';
      setTimeout(() => {
        const backBtn = pane.querySelector('.mobile-back-btn');
        if (backBtn) backBtn.style.display = 'inline-flex';
      }, 50);
    }

    pane.innerHTML = '<div class="loading-spinner" style="margin:auto;"><i class="fa-solid fa-spinner fa-spin"></i> Loading conversation...</div>';

    try {
      const data = await api(`/messages/chat/${username}`);
      const u = data.targetUser;
      const avatar = u.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${u.username}`;

      pane.innerHTML = `
        <div class="chat-header">
          <div style="display:flex; align-items:center; gap:0.6rem;">
            <button class="btn btn-secondary mobile-back-btn" onclick="app.showMobileConversations()" style="display:none; padding:0.35rem 0.65rem; border-radius:50%;" title="Back to chats">
              <i class="fa-solid fa-arrow-left"></i>
            </button>
            <div class="chat-user-meta" onclick="app.showProfile('${u.username}')">
              <img src="${avatar}" class="avatar" style="width:38px; height:38px;" onerror="this.onerror=null; this.src='https://api.dicebear.com/7.x/bottts/svg?seed=${u.username}';">
              <div>
                <div style="font-weight:700; font-size:0.95rem; color:var(--text-main);">${this.escapeHTML(u.name)}</div>
                <div style="font-size:0.75rem; color:var(--text-muted);">@${this.escapeHTML(u.username)}</div>
              </div>
            </div>
          </div>
          <div style="display:flex; gap:0.4rem; align-items:center;">
            <button class="btn btn-primary btn-icon-pill" onclick="app.startCall(${u.id}, '${u.username}', '${app.escapeHTML(u.name)}', '${u.avatar_url || ''}', true)" title="Start Video Call">
              <i class="fa-solid fa-video"></i>
            </button>
            <button class="btn btn-secondary btn-icon-pill" onclick="app.showProfile('${u.username}')" title="View profile">
              <i class="fa-regular fa-user"></i>
            </button>
          </div>
        </div>

        <div class="chat-messages-container" id="chatMessagesContainer">
          ${data.messages.length === 0 ? `
            <div style="margin: auto; text-align: center; color: var(--text-muted); padding: 2rem;">
              <i class="fa-regular fa-hand-wave" style="font-size:2.2rem; color:var(--primary); margin-bottom:0.75rem;"></i>
              <h4 style="font-size:1.1rem; color:var(--text-main); margin-bottom:0.3rem;">Say hello to ${this.escapeHTML(u.name)}!</h4>
              <p style="font-size:0.85rem;">Send a friendly message or start a conversation.</p>
            </div>
          ` : data.messages.map(m => {
            const isMe = m.sender_id === state.currentUser.id;
            const time = new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            return `
              <div class="chat-bubble-row ${isMe ? 'sent' : 'received'}" id="msg-${m.id}">
                <div class="chat-bubble">
                  ${this.escapeHTML(m.content)}
                  <div class="chat-bubble-time">${time}</div>
                </div>
              </div>
            `;
          }).join('')}
        </div>

        <div class="typing-indicator" id="chatTypingIndicator"></div>

        <form class="chat-input-bar" onsubmit="app.handleSendChatMessage(event, '${u.username}', ${u.id})">
          <button type="button" class="btn btn-secondary btn-icon-pill" onclick="app.toggleGifPicker('chat', '${u.username}')" title="Send GIF or Sticker" style="padding:0.4rem 0.65rem; border-radius:50%;">
            <i class="fa-solid fa-face-smile" style="color:#eab308"></i>
          </button>
          <input type="text" id="chatMessageInput" placeholder="Write a message to @${this.escapeHTML(u.username)}..." autocomplete="off" oninput="app.handleChatTyping('${u.id}')">
          <button type="submit" class="btn btn-primary" style="padding:0.65rem 1.1rem; border-radius:9999px;">
            <i class="fa-solid fa-paper-plane"></i>
          </button>
        </form>
      `;

      // Scroll to bottom
      const container = document.getElementById('chatMessagesContainer');
      if (container) container.scrollTop = container.scrollHeight;

      // Focus input
      setTimeout(() => document.getElementById('chatMessageInput')?.focus(), 100);

      // Refresh badges
      this.fetchUnreadMessagesCount();
    } catch (err) {
      pane.innerHTML = `<div class="empty-state" style="margin:auto;"><i class="fa-solid fa-circle-exclamation"></i><p>${err.message}</p></div>`;
    }
  },

  handleChatTyping(recipientId) {
    if (!state.socket || !state.currentUser) return;
    state.socket.emit('typing_start', {
      recipient_id: recipientId,
      sender_username: state.currentUser.username
    });

    if (this._typingTimer) clearTimeout(this._typingTimer);
    this._typingTimer = setTimeout(() => {
      state.socket.emit('typing_stop', { recipient_id: recipientId });
    }, 1500);
  },

  async handleSendChatMessage(e, username, recipientId) {
    e.preventDefault();
    const input = document.getElementById('chatMessageInput');
    if (!input) return;
    const content = input.value.trim();
    if (!content) return;

    input.value = '';

    // Stop typing immediately
    if (state.socket) {
      state.socket.emit('typing_stop', { recipient_id: recipientId });
    }

    try {
      const data = await api('/messages/send', {
        method: 'POST',
        body: JSON.stringify({ username, content })
      });

      this.appendChatMessage(data.data, true);
      this.loadConversationsList(username);
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  showMobileConversations() {
    const pane = document.getElementById('chatPane');
    const sidebar = document.getElementById('messagesSidebar');
    if (pane) pane.style.display = 'none';
    if (sidebar) sidebar.style.display = 'flex';
    state.activeChatUsername = null;
  },

  focusCreatePost() {
    if (!state.currentUser) return this.openAuthModal('login');
    this.showFeed('all');
    setTimeout(() => {
      const input = document.getElementById('postContentInput');
      if (input) {
        input.focus();
        input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 150);
  },

  appendChatMessage(msg, isMe) {
    const container = document.getElementById('chatMessagesContainer');
    if (!container) return;

    // Remove empty placeholder if any
    const placeholder = container.querySelector('.empty-state, h4');
    if (placeholder) container.innerHTML = '';

    const time = new Date(msg.created_at || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const bubbleHTML = `
      <div class="chat-bubble-row ${isMe ? 'sent' : 'received'}" id="msg-${msg.id || Date.now()}" style="animation: modalEnter 0.2s ease;">
        <div class="chat-bubble">
          ${this.escapeHTML(msg.content)}
          <div class="chat-bubble-time">${time}</div>
        </div>
      </div>
    `;

    container.insertAdjacentHTML('beforeend', bubbleHTML);
    container.scrollTop = container.scrollHeight;
  },
  async loadSuggestions() {
    const list = document.getElementById('suggestedUsersList');
    if (!list) return;

    try {
      const data = await api('/users/explore/suggestions');
      if (!data.users || data.users.length === 0) {
        list.innerHTML = `<p style="font-size:0.84rem; color:var(--text-muted); padding:0.5rem 0;">No suggestions yet. Invite friends to join!</p>`;
        return;
      }

      list.innerHTML = data.users.slice(0, 5).map(u => {
        const avatar = u.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${u.username}`;
        return `
          <div class="user-snippet">
            <div class="user-snippet-info" onclick="app.showProfile('${u.username}')">
              <img src="${avatar}" class="avatar" style="width:34px; height:34px;">
              <div>
                <h4>${this.escapeHTML(u.name)}</h4>
                <span>@${this.escapeHTML(u.username)}</span>
              </div>
            </div>
            <button class="btn-follow-small ${u.is_following ? 'following' : ''}" onclick="app.quickToggleFollow('${u.username}', this)">
              ${u.is_following ? 'Following' : 'Follow'}
            </button>
          </div>
        `;
      }).join('');
    } catch (err) {
      console.error(err);
    }
  },

  async quickToggleFollow(username, btn) {
    if (!state.token) return this.openAuthModal('login');
    const isFollowing = btn.classList.contains('following');
    const endpoint = `/users/${username}/${isFollowing ? 'unfollow' : 'follow'}`;

    try {
      const data = await api(endpoint, { method: 'POST' });
      btn.classList.toggle('following', data.is_following);
      btn.innerText = data.is_following ? 'Following' : 'Follow';
      this.toast(data.message);
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  async showExplore() {
    state.currentView = 'explore';
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    document.getElementById('menuExplore')?.classList.add('active');

    document.getElementById('postsStream').style.display = 'none';
    document.getElementById('profileView').style.display = 'none';
    const notifView = document.getElementById('notificationsView');
    if (notifView) notifView.style.display = 'none';
    const msgView = document.getElementById('messagesView');
    if (msgView) msgView.style.display = 'none';
    const exploreView = document.getElementById('exploreView');
    exploreView.style.display = 'block';

    try {
      const data = await api('/users/explore/suggestions');
      if (!data.users || data.users.length === 0) {
        exploreView.innerHTML = `
          <div class="empty-state">
            <i class="fa-solid fa-users"></i>
            <h3>No creators to discover yet</h3>
            <p>Be the first creator to share spots on Nest 🪺!</p>
          </div>
        `;
        return;
      }

      exploreView.innerHTML = `
        <h2 style="margin-bottom:1.4rem; font-weight:800; font-size:1.4rem;">Discover Creators on Nest 🪺</h2>
        <div style="display:grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap:1.25rem;">
          ${data.users.map(u => {
            const avatar = u.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${u.username}`;
            return `
              <div class="post-card" style="text-align:center; display:flex; flex-direction:column; align-items:center;">
                <img src="${avatar}" class="avatar" style="width:68px; height:68px; margin-bottom:0.85rem; cursor:pointer;" onclick="app.showProfile('${u.username}')" onerror="this.onerror=null; this.src='https://api.dicebear.com/7.x/bottts/svg?seed=${u.username}';">
                <h3 style="font-size:1.1rem; cursor:pointer;" onclick="app.showProfile('${u.username}')">${this.escapeHTML(u.name)}</h3>
                <span style="color:var(--text-muted); font-size:0.85rem; margin-bottom:0.6rem;">@${this.escapeHTML(u.username)}</span>
                <p style="font-size:0.88rem; color:var(--text-main); margin-bottom:1.1rem; flex:1;">${this.escapeHTML(u.bio || 'Nest explorer 🌿')}</p>
                <button class="btn ${u.is_following ? 'btn-secondary' : 'btn-primary'} btn-block" onclick="app.quickToggleFollow('${u.username}', this)">
                  ${u.is_following ? 'Following' : 'Follow'}
                </button>
              </div>
            `;
          }).join('')}
        </div>
      `;
    } catch (err) {
      exploreView.innerHTML = `<div class="empty-state"><i class="fa-solid fa-circle-exclamation"></i><p>${err.message}</p></div>`;
    }
  },

  searchDebounceTimer: null,

  handleSearch(query) {
    const dropdown = document.getElementById('searchDropdown');
    const q = query.trim();

    if (!q) {
      if (dropdown) dropdown.style.display = 'none';
      if (state.currentView === 'feed') this.renderPosts(state.allPosts, document.getElementById('postsStream'), state.activeFilter);
      return;
    }

    // Filter local posts in stream if currently looking at feed
    const lowerQ = q.toLowerCase();
    const filtered = state.allPosts.filter(p =>
      (p.content && p.content.toLowerCase().includes(lowerQ)) ||
      (p.name && p.name.toLowerCase().includes(lowerQ)) ||
      (p.username && p.username.toLowerCase().includes(lowerQ))
    );
    if (state.currentView === 'feed') {
      this.renderPosts(filtered, document.getElementById('postsStream'), state.activeFilter);
    }

    // Real-time backend username search with debounce
    clearTimeout(this.searchDebounceTimer);
    this.searchDebounceTimer = setTimeout(async () => {
      try {
        const data = await api(`/users/search?q=${encodeURIComponent(q)}`);
        this.renderSearchDropdown(data.users, q);
      } catch (e) {
        console.error('Search error:', e);
      }
    }, 200);
  },

  renderSearchDropdown(users, query) {
    const dropdown = document.getElementById('searchDropdown');
    if (!dropdown) return;

    if (!users || users.length === 0) {
      dropdown.innerHTML = `
        <div style="padding: 1rem; text-align: center; color: var(--text-muted); font-size: 0.85rem;">
          No creators found matching "<strong>${this.escapeHTML(query)}</strong>"
        </div>
      `;
      dropdown.style.display = 'block';
      return;
    }

    dropdown.innerHTML = `
      <div class="search-dropdown-header">People</div>
      ${users.map(u => {
        const avatar = u.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${u.username}`;
        return `
          <div class="search-dropdown-item" onclick="app.selectSearchedUser('${u.username}')">
            <div style="display: flex; align-items: center; gap: 0.75rem; min-width: 0; flex: 1;">
              <img src="${avatar}" class="avatar" style="width: 38px; height: 38px;">
              <div style="overflow: hidden;">
                <div style="font-weight: 700; font-size: 0.9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                  ${this.escapeHTML(u.name)}
                </div>
                <div style="font-size: 0.78rem; color: var(--text-muted);">
                  @${this.escapeHTML(u.username)} · ${u.followers_count} ${u.followers_count === 1 ? 'follower' : 'followers'}
                </div>
              </div>
            </div>
            <button class="btn-follow-small ${u.is_following ? 'following' : ''}" onclick="event.stopPropagation(); app.quickToggleFollow('${u.username}', this)">
              ${u.is_following ? 'Following' : 'Follow'}
            </button>
          </div>
        `;
      }).join('')}
    `;
    dropdown.style.display = 'block';
  },

  selectSearchedUser(username) {
    const dropdown = document.getElementById('searchDropdown');
    const input = document.getElementById('searchInput');
    if (dropdown) dropdown.style.display = 'none';
    if (input) input.value = '';
    this.showProfile(username);
  },

  filterByTopic(topic) {
    const input = document.getElementById('searchInput');
    if (input) {
      input.value = topic;
      this.handleSearch(topic);
    }
  },

  // ==========================================================================
  // WebRTC 1-on-1 Real-Time Video Calling
  // ==========================================================================
  getIceServers() {
    return {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
      ]
    };
  },

  async startCall(recipientId, username, name, avatarUrl, isVideo = true) {
    if (!state.currentUser) return this.openAuthModal('login');
    if (state.call.peerConnection) {
      return this.toast('You are already in an active call.', true);
    }

    try {
      // 1. Get User Media (Camera & Microphone)
      const stream = await navigator.mediaDevices.getUserMedia({
        video: isVideo ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
        audio: true
      });

      state.call.localStream = stream;
      state.call.isCaller = true;
      state.call.partner = { id: recipientId, username, name, avatar_url: avatarUrl };
      state.call.isMicMuted = false;
      state.call.isCamOff = !isVideo;

      // Show Local Video Stream
      const localVideo = document.getElementById('localVideo');
      if (localVideo) localVideo.srcObject = stream;

      // 2. Open Video Call Modal in Calling/Ringing state
      this.openVideoCallModal(name, avatarUrl, 'Calling @' + username + '...');

      // 3. Create WebRTC PeerConnection
      const pc = new RTCPeerConnection(this.getIceServers());
      state.call.peerConnection = pc;

      // Add local tracks to PC
      stream.getTracks().forEach(track => pc.addTrack(track, stream));

      // Handle Remote Stream
      pc.ontrack = (event) => {
        const remoteVideo = document.getElementById('remoteVideo');
        const remotePlaceholder = document.getElementById('remoteVideoPlaceholder');
        if (remoteVideo) {
          remoteVideo.srcObject = event.streams[0];
          state.call.remoteStream = event.streams[0];
          if (remotePlaceholder) remotePlaceholder.style.display = 'none';
        }
      };

      // Handle ICE Candidates
      pc.onicecandidate = (event) => {
        if (event.candidate && state.socket) {
          state.socket.emit('ice_candidate', {
            target_id: recipientId,
            candidate: event.candidate
          });
        }
      };

      // 4. Create WebRTC Offer and Emit via Socket.io
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      state.socket.emit('call_user', {
        recipient_id: recipientId,
        caller_id: state.currentUser.id,
        caller_name: state.currentUser.name,
        caller_username: state.currentUser.username,
        caller_avatar: state.currentUser.avatar_url || '',
        signalData: offer,
        is_video: isVideo
      });

    } catch (err) {
      console.error('Start call error:', err);
      this.toast('Could not access camera/microphone: ' + err.message, true);
      this.cleanupCall();
    }
  },

  handleIncomingCall(data) {
    // If currently in a call, reject automatically
    if (state.call.peerConnection) {
      if (state.socket) {
        state.socket.emit('reject_call', { caller_id: data.caller_id, reason: 'User is busy.' });
      }
      return;
    }

    state.incomingCallData = data;

    const modal = document.getElementById('incomingCallModal');
    const avatar = document.getElementById('incomingCallerAvatar');
    const name = document.getElementById('incomingCallerName');
    const username = document.getElementById('incomingCallerUsername');

    if (avatar) avatar.src = data.caller_avatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${data.caller_username}`;
    if (name) name.innerText = data.caller_name;
    if (username) username.innerText = `@${data.caller_username} is video calling you...`;

    if (modal) modal.style.display = 'flex';
  },

  async acceptIncomingCall() {
    const data = state.incomingCallData;
    const modal = document.getElementById('incomingCallModal');
    if (modal) modal.style.display = 'none';

    if (!data) return;

    try {
      // 1. Get User Media
      const stream = await navigator.mediaDevices.getUserMedia({
        video: data.is_video ? { width: { ideal: 1280 }, height: { ideal: 720 } } : false,
        audio: true
      });

      state.call.localStream = stream;
      state.call.isCaller = false;
      state.call.partner = { id: data.caller_id, username: data.caller_username, name: data.caller_name, avatar_url: data.caller_avatar };
      state.call.isMicMuted = false;
      state.call.isCamOff = false;

      // Show Local Video
      const localVideo = document.getElementById('localVideo');
      if (localVideo) localVideo.srcObject = stream;

      this.openVideoCallModal(data.caller_name, data.caller_avatar, 'Connecting...');

      // 2. Setup RTCPeerConnection
      const pc = new RTCPeerConnection(this.getIceServers());
      state.call.peerConnection = pc;

      stream.getTracks().forEach(track => pc.addTrack(track, stream));

      pc.ontrack = (event) => {
        const remoteVideo = document.getElementById('remoteVideo');
        const remotePlaceholder = document.getElementById('remoteVideoPlaceholder');
        if (remoteVideo) {
          remoteVideo.srcObject = event.streams[0];
          state.call.remoteStream = event.streams[0];
          if (remotePlaceholder) remotePlaceholder.style.display = 'none';
        }
      };

      pc.onicecandidate = (event) => {
        if (event.candidate && state.socket) {
          state.socket.emit('ice_candidate', {
            target_id: data.caller_id,
            candidate: event.candidate
          });
        }
      };

      // Set Remote Description (Caller's Offer)
      await pc.setRemoteDescription(new RTCSessionDescription(data.signalData));

      // Process any buffered ICE candidates
      while (state.call.pendingCandidates.length > 0) {
        const candidate = state.call.pendingCandidates.shift();
        await pc.addIceCandidate(new RTCIceCandidate(candidate)).catch(console.error);
      }

      // Create Answer and emit
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      state.socket.emit('accept_call', {
        caller_id: data.caller_id,
        signalData: answer
      });

      this.startCallTimer();

    } catch (err) {
      console.error('Accept call error:', err);
      this.toast('Error accessing camera/microphone: ' + err.message, true);
      this.rejectIncomingCall();
    }
  },

  rejectIncomingCall() {
    const modal = document.getElementById('incomingCallModal');
    if (modal) modal.style.display = 'none';

    if (state.incomingCallData && state.socket) {
      state.socket.emit('reject_call', { caller_id: state.incomingCallData.caller_id });
    }
    state.incomingCallData = null;
  },

  async handleCallAccepted(data) {
    if (!state.call.peerConnection) return;
    try {
      await state.call.peerConnection.setRemoteDescription(new RTCSessionDescription(data.signalData));
      
      // Process any buffered ICE candidates
      while (state.call.pendingCandidates.length > 0) {
        const candidate = state.call.pendingCandidates.shift();
        await state.call.peerConnection.addIceCandidate(new RTCIceCandidate(candidate)).catch(console.error);
      }

      const statusEl = document.getElementById('callStatusText');
      if (statusEl) statusEl.innerText = 'Connected 🟢';
      this.startCallTimer();
    } catch (err) {
      console.error('Error handling call accepted:', err);
    }
  },

  handleCallRejected(data) {
    this.toast(data.reason || 'Call was declined.', true);
    this.cleanupCall();
  },

  async handleRemoteIceCandidate(data) {
    if (state.call.peerConnection && state.call.peerConnection.remoteDescription) {
      try {
        await state.call.peerConnection.addIceCandidate(new RTCIceCandidate(data.candidate));
      } catch (err) {
        console.error('Error adding received ice candidate:', err);
      }
    } else {
      // Buffer until remote description is set
      state.call.pendingCandidates.push(data.candidate);
    }
  },

  openVideoCallModal(name, avatarUrl, statusText) {
    const modal = document.getElementById('videoCallModal');
    const partnerAvatar = document.getElementById('callPartnerAvatar');
    const partnerName = document.getElementById('callPartnerName');
    const statusEl = document.getElementById('callStatusText');
    const placeholderAvatar = document.getElementById('remotePlaceholderAvatar');
    const placeholderName = document.getElementById('remotePlaceholderName');
    const durationEl = document.getElementById('callDuration');

    const defaultAvatar = avatarUrl || 'https://api.dicebear.com/7.x/bottts/svg?seed=' + name;

    if (partnerAvatar) partnerAvatar.src = defaultAvatar;
    if (partnerName) partnerName.innerText = name;
    if (statusEl) statusEl.innerText = statusText;
    if (placeholderAvatar) placeholderAvatar.src = defaultAvatar;
    if (placeholderName) placeholderName.innerText = name;
    if (durationEl) durationEl.style.display = 'none';

    if (modal) modal.style.display = 'flex';
  },

  startCallTimer() {
    const durationEl = document.getElementById('callDuration');
    const statusEl = document.getElementById('callStatusText');
    if (statusEl) statusEl.innerText = 'Connected 🟢';
    if (durationEl) durationEl.style.display = 'block';

    state.call.durationSec = 0;
    if (state.call.timer) clearInterval(state.call.timer);

    state.call.timer = setInterval(() => {
      state.call.durationSec++;
      const mins = String(Math.floor(state.call.durationSec / 60)).padStart(2, '0');
      const secs = String(state.call.durationSec % 60).padStart(2, '0');
      if (durationEl) durationEl.innerText = `${mins}:${secs}`;
    }, 1000);
  },

  toggleMic() {
    if (!state.call.localStream) return;
    const audioTrack = state.call.localStream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = !audioTrack.enabled;
      state.call.isMicMuted = !audioTrack.enabled;

      const btn = document.getElementById('btnToggleMic');
      const icon = document.getElementById('micIcon');
      if (btn) btn.classList.toggle('muted', state.call.isMicMuted);
      if (icon) {
        icon.className = state.call.isMicMuted ? 'fa-solid fa-microphone-slash' : 'fa-solid fa-microphone';
      }
      this.toast(state.call.isMicMuted ? 'Microphone muted 🔇' : 'Microphone unmuted 🎙️');
    }
  },

  toggleCam() {
    if (!state.call.localStream) return;
    const videoTrack = state.call.localStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.enabled = !videoTrack.enabled;
      state.call.isCamOff = !videoTrack.enabled;

      const btn = document.getElementById('btnToggleCam');
      const icon = document.getElementById('camIcon');
      if (btn) btn.classList.toggle('muted', state.call.isCamOff);
      if (icon) {
        icon.className = state.call.isCamOff ? 'fa-solid fa-video-slash' : 'fa-solid fa-video';
      }
      this.toast(state.call.isCamOff ? 'Camera turned off 📷' : 'Camera turned on 📹');
    }
  },

  endCall() {
    if (state.call.partner && state.socket) {
      state.socket.emit('end_call', { target_id: state.call.partner.id });
    }
    this.cleanupCall('Call ended.');
  },

  cleanupCall(message = null) {
    if (state.call.timer) {
      clearInterval(state.call.timer);
      state.call.timer = null;
    }

    if (state.call.localStream) {
      state.call.localStream.getTracks().forEach(t => t.stop());
      state.call.localStream = null;
    }

    if (state.call.peerConnection) {
      state.call.peerConnection.close();
      state.call.peerConnection = null;
    }

    const localVideo = document.getElementById('localVideo');
    if (localVideo) localVideo.srcObject = null;

    const remoteVideo = document.getElementById('remoteVideo');
    if (remoteVideo) remoteVideo.srcObject = null;

    const modal = document.getElementById('videoCallModal');
    if (modal) modal.style.display = 'none';

    const incomingModal = document.getElementById('incomingCallModal');
    if (incomingModal) incomingModal.style.display = 'none';

    state.call.partner = null;
    state.call.pendingCandidates = [];

    if (message) {
      this.toast(message);
    }
  },

  // ==========================================
  // CONNECT HUB: MATCHMAKER, RADAR, HUDDLES
  // ==========================================
  async showConnectHub(tab = 'matches') {
    state.currentView = 'connect';
    state.activeConnectTab = tab;

    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.mobile-nav-btn').forEach(el => el.classList.remove('active'));
    document.getElementById('menuConnect')?.classList.add('active');
    document.getElementById('mobMenuConnect')?.classList.add('active');

    document.getElementById('postsStream').style.display = 'none';
    document.getElementById('profileView').style.display = 'none';
    document.getElementById('exploreView').style.display = 'none';
    const notifView = document.getElementById('notificationsView');
    if (notifView) notifView.style.display = 'none';
    const msgView = document.getElementById('messagesView');
    if (msgView) msgView.style.display = 'none';

    const connView = document.getElementById('connectView');
    if (!connView) return;
    connView.style.display = 'block';

    const myVibe = (state.currentUser && state.currentUser.vibe_status) ? state.currentUser.vibe_status : '🌿 Vibing on Nest';
    const myCity = (state.currentUser && state.currentUser.city) ? state.currentUser.city : 'Set your location';
    const myInterests = (state.currentUser && state.currentUser.interests) ? state.currentUser.interests : 'Nature, Photography, Tech';

    connView.innerHTML = `
      <div class="connect-hub-header">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:1rem; position:relative; z-index:1;">
          <div>
            <span class="radar-tag"><i class="fa-solid fa-satellite-dish"></i> Nest Social Discovery</span>
            <h1 style="font-size:1.6rem; font-weight:900; margin:0.35rem 0 0.25rem; letter-spacing:-0.02em;">Connect Hub</h1>
            <p style="color:var(--text-muted); font-size:0.88rem; max-width:440px;">Find people who share your vibe, explore active creators around your city, and join live drop-in voice hangouts.</p>
          </div>
          ${state.currentUser ? `
            <button class="btn btn-primary" onclick="app.openEditConnectProfileModal()" style="padding:0.6rem 1.1rem; font-size:0.85rem; font-weight:700; border-radius:9999px;">
              <i class="fa-solid fa-wand-magic-sparkles"></i> Customize Vibe
            </button>
          ` : `
            <button class="btn btn-primary" onclick="app.openAuthModal('login')" style="padding:0.6rem 1.1rem; font-size:0.85rem; font-weight:700; border-radius:9999px;">
              <i class="fa-solid fa-right-to-bracket"></i> Sign in to Connect
            </button>
          `}
        </div>

        ${state.currentUser ? `
          <div class="user-vibe-banner">
            <div style="display:flex; align-items:center; gap:0.65rem;">
              <span class="vibe-indicator-dot"></span>
              <span style="font-size:0.88rem; font-weight:600; color:#fff;">${this.escapeHTML(myVibe)}</span>
            </div>
            <div style="display:flex; align-items:center; gap:0.75rem; font-size:0.78rem; color:var(--text-dim); flex-wrap:wrap;">
              <span><i class="fa-solid fa-location-dot" style="color:var(--primary)"></i> ${this.escapeHTML(myCity)}</span>
              <span>•</span>
              <span><i class="fa-solid fa-tags" style="color:var(--primary)"></i> ${this.escapeHTML(myInterests)}</span>
            </div>
          </div>
        ` : ''}

        <!-- Connect Hub Navigation Tabs -->
        <div class="connect-hub-tabs">
          <button class="connect-tab-btn ${tab === 'matches' ? 'active' : ''}" onclick="app.showConnectHub('matches')">
            <i class="fa-solid fa-heart-pulse"></i> Matchmaker
          </button>
          <button class="connect-tab-btn ${tab === 'radar' ? 'active' : ''}" onclick="app.showConnectHub('radar')">
            <i class="fa-solid fa-compass"></i> Local Radar
          </button>
          <button class="connect-tab-btn ${tab === 'huddles' ? 'active' : ''}" onclick="app.showConnectHub('huddles')">
            <i class="fa-solid fa-microphone-lines"></i> Live Huddles
          </button>
        </div>
      </div>

      <div id="connectContentArea" style="min-height:280px;">
        <div class="loading-spinner"><i class="fa-solid fa-spinner fa-spin"></i> Discovering kindred souls...</div>
      </div>
    `;

    if (tab === 'matches') {
      this.loadMatchmakerTab();
    } else if (tab === 'radar') {
      this.loadRadarTab();
    } else if (tab === 'huddles') {
      this.loadHuddlesTab();
    }
  },

  async loadMatchmakerTab() {
    const area = document.getElementById('connectContentArea');
    if (!area) return;

    try {
      const data = await api('/connect/matchmaker');
      const matches = data.matches || [];

      if (matches.length === 0) {
        area.innerHTML = `
          <div class="empty-state">
            <i class="fa-solid fa-user-group" style="font-size:2.8rem; color:var(--text-dim); margin-bottom:0.75rem;"></i>
            <h3>No matches yet</h3>
            <p>Customize your interests and vibe to discover matched creators on Nest!</p>
            <button class="btn btn-primary" onclick="app.openEditConnectProfileModal()" style="margin-top:0.75rem;">Set Up Your Vibe</button>
          </div>
        `;
        return;
      }

      area.innerHTML = `
        <div style="margin-bottom:1rem; display:flex; justify-content:space-between; align-items:center;">
          <h3 style="font-size:1.1rem; font-weight:800; display:flex; align-items:center; gap:0.5rem;">
            <span>Kindred Vibes for You</span>
            <span style="font-size:0.75rem; background:rgba(99,102,241,0.15); color:var(--primary); padding:2px 8px; border-radius:9999px;">${matches.length} Discovered</span>
          </h3>
        </div>
        <div class="connect-grid">
          ${matches.map(u => {
            const avatar = u.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${u.username}`;
            const vibe = u.vibe_status || '🌿 Exploring nature';
            const city = u.city || 'Global Nest';
            const lookingForText = {
              friends: '🤝 New Friends',
              creators: '🎨 Collaborations',
              chill: '☕ Casual Chats',
              collab: '🚀 Tech Partners'
            }[u.looking_for] || '🤝 Connections';

            const matchColor = u.match_score >= 85 ? '#10b981' : (u.match_score >= 70 ? 'var(--primary)' : '#f59e0b');

            return `
              <div class="match-card">
                <div class="match-badge" style="background:${matchColor}22; color:${matchColor}; border:1px solid ${matchColor}44;">
                  <i class="fa-solid fa-sparkles"></i> ${u.match_score}% Match
                </div>
                <div style="display:flex; align-items:center; gap:0.85rem; margin-bottom:0.85rem;">
                  <img src="${avatar}" class="avatar" style="width:48px; height:48px; cursor:pointer;" onclick="app.showProfile('${u.username}')">
                  <div style="flex:1; min-width:0;">
                    <div style="display:flex; align-items:center; gap:0.35rem; cursor:pointer;" onclick="app.showProfile('${u.username}')">
                      <h4 style="font-size:0.96rem; font-weight:800; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${this.escapeHTML(u.name)}</h4>
                    </div>
                    <span style="font-size:0.78rem; color:var(--text-dim); display:block;">@${this.escapeHTML(u.username)}</span>
                    <span style="font-size:0.74rem; color:var(--text-muted);"><i class="fa-solid fa-location-dot" style="font-size:0.68rem; color:var(--primary)"></i> ${this.escapeHTML(city)}</span>
                  </div>
                </div>

                <div class="match-vibe-quote">
                  "${this.escapeHTML(vibe)}"
                </div>

                <div style="margin-bottom:0.85rem;">
                  <div style="font-size:0.72rem; text-transform:uppercase; font-weight:700; color:var(--text-dim); margin-bottom:0.35rem;">
                    Looking For: <span style="color:var(--text-main); font-weight:600;">${lookingForText}</span>
                  </div>
                  <div style="display:flex; flex-wrap:wrap; gap:0.35rem;">
                    ${(u.all_interests || []).slice(0, 4).map(tag => {
                      const isShared = (u.shared_interests || []).includes(tag.toLowerCase());
                      return `
                        <span class="match-tag-pill ${isShared ? 'shared-tag' : ''}">
                          ${isShared ? '★ ' : ''}${this.escapeHTML(tag)}
                        </span>
                      `;
                    }).join('')}
                  </div>
                </div>

                <div class="match-actions">
                  <button class="btn btn-secondary" style="flex:1; padding:0.5rem; font-size:0.82rem;" onclick="app.openChatWithUser('${u.username}', '${this.escapeHTML(u.name)}', '${avatar}')">
                    <i class="fa-regular fa-paper-plane"></i> Message
                  </button>
                  <button class="btn ${u.is_following ? 'btn-secondary' : 'btn-primary'}" style="flex:1; padding:0.5rem; font-size:0.82rem;" onclick="app.toggleFollow(${u.id}, this)">
                    <i class="fa-solid ${u.is_following ? 'fa-user-check' : 'fa-user-plus'}"></i> ${u.is_following ? 'Following' : 'Follow'}
                  </button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    } catch (err) {
      area.innerHTML = `<div class="empty-state"><p style="color:var(--danger)">Failed to load matchmaker: ${this.escapeHTML(err.message)}</p></div>`;
    }
  },

  async loadRadarTab() {
    const area = document.getElementById('connectContentArea');
    if (!area) return;

    try {
      const data = await api('/connect/matchmaker');
      const matches = data.matches || [];

      // Group or sort by city
      const cityGroups = {};
      matches.forEach(m => {
        const city = m.city && m.city.trim() ? m.city.trim() : 'Global & Remote';
        if (!cityGroups[city]) cityGroups[city] = [];
        cityGroups[city].push(m);
      });

      area.innerHTML = `
        <div style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:var(--radius-xl); padding:1.25rem; margin-bottom:1.5rem; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:1rem;">
          <div style="display:flex; align-items:center; gap:0.85rem;">
            <div class="radar-pulse-ring">
              <i class="fa-solid fa-radar" style="font-size:1.4rem; color:var(--primary);"></i>
            </div>
            <div>
              <h3 style="font-size:1.05rem; font-weight:800; margin:0;">Nearby Discovery Radar</h3>
              <p style="font-size:0.82rem; color:var(--text-muted); margin:0;">Finding creators living in or exploring your city</p>
            </div>
          </div>
          <button class="btn btn-secondary" onclick="app.openEditConnectProfileModal()" style="font-size:0.8rem; padding:0.45rem 0.85rem;">
            <i class="fa-solid fa-location-arrow"></i> Change City
          </button>
        </div>

        ${Object.keys(cityGroups).map(city => `
          <div style="margin-bottom:1.75rem;">
            <h3 style="font-size:1.05rem; font-weight:800; margin-bottom:0.75rem; display:flex; align-items:center; gap:0.45rem;">
              <i class="fa-solid fa-city" style="color:var(--primary); font-size:0.9rem;"></i>
              <span>${this.escapeHTML(city)}</span>
              <span style="font-size:0.75rem; color:var(--text-dim); font-weight:normal;">(${cityGroups[city].length} active)</span>
            </h3>
            <div class="connect-grid">
              ${cityGroups[city].map(u => {
                const avatar = u.avatar_url || `https://api.dicebear.com/7.x/bottts/svg?seed=${u.username}`;
                return `
                  <div class="match-card" style="padding:1rem;">
                    <div style="display:flex; align-items:center; gap:0.75rem; margin-bottom:0.65rem;">
                      <img src="${avatar}" class="avatar" style="width:44px; height:44px; cursor:pointer;" onclick="app.showProfile('${u.username}')">
                      <div>
                        <h4 style="font-size:0.92rem; font-weight:800; cursor:pointer;" onclick="app.showProfile('${u.username}')">${this.escapeHTML(u.name)}</h4>
                        <span style="font-size:0.75rem; color:var(--text-dim);">@${this.escapeHTML(u.username)}</span>
                      </div>
                    </div>
                    <p style="font-size:0.8rem; color:var(--text-muted); margin-bottom:0.75rem;">${this.escapeHTML(u.vibe_status || 'Active in community')}</p>
                    <div style="display:flex; gap:0.4rem;">
                      <button class="btn btn-primary" style="flex:1; padding:0.45rem; font-size:0.78rem;" onclick="app.openChatWithUser('${u.username}', '${this.escapeHTML(u.name)}', '${avatar}')">
                        <i class="fa-regular fa-paper-plane"></i> Chat
                      </button>
                      <button class="btn btn-secondary" style="padding:0.45rem 0.75rem; font-size:0.78rem;" onclick="app.showProfile('${u.username}')">
                        Profile
                      </button>
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>
        `).join('')}
      `;
    } catch (err) {
      area.innerHTML = `<div class="empty-state"><p style="color:var(--danger)">Failed to load radar: ${this.escapeHTML(err.message)}</p></div>`;
    }
  },

  async loadHuddlesTab() {
    const area = document.getElementById('connectContentArea');
    if (!area) return;

    try {
      const data = await api('/connect/rooms');
      const rooms = data.rooms || [];

      area.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1.25rem; flex-wrap:wrap; gap:0.75rem;">
          <div>
            <h3 style="font-size:1.1rem; font-weight:800; margin:0;">Live Drop-in Huddles</h3>
            <p style="font-size:0.82rem; color:var(--text-muted); margin:0;">Casual spontaneous audio & community hangout rooms</p>
          </div>
          <button class="btn btn-primary" onclick="app.openCreateVoiceRoomModal()" style="font-size:0.85rem; padding:0.55rem 1rem; border-radius:9999px;">
            <i class="fa-solid fa-plus"></i> Start a Huddle
          </button>
        </div>

        ${rooms.length === 0 ? `
          <div class="empty-state">
            <i class="fa-solid fa-microphone-lines-slash" style="font-size:2.8rem; color:var(--text-dim); margin-bottom:0.75rem;"></i>
            <h3>No active huddles right now</h3>
            <p>Be the spark! Start the first live community huddle and talk with fellow creators.</p>
            <button class="btn btn-primary" onclick="app.openCreateVoiceRoomModal()" style="margin-top:0.75rem;">
              <i class="fa-solid fa-broadcast-tower"></i> Launch Huddle
            </button>
          </div>
        ` : `
          <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(280px, 1fr)); gap:1rem;">
            ${rooms.map(r => {
              const hostAvatar = r.host_avatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${r.host_username}`;
              const categoryIcons = {
                Chilling: '☕',
                Nature: '🌿',
                Tech: '💻',
                Music: '🎵',
                Gaming: '🎮'
              };
              const icon = categoryIcons[r.category] || '🎙️';

              return `
                <div class="voice-room-card">
                  <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:0.75rem;">
                    <span class="voice-category-badge">${icon} ${this.escapeHTML(r.category)}</span>
                    <span class="live-pill"><i class="fa-solid fa-circle"></i> LIVE</span>
                  </div>
                  <h4 style="font-size:1.05rem; font-weight:800; margin-bottom:0.6rem; color:#fff;">${this.escapeHTML(r.topic)}</h4>
                  <div style="display:flex; align-items:center; gap:0.6rem; margin-bottom:1rem;">
                    <img src="${hostAvatar}" class="avatar" style="width:28px; height:28px;">
                    <span style="font-size:0.8rem; color:var(--text-dim);">Hosted by <b style="color:var(--text-main);">${this.escapeHTML(r.host_name)}</b></span>
                  </div>
                  <button class="btn btn-primary btn-block" style="padding:0.6rem; font-weight:700; border-radius:var(--radius-md);" onclick="app.joinVoiceRoom(${r.id}, '${this.escapeHTML(r.topic)}')">
                    <i class="fa-solid fa-headphones"></i> Tune In & Chat
                  </button>
                </div>
              `;
            }).join('')}
          </div>
        `}
      `;
    } catch (err) {
      area.innerHTML = `<div class="empty-state"><p style="color:var(--danger)">Failed to load live huddles: ${this.escapeHTML(err.message)}</p></div>`;
    }
  },

  openEditConnectProfileModal() {
    if (!state.currentUser) return this.openAuthModal('login');
    const modal = document.getElementById('editConnectProfileModal');
    if (!modal) return;

    document.getElementById('connVibeStatus').value = state.currentUser.vibe_status || '';
    document.getElementById('connInterests').value = state.currentUser.interests || '';
    document.getElementById('connCity').value = state.currentUser.city || '';
    document.getElementById('connLookingFor').value = state.currentUser.looking_for || 'friends';

    modal.style.display = 'flex';
  },

  closeEditConnectProfileModal() {
    const modal = document.getElementById('editConnectProfileModal');
    if (modal) modal.style.display = 'none';
  },

  appendInterestTag(tag) {
    const input = document.getElementById('connInterests');
    if (!input) return;
    const current = input.value.split(',').map(s => s.trim()).filter(Boolean);
    if (!current.includes(tag)) {
      current.push(tag);
      input.value = current.join(', ');
    }
  },

  async handleSaveConnectProfile(e) {
    e.preventDefault();
    if (!state.currentUser) return;

    const vibe_status = document.getElementById('connVibeStatus').value.trim();
    const interests = document.getElementById('connInterests').value.trim();
    const city = document.getElementById('connCity').value.trim();
    const looking_for = document.getElementById('connLookingFor').value;

    try {
      const data = await api('/connect/profile', {
        method: 'PUT',
        body: JSON.stringify({ vibe_status, interests, city, looking_for })
      });

      state.currentUser = { ...state.currentUser, ...data.profile };
      localStorage.setItem('zest_user', JSON.stringify(state.currentUser));

      this.closeEditConnectProfileModal();
      this.toast('Connecting profile updated! ✨');
      this.showConnectHub(state.activeConnectTab || 'matches');
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  openCreateVoiceRoomModal() {
    if (!state.currentUser) return this.openAuthModal('login');
    const modal = document.getElementById('createVoiceRoomModal');
    if (modal) {
      document.getElementById('voiceRoomTopic').value = '';
      modal.style.display = 'flex';
    }
  },

  closeCreateVoiceRoomModal() {
    const modal = document.getElementById('createVoiceRoomModal');
    if (modal) modal.style.display = 'none';
  },

  async handleCreateVoiceRoom(e) {
    e.preventDefault();
    if (!state.currentUser) return;

    const topic = document.getElementById('voiceRoomTopic').value.trim();
    const category = document.getElementById('voiceRoomCategory').value;

    if (!topic) {
      return this.toast('Please provide a room topic', true);
    }

    try {
      const res = await api('/connect/rooms', {
        method: 'POST',
        body: JSON.stringify({ topic, category })
      });

      this.closeCreateVoiceRoomModal();
      this.toast('Live Huddle launched! 🎙️');
      this.showConnectHub('huddles');
    } catch (err) {
      this.toast(err.message, true);
    }
  },

  joinVoiceRoom(roomId, topic) {
    this.toast(`Connected to "${topic}" audio stream 🎧`);
  },

  toast(message, isError = false) {
    const toast = document.getElementById('toast');
    toast.innerHTML = `<i class="fa-solid ${isError ? 'fa-triangle-exclamation' : 'fa-circle-check'}" style="color:${isError ? 'var(--danger)' : 'var(--success)'}"></i> <span>${this.escapeHTML(message)}</span>`;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 3500);
  },

  escapeHTML(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
};

// Start application
window.addEventListener('DOMContentLoaded', () => {
  app.init();

  // Close search dropdown when clicking outside
  document.addEventListener('click', (e) => {
    const searchBar = document.querySelector('.search-bar');
    const dropdown = document.getElementById('searchDropdown');
    if (searchBar && dropdown && !searchBar.contains(e.target)) {
      dropdown.style.display = 'none';
    }
  });
});
