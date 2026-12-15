// Safe Place - File Storage on Google Drive
// Supports folder navigation and a reusable API for other apps

const CLIENT_ID = '805871064081-6uh6ghboi12sd4p5vn26cmalfh48lgaj.apps.googleusercontent.com';
const SCOPES = 'https://www.googleapis.com/auth/drive.file';
const ROOT_FOLDER_NAME = 'SafePlace';

// ── State ──
let state = {
    accessToken: null,
    rootFolderId: null,
    currentFolderId: null,
    folderPath: [],       // [{id, name}, ...] breadcrumb trail
    tokenClient: null,
    userEmail: null,
};

const $ = (id) => document.getElementById(id);

// ══════════════════════════════════════════════════════════
// SafePlace Storage API -- reusable by other apps
// ══════════════════════════════════════════════════════════

// Quote a value for a Drive search query: backslash and single quote must be escaped
function driveQuote(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

class SafePlaceStorage {
    constructor(accessToken, rootFolderId) {
        this.accessToken = accessToken;
        this.rootFolderId = rootFolderId;
    }

    async _api(path, options = {}) {
        const url = path.startsWith('http') ? path : `https://www.googleapis.com/drive/v3${path}`;
        const res = await fetch(url, {
            ...options,
            headers: {
                'Authorization': `Bearer ${this.accessToken}`,
                ...options.headers,
            },
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error?.message || `Drive API error: ${res.status}`);
        }
        return res;
    }

    // Find a subfolder by name inside a parent, or create it
    async getOrCreateFolder(name, parentId) {
        parentId = parentId || this.rootFolderId;
        const query = `name='${driveQuote(name)}' and '${driveQuote(parentId)}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
        const res = await this._api(`/files?q=${encodeURIComponent(query)}&fields=files(id,name)`);
        const data = await res.json();

        if (data.files && data.files.length > 0) {
            return data.files[0];
        }

        const createRes = await this._api('/files', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name,
                mimeType: 'application/vnd.google-apps.folder',
                parents: [parentId],
            }),
        });
        return createRes.json();
    }

    // List files and folders in a folder
    async listFiles(folderId) {
        folderId = folderId || this.rootFolderId;
        const query = `'${driveQuote(folderId)}' in parents and trashed=false`;
        const res = await this._api(`/files?q=${encodeURIComponent(query)}&fields=files(id,name,size,modifiedTime,mimeType)&orderBy=folder,name&pageSize=100`);
        const data = await res.json();
        return data.files || [];
    }

    // List every file (not folders) in a folder, following pages
    async listAllFiles(folderId) {
        const query = `'${driveQuote(folderId)}' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder'`;
        const files = [];
        let pageToken = '';
        do {
            const page = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
            const res = await this._api(`/files?q=${encodeURIComponent(query)}&fields=nextPageToken,files(id,name,size,modifiedTime,mimeType)&orderBy=name&pageSize=1000${page}`);
            const data = await res.json();
            files.push(...(data.files || []));
            pageToken = data.nextPageToken || '';
        } while (pageToken);
        return files;
    }

    // Upload a file to a folder
    async uploadFile(file, folderId) {
        folderId = folderId || this.rootFolderId;
        const metadata = {
            name: file.name,
            parents: [folderId],
        };

        const form = new FormData();
        form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
        form.append('file', file);

        const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,modifiedTime,mimeType', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${this.accessToken}` },
            body: form,
        });

        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error?.message || `Upload failed: ${res.status}`);
        }
        return res.json();
    }

    // Upload raw data (for other apps exporting JSON, etc.)
    async uploadData(name, data, mimeType, folderId) {
        folderId = folderId || this.rootFolderId;
        const metadata = {
            name,
            parents: [folderId],
        };

        const form = new FormData();
        form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
        form.append('file', new Blob([data], { type: mimeType }));

        const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,modifiedTime,mimeType', {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${this.accessToken}` },
            body: form,
        });

        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error?.message || `Upload failed: ${res.status}`);
        }
        return res.json();
    }

    // Replace the content of an existing file in one request, keeping its id and name
    async updateData(fileId, data, mimeType) {
        const res = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,size,modifiedTime,mimeType`, {
            method: 'PATCH',
            headers: {
                'Authorization': `Bearer ${this.accessToken}`,
                'Content-Type': mimeType,
            },
            body: new Blob([data], { type: mimeType }),
        });

        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error?.message || `Update failed: ${res.status}`);
        }
        return res.json();
    }

    // Download a file as blob
    async downloadFile(fileId) {
        const res = await this._api(`/files/${fileId}?alt=media`);
        return res.blob();
    }

    // Download a file as text
    async downloadText(fileId) {
        const res = await this._api(`/files/${fileId}?alt=media`);
        return res.text();
    }

    // Download a file as JSON
    async downloadJSON(fileId) {
        const res = await this._api(`/files/${fileId}?alt=media`);
        return res.json();
    }

    // Permanently delete a file or folder (skips the Drive trash)
    async deleteFile(fileId) {
        await this._api(`/files/${fileId}`, { method: 'DELETE' });
    }

    // Move a file or folder to the Drive trash, where it can be restored for 30 days
    async trashFile(fileId) {
        await this._api(`/files/${fileId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ trashed: true }),
        });
    }

    // Find a file by name in a folder
    async findFile(name, folderId) {
        folderId = folderId || this.rootFolderId;
        const query = `name='${driveQuote(name)}' and '${driveQuote(folderId)}' in parents and trashed=false`;
        const res = await this._api(`/files?q=${encodeURIComponent(query)}&fields=files(id,name,size,modifiedTime,mimeType)`);
        const data = await res.json();
        return data.files && data.files.length > 0 ? data.files[0] : null;
    }

    // Get an app-specific folder (creates if needed)
    async getAppFolder(appName) {
        const folder = await this.getOrCreateFolder(appName, this.rootFolderId);
        return folder;
    }
}

