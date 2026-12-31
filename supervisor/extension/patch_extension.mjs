import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __PATCH_DIR = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_DIR = path.join(__PATCH_DIR, 'runtime');
const readRuntimeJs = (name) => fs.readFileSync(path.join(RUNTIME_DIR, name), 'utf8').replace(/\r\n/g, '\n');
import { execFileSync } from 'node:child_process';

function parseArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const eq = process.argv.find((a) => a.startsWith(prefix));
  return eq ? eq.slice(prefix.length) : '';
}

const extDirArg = parseArg('--ext-dir') || process.env.MCP_EXT_DIR || '';
if (!extDirArg) {
  console.error('Usage: node extension/patch_extension.mjs --ext-dir <path-to-MCP-SuperAssistant-G-unpacked-dir> [--backup-dir <dir>]');
  console.error('   or: MCP_EXT_DIR=<path> node extension/patch_extension.mjs');
  process.exit(1);
}
const EXT_DIR = path.resolve(extDirArg);
const BACKUP_DIR = path.resolve(parseArg('--backup-dir') || process.env.MCP_EXT_BACKUP_DIR || path.join(EXT_DIR, '.supervisor-backups'));
const BRIDGE_URL = (parseArg('--bridge-url') || process.env.WEB_SUPERVISOR_BRIDGE_URL || 'http://127.0.0.1:17755').replace(/\/+$/, '');
fs.mkdirSync(BACKUP_DIR, { recursive: true });

const EXT_BUNDLE = path.join(EXT_DIR, 'content', 'index.iife.js');
const BACKUP_BUNDLE = path.join(BACKUP_DIR, 'index.iife.js.v0.3.0.bak');
const PATCH1_ANCHOR = 'tS=["list_projects","work_on_project","search_project_texts","read_files","run_shell"]';
const BG_ANCHOR = 'B.debug("Background script loaded");';

function isPristineContentBundle(src) {
  return typeof src === 'string' && src.includes(PATCH1_ANCHOR) && !src.includes('__mcpSupervisorHandleCmd');
}

function isPristineBackgroundBundle(src) {
  return typeof src === 'string' && src.includes(BG_ANCHOR) && !src.includes('__initAtpBridge');
}

function findPristineBackupCandidate(fileName, validator) {
  const candidates = [
    path.join(BACKUP_DIR, fileName),
    path.join(EXT_DIR, 'backups', fileName),
    path.join(path.dirname(EXT_DIR), 'webcodex-media-facade', 'backups', fileName),
    path.join(path.dirname(EXT_DIR), 'backups', fileName),
  ];
  for (const cand of candidates) {
    if (!fs.existsSync(cand)) continue;
    try {
      const text = fs.readFileSync(cand, 'utf8').replace(/^\uFEFF/, '');
      if (validator(text)) return { path: cand, text };
    } catch {}
  }
  return null;
}

if (!fs.existsSync(EXT_BUNDLE)) {
  console.error(`Extension bundle not found: ${EXT_BUNDLE}`);
  process.exit(1);
}

// Resolve a VERIFIED pristine v0.3.0 content bundle; NEVER overwrite backup with an already-patched bundle!
let code = '';
const liveContentText = fs.readFileSync(EXT_BUNDLE, 'utf8').replace(/^\uFEFF/, '');
const existingPristine = findPristineBackupCandidate('index.iife.js.v0.3.0.bak', isPristineContentBundle);
if (existingPristine) {
  code = existingPristine.text;
  if (path.resolve(existingPristine.path) !== path.resolve(BACKUP_BUNDLE)) {
    fs.copyFileSync(existingPristine.path, BACKUP_BUNDLE);
    console.log(`Synced verified pristine backup into ${BACKUP_BUNDLE} (from ${existingPristine.path})`);
  }
} else if (isPristineContentBundle(liveContentText)) {
  fs.copyFileSync(EXT_BUNDLE, BACKUP_BUNDLE);
  code = liveContentText;
  console.log(`Created verified pristine backup: ${BACKUP_BUNDLE}`);
} else {
  throw new Error(
    `[Pristine Check] Neither ${EXT_BUNDLE} nor ${BACKUP_BUNDLE} is an unpatched MCP-SuperAssistant-G v0.3.0 bundle ` +
    `(refusing to back up an already-patched file). Restore original v0.3.0 files or pass --backup-dir <dir-with-pristine-v0.3.0-bak>.`
  );
}

function replaceExact(label, target, replacement) {
  const first = code.indexOf(target);
  if (first === -1) {
    throw new Error(`[${label}] Target anchor not found`);
  }
  const second = code.indexOf(target, first + target.length);
  if (second !== -1) {
    throw new Error(`[${label}] Target anchor is not unique (found at ${first} and ${second})`);
  }
  code = code.slice(0, first) + replacement + code.slice(first + target.length);
  console.log(`Applied ${label} @ ${first}`);
}

// Patch 1: Register full-power WebCodex core tools + render_pdf_pages & read_media in TOOL INDEX (tS)
replaceExact(
  'Patch 1 (TOOL INDEX core tools tS)',
  'tS=["list_projects","work_on_project","search_project_texts","read_files","run_shell"]',
  'tS=["list_projects","work_on_project","search_project_texts","search_file_context","read_files","edit_project_files","run_shell","run_script","list_jobs","observe_jobs","wait_for_job_readiness","review_changes","project_validate","project_build","project_format","render_pdf_pages","read_media"]'
);

// Patch 1b: Add visual/PDF inspection rule to WEBCODEX RULES (O2, hh, eS)
const RULES_TARGET = `O2=["edit_project_files","run_shell","run_script","work_on_project","list_projects","search_project_texts","read_files"],_2=(o,r)=>{if(o===r)return{prefix:"",full:o};for(const e of[".","__"]){const n=\`\${e}\${r}\`;if(o.endsWith(n)&&o.length>n.length)return{prefix:o.slice(0,-n.length),full:o}}return null},hh=o=>{var x;if(!o||o.length===0)return null;const r=new Map;for(const S of o){const E=(x=S==null?void 0:S.name)==null?void 0:x.trim();if(E)for(const A of O2){const k=_2(E,A);if(!k)continue;const N=r.get(k.prefix)??new Map;(!N.has(A)||E<N.get(A))&&N.set(A,k.full),r.set(k.prefix,N)}}const e=S=>!!(S&&(S.has("edit_project_files")||S.has("search_project_texts")||S.has("read_files")||S.has("run_shell")||S.has("run_script"))),n=[...r.entries()].filter(([S,E])=>/^(?:mcp__)?webcodex$/i.test(S)&&e(E)).map(([,S])=>S),a=[...r.entries()].filter(([S,E])=>S===""&&e(E)&&!!E.has("run_shell")&&(E.has("work_on_project")||E.has("list_projects"))).map(([,S])=>S),s=n.length?n:a;if(s.length!==1)return null;const u=s[0],d=u.get("edit_project_files"),f=u.get("run_shell"),h=u.get("run_script"),m=u.get("search_project_texts"),b=u.get("read_files");return!d&&!f&&!h&&!m&&!b?null:{...d?{editProjectFiles:d}:{},...f?{runShell:f}:{},...h?{runScript:h}:{},...m?{searchProjectTexts:m}:{},...b?{readFiles:b}:{}}},eS=o=>{const r=hh(o);if(!r)return"";const e=[],n=[];if(r.searchProjectTexts&&n.push(\`In \\\`\${r.searchProjectTexts}\\\`, start from \\\`{project, queries: [{pattern, path?}]}\\\` (keep \\\`path\\\` inside \\\`queries[]\\\`; use only schema-declared top-level fields; omit \\\`context_before\\\`/\\\`context_after\\\`, <=5 only for unique defs).\`),r.readFiles&&n.push(\`Combine needed file ranges into one \\\`\${r.readFiles}\\\` call (use \\\`start_line\\\`+\\\`limit\\\`, not \\\`end_line\\\`; targeted when scouting; full context for files you edit); never re-read unchanged code.\`),n.length>0&&e.push(\`- \${n.join(" ")}\`),r.editProjectFiles&&e.push(\`- \\\`\${r.editProjectFiles}\\\`: \\\`project\\\` and \\\`changes[]\\\` with \\\`kind\\\`+\\\`path\\\`. Skip multiline, quote-heavy or angle-bracket edits. Never retry on error.\`),r.runShell){const a=r.runScript?\`Large/nested-quote scripts (read/parse/edit): \\\`\${r.runScript}\\\`.\`:"Split long scripts.";e.push(\`- \${a} \\\`\${r.runShell}\\\`: \\\`shell:"bash"\\\`+\\\`<<'EOF'\\\`. Default PowerShell: omit \\\`shell\\\`, pipe a multiline here-string to \\\`python -\\\`. No long/quoted \\\`python -c\\\`. \\\`replace/split/join\\\` or \\\`r'...'\\\`; verify edits in same call.\`)}else r.runScript?e.push(\`- Scripts/edits via \\\`\${r.runScript}\\\`: literal \\\`replace\\\`/\\\`split\\\`/\\\`join\\\` or Python \\\`r'...'\\\` for backslashes; verify edited lines in same call.\`):r.editProjectFiles&&e.push("- No WebCodex \`run_shell\` is available; stop and report instead of inventing tools (within project permissions/scope).");return e.length===0?"":\`WEBCODEX RULES
\${e.join(\`
\`)}\`}`;

const RULES_REPLACEMENT = `O2=["edit_project_files","run_shell","run_script","work_on_project","list_projects","search_project_texts","read_files","render_pdf_pages","read_media"],_2=(o,r)=>{if(o===r)return{prefix:"",full:o};for(const e of[".","__"]){const n=\`\${e}\${r}\`;if(o.endsWith(n)&&o.length>n.length)return{prefix:o.slice(0,-n.length),full:o}}return null},hh=o=>{var x;if(!o||o.length===0)return null;const r=new Map;for(const S of o){const E=(x=S==null?void 0:S.name)==null?void 0:x.trim();if(E)for(const A of O2){const k=_2(E,A);if(!k)continue;const N=r.get(k.prefix)??new Map;(!N.has(A)||E<N.get(A))&&N.set(A,k.full),r.set(k.prefix,N)}}const e=S=>!!(S&&(S.has("edit_project_files")||S.has("search_project_texts")||S.has("read_files")||S.has("run_shell")||S.has("run_script")||S.has("render_pdf_pages")||S.has("read_media"))),n=[...r.entries()].filter(([S,E])=>/^(?:mcp__)?webcodex$/i.test(S)&&e(E)).map(([,S])=>S),a=[...r.entries()].filter(([S,E])=>S===""&&e(E)&&!!E.has("run_shell")&&(E.has("work_on_project")||E.has("list_projects"))).map(([,S])=>S),s=n.length?n:a;if(s.length!==1)return null;const u=s[0],d=u.get("edit_project_files"),f=u.get("run_shell"),h=u.get("run_script"),m=u.get("search_project_texts"),b=u.get("read_files"),rp=u.get("render_pdf_pages"),rm=u.get("read_media");return!d&&!f&&!h&&!m&&!b&&!rp&&!rm?null:{...d?{editProjectFiles:d}:{},...f?{runShell:f}:{},...h?{runScript:h}:{},...m?{searchProjectTexts:m}:{},...b?{readFiles:b}:{},...rp?{renderPdfPages:rp}:{},...rm?{readMedia:rm}:{}}},eS=o=>{const r=hh(o);if(!r)return"";const e=[],n=[];if(r.searchProjectTexts&&n.push(\`In \\\`\${r.searchProjectTexts}\\\`, start from \\\`{project, queries: [{pattern, path?}]}\\\` (keep \\\`path\\\` inside \\\`queries[]\\\`; use only schema-declared top-level fields; omit \\\`context_before\\\`/\\\`context_after\\\`, <=5 only for unique defs).\`),r.readFiles&&n.push(\`Combine needed file ranges into one \\\`\${r.readFiles}\\\` call (use \\\`start_line\\\`+\\\`limit\\\`, not \\\`end_line\\\`; targeted when scouting; full context for files you edit); never re-read unchanged code.\`),n.length>0&&e.push(\`- \${n.join(" ")}\`),r.editProjectFiles&&e.push(\`- \\\`\${r.editProjectFiles}\\\`: \\\`project\\\` and \\\`changes[]\\\` with \\\`kind\\\`+\\\`path\\\`. Skip multiline, quote-heavy or angle-bracket edits. Never retry on error.\`),r.runShell){const a=r.runScript?\`Large/nested-quote scripts (read/parse/edit): \\\`\${r.runScript}\\\`.\`:"Split long scripts.";e.push(\`- \${a} \\\`\${r.runShell}\\\`: \\\`shell:"bash"\\\`+\\\`<<'EOF'\\\`. Default PowerShell: omit \\\`shell\\\`, pipe a multiline here-string to \\\`python -\\\`. No long/quoted \\\`python -c\\\`. \\\`replace/split/join\\\` or \\\`r'...'\\\`; verify edits in same call.\`)}else r.runScript?e.push(\`- Scripts/edits via \\\`\${r.runScript}\\\`: literal \\\`replace\\\`/\\\`split\\\`/\\\`join\\\` or Python \\\`r'...'\\\` for backslashes; verify edited lines in same call.\`):r.editProjectFiles&&e.push("- No WebCodex \`run_shell\` is available; stop and report instead of inventing tools (within project permissions/scope).");if(r.renderPdfPages&&r.readMedia)e.push(\`- Visual/PDF inspection: use \\\`\${r.renderPdfPages}\\\` (1..6 1-based \\\`pages\\\`, optional \\\`dpi\\\` 72..350 default 180, \\\`crop_norm\\\` [x0,y0,x1,y1], \\\`format\\\` "webp"|"png") or \\\`\${r.readMedia}\\\` (\\\`items: [{path, crop_norm?, max_long_edge?}]\\\`). Returned images attach natively as multimodal files alongside <function_result>; never base64-encode images via \\\`run_shell\\\` or stitch pages into low-res grids.\`);else if(r.renderPdfPages)e.push(\`- Visual/PDF inspection: use \\\`\${r.renderPdfPages}\\\` (1..6 1-based \\\`pages\\\`, optional \\\`dpi\\\` 72..350 default 180, \\\`crop_norm\\\` [x0,y0,x1,y1], \\\`format\\\` "webp"|"png"). Returned images attach natively as multimodal files alongside <function_result>; never base64-encode images via \\\`run_shell\\\` or stitch pages into low-res grids.\`);else if(r.readMedia)e.push(\`- Visual inspection: use \\\`\${r.readMedia}\\\` (\\\`items: [{path, crop_norm?, max_long_edge?}]\\\`). Returned images attach natively as multimodal files alongside <function_result>; never base64-encode images via \\\`run_shell\\\`.\`);e.push("- Long jobs: use \`observe_jobs(wait_secs: 75)\` and \`run_shell(sync_wait_secs: 45..50)\` instead of 15-20s short-polling.");return e.length===0?"":\`WEBCODEX RULES
\${e.join(\`
\`)}\`}`;

