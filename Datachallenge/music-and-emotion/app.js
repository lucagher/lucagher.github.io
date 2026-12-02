(() => {
  const element = (id) => document.getElementById(id);
  const signIn = element('sign-in');
  const dashboard = element('dashboard');
  const loginForm = element('login-form');
  const loginButton = loginForm.querySelector('button');
  const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
  const config = window.MUSIC_EMOTION_CONFIG;
  const scoreFormat = new Intl.NumberFormat('en', {
    minimumFractionDigits: 4,
    maximumFractionDigits: 6,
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

  function renderTable(id, emptyId, rows) {
    const table = element(id);
    const body = table.tBodies[0];
    body.replaceChildren();
    for (const values of rows) {
      const row = body.insertRow();
      for (const value of values) {
        row.insertCell().textContent = String(value);
      }
    }
    table.hidden = rows.length === 0;
    element(emptyId).hidden = rows.length !== 0;
  }

  const adminEmojiForm = element('admin-emoji-form');
  const adminEmojiTeam = element('team-emoji-team');
  const adminEmoji = element('admin-emoji');
  const participantEmojiForm = element('participant-emoji-form');
  const participantEmoji = element('participant-emoji');

  function displayTeam(name, emoji) {
    return emoji ? `${emoji} ${name}` : name;
  }

  function showSelectedEmoji() {
    adminEmoji.value = adminEmojiTeam.selectedOptions[0]?.dataset.emoji || '';
  }

  function renderAdminEmojiForm(teams) {
    const currentTeamId = adminEmojiTeam.value;
    const options = teams.map((team) => {
      const option = document.createElement('option');
      option.value = team.id;
      option.textContent = displayTeam(team.name, team.emoji);
      option.dataset.emoji = team.emoji || '';
      return option;
    });
    adminEmojiTeam.replaceChildren(...options);
    if (teams.some((team) => team.id === currentTeamId)) adminEmojiTeam.value = currentTeamId;
    showSelectedEmoji();
    adminEmojiForm.hidden = teams.length === 0;
  }

  async function loadDashboard() {
    const status = await challenge('status');
    const isAdmin = status.role === 'admin';
    if (!isAdmin && (status.role !== 'participant' || !status.team)) {
      throw new Error('Your account is not assigned to this challenge.');
    }

    element('account-role').textContent = isAdmin
      ? 'Administrator'
      : `Team: ${displayTeam(status.team.name, status.team.emoji)}`;
    participantEmojiForm.hidden = isAdmin;
    participantEmoji.value = isAdmin ? '' : status.team.emoji || '';
    const teams = status.teams || [];
    renderAdminEmojiForm(isAdmin ? teams : []);
    element('admin-tab').hidden = !isAdmin;
    element('submission-controls').hidden = isAdmin;
    element('submission-closed').hidden = isAdmin || status.submission_enabled;
    element('submission-form').hidden = isAdmin || !status.submission_enabled;

    renderTable('leaderboard', 'leaderboard-empty', status.leaderboard.map((entry, index) => [
      index + 1,
      displayTeam(entry.team_name, entry.emoji),
      scoreFormat.format(entry.score),
    ]));
    renderTable('teams', 'teams-empty', teams.map((team) => [
      displayTeam(team.name, team.emoji),
      team.member_count,
      team.submission_count,
    ]));

    const activeTab = tabs.find((tab) => !tab.hidden && tab.getAttribute('aria-selected') === 'true');
    signIn.hidden = true;
    dashboard.hidden = false;
    selectTab(activeTab || tabs[0]);
  }

  function showSignedOut() {
    dashboard.hidden = true;
    signIn.hidden = false;
    element('account-role').textContent = '';
    element('admin-tab').hidden = true;
    selectTab(tabs[0]);
    referenceRequest = null;
    referenceGroups.replaceChildren();
    setMessage('variable-reference-message', '');
    element('leaderboard').tBodies[0].replaceChildren();
    element('teams').tBodies[0].replaceChildren();
    element('submission-form').reset();
    element('team-form').reset();
    participantEmojiForm.reset();
    participantEmojiForm.hidden = true;
    renderAdminEmojiForm([]);
    for (const id of ['account-message', 'download-message', 'submission-message', 'leaderboard-message',
      'team-message', 'admin-emoji-message', 'participant-emoji-message']) {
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

  const submissionForm = element('submission-form');
  submissionForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void runAction(submissionForm.querySelector('button'), 'submission-message', async () => {
      const file = element('predictions').files[0];
      if (!file || file.size > 256 * 1024) {
        throw new Error('Choose a CSV file of 256 KiB or less.');
      }
      const result = await challenge('submit', { csv: await file.text() });
      submissionForm.reset();
      setMessage('submission-message', `Submission scored: ${scoreFormat.format(result.score)}.`);
      await refreshAfterChange();
    });
  });

  const refresh = element('refresh-leaderboard');
  refresh.addEventListener('click', () => {
    void runAction(refresh, 'leaderboard-message', async () => {
      await loadDashboard();
      setMessage('leaderboard-message', 'Leaderboard updated.');
    });
  });

  const teamForm = element('team-form');
  teamForm.addEventListener('submit', (event) => {
    event.preventDefault();
    void runAction(teamForm.querySelector('button'), 'team-message', async () => {
      const name = element('team-name').value.trim();
      if (!name) throw new Error('Enter a team name.');
      const team = await challenge('create_team', { name });
      teamForm.reset();
      setMessage('team-message', `Created ${team.name}.`);
      await refreshAfterChange();
    });
  });

  adminEmojiTeam.addEventListener('change', () => {
    showSelectedEmoji();
    setMessage('admin-emoji-message', '');
  });

  for (const { form, input, team, message } of [
    { form: participantEmojiForm, input: participantEmoji, team: null, message: 'participant-emoji-message' },
    { form: adminEmojiForm, input: adminEmoji, team: adminEmojiTeam, message: 'admin-emoji-message' },
  ]) {
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void runAction(form.querySelector('button'), message, async () => {
        await challenge('set_team_emoji', { emoji: input.value, team_id: team?.value || null });
        setMessage(message, 'Team emoji saved.');
        await refreshAfterChange();
      });
    });
  }

  client.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') showSignedOut();
  });

  void runAction(loginButton, 'login-message', async () => {
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session) await loadDashboard();
  });
})();
