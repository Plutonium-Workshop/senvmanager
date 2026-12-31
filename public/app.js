const $ = (sel) => document.querySelector(sel);

function esc(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function authHeaders(token, extra = {}) {
  return { Authorization: `Bearer ${token}`, ...extra };
}

async function api(path, options = {}) {
  const res = await fetch(path, options);
  let data = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!res.ok) {
    throw new Error((data && data.error) || `Request failed (${res.status})`);
  }
  return data;
}

function readFileText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.readAsText(file);
  });
}

function renderKeys(container, keys) {
  container.innerHTML = keys.length
    ? keys.map((k) => `<span class="chip">${esc(k)}</span>`).join('')
    : '<span class="hint">No keys</span>';
}

function setText(sel, value) {
  $(sel).textContent = value;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

function buildSnippets(pullUrl, token) {
  const json = [
    `// Returns { id, name, vars: { KEY: "value" }, updatedAt }`,
    `const res = await fetch("${pullUrl}", {`,
    `  headers: { Authorization: "Bearer ${token}" }`,
    `});`,
    `const { vars } = await res.json();`,
    `console.log(vars.MY_KEY);`,
  ].join('\n');

  const raw = [
    `// Returns the raw .env file as text`,
    `const res = await fetch("${pullUrl}?format=env", {`,
    `  headers: { Authorization: "Bearer ${token}" }`,
    `});`,
    `const envText = await res.text();`,
  ].join('\n');

  return { json, raw };
}

/* ---------- upload view ---------- */

const fileInput = $('#env-file');
const dropzone = $('#dropzone');
const contentArea = $('#env-content');
const nameInput = $('#env-name');
const originsInput = $('#allowed-origins');

async function loadUploadFile(file) {
  if (!file) return;
  try {
    contentArea.value = await readFileText(file);
    if (!nameInput.value.trim()) nameInput.value = file.name.replace(/^\./, '').replace(/\.env$/i, '');
    $('#file-label').textContent = `${file.name} loaded (${contentArea.value.length} chars)`;
    $('#upload-error').textContent = '';
  } catch (err) {
    $('#upload-error').textContent = err.message;
  }
}

dropzone.addEventListener('click', () => fileInput.click());
dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener('change', () => loadUploadFile(fileInput.files[0]));
dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('drag');
});
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('drag');
  loadUploadFile(e.dataTransfer.files[0]);
});

let current = null;

function showResult(env, token) {
  current = { id: env.id, token, name: env.name, allowedOrigins: env.allowedOrigins || [] };
  const base = location.origin;
  const pullUrl = `${base}/api/envs/${env.id}/pull`;
  const rawUrl = `${pullUrl}?format=env`;

  setText('#result-name', env.name);
  setText('#result-id', env.id);
  setText('#result-token', token);
  setText('#result-url', pullUrl);
  setText('#result-raw-url', rawUrl);

  const snippets = buildSnippets(pullUrl, token);
  setText('#snippet-json', snippets.json);
  setText('#snippet-raw', snippets.raw);

  $('#result-count').textContent = `(${env.keys.length})`;
  renderKeys($('#result-keys'), env.keys);
  $('#update-origins').value = (env.allowedOrigins || []).join(', ');
  $('#result-updated').textContent = `Last updated: ${new Date(env.updatedAt).toLocaleString()}`;
  $('#result-msg').textContent = '';
  $('#result-card').hidden = false;
  $('#result-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

$('#upload-btn').addEventListener('click', async () => {
  const btn = $('#upload-btn');
  const errEl = $('#upload-error');
  const okEl = $('#upload-ok');
  errEl.textContent = '';
  okEl.textContent = '';
  const content = contentArea.value;
  if (!content.trim()) {
    errEl.textContent = 'Add an env file or paste KEY=VALUE lines first.';
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Uploading...';
  try {
    const data = await api('/api/envs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: nameInput.value.trim(),
        content,
        allowedOrigins: originsInput.value.trim(),
      }),
    });
    showResult(data, data.token);
    okEl.textContent = `Hosted ${data.keys.length} key(s).`;
    contentArea.value = '';
    fileInput.value = '';
    $('#file-label').textContent = 'No file chosen';
    originsInput.value = '';
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Upload & host';
  }
});

/* ---------- actions on the current env ---------- */

async function updateCurrentContent(file) {
  if (!file || !current) return;
  const msg = $('#result-msg');
  msg.textContent = '';
  try {
    const text = await readFileText(file);
    const env = await api(`/api/envs/${current.id}`, {
      method: 'PUT',
      headers: authHeaders(current.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ content: text }),
    });
    showResult(env, current.token);
    msg.textContent = `Updated content from ${file.name}.`;
  } catch (err) {
    msg.textContent = err.message;
  }
}