replaceExact('Patch 1b (WEBCODEX RULES visual/PDF inspection)', RULES_TARGET, RULES_REPLACEMENT);

// Patch 1c: Add compact visual/PDF reminder to compact reminder generator
const SI_TARGET = `u!=null&&u.runScript&&(d=\`
WebCodex scripts: use \${u.runScript} (raw r'...' for backslashes).\`,f=\`
Scripts: \${u.runScript} (r'...' for backslashes).\`);const h=r?Q0(o):null;`;

const SI_REPLACEMENT = `u!=null&&u.runScript&&(d=\`
WebCodex scripts: use \${u.runScript} (raw r'...' for backslashes).\`,f=\`
Scripts: \${u.runScript} (r'...' for backslashes).\`);if(u&&(u.renderPdfPages||u.readMedia)){const _vt=[u.renderPdfPages,u.readMedia].filter(Boolean).join("/");d+=\`
Visual: use \${_vt} for PDF/images (native attachments; never base64 via run_shell).\`,f+=\`
Visual: \${_vt} (native images, no base64).\`}const h=r?Q0(o):null;`;

replaceExact('Patch 1c (compact reminder visual rule)', SI_TARGET, SI_REPLACEMENT);

// Patch 2a: AI Studio native paste / file input / drag-drop media injection + upload-readiness polling helpers
const GP_TARGET = `gP=async o=>{try{if(navigator.userAgent.toLowerCase().includes("firefox")){Ue.debug("Firefox detected: Using file input method");let e=document.querySelector('input[type="file"]');if(!e){Ue.debug("No file input found, attempting to click Add button to create it");const n=document.querySelector('button[aria-label*="Insert assets"], button[iconname="add_circle"]');n&&(n.click(),Ue.debug("Clicked Add button, waiting for file input to appear"),await new Promise(a=>setTimeout(a,300)),e=document.querySelector('input[type="file"]'))}if(e){const n=new DataTransfer;return n.items.add(o),e.files=n.files,e.dispatchEvent(new Event("change",{bubbles:!0})),Ue.debug(\`File attached via input element (Firefox): \${o.name}\`),!0}return Ue.debug("Firefox file input method failed: No file input element found"),!1}else{Ue.debug("Chrome/Other browser detected: Using drag-and-drop method");const e=pr()?xa():yo();if(!e)return Ue.debug("Could not find AiStudio input element for file attachment"),!1;const n=new DataTransfer;n.items.add(o);const a=new DragEvent("dragover",{bubbles:!0,cancelable:!0,dataTransfer:n}),s=new DragEvent("drop",{bubbles:!0,cancelable:!0,dataTransfer:n});e.addEventListener("dragover",u=>u.preventDefault(),{once:!0}),e.dispatchEvent(a),e.dispatchEvent(s);try{await navigator.clipboard.write([new ClipboardItem({[o.type]:o})]),e.focus(),Ue.debug("File copied to clipboard, user can now paste manually if needed")}catch(u){Ue.debug(\`Could not copy to clipboard: \${u}\`)}return Ue.debug(\`Attached file \${o.name} to AiStudio input (Chrome)\`),!0}}catch(r){const e=r instanceof Error?r.message:String(r);return Ue.debug(\`Error attaching file to AiStudio input: \${e}\`),Ue.error("Error attaching file to AiStudio input:",r),!1}}`;

const GP_REPLACEMENT = `__mcpIsVisibleEl=a=>{if(!a||!a.isConnected)return!1;if(a.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block"))return!1;const r=typeof window<"u"&&window.getComputedStyle?window.getComputedStyle(a):null;return r?r.display!=="none"&&r.visibility!=="hidden"&&r.opacity!=="0":!0},__mcpGetAIStudioComposerRoot=a=>{if(!a)return document;return a.closest("ms-prompt-box")||a.closest(".prompt-box-container")||a.closest("ms-applet-generator-form")||a.closest("footer")||a.parentElement||document},__mcpCountAIStudioMediaCards=a=>{const r=a||document,e='ms-prompt-media, ms-media-item, ms-image-chunk, ms-file-chunk, ms-chunk-preview, ms-attachment, [class*="media-chip"], [class*="attachment-chip"], [class*="file-chip"], [class*="prompt-media"], [class*="image-preview"], [class*="thumbnail-container"], .media-item, .file-preview, img[src^="blob:"], img[src^="data:"], img[src*="googleusercontent.com"]',n=Array.from(r.querySelectorAll(e)).filter(__mcpIsVisibleEl),o=[];for(const l of n)n.some(u=>u!==l&&u.contains(l))||o.push(l);return o.length},__mcpHasAIStudioUploadSpinner=a=>{const r=a||document,e='mat-progress-spinner, mat-spinner, mat-progress-bar, [role="progressbar"], .mdc-circular-progress, .mdc-linear-progress, [aria-busy="true"], [class*="upload-progress"], [class*="uploading"], [class*="spinner"]';return Array.from(r.querySelectorAll(e)).some(__mcpIsVisibleEl)},__mcpBuildDataTransfer=a=>{const r=new DataTransfer;for(const e of a)e&&r.items.add(e);return r},__mcpInjectAIStudioFiles=async a=>{const r=(Array.isArray(a)?a:[a]).filter(Boolean);if(r.length===0)return{ok:!1,beforeCount:0,expectedNew:0,injectedAt:Date.now()};const e=pr()?xa():yo();if(!e)return Ue.debug("Could not find AI Studio input element for media injection"),{ok:!1,beforeCount:0,expectedNew:r.length,injectedAt:Date.now()};const n=__mcpGetAIStudioComposerRoot(e),o=__mcpCountAIStudioMediaCards(n),l=__mcpHasAIStudioUploadSpinner(n),u=()=>__mcpCountAIStudioMediaCards(n)>o||!l&&__mcpHasAIStudioUploadSpinner(n),d=async(m=420)=>{const x=Date.now()+m;for(;Date.now()<x;){if(u())return!0;await new Promise(S=>setTimeout(S,60))}return u()},h=__mcpBuildDataTransfer(r);try{e.focus()}catch{}let f=!1;try{const m=new ClipboardEvent("paste",{bubbles:!0,cancelable:!0,composed:!0,clipboardData:h});try{if(!m.clipboardData||!m.clipboardData.files||m.clipboardData.files.length===0){Object.defineProperty(m,"clipboardData",{value:h,configurable:!0})}}catch{}e.dispatchEvent(m),Ue.debug(\`Dispatched paste event with \${r.length} file(s) to AI Studio composer\`),f=await d(420)}catch(m){Ue.debug(\`AI Studio paste event failed: \${m}\`)}if(!f){const m=n.querySelector('input[type="file"]')||document.querySelector('input[type="file"]');if(m)try{const x=__mcpBuildDataTransfer(r),S=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"files");S&&S.set?S.set.call(m,x.files):m.files=x.files,m.dispatchEvent(new Event("input",{bubbles:!0})),m.dispatchEvent(new Event("change",{bubbles:!0})),Ue.debug(\`Fallback: injected \${r.length} file(s) via <input type="file">\`),f=await d(420)}catch(x){Ue.debug(\`AI Studio file input fallback failed: \${x}\`)}}if(!f)try{const m=__mcpBuildDataTransfer(r),x=n!==document?n:e,S=new DragEvent("dragenter",{bubbles:!0,cancelable:!0,dataTransfer:m}),T=new DragEvent("dragover",{bubbles:!0,cancelable:!0,dataTransfer:m}),A=new DragEvent("drop",{bubbles:!0,cancelable:!0,dataTransfer:m});x.addEventListener("dragover",k=>k.preventDefault(),{once:!0}),x.dispatchEvent(S),x.dispatchEvent(T),x.dispatchEvent(A),Ue.debug(\`Fallback: dispatched drag-drop with \${r.length} file(s)\`),f=!0}catch(m){Ue.debug(\`AI Studio drag-drop fallback failed: \${m}\`)}return{ok:!0,beforeCount:o,expectedNew:r.length,injectedAt:Date.now()}},__mcpWaitAIStudioMediaReady=(a,r,e=2e4,n)=>new Promise(o=>{if(!r){o(!0);return}const l=Date.now(),u=Math.max(0,350-(l-(r.injectedAt||l)));let d=0;const h=()=>{const m=pr()?xa():a||yo();if(!m)return!1;const x=__mcpGetAIStudioComposerRoot(m),S=__mcpCountAIStudioMediaCards(x),T=__mcpHasAIStudioUploadSpinner(x),A=pr()?Th(x):Uf(m),k=!!A&&(pr()?hS(A):Df(A)),R=Date.now()-l,j=S>=r.beforeCount+r.expectedNew||R>=2500&&S>r.beforeCount;return j&&!T&&k},f=setInterval(()=>{if(n&&!n()){clearInterval(f),o(!1);return}const m=Date.now()-l;if(m>=e){clearInterval(f);const x=pr()?xa():a||yo(),S=x?__mcpGetAIStudioComposerRoot(x):document,T=x&&__mcpHasAIStudioUploadSpinner(S),A=x?(pr()?Th(S):Uf(x)):null,k=!!A&&(pr()?hS(A):Df(A));Ue.warn(\`AI Studio media upload readiness timed out after \${e}ms (spinner=\${!!T}, btnReady=\${k})\`),o(!T&&k);return}if(m<u)return;h()?(d++,d>=2&&(clearInterval(f),Ue.debug("AI Studio media attachments uploaded and Run button ready"),o(!0))):d=0},150)}),gP=async o=>{try{return(await __mcpInjectAIStudioFiles(o)).ok}catch(r){const e=r instanceof Error?r.message:String(r);return Ue.debug(\`Error attaching file to AiStudio input: \${e}\`),Ue.error("Error attaching file to AiStudio input:",r),!1}}`;

replaceExact('Patch 2a (AI Studio media injection + readiness helpers)', GP_TARGET, GP_REPLACEMENT);

// Patch 2b: AIStudioAdapter.attachMediaFiles + submitForm wait gate
const SUBMIT_TARGET = `async submitForm(e){var d,f;if(pr()){if(!await cP(5e3,e==null?void 0:e.canProceed))return this.emitExecutionFailed("submitForm","AI Studio Apps composer busy or context changed before flush"),!1;if(!await ve.flushBeforeSubmit(this))return this.emitExecutionFailed("submitForm","Chip flush failed"),!1;if(e!=null&&e.canProceed&&!e.canProceed())return this.emitExecutionFailed("submitForm","Automation context changed before submit"),!1;try{const b=await uP(5e3,e==null?void 0:e.canProceed);return b?this.emitExecutionCompleted("submitForm",{formElement:((d=e==null?void 0:e.formElement)==null?void 0:d.tagName)||"ms-applet-generator-form"},{success:!0,method:"aistudioApps"}):this.emitExecutionFailed("submitForm","Failed to submit /app/apps prompt"),b}catch(b){const x=b instanceof Error?b.message:String(b);return this.emitExecutionFailed("submitForm",x),!1}}if(!await ve.flushBeforeSubmit(this))return this.emitExecutionFailed("submitForm","Chip flush failed"),!1;if(e!=null&&e.canProceed&&!e.canProceed())return this.emitExecutionFailed("submitForm","Automation context changed before submit"),!1;this.context.logger.debug("Attempting to submit AI Studio chat input");let a=!1,s=!1;const u=()=>{AM(),a=!0};try{return await pP(5e3,e==null?void 0:e.canProceed,u,()=>{var m;s=!0,(m=e==null?void 0:e.onBusy)==null||m.call(e)},(e==null?void 0:e.deferWhenBusy)===!0)?(this.emitExecutionCompleted("submitForm",{formElement:((f=e==null?void 0:e.formElement)==null?void 0:f.tagName)||"unknown"},{success:!0,method:"chatInputHandler"}),`;

