(() => {
  'use strict';
  const STORAGE_KEY = 'commonplace-forum-v1';
  const EMOJIS = ['❤️', '👍', '😂', '💡', '🌱'];
  const DEFAULT_TOPICS = [
    { id: 'welcome', name: 'Welcome', description: 'Introductions, questions, and a little bit of everything.', icon: '☀' },
    { id: 'ideas', name: 'Ideas & making', description: 'Things you’re building, dreaming up, or figuring out.', icon: '✳' },
    { id: 'off-topic', name: 'Off topic', description: 'The other things on your mind.', icon: '☁' }
  ];
  const $ = (selector) => document.querySelector(selector);
  const makeId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const identity = getIdentity();
  let toastTimer;
  let state = loadState();
  let activeTopic = state.topics[0]?.id || 'welcome';
  const peers = new Set();

  function getIdentity() {
    let value = localStorage.getItem('commonplace-peer-id');
    if (!value) { value = makeId(); localStorage.setItem('commonplace-peer-id', value); }
    return value;
  }
  function loadState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (saved && Array.isArray(saved.topics) && Array.isArray(saved.posts)) return saved;
    } catch (_) { /* Start with a clean local forum. */ }
    return { topics: DEFAULT_TOPICS.map(topic => ({ ...topic })), posts: [] };
  }
  function persist() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
  function showToast(message) {
    const el = $('#toast'); el.textContent = message; el.classList.add('visible');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('visible'), 2600);
  }
  function escapeText(text) { return String(text ?? ''); }
  function render() {
    const topics = state.topics;
    if (!topics.some(topic => topic.id === activeTopic)) activeTopic = topics[0]?.id;
    const current = topics.find(topic => topic.id === activeTopic);
    $('#topic-list').replaceChildren();
    topics.forEach(topic => {
      const button = document.createElement('button'); button.className = `topic-link${topic.id === activeTopic ? ' active' : ''}`; button.type = 'button';
      const icon = document.createElement('span'); icon.className = 'topic-icon'; icon.textContent = topic.icon || '✳';
      const name = document.createElement('span'); name.textContent = topic.name;
      const count = document.createElement('span'); count.className = 'topic-count'; count.textContent = state.posts.filter(post => post.topicId === topic.id).length || '';
      button.append(icon, name, count); button.addEventListener('click', () => { activeTopic = topic.id; render(); }); $('#topic-list').append(button);
    });
    if (!current) return;
    $('#topic-eyebrow').textContent = 'TOPIC'; $('#topic-title').textContent = current.name; $('#topic-description').textContent = current.description || 'A space for conversation.';
    const posts = state.posts.filter(post => post.topicId === activeTopic).sort((a, b) => b.createdAt - a.createdAt);
    $('#discussion-count').textContent = `${posts.length} ${posts.length === 1 ? 'discussion' : 'discussions'}`;
    const list = $('#discussion-list'); list.replaceChildren();
    if (!posts.length) {
      const empty = document.createElement('div'); empty.className = 'empty-state';
      const icon = document.createElement('div'); icon.className = 'empty-icon'; icon.textContent = '✳';
      const title = document.createElement('strong'); title.textContent = 'A fresh page';
      const description = document.createElement('span'); description.textContent = 'Start a discussion and invite someone to join in.';
      empty.append(icon, title, description); list.append(empty);
    }
    posts.forEach(post => list.append(createPostCard(post)));
    updatePeerCount();
  }
  function createPostCard(post) {
    const card = document.createElement('article'); card.className = 'discussion-card';
    const meta = document.createElement('div'); meta.className = 'post-meta';
    const avatar = document.createElement('span'); avatar.className = 'avatar'; avatar.textContent = post.author === identity ? 'Y' : 'P';
    const author = document.createElement('strong'); author.textContent = post.author === identity ? 'You' : 'A peer';
    const time = document.createElement('span'); time.textContent = timeAgo(post.createdAt);
    meta.append(avatar, author, time);
    const text = document.createElement('p'); text.className = 'post-text'; text.textContent = escapeText(post.text);
    const reactions = document.createElement('div'); reactions.className = 'reactions';
    for (const emoji of EMOJIS) {
      const users = post.reactions?.[emoji] || [];
      if (!users.length) continue;
      const button = document.createElement('button'); button.type = 'button'; button.className = `reaction${users.includes(identity) ? ' selected' : ''}`;
      button.textContent = `${emoji} ${users.length}`; button.title = 'React';
      button.addEventListener('click', () => toggleReaction(post.id, emoji)); reactions.append(button);
    }
    const add = document.createElement('button'); add.type = 'button'; add.className = 'reaction-picker'; add.textContent = '+'; add.title = 'Add a reaction'; add.setAttribute('aria-label', 'Add a reaction');
    add.addEventListener('click', () => chooseReaction(post.id)); reactions.append(add);
    card.append(meta, text, reactions); return card;
  }
  function timeAgo(timestamp) {
    const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
    if (minutes < 1) return 'just now'; if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60); if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24); if (days < 7) return `${days}d ago`;
    return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function toggleReaction(postId, emoji) {
    const post = state.posts.find(item => item.id === postId); if (!post) return;
    post.reactions ||= {}; post.reactions[emoji] ||= [];
    const index = post.reactions[emoji].indexOf(identity);
    if (index >= 0) post.reactions[emoji].splice(index, 1); else post.reactions[emoji].push(identity);
    persist(); render(); broadcastState();
  }
  function chooseReaction(postId) {
    const selection = prompt(`Choose a reaction: ${EMOJIS.join('  ')}`);
    if (EMOJIS.includes(selection)) toggleReaction(postId, selection);
  }
  function mergeState(incoming) {
    if (!incoming || !Array.isArray(incoming.topics) || !Array.isArray(incoming.posts)) return false;
    let changed = false;
    for (const topic of incoming.topics) {
      if (!topic || typeof topic.id !== 'string' || typeof topic.name !== 'string') continue;
      const existing = state.topics.find(item => item.id === topic.id);
      if (!existing) { state.topics.push(topic); changed = true; }
      else if (topic.updatedAt && topic.updatedAt > (existing.updatedAt || 0)) { Object.assign(existing, topic); changed = true; }
    }
    for (const incomingPost of incoming.posts) {
      if (!incomingPost || typeof incomingPost.id !== 'string' || typeof incomingPost.text !== 'string' || incomingPost.text.length > 1200) continue;
      const existing = state.posts.find(item => item.id === incomingPost.id);
      if (!existing) { state.posts.push({ ...incomingPost, reactions: incomingPost.reactions || {} }); changed = true; continue; }
      existing.reactions ||= {};
      for (const [emoji, ids] of Object.entries(incomingPost.reactions || {})) {
        if (!Array.isArray(ids)) continue;
        existing.reactions[emoji] ||= [];
        for (const id of ids) if (!existing.reactions[emoji].includes(id)) { existing.reactions[emoji].push(id); changed = true; }
      }
    }
    if (state.posts.length > 500) state.posts.sort((a, b) => b.createdAt - a.createdAt).length = 500;
    if (changed) { persist(); render(); }
    return changed;
  }
  function broadcastState() {
    const payload = JSON.stringify({ type: 'state', state });
    for (const peer of peers) if (peer.readyState === 'open') { try { peer.send(payload); } catch (_) {} }
  }
  function updatePeerCount() {
    const count = [...peers].filter(peer => peer.readyState === 'open').length;
    $('#peer-count').textContent = count ? `${count} ${count === 1 ? 'peer' : 'peers'} connected` : 'Only you';
    $('#network-dot').classList.toggle('online', count > 0);
  }
  function registerPeer(channel) {
    peers.add(channel);
    channel.onopen = () => { updatePeerCount(); channel.send(JSON.stringify({ type: 'state', state })); showToast('Peer connected — forum synced'); };
    channel.onmessage = event => {
      try { const message = JSON.parse(event.data); if (message.type === 'state') { mergeState(message.state); channel.send(JSON.stringify({ type: 'state', state })); } }
      catch (_) { /* Ignore malformed peer messages. */ }
    };
    channel.onclose = () => { peers.delete(channel); updatePeerCount(); };
    channel.onerror = () => updatePeerCount();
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
    const bytes = new TextEncoder().encode(JSON.stringify({ type: description.type, sdp: description.sdp }));
    let binary = ''; bytes.forEach(byte => binary += String.fromCharCode(byte));
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function decodeSignal(code) {
    const normalized = code.trim().replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!['offer', 'answer'].includes(value.type) || typeof value.sdp !== 'string') throw new Error('That code does not look valid.');
    return value;
  }
  const rtcConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
  async function createInvite() {
    try {
      $('#connection-status').textContent = 'Gathering connection details… this can take a few seconds.';
      const pc = new RTCPeerConnection(rtcConfig); const channel = pc.createDataChannel('commonplace'); registerPeer(channel);
      await pc.setLocalDescription(await pc.createOffer()); await waitForIce(pc);
      $('#signal-output').value = encodeSignal(pc.localDescription); $('#signal-output-wrap').hidden = false;
      $('#connection-status').textContent = 'Send this invite code to your peer. When they reply, paste their response code above and choose “Finish connection”.';
    } catch (error) { $('#connection-status').textContent = error.message || 'Could not create an invite.'; }
  }
  async function respondToInvite() {
    try {
      const offer = decodeSignal($('#signal-input').value); if (offer.type !== 'offer') throw new Error('This is a response code. Use “Finish connection” instead.');
      $('#connection-status').textContent = 'Preparing your response…';
      const pc = new RTCPeerConnection(rtcConfig); pc.ondatachannel = event => registerPeer(event.channel);
      await pc.setRemoteDescription(offer); await pc.setLocalDescription(await pc.createAnswer()); await waitForIce(pc);
      $('#signal-output').value = encodeSignal(pc.localDescription); $('#signal-output-wrap').hidden = false;
      $('#connection-status').textContent = 'Send this response code back to the person who invited you.';
    } catch (error) { $('#connection-status').textContent = error.message || 'Could not respond to that invite.'; }
  }
  async function finishConnection() {
    try {
      const answer = decodeSignal($('#signal-input').value); if (answer.type !== 'answer') throw new Error('This is an invite code. Choose “Respond to invite” instead.');
      const pc = [...peers].find(peer => peer.connection?.signalingState === 'have-local-offer');
      if (!pc) throw new Error('No pending invite on this page. Create an invite first, then paste its response.');
      await pc.connection.setRemoteDescription(answer); $('#connection-status').textContent = 'Response accepted — connecting…';
    } catch (error) { $('#connection-status').textContent = error.message || 'Could not finish the connection.'; }
  }
  // Keep the initiating RTCPeerConnection associated with its channel for answer application.
  const originalRegisterPeer = registerPeer;
  registerPeer = function(channel, connection) { if (connection) channel.connection = connection; originalRegisterPeer(channel); };
  $('#make-offer-button').addEventListener('click', createInvite);
  $('#accept-offer-button').addEventListener('click', respondToInvite);
  $('#accept-answer-button').addEventListener('click', finishConnection);
  $('#copy-code-button').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#signal-output').value); showToast('Connection code copied'); }
    catch (_) { $('#signal-output').select(); document.execCommand('copy'); showToast('Connection code copied'); }
  });
  $('#connect-button').addEventListener('click', () => $('#connection-dialog').showModal());
  $('#share-topic-button').addEventListener('click', () => {
    const url = new URL(location.href); url.hash = `topic=${encodeURIComponent(activeTopic)}`;
    if (navigator.share) navigator.share({ title: `${state.topics.find(topic => topic.id === activeTopic)?.name} — Commonplace`, url: url.href }).catch(() => {});
    else { navigator.clipboard?.writeText(url.href).then(() => showToast('Topic link copied')).catch(() => showToast('Copy this page URL to share the topic')); }
  });
  $('#add-topic-button').addEventListener('click', () => $('#topic-dialog').showModal());
  $('#topic-form').addEventListener('submit', event => {
    event.preventDefault(); const name = $('#new-topic-name').value.trim(); if (!name) return;
    const topic = { id: makeId(), name, description: $('#new-topic-description').value.trim() || 'A space for conversation.', icon: '✳', updatedAt: Date.now() };
    state.topics.push(topic); activeTopic = topic.id; persist(); render(); broadcastState(); $('#topic-dialog').close(); event.target.reset();
  });
  $('#post-form').addEventListener('submit', event => {
    event.preventDefault(); const text = $('#post-input').value.trim(); if (!text) return;
    state.posts.push({ id: makeId(), topicId: activeTopic, text, author: identity, createdAt: Date.now(), reactions: {} });
    persist(); render(); broadcastState(); $('#post-input').value = '';
  });
  if (location.hash.startsWith('#topic=')) { const id = decodeURIComponent(location.hash.slice(7)); if (state.topics.some(topic => topic.id === id)) activeTopic = id; }
  render();
})();