// Make it available globally for other apps
window.SafePlaceStorage = SafePlaceStorage;

// ── Helpers ──

function formatSize(bytes) {
    if (!bytes || bytes === 0) return '--';
    const num = parseInt(bytes, 10);
    if (isNaN(num)) return '--';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(num) / Math.log(1024));
    return (num / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0) + ' ' + units[i];
}

function getFileIcon(name, mimeType) {
    if (mimeType === 'application/vnd.google-apps.folder') return '📁';
    const ext = name.split('.').pop().toLowerCase();
    const icons = {
        pdf: '📄', doc: '📝', docx: '📝', txt: '📝', md: '📝',
        jpg: '🖼️', jpeg: '🖼️', png: '🖼️', gif: '🖼️', svg: '🖼️', webp: '🖼️',
        mp3: '🎵', wav: '🎵', flac: '🎵', ogg: '🎵', m4a: '🎵',
        mp4: '🎬', avi: '🎬', mkv: '🎬', mov: '🎬', webm: '🎬',
        zip: '📦', rar: '📦', '7z': '📦', tar: '📦', gz: '📦',
        js: '💻', ts: '💻', py: '💻', java: '💻', cpp: '💻', c: '💻',
        html: '🌐', css: '🎨', json: '📋', xml: '📋', csv: '📋',
        exe: '⚙️', msi: '⚙️', bat: '⚙️', sh: '⚙️',
        xls: '📊', xlsx: '📊', ppt: '📊', pptx: '📊',
    };
    return icons[ext] || '📎';
}

function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

function formatDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function isFolder(file) {
    return file.mimeType === 'application/vnd.google-apps.folder';
}

// ── UI ──

let storage = null;

function showApp() {
    $('login-screen').style.display = 'none';
    $('app').style.display = 'block';
}

function showLogin() {
    $('login-screen').style.display = 'flex';
    $('app').style.display = 'none';
}

function renderBreadcrumb() {
    const bc = $('breadcrumb');
    bc.innerHTML = '';

    // Root
    const rootLink = document.createElement('a');
    rootLink.textContent = 'SafePlace';
    rootLink.onclick = () => navigateTo(state.rootFolderId, []);
    bc.appendChild(rootLink);

    for (let i = 0; i < state.folderPath.length; i++) {
        const sep = document.createElement('span');
        sep.textContent = ' / ';
        bc.appendChild(sep);

        const item = state.folderPath[i];
        if (i < state.folderPath.length - 1) {
            const link = document.createElement('a');
            link.textContent = item.name;
            link.onclick = () => navigateTo(item.id, state.folderPath.slice(0, i + 1));
            bc.appendChild(link);
        } else {
            const current = document.createElement('span');
            current.textContent = item.name;
            current.className = 'breadcrumb-current';
            bc.appendChild(current);
        }
    }
}

function navigateTo(folderId, path) {
    state.currentFolderId = folderId;
    state.folderPath = path;
    renderBreadcrumb();
    refreshFiles();
}

