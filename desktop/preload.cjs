const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tpackDesktop', {
  /** Fichiers ouverts par double-clic, « Ouvrir avec » ou le Dock. */
  onOpenFile(callback) {
    ipcRenderer.on('open-file', (_event, file) => callback(file));
    ipcRenderer.send('ready');
  },
});
