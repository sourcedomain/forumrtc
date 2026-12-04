(() => {
  'use strict';

  const STORAGE_KEY = 'forumrtc';
  const IDENTITY_DB = 'forumrtc-identity';
  const IDENTITY_STORE = 'keys';
  const DEFAULT_TOPICS = [
    { id: 'course', name: 'Course', description: '', icon: '' },
    { id: 'discussion', name: 'Discussion', description: '', icon: '' },
    { id: 'topic', name: 'Topic', description: '', icon: '' }
  ];
  const $ = (selector) => document.querySelector(selector);
  const makeId = () => globalThis.crypto?.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let identity;
  let identityKeys;
  let publicJwk;
  let profile;
  let toastTimer;
  let state = loadState();
  let activeTopic = state.topics[0]?.id || 'course';
  const peers = new Set();
  let pendingRtcPeer = null;

  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (saved && Array.isArray(saved.topics) && Array.isArray(saved.posts)) {
        return { topics: saved.topics, posts: saved.posts, votes: Array.isArray(saved.votes) ? saved.votes : [] };
      }
    } catch (_) {}
    return { topics: DEFAULT_TOPICS.map(topic => ({ ...topic })), posts: [], votes: [] };
  }

  function persist() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function openIdentityDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(IDENTITY_DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(IDENTITY_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function identityTransaction(db, mode, action) {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(IDENTITY_STORE, mode);
      const request = action(transaction.objectStore(IDENTITY_STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async function initIdentity() {
    if (!isSecureContext || !crypto?.subtle || !globalThis.indexedDB) {
      throw new Error('Secure context and Web Crypto are required for signed profiles.');
    }

    const db = await openIdentityDb();
    identityKeys = await identityTransaction(db, 'readonly', store => store.get('signing-key'));
    if (!identityKeys) {
      identityKeys = await crypto.subtle.generateKey(
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['sign', 'verify']
      );
      await identityTransaction(db, 'readwrite', store => store.put(identityKeys, 'signing-key'));
    }

    publicJwk = await crypto.subtle.exportKey('jwk', identityKeys.publicKey);
    const fingerprint = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify(publicJwk))
    );
    identity = `fr_${toBase64Url(new Uint8Array(fingerprint))}`;
    localStorage.setItem('forumid', identity);

    try {
      profile = JSON.parse(localStorage.getItem('forumrtc-profile')) || {};
    } catch (_) {
      profile = {};
    }
    profile = {
      name: typeof profile.name === 'string' ? profile.name.slice(0, 40) : '',
      bio: typeof profile.bio === 'string' ? profile.bio.slice(0, 160) : ''
    };
  }

  function toBase64Url(bytes) {
    let binary = '';
    bytes.forEach(byte => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) {
      throw new Error('Invalid signature encoding.');
    }
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(normalized + '='.repeat((4 - normalized.length % 4) % 4)), char => char.charCodeAt(0));
  }

  function canonicalPost(post) {
    return JSON.stringify({
      id: post.id,
      topicId: post.topicId,
      text: post.text,
      author: post.author,
      authorName: post.authorName,
      createdAt: post.createdAt,
      publicKey: post.publicKey
    });
  }

  async function signPost(post) {
    post.publicKey = publicJwk;
    post.signature = toBase64Url(await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      identityKeys.privateKey,
      new TextEncoder().encode(canonicalPost(post))
    ));
    return post;
  }

  async function verifyPost(post) {
    try {
      if (!post || typeof post.id !== 'string' || typeof post.topicId !== 'string'
        || typeof post.text !== 'string' || post.text.length > 1200
        || typeof post.author !== 'string' || typeof post.authorName !== 'string'
        || typeof post.createdAt !== 'number' || !post.publicKey || typeof post.signature !== 'string') return false;
      const key = await crypto.subtle.importKey(
        'jwk', post.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']
      );
      const fingerprint = await crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(JSON.stringify(post.publicKey))
      );
      if (post.author !== `fr_${toBase64Url(new Uint8Array(fingerprint))}`) return false;
      return crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64Url(post.signature),
        new TextEncoder().encode(canonicalPost(post))
      );
    } catch (_) {
      return false;
    }
  }

  function canonicalVote(vote) {
    return JSON.stringify({
      id: vote.id,
      postId: vote.postId,
      author: vote.author,
      value: vote.value,
      createdAt: vote.createdAt,
      publicKey: vote.publicKey
    });
  }

  async function signVote(vote) {
    vote.publicKey = publicJwk;
    vote.signature = toBase64Url(await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      identityKeys.privateKey,
      new TextEncoder().encode(canonicalVote(vote))
    ));
    return vote;
  }

  async function verifyVote(vote) {
    try {
      if (!vote || typeof vote.id !== 'string' || typeof vote.postId !== 'string'
        || typeof vote.author !== 'string' || ![0, 1].includes(vote.value)
        || typeof vote.createdAt !== 'number' || !vote.publicKey || typeof vote.signature !== 'string') return false;
      const key = await crypto.subtle.importKey(
        'jwk', vote.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']
      );
      const fingerprint = await crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(JSON.stringify(vote.publicKey))
      );
      if (vote.author !== `fr_${toBase64Url(new Uint8Array(fingerprint))}`) return false;
      return crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' }, key, fromBase64Url(vote.signature),
        new TextEncoder().encode(canonicalVote(vote))
      );
    } catch (_) {
      return false;
    }
  }

  function addInterface() {
    const actions = $('.top-actions');
    if (!actions) return;
    const profileButton = document.createElement('button');
    profileButton.type = 'button';
    profileButton.className = 'button button-secondary';
    profileButton.id = 'profile-button';
    profileButton.textContent = 'Profile';
    profileButton.addEventListener('click', openProfile);
    actions.prepend(profileButton);

    const dialog = document.createElement('dialog');
    dialog.id = 'profile-dialog';
    dialog.className = 'dialog small-dialog';
    dialog.innerHTML = `
      <form method="dialog"><button class="dialog-close" value="close" aria-label="Close">Close</button></form>
      <div class="dialog-kicker">YOUR PROFILE</div>
      <h2>Edit profile</h2>
      <p class="profile-id"></p>
      <label class="field-label" for="profile-name">Display name</label>
      <input class="text-input" id="profile-name" maxlength="40" autocomplete="name">
      <label class="field-label" for="profile-bio">About</label>
      <textarea class="text-input profile-bio" id="profile-bio" maxlength="160" rows="3"></textarea>
      <button class="button button-primary full-button" id="save-profile" type="button">Save profile</button>
      <p class="dialog-hint">Your profile ID is derived from your signing key. Keep this browser's site data to retain it.</p>`;
    document.body.append(dialog);
    $('#save-profile').addEventListener('click', saveProfile);

    const style = document.createElement('style');
    style.textContent = `
      :root { --ink:#272727; --muted:#707070; --line:#ddddda; --paper:#f7f7f5; --white:#fff; --green:#555555; --mint:#eeeeec; --peach:#eeeeec; --yellow:#777777; }
      body, button, input, textarea { letter-spacing:normal; }
      .brand-mark,.button-primary,.avatar,.network-indicator i.online { background:#555555;color:#fff; }
      .button-primary:hover,.icon-button:hover,.topic-link.active,.reaction.selected { background:#eeeeec;color:#333; }
      .topic-link.active { background:#eeeeec;color:#333; }
      .reaction.selected { border-color:#777; }
      .profile-id{overflow-wrap:anywhere;color:var(--muted);font:11px ui-monospace,monospace}.profile-bio{display:block;resize:vertical;min-height:72px}
      .discussion-card{letter-spacing:normal}
      .vote-button{display:inline-flex;align-items:center;gap:7px;margin-top:2px;padding:5px 9px;border:1px solid var(--line);border-radius:999px;background:#fff;color:#555;font-size:11px;cursor:pointer}
      .vote-button:hover,.vote-button.selected{border-color:#777;background:#eeeeec;color:#333}
    `;
    document.head.append(style);
  }

  function openProfile() {
    $('.profile-id').textContent = `forumid: ${identity}`;
    $('#profile-name').value = profile.name;
    $('#profile-bio').value = profile.bio;
    $('#profile-dialog').showModal();
  }

  function saveProfile() {
    profile.name = $('#profile-name').value.trim().slice(0, 40);
    profile.bio = $('#profile-bio').value.trim().slice(0, 160);
    localStorage.setItem('forumrtc-profile', JSON.stringify(profile));
    $('#profile-button').textContent = profile.name || 'Profile';
    $('#profile-dialog').close();
    showToast('Profile saved');
  }

  function showToast(message) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), 2600);
  }

  function render() {
    const topics = state.topics;
    if (!topics.some(topic => topic.id === activeTopic)) activeTopic = topics[0]?.id;
    const current = topics.find(topic => topic.id === activeTopic);
    $('#topic-list').replaceChildren();
    topics.forEach(topic => {
      const button = document.createElement('button');
      button.className = `topic-link${topic.id === activeTopic ? ' active' : ''}`;
      button.type = 'button';
      const name = document.createElement('span');
      name.textContent = topic.name;
      const count = document.createElement('span');
      count.className = 'topic-count';
      count.textContent = state.posts.filter(post => post.topicId === topic.id).length || '';
      button.append(name, count);
      button.addEventListener('click', () => { activeTopic = topic.id; render(); });
      $('#topic-list').append(button);
    });
    if (!current) return;
    $('#topic-eyebrow').textContent = 'TOPIC';
    $('#topic-title').textContent = current.name;
    $('#topic-description').textContent = current.description || '';
    const posts = state.posts.filter(post => post.topicId === activeTopic).sort((a, b) => b.createdAt - a.createdAt);
    $('#discussion-count').textContent = `${posts.length} ${posts.length === 1 ? 'discussion' : 'discussions'}`;
    const list = $('#discussion-list');
    list.replaceChildren();
    if (!posts.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      const title = document.createElement('strong');
      const description = document.createElement('span');
      description.textContent = 'Start a discussion';
      empty.append(title, description);
      list.append(empty);
    }
    posts.forEach(post => list.append(createPostCard(post)));
    updateRtcPeers();
  }

  function createPostCard(post) {
    const card = document.createElement('article');
    card.className = 'discussion-card';
    const meta = document.createElement('div');
    meta.className = 'post-meta';
    const avatar = document.createElement('span');
    avatar.className = 'avatar';
    avatar.textContent = post.author === identity ? (profile.name[0] || 'Y').toUpperCase() : (post.authorName[0] || 'P').toUpperCase();
    const author = document.createElement('strong');
    author.textContent = post.author === identity ? (profile.name || 'You') : (post.authorName || 'A peer');
    const time = document.createElement('span');
    time.textContent = timeAgo(post.createdAt);
    meta.append(avatar, author, time);
    const text = document.createElement('p');
    text.className = 'post-text';
    text.textContent = String(post.text ?? '');

    const vote = state.votes.find(item => item.postId === post.id && item.author === identity);
    const count = state.votes.filter(item => item.postId === post.id && item.value === 1).length;
    const voteButton = document.createElement('button');
    voteButton.type = 'button';
    voteButton.className = `vote-button${vote?.value === 1 ? ' selected' : ''}`;
    voteButton.setAttribute('aria-pressed', vote?.value === 1 ? 'true' : 'false');
    voteButton.textContent = `Vote · ${count}`;
    voteButton.addEventListener('click', () => toggleVote(post.id));

    card.append(meta, text, voteButton);
    return card;
  }

  async function toggleVote(postId) {
    if (!state.posts.some(post => post.id === postId)) return;
    const existingIndex = state.votes.findIndex(vote => vote.postId === postId && vote.author === identity);
    const existing = existingIndex >= 0 ? state.votes[existingIndex] : null;
    const nextValue = existing?.value === 1 ? 0 : 1;
    const vote = {
      id: existing?.id || makeId(), postId, author: identity,
      value: nextValue, createdAt: Date.now()
    };
    try {
      await signVote(vote);
      if (existingIndex >= 0) state.votes[existingIndex] = vote;
      else state.votes.push(vote);
      if (state.votes.length > 1000) state.votes.splice(0, state.votes.length - 1000);
      persist();
      render();
      broadcastState();
      showToast(nextValue ? 'Vote added' : 'Vote removed');
    } catch (error) {
      showToast(error.message || 'Could not sign vote');
    }
  }

  function timeAgo(timestamp) {
    const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `${days}d ago`;
    return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function validTopic(topic) {
    return topic && typeof topic.id === 'string' && topic.id.length <= 100
      && typeof topic.name === 'string' && topic.name.length > 0 && topic.name.length <= 36
      && typeof topic.description === 'string' && topic.description.length <= 160;
  }

  async function mergeState(incoming) {
    if (!incoming || !Array.isArray(incoming.topics) || !Array.isArray(incoming.posts)
      || incoming.topics.length > 100 || incoming.posts.length > 500
      || (incoming.votes && (!Array.isArray(incoming.votes) || incoming.votes.length > 1000))) {
      throw new Error('Invalid peer state.');
    }
    let changed = false;
    for (const topic of incoming.topics) {
      if (!validTopic(topic)) throw new Error('Invalid topic received.');
      const existing = state.topics.find(item => item.id === topic.id);
      if (!existing) { state.topics.push(topic); changed = true; }
      else if (topic.updatedAt && topic.updatedAt > (existing.updatedAt || 0)) {
        Object.assign(existing, topic);
        changed = true;
      }
    }
    for (const post of incoming.posts) {
      if (!await verifyPost(post)) throw new Error('Unsigned or invalid post received.');
      if (!state.topics.some(topic => topic.id === post.topicId)) throw new Error('Post references an unknown topic.');
      if (!state.posts.some(item => item.id === post.id)) { state.posts.push(post); changed = true; }
    }
    for (const vote of incoming.votes || []) {
      if (!await verifyVote(vote)) throw new Error('Unsigned or invalid vote received.');
      if (!state.posts.some(post => post.id === vote.postId)) throw new Error('Vote references an unknown post.');
      const existing = state.votes.find(item => item.author === vote.author && item.postId === vote.postId);
      if (!existing) { state.votes.push(vote); changed = true; }
      else if (vote.createdAt > existing.createdAt) { Object.assign(existing, vote); changed = true; }
    }
    if (state.posts.length > 500) state.posts.sort((a, b) => b.createdAt - a.createdAt).length = 500;
    if (state.votes.length > 1000) state.votes.sort((a, b) => b.createdAt - a.createdAt).length = 1000;
    if (changed) { persist(); render(); }
    return changed;
  }

  function broadcastState() {
    const payload = JSON.stringify({ type: 'state', state });
    for (const peer of peers) {
      if (peer.readyState === 'open' && payload.length <= 65536) {
        try { peer.send(payload); } catch (_) { peer.close(); }
      }
    }
  }

  function updateRtcPeers() {
    const count = [...peers].filter(peer => peer.readyState === 'open').length;
    $('#peer-count').textContent = count ? `${count} RTC online` : 'start a discussion';
    $('#network-dot').classList.toggle('online', count > 0);
  }

  function registerPeer(channel) {
    if (channel.label !== 'forumrtc-v1') { channel.close(); return; }
    peers.add(channel);
    channel.onopen = () => {
      updateRtcPeers();
      channel.send(JSON.stringify({ type: 'state', state }));
      showToast('Verified RTC peer connected');
    };
    channel.onmessage = async event => {
      try {
        if (typeof event.data !== 'string' || event.data.length > 65536) throw new Error('Message too large.');
        const message = JSON.parse(event.data);
        if (!message || message.type !== 'state') throw new Error('Unexpected RTC message.');
        await mergeState(message.state);
        channel.send(JSON.stringify({ type: 'state', state }));
      } catch (_) {
        channel.close();
        showToast('RTC peer rejected: invalid or unsigned data');
      }
    };
    channel.onclose = () => { peers.delete(channel); updateRtcPeers(); };
    channel.onerror = () => updateRtcPeers();
  }

  async function waitForIce(pc) {
    if (pc.iceGatheringState === 'complete') return;
    await new Promise(resolve => {
      const timeout = setTimeout(done, 12000);
      function done() { clearTimeout(timeout); pc.removeEventListener('icegatheringstatechange', check); resolve(); }
      function check() { if (pc.iceGatheringState === 'complete') done(); }
      pc.addEventListener('icegatheringstatechange', check);
    });
  }

  function encodeSignal(description) {
    return toBase64Url(new TextEncoder().encode(JSON.stringify({ type: description.type, sdp: description.sdp })));
  }

  function decodeSignal(code) {
    if (typeof code !== 'string' || code.length > 24000 || !/^[A-Za-z0-9_-]+$/.test(code.trim())) {
      throw new Error('RTC code is invalid or too long.');
    }
    const value = JSON.parse(new TextDecoder().decode(fromBase64Url(code.trim())));
    if (!value || Object.keys(value).sort().join(',') !== 'sdp,type'
      || !['offer', 'answer'].includes(value.type) || typeof value.sdp !== 'string'
      || value.sdp.length > 16000 || !value.sdp.startsWith('v=0')) {
      throw new Error('RTC code did not pass strict validation.');
    }
    return value;
  }

  function ensureRtcAvailable() {
    if (!isSecureContext || typeof RTCPeerConnection !== 'function') {
      throw new Error('RTC requires a secure context and WebRTC support.');
    }
  }

  const rtcConfig = { iceServers: [], bundlePolicy: 'max-bundle' };

  async function createInvite() {
    try {
      ensureRtcAvailable();
      $('#rtc-status').textContent = 'Creating a host-only RTC invite…';
      const pc = new RTCPeerConnection(rtcConfig);
      pendingRtcPeer = pc;
      const channel = pc.createDataChannel('forumrtc-v1', { negotiated: false });
      registerPeer(channel);
      await pc.setLocalDescription(await pc.createOffer());
      await waitForIce(pc);
      $('#signal-output').value = encodeSignal(pc.localDescription);
      $('#signal-output-wrap').hidden = false;
      $('#rtc-status').textContent = 'Share this RTC code directly with the intended peer.';
    } catch (error) {
      $('#rtc-status').textContent = error.message || 'Could not create RTC invite.';
    }
  }

  async function respondToInvite() {
    try {
      ensureRtcAvailable();
      const offer = decodeSignal($('#signal-input').value);
      if (offer.type !== 'offer') throw new Error('An offer is required.');
      $('#rtc-status').textContent = 'Validating RTC offer…';
      const pc = new RTCPeerConnection(rtcConfig);
      pc.ondatachannel = event => registerPeer(event.channel);
      await pc.setRemoteDescription(offer);
      await pc.setLocalDescription(await pc.createAnswer());
      await waitForIce(pc);
      $('#signal-output').value = encodeSignal(pc.localDescription);
      $('#signal-output-wrap').hidden = false;
      $('#rtc-status').textContent = 'Share this answer directly with the offer creator.';
    } catch (error) {
      $('#rtc-status').textContent = error.message || 'Could not accept RTC offer.';
    }
  }

  async function finishRtcSetup() {
    try {
      ensureRtcAvailable();
      const answer = decodeSignal($('#signal-input').value);
      if (answer.type !== 'answer') throw new Error('An answer is required.');
      if (!pendingRtcPeer) throw new Error('Create an invite on this page first.');
      await pendingRtcPeer.setRemoteDescription(answer);
      $('#rtc-status').textContent = 'RTC answer accepted; verifying peer data…';
    } catch (error) {
      $('#rtc-status').textContent = error.message || 'Could not finish RTC setup.';
    }
  }

  function bindEvents() {
    $('#make-offer-button').addEventListener('click', createInvite);
    $('#accept-offer-button').addEventListener('click', respondToInvite);
    $('#accept-answer-button').addEventListener('click', finishRtcSetup);
    $('#copy-code-button')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText($('#signal-output').value); showToast('RTC code copied'); }
      catch (_) { $('#signal-output').select(); document.execCommand('copy'); showToast('RTC code copied'); }
    });
    $('#rtc-button').addEventListener('click', () => $('#rtc-dialog').showModal());
    $('#share-topic-button').addEventListener('click', () => {
      const url = new URL(location.href);
      url.hash = `topic=${encodeURIComponent(activeTopic)}`;
      if (navigator.share) navigator.share({ title: `${state.topics.find(topic => topic.id === activeTopic)?.name} on forumRTC`, url: url.href }).catch(() => {});
      else navigator.clipboard?.writeText(url.href).then(() => showToast('Topic link copied')).catch(() => {});
    });
    $('#add-topic-button').addEventListener('click', () => $('#topic-dialog').showModal());
    $('#topic-form').addEventListener('submit', event => {
      event.preventDefault();
      const name = $('#new-topic-name').value.trim();
      if (!name) return;
      const topic = { id: makeId(), name: name.slice(0, 36), description: $('#new-topic-description').value.trim().slice(0, 160), icon: '', updatedAt: Date.now() };
      state.topics.push(topic);
      activeTopic = topic.id;
      persist();
      render();
      broadcastState();
      $('#topic-dialog').close();
      event.target.reset();
    });
    $('#post-form').addEventListener('submit', async event => {
      event.preventDefault();
      const submit = event.submitter;
      const text = $('#post-input').value.trim();
      if (!text) return;
      if (submit) submit.disabled = true;
      try {
        const post = {
          id: makeId(), topicId: activeTopic, text: text.slice(0, 1200), author: identity,
          authorName: profile.name || 'Anonymous', createdAt: Date.now()
        };
        await signPost(post);
        state.posts.push(post);
        persist();
        render();
        broadcastState();
        $('#post-input').value = '';
      } catch (error) {
        showToast(error.message || 'Could not sign post');
      } finally {
        if (submit) submit.disabled = false;
      }
    });
  }

  async function start() {
    try {
      await initIdentity();
      addInterface();
      bindEvents();
      $('#profile-button').textContent = profile.name || 'Profile';
      if (location.hash.startsWith('#topic=')) {
        try {
          const id = decodeURIComponent(location.hash.slice(7));
          if (state.topics.some(topic => topic.id === id)) activeTopic = id;
        } catch (_) {}
      }
      render();
    } catch (error) {
      const status = $('#rtc-status');
      if (status) status.textContent = error.message || 'Could not initialize signed identity.';
      showToast('Signed identity unavailable. Use HTTPS and a supported browser.');
    }
  }

  start();
})();
