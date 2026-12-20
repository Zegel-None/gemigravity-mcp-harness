import {randomBytes} from 'node:crypto';
import type {HarnessTasksState} from '@harness/shared-contracts';
import type {BridgeOptions} from './http-transport.ts';

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function encodeBase64Url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

function decodeBase64Url(encoded: string): string {
  return Buffer.from(encoded, 'base64url').toString('utf8');
}

function extractEmailAddress(headerValue: string): string {
  const angleMatch = /<([^>]+)>/.exec(headerValue);
  return (angleMatch ? angleMatch[1] : headerValue).trim().toLowerCase();
}

function hasValidSpfAndDkimPass(authResults: string): boolean {
  const spfPass = /(?:^|[;\s])spf=pass(?:$|[;\s(])/i.test(authResults);
  const dkimPass = /(?:^|[;\s])dkim=pass(?:$|[;\s(])/i.test(authResults);
  return spfPass && dkimPass;
}

export interface GmailHeader {
  name: string;
  value: string;
}

export interface GmailMessageDetail {
  id: string;
  labelIds?: string[];
  payload?: {
    headers?: GmailHeader[];
    body?: {data?: string};
    parts?: Array<{mimeType?: string; body?: {data?: string}}>;
  };
  snippet?: string;
}

export interface NonceChallenge {
  nonceId: string;
  approveToken: string;
  dropToken: string;
  expiresAtMs: number;
}

export interface VerifiedApprovalDecision {
  taskId: string;
  decision: 'APPROVE' | 'DROP';
  messageId: string;
}

/**
 * 0-Token HTML Daily Report Sender ([Agent-Report]).
 */
export class GmailReportSender {
  private readonly opts: BridgeOptions;
  private readonly ownerEmail: string;
  private readonly reportLabel: string;

  constructor(opts: BridgeOptions & {ownerEmail: string; reportLabel?: string}) {
    this.opts = opts;
    this.ownerEmail = opts.ownerEmail;
    this.reportLabel = opts.reportLabel ?? '[Agent-Report]';
  }

  buildHtmlDigest(state: HarnessTasksState, nonceChallenge?: NonceChallenge): string {
    const rows = state.tasks
      .map(
        (task) =>
          `<tr><td>${escapeHtml(task.id)}</td><td>${escapeHtml(task.title)}</td><td>${escapeHtml(
            task.status,
          )}</td><td>${escapeHtml(task.worktreeBranch)}</td></tr>`,
      )
      .join('');

    const nonceSection = nonceChallenge
      ? `<p>Approval Gate Nonce: reply with exact token <code>${escapeHtml(
          nonceChallenge.approveToken,
        )}</code> or <code>${escapeHtml(nonceChallenge.dropToken)}</code> before ${escapeHtml(
          new Date(nonceChallenge.expiresAtMs).toISOString(),
        )}.</p>`
      : '';

    return [
      '<!doctype html><html><body>',
      `<h2>${escapeHtml(this.reportLabel)} Harness Daily Summary (${escapeHtml(state.updatedAtUtc)})</h2>`,
      '<table border="1" cellspacing="0" cellpadding="6">',
      '<thead><tr><th>Task</th><th>Title</th><th>Status</th><th>Branch</th></tr></thead>',
      `<tbody>${rows}</tbody>`,
      '</table>',
      nonceSection,
      '</body></html>',
    ].join('');
  }

  async sendReport(
    state: HarnessTasksState,
    subject: string,
    nonceChallenge?: NonceChallenge,
  ): Promise<{sent: boolean; dryRunRawMime?: string; messageId?: string}> {
    const html = this.buildHtmlDigest(state, nonceChallenge);
    const mime = [
      `From: ${this.ownerEmail}`,
      `To: ${this.ownerEmail}`,
      `Subject: ${this.reportLabel} ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=UTF-8',
      '',
      html,
    ].join('\r\n');

    if (this.opts.dryRun) {
      return {sent: false, dryRunRawMime: mime};
    }

    const res = await this.opts.http.request({
      method: 'POST',
      url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      body: {raw: encodeBase64Url(mime)},
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Gmail send failed with status ${res.status}`);
    }
    const body = (res.body ?? {}) as {id?: string};
    return {sent: true, messageId: body.id};
  }
}

interface StoredChallenge extends NonceChallenge {
  taskId: string;
  consumed: boolean;
}

const STRICT_TOKEN_REGEX = /\b(APPROVE|DROP)-([A-F0-9]{8})\b/g;

/**
 * Cryptographic Nonce Approval Gate over self-to-self Gmail messages.
 * Strictly checks:
 * 1) From header === ownerEmail
 * 2) Authentication-Results contains both spf=pass and dkim=pass
 * 3) Dedicated label present (when configured)
 * 4) Unexpired, single-use exact APPROVE-<HEX> or DROP-<HEX> token (never parses free-form prose)
 */
export class NonceApprovalGate {
  private readonly opts: BridgeOptions;
  private readonly ownerEmail: string;
  private readonly ttlMs: number;
  private readonly requiredLabel: string;
  private readonly challenges = new Map<string, StoredChallenge>();

  constructor(
    opts: BridgeOptions & {
      ownerEmail: string;
      ttlMs?: number;
      requiredLabel?: string;
    },
  ) {
    this.opts = opts;
    this.ownerEmail = opts.ownerEmail.trim().toLowerCase();
    this.ttlMs = opts.ttlMs ?? 30 * 60 * 1000;
    this.requiredLabel = opts.requiredLabel ?? 'Agent-Report';
  }

  issueChallenge(taskId: string): NonceChallenge {
    const nowMs = (this.opts.now ?? (() => Date.now()))();
    const nonceId = randomBytes(4).toString('hex').toUpperCase();
    const challenge: StoredChallenge = {
      taskId,
      nonceId,
      approveToken: `APPROVE-${nonceId}`,
      dropToken: `DROP-${nonceId}`,
      expiresAtMs: nowMs + this.ttlMs,
      consumed: false,
    };
    this.challenges.set(nonceId, challenge);
    return {
      nonceId: challenge.nonceId,
      approveToken: challenge.approveToken,
      dropToken: challenge.dropToken,
      expiresAtMs: challenge.expiresAtMs,
    };
  }

  async pollAndVerifyReplies(): Promise<VerifiedApprovalDecision[]> {
    const nowMs = (this.opts.now ?? (() => Date.now()))();
    const query = encodeURIComponent(`from:${this.ownerEmail} label:${this.requiredLabel}`);
    const listRes = await this.opts.http.request({
      method: 'GET',
      url: `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${query}`,
    });
    if (listRes.status < 200 || listRes.status >= 300) {
      throw new Error(`Gmail messages.list failed with status ${listRes.status}`);
    }

    const listBody = (listRes.body ?? {}) as {messages?: Array<{id: string}>};
    const refs = Array.isArray(listBody.messages) ? listBody.messages : [];
    const decisions: VerifiedApprovalDecision[] = [];

    for (const ref of refs) {
      const msgRes = await this.opts.http.request({
        method: 'GET',
        url: `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
          ref.id,
        )}?format=full`,
      });
      if (msgRes.status < 200 || msgRes.status >= 300) {
        continue;
      }

      const detail = (msgRes.body ?? {}) as GmailMessageDetail;
      const headers = detail.payload?.headers ?? [];
      const fromHeader = headers.find((h) => h.name.toLowerCase() === 'from')?.value ?? '';
      const authHeader =
        headers.find((h) => h.name.toLowerCase() === 'authentication-results')?.value ?? '';

      // Attack Gate 1: exact owner self-send check
      if (extractEmailAddress(fromHeader) !== this.ownerEmail) {
        continue;
      }

      // Attack Gate 2: mandatory SPF pass AND DKIM pass
      if (!hasValidSpfAndDkimPass(authHeader)) {
        continue;
      }

      // Extract raw text body only to match exact cryptographic short-code regex (no prose parsing)
      const bodyParts: string[] = [];
      if (detail.payload?.body?.data) {
        bodyParts.push(decodeBase64Url(detail.payload.body.data));
      }
      for (const part of detail.payload?.parts ?? []) {
        if (part.body?.data) {
          bodyParts.push(decodeBase64Url(part.body.data));
        }
      }
      const rawText = bodyParts.join('\n');

      // Find exact nonces; only single-line or clean token matches consume a pending challenge
      STRICT_TOKEN_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = STRICT_TOKEN_REGEX.exec(rawText)) !== null) {
        const decision = match[1] as 'APPROVE' | 'DROP';
        const nonceId = match[2];
        const challenge = this.challenges.get(nonceId);
        // Attack Gate 3: reject unknown, expired, or already-consumed (replayed) nonces
        if (!challenge || challenge.consumed || nowMs > challenge.expiresAtMs) {
          continue;
        }
        challenge.consumed = true;
        decisions.push({
          taskId: challenge.taskId,
          decision,
          messageId: detail.id,
        });
        break;
      }
    }

    return decisions;
  }
}
