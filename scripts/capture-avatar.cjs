const { app, BrowserWindow } = require('electron');
const fs = require('fs/promises');
const path = require('path');

app.disableHardwareAcceleration();

async function waitForAvatar(win) {
  await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const started = Date.now();
    const check = () => {
      const base = document.getElementById('avatarBase');
      if (window.chatAnimatorDebug?.ready && base?.complete && base.naturalWidth > 0) return resolve();
      if (Date.now() - started > 10000) return reject(new Error('Avatar did not finish loading.'));
      setTimeout(check, 100);
    };
    check();
  })`);
  await new Promise(resolve => setTimeout(resolve, 500));
}

async function captureAvatar(win, filename) {
  const bounds = await win.webContents.executeJavaScript(`(() => {
    const rect = document.querySelector('.avatar').getBoundingClientRect();
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    };
  })()`);
  const image = await win.webContents.capturePage(bounds);
  const outputDirectory = path.join(__dirname, '..', 'artifacts');
  await fs.mkdir(outputDirectory, { recursive: true });
  await fs.writeFile(path.join(outputDirectory, filename), image.toPNG());
}

async function captureWindow(win, filename) {
  const image = await win.webContents.capturePage();
  const outputDirectory = path.join(__dirname, '..', 'artifacts');
  await fs.mkdir(outputDirectory, { recursive: true });
  await fs.writeFile(path.join(outputDirectory, filename), image.toPNG());
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 1100,
    height: 900,
    webPreferences: { contextIsolation: false }
  });

  try {
    await win.loadFile(path.join(__dirname, '..', 'index.html'));
    await waitForAvatar(win);
    await captureWindow(win, 'debug-app-current.png');
    await win.webContents.executeJavaScript(`(() => {
      const states = {
        eyes: ['neutralOpen', 'softHalfBlink', 'fullyClosedBlink', 'slightlyNarrowed', 'slightlyWidened'],
        brows: ['neutral', 'slightLift', 'strongLift', 'slightInwardTension', 'asymmetricalLeftLift', 'asymmetricalRightLift'],
        mouth: ['neutralClosed', 'slightOpen', 'mediumSpeakingOpen', 'wideEmphasisOpen', 'rounded', 'smileBiased', 'narrowTense']
      };
      for (const [kind, names] of Object.entries(states)) {
        for (const state of names) window.chatAnimatorDebug.setState(kind, state);
      }
      window.chatAnimatorDebug.setState('eyes', 'neutralOpen');
      window.chatAnimatorDebug.setState('brows', 'neutral');
      window.chatAnimatorDebug.setState('mouth', 'neutralClosed');
    })()`);
    await captureAvatar(win, 'debug-avatar-current.png');
    await win.webContents.executeJavaScript(`window.chatAnimatorDebug.setState('mouth', 'wideEmphasisOpen')`);
    await new Promise(resolve => setTimeout(resolve, 150));
    await captureAvatar(win, 'debug-avatar-speaking.png');
    await win.webContents.executeJavaScript(`document.body.classList.add('clean-mode')`);
    await new Promise(resolve => setTimeout(resolve, 150));
    await captureWindow(win, 'debug-avatar-only.png');
  } finally {
    win.destroy();
    app.quit();
  }
}).catch(error => {
  console.error(error);
  app.exit(1);
});