async function refreshFiles() {
    const list = $('file-list');
    list.innerHTML = '<div class="empty-state"><div class="spinner"></div> Loading...</div>';

    try {
        const files = await storage.listFiles(state.currentFolderId);

        if (files.length === 0) {
            list.innerHTML = '<p class="empty-state">Empty folder. Upload files or create a subfolder.</p>';
            return;
        }

        // Sort: folders first, then files
        files.sort((a, b) => {
            const aFolder = isFolder(a) ? 0 : 1;
            const bFolder = isFolder(b) ? 0 : 1;
            if (aFolder !== bFolder) return aFolder - bFolder;
            return a.name.localeCompare(b.name);
        });

        list.innerHTML = '';

        for (const file of files) {
            const item = document.createElement('div');
            item.className = 'file-item';

            if (isFolder(file)) {
                item.innerHTML = `
                    <span class="icon">📁</span>
                    <div class="info">
                        <div class="name">${escapeHtml(file.name)}</div>
                        <div class="meta">Folder</div>
                    </div>
                    <div class="actions">
                        <button class="action-btn delete" title="Delete folder">🗑️</button>
                    </div>
                `;
                item.onclick = () => {
                    const newPath = [...state.folderPath, { id: file.id, name: file.name }];
                    navigateTo(file.id, newPath);
                };
            } else {
                item.innerHTML = `
                    <span class="icon">${getFileIcon(file.name, file.mimeType)}</span>
                    <div class="info">
                        <div class="name">${escapeHtml(file.name)}</div>
                        <div class="meta">${formatSize(file.size)} · ${formatDate(file.modifiedTime)}</div>
                    </div>
                    <div class="actions">
                        <button class="action-btn download" title="Download">⬇️</button>
                        <button class="action-btn delete" title="Delete">🗑️</button>
                    </div>
                `;

                item.querySelector('.download').onclick = (e) => {
                    e.stopPropagation();
                    handleDownload(file.id, file.name);
                };
            }

            const deleteBtn = item.querySelector('.delete');
            deleteBtn.onclick = (e) => {
                e.stopPropagation();
                handleDelete(file.id, file.name, isFolder(file));
            };

            list.appendChild(item);
        }
    } catch (err) {
        list.innerHTML = `<p class="empty-state">Error: ${escapeHtml(err.message)}</p>`;
    }
}

// ── Session persistence ──
// Persist the access token + metadata so embedded iframes and page reloads
// can reuse the session without requiring a new sign-in.
// Tokens are valid for ~1 hour (Google's default).

function saveSession(accessToken, expiresIn, rootFolderId, userEmail) {
    const expiresAt = Date.now() + (expiresIn || 3600) * 1000;
    localStorage.setItem('sp_session', JSON.stringify({
        accessToken, expiresAt, rootFolderId, userEmail,
    }));
}

function loadSession() {
    try {
        const raw = localStorage.getItem('sp_session');
        if (!raw) return null;
        const session = JSON.parse(raw);
        // Check if token has expired (with 60s buffer)
        if (!session.accessToken || !session.expiresAt || Date.now() > session.expiresAt - 60000) {
            localStorage.removeItem('sp_session');
            return null;
        }
        return session;
    } catch {
        localStorage.removeItem('sp_session');
        return null;
    }
}

function clearSession() {
    localStorage.removeItem('sp_session');
}

// Try to restore a saved session on page load (including iframe loads).
// Uses the saved token directly without a validation API call.
function tryRestoreSession() {
    const session = loadSession();
    if (!session) return false;

    state.accessToken = session.accessToken;
    state.rootFolderId = session.rootFolderId;
    state.currentFolderId = session.rootFolderId;
    state.userEmail = session.userEmail;

    storage = new SafePlaceStorage(state.accessToken, state.rootFolderId);
    window.safePlace = storage;

    const emailEl = $('user-email');
    if (emailEl) emailEl.textContent = state.userEmail || '';

    return true;
}

// ── Google Auth ──