const SUBMIT_REPLACEMENT = `async attachMediaFiles(e){const n=(Array.isArray(e)?e:[e]).filter(Boolean);if(n.length===0)return!1;try{if(!this.supportsFileUpload())return this.emitExecutionFailed("attachFile","File upload not supported on current page"),!1;const o=await __mcpInjectAIStudioFiles(n);if(!o.ok)return this.emitExecutionFailed("attachFile","Failed to inject media files into AI Studio composer"),!1;if(this._pendingMediaState){this._pendingMediaState={beforeCount:this._pendingMediaState.beforeCount,expectedNew:this._pendingMediaState.expectedNew+o.expectedNew,injectedAt:o.injectedAt}}else this._pendingMediaState=o;for(const l of n)this.emitExecutionCompleted("attachFile",{fileName:l.name,fileType:l.type,fileSize:l.size},{success:!0,method:"pasteOrInput"});return!0}catch(o){const l=o instanceof Error?o.message:String(o);return this.emitExecutionFailed("attachFile",l),!1}}async submitForm(e){var d,f;if(pr()){if(!await cP(15e3,e==null?void 0:e.canProceed))return this.emitExecutionFailed("submitForm","AI Studio Apps composer busy or context changed before flush"),!1;if(!await ve.flushBeforeSubmit(this))return this.emitExecutionFailed("submitForm","Chip flush failed"),!1;if(e!=null&&e.canProceed&&!e.canProceed())return this.emitExecutionFailed("submitForm","Automation context changed before submit"),!1;const _pendingMedia=this._pendingMediaState;if(_pendingMedia){this._pendingMediaState=null;if(!await __mcpWaitAIStudioMediaReady(xa(),_pendingMedia,2e4,e==null?void 0:e.canProceed))return this.emitExecutionFailed("submitForm","AI Studio media upload not ready before submit"),!1}try{try{od();}catch{}const b=await uP(_pendingMedia?2e4:15e3,e==null?void 0:e.canProceed);return b?(window.__mcpWatchdog&&window.__mcpWatchdog.markActivity("submit"),this.emitExecutionCompleted("submitForm",{formElement:((d=e==null?void 0:e.formElement)==null?void 0:d.tagName)||"ms-applet-generator-form"},{success:!0,method:"aistudioApps"})):this.emitExecutionFailed("submitForm","Failed to submit /app/apps prompt"),b}catch(b){const x=b instanceof Error?b.message:String(b);return this.emitExecutionFailed("submitForm",x),!1}}if(!await ve.flushBeforeSubmit(this))return this.emitExecutionFailed("submitForm","Chip flush failed"),!1;if(e!=null&&e.canProceed&&!e.canProceed())return this.emitExecutionFailed("submitForm","Automation context changed before submit"),!1;const _pendingMedia=this._pendingMediaState;if(_pendingMedia){this._pendingMediaState=null;if(!await __mcpWaitAIStudioMediaReady(yo(),_pendingMedia,2e4,e==null?void 0:e.canProceed))return this.emitExecutionFailed("submitForm","AI Studio media upload not ready before submit"),!1}this.context.logger.debug("Attempting to submit AI Studio chat input");let a=!1,s=!1;const u=()=>{AM(),a=!0,window.__mcpWatchdog&&window.__mcpWatchdog.markActivity("submit")};try{return await pP(_pendingMedia?2e4:15e3,e==null?void 0:e.canProceed,u,()=>{var m;s=!0,(m=e==null?void 0:e.onBusy)==null||m.call(e)},(e==null?void 0:e.deferWhenBusy)===!0)?(this.emitExecutionCompleted("submitForm",{formElement:((f=e==null?void 0:e.formElement)==null?void 0:f.tagName)||"unknown"},{success:!0,method:"chatInputHandler"}),`;

replaceExact('Patch 2b (AIStudioAdapter.attachMediaFiles + submitForm gate)', SUBMIT_TARGET, SUBMIT_REPLACEMENT);

// Patch 3a: Strip ImageContent base64 and decode to File[] in li()
const LI_EXTRACT_TARGET = `if(e){let A="";const k=Et("div",{className:"function-result-success"});if(typeof n=="object"&&n!==null)if(n.content&&Array.isArray(n.content)){const ie=n.content.filter(fe=>fe.type==="text"&&fe.text).map(fe=>fe.text);A=ie.length>0?ie.join(\`
\`):JSON.stringify(n,null,2)}else A=JSON.stringify(n,null,2);else A=String(n);`;

const LI_EXTRACT_REPLACEMENT = `if(e){const __mcpExtractToolResult=_res=>{if(typeof _res!="object"||_res===null)return{text:String(_res),mediaFiles:[]};if(_res.content&&Array.isArray(_res.content)){const _txt=_res.content.filter(_c=>_c&&_c.type==="text"&&typeof _c.text=="string").map(_c=>_c.text),_imgs=_res.content.filter(_c=>_c&&_c.type==="image"&&typeof _c.data=="string"&&_c.data.length>0);let _metaList=null;if(_txt.length>0)try{const _p=JSON.parse(_txt[0]);_metaList=Array.isArray(_p==null?void 0:_p.pages)?_p.pages:Array.isArray(_p==null?void 0:_p.items)?_p.items:null}catch{}const _files=[],_lines=[];return _imgs.forEach((_im,_idx)=>{const _mime=(_im.mimeType||"image/webp").trim()||"image/webp",_ext=_mime.includes("png")?"png":_mime.includes("jpeg")||_mime.includes("jpg")?"jpg":_mime.includes("gif")?"gif":"webp",_iMeta=(_im._meta&&typeof _im._meta=="object"?_im._meta:null)||{},_tMeta=(_metaList&&_metaList[_idx])||{},_fname=_im.filename||_iMeta.filename||_tMeta.filename||\`mcp_image_\${_idx+1}.\${_ext}\`;try{const _bin=atob(_im.data.replace(/\\s+/g,"")),_bytes=new Uint8Array(_bin.length);for(let _k=0;_k<_bin.length;_k++)_bytes[_k]=_bin.charCodeAt(_k);const _file=new File([_bytes],_fname,{type:_mime,lastModified:Date.now()});_files.push(_file);const _dims=_iMeta.width&&_iMeta.height?\`\${_iMeta.width}x\${_iMeta.height}\`:Array.isArray(_tMeta.pixel_size)&&_tMeta.pixel_size.length===2?\`\${_tMeta.pixel_size[0]}x\${_tMeta.pixel_size[1]}\`:"",_kb=Math.max(1,Math.round(_bytes.length/1024));_lines.push(\`[Attached media: \${_fname} (\${_mime}\${_dims?\`, \${_dims}\`:""}, \${_kb}KB)]\`);}catch(_err){_lines.push(\`[Failed to decode media: \${_fname} (\${_mime})]\`);ze.warn("Failed to decode MCP ImageContent:",_err)}}),{text:[..._txt,..._lines].join(\`
\`),mediaFiles:_files}}return{text:JSON.stringify(_res,null,2),mediaFiles:[]}};const __mcpClampToolResultForDom=_s=>{const _str=typeof _s=="string"?_s:String(_s??"");if(_str.length<=28672)return _str;return _str.slice(0,5000)+"\\n\\n[MCP_DOM_CIRCUIT_BREAKER: clamped "+_str.length+" chars > 28672 limit to prevent renderer freeze; use read_lines / tool_spill file for slices]\\n\\n"+_str.slice(-2500)};const __mcpBuildOutlinePointer=(_raw,_draftLen)=>{const _s=typeof _raw=="string"?_raw:String(_raw??""),_lines=_s.split(/\\r?\\n/),_hits=[];for(let _i=0;_i<_lines.length&&_hits.length<18;_i++){const _ln=_lines[_i].trim();if(/^(?:#{1,4}\\s+|(?:export\\s+)?(?:async\\s+)?(?:function|class|def|const|let|interface|type)\\s+[A-Za-z0-9_$]+|L\\d+:)/.test(_ln))_hits.push("L"+(_i+1)+": "+_ln.slice(0,90))}const _head=_lines.slice(0,6).join("\\n").slice(0,360),_tail=_lines.slice(-4).join("\\n").slice(0,240),_toc=_hits.length?_hits.join("\\n"):"(no symbol headers detected; slice with read_lines start_line/end_line <= 100 lines)";return"[MCP_DRAFT_BUDGET_POINTER: incoming="+_s.length+"B + existingDraft="+_draftLen+"B > 40960B soft cap; converted to <2KB outline pointer to prevent composer freeze. Use ctx_search / narrow read_lines (<=100 lines) for exact slices]\\nTotal lines: "+_lines.length+"\\n--- Outline / Anchors ---\\n"+_toc+"\\n--- Head ---\\n"+_head+"\\n--- Tail ---\\n"+_tail};const __mcpApplyDraftBudget=_s=>{const _c=__mcpClampToolResultForDom(_s);try{let _dl=0;const _el=(typeof pr=="function"&&pr()&&typeof xa=="function"?xa():null)||(typeof yo=="function"?yo():null)||document.querySelector('textarea, [role="textbox"][contenteditable]');if(_el)_dl=String("value"in _el?_el.value:(_el.innerText||_el.textContent||"")).trim().length;const _now=Date.now();if(_dl<32&&_now-(window.__mcpTurnDraftAccTs||0)>3500)window.__mcpTurnDraftAcc=0;const _acc=Math.max(_dl,window.__mcpTurnDraftAcc||0);window.__mcpTurnDraftAccTs=_now;if(_acc+_c.length>40960){const _ptr=__mcpBuildOutlinePointer(_c,_acc);window.__mcpTurnDraftAcc=_acc+_ptr.length;return _ptr}window.__mcpTurnDraftAcc=_acc+_c.length}catch{}return _c};if(typeof window<"u"){window.__mcpClampToolResultForDom=__mcpClampToolResultForDom;window.__mcpApplyDraftBudget=__mcpApplyDraftBudget;if(!window.__mcpYieldFrame)window.__mcpYieldFrame=()=>new Promise(_r=>{const _st=typeof setTimeout=="function"?setTimeout:(typeof window<"u"&&typeof window.setTimeout=="function"?window.setTimeout:null);if(!_st){_r();return}if(typeof document<"u"&&document.visibilityState==="visible"&&typeof requestAnimationFrame=="function")requestAnimationFrame(()=>_st(_r,0));else _st(_r,16)});if(!window.__mcpRunInsertSerial)window.__mcpRunInsertSerial=_fn=>{const _step=async()=>{await window.__mcpYieldFrame();return await _fn()};const _p=(window.__mcpInsChain||Promise.resolve()).then(_step,_step);return window.__mcpInsChain=_p.catch(()=>{}),_p}};let{text:A,mediaFiles:_mcpMediaFiles}=__mcpExtractToolResult(n);A=__mcpClampToolResultForDom(A);const k=Et("div",{className:"function-result-success"});`;

replaceExact('Patch 3a (li() extract ImageContent & strip base64)', LI_EXTRACT_TARGET, LI_EXTRACT_REPLACEMENT);

// Patch 3b: Manual Insert button (M.onclick) also attaches mediaFiles
const MANUAL_INSERT_TARGET = `else if(typeof ie.insertText=="function")try{if(await ie.insertText(fe))ra(M),M.textContent=Ve("card.inserted"),M.classList.add("insert-success"),M.disabled=!0,$("insert-success"),Un(()=>{document.dispatchEvent(new CustomEvent("mcp:tool-execution-complete",{detail:{result:fe,isFileAttachment:!1,fileName:"",skipAutoInsertCheck:!0}}))});else throw new Error("Adapter insertText method returned false")}`;

const MANUAL_INSERT_REPLACEMENT = `else if(typeof ie.insertText=="function")try{const _batchIns=M.getAttribute("data-mcp-wd-batch-insert")==="1";_batchIns&&M.removeAttribute("data-mcp-wd-batch-insert");const _clampedFe=(typeof window<"u"&&window.__mcpApplyDraftBudget)?window.__mcpApplyDraftBudget(fe):((typeof window<"u"&&window.__mcpClampToolResultForDom)?window.__mcpClampToolResultForDom(fe):fe),_runSer=(typeof window<"u"&&window.__mcpRunInsertSerial)||(_f=>_f());if(await _runSer(()=>ie.insertText(_clampedFe,_batchIns?{source:"tool-result"}:void 0))){if(_mcpMediaFiles.length>0){if(typeof ie.attachMediaFiles=="function")await ie.attachMediaFiles(_mcpMediaFiles);else if(typeof ie.attachFile=="function")for(const _mf of _mcpMediaFiles)await ie.attachFile(_mf)}ra(M),M.textContent=Ve("card.inserted"),M.classList.add("insert-success"),M.disabled=!0,$("insert-success"),_batchIns||Un(()=>{document.dispatchEvent(new CustomEvent("mcp:tool-execution-complete",{detail:{result:fe,isFileAttachment:!1,fileName:"",skipAutoInsertCheck:!0}}))})}else throw new Error("Adapter insertText method returned false")}`;

