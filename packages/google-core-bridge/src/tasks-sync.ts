import {sanitizeRemoteSandboxBranch, type HarnessTasksState} from '@harness/shared-contracts';
import type {BridgeOptions} from './http-transport.ts';

interface GoogleTaskItem {
  id: string;
  title?: string;
  notes?: string;
  status?: 'needsAction' | 'completed';
  updated?: string;
}

interface GoogleTasksListResponse {
  items?: GoogleTaskItem[];
}

export interface TasksSyncResult {
  nextState: HarnessTasksState;
  enqueuedTaskIds: string[];
  dryRunOps: string[];
}

function parseRiskLevel(notes: string | undefined): 'low' | 'medium' | 'high' {
  if (!notes) {
    return 'medium';
  }
  const match = /risk\s*[:=]\s*(low|medium|high)/i.exec(notes);
  if (!match) {
    return 'medium';
  }
  return match[1].toLowerCase() as 'low' | 'medium' | 'high';
}

function nextBdTaskId(existingIds: Set<string>): string {
  let maxNum = 100;
  for (const id of existingIds) {
    const match = /^bd-(\d+)$/.exec(id);
    if (match) {
      maxNum = Math.max(maxNum, Number(match[1]));
    }
  }
  let candidate = maxNum + 1;
  while (existingIds.has(`bd-${candidate}`)) {
    candidate += 1;
  }
  const newId = `bd-${candidate}`;
  existingIds.add(newId);
  return newId;
}

/**
 * L1 0-Token Outbound Google Tasks ([Agent-Inbox]) <-> .harness/tasks.json Syncer.
 * All remote tasks are strictly quarantined into `sandbox/<id>` worktree branches.
 */
export class TasksInboxSync {
  private readonly opts: BridgeOptions;
  private readonly tasklistId: string;

  constructor(opts: BridgeOptions & {tasklistId: string}) {
    this.opts = opts;
    this.tasklistId = opts.tasklistId;
  }

  async syncOnce(localState: HarnessTasksState): Promise<TasksSyncResult> {
    const nowIso = new Date((this.opts.now ?? (() => Date.now()))()).toISOString();
    const listUrl = `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(
      this.tasklistId,
    )}/tasks?showCompleted=false&showHidden=false`;

    const response = await this.opts.http.request({
      method: 'GET',
      url: listUrl,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Google Tasks list request failed with status ${response.status}`);
    }

    const payload = (response.body ?? {}) as GoogleTasksListResponse;
    const remoteItems = Array.isArray(payload.items) ? payload.items : [];

    const nextTasks = localState.tasks.map((task) => ({...task}));
    const existingIds = new Set(nextTasks.map((t) => t.id));
    const existingExternalIds = new Set(
      nextTasks.map((t) => t.externalGoogleTaskId).filter((v): v is string => Boolean(v)),
    );

    const enqueuedTaskIds: string[] = [];
    const dryRunOps: string[] = [];

    for (const item of remoteItems) {
      if (item.status === 'completed' || !item.id || existingExternalIds.has(item.id)) {
        continue;
      }

      const localId = nextBdTaskId(existingIds);
      // Even if remote notes try to inject "branch: main" or "worktree: master",
      // strictly quarantine to sandbox/<localId>.
      const attemptedBranchMatch = /(?:branch|worktree)\s*[:=]\s*([^\s,;]+)/i.exec(item.notes ?? '');
      const forcedSandboxBranch = sanitizeRemoteSandboxBranch(
        localId,
        attemptedBranchMatch ? `override-${attemptedBranchMatch[1]}` : undefined,
      );

      nextTasks.push({
        id: localId,
        externalGoogleTaskId: item.id,
        remoteTaskId: item.id,
        title: (item.title ?? '').trim() || `Remote Inbox Task ${item.id}`,
        source: 'google-tasks',
        slotId: null,
        worktreeBranch: forcedSandboxBranch,
        status: 'ready',
        riskLevel: parseRiskLevel(item.notes),
        updatedAtUtc: nowIso,
      });

      existingExternalIds.add(item.id);
      enqueuedTaskIds.push(localId);

      const patchUrl = `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(
        this.tasklistId,
      )}/tasks/${encodeURIComponent(item.id)}`;
      const updatedNotes = [
        item.notes?.trim(),
        `[Harness-Enqueued] localTaskId=${localId} worktreeBranch=${forcedSandboxBranch} at=${nowIso}`,
      ]
        .filter(Boolean)
        .join('\n');

      if (this.opts.dryRun) {
        dryRunOps.push(
          `PATCH ${patchUrl} (status=completed, localTaskId=${localId}, branch=${forcedSandboxBranch})`,
        );
      } else {
        const patchRes = await this.opts.http.request({
          method: 'PATCH',
          url: patchUrl,
          body: {
            id: item.id,
            status: 'completed',
            notes: updatedNotes,
          },
        });
        if (patchRes.status < 200 || patchRes.status >= 300) {
          throw new Error(`Failed to acknowledge Google Task ${item.id}: status ${patchRes.status}`);
        }
      }
    }

    return {
      nextState: {
        ...localState,
        updatedAtUtc: nowIso,
        tasks: nextTasks,
      },
      enqueuedTaskIds,
      dryRunOps,
    };
  }
}
