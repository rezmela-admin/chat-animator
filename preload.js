const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chatAnimator', {
  loadFacialFit: avatarId => ipcRenderer.invoke('load-facial-fit', avatarId),
  saveFacialFit: fit => ipcRenderer.invoke('save-facial-fit', fit),
  listCaptureSources: () => ipcRenderer.invoke('list-capture-sources'),
  selectCaptureSource: sourceId => ipcRenderer.invoke('select-capture-source', sourceId),
  getOpenAIKeyStatus: () => ipcRenderer.invoke('get-openai-key-status'),
  saveOpenAIKey: settings => ipcRenderer.invoke('save-openai-key', settings),
  removeOpenAIKey: () => ipcRenderer.invoke('remove-openai-key'),
  testOpenAIKey: () => ipcRenderer.invoke('test-openai-key'),
  selectAvatarReference: () => ipcRenderer.invoke('select-avatar-reference'),
  clearAvatarReference: () => ipcRenderer.invoke('clear-avatar-reference'),
  generateAvatar: settings => ipcRenderer.invoke('generate-avatar', settings),
  cancelAvatarGeneration: () => ipcRenderer.invoke('cancel-avatar-generation'),
  listGeneratedAvatars: () => ipcRenderer.invoke('list-generated-avatars'),
  getActiveAvatar: () => ipcRenderer.invoke('get-active-avatar'),
  activateAvatar: avatarId => ipcRenderer.invoke('activate-avatar', avatarId),
  saveAvatarMapping: mapping => ipcRenderer.invoke('save-avatar-mapping', mapping),
  openAvatarStudio: () => ipcRenderer.invoke('open-avatar-studio'),
  closeAvatarStudio: () => ipcRenderer.invoke('close-avatar-studio'),
  onActiveAvatarChanged: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, descriptor) => callback(descriptor);
    ipcRenderer.on('active-avatar-changed', listener);
    return () => ipcRenderer.removeListener('active-avatar-changed', listener);
  },
  onAvatarGenerationProgress: callback => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on('avatar-generation-progress', listener);
    return () => ipcRenderer.removeListener('avatar-generation-progress', listener);
  }
});
