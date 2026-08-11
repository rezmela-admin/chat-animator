(function startAvatarStudio() {
  'use strict';

  const bridge = window.chatAnimator;
  const tabs = [...document.querySelectorAll('[data-studio-tab]')];
  const panels = [...document.querySelectorAll('[data-studio-panel]')];
  const mapperRoot = document.getElementById('spriteMapper');
  const generatedResult = document.getElementById('generatedResult');
  const refineEmpty = document.getElementById('refineEmpty');

  function syncRefineEmpty() {
    refineEmpty.hidden = !mapperRoot.hidden || !generatedResult.hidden;
  }

  function navigate(tabName, { focus = false } = {}) {
    const selected = tabs.find(tab => tab.dataset.studioTab === tabName) || tabs[0];
    for (const tab of tabs) {
      const active = tab === selected;
      tab.classList.toggle('active', active);
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.dataset.studioPanel !== selected.dataset.studioTab;
    document.body.dataset.studioTab = selected.dataset.studioTab;
    if (focus) selected.focus();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  const AvatarGeneratorView = window.ChatAnimatorModules?.AvatarGeneratorView;
  const view = AvatarGeneratorView ? new AvatarGeneratorView({
    bridge,
    onActivate: async descriptor => {
      document.title = `${descriptor?.name || 'Built-in avatar'} active · Avatar Studio`;
    },
    onNavigate: tabName => navigate(tabName)
  }) : null;

  for (const tab of tabs) tab.addEventListener('click', () => navigate(tab.dataset.studioTab));
  for (const button of document.querySelectorAll('[data-go-studio-tab]')) {
    button.addEventListener('click', () => navigate(button.dataset.goStudioTab, { focus: true }));
  }
  document.getElementById('closeAvatarStudio').addEventListener('click', () => {
    if (bridge?.closeAvatarStudio) void bridge.closeAvatarStudio();
    else window.close();
  });

  const visibilityObserver = new MutationObserver(syncRefineEmpty);
  visibilityObserver.observe(mapperRoot, { attributes: true, attributeFilter: ['hidden'] });
  visibilityObserver.observe(generatedResult, { attributes: true, attributeFilter: ['hidden'] });
  syncRefineEmpty();

  window.chatAnimatorStudioDebug = {
    ready: false,
    navigate,
    openSpriteMapper: descriptor => view?.openMapping(descriptor),
    getSpriteMapperState: () => view?.mapper?.getSnapshot() || null,
    getState: () => ({
      activeTab: document.body.dataset.studioTab,
      mapperVisible: !mapperRoot.hidden,
      previewWidth: document.getElementById('spriteFacePreviewCanvas').width
    })
  };

  async function initialize() {
    navigate('create');
    if (!view) throw new Error('Avatar Studio could not initialize its interface.');
    await view.initialize();
    window.chatAnimatorStudioDebug.ready = true;
  }

  window.addEventListener('beforeunload', () => {
    visibilityObserver.disconnect();
    view?.dispose();
  });

  void initialize().catch(error => {
    console.error('Could not initialize Avatar Studio:', error);
    document.body.dataset.studioState = 'error';
  });
})();
