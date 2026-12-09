// Threshold K9 admin: small helpers for the admin pages.

// Dog photos: choosing a photo uploads it right away, shrunk in the browser to about 1200px
// so a 5 MB phone photo becomes ~200 KB. If shrinking isn't possible, the original is sent.
document.querySelectorAll('form.photo-form input[type=file]').forEach((input) => {
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    const form = input.closest('form');
    const label = input.closest('label');
    if (label) label.firstChild.textContent = 'Uploading…';
    let upload = file;
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
      if (blob) upload = new File([blob], 'photo.jpg', { type: 'image/jpeg' });
    } catch (e) { /* send the original */ }
    const data = new FormData();
    data.append('photo', upload);
    const res = await fetch(form.action, { method: 'POST', body: data });
    window.location.href = res.url || window.location.href;
  });
});

// Ask before anything destructive (buttons with data-confirm).
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-confirm]');
  if (b && !window.confirm(b.dataset.confirm)) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);

// Drafting buttons: show that something is happening (a draft takes about a minute).
document.querySelectorAll('form').forEach((form) => {
  form.addEventListener('submit', (e) => {
    const b = e.submitter || form.querySelector('button[data-busy]');
    if (b && b.dataset.busy) {
      setTimeout(() => { b.disabled = true; b.classList.add('busy'); b.textContent = b.dataset.busy; }, 0);
    }
  });
});

// Photos of handwritten pages: shrunk in the browser to about 2000px (still sharp enough to read handwriting)
// before uploading. Forms with class "auto" upload as soon as photos are chosen.
async function shrinkPage(file) {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
    return blob ? new File([blob], 'page.jpg', { type: 'image/jpeg' }) : file;
  } catch (e) { return file; }
}
document.querySelectorAll('form.shrink-form').forEach((form) => {
  const send = async (button) => {
    const data = new FormData(form);
    const input = form.querySelector('input[type=file]');
    data.delete(input.name);
    for (const f of input.files) data.append(input.name, await shrinkPage(f));
    const res = await fetch(form.action, { method: 'POST', body: data });
    window.location.href = res.url || window.location.href;
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  if (form.classList.contains('auto')) {
    const input = form.querySelector('input[type=file]');
    input.addEventListener('change', () => {
      if (!input.files.length) return;
      const label = input.closest('label');
      if (label) label.firstChild.textContent = 'Uploading…';
      send();
    });
  }
});

// Integration Plan editor: add and remove table rows.
document.querySelectorAll('.plan-form').forEach((form) => {
  const rows = form.querySelector('.plan-rows');
  const tpl = form.querySelector('#plan-row-template');
  form.querySelector('.add-row')?.addEventListener('click', () => {
    rows.appendChild(tpl.content.cloneNode(true));
    rows.lastElementChild.querySelector('textarea')?.focus();
  });
  form.addEventListener('click', (e) => {
    const b = e.target.closest('.remove-row');
    if (b && window.confirm('Remove this row?')) b.closest('.plan-row').remove();
  });
});

// Dropdowns with class "auto" (package tracker: does this booking use a session?) save as soon as they change.
document.querySelectorAll('select.auto').forEach((sel) => sel.addEventListener('change', () => sel.form.submit()));

// Copy-to-clipboard buttons (data-copy="text").
document.querySelectorAll('[data-copy]').forEach((b) => {
  b.addEventListener('click', async () => {
    const was = b.textContent;
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; }
    catch (e) { window.prompt('Copy this link:', b.dataset.copy); }
    setTimeout(() => { b.textContent = was; }, 1500);
  });
});
