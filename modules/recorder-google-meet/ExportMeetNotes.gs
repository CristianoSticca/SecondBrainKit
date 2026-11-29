/**
 * Second Brain Kit - export Google Meet notes (Gemini) and transcripts as Markdown.
 *
 * Copies the Google Docs that Meet creates ("Notes by Gemini", transcripts) into a
 * Drive folder as plain .md files. Google Drive for desktop syncs that folder to your
 * computer, where your agent can read it.
 *
 * Setup (once):
 *   1. Open script.google.com with the Google account you use for Meet, create a new
 *      project and paste this file.
 *   2. Check the settings below (folder name, title markers in your Meet language).
 *   3. Run `setup` and authorize: it creates the folder, exports the last month and
 *      schedules a daily export at 20-21 in your account's time zone.
 */

const EXPORT_FOLDER = 'SecondBrain-Export';
const BACKFILL_DAYS = 31;
const TITLE_MARKERS = ['Notes by Gemini', 'Appunti di Gemini', 'Transcript', 'Trascrizione'];
const EXPORT_HOUR = 20;
const MAX_RUNTIME_MS = 5 * 60 * 1000; // below the 6-minute Apps Script limit

function setup() {
  getExportFolder_();
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'exportNewMeetNotes')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('exportNewMeetNotes').timeBased().everyDays(1).atHour(EXPORT_HOUR).create();
  exportNewMeetNotes();
}

function exportNewMeetNotes() {
  const started = Date.now();
  const props = PropertiesService.getUserProperties();
  const since = props.getProperty('lastRun')
    ? new Date(Number(props.getProperty('lastRun')) - 24 * 3600 * 1000) // one day of overlap
    : new Date(Date.now() - BACKFILL_DAYS * 24 * 3600 * 1000);

  const folder = getExportFolder_();
  const existing = new Set();
  const it = folder.getFiles();
  while (it.hasNext()) existing.add(it.next().getName());

  const titleQuery = TITLE_MARKERS.map(m => `title contains '${m}'`).join(' or ');
  const query = `mimeType = 'application/vnd.google-apps.document' and trashed = false` +
    ` and (${titleQuery}) and modifiedDate > '${since.toISOString()}'`;

  let exported = 0, skipped = 0, failed = 0, completed = true;
  const files = DriveApp.searchFiles(query);
  while (files.hasNext()) {
    if (Date.now() - started > MAX_RUNTIME_MS) { completed = false; break; }
    const file = files.next();
    const name = safeName_(file.getName()) + '.md';
    if (existing.has(name)) { skipped++; continue; }
    try {
      folder.createFile(name, toMarkdown_(file), MimeType.PLAIN_TEXT);
      existing.add(name);
      exported++;
    } catch (e) {
      failed++;
      console.warn(`Export failed for "${file.getName()}": ${e}`);
    }
  }

  // Move the checkpoint only when the run finished; otherwise the next run resumes.
  if (completed) props.setProperty('lastRun', String(started));
  console.log(`Exported ${exported}, already present ${skipped}, failed ${failed}, complete: ${completed}`);
}

function toMarkdown_(file) {
  const doc = DocumentApp.openById(file.getId());
  const header = [
    '---',
    `source-title: "${file.getName().replace(/"/g, "'")}"`,
    `source-url: ${file.getUrl()}`,
    `created: ${file.getDateCreated().toISOString()}`,
    `modified: ${file.getLastUpdated().toISOString()}`,
    '---',
    '',
  ];
  const tabs = flattenTabs_(doc.getTabs());
  const body = tabs.length > 1
    ? tabs.map(t => `## [Tab] ${t.getTitle()}\n\n${t.asDocumentTab().getBody().getText()}`).join('\n\n')
    : doc.getBody().getText();
  return header.join('\n') + body + '\n';
}

function flattenTabs_(tabs) {
  return tabs.reduce((all, t) => all.concat([t], flattenTabs_(t.getChildTabs())), []);
}

function getExportFolder_() {
  const found = DriveApp.getRootFolder().getFoldersByName(EXPORT_FOLDER);
  return found.hasNext() ? found.next() : DriveApp.getRootFolder().createFolder(EXPORT_FOLDER);
}

function safeName_(name) {
  return name.replace(/[\\/:*?"<>|]/g, '-').slice(0, 180);
}
