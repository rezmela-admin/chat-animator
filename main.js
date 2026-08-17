const {
  app,
  BrowserWindow,
  dialog,
  session,
  desktopCapturer,
  ipcMain,
  net,
  protocol,
  safeStorage
} = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs/promises');
const { normalizeFit, SCHEMA_VERSION } = require('./shared/fit-schema');
const { CredentialStore } = require('./main/credential-store');
const { AvatarLibrary } = require('./main/avatar-library');
const avatarImageProcessor = require('./main/avatar-image-processor');
const {
  AvatarGenerationService,
  ALLOWED_QUALITY,
  MAX_RETRY_LIMIT
} = require('./main/avatar-generation-service');

protocol.registerSchemesAsPrivileged([{
  scheme: 'chat-avatar',
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
}]);

const applicationDataPath = process.env.CHAT_ANIMATOR_USER_DATA_PATH
  ? path.resolve(process.env.CHAT_ANIMATOR_USER_DATA_PATH)
  : path.join(app.getPath('appData'), 'ChatAnimator');
app.setPath('userData', applicationDataPath);

const fitPath = path.join(applicationDataPath, 'facial-fit.json');
const avatarFitsPath = path.join(applicationDataPath, 'avatar-fits');
const defaultFitPath = path.join(__dirname, 'facial-fit.json');
const credentialPath = path.join(applicationDataPath, 'openai-key.enc');
const applicationPageUrl = pathToFileURL(path.join(__dirname, 'index.html')).href;
const avatarStudioPageUrl = pathToFileURL(path.join(__dirname, 'creator.html')).href;
const maximumFitPayloadBytes = 16 * 1024;
const maximumMappingPayloadBytes = 2 * 1024 * 1024;
let mainWindow;
let avatarStudioWindow;
const credentialStore = new CredentialStore({ filePath: credentialPath, safeStorage });
const avatarLibrary = new AvatarLibrary(applicationDataPath);
const avatarGenerator = new AvatarGenerationService({
  credentialStore,
  library: avatarLibrary,
  onProgress: progress => sendToTrustedWindows('avatar-generation-progress', progress)
});
let selectedCaptureSourceId = null;

function isTrustedUrl(url) {
  return typeof url === 'string' && [applicationPageUrl, avatarStudioPageUrl]
    .some(pageUrl => url === pageUrl || url.startsWith(`${pageUrl}#`));
}

function sendToTrustedWindows(channel, payload) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && isTrustedUrl(win.webContents.getURL())) {
      win.webContents.send(channel, payload);
    }
  }
}

function assertTrustedSender(event) {
  const senderUrl = event.senderFrame?.url || event.sender.getURL();
  if (!isTrustedUrl(senderUrl)) throw new Error('Rejected IPC request from an untrusted page.');
}

function avatarFitPath(avatarId) {
  if (typeof avatarId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(avatarId)) return null;
  return path.join(avatarFitsPath, `${avatarId}.json`);
}

async function readFit(avatarId) {
  const dedicatedPath = avatarFitPath(avatarId);
  for (const candidate of [dedicatedPath, fitPath, defaultFitPath].filter(Boolean)) {
    try {
      const input = JSON.parse(await fs.readFile(candidate, 'utf8'));
      const normalized = normalizeFit(input);
      if ((candidate === fitPath || candidate === dedicatedPath) && Number(input.version || 0) < SCHEMA_VERSION) {
        try { await writeFit(normalized); }
        catch (error) { console.warn('Could not persist facial-fit migration:', error.message); }
      }
      return normalized;
    } catch (error) {
      if (error.code !== 'ENOENT' && candidate === fitPath) {
        console.warn('Ignoring invalid saved facial fit:', error.message);
      }
    }
  }
  return normalizeFit({});
}

async function writeFit(input) {
  const serializedInput = JSON.stringify(input);
  if (Buffer.byteLength(serializedInput, 'utf8') > maximumFitPayloadBytes) {
    throw new Error('Facial fit payload is too large.');
  }
  const normalized = normalizeFit(input);
  const serialized = `${JSON.stringify(normalized, null, 2)}\n`;
  const dedicatedPath = avatarFitPath(normalized.avatarId);
  const destinations = dedicatedPath ? [dedicatedPath, fitPath] : [fitPath];
  await fs.mkdir(applicationDataPath, { recursive: true });
  if (dedicatedPath) await fs.mkdir(avatarFitsPath, { recursive: true });
  for (const destination of destinations) {
    const temporaryPath = `${destination}.${process.pid}.tmp`;
    await fs.writeFile(temporaryPath, serialized, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temporaryPath, destination);
  }
  return normalized;
}

