const all = <T extends HTMLElement = HTMLElement>(selector: string) =>
  [...document.querySelectorAll<T>(selector)];
const items = all<HTMLAnchorElement>('[data-code]');
const views = all<HTMLAnchorElement>('[data-view]');
const viewLinks = document.querySelector<HTMLElement>('.view-links')!;
const releases = all('article[data-device]');
const sheet = document.querySelector<HTMLDialogElement>('#device-sheet')!;
const sidebar = document.querySelector<HTMLElement>('.device-picker')!;
const options = document.querySelector<HTMLElement>('.picker-options')!;
const search = document.querySelector<HTMLInputElement>('.device-search input')!;

const narrow = matchMedia('(max-width: 900px)');

// Hash routes work in both the hosted and offline catalogue, including Back/Forward.
function route(code: string, view: string) {
  return '#' + code + (view === 'latest' ? '' : '/' + view);
}
// The last device route, kept while the hash points at an element on the page.
let shown: string | undefined;
function showRelease() {
  // The skip link and back-to-top target elements on the page, not devices.
  const anchor = location.hash.length > 1 && !!document.getElementById(location.hash.slice(1));
  if (anchor) {
    history.replaceState(null, '', shown || location.pathname + location.search);
    if (shown !== undefined) return;
  }
  const hash = anchor ? '' : location.hash;
  shown = hash;
  const [device, tab] = hash.slice(1).split('/');
  // Only the bare catalogue may select the first device by default.
  const active = hash ? releases.find(item => item.dataset.device === device) : releases[0];
  const view = views.find(link => link.dataset.view === tab) ?? views[0];
  const code = active?.dataset.device;
  document.querySelector('.current-model')!.textContent = active?.dataset.name ?? 'Choose a device';
  const currentCode = document.querySelector<HTMLElement>('.current-code')!;
  currentCode.textContent = code ?? '';
  currentCode.hidden = !active;
  document.querySelector<HTMLElement>('.unavailable')!.hidden = !!active;
  viewLinks.hidden = !active;
  viewLinks.style.setProperty('--tab-index', String(views.indexOf(view)));
  for (const link of items) {
    link.href = route(link.dataset.code!, view.dataset.view!);
    link.ariaCurrent = link.dataset.code === code ? 'true' : null;
  }
  for (const release of releases) release.hidden = release !== active;
  if (active && code) {
    for (const link of views) {
      link.href = route(code, link.dataset.view!);
      link.ariaCurrent = link === view ? 'page' : null;
    }
    for (const panel of active.querySelectorAll<HTMLElement>('[data-panel]')) {
      panel.hidden = panel.dataset.panel !== view.dataset.view;
    }
  }
  const title = active ? active.dataset.name + ' · ' + view.textContent!.trim() : 'No build available';
  document.title = title + ': Synkaeon Downloads';
  document.getElementById('current-view')!.textContent = title;
}

window.addEventListener('hashchange', showRelease);
showRelease();

function filterDevices() {
  const terms = search.value.trim().toLowerCase().split(/\s+/);
  for (const option of items) {
    const label = option.textContent!.toLowerCase();
    option.hidden = !terms.every(term => label.includes(term));
  }
  document.querySelector<HTMLElement>('.no-match')!.hidden = items.some(item => !item.hidden);
}

// Move the same links and search field between the sidebar and native modal.
function placePicker() {
  if (sheet.open) sheet.close();
  const target = narrow.matches ? sheet : sidebar;
  target.append(search.closest('label')!, options);
  search.value = '';
  filterDevices();
}
placePicker();
narrow.addEventListener('change', placePicker);
search.addEventListener('input', filterDevices);
options.addEventListener('click', event => {
  if (sheet.open && event.target instanceof Element && event.target.closest('a')) sheet.close();
});
sheet.addEventListener('close', () => {
  search.value = '';
  filterDevices();
});

const copyStatus = document.querySelector<HTMLElement>('.copy-status')!;
let timeout: number;
let copyAttempt = 0;
function resetFeedback() {
  // A pending clipboard permission prompt may outlive the current device or tab.
  copyAttempt++;
  clearTimeout(timeout);
  copyStatus.textContent = '';
  for (const button of all('.copied')) button.classList.remove('copied');
}
window.addEventListener('hashchange', resetFeedback);
for (const button of all('.copy-hash')) {
  button.addEventListener('click', async () => {
    const code = button.parentElement!.querySelector('code')!;
    resetFeedback();
    const attempt = copyAttempt;
    try {
      await navigator.clipboard.writeText(code.textContent!);
      if (attempt !== copyAttempt) return;
      button.classList.add('copied');
      copyStatus.textContent = code.dataset.hash === 'md5' ? 'MD5 copied' : 'SHA-256 copied';
    } catch {
      if (attempt !== copyAttempt) return;
      const selection = window.getSelection();
      selection?.selectAllChildren(code);
      copyStatus.textContent = 'Checksum selected. Use Copy to save it.';
    }
    timeout = window.setTimeout(resetFeedback, 2200);
  });
}
