const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Interface } = require('./updater.cjs');

const WEB = path.join(__dirname, 'web');
const DOWNLOAD = 'https://github.com/Mrthomaslef/dicomviewer/releases/latest/download/';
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

const tpackIn = (argv) => argv.filter((a) => /\.tpack$/i.test(a) && fs.existsSync(a)).map((a) => path.resolve(a));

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
            const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Examen TPack', extensions: ['tpack'] }] });
            if (!r.canceled) void openFile(r.filePaths[0]);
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

// La page affiche le bouton dès qu'elle est prête, même si la mise à jour a été trouvée avant.
ipcMain.on('update-listening', () => update && win?.webContents.send('update', update));
ipcMain.on('update-apply', (_e, exam) => {
  if (update?.full) return void shell.openExternal(DOWNLOAD + INSTALLER);
  if (!ui.apply()) return;
  update = null;
  if (exam?.bytes) waiting = [exam];
  loadInterface();
});

app.whenReady().then(() => {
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