function initGoogleAuth() {
    state.tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: CLIENT_ID,
        scope: SCOPES,
        callback: async (response) => {
            if (response.error) {
                $('login-status').textContent = 'Sign-in failed: ' + response.error;
                $('login-status').className = 'status error';
                return;
            }
            state.accessToken = response.access_token;

            try {
                // Get user info
                const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
                    headers: { 'Authorization': `Bearer ${state.accessToken}` },
                });
                const user = await userRes.json();
                state.userEmail = user.email;
                $('user-email').textContent = user.email;

                // Initialize storage
                storage = new SafePlaceStorage(state.accessToken, null);

                // Find or create root SafePlace folder
                const rootFolder = await storage.getOrCreateFolder(ROOT_FOLDER_NAME, 'root');
                state.rootFolderId = rootFolder.id;
                state.currentFolderId = rootFolder.id;
                storage.rootFolderId = rootFolder.id;

                // Persist session so iframes and page reloads can reuse it
                saveSession(state.accessToken, response.expires_in, state.rootFolderId, state.userEmail);

                // Expose storage globally for other apps
                window.safePlace = storage;

                showApp();
                renderBreadcrumb();
                refreshFiles();
            } catch (err) {
                $('login-status').textContent = 'Error: ' + err.message;
                $('login-status').className = 'status error';
                state.accessToken = null;
            }
        },
    });
}

function handleSignIn() {
    if (!state.tokenClient) {
        $('login-status').textContent = 'Google API not loaded yet. Please wait...';
        $('login-status').className = 'status error';
        return;
    }
    // Use 'select_account' instead of 'consent' so returning users
    // don't need to re-authorize -- just pick their account.
    // This also avoids revoking the previous token.
    state.tokenClient.requestAccessToken({ prompt: 'select_account' });
}

function handleSignOut() {
    if (state.accessToken) {
        google.accounts.oauth2.revoke(state.accessToken);
    }
    state.accessToken = null;
    state.rootFolderId = null;
    state.currentFolderId = null;
    state.folderPath = [];
    state.userEmail = null;
    storage = null;
    window.safePlace = null;
    clearSession();
    showLogin();
}

// ── Handlers ──

async function handleUpload(files) {
    if (!storage) return;

    const progress = $('upload-progress');

    for (const file of files) {
        const itemEl = document.createElement('div');
        itemEl.className = 'progress-item';
        itemEl.innerHTML = `
            <span class="name">${escapeHtml(file.name)}</span>
            <span class="status-icon uploading"><span class="spinner"></span></span>
        `;
        progress.appendChild(itemEl);

        try {
            await storage.uploadFile(file, state.currentFolderId);
            itemEl.querySelector('.status-icon').innerHTML = '✅';
            itemEl.querySelector('.status-icon').className = 'status-icon done';
        } catch (err) {
            itemEl.querySelector('.status-icon').innerHTML = '❌';
            itemEl.querySelector('.status-icon').className = 'status-icon failed';
            itemEl.classList.add('failed-item');
            const reason = document.createElement('div');
            reason.className = 'error-reason';
            reason.textContent = 'Upload failed: ' + err.message;
            itemEl.appendChild(reason);
        }
    }

    refreshFiles();

    // Clear successful uploads; failed ones stay until the next upload so the reason can be read
    setTimeout(() => {
        progress.querySelectorAll('.progress-item:not(.failed-item)').forEach(el => el.remove());
    }, 3000);
}

// In-app replacements for alert() and prompt(), styled like the delete confirmation
function showNotice(title, message) {
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
        <div class="confirm-dialog" role="alertdialog" aria-labelledby="notice-title">
            <h3 id="notice-title">${escapeHtml(title)}</h3>
            <p>${escapeHtml(message)}</p>
            <div class="btn-group">
                <button class="btn btn-primary ok-btn">OK</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.ok-btn').onclick = close;
    overlay.onclick = (e) => { if (e.target === overlay) close(); };
    overlay.querySelector('.ok-btn').focus();
}

function askText(title, label) {
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
        <div class="confirm-dialog" role="dialog" aria-labelledby="ask-title">
            <h3 id="ask-title">${escapeHtml(title)}</h3>
            <label class="dialog-label" for="ask-input">${escapeHtml(label)}</label>
            <input class="dialog-input" id="ask-input" type="text" autocomplete="off">
            <div class="btn-group">
                <button class="btn btn-small cancel-btn">Cancel</button>
                <button class="btn btn-primary ok-btn">Create</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    const input = overlay.querySelector('#ask-input');
    input.focus();

    return new Promise((resolve) => {
        const finish = (value) => { overlay.remove(); resolve(value); };
        overlay.querySelector('.ok-btn').onclick = () => finish(input.value);
        overlay.querySelector('.cancel-btn').onclick = () => finish(null);
        input.onkeydown = (e) => {
            if (e.key === 'Enter') finish(input.value);
            if (e.key === 'Escape') finish(null);
        };
        overlay.onclick = (e) => { if (e.target === overlay) finish(null); };
    });
}

