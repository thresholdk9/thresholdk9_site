/**
 * Threshold K9: Client Intake Google Sheet receiver (Google Apps Script).
 *
 * The website's intake form POSTs each submission here as JSON; this adds it as a new row.
 * Columns are created automatically from the form's field names, so new form fields just appear as new columns.
 *
 * One-time setup (about 5 minutes), in the Google account that should own the Sheet:
 *   1. Create a Google Sheet named "Threshold K9 Client Intake".
 *   2. Extensions → Apps Script. Delete what's there, paste this whole file, click Save.
 *   3. Deploy → New deployment → type "Web app".
 *      Execute as: Me.  Who has access: Anyone.  Click Deploy and approve the permissions.
 *   4. Copy the Web app URL (ends in /exec).
 *   5. Cloudflare → Workers & Pages → thresholdk9-site → Settings → Variables and Secrets → Add:
 *      name SHEET_WEBHOOK_URL, tick "Secret" (encrypt), paste the URL, Deploy.
 *
 * "Anyone" here means anyone holding the exact URL can add a row, which is why the URL is stored as a secret.
 * The Sheet itself stays private to the owner.
 */
function doPost(e) {
  var data = JSON.parse(e.postData.contents);
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var lastCol = sheet.getLastColumn();
    var headers = lastCol ? sheet.getRange(1, 1, 1, lastCol).getValues()[0] : [];
    Object.keys(data).forEach(function (key) {
      if (headers.indexOf(key) === -1) {
        headers.push(key);
        sheet.getRange(1, headers.length).setValue(key).setFontWeight('bold');
      }
    });
    var row = headers.map(function (h) { return data[h] === undefined ? '' : String(data[h]); });
    sheet.appendRow(row);
    if (sheet.getFrozenRows() === 0) sheet.setFrozenRows(1);
  } finally {
    lock.releaseLock();
  }
  return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
}
