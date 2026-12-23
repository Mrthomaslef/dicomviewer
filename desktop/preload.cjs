const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tpackDesktop', {
  /** Fichiers ouverts par double-clic, « Ouvrir avec » ou le Dock. */
  onOpenFile(callback) {
    ipcRenderer.on('open-file', (_event, file) => callback(file));
    ipcRenderer.send('ready');
  },
  /** Mise à jour disponible : { full } vaut true s'il faut retélécharger l'application. */
  onUpdate(callback) {
    ipcRenderer.on('update', (_event, info) => callback(info));
    ipcRenderer.send('update-listening');
  },
  /** Applique la mise à jour. L'examen ouvert est confié à l'application, qui le rouvre ensuite. */
  applyUpdate(openExam) {
    ipcRenderer.send('update-apply', openExam ?? null);
  },
});
