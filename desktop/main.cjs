const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const WEB = path.join(__dirname, 'web');
const RELEASES = 'https://github.com/Mrthomaslef/dicomviewer/releases/latest';
const isMac = process.platform === 'darwin';
let win = null;
let pageReady = false;
let waiting = [];

// Adresse interne stable : réglages, raccourcis et bibliothèque sont conservés d'une version à l'autre.
protocol.registerSchemesAsPrivileged([
  { scheme: 'tpack', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

const tpackIn = (argv) => argv.filter((a) => /\.tpack$/i.test(a) && fs.existsSync(a)).map((a) => path.resolve(a));

async function openFile(file) {
  if (!win || !pageReady) {
    waiting.push(file);
    if (!win && app.isReady()) createWindow();
    return;
  }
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
  void win.loadURL('tpack://app/index.html');
}

function buildMenu() {
  if (!isMac) return Menu.setApplicationMenu(null);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: 'about', label: 'À propos de TPack PACS' },
          { label: 'Dernière version…', click: () => shell.openExternal(RELEASES) },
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
  const files = waiting;
  waiting = [];
  files.slice(-1).forEach(openFile);
});

app.whenReady().then(() => {
  protocol.handle('tpack', async (req) => {
    const url = new URL(req.url);
    const rel = decodeURIComponent(url.pathname);
    // Le cache hors ligne du site web est inutile ici : tout est déjà sur l'ordinateur.
    if (rel === '/registerSW.js') return new Response('', { headers: { 'content-type': 'text/javascript' } });
    const file = path.join(WEB, rel === '/' ? 'index.html' : rel);
    if (url.host !== 'app' || !file.startsWith(WEB + path.sep) || !fs.existsSync(file)) return new Response('', { status: 404 });
    const res = await net.fetch(pathToFileURL(file).href);
    const headers = new Headers(res.headers);
    headers.set(
      'content-security-policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' blob: https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    );
    return new Response(res.body, { status: 200, headers });
  });
  buildMenu();
  waiting.push(...tpackIn(process.argv.slice(1)));
  createWindow();
  app.on('activate', () => win ?? createWindow());
});
app.on('window-all-closed', () => app.quit());
