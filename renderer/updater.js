// Auto-update UI (lib/updater.js): a sidebar button when a new version is out, plus the Updates row in Settings.
const UpdaterUI = (() => {
  let update = null;

  function show(u) {
    update = u;
    $('#updateBox').hidden = !u;
    if (u) {
      $('#updateLabel').textContent = `Update to ${u.version}`;
      $('#updateBtn').dataset.tip = u.size ? `Downloads ${fmtSize(u.size)}, then restarts Launchpad` : 'Downloads the update, then restarts Launchpad';
    }
  }

  async function install() {
    if (!update) return;
    const btn = $('#updateBtn');
    btn.disabled = true;
    $('#updateLabel').textContent = 'Starting…';
    $('#updateBar').hidden = false;
    const r = await lp.update.download();
    if (!r.ok) {
      btn.disabled = false;
      $('#updateBar').hidden = true;
      show(update);
      toast(`Couldn’t update: ${r.error}`, true);
    }
    // On success Launchpad restarts into the new version.
  }

  lp.update.onAvailable((u) => {
    const first = !update;
    show(u);
    if (first) toast(`Launchpad ${u.version} is ready to install`);
  });
  lp.update.onProgress((p) => {
    const bar = $('#updateBar');
    const fill = bar.firstElementChild;
    if (p.total) {
      bar.classList.remove('indeterminate');
      fill.style.width = `${Math.round((p.received / p.total) * 100)}%`;
      $('#updateLabel').textContent = `${p.phase} ${Math.round((p.received / p.total) * 100)}%`;
    } else {
      bar.classList.add('indeterminate');
      $('#updateLabel').textContent = p.phase === 'Restarting' ? 'Restarting…' : `${p.phase}…`;
    }
  });
  $('#updateBtn').addEventListener('click', install);
  lp.update.state().then((s) => { if (s.update) show(s.update); });

  // The Updates row in Settings.
  async function checkNow(statusEl, button) {
    button.disabled = true;
    statusEl.textContent = 'Checking…';
    const r = await lp.update.check();
    button.disabled = false;
    if (!r.ok) { statusEl.textContent = r.error; return; }
    if (r.update) {
      statusEl.textContent = `Version ${r.update.version} is available. Install it from the sidebar.`;
      show(r.update);
    } else statusEl.textContent = `You’re up to date (${r.current}).`;
  }

  return { checkNow, install };
})();
