const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { Interface, download } = require('./updater.cjs');
const { Assistant } = require('./ai.cjs');

const WEB = path.join(__dirname, 'web');
const DOWNLOAD = process.env.TPACK_DOWNLOAD_URL || 'https://github.com/Mrthomaslef/dicomviewer/releases/latest/download/';
const INSTALLER =
  process.platform === 'darwin' ? 'TPack-PACS-Mac.dmg' : process.env.PORTABLE_EXECUTABLE_FILE ? 'TPack-PACS-Windows-portable.exe' : 'TPack-PACS-Windows.exe';
// L'adresse ne change que pour les tests automatiques, et la signature reste exigée.
const UPDATES = process.env.TPACK_UPDATE_URL || 'https://mrthomaslef.github.io/dicomviewer/desktop';
const isMac = process.platform === 'darwin';
let win = null;
let pageReady = false;
let waiting = [];
let ui = null;
let update = null;
let startTimer = 0;

// Adresse interne stable : réglages, raccourcis et bibliothèque sont conservés d'une version à l'autre.
protocol.registerSchemesAsPrivileged([
  { scheme: 'tpack', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

const tpackIn = (argv) => argv.filter((a) => /\.(tpack|dcm|dicom)$/i.test(a) && fs.existsSync(a)).map((a) => path.resolve(a));

/** Fichiers choisis par l'utilisateur, servis à la page par leur numéro : elle n'accède à aucun autre chemin. */
let offered = [];
function offer(paths) {
  const list = [];
  const walk = (p, depth) => {
    if (path.basename(p).startsWith('.')) return;
    const st = fs.statSync(p);
    if (st.isFile()) list.push(p);
    else if (depth > 0) for (const f of fs.readdirSync(p)) walk(path.join(p, f), depth - 1);
  };
  for (const p of paths) walk(p, 8);
  offered = list;
  return list.map((p, i) => ({ name: path.basename(p), url: `tpack://app/fichier/${i}` }));
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
};

async function openFile(file) {
  if (!win || !pageReady) {
    waiting.push(file);
    if (!win && app.isReady()) createWindow();
    return;
  }
  // Examen déjà en mémoire, rendu par la page avant une mise à jour.
  if (typeof file === 'object') return void win.webContents.send('open-file', file);
  try {
    if (!/\.tpack$/i.test(file)) {
      win.webContents.send('open-files', offer([file]));
      if (win.isMinimized()) win.restore();
      return void win.focus();
    }
    const bytes = await fs.promises.readFile(file);
    win.webContents.send('open-file', { name: path.basename(file), bytes });
    if (win.isMinimized()) win.restore();
    win.focus();
  } catch {
    dialog.showErrorBox('Fichier illisible', path.basename(file));
  }
}

const stateFile = () => path.join(app.getPath('userData'), 'window.json');
function savedState() {
  try {
    return JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  } catch {
    return { width: 1440, height: 900, maximized: true };
  }
}

function createWindow() {
  const s = savedState();
  pageReady = false;
  win = new BrowserWindow({
    width: s.width, height: s.height, minWidth: 800, minHeight: 520,
    show: false, backgroundColor: '#0b0d10', title: 'TPack PACS',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      spellcheck: false, backgroundThrottling: false,
    },
  });
  // Sous Windows, une barre de menus capterait la touche Alt des raccourcis (Alt+2, Alt+L…).
  if (!isMac) win.removeMenu();
  if (s.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('tpack://app/')) e.preventDefault();
  });
  win.on('close', () => {
    const b = win.getNormalBounds();
    try {
      fs.writeFileSync(stateFile(), JSON.stringify({ width: b.width, height: b.height, maximized: win.isMaximized() }));
    } catch {
      // Sans importance : la fenêtre s'ouvrira à la taille par défaut.
    }
  });
  win.on('closed', () => {
    win = null;
    pageReady = false;
  });
  loadInterface();
}

function loadInterface() {
  pageReady = false;
  clearTimeout(startTimer);
  if (ui.files) {
    startTimer = setTimeout(() => {
      if (pageReady || !win) return;
      ui.discard();
      loadInterface();
    }, 15000);
  }
  void win.loadURL('tpack://app/index.html');
}

async function checkUpdate(asked = false) {
  try {
    update = await ui.check();
    if (update) win?.webContents.send('update', update);
    else if (asked) void dialog.showMessageBox({ message: 'TPack PACS est à jour', detail: `Version ${app.getVersion()}, interface ${ui.build}` });
  } catch {
    if (asked) void dialog.showMessageBox({ message: 'Vérification impossible', detail: 'Pas de connexion au site.' });
  }
}

function buildMenu() {
  if (!isMac) return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: 'about', label: 'À propos de TPack PACS' },
          { label: 'Rechercher une mise à jour…', click: () => checkUpdate(true) },
          { type: 'separator' },
          { role: 'hide', label: 'Masquer TPack PACS' },
          { role: 'quit', label: 'Quitter TPack PACS' },
        ],
      },
      {
        label: 'Fichier',
        submenu: [{
          label: 'Ouvrir…', accelerator: 'Cmd+O',
          click: async () => {
            const r = await dialog.showOpenDialog({ message: 'Examen DICOM ou .tpack', properties: ['openFile', 'openDirectory', 'multiSelections'] });
            if (r.canceled) return;
            if (r.filePaths.length === 1 && /\.tpack$/i.test(r.filePaths[0])) void openFile(r.filePaths[0]);
            else win?.webContents.send('open-files', offer(r.filePaths));
          },
        }],
      },
      {
        label: 'Édition',
        submenu: [
          { role: 'cut', label: 'Couper' }, { role: 'copy', label: 'Copier' },
          { role: 'paste', label: 'Coller' }, { role: 'selectAll', label: 'Tout sélectionner' },
        ],
      },
      { label: 'Fenêtre', submenu: [{ role: 'minimize', label: 'Réduire', accelerator: '' }, { role: 'togglefullscreen', label: 'Plein écran' }] },
    ])
  );
}