replaceExact('Patch 3b (M.onclick manual insert attaches mediaFiles)', MANUAL_INSERT_TARGET, MANUAL_INSERT_REPLACEMENT);

// Patch 3c: Auto-delivery CustomEvent detail passes mediaFiles
const AUTO_EVENT_TARGET = `Un(()=>{document.dispatchEvent(new CustomEvent("mcp:tool-execution-complete",{detail:{result:ie,callId:u,functionName:d,skipAutoInsertCheck:!1,provenance:f,invocationId:h,originHref:s==null?void 0:s.originHref,turnSessionId:s==null?void 0:s.turnSessionId}}))})`;

const AUTO_EVENT_REPLACEMENT = `Un(()=>{document.dispatchEvent(new CustomEvent("mcp:tool-execution-complete",{detail:{result:ie,mediaFiles:_mcpMediaFiles,callId:u,functionName:d,skipAutoInsertCheck:!1,provenance:f,invocationId:h,originHref:s==null?void 0:s.originHref,turnSessionId:s==null?void 0:s.turnSessionId}}))})`;

replaceExact('Patch 3c (mcp:tool-execution-complete detail includes mediaFiles)', AUTO_EVENT_TARGET, AUTO_EVENT_REPLACEMENT);

// Patch 4: AutomationService.handleAutoInsert attaches r.mediaFiles after text insertion
const AUTO_INSERT_TARGET = `if(await S(r.result,{source:"tool-result"})){const _=typeof x.captureComposerSnapshot=="function"?x.captureComposerSnapshot():null;return m.autoSubmit&&!this.submitBatchComposerSnapshot&&!this.isComposerHeldByUserEdit()?this.submitBatchComposerSnapshot=_:m.autoSubmit&&N&&k&&_&&_.input===k.input&&_.href===k.href&&_.draft!==k.draft&&(this.submitBatchComposerSnapshot=_),ce.debug("[AutomationService] Text inserted successfully via auto insert"),!0}`;

const AUTO_INSERT_REPLACEMENT = `const _clampedAuto=(typeof window<"u"&&window.__mcpApplyDraftBudget)?window.__mcpApplyDraftBudget(r.result):((typeof window<"u"&&window.__mcpClampToolResultForDom)?window.__mcpClampToolResultForDom(r.result):r.result),_runAutoSer=(typeof window<"u"&&window.__mcpRunInsertSerial)||(_f=>_f());if(await _runAutoSer(()=>S(_clampedAuto,{source:"tool-result"}))){if(Array.isArray(r.mediaFiles)&&r.mediaFiles.length>0){if(typeof x.attachMediaFiles=="function")await x.attachMediaFiles(r.mediaFiles);else if(E)for(const _mf of r.mediaFiles)await E(_mf),await new Promise(_r=>setTimeout(_r,150))}const _=typeof x.captureComposerSnapshot=="function"?x.captureComposerSnapshot():null;return m.autoSubmit&&!this.submitBatchComposerSnapshot&&!this.isComposerHeldByUserEdit()?this.submitBatchComposerSnapshot=_:m.autoSubmit&&N&&k&&_&&_.input===k.input&&_.href===k.href&&_.draft!==k.draft&&(this.submitBatchComposerSnapshot=_),ce.debug("[AutomationService] Text inserted successfully via auto insert"),!0}`;

replaceExact('Patch 4 (AutomationService.handleAutoInsert mediaFiles injection)', AUTO_INSERT_TARGET, AUTO_INSERT_REPLACEMENT);

// Patch 5a: Gemini Web batch media injection (native paste -> <input type="file"> -> dragDropListener)
const GEMINI_ATTACH_TARGET = `async attachFile(e,n){var a;this.context.logger.debug(\`Attempting to attach file: \${e.name} (\${e.size} bytes, \${e.type})\`);try{if(!e||e.size===0)return this.emitExecutionFailed("attachFile","Invalid file: file is empty or null"),!1;if(!this.supportsFileUpload())return this.emitExecutionFailed("attachFile","File upload not supported on current page"),!1;if(!await this.injectFileDropListener())return this.emitExecutionFailed("attachFile","Failed to inject file drop listener"),!1;const u=await this.readFileAsDataURL(e);return window.postMessage({type:"MCP_DROP_FILE",fileName:e.name,fileType:e.type,fileSize:e.size,lastModified:e.lastModified,fileData:u},"*"),await this.checkFilePreview()`;

const GEMINI_ATTACH_REPLACEMENT = `countGeminiMediaCards(e){const n=e||document,o='.file-preview, .xap-filed-upload-preview, .attachment-preview, uploader-file-preview, [class*="file-preview"], [class*="image-preview"], [class*="attachment-preview"], [class*="upload-preview"], [data-test-id*="image-preview"], [data-test-id*="file-preview"], img[src^="blob:"], img[src^="data:"], img[src*="googleusercontent.com"]',l=Array.from(n.querySelectorAll(o)).filter(u=>{if(!u||!u.isConnected)return!1;if(u.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block"))return!1;const d=typeof window<"u"&&window.getComputedStyle?window.getComputedStyle(u):null;return d?d.display!=="none"&&d.visibility!=="hidden"&&d.opacity!=="0":!0}),u=[];for(const d of l)l.some(h=>h!==d&&h.contains(d))||u.push(d);return u.length}hasGeminiUploadSpinner(e){const n=e||document,o='mat-progress-spinner, mat-spinner, mat-progress-bar, [role="progressbar"], .mdc-circular-progress, .mdc-linear-progress, [aria-busy="true"], [class*="uploading"], [class*="upload-progress"], [class*="spinner"], [class*="loading-indicator"]';return Array.from(n.querySelectorAll(o)).some(l=>{if(!l||!l.isConnected)return!1;if(l.closest("#mcp-button-wrapper, #mcp-popover-container, #mcp-input-chips-host, #mcp-input-chips-overlay, .mcp-sidebar, .function-block"))return!1;const u=typeof window<"u"&&window.getComputedStyle?window.getComputedStyle(l):null;return u?u.display!=="none"&&u.visibility!=="hidden"&&u.opacity!=="0":!0})}async attachMediaFiles(e){const n=(Array.isArray(e)?e:[e]).filter(Boolean);if(n.length===0)return!1;try{if(!this.supportsFileUpload())return this.emitExecutionFailed("attachFile","File upload not supported on current page"),!1;const o=this.resolveComposerContext(),l=(o==null?void 0:o.input)||this.findChatInputElement(),u=(o==null?void 0:o.root)||(l?this.resolveComposerRoot(l):document),d=this.countGeminiMediaCards(u),h=this.hasGeminiUploadSpinner(u),f=()=>this.countGeminiMediaCards(u)>d||!h&&this.hasGeminiUploadSpinner(u),b=async(x=420)=>{const S=Date.now()+x;for(;Date.now()<S;){if(f())return!0;await new Promise(T=>setTimeout(T,60))}return f()};let m=!1;if(l){try{l.focus()}catch{}try{const x=new DataTransfer;for(const T of n)x.items.add(T);const S=new ClipboardEvent("paste",{bubbles:!0,cancelable:!0,composed:!0,clipboardData:x});try{if(!S.clipboardData||!S.clipboardData.files||S.clipboardData.files.length===0){Object.defineProperty(S,"clipboardData",{value:x,configurable:!0})}}catch{}l.dispatchEvent(S),this.context.logger.debug(\`Dispatched paste event with \${n.length} file(s) to Gemini composer\`),m=await b(420)}catch(x){this.context.logger.debug(\`Gemini paste event failed: \${x}\`)}}if(!m){const x=u.querySelector('input[type="file"]')||document.querySelector('input[type="file"]');if(x)try{const S=new DataTransfer;for(const A of n)S.items.add(A);const T=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"files");T&&T.set?T.set.call(x,S.files):x.files=S.files,x.dispatchEvent(new Event("input",{bubbles:!0})),x.dispatchEvent(new Event("change",{bubbles:!0})),this.context.logger.debug(\`Fallback: injected \${n.length} file(s) via <input type="file"> on Gemini\`),m=await b(420)}catch(S){this.context.logger.debug(\`Gemini file input fallback failed: \${S}\`)}}if(!m&&await this.injectFileDropListener()){const x=[];for(const S of n)x.push({fileName:S.name,fileType:S.type,fileSize:S.size,lastModified:S.lastModified,fileData:await this.readFileAsDataURL(S)});window.postMessage({type:"MCP_DROP_FILE",files:x},"*"),this.context.logger.debug(\`Fallback: posted MCP_DROP_FILE batch (\${x.length}) on Gemini\`)}const _state={beforeCount:d,expectedNew:n.length,injectedAt:Date.now()};this._pendingMediaState=this._pendingMediaState?{beforeCount:this._pendingMediaState.beforeCount,expectedNew:this._pendingMediaState.expectedNew+_state.expectedNew,injectedAt:_state.injectedAt}:_state;for(const x of n)this.emitExecutionCompleted("attachFile",{fileName:x.name,fileType:x.type,fileSize:x.size},{success:!0,method:"geminiMedia"});return!0}catch(o){const l=o instanceof Error?o.message:String(o);return this.emitExecutionFailed("attachFile",l),!1}}async attachFile(e,n){var a;this.context.logger.debug(\`Attempting to attach file: \${e.name} (\${e.size} bytes, \${e.type})\`);try{if(!e||e.size===0)return this.emitExecutionFailed("attachFile","Invalid file: file is empty or null"),!1;if(!this.supportsFileUpload())return this.emitExecutionFailed("attachFile","File upload not supported on current page"),!1;if(!await this.injectFileDropListener())return this.emitExecutionFailed("attachFile","Failed to inject file drop listener"),!1;const u=await this.readFileAsDataURL(e);return window.postMessage({type:"MCP_DROP_FILE",fileName:e.name,fileType:e.type,fileSize:e.size,lastModified:e.lastModified,fileData:u},"*"),await this.checkFilePreview()`;

replaceExact('Patch 5a (GeminiAdapter media helpers + attachMediaFiles)', GEMINI_ATTACH_TARGET, GEMINI_ATTACH_REPLACEMENT);

// Patch 5b: GeminiAdapter.submitForm upload-readiness gate before clicking Send
const GEMINI_SUBMIT_TARGET = `const m=f,b=Date.now()+Math.max(0,(e==null?void 0:e.readinessTimeoutMs)??eP);let x=!1;for(;;){`;

const GEMINI_SUBMIT_REPLACEMENT = `const m=f,_pendingMedia=this._pendingMediaState;this._pendingMediaState=null;const _mediaGraceUntil=_pendingMedia?(_pendingMedia.injectedAt||Date.now())+350:0;let _mediaStableTicks=0;const b=Date.now()+Math.max(0,(e==null?void 0:e.readinessTimeoutMs)??(_pendingMedia?2e4:eP));let x=!1;for(;;){`;

replaceExact('Patch 5b-1 (GeminiAdapter.submitForm init _pendingMedia gate)', GEMINI_SUBMIT_TARGET, GEMINI_SUBMIT_REPLACEMENT);

const GEMINI_SUBMIT_LOOP_TARGET = `if(this.findVisibleStopControl(E))x=!0;else{x=!1;const k=this.findUsableSendControl(E);if(k){const N=this.getComposerChange(m);return N?this.abortSubmit(\`Composer changed before click (\${N})\`):e!=null&&e.canProceed&&!e.canProceed()?this.abortSubmit("Original composer changed before click"):(oh(void 0,(e==null?void 0:e.submissionKind)??"user"),k.click(),this.emitExecutionCompleted("submitForm",{formElement:((n=e==null?void 0:e.formElement)==null?void 0:n.tagName)||"unknown"},{success:!0,method:"send-control.click",control:this.describeControl(k)}),this.context.logger.debug("Gemini send control clicked"),!0)}}`;

const GEMINI_SUBMIT_LOOP_REPLACEMENT = `if(this.findVisibleStopControl(E))x=!0,_mediaStableTicks=0;else{x=!1;const _now=Date.now(),_cards=_pendingMedia?this.countGeminiMediaCards(E):0,_spin=_pendingMedia?this.hasGeminiUploadSpinner(E):!1,_elapsed=_pendingMedia?_now-(_pendingMedia.injectedAt||_now):0,_cardsOk=!_pendingMedia||_cards>=_pendingMedia.beforeCount+_pendingMedia.expectedNew||_elapsed>=2500&&_cards>_pendingMedia.beforeCount,k=this.findUsableSendControl(E);if(_pendingMedia){if(_now>=_mediaGraceUntil&&_cardsOk&&!_spin&&k){if(++_mediaStableTicks>=2){const N=this.getComposerChange(m);return N?this.abortSubmit(\`Composer changed before click (\${N})\`):e!=null&&e.canProceed&&!e.canProceed()?this.abortSubmit("Original composer changed before click"):(oh(void 0,(e==null?void 0:e.submissionKind)??"user"),k.click(),window.__mcpWatchdog&&window.__mcpWatchdog.markActivity("submit"),this.emitExecutionCompleted("submitForm",{formElement:((n=e==null?void 0:e.formElement)==null?void 0:n.tagName)||"unknown"},{success:!0,method:"send-control.click",control:this.describeControl(k)}),this.context.logger.debug("Gemini send control clicked after media upload ready"),!0)}}else _mediaStableTicks=0}else if(k){const N=this.getComposerChange(m);return N?this.abortSubmit(\`Composer changed before click (\${N})\`):e!=null&&e.canProceed&&!e.canProceed()?this.abortSubmit("Original composer changed before click"):(oh(void 0,(e==null?void 0:e.submissionKind)??"user"),k.click(),window.__mcpWatchdog&&window.__mcpWatchdog.markActivity("submit"),this.emitExecutionCompleted("submitForm",{formElement:((n=e==null?void 0:e.formElement)==null?void 0:n.tagName)||"unknown"},{success:!0,method:"send-control.click",control:this.describeControl(k)}),this.context.logger.debug("Gemini send control clicked"),!0)}}`;

