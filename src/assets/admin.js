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
