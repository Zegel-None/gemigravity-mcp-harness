$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$logDir = Join-Path $repoRoot '.runtime\logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
$log = Join-Path $logDir 'overnight_sandbox_stop.log'
"start $(Get-Date -Format o)" | Out-File -FilePath $log -Append -Encoding utf8

# Give the current sandbox turn time to finish writing its reply.
Start-Sleep -Seconds 75

# Stop sandbox DSH host (port 3200) and its children; production host 18496 is untouched.
& taskkill.exe /PID 67708 /T /F *>> $log
Start-Sleep -Seconds 2

# Pause the copied 30-min schedule inside the sandbox storage so restarts never duplicate production wakes.
$py = 'C:\Python315\python.exe'
$code = @'
import json
p = r"D:\Agent-Studio\_sandbox\dsh-overnight-20261219\dsh-home\storages\schedule.json"
j = json.load(open(p, encoding="utf-8"))
target = "schedule-6ad97741-fcb1-485f-8433-d8a570089055"
def walk(o):
    if isinstance(o, dict):
        rec = o.get("record")
        if isinstance(rec, dict) and rec.get("id") == target:
            o["status"] = "paused"
            o["updatedAt"] = "2026-12-18T17:45:00.000Z"
            return True
        if target in o and isinstance(o[target], dict):
            o[target]["status"] = "paused"
            return True
        for v in o.values():
            if walk(v):
                return True
    elif isinstance(o, list):
        for v in o:
            if walk(v):
                return True
    return False
print("paused:", walk(j))
json.dump(j, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
'@
& $py -c $code *>> $log
"done $(Get-Date -Format o)" | Out-File -FilePath $log -Append -Encoding utf8
