const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('tpackDesktop', {
  /** Fichiers ouverts par double-clic, « Ouvrir avec » ou le Dock. */
  onOpenFile(callback) {
    ipcRenderer.on('open-file', (_event, file) => callback(file));
    ipcRenderer.send('ready');
  },
  /** Plusieurs fichiers ou un dossier : la page les lit elle-même, à son rythme. */
  onOpenFiles(callback) {
    ipcRenderer.on('open-files', (_event, files) => callback(files));
  },
  /** Compte rendu assisté : Claude Code de cet ordinateur. */
  ai: {
    status: () => ipcRenderer.invoke('ai-status'),
    setup: () => ipcRenderer.invoke('ai-setup'),
    start: (o) => ipcRenderer.invoke('ai-start', o),
    ask: (o) => ipcRenderer.invoke('ai-ask', o),
    stop: () => ipcRenderer.invoke('ai-stop'),
  },
  checkUpdate: () => ipcRenderer.invoke('update-check'),
  onUpdateProgress(callback) {
    ipcRenderer.on('update-progress', (_event, ratio) => callback(ratio));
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