replaceExact('Patch 5b-2 (GeminiAdapter.submitForm media readiness loop)', GEMINI_SUBMIT_LOOP_TARGET, GEMINI_SUBMIT_LOOP_REPLACEMENT);

// Patch 6a: Plan B-2 - Strengthen AI Studio Build AistudioTurnGate (plain Enter + broader Send/Run button selectors)
const TURN_GATE_TARGET = `rM=o=>{if(!Qn())return;const r=o.ctrlKey&&!o.metaKey||o.metaKey&&!o.ctrlKey;if(o.key!=="Enter"||!r||o.shiftKey||o.altKey||o.isComposing||o.keyCode===229)return;const e=o.target instanceof Element?o.target:null;e!=null&&e.closest(".monaco-editor")||e!=null&&e.closest('ms-code-assistant-chat, ms-applet-generator-form, ms-autocomplete-textarea, [role="textbox"][contenteditable], textarea')&&od()},iM=o=>{if(!Qn())return;const r=o.target instanceof Element?o.target:null;if(!(r==null?void 0:r.closest("ms-code-assistant-chat, ms-applet-generator-form")))return;const n=r==null?void 0:r.closest('button.send-button, button[aria-label="Send" i], button[aria-label="Build" i], button[aria-label="发送" i], button[aria-label="提交" i], button[type="submit"]');if(!(n instanceof HTMLButtonElement)||n.disabled||n.getAttribute("aria-disabled")==="true"||n.classList.contains("disabled")||n.classList.contains("mat-mdc-button-disabled"))return;const a=(n.getAttribute("aria-label")||"").trim(),s=(n.textContent||"").trim();Ex.test(a)||Ex.test(s)||od()},oM=()=>{`;

const TURN_GATE_REPLACEMENT = `rM=o=>{if(!Qn())return;const r=o.ctrlKey&&!o.metaKey||o.metaKey&&!o.ctrlKey,p=!o.ctrlKey&&!o.metaKey;if(o.key!=="Enter"||(!r&&!p)||o.shiftKey||o.altKey||o.isComposing||o.keyCode===229)return;const e=o.target instanceof Element?o.target:null;e!=null&&e.closest(".monaco-editor")||e!=null&&e.closest('ms-code-assistant-chat, ms-applet-generator-form, ms-autocomplete-textarea, [role="textbox"][contenteditable], textarea')&&(od(),window.__mcpWatchdog&&window.__mcpWatchdog.markActivity("user-send"))},iM=o=>{if(!Qn())return;const r=o.target instanceof Element?o.target:null;if(!(r==null?void 0:r.closest("ms-code-assistant-chat, ms-applet-generator-form")))return;const n=r==null?void 0:r.closest('button.send-button, ms-run-button button, button[aria-label="Send" i], button[aria-label="Build" i], button[aria-label="Run" i], button[aria-label="Submit" i], button[aria-label="发送" i], button[aria-label="提交" i], button[aria-label="运行" i], button[type="submit"]');if(!(n instanceof HTMLButtonElement)||n.disabled||n.getAttribute("aria-disabled")==="true"||n.classList.contains("disabled")||n.classList.contains("mat-mdc-button-disabled"))return;const a=(n.getAttribute("aria-label")||"").trim(),s=(n.textContent||"").trim();Ex.test(a)||Ex.test(s)||(od(),window.__mcpWatchdog&&window.__mcpWatchdog.markActivity("user-send"))},oM=()=>{`;

replaceExact('Patch 6a (Plan B-2 AistudioTurnGate Enter & button sync)', TURN_GATE_TARGET, TURN_GATE_REPLACEMENT);

// Patch 6b: Plan B-1 - Authorize watchdog rescue clicks inside .execute-button onclick
const EXEC_BTN_TARGET = `f.onclick=async E=>{const A=o.closest(".function-block"),k=ho(A),N=$e()?f.getAttribute("data-mcp-gemini-invocation-id"):null;N&&f.removeAttribute("data-mcp-gemini-invocation-id");const j=$e()?!!N:E?E.isTrusted===!1:!1;if(!j&&A){A.setAttribute("data-mcp-manual-executed","1");const $=A.getAttribute("data-block-id"),H=$e()?j0(A,s):null;($||H)&&document.dispatchEvent(new CustomEvent("mcp:cancel-auto-execute",{detail:{blockId:$,geminiLogicalKey:H}}))}`;

const EXEC_BTN_REPLACEMENT = `f.onclick=async E=>{const A=o.closest(".function-block"),k=ho(A),N=$e()?f.getAttribute("data-mcp-gemini-invocation-id"):null;N&&f.removeAttribute("data-mcp-gemini-invocation-id");const _wd=f.getAttribute("data-mcp-watchdog-exec")==="1";_wd&&f.removeAttribute("data-mcp-watchdog-exec");const j=_wd?!1:$e()?!!N:E?E.isTrusted===!1:!1;window.__mcpWatchdog&&window.__mcpWatchdog.markActivity(_wd?"watchdog-exec":"tool-exec");if(!j&&!_wd&&A){A.setAttribute("data-mcp-manual-executed","1");const $=A.getAttribute("data-block-id"),H=$e()?j0(A,s):null;($||H)&&document.dispatchEvent(new CustomEvent("mcp:cancel-auto-execute",{detail:{blockId:$,geminiLogicalKey:H}}))}`;

replaceExact('Patch 6b (Plan B-1 execute-button watchdog click authorization)', EXEC_BTN_TARGET, EXEC_BTN_REPLACEMENT);

// Patch 6b-2: Do NOT set skipAutoDelivery=true when watchdog rescued execution on AI Studio Build / Gemini
const SKIP_DELIVERY_TARGET = `const H=typeof window<"u"?window.location.href:"",Q=un(),ie=_e(),fe=$e()&&!lh(A)||Qn()&&!If(A),`;
const SKIP_DELIVERY_REPLACEMENT = `const H=typeof window<"u"?window.location.href:"",Q=un(),ie=_e(),fe=_wd?!1:$e()&&!lh(A)||Qn()&&!If(A),`;
replaceExact('Patch 6b-2 (Plan B-1 allow auto-delivery for watchdog executions)', SKIP_DELIVERY_TARGET, SKIP_DELIVERY_REPLACEMENT);

// Patch 6b-3: Fix upstream _d() so AI Studio Build's in-app '+' new-chat header "Cancel" button never blocks submitForm/cP/uP or falsifies isPageBusy
const STOP_DETECT_TARGET = `_d=o=>{const r=o??document.querySelector(Mc)??document;for(const e of r.querySelectorAll("button")){if(!e.isConnected||e.hidden||e.closest("[hidden]"))continue;const n=window.getComputedStyle(e);if(n.display==="none"||n.visibility==="hidden"||n.visibility==="collapse")continue;const a=(e.getAttribute("aria-label")||"").trim(),s=(e.textContent||"").trim();if(Ic.test(a)||Ic.test(s)||e.classList.contains("stop-button")||e.classList.contains("stop-generating"))return!0}return!1}`;
const STOP_DETECT_REPLACEMENT = `_d=o=>{const r=o??document.querySelector(Mc)??document;const sc=(r&&r.querySelector&&r.querySelector(".input-container, .prompt-box-container, ms-prompt-box, footer"))||r;for(const e of sc.querySelectorAll("button")){if(!e.isConnected||e.hidden||e.disabled||e.getAttribute("aria-disabled")==="true"||e.closest("[hidden]"))continue;if(e.closest('mat-dialog-container, [role="dialog"], .cdk-overlay-pane, header, .chat-header, #mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar, .function-block'))continue;const n=window.getComputedStyle(e);if(n.display==="none"||n.visibility==="hidden"||n.visibility==="collapse")continue;const a=(e.getAttribute("aria-label")||"").trim(),s=(e.textContent||"").trim();if(e.classList.contains("stop-button")||e.classList.contains("stop-generating")||/^(?:stop|停止|中止)/i.test(a)||/^(?:stop|停止|中止)/i.test(s)||/stop\\s*generat|cancel\\s*generat|停止生成|中止生成/i.test(a+" "+s))return!0}return!1}`;
replaceExact('Patch 6b-3 (Fix _d stop detector to ignore in-app new-chat header Cancel button)', STOP_DETECT_TARGET, STOP_DETECT_REPLACEMENT);

// Patch 6c: Plan B-1 + B-3 + B-4 - Global Autonomous Watchdog (orphaned cards, stuck results, 5-min idle alert)
const FM_INIT_TARGET = `const Fm=()=>{if(typeof window>"u"||typeof document>"u"){Bt.debug("Function Call Renderer: Not running in a browser environment.");return}xR(),kM(),oM(),b2(),T2(),HO(),X.useCodeMirrorExtraction&&SR(),Hs(),X.function_result_selector&&X.function_result_selector.length>0&&Um(),dR(),ug(),X.function_result_selector&&X.function_result_selector.length>0&&yR(),gC(),Bt.debug("Function call renderer initialized with improved parameter extraction and streaming support.")}`;

const WATCHDOG_HELPER = readRuntimeJs('watchdog.js');

const FM_INIT_REPLACEMENT = `${WATCHDOG_HELPER}const Fm=()=>{if(typeof window>"u"||typeof document>"u"){Bt.debug("Function Call Renderer: Not running in a browser environment.");return}xR(),kM(),oM(),b2(),T2(),HO(),X.useCodeMirrorExtraction&&SR(),Hs(),X.function_result_selector&&X.function_result_selector.length>0&&Um(),dR(),ug(),X.function_result_selector&&X.function_result_selector.length>0&&yR(),gC(),__mcpInitWatchdog(),Bt.debug("Function call renderer initialized with improved parameter extraction and streaming support.")}`;

replaceExact('Patch 6c (Plan B-1/B-3/B-4 Global Autonomous Watchdog)', FM_INIT_TARGET, FM_INIT_REPLACEMENT);

// Patch 7a: ATP Native Injection Receiver + Patch 8a: Supervisor Command Receiver in content/index.iife.js
const SUPERVISOR_HELPER = readRuntimeJs('supervisor_content.js');

const ATP_CONTENT_TARGET = 'else if(o.type==="browser-bridge:insert-capture")kC(o.payload),e({success:!0});';
const ATP_CONTENT_REPLACEMENT = `else if(o.type==="browser-bridge:insert-capture")kC(o.payload),e({success:!0});else if(o.type==="supervisor:cmd"){return __mcpSupervisorHandleCmd(o.action,o.payload).then(_res=>e(_res),_err=>e({ok:!1,error:_err instanceof Error?_err.message:String(_err)})),!0;}else if(o.type==="atp:inject"){return(async()=>{try{const _pl=o.payload||{};const _ad=Rn.getState().getActiveAdapter();const _p=(_ad&&(_ad.plugin||_ad.instance))||null;if(!_p||typeof _p.insertText!=="function"){e({ok:!1,error:"no_active_adapter"});return}const _txt=String(_pl.text||"");let _ins=!1;const _pf=typeof ve<"u"?ve.flushing:void 0;if(typeof ve<"u")ve.flushing=!0;try{_ins=await _p.insertText(_txt)!==!1}finally{if(typeof ve<"u")ve.flushing=_pf}let _att=0;if(Array.isArray(_pl.images)&&_pl.images.length>0){const _files=[];for(const _im of _pl.images){if(!_im||!_im.dataBase64)continue;try{const _bin=atob(String(_im.dataBase64).replace(/\\s+/g,"")),_b=new Uint8Array(_bin.length);for(let _k=0;_k<_bin.length;_k++)_b[_k]=_bin.charCodeAt(_k);_files.push(new File([_b],_im.fileName||"atp_pick.png",{type:_im.mimeType||"image/png",lastModified:Date.now()}))}catch{}}if(_files.length>0){if(typeof _p.attachMediaFiles==="function"){if(await _p.attachMediaFiles(_files))_att=_files.length}else if(typeof _p.attachFile==="function"){for(const _f of _files){if(await _p.attachFile(_f))_att++}}}}let _sub=!1;if(_pl.autoSubmit&&_ins&&typeof _p.submitForm==="function"){await new Promise(_r=>setTimeout(_r,180));try{_sub=await _p.submitForm({submissionKind:"user",canProceed:()=>!0})!==!1}catch{}}if(_sub){try{if(window.__atpTurnWatchTimer)clearInterval(window.__atpTurnWatchTimer);const _isBusy=()=>{try{if(window.__mcpWatchdog&&typeof window.__mcpWatchdog.getStatus==="function"&&window.__mcpWatchdog.getStatus().busy)return!0}catch{}const _st=document.querySelectorAll('button.stop-button, button.stop-generating, button[aria-label*="Stop" i], button[aria-label*="停止" i], [data-test-id*="stop"]');for(const _b of _st){if(_b&&_b.isConnected){const _r=_b.getBoundingClientRect();if(_r.width>0&&_r.height>0)return!0}}return!1};let _saw=!1,_idle=0,_t0=Date.now();window.__atpTurnWatchTimer=setInterval(()=>{const _b=_isBusy();if(_b){_saw=!0;_idle=0}else if(_saw||Date.now()-_t0>8000){_idle++;if(_idle>=2){clearInterval(window.__atpTurnWatchTimer);window.__atpTurnWatchTimer=0;try{chrome.runtime.sendMessage({type:"atp:turn_done"})}catch{}}}if(Date.now()-_t0>180000){clearInterval(window.__atpTurnWatchTimer);window.__atpTurnWatchTimer=0}},500)}catch{}}e({ok:!!_ins,site:_p.name||"",inserted:!!_ins,attachedCount:_att,submitted:_sub})}catch(_err){e({ok:!1,error:_err instanceof Error?_err.message:String(_err)})}})(),!0;}`;
replaceExact('Patch 7a+8a (ATP + Supervisor native handlers in content script)', ATP_CONTENT_TARGET, ATP_CONTENT_REPLACEMENT);
replaceExact('Patch 8a-helper (attach __mcpSupervisorHandleCmd)', 'const __mcpInitWatchdog=()=>{', SUPERVISOR_HELPER + '\nconst __mcpInitWatchdog=()=>{');