$('#update-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  updateCurrentContent(file);
});

$('#update-origins-btn').addEventListener('click', async () => {
  if (!current) return;
  const msg = $('#result-msg');
  msg.textContent = '';
  try {
    const env = await api(`/api/envs/${current.id}`, {
      method: 'PUT',
      headers: authHeaders(current.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ allowedOrigins: $('#update-origins').value.trim() }),
    });
    showResult(env, current.token);
    msg.textContent = env.allowedOrigins.length
      ? 'Restrictions saved.'
      : 'Restrictions cleared. Any website with the token can pull it now.';
  } catch (err) {
    msg.textContent = err.message;
  }
});

$('#delete-btn').addEventListener('click', async () => {
  if (!current) return;
  if (!confirm(`Delete env "${current.name}"? Websites will no longer be able to pull it.`)) return;
  const msg = $('#result-msg');
  msg.textContent = '';
  try {
    await api(`/api/envs/${current.id}`, {
      method: 'DELETE',
      headers: authHeaders(current.token),
    });
    current = null;
    $('#result-card').hidden = true;
    $('#upload-ok').textContent = 'Env deleted.';
  } catch (err) {
    msg.textContent = err.message;
  }
});

/* ---------- manage view ---------- */

let managed = null;

function showManaged(env, token) {
  managed = { id: env.id, token };
  $('#manage-result').hidden = false;
  setText('#manage-name', env.name);
  $('#manage-count').textContent = `(${env.keys.length})`;
  renderKeys($('#manage-keys'), env.keys);
  $('#manage-origins').value = (env.allowedOrigins || []).join(', ');
  $('#manage-updated').textContent =
    `Last updated: ${new Date(env.updatedAt).toLocaleString()}${env.allowedOrigins.length ? '' : ' · open to any origin with the token'}`;
  $('#manage-msg').textContent = '';
}

$('#manage-btn').addEventListener('click', async () => {
  const errEl = $('#manage-error');
  errEl.textContent = '';
  $('#manage-result').hidden = true;
  const id = $('#manage-id').value.trim();
  const token = $('#manage-token').value.trim();
  if (!id || !token) {
    errEl.textContent = 'Enter both the env ID and the access token.';
    return;
  }
  const btn = $('#manage-btn');
  btn.disabled = true;
  try {
    const env = await api(`/api/envs/${id}`, { headers: authHeaders(token) });
    showManaged(env, token);
  } catch (err) {
    errEl.textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

async function manageUpdateContent(file) {
  if (!file || !managed) return;
  const msg = $('#manage-msg');
  msg.textContent = '';
  try {
    const text = await readFileText(file);
    const env = await api(`/api/envs/${managed.id}`, {
      method: 'PUT',
      headers: authHeaders(managed.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ content: text }),
    });
    const token = managed.token;
    showManaged(env, token);
    $('#manage-msg').textContent = `Updated content from ${file.name}.`;
  } catch (err) {
    msg.textContent = err.message;
  }
}

$('#manage-update-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  manageUpdateContent(file);
});

$('#manage-origins-btn').addEventListener('click', async () => {
  if (!managed) return;
  const msg = $('#manage-msg');
  msg.textContent = '';
  try {
    const env = await api(`/api/envs/${managed.id}`, {
      method: 'PUT',
      headers: authHeaders(managed.token, { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ allowedOrigins: $('#manage-origins').value.trim() }),
    });
    const token = managed.token;
    showManaged(env, token);
    $('#manage-msg').textContent = env.allowedOrigins.length
      ? 'Restrictions saved.'
      : 'Restrictions cleared. Any website with the token can pull it now.';
  } catch (err) {
    msg.textContent = err.message;
  }
});

$('#manage-delete-btn').addEventListener('click', async () => {
  if (!managed) return;
  if (!confirm('Delete this env? Websites will no longer be able to pull it.')) return;
  const msg = $('#manage-msg');
  msg.textContent = '';
  try {
    await api(`/api/envs/${managed.id}`, {
      method: 'DELETE',
      headers: authHeaders(managed.token),
    });
    managed = null;
    $('#manage-result').hidden = true;
    $('#manage-id').value = '';
    $('#manage-token').value = '';
    errElReset('Deleted.');
  } catch (err) {
    msg.textContent = err.message;
  }
});

function errElReset(text) {
  const errEl = $('#manage-error');
  errEl.style.color = 'var(--accent)';
  errEl.textContent = text;
}

/* ---------- copy buttons ---------- */

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('.copy');
  if (!btn) return;
  const target = document.querySelector(btn.dataset.copy);
  if (!target) return;
  const ok = await copyText(target.textContent);
  const old = btn.textContent;
  btn.textContent = ok ? 'Copied' : 'Failed';
  setTimeout(() => { btn.textContent = old; }, 1200);
});
