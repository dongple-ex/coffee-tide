const POLL_MS = 5 * 60_000;

function bindTrayLifecycle({ app, powerMonitor, getTray, receiver }) {
  let stopped = false;
  let suspended = false;
  let timer = null;
  let polling = null;
  let resumePending = false;
  const active = () => !stopped && !suspended && receiver?.enabled() === true;
  const poll = async () => {
    clearTimeout(timer);
    if (!active()) { return; }
    if (polling) { resumePending = true; return; }
    polling = new AbortController();
    try {
      await receiver.poll(polling.signal);
    } catch (error) {
      if (!polling.signal.aborted) { receiver.onError(error); }
    } finally {
      polling = null;
      if (active()) { timer = setTimeout(poll, resumePending ? 0 : POLL_MS); }
      resumePending = false;
    }
  };
  const suspend = () => {
    suspended = true;
    clearTimeout(timer);
    resumePending = false;
    polling?.abort();
  };
  const resume = () => {
    suspended = false;
    void poll();
  };
  app.on('window-all-closed', () => {
    const tray = getTray();
    if (stopped || !receiver?.enabled() || !tray || tray.isDestroyed()) { app.quit(); }
  });
  if (receiver) {
    powerMonitor.on('suspend', suspend);
    powerMonitor.on('resume', resume);
    app.once('will-quit', () => {
      stopped = true;
      suspend();
      powerMonitor.off('suspend', suspend);
      powerMonitor.off('resume', resume);
    });
    void poll();
  }
}

module.exports = { bindTrayLifecycle };