// Patch 10a: Dampen steady-state connected heartbeat amplification in content script (RT3 fix)
// Prevents repeated background connection:status-changed('connected') heartbeats from triggering
// duplicate Z.emit + 3x/tab forceRefresh=true tools/list + resources/list storms on the 3006 proxy.
const CT_STORM_TARGET = 'handleConnectionStatusChange(r,e){const n=_n.getState();switch(T(`[McpClient] Connection status changed to: ${r}${e?` (${e})`:""}`),r){case"connected":n.setConnected(Date.now()),Z.emit("connection:status-changed",{status:r,error:void 0}),T("[McpClient] Emitted connected status to event bus"),this.getAvailableTools(!0)';
const CT_STORM_REPLACEMENT = 'handleConnectionStatusChange(r,e){try{typeof window<"u"&&window.__mcpSseNoiseGuard&&typeof window.__mcpSseNoiseGuard.attachMcpClient==="function"&&window.__mcpSseNoiseGuard.attachMcpClient(this)}catch{}const n=_n.getState();switch(T(`[McpClient] Connection status changed to: ${r}${e?` (${e})`:""}`),r){case"connected":if(n.status==="connected"){T("[McpClient] Already connected; skipping duplicate status emit & forced tools refresh");break}n.setConnected(Date.now()),T("[McpClient] Connected state updated (single event bus emit)"),this.getAvailableTools(!1)';
replaceExact('Patch 10a (Dampen content McpClient steady-state tools/list storm + 300s SWR/ping guard)', CT_STORM_TARGET, CT_STORM_REPLACEMENT);

// Patch 11a: Issue #10 - Match AI Studio Build white circular upward-arrow (↑) Send/Run button (never hijack mode/mic/add buttons)
const OP_TH_TARGET = 'const oP=\'button.send-button, button[aria-label="Send" i], button[aria-label="Build" i], button[aria-label="发送" i], button[aria-label="提交" i], button[type="submit"]\',Ic=/^(stop|cancel|停止|中止)/i,Mc="ms-code-assistant-chat, ms-applet-generator-form",Od=o=>o.replace(/\\s+/g," ").trim(),xa=()=>{const o=["ms-code-assistant-chat .input-container textarea","ms-code-assistant-chat textarea",\'ms-code-assistant-chat [role="textbox"][contenteditable]\',\'ms-applet-generator-form ms-autocomplete-textarea [role="textbox"][contenteditable]\',"ms-applet-generator-form .prompt-textarea[contenteditable]",\'ms-applet-generator-form [role="textbox"][contenteditable]\',"ms-applet-generator-form textarea",\'ms-autocomplete-textarea [role="textbox"][contenteditable]\'];for(const r of o)for(const e of document.querySelectorAll(r))if(!e.closest(".monaco-editor"))return e;return null},Th=o=>{const r=o??document.querySelector(Mc)??document,e=["button.send-button",\'button[aria-label="Send" i]\',\'button[aria-label="Build" i]\',\'button[aria-label="发送" i]\',\'button[aria-label="提交" i]\',\'button[type="submit"]\'];for(const n of e){const a=r.querySelectorAll(n);for(const s of a){const u=(s.getAttribute("aria-label")||"").trim(),d=(s.textContent||"").trim();if(!(Ic.test(u)||Ic.test(d)||s.classList.contains("stop-button")))return s}}return null}';
const OP_TH_REPLACEMENT = 'const oP=\'button.send-button, ms-run-button button, button.run-button, button[aria-label*="Send" i], button[aria-label*="Run" i], button[aria-label*="Build" i], button[aria-label*="Submit" i], button[aria-label*="发送" i], button[aria-label*="提交" i], button[aria-label*="运行" i], button[aria-label*="构建" i], button[type="submit"]\',Ic=/^(stop|cancel|停止|中止)/i,Mc="ms-code-assistant-chat, ms-applet-generator-form",Od=o=>o.replace(/\\s+/g," ").trim(),xa=()=>{const o=["ms-code-assistant-chat .input-container textarea","ms-code-assistant-chat textarea",\'ms-code-assistant-chat [role="textbox"][contenteditable]\',\'ms-applet-generator-form ms-autocomplete-textarea [role="textbox"][contenteditable]\',"ms-applet-generator-form .prompt-textarea[contenteditable]",\'ms-applet-generator-form [role="textbox"][contenteditable]\',"ms-applet-generator-form textarea",\'ms-autocomplete-textarea [role="textbox"][contenteditable]\'];for(const r of o)for(const e of document.querySelectorAll(r))if(!e.closest(".monaco-editor"))return e;return null},Th=o=>{const _inp=xa(),_cRoot=(_inp&&_inp.closest&&_inp.closest(".input-container, .prompt-box-container, ms-prompt-box, ms-applet-generator-form, .chat-input-container, form"))||o||document.querySelector(Mc)||document,r=o??_cRoot??document,e=["button.send-button","ms-run-button button","button.run-button",\'button[aria-label*="Send" i]\',\'button[aria-label*="Run" i]\',\'button[aria-label*="Build" i]\',\'button[aria-label*="Submit" i]\',\'button[aria-label*="发送" i]\',\'button[aria-label*="提交" i]\',\'button[aria-label*="运行" i]\',\'button[aria-label*="构建" i]\',\'button[type="submit"]\'];let _fallback=null;const _isSkip=s=>!s||!s.isConnected||s.hidden||!!s.closest("#mcp-button-wrapper, #mcp-popover-container, .mcp-sidebar, .function-block, [hidden]")||s.classList.contains("mode-selector-button")||s.classList.contains("add-menu-trigger")||s.classList.contains("composer-mic-button");const _isEnabled=s=>!s.disabled&&s.getAttribute("aria-disabled")!=="true"&&!s.classList.contains("disabled")&&!s.classList.contains("mat-mdc-button-disabled");for(const scope of(_cRoot&&_cRoot!==r?[_cRoot,r]:[r])){for(const n of e){for(const s of scope.querySelectorAll(n)){if(_isSkip(s))continue;const u=(s.getAttribute("aria-label")||"").trim(),d=(s.textContent||"").replace(/\\s+/g," ").trim();if(Ic.test(u)||Ic.test(d)||s.classList.contains("stop-button"))continue;if(_isEnabled(s))return s;if(!_fallback)_fallback=s}}}if(_fallback)return _fallback;const cRoot=(_cRoot&&_cRoot.querySelector&&_cRoot.querySelector(".input-container, .prompt-box-container, ms-prompt-box, .actions-container, footer"))||_cRoot||r;if(cRoot&&cRoot.querySelectorAll){for(const s of cRoot.querySelectorAll("button")){if(_isSkip(s))continue;const u=(s.getAttribute("aria-label")||"").trim(),d=(s.textContent||"").replace(/\\s+/g," ").trim();if(Ic.test(u)||Ic.test(d)||s.classList.contains("stop-button"))continue;if(/^(?:arrow_upward|north|send|arrow_forward|upward)$/i.test(d)||(s.querySelector(\'svg, .material-symbols-outlined, mat-icon\')&&/arrow_upward|north|send|M4 12l1\\.41/i.test(d+" "+(s.innerHTML||""))))return s}}return null}';
replaceExact('Patch 11a (Issue #10 AI Studio Build circular upward-arrow Send button)', OP_TH_TARGET, OP_TH_REPLACEMENT);

// Patch 11b: Issue #10 & #13 - Wall-clock fast keyboard/click fallback (<750ms immune to bg-tab 1s setInterval throttle) in uP() & reset turn draft budget on submit
const UP_FAST_TARGET = 'new Promise(m=>{let b=0;const x=150,S=setInterval(()=>{b+=x;const E=f();if(E==="clicked"){clearInterval(S),m(!0);return}if(E==="aborted"){clearInterval(S),m(!1);return}if(b>=o){if(clearInterval(S),!d()){m(!1);return}const A=u();if(_d(A)){m(!1);return}const k=Th(A);if(k&&!hS(k)){m(!1);return}od(),e.focus();const N=typeof navigator<"u"&&/mac|iphone|ipad|ipod/i.test(navigator.platform||navigator.userAgent||"");for(const j of["keydown","keypress","keyup"])e.dispatchEvent(new KeyboardEvent(j,{key:"Enter",code:"Enter",keyCode:13,which:13,ctrlKey:!N,metaKey:N,bubbles:!0,cancelable:!0}));m(!0)}';
const UP_FAST_REPLACEMENT = 'new Promise(m=>{let b=0;const _t0=Date.now(),x=150,_nudgeAngularInput=()=>{try{window.dispatchEvent(new CustomEvent("mcp-main-sync-composer"));}catch{}try{e.focus();if(e instanceof HTMLTextAreaElement){const _val=e.value,_set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set;if(_set)_set.call(e,_val+" ");else e.value=_val+" ";e.dispatchEvent(new InputEvent("input",{bubbles:!0,composed:!0,inputType:"insertText",data:" "}));if(_set)_set.call(e,_val);else e.value=_val;e.dispatchEvent(new InputEvent("input",{bubbles:!0,composed:!0,inputType:"deleteContentBackward",data:null}));}else{try{const _sel=window.getSelection();if(_sel){const _rng=document.createRange();_rng.selectNodeContents(e);_rng.collapse(!1);_sel.removeAllRanges();_sel.addRange(_rng);}if(typeof document.execCommand==="function"){document.execCommand("insertText",!1," ");document.execCommand("delete",!1);}}catch{}e.dispatchEvent(new InputEvent("beforeinput",{bubbles:!0,composed:!0,cancelable:!0,inputType:"insertText",data:" "}));e.dispatchEvent(new InputEvent("input",{bubbles:!0,composed:!0,inputType:"insertText",data:" "}));}e.dispatchEvent(new Event("input",{bubbles:!0,composed:!0}));e.dispatchEvent(new Event("change",{bubbles:!0,composed:!0}));e.dispatchEvent(new CompositionEvent("compositionend",{bubbles:!0,composed:!0,data:""}));e.dispatchEvent(new KeyboardEvent("keyup",{key:" ",code:"Space",bubbles:!0,composed:!0}));}catch{}},S=setInterval(()=>{b=Math.max(b+x,Date.now()-_t0);const E=f();if(E==="clicked"){window.__mcpTurnDraftAcc=0,clearInterval(S),m(!0);return}if(E==="aborted"){clearInterval(S),m(!1);return}if(b>=Math.min(o,750)){clearInterval(S);if(!d()){m(!1);return}const A=u();if(_d(A)){m(!1);return}_nudgeAngularInput();setTimeout(()=>{const A2=u();if(_d(A2)){m(!1);return}const k=Th(A2);if(k&&hS(k)){window.__mcpTurnDraftAcc=0,od();try{k.focus();k.dispatchEvent(new PointerEvent("pointerdown",{bubbles:!0,cancelable:!0,composed:!0,button:0}));k.dispatchEvent(new MouseEvent("mousedown",{bubbles:!0,cancelable:!0,composed:!0,button:0}));k.dispatchEvent(new MouseEvent("mouseup",{bubbles:!0,cancelable:!0,composed:!0,button:0}))}catch{}k.click(),m(!0);return}window.__mcpTurnDraftAcc=0,od(),e.focus();const N=typeof navigator<"u"&&/mac|iphone|ipad|ipod/i.test(navigator.platform||navigator.userAgent||"");for(const _mod of[!0,!1])for(const j of["keydown","keypress","keyup"])e.dispatchEvent(new KeyboardEvent(j,{key:"Enter",code:"Enter",keyCode:13,which:13,ctrlKey:_mod?!N:!1,metaKey:_mod?N:!1,bubbles:!0,composed:!0,cancelable:!0}));if(k&&hS(k)&&Od(Ns(e)).length>0){try{k.click()}catch{}m(!0);return}setTimeout(()=>{const A3=u(),k2=Th(A3);if(_d(A3)||Od(Ns(e)).length===0){m(!0);return}if(k2){if(hS(k2)){try{k2.click()}catch{}m(!0);return}m(!1);return}m(!0)},60)},220)}';
replaceExact('Patch 11b (Issue #10/#13 uP fast <750ms keyboard fallback & draft budget reset)', UP_FAST_TARGET, UP_FAST_REPLACEMENT);