async function handleDownload(fileId, fileName) {
    try {
        const blob = await storage.downloadFile(fileId);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    } catch (err) {
        showNotice('Download failed', err.message);
    }
}

async function handleDelete(fileId, fileName, folder) {
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    overlay.innerHTML = `
        <div class="confirm-dialog">
            <h3>Move ${folder ? 'folder' : 'file'} to trash?</h3>
            <p><strong>${escapeHtml(fileName)}</strong>${folder ? ' and all its contents' : ''} will move to the Google Drive trash. You can restore it from Drive for 30 days.</p>
            <div class="btn-group">
                <button class="btn btn-small cancel-btn">Cancel</button>
                <button class="btn btn-danger confirm-btn">Move to trash</button>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    return new Promise((resolve) => {
        overlay.querySelector('.cancel-btn').onclick = () => {
            document.body.removeChild(overlay);
            resolve();
        };
        overlay.querySelector('.confirm-btn').onclick = async () => {
            try {
                await storage.trashFile(fileId);
                document.body.removeChild(overlay);
                refreshFiles();
            } catch (err) {
                document.body.removeChild(overlay);
                showNotice('Could not move to trash', err.message);
            }
            resolve();
        };
        overlay.onclick = (e) => {
            if (e.target === overlay) {
                document.body.removeChild(overlay);
                resolve();
            }
        };
    });
}

async function handleNewFolder() {
    const name = await askText('New folder', 'Folder name');
    if (!name || !name.trim()) return;

    try {
        await storage.getOrCreateFolder(name.trim(), state.currentFolderId);
        refreshFiles();
    } catch (err) {
        showNotice('Could not create folder', err.message);
    }
}

// ── Cross-App postMessage API ──
// Other apps on the same origin (e.g. music-player) can embed safe-place
// in a hidden iframe and use postMessage to save/load data.
//
// Request format:  { type: 'safeplace-request', id: <string>, action: <string>, ... }
// Response format: { type: 'safeplace-response', id: <string>, ok: <bool>, ... }
//
// Actions:
//   ping          -- check if user is authenticated. Returns { ok, authenticated }
//   save          -- save JSON data. Params: { app, filename, data }
//   load          -- load JSON data. Params: { app, filename }
//   listFiles     -- list the app folder's files. Params: { app }. Returns { files: [{ name, size, modifiedTime }] }
//   saveFile      -- save binary data, overwriting a file of the same name. Params: { app, filename, bytes: ArrayBuffer, mimeType? }
//   loadFile      -- load binary data. Params: { app, filename }. Returns { bytes: ArrayBuffer | null, mimeType }
//   deleteFile    -- move a file to the Drive trash. Params: { app, filename }. Returns { deleted: bool }

const ALLOWED_ORIGIN = location.origin; // same-origin only
const MAX_FILE_BYTES = 20 * 1024 * 1024;

// App folder and file names come from other pages: keep them to plain names inside the app folder
function validApp(app) {
    return typeof app === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(app);
}
function validFilename(name) {
    return typeof name === 'string' && name.length > 0 && name.length <= 200 && !/[\/\\\x00-\x1f]/.test(name) && name !== '.' && name !== '..';
}

window.addEventListener('message', async (event) => {
    if (event.origin !== ALLOWED_ORIGIN) return;
    const msg = event.data;
    if (!msg || msg.type !== 'safeplace-request' || !msg.id) return;

    const reply = (payload, transfer) => {
        event.source.postMessage({ type: 'safeplace-response', id: msg.id, ...payload }, event.origin, transfer || []);
    };

    if (!storage) {
        reply({ ok: false, error: 'Not authenticated. Please sign in to Safe Place first.' });
        return;
    }

    try {
        switch (msg.action) {
            case 'ping':
                reply({ ok: true, authenticated: true });
                break;

            case 'save': {
                if (!msg.app || !msg.filename || msg.data === undefined) {
                    reply({ ok: false, error: 'Missing app, filename, or data' });
                    return;
                }
                const folder = await storage.getAppFolder(msg.app);
                // Overwrite in place so a failed upload never leaves the app without a backup
                const existing = await storage.findFile(msg.filename, folder.id);
                const body = JSON.stringify(msg.data, null, 2);
                if (existing) {
                    await storage.updateData(existing.id, body, 'application/json');
                } else {
                    await storage.uploadData(msg.filename, body, 'application/json', folder.id);
                }
                reply({ ok: true });
                break;
            }

            case 'load': {
                if (!msg.app || !msg.filename) {
                    reply({ ok: false, error: 'Missing app or filename' });
                    return;
                }
                const folder = await storage.getAppFolder(msg.app);
                const file = await storage.findFile(msg.filename, folder.id);
                if (!file) {
                    reply({ ok: true, data: null });
                    return;
                }
                const data = await storage.downloadJSON(file.id);
                reply({ ok: true, data });
                break;
            }

            case 'listFiles': {
                if (!validApp(msg.app)) { reply({ ok: false, error: 'Invalid app name' }); return; }
                const folder = await storage.getAppFolder(msg.app);
                const files = await storage.listAllFiles(folder.id);
                reply({ ok: true, files: files.map((f) => ({ name: f.name, size: Number(f.size) || 0, modifiedTime: f.modifiedTime })) });
                break;
            }

            case 'saveFile': {
                if (!validApp(msg.app) || !validFilename(msg.filename)) { reply({ ok: false, error: 'Invalid app or file name' }); return; }
                if (!(msg.bytes instanceof ArrayBuffer)) { reply({ ok: false, error: 'bytes must be an ArrayBuffer' }); return; }
                if (msg.bytes.byteLength > MAX_FILE_BYTES) { reply({ ok: false, error: 'File is larger than 20 MB' }); return; }
                const mimeType = typeof msg.mimeType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(msg.mimeType) ? msg.mimeType : 'application/octet-stream';
                const folder = await storage.getAppFolder(msg.app);
                const existing = await storage.findFile(msg.filename, folder.id);
                const saved = existing
                    ? await storage.updateData(existing.id, msg.bytes, mimeType)
                    : await storage.uploadData(msg.filename, msg.bytes, mimeType, folder.id);
                reply({ ok: true, size: Number(saved.size) || msg.bytes.byteLength, modifiedTime: saved.modifiedTime });
                break;
            }

            case 'loadFile': {
                if (!validApp(msg.app) || !validFilename(msg.filename)) { reply({ ok: false, error: 'Invalid app or file name' }); return; }
                const folder = await storage.getAppFolder(msg.app);
                const file = await storage.findFile(msg.filename, folder.id);
                if (!file) { reply({ ok: true, bytes: null }); return; }
                const blob = await storage.downloadFile(file.id);
                const bytes = await blob.arrayBuffer();
                reply({ ok: true, bytes, mimeType: file.mimeType, modifiedTime: file.modifiedTime }, [bytes]);
                break;
            }

            case 'deleteFile': {
                if (!validApp(msg.app) || !validFilename(msg.filename)) { reply({ ok: false, error: 'Invalid app or file name' }); return; }
                const folder = await storage.getAppFolder(msg.app);
                const file = await storage.findFile(msg.filename, folder.id);
                if (file) await storage.trashFile(file.id);
                reply({ ok: true, deleted: !!file });
                break;
            }

            default:
                reply({ ok: false, error: 'Unknown action: ' + msg.action });
        }
    } catch (err) {
        reply({ ok: false, error: err.message });
    }
});

// ── Init ──

function waitForGoogleApi() {
    return new Promise((resolve) => {
        function check() {
            if (typeof google !== 'undefined' && google.accounts && google.accounts.oauth2) {
                resolve();
            } else {
                setTimeout(check, 200);
            }
        }
        check();
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    $('signin-btn').addEventListener('click', handleSignIn);
    $('signout-btn').addEventListener('click', handleSignOut);
    $('refresh-btn').addEventListener('click', refreshFiles);
    $('new-folder-btn').addEventListener('click', handleNewFolder);

    // File upload
    const dropZone = $('drop-zone');
    const fileInput = $('file-input');

    dropZone.addEventListener('click', () => fileInput.click());

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('drag-over');
    });

    dropZone.addEventListener('dragleave', () => {
        dropZone.classList.remove('drag-over');
    });

    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
        if (e.dataTransfer.files.length > 0) {
            handleUpload(e.dataTransfer.files);
        }
    });

    fileInput.addEventListener('change', () => {
        if (fileInput.files.length > 0) {
            handleUpload(fileInput.files);
            fileInput.value = '';
        }
    });

    // Try to restore a saved session (token persisted from a previous sign-in).
    // This lets page reloads and embedded iframes skip the login screen.
    const restored = tryRestoreSession();
    if (restored) {
        showApp();
        renderBreadcrumb();
        refreshFiles();
    }

    // Always init Google Auth so the sign-in button works if needed
    waitForGoogleApi().then(() => initGoogleAuth());
});