async function listCaptureSources() {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    fetchWindowIcons: false,
    thumbnailSize: { width: 0, height: 0 }
  });
  return sources.map(source => ({ id: source.id, name: source.name }));
}

async function selectAvatarReference(event) {
  const owner = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  const result = await dialog.showOpenDialog(owner, {
    title: 'Choose an avatar reference image',
    buttonLabel: 'Use as reference',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]
  });
  if (result.canceled || !result.filePaths[0]) return null;
  return avatarGenerator.selectReference(result.filePaths[0]);
}

function validateGenerationInput(input) {
  const source = input && typeof input === 'object' ? input : {};
  if (source.name !== undefined && (typeof source.name !== 'string' || source.name.length > 120)) {
    throw new Error('Invalid avatar name.');
  }
  if (source.quality !== undefined && !ALLOWED_QUALITY.has(source.quality)) {
    throw new Error('Invalid generation quality.');
  }
  if (source.retryLimit !== undefined
    && (!Number.isInteger(source.retryLimit) || source.retryLimit < 0 || source.retryLimit > MAX_RETRY_LIMIT)) {
    throw new Error('Invalid avatar retry limit.');
  }
  return { name: source.name, quality: source.quality, retryLimit: source.retryLimit };
}

function registerIpcHandlers() {
  ipcMain.handle('load-facial-fit', async (event, avatarId) => {
    assertTrustedSender(event);
    return readFit(avatarId);
  });
  ipcMain.handle('save-facial-fit', async (event, fit) => {
    assertTrustedSender(event);
    return writeFit(fit);
  });
  ipcMain.handle('list-capture-sources', async event => {
    assertTrustedSender(event);
    return listCaptureSources();
  });
  ipcMain.handle('select-capture-source', async (event, sourceId) => {
    assertTrustedSender(event);
    if (typeof sourceId !== 'string' || sourceId.length > 256) throw new Error('Invalid capture source.');
    const sources = await listCaptureSources();
    if (!sources.some(source => source.id === sourceId)) throw new Error('The selected capture source is no longer available.');
    selectedCaptureSourceId = sourceId;
    return true;
  });
  ipcMain.handle('get-openai-key-status', async event => {
    assertTrustedSender(event);
    return credentialStore.status();
  });
  ipcMain.handle('save-openai-key', async (event, input) => {
    assertTrustedSender(event);
    if (!input || typeof input !== 'object') throw new Error('Invalid API key settings.');
    return credentialStore.save(input.key, { remember: input.remember !== false });
  });
  ipcMain.handle('remove-openai-key', async event => {
    assertTrustedSender(event);
    return credentialStore.remove();
  });
  ipcMain.handle('test-openai-key', async event => {
    assertTrustedSender(event);
    return avatarGenerator.testConnection();
  });
  ipcMain.handle('select-avatar-reference', async event => {
    assertTrustedSender(event);
    return selectAvatarReference(event);
  });
  ipcMain.handle('clear-avatar-reference', async event => {
    assertTrustedSender(event);
    avatarGenerator.clearReference();
    return true;
  });
  ipcMain.handle('generate-avatar', async (event, input) => {
    assertTrustedSender(event);
    return avatarGenerator.generate(validateGenerationInput(input));
  });
  ipcMain.handle('cancel-avatar-generation', async event => {
    assertTrustedSender(event);
    return avatarGenerator.cancel();
  });
  ipcMain.handle('list-generated-avatars', async event => {
    assertTrustedSender(event);
    return avatarLibrary.list();
  });
  ipcMain.handle('get-active-avatar', async event => {
    assertTrustedSender(event);
    return avatarLibrary.active();
  });
  ipcMain.handle('activate-avatar', async (event, avatarId) => {
    assertTrustedSender(event);
    if (typeof avatarId !== 'string' || avatarId.length > 80) throw new Error('Invalid avatar selection.');
    const descriptor = await avatarLibrary.activate(avatarId);
    sendToTrustedWindows('active-avatar-changed', descriptor);
    return descriptor;
  });
  ipcMain.handle('open-avatar-studio', async event => {
    assertTrustedSender(event);
    createAvatarStudioWindow();
    return true;
  });
  ipcMain.handle('close-avatar-studio', async event => {
    assertTrustedSender(event);
    setImmediate(() => {
      if (avatarStudioWindow && !avatarStudioWindow.isDestroyed()) avatarStudioWindow.close();
    });
    return true;
  });
  ipcMain.handle('save-avatar-mapping', async (event, input) => {
    assertTrustedSender(event);
    if (!input || typeof input !== 'object'
      || Buffer.byteLength(JSON.stringify(input), 'utf8') > maximumMappingPayloadBytes) {
      throw new Error('Invalid sprite mapping.');
    }
    const cleanupEdits = input.cleanupStrokes !== undefined
      ? avatarImageProcessor.validateCleanupEdits(input.cleanupStrokes)
      : avatarImageProcessor.validateEraseEdits(input.eraseStrokes);
    const descriptor = await avatarLibrary.updateMapping(
      input.id,
      input.sprites,
      input.layout,
      input.stateLayouts,
      input.stateScales
    );
    await (input.cleanupStrokes !== undefined
      ? avatarImageProcessor.applyCleanupStrokes({
        directory: avatarLibrary.directory(descriptor.id),
        edits: cleanupEdits
      })
      : avatarImageProcessor.applyEraseStrokes({
      directory: avatarLibrary.directory(descriptor.id),
      edits: cleanupEdits
    }));
    await avatarImageProcessor.createCompositePreview({
      directory: avatarLibrary.directory(descriptor.id),
      manifest: descriptor.manifest,
      destination: path.join(avatarLibrary.directory(descriptor.id), 'preview.jpg')
    });
    return avatarLibrary.get(descriptor.id);
  });
}

