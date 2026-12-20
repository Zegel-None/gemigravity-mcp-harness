/**
 * Google Apps Script (GAS) Cloud Dead-Man's Switch Sentinel
 * Runs on a 30-minute time-driven trigger.
 * Inspects Overview!A1 UTC ISO heartbeat written every 15m by the local workstation.
 * If heartbeat age exceeds 40 minutes, dispatches an outage alert email via MailApp.
 */
var HEARTBEAT_SHEET_NAME = 'Overview';
var HEARTBEAT_CELL = 'A1';
var MAX_STALE_MINUTES = 40;

function checkDeadMansSwitch(alertRecipient, nowOverrideMs) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(HEARTBEAT_SHEET_NAME);
  if (!sheet) {
    throw new Error('Missing Overview sheet');
  }

  var rawHeartbeat = sheet.getRange(HEARTBEAT_CELL).getValue();
  var heartbeatMs = rawHeartbeat instanceof Date
    ? rawHeartbeat.getTime()
    : Date.parse(String(rawHeartbeat || ''));

  var nowMs = typeof nowOverrideMs === 'number' ? nowOverrideMs : Date.now();
  var ageMinutes = isNaN(heartbeatMs) ? Infinity : (nowMs - heartbeatMs) / 60000;

  if (ageMinutes > MAX_STALE_MINUTES) {
    var recipient = alertRecipient || Session.getActiveUser().getEmail();
    MailApp.sendEmail({
      to: recipient,
      subject: '[Agent-Report] ALERT: Local Harness Workstation Heartbeat Stale (>40m)',
      body:
        'Overview!A1 UTC heartbeat (' +
        String(rawHeartbeat) +
        ') is ' +
        (isFinite(ageMinutes) ? Math.round(ageMinutes) + ' minutes' : 'invalid/missing') +
        ' old. Verify workstation power, proxy, or watcher daemon.',
    });
    return {alerted: true, ageMinutes: ageMinutes};
  }

  return {alerted: false, ageMinutes: ageMinutes};
}
