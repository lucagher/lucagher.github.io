(() => {
  const element = (id) => document.getElementById(id);
  const signIn = element('sign-in');
  const dashboard = element('dashboard');
  const loginForm = element('login-form');
  const loginButton = loginForm.querySelector('button');
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  const accountRole = element('account-role');
  const leaderboard = element('leaderboard');
  const participantEmojiForm = element('participant-emoji-form');
  const participantEmoji = element('participant-emoji');
  const submissionForm = element('submission-form');
  const submissionButton = submissionForm.querySelector('button');
  let previewSubmission = false;
  const config = window.MUSIC_EMOTION_CONFIG;
  const rankStyles = ['rank-first', 'rank-second', 'rank-third'];
  const scoreFormat = new Intl.NumberFormat('en', {
    minimumFractionDigits: 4,
    maximumFractionDigits: 6,
  });
  const dateFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  const timeFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  });

  function setMessage(id, text, isError = false) {
    const message = element(id);
    message.textContent = text;
    message.classList.toggle('error', isError);
  }

  if (!config?.supabaseUrl || !config?.supabaseAnonKey || !window.supabase?.createClient) {
    setMessage('login-message', 'Sign-in is temporarily unavailable. Try reloading the page.', true);
    return;
  }

  const project = new URL(config.supabaseUrl);
  const endpoint = new URL('/functions/v1/music-emotion', project);
  const loginEndpoint = new URL('/functions/v1/music-emotion-login', project);
  const client = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      storage: window.sessionStorage,
      storageKey: 'music-emotion-auth',
      detectSessionInUrl: false,
    },
  });

  async function postJSON(url, payload, accessToken) {
    const headers = {
      'Content-Type': 'application/json',
      apikey: config.supabaseAnonKey,
    };
    if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) {
      throw new Error(result?.error || 'The challenge service is temporarily unavailable.');
    }
    return result;
  }

  async function challenge(action, payload = {}) {
    const { data, error } = await client.auth.getSession();
    if (error || !data.session) {
      throw new Error('Your session has ended. Sign in again.');
    }
    return postJSON(endpoint, { action, ...payload }, data.session.access_token);
  }

  const referenceGroups = element('variable-reference-groups');
  let referenceRequest = null;

  function renderReferenceGroup(group, index) {
    const details = document.createElement('details');
    details.className = 'variable-group';
    details.open = index === 0;

    const summary = document.createElement('summary');
    summary.textContent = group.name;
    details.append(summary);
    if (group.description) {
      const description = document.createElement('p');
      description.textContent = group.description;
      details.append(description);
    }

    const region = document.createElement('div');
    region.className = 'table-region';
    const table = document.createElement('table');
    table.className = 'variable-table';
    table.setAttribute('aria-label', group.name);

    const header = table.createTHead().insertRow();
    for (const label of ['Variable', 'Description']) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = label;
      header.append(cell);
    }

    const body = table.createTBody();
    for (const column of group.columns) {
      const row = body.insertRow();
      const heading = document.createElement('th');
      heading.scope = 'row';
      const name = document.createElement('code');
      name.textContent = column.name;
      heading.append(name);
      row.append(heading);
      row.insertCell().textContent = column.description;
    }

    region.append(table);
    details.append(region);
    return details;
  }

  async function loadVariableReference() {
    if (referenceRequest || referenceGroups.childElementCount) return;

    setMessage('variable-reference-message', 'Loading variable reference…');
    const request = challenge('guide');
    referenceRequest = request;

    try {
      const { groups } = await request;
      if (referenceRequest !== request) return;
      if (!Array.isArray(groups) || groups.length === 0) {
        throw new Error('The variable reference is unavailable.');
      }
      referenceGroups.replaceChildren(...groups.map(renderReferenceGroup));
      setMessage('variable-reference-message', '');
    } catch {
      if (referenceRequest !== request) return;
      setMessage('variable-reference-message', 'Could not load the variable reference.', true);
      const retry = document.createElement('button');
      retry.className = 'button secondary';
      retry.type = 'button';
      retry.textContent = 'Try again';
      retry.addEventListener('click', () => { void loadVariableReference(); });
      element('variable-reference-message').append(' ', retry);
    } finally {
      if (referenceRequest === request) referenceRequest = null;
    }
  }

  function selectTab(selectedTab) {
    for (const tab of tabs) {
      const active = tab === selectedTab;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      element(tab.getAttribute('aria-controls')).hidden = !active;
    }
    if (selectedTab.id === 'dataset-tab' && !dashboard.hidden) {
      void loadVariableReference();
    }
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;

      const visible = tabs.filter((item) => !item.hidden);
      const index = visible.indexOf(tab);
      const next = {
        ArrowLeft: (index + visible.length - 1) % visible.length,
        ArrowRight: (index + 1) % visible.length,
        Home: 0,
        End: visible.length - 1,
      }[event.key];
      event.preventDefault();
      selectTab(visible[next]);
      visible[next].focus();
    });
  }

  function displayTeam(name, emoji) {
    return emoji ? `${emoji} ${name}` : name;
  }

  function renderTimestamp(time, value, multiline = false) {
    if (!time || typeof value !== 'string') return false;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return false;

    time.dateTime = date.toISOString();
    const separator = multiline ? document.createElement('br') : ', ';
    time.replaceChildren(dateFormat.format(date), separator, timeFormat.format(date));
    return true;
  }

  function renderLeaderboard(entries) {
    const body = leaderboard.tBodies[0];
    body.replaceChildren();
    let rank = 0;
    let submissionCount = 0;
    for (const entry of entries) {
      const row = body.insertRow();
      const ranked = Number.isFinite(entry.score);
      const rankCell = row.insertCell();
      if (ranked) {
        rank += 1;
        const badge = document.createElement('span');
        badge.classList.add('rank-badge');
        if (rank <= rankStyles.length) badge.classList.add(rankStyles[rank - 1]);
        badge.textContent = String(rank);
        rankCell.append(badge);
      } else {
        rankCell.textContent = '—';
      }
      row.insertCell().textContent = displayTeam(entry.team_name, entry.emoji);
      row.insertCell().textContent = ranked ? scoreFormat.format(entry.score) : '—';
      const teamSubmissions = entry.submission_count ?? 0;
      row.insertCell().textContent = String(teamSubmissions);
      submissionCount += teamSubmissions;

      const lastSubmission = row.insertCell();
      const timestamp = document.createElement('time');
      timestamp.className = 'ranking-timestamp';
      if (renderTimestamp(timestamp, entry.last_submitted_at, true)) {
        lastSubmission.append(timestamp);
      } else {
        lastSubmission.textContent = '—';
      }
    }
    leaderboard.hidden = entries.length === 0;
    element('leaderboard-empty').hidden = entries.length !== 0;
    element('leaderboard-team-count').textContent = String(entries.length);
    element('leaderboard-submission-count').textContent = String(submissionCount);
  }

  async function loadDashboard() {
    const status = await challenge('status');
    const isAdmin = status.role === 'admin';
    if (!isAdmin && (status.role !== 'participant' || !status.team)) {
      throw new Error('Your account is not assigned to this challenge.');
    }

    accountRole.hidden = isAdmin;
    accountRole.textContent = isAdmin ? '' : `Team: ${displayTeam(status.team.name, status.team.emoji)}`;
    participantEmojiForm.hidden = isAdmin;
    participantEmoji.value = isAdmin ? '' : status.team.emoji || '';
    previewSubmission = isAdmin;
    element('submission-controls').hidden = false;
    renderTimestamp(element('submission-deadline'), status.submission_deadline);
    const submissionClosed = element('submission-closed');
    submissionClosed.hidden = status.submission_enabled;
    submissionClosed.textContent = status.submission_deadline_passed
      ? 'The submission deadline has passed.'
      : 'Submissions are not open yet.';
    element('submission-preview-note').hidden = !previewSubmission || !status.submission_enabled;
    submissionForm.hidden = !status.submission_enabled;
    submissionButton.textContent = previewSubmission ? 'Check Submission' : 'Upload Predictions';

    renderLeaderboard(status.leaderboard);

    const activeTab = tabs.find((tab) => !tab.hidden && tab.getAttribute('aria-selected') === 'true');
    signIn.hidden = true;
    dashboard.hidden = false;
    selectTab(activeTab || tabs[0]);
  }

  function showSignedOut() {
    dashboard.hidden = true;
    signIn.hidden = false;
    accountRole.hidden = true;
    accountRole.textContent = '';
    selectTab(tabs[0]);
    referenceRequest = null;
    referenceGroups.replaceChildren();
    setMessage('variable-reference-message', '');
    renderLeaderboard([]);
    element('submission-controls').hidden = true;
    submissionForm.reset();
    previewSubmission = false;
    participantEmojiForm.reset();
    participantEmojiForm.hidden = true;
    for (const id of ['account-message', 'download-message', 'submission-message', 'leaderboard-message',
      'participant-emoji-message']) {
      setMessage(id, '');
    }
  }

  async function runAction(button, message, task) {
    button.disabled = true;
    setMessage(message, '');
    try {
      await task();
    } catch (error) {
      setMessage(message, error.message || 'Something went wrong. Try again.', true);
    } finally {
      button.disabled = false;
    }
  }

  async function refreshAfterChange() {
    try {
      await loadDashboard();
    } catch {
      setMessage('account-message', 'Refresh this page to update the dashboard.', true);
    }
  }

  loginForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void runAction(loginButton, 'login-message', async () => {
      const input = element('password');
      const password = input.value;
      input.value = '';
      const { access_token, refresh_token } = await postJSON(loginEndpoint, { password });
      if (!access_token || !refresh_token) {
        throw new Error('Your session could not be started. Try signing in again.');
      }
      const { error } = await client.auth.setSession({ access_token, refresh_token });
      if (error) throw error;
      await loadDashboard();
      element('dashboard-title').focus();
    });
  });

  const signOut = element('sign-out');
  signOut.addEventListener('click', () => {
    void runAction(signOut, 'account-message', async () => {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw error;
      showSignedOut();
      setMessage('login-message', 'Signed out.');
      element('password').focus();
    });
  });

  for (const button of document.querySelectorAll('[data-file]')) {
    button.addEventListener('click', () => {
      void runAction(button, 'download-message', async () => {
        const file = button.dataset.file;
        const { url } = await challenge('download', { file });
        if (typeof url !== 'string') throw new Error('The file is temporarily unavailable.');
        const download = new URL(url, project);
        if (download.origin !== project.origin) throw new Error('The file is temporarily unavailable.');
        const link = document.createElement('a');
        link.href = download.href;
        link.download = file;
        link.rel = 'noreferrer';
        document.body.append(link);
        link.click();
        link.remove();
      });
    });
  }

  submissionForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const isPreview = previewSubmission;

    void runAction(submissionButton, 'submission-message', async () => {
      const file = element('predictions').files[0];
      if (!file || !file.size) throw new Error('Choose a CSV file containing your predictions.');
      if (file.size > 256 * 1024) throw new Error('Choose a CSV file of 256 KiB or less.');

      const action = isPreview ? 'preview_submission' : 'submit';
      const { score } = await challenge(action, { csv: await file.text() });
      submissionForm.reset();
      const label = isPreview ? 'Preview score' : 'Submission scored';
      setMessage('submission-message', `${label}: ${scoreFormat.format(score)}.`);
      if (!isPreview) await refreshAfterChange();
    });
  });

  const refresh = element('refresh-leaderboard');
  refresh.addEventListener('click', () => {
    void runAction(refresh, 'leaderboard-message', async () => {
      await loadDashboard();
      setMessage('leaderboard-message', 'Leaderboard updated.');
    });
  });

  participantEmojiForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void runAction(participantEmojiForm.querySelector('button'), 'participant-emoji-message', async () => {
      await challenge('set_team_emoji', { emoji: participantEmoji.value });
      setMessage('participant-emoji-message', 'Team emoji saved.');
      await refreshAfterChange();
    });
  });

  client.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') showSignedOut();
  });

  void runAction(loginButton, 'login-message', async () => {
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session) await loadDashboard();
  });
})();