// Patch 11d: Issue #10 - Ensure lP() dispatches composed:true + preserves execCommand on multiline contenteditable DIV without clobbering Angular state
const LP_ANGULAR_TARGET = 'const x=typeof InputEvent<"u"?new InputEvent("input",{bubbles:!0,inputType:"insertText",data:e}):new Event("input",{bubbles:!0});return r.dispatchEvent(x),r.dispatchEvent(new Event("change",{bubbles:!0})),r.focus(),!0}const n=Ns(r),a=n.trim().length>0,s=a?e.startsWith(`\n`)?e:`\n\n${e}`:e,u=a?`${n}${s}`:e;r.focus();let d=!1;try{const h=window.getSelection();if(h){const m=document.createRange();m.selectNodeContents(r),a&&m.collapse(!1),h.removeAllRanges(),h.addRange(m)}typeof document.execCommand=="function"&&(d=document.execCommand("insertText",!1,s))}catch{d=!1}if(!d||!Ns(r).includes(e)){r.textContent=u;const h=typeof InputEvent<"u"?new InputEvent("input",{bubbles:!0,inputType:"insertText",data:s}):new Event("input",{bubbles:!0});r.dispatchEvent(h)}return r.dispatchEvent(new Event("change",{bubbles:!0})),!0}';
const LP_ANGULAR_REPLACEMENT = 'const x=typeof InputEvent<"u"?new InputEvent("input",{bubbles:!0,composed:!0,inputType:"insertText",data:e}):new Event("input",{bubbles:!0,composed:!0});return r.focus(),r.dispatchEvent(x),r.dispatchEvent(new Event("change",{bubbles:!0,composed:!0})),r.dispatchEvent(new CompositionEvent("compositionend",{bubbles:!0,composed:!0,data:""})),r.dispatchEvent(new KeyboardEvent("keyup",{key:" ",code:"Space",bubbles:!0,composed:!0})),!0}const n=Ns(r),a=n.trim().length>0,s=a?e.startsWith(`\n`)?e:`\n\n${e}`:e,u=a?`${n}${s}`:e;r.focus();let d=!1;try{const h=window.getSelection();if(h){const m=document.createRange();m.selectNodeContents(r),a&&m.collapse(!1),h.removeAllRanges(),h.addRange(m)}s.indexOf(String.fromCharCode(10))<0&&s.indexOf(String.fromCharCode(13))<0&&typeof document.execCommand=="function"&&(d=document.execCommand("insertText",!1,s))}catch{d=!1}const _normE=Od(e),_normHead=_normE.slice(0,Math.min(80,_normE.length)),_normTail=_normE.slice(-Math.min(80,_normE.length)),_hasFull=(c)=>!_normE||(c.includes(_normHead)&&c.includes(_normTail)),_okIns=d&&_hasFull(Od(Ns(r)));if(!_okIns){let _pasted=!1;try{if(typeof DataTransfer==="function"&&typeof ClipboardEvent==="function"){const _dt=new DataTransfer();_dt.setData("text/plain",s);const _pe=new ClipboardEvent("paste",{clipboardData:_dt,bubbles:!0,cancelable:!0,composed:!0});r.dispatchEvent(_pe);_pasted=_hasFull(Od(Ns(r)));}}catch{}if(!_pasted){r.textContent=u;}const h=typeof InputEvent<"u"?new InputEvent("input",{bubbles:!0,composed:!0,inputType:"insertText",data:s}):new Event("input",{bubbles:!0,composed:!0});r.dispatchEvent(h);r.dispatchEvent(new Event("input",{bubbles:!0,composed:!0}));r.dispatchEvent(new CompositionEvent("compositionend",{bubbles:!0,composed:!0,data:""}));}return r.dispatchEvent(new Event("change",{bubbles:!0,composed:!0})),window.dispatchEvent(new CustomEvent("mcp-main-sync-composer")),!0}';
replaceExact('Patch 11d (Issue #10 lP Angular composed:true & contenteditable paste/execCommand fix)', LP_ANGULAR_TARGET, LP_ANGULAR_REPLACEMENT);

// Patch 11c: Issue #13 (<1s coalesced auto-submit), I-10 (sibling-card completion barrier, 95s cap) & Issue #15 ((turnSessionId, callId) strict idempotent dedup)
const SCS_FAST_TARGET = 'const s=1e3+(e||0)*1e3;this.pendingSubmitTimer=window.setTimeout(()=>{this.runCoalescedSubmitCheck(r,n)},s)}';
const SCS_FAST_REPLACEMENT = 'const _hasUnfinishedSiblings=(_svc)=>{try{if((window.__mcpExecPending||0)>0||(window.__mcpAutoExecScheduled||0)>0)return!0;if(_svc&&_svc.pendingInserts&&_svc.pendingInserts.size>0)return!0;if(typeof document<"u"&&document.querySelector(".function-block.exec-running"))return!0;if(typeof document>"u"||typeof document.querySelectorAll!=="function")return!1;const _root=(typeof document.querySelector==="function"&&document.querySelector("ms-code-assistant-chat, ms-autoscroll-container, chat-window"))||document,_bnds=Array.from(_root.querySelectorAll(".function-result-container, [data-turn-role=\'user\'], user-query, .user-prompt-container")).filter(el=>el&&el.isConnected!==!1),_lastB=_bnds.length>0?_bnds[_bnds.length-1]:null,_blocks=Array.from(_root.querySelectorAll(".function-block")).filter(b=>{if(!b||b.isConnected===!1)return!1;if(!_lastB)return!0;if(b===_lastB)return!1;return typeof _lastB.compareDocumentPosition==="function"?((_lastB.compareDocumentPosition(b)&4)!==0):!0}),_batchIds=_svc&&_svc.submitBatchCardIds?_svc.submitBatchCardIds:null,_batchCalls=new Set(Array.from((_svc&&_svc.submitBatchDetails)||[]).map(d=>String((d&&d.callId)??"")).filter(Boolean)),_now=Date.now();for(const _b of _blocks){const _cl=_b.classList;if(_cl&&_cl.contains("exec-running"))return!0;const _isDone=(_cl&&(_cl.contains("exec-success")||_cl.contains("exec-error")))||(typeof _b.querySelector==="function"&&!!_b.querySelector(".function-result-success, .function-result-error"));if(!_isDone){if((_cl&&_cl.contains("function-loading"))||(typeof _b.querySelector==="function"&&!!_b.querySelector(".execute-button")))return!0}else if(_blocks.length>1){const _bid=typeof _b.getAttribute==="function"?(_b.getAttribute("data-block-id")||""):"",_pan=typeof _b.querySelector==="function"?_b.querySelector(".function-results-panel[data-call-id]"):null,_cid=_pan&&typeof _pan.getAttribute==="function"?(_pan.getAttribute("data-call-id")||""):"",_inBatch=(_bid&&_batchIds&&_batchIds.has(_bid))||(_cid&&_batchCalls.has(_cid));if(!_inBatch){if(!_b.__mcpDoneSeenAt)_b.__mcpDoneSeenAt=_now;if(_now-_b.__mcpDoneSeenAt<4500)return!0}}}return!1}catch{return!1}};if(typeof window<"u")window.__mcpHasUnfinishedTurnSiblings=_hasUnfinishedSiblings;const s=Math.min(650,280+Math.min(Math.max(0,Number(e)||0),1)*250),_fireOrDefer=()=>{if(n!==this.submitBatchGeneration)return;const _waited=this.submitDeferStart>0?Date.now()-this.submitDeferStart:0;if(_waited<95e3&&_hasUnfinishedSiblings(this)){this.pendingSubmitTimer=window.setTimeout(_fireOrDefer,250);return}window.__mcpTurnDraftAcc=0;this.runCoalescedSubmitCheck(r,n)};this.pendingSubmitTimer=window.setTimeout(_fireOrDefer,s)}';
replaceExact('Patch 11c-1 (Issue #13 <1s coalesced auto-submit + I-10 sibling completion barrier)', SCS_FAST_TARGET, SCS_FAST_REPLACEMENT);
const DEFER_LIMIT_TARGET = 'isSubmitDeferredTooLong(){return this.submitDeferStart>0&&Date.now()-this.submitDeferStart>6e4}';
const DEFER_LIMIT_REPLACEMENT = 'isSubmitDeferredTooLong(){return this.submitDeferStart>0&&Date.now()-this.submitDeferStart>95e3}';
replaceExact('Patch 11c-1b (I-10 95s coalesced sibling deferral safety cap)', DEFER_LIMIT_TARGET, DEFER_LIMIT_REPLACEMENT);

const DEDUP_TARGET = 'if(this.trackedContexts.add(e),ce.debug("[AutomationService] Tool execution complete event received:",e),!this.claimInvocationDelivery(e.invocationId))return;';
const DEDUP_REPLACEMENT = 'const _dedupKey=e.invocationId||((e.turnSessionId!==void 0?e.turnSessionId:un())+"::"+(e.callId||""));if(this.trackedContexts.add(e),ce.debug("[AutomationService] Tool execution complete event received:",e),(_dedupKey&&e.callId||e.invocationId)&&!this.claimInvocationDelivery(_dedupKey))return;';
replaceExact('Patch 11c-2 (Issue #15 strict (turnSessionId, callId) idempotent dedup)', DEDUP_TARGET, DEDUP_REPLACEMENT);

// Patch 11e: Fix AI Studio Build chip host anchor aP() so #mcp-input-chips-host ALWAYS mounts on the bottom composer box
// instead of falling back to ms-code-assistant-chat OR its inner chat-panel wrapper (which prepends chips above ✦ Gemini header).
// Guards against both DOM chat-turn markers (.bubble, .function-block, ms-chat-turn, etc.) AND viewport geometry (top > 180px above input or height > 52% vh).
const AP_CHIP_ANCHOR_TARGET = 'aP=()=>{const o=xa();if(!o)return null;const r=o.closest(Mc),e=o.closest(".input-container"),n=r?Th(r):null,a=e&&(!n||e.contains(n))?e:r??e??o.closest(".prompt-input-wrapper")??o.parentElement;return a?{input:o,container:a,submitButtonSelector:oP,ctrlEnterOnly:!0}:null}';
const AP_CHIP_ANCHOR_REPLACEMENT = 'aP=()=>{const o=xa();if(!o)return null;const r=o.closest(Mc),e=o.closest(".input-container"),n=r?Th(r):null,_ir=(()=>{try{return typeof o.getBoundingClientRect==="function"?o.getBoundingClientRect():null}catch{return null}})(),_vh=(typeof window<"u"&&Number(window.innerHeight)>0)?window.innerHeight:900,_isPanel=el=>{if(!el||el===document.body||el===document.documentElement||el.tagName==="MS-CODE-ASSISTANT-CHAT"||el.tagName==="MAIN")return !0;if(typeof el.querySelector==="function"&&!!el.querySelector(".bubble, .function-block, .function-result-container, [data-turn-role], ms-chat-turn, ms-code-assistant-message, ms-autoscroll-container, .chat-turns-container, .chat-history, .conversation-container, [role=\'log\'], header, mat-toolbar, [role=\'banner\'], .chat-header, [class*=\'chat-header\'], .panel-header, [class*=\'panel-header\'], nav"))return !0;try{if(_ir&&_ir.height>0&&typeof el.getBoundingClientRect==="function"){const er=el.getBoundingClientRect();if(er&&er.height>0){const _ch=typeof el.querySelector==="function"?el.querySelector("#mcp-input-chips-host, #mcp-input-chips-overlay"):null,_chr=(_ch&&typeof _ch.getBoundingClientRect==="function")?_ch.getBoundingClientRect():null,_chH=(_chr&&_chr.height>0)?_chr.height:0,_effH=Math.max(0,er.height-_chH),_effGap=Math.max(0,(_ir.top-er.top)-_chH);if(_effH>Math.max(460,_vh*0.54)||(_effGap>180&&er.top<=Math.min(180,_vh*0.25))||_effGap>320)return !0}}}catch{}return !1},_isRowFlex=el=>{try{const cs=typeof window<"u"&&window.getComputedStyle?window.getComputedStyle(el):null;return !!(cs&&cs.display&&cs.display.includes("flex")&&cs.flexDirection==="row"&&cs.flexWrap==="nowrap")}catch{return !1}},_findLca=t=>{if(!t)return null;let p=o.parentElement;for(let i=0;p&&i<12;i++,p=p.parentElement){if(_isPanel(p))break;if(p.contains(t)){if(_isRowFlex(p)&&p.parentElement&&!_isPanel(p.parentElement))return {el:p.parentElement,depth:i+1};return {el:p,depth:i}}}return null},_cands=[];if(n)_cands.push(n);if(r&&typeof r.querySelectorAll==="function"){for(const el of Array.from(r.querySelectorAll("#mcp-button-wrapper, .actions-container, .buttons-row, button.stop-button, button.stop-generating"))){if(el&&el.isConnected&&!el.closest(".function-block, .mcp-sidebar"))_cands.push(el)}}let _target=null,_lca=null,_bestDepth=999;for(const _t of _cands){const _hit=_findLca(_t);if(_hit&&_hit.depth<_bestDepth){_bestDepth=_hit.depth;_target=_t;_lca=_hit.el}}let a=null;if(e&&!_isPanel(e)&&(!_target||e.contains(_target)))a=e;if(!a&&_lca)a=_lca;if(!a){const _c=o.closest(".prompt-box-container, .prompt-input-wrapper, .chat-input-container, ms-prompt-box, .input-container, ms-applet-generator-form, form, footer");if(_c&&!_isPanel(_c))a=_c}if(!a&&r&&!_isPanel(r))a=r;if(!a)a=e&&!_isPanel(e)?e:(o.parentElement&&!_isPanel(o.parentElement)?o.parentElement:null);return a?{input:o,container:a,submitButtonSelector:oP,ctrlEnterOnly:!0}:null}';
replaceExact('Patch 11e (Fix aP() composer-scoped chip anchor — never prepend to ms-code-assistant-chat)', AP_CHIP_ANCHOR_TARGET, AP_CHIP_ANCHOR_REPLACEMENT);

