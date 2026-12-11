// Auto-update UI (lib/updater.js): a sidebar button when a new version is out, plus Settings → About → Updates.
// Uses renderer.js globals: $, lp, toast, fmtSize.
const UpdaterUI = (() => {
  let update = null;

  function show(u) {
    update = u;
    $('#updateBox').hidden = !u;
    if (u) {
      $('#updateLabel').textContent = `Update to v${u.version}`;
      $('#updateBtn').dataset.tip = u.size ? `Download ${fmtSize(u.size)} and restart` : 'Download and restart';
    }
  }

  async function install() {
    if (!update) return;
    const btn = $('#updateBtn');
    btn.disabled = true;
    $('#updateLabel').textContent = 'Starting update';
    $('#updateBar').hidden = false;
    const r = await lp.update.download();
    if (!r.ok) {
      btn.disabled = false;
      $('#updateBar').hidden = true;
      show(update);
      toast(`Update failed: ${r.error}`, true);
    }
    // on success Launchpad restarts into the new version
  }

  lp.update.onAvailable((u) => {
    const first = !update;
    show(u);
    if (first) toast(`Launchpad ${u.version} is available`);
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

  // Settings → About → Updates
  async function checkNow(statusEl, button) {
    button.disabled = true;
    statusEl.textContent = 'Checking…';
    const r = await lp.update.check();
    button.disabled = false;
    if (!r.ok) { statusEl.textContent = r.error; return; }
    if (r.update) {
      statusEl.textContent = `Version ${r.update.version} is available. Use the update button in the sidebar.`;
      show(r.update);
    } else statusEl.textContent = `You have the latest version (${r.current}).`;
  }

  return { checkNow, install };
})();
