/**
 * Second Brain Kit - daily snapshot of a Google account (agenda, mail to look at, documents touched).
 *
 * Twice a day writes a .md file into the Drive folder "SecondBrain-Context". Google Drive for
 * desktop syncs it to your computer and your agent reads it for the morning and evening routines.
 * It never copies mail bodies: only sender and subject (plus a short excerpt if you enable it).
 *
 * Setup (once per account, for example work and personal):
 *   1. script.google.com -> New project -> paste this file.
 *   2. Set ACCOUNT_LABEL and the other settings below.
 *   3. Run `setup` and authorize.
 */

const ACCOUNT_LABEL = 'work';        // a short label: 'work', 'personal', ...
const INCLUDE_SNIPPETS = false;      // true adds a 160-character excerpt of the last message
const CONTEXT_FOLDER = 'SecondBrain-Context';
const EXPORT_FOLDER = 'SecondBrain-Export'; // excluded from "documents touched"
const MORNING_HOUR = 7;              // before the morning routine
const EVENING_HOUR = 17;             // before the evening wrap-up
const KEEP_DAYS = 14;
const MAIL_QUERY = 'in:inbox newer_than:2d (is:unread OR is:starred OR is:important) ' +
                   '-category:promotions -category:social -category:forums';
const MAX_THREADS = 30;

function setup() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'snapshot')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('snapshot').timeBased().everyDays(1).atHour(MORNING_HOUR).create();
  ScriptApp.newTrigger('snapshot').timeBased().everyDays(1).atHour(EVENING_HOUR).create();
  snapshot();
}

function snapshot() {
  const tz = Session.getScriptTimeZone();
  const now = new Date();
  const moment = Number(Utilities.formatDate(now, tz, 'H')) < 13 ? 'morning' : 'evening';
  const day = Utilities.formatDate(now, tz, 'yyyy-MM-dd');

  const md = [
    '---',
    `account: ${ACCOUNT_LABEL}`,
    `generated: ${now.toISOString()}`,
    `moment: ${moment}`,
    '---',
    `# Context ${ACCOUNT_LABEL} - ${day} ${moment}`,
    '',
    agenda_(now, tz),
    mail_(tz),
    docs_(tz),
  ].join('\n');

  const folder = getFolder_();
  const name = `${day} ${moment} - ${ACCOUNT_LABEL}.md`;
  const old = folder.getFilesByName(name);
  while (old.hasNext()) old.next().setTrashed(true);
  folder.createFile(name, md, MimeType.PLAIN_TEXT);
  cleanup_(folder);
}

function agenda_(now, tz) {
  const out = ['## Agenda'];
  const calendars = CalendarApp.getAllCalendars().filter(c => c.isOwnedByMe() || c.isSelected());
  const defaultId = CalendarApp.getDefaultCalendar().getId();
  [0, 1].forEach(offset => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const events = [];
    calendars.forEach(c => c.getEventsForDay(day).forEach(e => {
      const status = e.getMyStatus();
      if (status === CalendarApp.GuestStatus.NO) return; // declined
      events.push({
        start: e.isAllDayEvent() ? 'all day' : Utilities.formatDate(e.getStartTime(), tz, 'HH:mm'),
        end: e.isAllDayEvent() ? '' : Utilities.formatDate(e.getEndTime(), tz, 'HH:mm'),
        title: e.getTitle(),
        cal: c.getId() === defaultId ? '' : ` _(${c.getName()})_`,
        guests: e.getGuestList().length,
        pending: status === CalendarApp.GuestStatus.INVITED || status === CalendarApp.GuestStatus.MAYBE,
      });
    }));
    events.sort((a, b) => a.start.localeCompare(b.start));
    out.push('', `### ${offset === 0 ? 'Today' : 'Tomorrow'} (${Utilities.formatDate(day, tz, 'yyyy-MM-dd EEE')})`);
    if (!events.length) out.push('- no events');
    events.forEach(e => out.push(`- ${e.start}${e.end ? '-' + e.end : ''} ${e.title}${e.cal}` +
      (e.guests ? ` · ${e.guests} guests` : '') + (e.pending ? ' · ⚠️ to confirm' : '')));
  });
  return out.join('\n') + '\n';
}

function mail_(tz) {
  const out = ['## Mail to look at (last 2 days)'];
  const threads = GmailApp.search(MAIL_QUERY, 0, MAX_THREADS);
  if (!threads.length) out.push('- none');
  threads.forEach(t => {
    const last = t.getMessages()[t.getMessageCount() - 1];
    const flags = [t.isUnread() ? 'unread' : '', t.hasStarredMessages() ? '⭐' : '', t.isImportant() ? 'important' : '']
      .filter(Boolean).join(', ');
    let line = `- ${Utilities.formatDate(last.getDate(), tz, 'MM-dd HH:mm')} · ${sender_(last.getFrom())} · "${t.getFirstMessageSubject()}"` +
      (t.getMessageCount() > 1 ? ` (${t.getMessageCount()} messages)` : '') + (flags ? ` · ${flags}` : '');
    if (INCLUDE_SNIPPETS) line += `\n  > ${last.getPlainBody().replace(/\s+/g, ' ').slice(0, 160)}`;
    out.push(line);
  });
  return out.join('\n') + '\n';
}

function docs_(tz) {
  const out = ['## Documents I changed (last 2 days)'];
  const since = new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();
  const files = DriveApp.searchFiles(`modifiedDate > '${since}' and trashed = false and 'me' in owners`);
  let n = 0;
  while (files.hasNext() && n < 20) {
    const f = files.next();
    // Skip meeting notes (processed by the meetings module) and the kit's own folders.
    if (/Notes by Gemini|Appunti di Gemini|Transcript/.test(f.getName())) continue;
    const parent = f.getParents().hasNext() ? f.getParents().next().getName() : '';
    if ([CONTEXT_FOLDER, EXPORT_FOLDER].includes(parent)) continue;
    out.push(`- ${Utilities.formatDate(f.getLastUpdated(), tz, 'MM-dd HH:mm')} · ${f.getName()} · ${f.getUrl()}`);
    n++;
  }
  if (!n) out.push('- none');
  return out.join('\n') + '\n';
}

function sender_(from) {
  const m = from.match(/^"?([^"<]+)"?\s*</);
  return m ? m[1].trim() : from;
}

function getFolder_() {
  const found = DriveApp.getRootFolder().getFoldersByName(CONTEXT_FOLDER);
  return found.hasNext() ? found.next() : DriveApp.getRootFolder().createFolder(CONTEXT_FOLDER);
}

function cleanup_(folder) {
  const limit = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (f.getDateCreated().getTime() < limit) f.setTrashed(true);
  }
}