fs.writeFileSync(EXT_BUNDLE, code, 'utf8');
execFileSync(process.execPath, ['--check', EXT_BUNDLE], { stdio: 'inherit' });
console.log('Successfully patched v0.3.0 and syntax-checked:', EXT_BUNDLE);

// Patch 7b: ATP Loopback SSE + Tab Sync Bridge in background.js (connects to webcodex-media-facade 127.0.0.1:17755)
const BG_BUNDLE = path.join(EXT_DIR, 'background.js');
const BG_BACKUP = path.join(BACKUP_DIR, 'background.js.v0.3.0.bak');
let bgCode = '';
const existingBgPristine = findPristineBackupCandidate('background.js.v0.3.0.bak', isPristineBackgroundBundle);
if (existingBgPristine) {
  bgCode = existingBgPristine.text;
  if (path.resolve(existingBgPristine.path) !== path.resolve(BG_BACKUP)) {
    fs.copyFileSync(existingBgPristine.path, BG_BACKUP);
    console.log(`Synced verified pristine background backup into ${BG_BACKUP} (from ${existingBgPristine.path})`);
  }
} else if (fs.existsSync(BG_BUNDLE)) {
  const liveBgText = fs.readFileSync(BG_BUNDLE, 'utf8').replace(/^\uFEFF/, '');
  if (isPristineBackgroundBundle(liveBgText)) {
    fs.copyFileSync(BG_BUNDLE, BG_BACKUP);
    bgCode = liveBgText;
    console.log(`Created verified pristine background backup: ${BG_BACKUP}`);
  } else {
    throw new Error(
      `[Pristine Check] Neither ${BG_BUNDLE} nor ${BG_BACKUP} is an unpatched v0.3.0 background.js ` +
      `(refusing to back up an already-patched file). Pass --backup-dir <dir-with-pristine-v0.3.0-bak>.`
    );
  }
}
if (bgCode) {
  const bgIdx = bgCode.indexOf(BG_ANCHOR);
  if (bgIdx === -1) {
    throw new Error('[Patch 7b] background.js anchor not found');
  }
  const ATP_BG_BRIDGE = readRuntimeJs('supervisor_background.js').replace('__ATP_BRIDGE_URL_JSON__', JSON.stringify(BRIDGE_URL));
  bgCode = bgCode.slice(0, bgIdx) + ATP_BG_BRIDGE + '\n' + bgCode.slice(bgIdx);
  // Patch 10b: Stop 15s steady-state Nt(true) broadcast storm on unchanged connected state (RT3 fix)
  // + Wave 2 (Issue #24): Skip broadcasting :3006 MCP connection/tools/heartbeat events to Gemini tabs
  const BG_STORM_TARGET = 'else e === t && Nt(t);';
  const bgStormIdx = bgCode.indexOf(BG_STORM_TARGET);
  if (bgStormIdx !== -1 && bgCode.indexOf(BG_STORM_TARGET, bgStormIdx + BG_STORM_TARGET.length) === -1) {
    bgCode = bgCode.slice(0, bgStormIdx) + 'else if (e === t && !t) Nt(t);' + bgCode.slice(bgStormIdx + BG_STORM_TARGET.length);
    console.log('Applied Patch 10b (Dampen background 15s steady-state connected broadcast) @ ' + bgStormIdx);
  }
  bgCode = bgCode.replaceAll(
    's.id && chrome.tabs.sendMessage(s.id, n)',
    'globalThis.__mcpIsLegacy3006Tab(s) && chrome.tabs.sendMessage(s.id, n)'
  );
  bgCode = bgCode.replace(
    'f.id && chrome.tabs.sendMessage(f.id, {\n                type: "mcp:heartbeat-response"',
    'globalThis.__mcpIsLegacy3006Tab(f) && chrome.tabs.sendMessage(f.id, {\n                type: "mcp:heartbeat-response"'
  );
  bgCode = bgCode.replace(
    'n.id && chrome.tabs.sendMessage(n.id, t)',
    'globalThis.__mcpIsLegacy3006Tab(n) && chrome.tabs.sendMessage(n.id, t)'
  );
  if (!bgCode.includes('globalThis.__mcpIsLegacy3006Tab(s)')) {
    throw new Error('[Patch 10b-W2] Failed to guard background :3006 status broadcast against Gemini tabs');
  }
  fs.writeFileSync(BG_BUNDLE, bgCode, 'utf8');
  execFileSync(process.execPath, ['--check', BG_BUNDLE], { stdio: 'inherit' });
  console.log('Applied Patch 7b + 10b-W2 (ATP loopback SSE bridge + Gemini :3006 isolation) & syntax-checked:', BG_BUNDLE);
}

// =========================================================================
// Patch 9 + Patch 12 (Wave 2 / Issue #24):
// 1) MAIN-world read-only XHR/fetch token tap (token_tap_main.js)
// 2) Standalone Gemini Zero-UI / Zero-instructions / Zero-:3006 silent bridge (gemini_silent_bridge.js)
// 3) Manifest 3-way site isolation (lock index.iife.js strictly to aistudio.google.com)
// =========================================================================
{
  const extRootDir = path.dirname(path.dirname(EXT_BUNDLE));
  const tapPath = path.join(extRootDir, 'content', 'token_tap_main.js');
  const geminiSilentPath = path.join(extRootDir, 'content', 'gemini_silent_bridge.js');
  const manifestPath = path.join(extRootDir, 'manifest.json');
  const manifestBackup = path.join(BACKUP_DIR, 'manifest.json.v0.3.0.bak');

  const TOKEN_TAP_MAIN_JS = readRuntimeJs('token_tap_main.js');
  fs.writeFileSync(tapPath, TOKEN_TAP_MAIN_JS, 'utf8');
  execFileSync(process.execPath, ['--check', tapPath], { stdio: 'inherit' });
  console.log('Wrote & syntax-checked Patch 9 MAIN-world NetworkStreamTap + token tap:', tapPath);

  const GEMINI_SILENT_ADAPTER_JS = readRuntimeJs('gemini_silent_adapter.js');
  const GEMINI_SILENT_BRIDGE_JS = [
    '/* Gemigravity Wave 2 (Issue #24) - Gemini Silent :17755 Bridge (Zero UI / Zero legacy prompt / Zero :3006) */',
    '(() => {',
    '  "use strict";',
    '  if (typeof window < "u" && window) {',
    '    if (window.__mcpGeminiSilentBridgeLoaded) return;',
    '    window.__mcpGeminiSilentBridgeLoaded = true;',
    '    window.__mcpSilentBridgeOnly = true;',
    '  }',
    GEMINI_SILENT_ADAPTER_JS,
    SUPERVISOR_HELPER,
    '  if (typeof chrome < "u" && chrome && chrome.runtime && chrome.runtime.onMessage) {',
    '    chrome.runtime.onMessage.addListener((o, _sender, e) => {',
    '      if (!o || typeof o !== "object") return false;',
    '      if (o.type === "supervisor:cmd") {',
    '        const act = o.action === "extract" ? "read_full_reply" : o.action;',
    '        __mcpSupervisorHandleCmd(act, o.payload).then(',
    '          (_res) => e(_res),',
    '          (_err) => e({ ok: false, error: _err instanceof Error ? _err.message : String(_err) })',
    '        );',
    '        return true;',
    '      }',
    '      if (o.type === "atp:inject") {',
    '        (async () => {',
    '          try {',
    '            const _pl = o.payload || {};',
    '            const _p = typeof window < "u" && window ? window.__mcpSilentAdapter : null;',
    '            if (!_p || typeof _p.insertText !== "function") {',
    '              e({ ok: false, error: "no_active_adapter" });',
    '              return;',
    '            }',
    '            const _snap = typeof _p.captureComposerSnapshot === "function" ? _p.captureComposerSnapshot() : { draft: "" };',
    '            if (_snap && String(_snap.draft || "").trim().length > 0 && !_pl.forceOverwriteDraft) {',
    '              e({ ok: false, error: "composer_has_user_draft", site: _p.name || "Gemini", inserted: false, attachedCount: 0, submitted: false });',
    '              return;',
    '            }',
    '            const _txt = String(_pl.text || "");',
    '            const _ins = (await _p.insertText(_txt, { forceOverwriteDraft: !!_pl.forceOverwriteDraft })) !== false;',
    '            let _att = 0;',
    '            if (Array.isArray(_pl.images) && _pl.images.length > 0 && typeof _p.attachMediaFiles === "function") {',
    '              const _files = [];',
    '              for (const _im of _pl.images) {',
    '                if (!_im || !_im.dataBase64) continue;',
    '                try {',
    '                  const _bin = atob(String(_im.dataBase64).replace(/\\s+/g, ""));',
    '                  const _b = new Uint8Array(_bin.length);',
    '                  for (let _k = 0; _k < _bin.length; _k++) _b[_k] = _bin.charCodeAt(_k);',
    '                  _files.push(new File([_b], _im.fileName || "atp_pick.png", { type: _im.mimeType || "image/png", lastModified: Date.now() }));',
    '                } catch {}',
    '              }',
    '              if (_files.length > 0 && (await _p.attachMediaFiles(_files))) _att = _files.length;',
    '            }',
    '            let _sub = false;',
    '            if (_pl.autoSubmit && _ins && typeof _p.submitForm === "function") {',
    '              await new Promise((_r) => setTimeout(_r, 180));',
    '              try { _sub = (await _p.submitForm({ submissionKind: "user", canProceed: () => true })) !== false; } catch {}',
    '            }',
    '            e({ ok: !!_ins, site: _p.name || "Gemini", inserted: !!_ins, attachedCount: _att, submitted: _sub });',
    '          } catch (_err) {',
    '            e({ ok: false, error: _err instanceof Error ? _err.message : String(_err) });',
    '          }',
    '        })();',
    '        return true;',
    '      }',
    '      return false;',
    '    });',
    '  }',
    '})();',
    '',
  ].join('\n');
  fs.writeFileSync(geminiSilentPath, GEMINI_SILENT_BRIDGE_JS, 'utf8');
  execFileSync(process.execPath, ['--check', geminiSilentPath], { stdio: 'inherit' });
  console.log('Wrote & syntax-checked Patch 12 Gemini silent bridge:', geminiSilentPath);

  if (fs.existsSync(manifestPath)) {
    const rawManifestText = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
    if (!fs.existsSync(manifestBackup)) {
      fs.writeFileSync(manifestBackup, rawManifestText, 'utf8');
    }
    const manifest = JSON.parse(rawManifestText);
    if (!Array.isArray(manifest.permissions)) manifest.permissions = [];
    if (!manifest.permissions.includes('debugger')) manifest.permissions.push('debugger');
    manifest.host_permissions = [
      '*://*.aistudio.google.com/*',
      '*://aistudio.google.com/*',
      '*://*.gemini.google.com/*',
      '*://gemini.google.com/*',
      'http://127.0.0.1:17755/*',
      'http://127.0.0.1:3006/*',
    ];
    delete manifest.optional_host_permissions;
    manifest.content_scripts = [
      {
        matches: ['*://*.aistudio.google.com/*', '*://aistudio.google.com/*'],
        js: ['content/index.iife.js'],
        run_at: 'document_idle',
      },
      {
        matches: ['*://*.gemini.google.com/*', '*://gemini.google.com/*'],
        js: ['content/gemini_silent_bridge.js'],
        run_at: 'document_idle',
      },
      {
        matches: [
          '*://*.aistudio.google.com/*',
          '*://aistudio.google.com/*',
          '*://*.gemini.google.com/*',
          '*://gemini.google.com/*',
        ],
        js: ['content/token_tap_main.js'],
        run_at: 'document_start',
        world: 'MAIN',
      },
    ];
    if (Array.isArray(manifest.web_accessible_resources)) {
      manifest.web_accessible_resources = manifest.web_accessible_resources.map((entry) => ({
        ...entry,
        matches: ['*://*.aistudio.google.com/*', '*://aistudio.google.com/*'],
      }));
    }
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log('Rewrote manifest.json with Wave 2 3-way physical site isolation:', manifestPath);
  }
}