function registerAvatarProtocol() {
  protocol.handle('chat-avatar', async request => {
    try {
      const url = new URL(request.url);
      const filePath = avatarLibrary.assetPath(url.hostname, decodeURIComponent(url.pathname));
      return net.fetch(pathToFileURL(filePath).href);
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function registerCaptureHandler() {
  session.defaultSession.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (!isTrustedUrl(request.frame?.url) || !request.audioRequested || !selectedCaptureSourceId) {
        callback({});
        return;
      }
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const selectedSource = sources.find(source => source.id === selectedCaptureSourceId);
      callback(selectedSource ? { video: selectedSource, audio: 'loopback' } : {});
    } catch (error) {
      console.error('Display capture request failed:', error);
      callback({});
    }
  });
}

function createWindow(options = {}) {
  const win = new BrowserWindow({
    width: options.width || 980,
    height: options.height || 720,
    show: options.show ?? true,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: '#0b1020',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  return win;
}

function createAvatarStudioWindow(options = {}) {
  if (avatarStudioWindow && !avatarStudioWindow.isDestroyed()) {
    if (avatarStudioWindow.isMinimized()) avatarStudioWindow.restore();
    avatarStudioWindow.show();
    avatarStudioWindow.focus();
    return avatarStudioWindow;
  }
  const win = new BrowserWindow({
    width: options.width || 1440,
    height: options.height || 920,
    show: options.show ?? true,
    minWidth: 1040,
    minHeight: 700,
    title: 'Avatar Studio · Chat Animator',
    backgroundColor: '#090e1d',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });
  avatarStudioWindow = win;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  win.on('closed', () => {
    if (avatarStudioWindow === win) avatarStudioWindow = null;
  });
  win.loadFile(path.join(__dirname, 'creator.html'));
  return win;
}

function bootstrap() {
  const hasSingleInstanceLock = app.requestSingleInstanceLock();
  if (!hasSingleInstanceLock) {
    app.quit();
    return;
  }

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    registerAvatarProtocol();
    registerIpcHandlers();
    registerCaptureHandler();
    mainWindow = createWindow();
    app.on('activate', () => {
      if (!mainWindow || mainWindow.isDestroyed()) mainWindow = createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => avatarGenerator.cancel());
}

if (process.env.CHAT_ANIMATOR_IMPORT_ONLY !== '1') bootstrap();

module.exports = {
  bootstrap,
  createAvatarStudioWindow,
  createWindow,
  registerAvatarProtocol,
  registerCaptureHandler,
  registerIpcHandlers,
  readFit,
  writeFit
};