app.on('second-instance', (_e, argv) => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
  tpackIn(argv.slice(1)).forEach(openFile);
});
app.on('open-file', (e, file) => {
  e.preventDefault();
  void openFile(file);
});
ipcMain.on('ready', () => {
  pageReady = true;
  clearTimeout(startTimer);
  const files = waiting;
  waiting = [];
  files.slice(-1).forEach(openFile);
});

let assistant = null;
ipcMain.handle('ai-status', () => assistant.status());
ipcMain.handle('ai-setup', async () => {
  const r = await dialog.showOpenDialog(win, { message: 'Dossier contenant vos consignes et vos CR types', properties: ['openDirectory'] });
  if (!r.canceled) assistant.setFolder(r.filePaths[0]);
  return assistant.status();
});
ipcMain.handle('ai-start', (_e, o) => assistant.start(o));
ipcMain.handle('ai-ask', (_e, o) => assistant.ask(o));
ipcMain.handle('ai-stop', () => assistant.stop());
app.on('will-quit', () => assistant?.stop());

ipcMain.handle('update-check', async () => {
  const version = `${app.getVersion()}.${ui.build}`;
  try {
    update = await ui.check();
    return update ? { state: 'ready', full: update.full, version } : { state: 'current', version };
  } catch {
    return { state: 'offline', version };
  }
});

/** Remplace l'application entière puis la relance. Si c'est impossible ici, ouvre le téléchargement. */
async function replaceApp() {
  const byHand = () => void shell.openExternal(DOWNLOAD + INSTALLER);
  const known = ui.latest?.installers?.[INSTALLER];
  const bundle = path.resolve(process.execPath, '../../..');
  if (!known || process.env.PORTABLE_EXECUTABLE_FILE) return byHand();
  if (isMac) {
    if (!bundle.endsWith('.app') || /^\/Volumes\/|AppTranslocation/.test(bundle)) return byHand();
    try {
      fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    } catch {
      return byHand();
    }
  }
  const progress = (r) => win?.webContents.send('update-progress', r);
  const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'tpack-maj-'));
  const file = path.join(dir, INSTALLER);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    progress(0);
    await download((u) => net.fetch(u), DOWNLOAD + INSTALLER, known, file, progress);
    if (isMac) {
      const mount = path.join(dir, 'image');
      const fresh = `${bundle}.nouveau`;
      fs.rmSync(fresh, { recursive: true, force: true });
      execFileSync('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, file]);
      try {
        execFileSync('/usr/bin/ditto', [path.join(mount, 'TPack PACS.app'), fresh]);
      } finally {
        execFileSync('/usr/bin/hdiutil', ['detach', '-force', mount]);
      }
      // L'ancienne version n'est effacée qu'une fois la nouvelle en place.
      const script = 'while kill -0 "$1" 2>/dev/null; do sleep 0.2; done; mv "$2" "$2.ancien" && mv "$3" "$2" && rm -rf "$2.ancien" "$4"; open "$2"';
      spawn('/bin/sh', ['-c', script, 'maj', String(process.pid), bundle, fresh, dir], { detached: true, stdio: 'ignore', env }).unref();
    } else {
      spawn(file, ['/S', '--force-run'], { detached: true, stdio: 'ignore', env }).unref();
    }
    app.quit();
  } catch {
    fs.rmSync(dir, { recursive: true, force: true });
    progress(-1);
  }
}

// La page affiche le bouton dès qu'elle est prête, même si la mise à jour a été trouvée avant.
ipcMain.on('update-listening', () => update && win?.webContents.send('update', update));
ipcMain.on('update-apply', (_e, exam) => {
  if (update?.full) return void replaceApp();
  if (!ui.apply()) return;
  update = null;
  if (exam?.bytes) waiting = [exam];
  loadInterface();
});

app.whenReady().then(() => {
  assistant = new Assistant(app.getPath('userData'));
  ui = new Interface({
    packaged: WEB,
    store: app.getPath('userData'),
    publicKey: fs.readFileSync(path.join(__dirname, 'update-key.pub'), 'utf8'),
    shell: app.getVersion(),
    url: UPDATES,
    fetch: (u, o) => net.fetch(u, o),
  });
  protocol.handle('tpack', async (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname);
    // Le cache hors ligne du site web est inutile ici : tout est déjà sur l'ordinateur.
    const wanted = /^\/fichier\/(\d+)$/.exec(rel);
    if (wanted && url.host === 'app' && offered[wanted[1]]) return new Response(await fs.promises.readFile(offered[wanted[1]]));
    if (rel === '/registerSW.js') return new Response('', { headers: { 'content-type': 'text/javascript' } });
    const name = rel === '/' ? 'index.html' : rel.slice(1);
    const body = url.host === 'app' ? ui.read(name) : null;
    if (!body) return new Response('', { status: 404 });
    const headers = {
      'content-type': TYPES[path.extname(name)] || 'application/octet-stream',
      'cache-control': 'no-store',
      'content-security-policy':
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' blob: https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    };
    return new Response(body, { headers });
  });
  buildMenu();
  waiting.push(...tpackIn(process.argv.slice(1)));
  createWindow();
  setTimeout(checkUpdate, 3000);
  setInterval(checkUpdate, 4 * 3600 * 1000);
  app.on('activate', () => win ?? createWindow());
});
app.on('window-all-closed', () => app.quit());
