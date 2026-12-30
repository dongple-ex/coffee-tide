(() => {
  const { core, event } = window.__TAURI__;
  const call = (name, value) => core.invoke('barista', { action: { name, value } });
  const fire = (name, value) => {
    void call(name, value).catch(error => console.error('Desktop command failed:', error));
  };

  const stateListeners = new Set();
  const subscription = event.listen('barista-state', ({ payload }) => {
    for (const listener of stateListeners) {
      listener(payload);
    }
  });

  window.barista = {
    ready: () => subscription.then(() => call('ready')),
    openWeb: () => fire('openWeb'),
    action: name => fire('action', name),
    hide: () => fire('hide'),
    appearance: value => fire('appearance', value),
    chatOpen: open => fire('chatOpen', open),
    chatSend: value => call('chatSend', value),
    aiStatus: () => call('aiStatus'),
    aiModels: value => call('aiModels', value),
    aiModelSave: value => call('aiModelSave', value),
    aiUsage: () => fire('aiUsage'),
    regions: value => fire('regions', value),
    onState: listener => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
  };

  document.getElementById('drag-handle').addEventListener('pointerdown', event => {
    if (event.isPrimary && event.button === 0) {
      fire('drag');
    }
  });
})();
