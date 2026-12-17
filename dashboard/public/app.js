import { labStatusLabel, labStatusInFilterGroup, deploymentStatusLabel, deploymentProgressText, labUsageInfo, blueprintFingerprint, matchesSearch, classroomPreview } from './ux.js';

const UI_ICONS = {
  "copy": '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
  "lab": '<path d="M9 3h6M10 3v7L4 20a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1l-6-10V3M8 15h8"/><path d="M10 18h.01M14 17h.01"/>',
  "monitor": '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M12 16v5M8 21h8"/>',
  "plus": '<path d="M12 5v14M5 12h14"/>',
  "eye": '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  "eye-off": '<path d="m3 3 18 18M10 5a12 12 0 0 1 12 7 18 18 0 0 1-4 5M6 6a18 18 0 0 0-4 6s3 7 10 7a12 12 0 0 0 5-1"/>',
  "close": "<path d=\"m6 6 12 12M6 18 18 6\"/>",
  "delete": "<path d=\"M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7\"/>",
  "edit": "<path d=\"m16 3 5 5L8 21H3v-5ZM14 5l5 5\"/>",
  "refresh": "<path d=\"M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1\"/>",
  "start": "<path d=\"m7 4 14 8-14 8Z\"/>",
  "stop": "<rect x=\"5\" y=\"5\" width=\"14\" height=\"14\" rx=\"1\"/>",
  "upload": "<path d=\"M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5\"/>",
  "check": "<path d=\"m5 12 4 4L19 6\"/>",
  "warning": "<path d=\"m12 3 10 18H2ZM12 9v4M12 17h.01\"/>",
  "clock": "<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M12 7v5l3 2\"/>",
  "disk": "<rect x=\"3\" y=\"5\" width=\"18\" height=\"14\" rx=\"2\"/><path d=\"M3 13h18M7 16h.01M11 16h.01\"/>",
  "name": "<path d=\"M4 5h16M12 5v14M8 19h8\"/>",
  "arrow": "<path d=\"M4 12h16m-6-6 6 6-6 6\"/>",
  "terminal": "<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"m7 8 4 4-4 4M14 16h3\"/>"
};

// Pastille "Pool" (blueprint page): the template is served by the Windows VM pool.
function poolBadge(template, { compact = false } = {}) {
  const pool = template?.windowsPool;
  if (!pool?.enabled) return '';
  const target = Number(pool.readyTarget) || 0;
  const tooltip = `Windows pool enabled: ${target} VM${target === 1 ? ' is' : 's are'} kept ready in advance for this template. `
    + 'Labs using it start from pre-installed VMs and deploy much faster.';
  return `<span class="pool-badge${compact ? ' pool-badge-compact' : ''}" role="img" tabindex="0" aria-label="${escapeHtmlAttr(tooltip)}" data-tooltip="${escapeHtmlAttr(tooltip)}">`
    + `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M13 2 4 14h7l-1 8 9-12h-7Z"/></svg>`
    + `${compact ? '' : '<span>Pool</span>'}</span>`;
}

// Lightweight tooltip for [data-tooltip], positioned in the viewport (escapes scrolling containers).
function setupTooltips() {
  if (document.getElementById('uiTooltip')) return;
  const tip = document.createElement('div');
  tip.id = 'uiTooltip'; tip.className = 'ui-tooltip'; tip.setAttribute('role', 'tooltip'); tip.hidden = true;
  document.body.append(tip);
  let anchor = null;
  const hide = () => { anchor?.removeAttribute('aria-describedby'); anchor = null; tip.hidden = true; };
  const show = target => {
    anchor = target;
    tip.textContent = target.dataset.tooltip;
    tip.hidden = false;
    target.setAttribute('aria-describedby', 'uiTooltip');
    const box = target.getBoundingClientRect();
    const width = tip.offsetWidth; const height = tip.offsetHeight;
    const left = Math.min(Math.max(8, box.left + box.width / 2 - width / 2), window.innerWidth - width - 8);
    const above = box.top - height - 8;
    tip.style.left = `${left}px`;
    tip.style.top = `${above >= 8 ? above : box.bottom + 8}px`;
  };
  const enter = event => { const target = event.target.closest?.('[data-tooltip]'); if (target && target !== anchor) show(target); };
  const leave = event => { if (anchor && !anchor.contains(event.relatedTarget)) hide(); };
  document.addEventListener('pointerover', enter);
  document.addEventListener('pointerout', leave);
  document.addEventListener('focusin', enter);
  document.addEventListener('focusout', leave);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
  window.addEventListener('scroll', hide, true);
}

function uiIcon(name) {
  return `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${UI_ICONS[name] || UI_ICONS.warning}</svg>`;
}

// The lists are re-rendered by the 5 s refresh. Their markup is replaced only when it
// changed: otherwise the focus, a hovered button or a click in progress would be lost every
// 5 s. Returns true when the container was rewritten (its buttons must then be bound again).
// The first child is remembered too, so content written by other code is never kept by mistake.
const renderedHtml = new WeakMap();
function setHtmlIfChanged(container, html) {
  const previous = renderedHtml.get(container);
  if (previous && previous.html === html && previous.firstChild === container.firstChild) return false;
  container.innerHTML = html;
  renderedHtml.set(container, { html, firstChild: container.firstChild });
  return true;
}

const state = {
  // "Probably forgotten" threshold of running labs (Maintenance page).
  labUsageSettings: { forgottenAfterDays: 1 },
  classrooms: [],
  templates: [],
  blueprints: [],
  deployments: [],
  teachers: [],
  courses: [],
  editingTemplateId: null,
  editingClassroomId: null,
  isBlueprintWorkspaceVisible: false,
  isTemplateEditorVisible: false,
  isClassroomEditorVisible: false,
  timezoneOptions: {
    windows: [],
    linux: []
  },
  terraformSettings: {},
  auth: {
    enabled: false
  },
  currentUser: null,
  isAdmin: false,
  isLabsUser: false,
  activeDeploymentDetailsId: null,
  showOnlyMyLabs: false,
  currentBlueprint: createEmptyBlueprint()
};

const navButtons = Array.from(document.querySelectorAll('.nav button'));
const pages = Array.from(document.querySelectorAll('.page'));
const globalStatus = document.getElementById('globalStatus');

const blueprintList = document.getElementById('blueprintList');
const blueprintWorkspace = document.getElementById('blueprintWorkspace');
const modelList = document.getElementById('modelList');
const classroomList = document.getElementById('classroomList');
const lifecycleList = document.getElementById('lifecycleList');
const showOnlyMyLabsToggle = document.getElementById('showOnlyMyLabsToggle');
const showOnlyMyLabsLabel = document.getElementById('showOnlyMyLabsLabel');
const templatePalette = document.getElementById('templatePalette');
const vmCount = document.getElementById('vmCount');
const canvasVmList = document.getElementById('canvasVmList');
const dropzone = document.getElementById('dropzone');

const blueprintNameInput = document.getElementById('blueprintName');
const blueprintDescriptionInput = document.getElementById('blueprintDescription');
const blueprintCourseIdInput = document.getElementById('blueprintCourseId');
const blueprintWindowsAdminPasswordInput = document.getElementById('blueprintWindowsAdminPassword');
const blueprintGuestPasswordField = document.getElementById('blueprintGuestPasswordField');
const blueprintGuestPasswordModeInput = document.getElementById('blueprintGuestPasswordMode');
const blueprintLinuxDefaultUsernameInput = document.getElementById('blueprintLinuxDefaultUsername');
const saveBlueprintButton = document.getElementById('saveBlueprintButton');
const newBlueprintButton = document.getElementById('newBlueprintButton');
const newTemplateButton = document.getElementById('newTemplateButton');
const templateForm = document.getElementById('templateForm');
const templateSubmitButton = document.getElementById('templateSubmitButton');
const cancelTemplateEditButton = document.getElementById('cancelTemplateEditButton');
const templateEditorPanel = document.getElementById('templateDialog'); // modal editor (Modules page layout)
const newClassroomButton = document.getElementById('newClassroomButton');
const classroomForm = document.getElementById('classroomForm');
const classroomEditorPanel = document.getElementById('classroomDialog'); // modal editor (Modules page layout)
const classroomSubmitButton = document.getElementById('classroomSubmitButton');
const cancelClassroomEditButton = document.getElementById('cancelClassroomEditButton');
const classroomStartingSubnetInput = classroomForm?.elements?.startingSubnet ?? null;
const classroomNetworkGatewayInput = classroomForm?.elements?.networkGateway ?? null;
const deploymentForm = document.getElementById('deploymentForm');
const deploymentBlueprintSelect = document.getElementById('deploymentBlueprintSelect');
const deploymentClassroomSelect = document.getElementById('deploymentClassroomSelect');
const deploymentDetailsDialog = document.getElementById('deploymentDetailsDialog');
const deploymentDetailsTitle = document.getElementById('deploymentDetailsTitle');
const deploymentVmDetailsList = document.getElementById('deploymentVmDetailsList');
const deploymentDetailsStatus = document.getElementById('deploymentDetailsStatus');
const closeDeploymentDetailsButton = document.getElementById('closeDeploymentDetailsButton');
const downloadDeploymentCsvButton = document.getElementById('downloadDeploymentCsvButton');
const vmCustomizationDialog = document.getElementById('vmCustomizationDialog');
const vmCustomizationTitle = document.getElementById('vmCustomizationTitle');
const vmCustomizationForm = document.getElementById('vmCustomizationForm');
const vmCustomizationValueInput = document.getElementById('vmCustomizationValue');
const vmCustomizationCancelButton = document.getElementById('vmCustomizationCancelButton');
const vmIpDialog = document.getElementById('vmIpDialog');
const vmIpForm = document.getElementById('vmIpForm');
const vmIpValueInput = document.getElementById('vmIpValue');
const vmIpCancelButton = document.getElementById('vmIpCancelButton');
const vmIpHelp = document.getElementById('vmIpHelp');
const vmIpSubmitButton = document.getElementById('vmIpSubmitButton');
const vmTimezoneDialog = document.getElementById('vmTimezoneDialog');
const vmTimezoneForm = document.getElementById('vmTimezoneForm');
const vmTimezoneValueSelect = document.getElementById('vmTimezoneValue');
const vmTimezoneCancelButton = document.getElementById('vmTimezoneCancelButton');

const queueTableBody = document.getElementById('queueTableBody');
const jobsTableBody = document.getElementById('jobsTableBody');
const workersContainer = document.getElementById('workers');
const terraformStatus = document.getElementById('terraformJobStatus');
const terraformSettingsForm = document.getElementById('terraformSettingsForm');
const terraformSettingsStatus = document.getElementById('terraformSettingsStatus');
const courseList = document.getElementById('courseList');
const courseForm = document.getElementById('courseForm');
const courseSubmitButton = document.getElementById('courseSubmitButton');
const refreshLabsStateButton = document.getElementById('refreshLabsStateButton');
const clearJobHistoryButton = document.getElementById('clearJobHistoryButton');
const cleanOrphanedDisksButton = document.getElementById('cleanOrphanedDisksButton');
const settingsStatus = document.getElementById('settingsStatus');
const dangerZoneStatus = document.getElementById('dangerZoneStatus');
const postgresStatusIndicator = document.getElementById('postgresStatusIndicator');
const postgresStatusLabel = document.getElementById('postgresStatusLabel');
const redisStatusIndicator = document.getElementById('redisStatusIndicator');
const redisStatusLabel = document.getElementById('redisStatusLabel');
const proxmoxStatusIndicator = document.getElementById('proxmoxStatusIndicator');
const proxmoxStatusLabel = document.getElementById('proxmoxStatusLabel');
const terraformWorkerStatusIndicator = document.getElementById('terraformWorkerStatusIndicator');
const terraformWorkerStatusLabel = document.getElementById('terraformWorkerStatusLabel');
const ansibleWorkerStatusIndicator = document.getElementById('ansibleWorkerStatusIndicator');
const ansibleWorkerStatusLabel = document.getElementById('ansibleWorkerStatusLabel');
const poolStatusIndicator = document.getElementById('poolStatusIndicator');
const poolStatusLabel = document.getElementById('poolStatusLabel');
const registryCacheStatusIndicator = document.getElementById('registryCacheStatusIndicator');
const registryCacheStatusLabel = document.getElementById('registryCacheStatusLabel');
const appVersion = document.getElementById('appVersion');
const changelogBtn = document.getElementById('changelogBtn');
const changelogDialog = document.getElementById('changelogDialog');
const changelogClose = document.getElementById('changelogClose');
const changelogContent = document.getElementById('changelogContent');
const teacherList = document.getElementById('teacherList');
const userSession = document.getElementById('userSession');
const userSessionName = document.getElementById('userSessionName');
const userSessionMeta = document.getElementById('userSessionMeta');
const shellEl = document.querySelector('.shell');
const accessDeniedScreen = document.getElementById('accessDeniedScreen');

const statusTimers = new WeakMap();
let pendingVmCustomization = null;
let pendingVmIpPrompt = null;
let pendingVmTimezonePrompt = null;
let activeDragItem = null;

const DEFAULT_WINDOWS_TIMEZONE = 'W. Europe Standard Time';
const DEFAULT_LINUX_TIMEZONE = 'Europe/Zurich';
const FALLBACK_WINDOWS_TIMEZONE_OPTIONS = [
  {
    id: 'W. Europe Standard Time',
    label: '(UTC+01:00) Amsterdam, Berlin, Berne, Rome, Stockholm, Vienna'
  }
];
const FALLBACK_LINUX_TIMEZONE_OPTIONS = [
  {
    id: DEFAULT_LINUX_TIMEZONE,
    label: DEFAULT_LINUX_TIMEZONE
  }
];

const PAGE_TITLES = {
  'dashboard':      { title: 'Dashboard' },
  'blueprint':      { title: 'Blueprints' },
  'lifecycle':      { title: 'Labs' },
  'admin-users':    { title: 'Users' },
  'admin-courses':  { title: 'Modules' },
  'models':         { title: 'VM Templates' },
  'classrooms':     { title: 'Classrooms' },
  'admin-settings': { title: 'Maintenance' },
  'admin-queues':   { title: 'Jobs' },
  'admin-windows-pool': { title: 'Pool' },
};

function getDragItemType(dataTransfer) {
  if (activeDragItem?.type) {
    return activeDragItem.type;
  }
  if (!dataTransfer) return '';
  const types = Array.from(dataTransfer.types || []);
  if (types.includes('application/x-labfactory-customization-key')) {
    return 'customization';
  }
  if (types.includes('application/x-labfactory-item-type')) {
    return dataTransfer.getData('application/x-labfactory-item-type') || '';
  }
  return '';
}

function createEmptyBlueprint() {
  return {
    id: null,
    name: '',
    description: '',
    status: 'draft',
    courseId: '',
    windowsAdminPassword: '',
    guestPasswordMode: 'shared',
    linuxDefaultUsername: 'ubuntu',
    deploymentCount: 0,
    isLocked: false,
    vms: []
  };
}

function isCurrentBlueprintLocked() {
  return Boolean(state.currentBlueprint?.isLocked);
}

function getBlueprintLockMessage(blueprint = state.currentBlueprint) {
  const count = Number(blueprint?.deploymentCount ?? 0);
  if (count > 1) return `Blueprint locked by ${count} labs`;
  return 'Blueprint locked by 1 lab';
}

function showMessage(target, message, status = 'success', timeout = 3200) {
  clearTimeout(statusTimers.get(target));
  target.replaceChildren();
  target.dataset.state = status;
  target.setAttribute('role', status === 'danger' ? 'alert' : 'status');
  const text = document.createElement('span');
  text.textContent = message;
  target.append(text);
  const close = document.createElement('button');
  close.type = 'button'; close.className = 'icon-btn'; close.setAttribute('aria-label', 'Dismiss message');
  close.innerHTML = uiIcon('close'); close.onclick = () => { target.hidden = true; };
  target.append(close);
  target.hidden = false;
  target.classList.toggle('toast-message', target === globalStatus);
  if (status !== 'danger' && timeout > 0) statusTimers.set(target, setTimeout(() => { target.hidden = true; }, timeout));
}

// Top bar: the page title alone (the sidebar already shows the section). On a detail view
// (blueprint editor) a breadcrumb leads back to the list: "Blueprints › <blueprint name>".
function updatePageHeader() {
  const titleEl = document.getElementById('pageTitle');
  const breadcrumbEl = document.getElementById('pageBreadcrumb');
  const linkEl = document.getElementById('pageBreadcrumbLink');
  const inBlueprintEditor = activeView === 'blueprint' && state.isBlueprintWorkspaceVisible;
  if (titleEl) {
    titleEl.textContent = inBlueprintEditor
      ? (state.currentBlueprint.name || 'New blueprint')
      : (PAGE_TITLES[activeView]?.title ?? '');
  }
  if (breadcrumbEl) breadcrumbEl.hidden = !inBlueprintEditor;
  if (linkEl) {
    linkEl.textContent = inBlueprintEditor ? PAGE_TITLES.blueprint.title : '';
    linkEl.setAttribute('aria-label', 'Back to the blueprint list');
  }
}

async function closeBlueprintWorkspace() {
  if (!await guardBlueprintChanges()) return;
  state.isBlueprintWorkspaceVisible = false; renderBlueprintWorkspace(); writeRoute('blueprint');
}

async function setActiveView(view, { fromRoute = false } = {}) {
  if (!PAGE_TITLES[view]) view = 'dashboard';
  if (activeView === 'blueprint' && view !== 'blueprint' && !await guardBlueprintChanges()) return false;
  activeView = view;
  state.activeDeploymentDetailsId = null;
  if (deploymentDetailsDialog?.open) deploymentDetailsDialog.close();
  const targetPage = pages.find(page => page.dataset.view === view);
  if (targetPage?.dataset.roleGroup === 'admin' && !state.isAdmin) {
    activeView = 'dashboard';
    return false;
  }
  navButtons.forEach(button => {
    button.classList.toggle('active', button.dataset.view === view);
    if (button.dataset.view === view) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
  pages.forEach(page => {
    page.hidden = page.dataset.view !== view;
  });
  updatePageHeader();
  if (!fromRoute) writeRoute(view);
  document.body.classList.remove('nav-open');
  document.getElementById('menuToggle')?.setAttribute('aria-expanded', 'false');
  document.getElementById('pageTitle')?.focus({ preventScroll: true });
  if (view === 'admin-settings') { void loadRegistryCache(); void loadUploadedFiles(); void loadAnnouncementSettings(); void loadLabUsageSettings(); }
  // Independent pages (separate modules, e.g. windowsPool.js) listen to the view changes.
  window.dispatchEvent(new CustomEvent('labfactory:view', { detail: { view } }));
  if (view !== 'blueprint') {
    state.isBlueprintWorkspaceVisible = false;
    renderBlueprintWorkspace();
  }
  if (view !== 'models') {
    resetTemplateForm();
  }
  if (view !== 'classrooms') {
    resetClassroomForm();
  }
}

function syncBlueprintFields() {
  blueprintNameInput.value = state.currentBlueprint.name;
  blueprintDescriptionInput.value = state.currentBlueprint.description;
  if (blueprintCourseIdInput) {
    blueprintCourseIdInput.value = state.currentBlueprint.courseId || '';
  }
  if (blueprintWindowsAdminPasswordInput) {
    blueprintWindowsAdminPasswordInput.value = state.currentBlueprint.windowsAdminPassword || '';
  }
  if (blueprintGuestPasswordModeInput) {
    blueprintGuestPasswordModeInput.checked = state.currentBlueprint.guestPasswordMode === 'per-workstation';
    const randomPasswordMode = blueprintGuestPasswordModeInput.checked;
    blueprintGuestPasswordField.hidden = randomPasswordMode;
    if (blueprintWindowsAdminPasswordInput) {
      blueprintWindowsAdminPasswordInput.disabled = isCurrentBlueprintLocked() || randomPasswordMode;
    }
  }
  if (blueprintLinuxDefaultUsernameInput) {
    blueprintLinuxDefaultUsernameInput.value = state.currentBlueprint.linuxDefaultUsername || 'ubuntu';
  }
  const locked = isCurrentBlueprintLocked();
  [
    blueprintNameInput,
    blueprintDescriptionInput,
    blueprintCourseIdInput,
    blueprintGuestPasswordModeInput,
    blueprintLinuxDefaultUsernameInput
  ].filter(Boolean).forEach(input => {
    input.disabled = locked;
  });
  if (saveBlueprintButton) {
    saveBlueprintButton.disabled = locked;
    saveBlueprintButton.textContent = locked ? 'Blueprint locked' : 'Save blueprint';
    saveBlueprintButton.title = locked ? getBlueprintLockMessage() : '';
  }
}

blueprintGuestPasswordModeInput?.addEventListener('change', () => {
  state.currentBlueprint.guestPasswordMode = blueprintGuestPasswordModeInput.checked ? 'per-workstation' : 'shared';
  syncBlueprintFields();
});

function renderBlueprintWorkspace() {
  const library = document.getElementById('blueprintLibrary');
  if (library) library.hidden = state.isBlueprintWorkspaceVisible;
  const duplicate = document.getElementById('duplicateBlueprint');
  if (duplicate) duplicate.hidden = !state.currentBlueprint.id;
  const lockInfo = document.getElementById('blueprintLockInfo');
  if (lockInfo) lockInfo.innerHTML = isCurrentBlueprintLocked() ? 'Read only. Used by ' + state.deployments.filter(d => d.blueprint.id === state.currentBlueprint.id).map(d => `<a href="#/lifecycle/${encodeURIComponent(d.id)}">Lab #${escapeHtml(String(d.deploymentNumber))}</a>`).join(', ') + '. Duplicate this blueprint to make changes.' : '';

  if (blueprintWorkspace) {
    blueprintWorkspace.hidden = !state.isBlueprintWorkspaceVisible;
    blueprintWorkspace.classList.toggle('blueprint-locked', isCurrentBlueprintLocked());
  }
  if (dropzone) {
    dropzone.classList.toggle('is-locked', isCurrentBlueprintLocked());
    dropzone.title = isCurrentBlueprintLocked() ? getBlueprintLockMessage() : '';
  }
  if (templatePalette) {
    templatePalette.classList.toggle('is-disabled', isCurrentBlueprintLocked());
  }
  updatePageHeader();
}

function renderTemplateEditor() {
  if (!templateEditorPanel) return;
  const title = document.getElementById('templateDialogTitle');
  if (title) title.textContent = state.editingTemplateId ? 'Edit template' : 'Add template';
  if (state.isTemplateEditorVisible && !templateEditorPanel.open) {
    if (typeof templateEditorPanel.showModal === 'function') templateEditorPanel.showModal(); else templateEditorPanel.setAttribute('open', '');
  } else if (!state.isTemplateEditorVisible && templateEditorPanel.open) {
    if (typeof templateEditorPanel.close === 'function') templateEditorPanel.close(); else templateEditorPanel.removeAttribute('open');
  }
}

function renderClassroomEditor() {
  updateClassroomPreview();
  if (!classroomEditorPanel) return;
  const title = document.getElementById('classroomDialogTitle');
  if (title) title.textContent = state.editingClassroomId ? 'Edit classroom' : 'Add classroom';
  if (state.isClassroomEditorVisible && !classroomEditorPanel.open) {
    if (typeof classroomEditorPanel.showModal === 'function') classroomEditorPanel.showModal(); else classroomEditorPanel.setAttribute('open', '');
  } else if (!state.isClassroomEditorVisible && classroomEditorPanel.open) {
    if (typeof classroomEditorPanel.close === 'function') classroomEditorPanel.close(); else classroomEditorPanel.removeAttribute('open');
  }
}

function renderBlueprintPreview(blueprint) {
  const vms = (blueprint.previewVms || []).slice(0, 4);
  const remaining = Math.max(0, Number(blueprint.vmCount || 0) - vms.length);
  return `<div class="blueprint-preview" aria-label="VM preview">
    ${vms.map(vm => `<div class="blueprint-preview-vm" title="${escapeHtmlAttr(vm.name)} · ${escapeHtmlAttr(getOsLabel(vm.osType))}"><img src="${escapeHtmlAttr(getOsLogo(vm.osType))}" alt="${escapeHtmlAttr(getOsLabel(vm.osType))}" loading="lazy"><span>${escapeHtml(vm.name)}</span></div>`).join('')}
    ${remaining ? `<span class="blueprint-preview-more">+${remaining} VM</span>` : ''}
    ${!vms.length && !remaining ? '<span class="muted">No machines yet</span>' : ''}
  </div>`;
}

function blueprintDeploymentEstimate(blueprint) {
  const milliseconds = Number(blueprint?.averageDeploymentMs);
  const count = Number(blueprint?.deploymentDurationSamples || 0);
  if (!count || !Number.isFinite(milliseconds) || milliseconds < 0 || blueprint?.averageDeploymentMs == null) {
    return { label: 'Average deploy: no history yet', detail: 'An estimate appears after the first successful full deployment.' };
  }
  const minutes = Math.max(1, Math.round(milliseconds / 60000));
  const duration = milliseconds < 60000 ? '< 1 min' : minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' h' + (minutes % 60 ? ' ' + minutes % 60 + ' min' : '');
  return {
    label: 'Average deploy: ' + duration,
    detail: 'Based on ' + count + ' successful full deployment' + (count === 1 ? '' : 's') + '. Includes guest readiness and customization; excludes initial queue time. Duration varies with workplace count and cluster load.'
  };
}

function updateDeploymentEstimate() {
  const target = document.getElementById('deploymentDurationEstimate');
  if (!target) return;
  const blueprint = state.blueprints.find(item => item.id === deploymentBlueprintSelect?.value);
  if (document.getElementById('deploymentTestMode')?.checked) { target.hidden = true; return; }
  target.hidden = !blueprint;
  if (!blueprint) { target.textContent = ''; return; }
  const estimate = blueprintDeploymentEstimate(blueprint);
  // The detail already says that customization is included: it is not repeated after the label.
  target.textContent = estimate.label + '. ' + estimate.detail;
}

function renderBlueprintList() {
  if (!state.blueprints.length) {
    blueprintList.innerHTML = '<p class="placeholder">No blueprints yet. Use New to create your first reusable lab.</p>';
    return;
  }

  blueprintList.innerHTML = state.blueprints
    .filter(b => matchesSearch(filterValue('blueprintSearch'), b.name, b.description, b.course?.courseNumber, b.teacherEmail) && (!filterValue('blueprintCourseFilter') || b.course?.id === filterValue('blueprintCourseFilter')))
    .map(
      blueprint => {
        const locked = Boolean(blueprint.isLocked);
        const lockTitle = locked ? getBlueprintLockMessage(blueprint) : '';
        return `
        <article class="blueprint-item ${blueprint.id === state.currentBlueprint.id ? 'active' : ''}" data-blueprint-id="${escapeHtmlAttr(blueprint.id)}">
          <div class="blueprint-card-header">
            <div class="blueprint-summary">
              <strong title="${escapeHtmlAttr(blueprint.name)}">${blueprint.course ? `${escapeHtml(String(blueprint.course.courseNumber))} · ` : ''}${escapeHtml(blueprint.name)}</strong>
            </div>
            <span class="blueprint-machine-count">${blueprint.vmCount} VM${blueprint.vmCount !== 1 ? 's' : ''} ${uiIcon('monitor')}</span>
            <button class="btn btn-secondary blueprint-open-button" type="button" aria-label="Open blueprint ${escapeHtmlAttr(blueprint.name)}">${uiIcon(locked ? 'eye' : 'edit')} Open</button>
            <button class="btn btn-primary blueprint-deploy-button" type="button" data-blueprint-id="${escapeHtmlAttr(blueprint.id)}">${uiIcon('start')} Deploy</button>
          </div>
          <p class="blueprint-card-description" title="${escapeHtmlAttr(blueprint.description || '')}">${escapeHtml(blueprint.description || 'No description')}</p>
          ${renderBlueprintPreview(blueprint)}
          <p class="blueprint-deployment-estimate" title="${escapeHtmlAttr(blueprintDeploymentEstimate(blueprint).detail)}">${escapeHtml(blueprintDeploymentEstimate(blueprint).label)}</p>
          <div class="blueprint-card-footer">
            <div class="blueprint-card-owner">${renderTeacherBadge(blueprint.teacher || { email: blueprint.teacherEmail })}</div>
            <span class="blueprint-card-date" title="${escapeHtmlAttr(new Date(blueprint.updatedAt).toLocaleString())}">${new Date(blueprint.updatedAt).toLocaleDateString()}</span>
            <div class="blueprint-card-lock">${locked ? `<span class="mini-pill lock-pill" title="${escapeHtmlAttr(lockTitle)}">Locked</span>` : ''}</div>
            <button class="icon-btn delete-blueprint-button" type="button" data-blueprint-id="${escapeHtmlAttr(blueprint.id)}" aria-label="Delete blueprint" title="${escapeHtmlAttr(lockTitle || 'Delete blueprint')}" ${locked ? 'disabled' : ''}>${uiIcon('delete')}</button>
          </div>
        </article>
      `;
      }
    )
    .join('');

  if (!blueprintList.children.length) blueprintList.innerHTML = '<p class="placeholder">No blueprints match these filters. Clear the search or choose another module.</p>';
  blueprintList.querySelectorAll('article[data-blueprint-id]').forEach(node => {
    node.addEventListener('click', async () => {
      await loadBlueprint(node.dataset.blueprintId);
    });
  });

  blueprintList.querySelectorAll('.delete-blueprint-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      const resource = state.blueprints.find(item => item.id === button.dataset.blueprintId);
      if (!await confirmAction('Delete blueprint?', 'Delete ' + (resource?.name || 'this blueprint') + '? This cannot be undone. Its uploaded files will also be deleted.', 'Delete')) return;
      button.disabled = true;
      try {
        await fetchJson(`/api/blueprints/${button.dataset.blueprintId}`, { method: 'DELETE' });
        if (state.currentBlueprint.id === button.dataset.blueprintId) {
          resetBlueprintEditor();
        }
        await loadBlueprints();
        await refreshLifecycleLabs();
        showMessage(globalStatus, 'Blueprint deleted.', 'success');
      } catch (error) {
        showMessage(globalStatus, error.message, 'danger');
      } finally {
        button.disabled = false;
      }
    });
  });
  blueprintList.querySelectorAll('.blueprint-deploy-button').forEach(button => {
    button.addEventListener('click', event => {
      event.stopPropagation();
      openDeployLabDialog({ blueprintId: button.dataset.blueprintId });
    });
  });
}

function syncCurrentBlueprintLockStateFromSummaries() {
  if (!state.currentBlueprint?.id) return;
  const summary = state.blueprints.find(blueprint => blueprint.id === state.currentBlueprint.id);
  if (!summary) return;

  const deploymentCount = Number(summary.deploymentCount ?? 0);
  const isLocked = Boolean(summary.isLocked);
  const changed =
    state.currentBlueprint.deploymentCount !== deploymentCount ||
    state.currentBlueprint.isLocked !== isLocked;

  state.currentBlueprint.deploymentCount = deploymentCount;
  state.currentBlueprint.isLocked = isLocked;

  if (changed) {
    syncBlueprintFields();
    renderBlueprintWorkspace();
    renderCanvas();
  }
}

// Called on every periodic refresh: the options are only rebuilt when they changed, so an
// open drop-down of the "Deploy a lab" dialog is not closed under the user.
function renderDeploymentSelectors() {
  if (deploymentBlueprintSelect) {
    const selected = deploymentBlueprintSelect.value;
    const changed = setHtmlIfChanged(deploymentBlueprintSelect,
      '<option value="">Select a blueprint</option>' +
      state.blueprints
        .map(
          blueprint =>
            `<option value="${blueprint.id}">${blueprint.course ? `${escapeHtml(String(blueprint.course.courseNumber))} · ` : ''}${escapeHtml(blueprint.name)}</option>`
        )
        .join(''));
    if (changed) deploymentBlueprintSelect.value = selected;
  }

  if (deploymentClassroomSelect) {
    const selected = deploymentClassroomSelect.value;
    const changed = setHtmlIfChanged(deploymentClassroomSelect,
      '<option value="">Select a classroom</option>' +
      state.classrooms
        .map(classroom => `<option value="${classroom.id}">${escapeHtml(classroom.name)}</option>`)
        .join(''));
    if (changed) deploymentClassroomSelect.value = selected;
    updateDeploymentEstimate();
  }
}

function renderBlueprintCourseOptions() {
  if (!blueprintCourseIdInput) return;
  const selected = state.currentBlueprint.courseId || blueprintCourseIdInput.value || '';
  blueprintCourseIdInput.innerHTML =
    '<option value="">Select a module</option>' +
    state.courses
      .map(course => `<option value="${course.id}">#${escapeHtml(String(course.courseNumber))}${course.description ? ` - ${escapeHtml(course.description)}` : ''}</option>`)
      .join('');
  blueprintCourseIdInput.value = selected;
}

function renderRoleBadge(teacher) {
  const roles = Array.isArray(teacher?.roles) ? teacher.roles : [];
  if (roles.includes('admin')) {
    return '<span class="mini-pill role-badge-admin">Admin</span>';
  }
  if (roles.includes('teacher')) {
    return '<span class="mini-pill role-badge-teacher">Teacher</span>';
  }
  return '<span class="mini-pill role-badge-none" title="No recognized Keycloak role as of their last activity">No role</span>';
}

function renderTeachers() {
  if (!teacherList) return;
  if (!state.teachers.length) {
    teacherList.innerHTML = '<p class="placeholder">No synchronized users yet.</p>';
    return;
  }

  teacherList.innerHTML = state.teachers
    .map(teacher => {
      const secondaryLabel = teacher.email && teacher.displayName !== teacher.email ? teacher.email : '';
      return `
        <article class="blueprint-item teacher-card">
          <div class="panel-head">
            <div>
              <strong>${escapeHtml(teacher.displayName || teacher.email || 'Unknown teacher')}</strong>
              <p class="muted">${secondaryLabel ? escapeHtml(secondaryLabel) : ''}</p>
            </div>
            <div class="inline-actions">
              ${renderRoleBadge(teacher)}
              ${renderTeacherBadge(teacher)}
              <span class="mini-pill">Last activity: ${new Date(teacher.updatedAt).toLocaleString()}</span>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

function renderCourses() {
  if (!courseList) return;
  if (!state.courses.length) {
    courseList.innerHTML = '<p class="placeholder">No modules yet. Add a module to organize your blueprints.</p>';
    return;
  }

  courseList.innerHTML = state.courses
    .filter(course => matchesSearch(filterValue('moduleSearch'), course.courseNumber, course.description))
    .map(
      course => {
        const blueprintCount = state.blueprints.filter(b => b.course?.id === course.id).length;
        return `
        <article class="module-card">
          <div class="module-card-header">
            <strong>Module ${escapeHtml(String(course.courseNumber))}</strong>
            <span class="mini-pill">${blueprintCount} blueprint${blueprintCount !== 1 ? 's' : ''}</span>
          </div>
          <p class="module-description" title="${escapeHtmlAttr(course.description || '')}">${escapeHtml(course.description || 'No description')}</p>
          <div class="module-blueprints">${state.blueprints.filter(b => b.course?.id === course.id).map(b => `<a href="#/blueprint/${encodeURIComponent(b.id)}" title="${escapeHtmlAttr(b.name)}">${uiIcon('lab')}<span>${escapeHtml(b.name)}</span>${uiIcon('arrow')}</a>`).join('') || '<p class="muted">No linked blueprints</p>'}</div>
          <div class="module-card-footer">
            <span class="muted" title="${escapeHtmlAttr(new Date(course.updatedAt).toLocaleString())}">${new Date(course.updatedAt).toLocaleDateString()}</span>
            <button class="btn btn-secondary edit-course-button" type="button" data-course-id="${escapeHtmlAttr(course.id)}" aria-label="Edit module ${escapeHtmlAttr(String(course.courseNumber))}">${uiIcon('edit')} Edit</button>
            <button class="icon-btn delete-course-button" type="button" data-course-id="${escapeHtmlAttr(course.id)}" aria-label="Delete module ${escapeHtmlAttr(String(course.courseNumber))}">${uiIcon('delete')}</button>
          </div>
        </article>
      `;
      }
    )
    .join('');

  if (!courseList.children.length) courseList.innerHTML = '<p class="placeholder">No modules match your search.</p>';

  courseList.querySelectorAll('.edit-course-button').forEach(button => button.addEventListener('click', () => {
    const course = state.courses.find(c => c.id === button.dataset.courseId);
    openModuleDialog(course);
  }));
  courseList.querySelectorAll('.delete-course-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      const resource = state.courses.find(item => item.id === button.dataset.courseId);
      if (!await confirmAction('Delete module?', 'Delete ' + (resource?.courseNumber != null ? `module ${resource.courseNumber}` : 'this module') + '? This cannot be undone.', 'Delete')) return;
      button.disabled = true;
      try {
        await fetchJson(`/api/courses/${button.dataset.courseId}`, { method: 'DELETE' });
        await loadCourses();
        showMessage(globalStatus, 'Module deleted.', 'success');
      } catch (error) {
        showMessage(globalStatus, error.message, 'danger');
      } finally {
        button.disabled = false;
      }
    });
  });
}

function getOsGroup(osType) {
  if (osType === 'windows-server') return 'Server';
  if (osType === 'windows11') return 'Windows';
  return 'Linux';
}

function getOsDotClass(osType) {
  if (osType === 'windows-server') return 'dot-server';
  if (osType === 'windows11') return 'dot-win';
  return 'dot-linux';
}

let activePaletteTab = 'vm';

function selectPaletteTab(tab) {
  activePaletteTab = tab;
  document.querySelectorAll('[data-palette-tab]').forEach(button => {
    const selected = button.dataset.paletteTab === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
  renderTemplates();
}

document.querySelectorAll('[data-palette-tab]').forEach(button => {
  button.addEventListener('click', () => selectPaletteTab(button.dataset.paletteTab));
  button.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const tab = event.key === 'Home' ? 'vm' : event.key === 'End' ? 'customization' : activePaletteTab === 'vm' ? 'customization' : 'vm';
    selectPaletteTab(tab);
    document.querySelector(`[data-palette-tab="${tab}"]`).focus();
  });
});

function renderTemplates() {
  renderModelList();

  const paletteTemplates = state.templates;
  const groupsHtml = paletteTemplates.length ? `
    <div class="vm-lib-group">
      <p class="vm-lib-group-label">VMs</p>
      ${paletteTemplates.map(t => `
        <article class="vm-lib-item" draggable="true" data-template-id="${t.id}">
          ${poolBadge(t, { compact: true })}
          <img class="palette-os-icon" src="${escapeHtmlAttr(getOsLogo(t.osType))}" alt="" draggable="false">
          <span class="vm-lib-name">${escapeHtml(t.name)}</span>
          <span class="vm-lib-vmid">${escapeHtml(getOsLabel(t.osType))}</span>
        </article>`).join('')}
    </div>` : '';

  const custHtml = `
    <div class="vm-lib-group">
      <p class="vm-lib-group-label">Customization</p>
      <article class="vm-lib-cust" draggable="true" data-customization-key="ansible-tasks">
        <span class="vm-lib-cust-icon" aria-hidden="true">${uiIcon('terminal')}</span>
        <span class="vm-lib-cust-name">Ansible Tasks</span>
      </article>
      <article class="vm-lib-cust" draggable="true" data-customization-key="file-upload">
        <span class="vm-lib-cust-icon" aria-hidden="true">${uiIcon('upload')}</span>
        <span class="vm-lib-cust-name">Upload File</span>
      </article>
      <article class="vm-lib-cust" draggable="true" data-customization-key="name">
        <span class="vm-lib-cust-icon" aria-hidden="true">${getCustomizationIcon('name')}</span>
        <span class="vm-lib-cust-name">Hostname</span>
      </article>
      <article class="vm-lib-cust" draggable="true" data-customization-key="timezone">
        <span class="vm-lib-cust-icon" aria-hidden="true">${getCustomizationIcon('timezone')}</span>
        <span class="vm-lib-cust-name">Timezone</span>
      </article>
      <article class="vm-lib-cust" draggable="true" data-customization-key="second-disk">
        <span class="vm-lib-cust-icon" aria-hidden="true">${getCustomizationIcon('second-disk')}</span>
        <span class="vm-lib-cust-name">Second Disk</span>
      </article>
    </div>
    <div class="vm-lib-group">
      <p class="vm-lib-group-label">Linux only</p>
      <article class="vm-lib-cust" draggable="true" data-customization-key="docker-install">
        <span class="vm-lib-cust-icon" aria-hidden="true">${getCustomizationIcon('docker-install')}</span>
        <span class="vm-lib-cust-name">Docker CE</span>
      </article>
    </div>
    <div class="vm-lib-group">
      <p class="vm-lib-group-label">Windows only</p>
      <article class="vm-lib-cust" draggable="true" data-customization-key="domain-controller">
        <span class="vm-lib-cust-icon" aria-hidden="true">${getCustomizationIcon('domain-controller')}</span>
        <span class="vm-lib-cust-name">Domain Controller</span>
      </article>
      <article class="vm-lib-cust" draggable="true" data-customization-key="domain-member">
        <span class="vm-lib-cust-icon" aria-hidden="true">${getCustomizationIcon('domain-member')}</span>
        <span class="vm-lib-cust-name">Domain Member</span>
      </article>
    </div>
    <p class="vm-lib-hint">Drag models to the canvas; drag customizations onto a VM.</p>`;

  templatePalette.innerHTML = `
    <div id="paletteVmPanel" role="tabpanel" aria-labelledby="paletteVmTab" class="vm-lib-section" ${activePaletteTab === 'vm' ? '' : 'hidden'}>
      ${groupsHtml || '<p class="vm-lib-group-label">VMs</p><p class="placeholder">No VM templates yet.</p>'}
    </div>
    <div id="paletteCustomizationPanel" role="tabpanel" aria-labelledby="paletteCustomizationTab" class="vm-lib-section" ${activePaletteTab === 'customization' ? '' : 'hidden'}>
      ${custHtml}
    </div>`;

  templatePalette.querySelectorAll('.vm-lib-item').forEach(card => {
    card.addEventListener('dragstart', event => {
      if (isCurrentBlueprintLocked()) {
        event.preventDefault();
        return;
      }
      card.classList.add('dragging');
      activeDragItem = { type: 'template', value: card.dataset.templateId };
      event.dataTransfer.setData('application/x-labfactory-item-type', 'template');
      event.dataTransfer.setData('text/plain', card.dataset.templateId);
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      activeDragItem = null;
    });
  });

  templatePalette.querySelectorAll('.vm-lib-cust').forEach(card => {
    card.addEventListener('dragstart', event => {
      if (isCurrentBlueprintLocked()) {
        event.preventDefault();
        return;
      }
      card.classList.add('dragging');
      activeDragItem = { type: 'customization', value: card.dataset.customizationKey };
      event.dataTransfer.setData('application/x-labfactory-item-type', 'customization');
      event.dataTransfer.setData('application/x-labfactory-customization-key', card.dataset.customizationKey);
      event.dataTransfer.setData('text/plain', card.dataset.customizationKey);
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      activeDragItem = null;
    });
  });
}

function renderModelList() {
  if (!state.templates.length) {
    modelList.innerHTML = '<p class="placeholder">No VM templates yet. Add one for each Proxmox template the labs clone.</p>';
    return;
  }
  const osFilter = filterValue('templateOsFilter');
  // Cards in the Modules page style: header, description, details, footer (date, edit, delete).
  modelList.innerHTML = state.templates
    .filter(template => (!osFilter || template.osType === osFilter) &&
      matchesSearch(filterValue('templateSearch'), template.name, template.description, String(template.proxmoxTemplateVmid)))
    .map(template => {
      const pool = template.windowsPool;
      const isWindows = ['windows11', 'windows-server'].includes(template.osType);
      const poolText = !isWindows ? null : pool?.enabled ? `Enabled · ${pool.ready}/${pool.readyTarget} ready` : 'Disabled';
      return `
        <article class="module-card template-card${template.id === state.editingTemplateId ? ' active' : ''}" data-template-id="${escapeHtmlAttr(template.id)}">
          <div class="module-card-header">
            <span class="template-title">
              <img class="template-os-logo" src="${escapeHtmlAttr(getOsLogo(template.osType))}" alt="" aria-hidden="true">
              <strong title="${escapeHtmlAttr(template.name)}">${escapeHtml(template.name)}</strong>
            </span>
            <span class="mini-pill">${escapeHtml(getOsLabel(template.osType))}</span>
          </div>
          <p class="module-description" title="${escapeHtmlAttr(template.description || '')}">${escapeHtml(template.description || 'No description')}</p>
          <dl class="template-details">
            <div><dt>Proxmox VMID</dt><dd>${escapeHtml(String(template.proxmoxTemplateVmid))}</dd></div>
            <div><dt>Language</dt><dd>${escapeHtml(getLanguageLabel(template.language))}</dd></div>
            <div><dt>Clone</dt><dd>${template.fullClone ? 'Full clone' : 'Linked clone'}</dd></div>
            ${poolText ? `<div><dt>Windows pool</dt><dd class="${pool?.enabled ? 'template-pool-on' : 'muted'}">${escapeHtml(poolText)}</dd></div>` : ''}
          </dl>
          <div class="module-card-footer">
            <span class="muted" title="${escapeHtmlAttr(new Date(template.updatedAt).toLocaleString())}">${new Date(template.updatedAt).toLocaleDateString()}</span>
            <button class="btn btn-secondary edit-model-button" type="button" data-template-id="${escapeHtmlAttr(template.id)}" aria-label="Edit template ${escapeHtmlAttr(template.name)}">${uiIcon('edit')} Edit</button>
            <button class="icon-btn delete-model-button" type="button" data-template-id="${escapeHtmlAttr(template.id)}" aria-label="Delete template ${escapeHtmlAttr(template.name)}">${uiIcon('delete')}</button>
          </div>
        </article>`;
    })
    .join('');

  if (!modelList.children.length) modelList.innerHTML = '<p class="placeholder">No templates match your search.</p>';

  modelList.querySelectorAll('.edit-model-button').forEach(button => button.addEventListener('click', () => {
    const template = state.templates.find(item => item.id === button.dataset.templateId);
    if (template) populateTemplateForm(template);
  }));
  modelList.querySelectorAll('.delete-model-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      const resource = state.templates.find(item => item.id === button.dataset.templateId);
      if (!await confirmAction('Delete VM template?', 'Delete ' + (resource?.name || 'VM template') + '? This cannot be undone.', 'Delete')) return;
      button.disabled = true;
      try {
        await fetchJson(`/api/templates/${button.dataset.templateId}`, { method: 'DELETE' });
        if (state.editingTemplateId === button.dataset.templateId) {
          resetTemplateForm();
        }
        if (state.currentBlueprint.vms.some(vm => vm.templateId === button.dataset.templateId)) {
          state.currentBlueprint.vms = state.currentBlueprint.vms.filter(
            vm => vm.templateId !== button.dataset.templateId
          );
          renderCanvas();
        }
        await loadTemplates();
        showMessage(globalStatus, 'VM template deleted.', 'success');
      } catch (error) {
        showMessage(globalStatus, error.message, 'danger');
      } finally {
        button.disabled = false;
      }
    });
  });

}

function renderClassrooms() {
  if (!classroomList) return;
  if (!state.classrooms.length) {
    setHtmlIfChanged(classroomList, '<p class="placeholder">No classrooms yet. Add the rooms where labs are deployed.</p>');
    renderDeploymentSelectors();
    return;
  }

  // Tiles in the Modules / VM Templates style: header, network summary, details, footer.
  const html = state.classrooms
    .filter(classroom => matchesSearch(filterValue('classroomSearch'), classroom.name, String(classroom.startingVlan),
      classroom.startingSubnet, classroom.networkGateway, classroom.vlans.map(String)))
    .map(classroom => {
      const firstVlan = classroom.vlans[0];
      const lastVlan = classroom.vlans[classroom.vlans.length - 1];
      const firstSubnet = classroom.subnetOctets[0];
      const lastSubnet = classroom.subnetOctets[classroom.subnetOctets.length - 1];
      const summary = `VLAN ${firstVlan === lastVlan ? firstVlan : `${firstVlan}–${lastVlan}`} · ` +
        `${firstSubnet === lastSubnet ? firstSubnet : `${firstSubnet} → ${lastSubnet}`} ${classroom.networkVlanMask}`;
      const activeLabs = state.deployments.filter(d => d.classroom?.id === classroom.id && DEPLOY_ACTIVE_STATUSES.includes(d.status));
      const labsText = activeLabs.length ? activeLabs.map(d => `#${d.deploymentNumber ?? '?'}${d.testMode ? ' (test)' : ''}`).join(', ') : 'None';
      const labsTitle = activeLabs.map(d => `Lab #${d.deploymentNumber ?? '?'} — ${d.blueprint?.name || ''}`).join('\n');
      return `
        <article class="module-card classroom-card${classroom.id === state.editingClassroomId ? ' active' : ''}" data-classroom-id="${escapeHtmlAttr(classroom.id)}">
          <div class="module-card-header">
            <span class="template-title">
              <span class="tile-icon" aria-hidden="true">${uiIcon('monitor')}</span>
              <strong title="${escapeHtmlAttr(classroom.name)}">${escapeHtml(classroom.name)}</strong>
            </span>
            <span class="mini-pill">${classroom.workstationCount} workplace${classroom.workstationCount > 1 ? 's' : ''}</span>
          </div>
          <p class="module-description" title="${escapeHtmlAttr(summary)}">${escapeHtml(summary)}</p>
          <dl class="template-details">
            <div><dt>Starting VLAN</dt><dd>${escapeHtml(String(classroom.startingVlan))}</dd></div>
            <div><dt>Starting subnet</dt><dd>${escapeHtml(`${classroom.startingSubnet}${classroom.networkVlanMask}`)}</dd></div>
            <div><dt>Gateway</dt><dd>${escapeHtml(classroom.networkGateway)}</dd></div>
            <div><dt>Active labs</dt><dd class="${activeLabs.length ? 'template-pool-on' : 'muted'}" title="${escapeHtmlAttr(labsTitle)}">${escapeHtml(labsText)}</dd></div>
          </dl>
          <div class="module-card-footer">
            <span class="muted" title="${escapeHtmlAttr(new Date(classroom.updatedAt).toLocaleString())}">${new Date(classroom.updatedAt).toLocaleDateString()}</span>
            <button class="btn btn-secondary edit-classroom-button" type="button" data-classroom-id="${escapeHtmlAttr(classroom.id)}" aria-label="Edit classroom ${escapeHtmlAttr(classroom.name)}">${uiIcon('edit')} Edit</button>
            <button class="icon-btn delete-classroom-button" type="button" data-classroom-id="${escapeHtmlAttr(classroom.id)}" aria-label="Delete classroom ${escapeHtmlAttr(classroom.name)}">${uiIcon('delete')}</button>
          </div>
        </article>`;
    })
    .join('');

  if (!setHtmlIfChanged(classroomList, html || '<p class="placeholder">No classrooms match your search.</p>')) {
    renderDeploymentSelectors();
    return;
  }

  classroomList.querySelectorAll('.edit-classroom-button').forEach(button => button.addEventListener('click', () => {
    const classroom = state.classrooms.find(item => item.id === button.dataset.classroomId);
    if (classroom) populateClassroomForm(classroom);
  }));
  classroomList.querySelectorAll('.delete-classroom-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      const resource = state.classrooms.find(item => item.id === button.dataset.classroomId);
      if (!await confirmAction('Delete classroom?', 'Delete ' + (resource?.name || 'classroom') + '? This cannot be undone.', 'Delete')) return;
      button.disabled = true;
      try {
        await fetchJson(`/api/classrooms/${button.dataset.classroomId}`, { method: 'DELETE' });
        if (state.editingClassroomId === button.dataset.classroomId) {
          resetClassroomForm();
        }
        await loadClassrooms();
        showMessage(globalStatus, 'Classroom deleted.', 'success');
      } catch (error) {
        showMessage(globalStatus, error.message, 'danger');
      } finally {
        button.disabled = false;
      }
    });
  });


  renderDeploymentSelectors();
}

function getVmFileUploads(config = {}) {
  return Array.isArray(config.fileUploads) ? config.fileUploads : (config.fileUpload ? [config.fileUpload] : []);
}

function setVmFileUploads(vm, files) {
  delete vm.config.fileUpload;
  vm.config.fileUploads = files;
}

function renderBlueprintPillAction({ action, customizationKey = '', fileId = '', label, icon }) {
  if (isCurrentBlueprintLocked()) return '';
  const fileAttr = fileId ? ` data-file-id="${escapeHtmlAttr(fileId)}"` : "";
  const customizationAttr = customizationKey ? ` data-customization-key="${escapeHtmlAttr(customizationKey)}"` : '';
  return `<button class="pill-action-button" type="button" data-action="${escapeHtmlAttr(action)}"${customizationAttr}${fileAttr} aria-label="${escapeHtmlAttr(label)}" title="${escapeHtmlAttr(label)}">${uiIcon(action.startsWith('edit') ? 'edit' : 'close')}</button>`;
}

function renderCanvas() {
  const locked = isCurrentBlueprintLocked();
  vmCount.textContent = `${state.currentBlueprint.vms.length} VM`;

  if (!state.currentBlueprint.vms.length) {
    canvasVmList.innerHTML = locked
      ? '<p class="placeholder">Blueprint locked.</p>'
      : '<p class="placeholder">The lab is empty. Drag a template into the workspace.</p>';
    return;
  }

  canvasVmList.innerHTML = state.currentBlueprint.vms
    .map(vm => {
      const template = state.templates.find(item => item.id === vm.templateId);
      const vmPills = [];
      for (const [index, block] of (vm.config?.ansibleTasks || []).entries()) {
        vmPills.push(`<span class="mini-pill vm-customization-pill"><span>Ansible ${index + 1}: ${escapeHtml(block.name)}${block.enabled === false ? ' (disabled)' : ''}</span>${locked ? `<button class="pill-action-button" type="button" data-action="view-ansible-tasks" data-file-id="${escapeHtmlAttr(block.id)}" aria-label="View Ansible tasks" title="View Ansible tasks (read only)">${uiIcon('eye')}</button>` : ''}${renderBlueprintPillAction({ action: 'edit-ansible-tasks', fileId: block.id, label: 'Edit Ansible tasks', icon: 'Edit' })}${renderBlueprintPillAction({ action: 'remove-customization', customizationKey: 'ansible-tasks', fileId: block.id, label: 'Remove Ansible tasks', icon: '×' })}</span>`);
      }
      for (const file of getVmFileUploads(vm.config)) {
        vmPills.push(`<span class="mini-pill vm-customization-pill"><span>File: ${escapeHtml(file.name)} &rarr; ${escapeHtml(file.directory)}</span>${renderBlueprintPillAction({ action: "edit-file-upload", fileId: file.id, label: "Edit uploaded file", icon: "Edit" })}${renderBlueprintPillAction({ action: "remove-customization", customizationKey: "file-upload", fileId: file.id, label: "Remove uploaded file", icon: "x" })}</span>`);
      }
      vmPills.push(`
        <span class="mini-pill vm-ip-pill">
          <span>IP: x.x.x.${escapeHtml(String(vm.ipLastOctet ?? '?'))}</span>
          ${renderBlueprintPillAction({ action: 'edit-ip', label: 'Edit IP last octet', icon: '✎' })}
        </span>
      `);
      if (vm.config?.customNameEnabled && String(vm.name || '').trim()) {
        vmPills.push(`
          <span class="mini-pill vm-customization-pill">
            <span>Hostname: ${escapeHtml(vm.name.trim())}</span>
            ${renderBlueprintPillAction({ action: 'edit-customization', customizationKey: 'name', label: 'Edit Hostname', icon: '✎' })}
            ${renderBlueprintPillAction({ action: 'remove-customization', customizationKey: 'name', label: 'Remove Hostname customization', icon: '×' })}
          </span>
        `);
      }
      if (vm.config?.secondDiskSizeGb) {
        const diskLabel = `Disk: ${vm.config.secondDiskSizeGb} GB${vm.config.secondDiskConfigure === false ? ' (raw)' : ''}`;
        vmPills.push(`
          <span class="mini-pill vm-customization-pill">
            <span>${escapeHtml(diskLabel)}</span>
            ${renderBlueprintPillAction({ action: 'edit-customization', customizationKey: 'second-disk', label: 'Edit Second Disk', icon: '✎' })}
            ${renderBlueprintPillAction({ action: 'remove-customization', customizationKey: 'second-disk', label: 'Remove Second Disk customization', icon: '×' })}
          </span>
        `);
      }
      if (String(vm.config?.timezone || '').trim()) {
        vmPills.push(`
          <span class="mini-pill vm-customization-pill">
            <span>Timezone: ${escapeHtml(String(vm.config.timezone).trim())}</span>
            ${renderBlueprintPillAction({ action: 'edit-customization', customizationKey: 'timezone', label: 'Edit Timezone', icon: '✎' })}
            ${renderBlueprintPillAction({ action: 'remove-customization', customizationKey: 'timezone', label: 'Remove Timezone customization', icon: '×' })}
          </span>
        `);
      }
      if (vm.config?.domainRole === 'controller' && vm.config?.domainName) {
        vmPills.push(`
          <span class="mini-pill vm-customization-pill vm-domain-pill">
            <span>DC: ${escapeHtml(vm.config.domainName)}</span>
            ${renderBlueprintPillAction({ action: 'edit-customization', customizationKey: 'domain-controller', label: 'Edit Domain Controller', icon: '✎' })}
            ${renderBlueprintPillAction({ action: 'remove-customization', customizationKey: 'domain-controller', label: 'Remove Domain Controller', icon: '×' })}
          </span>
        `);
      }
      if (vm.config?.domainRole === 'member' && vm.config?.domainName) {
        vmPills.push(`
          <span class="mini-pill vm-customization-pill vm-domain-pill">
            <span>Member: ${escapeHtml(vm.config.domainName)}</span>
            ${renderBlueprintPillAction({ action: 'edit-customization', customizationKey: 'domain-member', label: 'Edit Domain Member', icon: '✎' })}
            ${renderBlueprintPillAction({ action: 'remove-customization', customizationKey: 'domain-member', label: 'Remove Domain Member', icon: '×' })}
          </span>
        `);
      }
      if (vm.config?.dockerInstall) {
        vmPills.push(`
          <span class="mini-pill vm-customization-pill">
            <span>Docker CE</span>
            ${renderBlueprintPillAction({ action: 'remove-customization', customizationKey: 'docker-install', label: 'Remove Docker CE', icon: '×' })}
          </span>
        `);
      }
      return `
        <article class="vm-card" data-vm-id="${vm.id}">
          <div class="vm-top">
            <div style="display:flex; gap:12px; align-items:center;">
              <div class="vm-badge-wrap">
                <div class="vm-badge template-badge-image">
                  <img src="${escapeHtmlAttr(getOsLogo(template?.osType))}" alt="" aria-hidden="true">
                </div>
                ${poolBadge(template, { compact: true })}
              </div>
              <div>
                <strong>${escapeHtml(template?.name || 'Unknown template')}</strong>
              </div>
            </div>
          </div>
          <div class="vm-controls">
            <div class="vm-pills">${vmPills.join('')}</div>
            <div class="vm-actions">
              ${locked ? '' : `<button class="icon-btn" type="button" data-action="remove" aria-label="Remove VM">${uiIcon('delete')}</button>`}
            </div>
          </div>
        </article>
      `;
    })
    .join('');

  if (locked) {
    canvasVmList.querySelectorAll('[data-action="view-ansible-tasks"]').forEach(button => {
      const vmId = button.closest('.vm-card')?.dataset.vmId;
      button.addEventListener('click', () => promptAnsibleTasks(vmId, button.dataset.fileId));
    });
    return;
  }

  canvasVmList.querySelectorAll('.vm-card').forEach(card => {
    const vmId = card.dataset.vmId;
    card.addEventListener('dragover', event => {
      if (getDragItemType(event.dataTransfer) !== 'customization') {
        return;
      }
      event.preventDefault();
      card.classList.add('dragover');
    });
    card.addEventListener('dragleave', () => {
      card.classList.remove('dragover');
    });
    card.addEventListener('drop', async event => {
      const itemType = getDragItemType(event.dataTransfer);
      if (itemType !== 'customization') {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      card.classList.remove('dragover');
      const customizationKey =
        activeDragItem?.type === 'customization'
          ? activeDragItem.value
          : event.dataTransfer.getData('application/x-labfactory-customization-key');
      if (customizationKey === 'file-upload') await promptFileUpload(vmId);
      if (customizationKey === 'ansible-tasks') promptAnsibleTasks(vmId);
      if (customizationKey === 'name') {
        await promptVmName(vmId);
      }
      if (customizationKey === 'timezone') {
        await promptVmTimezone(vmId);
      }
      if (customizationKey === 'second-disk') {
        await promptSecondDiskSize(vmId);
      }
      if (customizationKey === 'docker-install') {
        const vm = state.currentBlueprint.vms.find(item => item.id === vmId);
        const template = state.templates.find(t => t.id === vm?.templateId);
        const isLinux = !['windows11', 'windows-server'].includes(String(template?.osType || ''));
        if (!isLinux) {
          showMessage(globalStatus, 'Docker CE is only available for Linux VMs.', 'danger', 3000);
          return;
        }
        updateVm(vmId, nextVm => {
          nextVm.config.dockerInstall = true;
        });
        renderCanvas();
      }
      if (customizationKey === 'domain-controller' || customizationKey === 'domain-member') {
        const vm = state.currentBlueprint.vms.find(item => item.id === vmId);
        const template = state.templates.find(t => t.id === vm?.templateId);
        const isWindows = ['windows11', 'windows-server'].includes(String(template?.osType || ''));
        if (!isWindows) {
          showMessage(globalStatus, 'Domain customizations are only available for Windows VMs.', 'danger', 3000);
          return;
        }
        if (customizationKey === 'domain-controller') {
          await promptDomainController(vmId);
        } else {
          await promptDomainMember(vmId);
        }
      }
    });
    card.querySelectorAll('[data-action="edit-customization"]').forEach(button => {
      button.addEventListener('click', event => {
        event.stopPropagation();
        const edit = {
          name: promptVmName, timezone: promptVmTimezone, 'second-disk': promptSecondDiskSize,
          'domain-controller': promptDomainController, 'domain-member': promptDomainMember
        }[button.dataset.customizationKey];
        if (edit) void edit(vmId);
      });
    });
    card.querySelectorAll('[data-action="edit-ansible-tasks"]').forEach(button => {
      button.addEventListener('click', () => promptAnsibleTasks(vmId, button.dataset.fileId));
    });
    card.querySelectorAll('[data-action="edit-file-upload"]').forEach(button => {
      button.addEventListener('click', () => promptFileUpload(vmId, button.dataset.fileId));
    });
    card.querySelectorAll('[data-action="remove-customization"]').forEach(button => {
      button.addEventListener('click', event => {
        event.stopPropagation();
        if (button.dataset.customizationKey === 'ansible-tasks') {
          updateVm(vmId, vm => { vm.config.ansibleTasks = (vm.config.ansibleTasks || []).filter(block => block.id !== button.dataset.fileId); });
          renderCanvas();
        }
        if (button.dataset.customizationKey === 'file-upload') {
          updateVm(vmId, vm => setVmFileUploads(vm, getVmFileUploads(vm.config).filter(file => file.id !== button.dataset.fileId)));
          renderCanvas();
        }
        if (button.dataset.customizationKey === 'name') {
          updateVm(vmId, vm => {
            vm.config.customNameEnabled = false;
            vm.name = '';
          });
          renderCanvas();
        }
        if (button.dataset.customizationKey === 'second-disk') {
          updateVm(vmId, vm => {
            delete vm.config.secondDiskSizeGb;
            delete vm.config.secondDiskConfigure;
          });
          renderCanvas();
        }
        if (button.dataset.customizationKey === 'timezone') {
          updateVm(vmId, vm => {
            delete vm.config.timezone;
          });
          renderCanvas();
        }
        if (button.dataset.customizationKey === 'docker-install') {
          updateVm(vmId, vm => {
            delete vm.config.dockerInstall;
          });
          renderCanvas();
        }
        if (button.dataset.customizationKey === 'domain-controller' || button.dataset.customizationKey === 'domain-member') {
          updateVm(vmId, vm => {
            delete vm.config.domainRole;
            delete vm.config.domainName;
          });
          renderCanvas();
        }
      });
    });
    card.querySelector('[data-action="edit-ip"]')?.addEventListener('click', async event => {
      event.stopPropagation();
      const vm = state.currentBlueprint.vms.find(item => item.id === vmId);
      if (!vm) return;
      const ipLastOctet = await promptVmIpLastOctet({
        initialValue: vm.ipLastOctet,
        title: 'Edit IP last octet',
        submitLabel: 'Apply'
      });
      if (ipLastOctet == null) return;
      updateVm(vmId, nextVm => {
        nextVm.ipLastOctet = ipLastOctet;
      });
      renderCanvas();
    });
    card.querySelector('[data-action="remove"]')?.addEventListener('click', () => {
      state.currentBlueprint.vms = state.currentBlueprint.vms.filter(vm => vm.id !== vmId);
      renderCanvas();
    });
  });
}

function renderLifecycleSteps(status) {
  const s = String(status || 'idle');

  // Labels come from labStatusLabel(): the same wording as the status pill and the filters.
  const opMap = {
    idle:        { cls: 'op-idle',    icon: '↺' },
    queued:      { cls: 'op-busy',    icon: '↻' },
    waiting_for_pool: { cls: 'op-busy', icon: '↻' },
    deploying:   { cls: 'op-busy',    icon: '↻' },
    customizing: { cls: 'op-busy',    icon: '↻' },
    deployed:    { cls: 'op-running', icon: '▶' },
    starting:    { cls: 'op-busy',    icon: '↻' },
    running:     { cls: 'op-running', icon: '▶' },
    mixed:       { cls: 'op-warning', icon: '▶' },
    stopping:    { cls: 'op-busy',    icon: '↻' },
    stopped:     { cls: 'op-stopped', icon: '■' },
    destroying:  { cls: 'op-busy',    icon: '↻' },
    destroyed:   { cls: 'op-idle',    icon: '✕' },
    failed:      { cls: 'op-warning', icon: '!' },
  };
  const op = { label: labStatusLabel(s), ...(opMap[s] || { cls: 'op-idle', icon: '?' }) };

  const prepareState = ['queued', 'waiting_for_pool', 'deploying', 'customizing'].includes(s) ? 'active'
    : ['deployed', 'running', 'mixed', 'starting', 'stopping', 'stopped', 'destroying', 'destroyed'].includes(s) ? 'done'
    : '';

  const activeState = ['deployed', 'running', 'mixed', 'starting', 'stopping', 'stopped'].includes(s) ? 'active'
    : ['destroying', 'destroyed'].includes(s) ? 'done'
    : '';

  const destroyState = s === 'destroying' ? 'active' : s === 'destroyed' ? 'done' : '';

  const phases = [
    {
      state: prepareState,
      icon: prepareState === 'done' ? '✓' : '↑',
      label: 'Deploy',
      sub: 'Clone + init',
      circleClass: '',
    },
    {
      state: activeState,
      icon: activeState === 'done' ? '✓' : activeState === 'active' ? op.icon : '↺',
      label: 'Active',
      sub: activeState === 'active' ? op.label : 'Start / Stop',
      circleClass: activeState === 'active' ? op.cls : '',
    },
    {
      state: destroyState,
      icon: destroyState === 'done' ? '✓' : '✕',
      label: 'Delete',
      sub: 'Delete VMs',
      circleClass: '',
    },
  ];

  return `<div class="lc-steps">${phases.map(p => `
    <div class="lc-step ${p.state}">
      <div class="lc-circle ${p.circleClass}">${uiIcon(({'✓': 'check', '↑': 'upload', '↺': 'refresh', '↻': 'refresh', '▶': 'start', '■': 'stop', '✕': 'delete', '!': 'warning'})[p.icon] || 'warning')}</div>
      <div class="lc-label">${p.label}</div>
      <div class="lc-sub">${p.sub}</div>
    </div>`).join('')}</div>`;
}

// " · Running for 3 h" / " · Last used 2 days ago", in orange with a warning icon when the
// running lab is probably forgotten (rules: ux.js labUsageInfo()).
function renderLabUsage(deployment) {
  const usage = labUsageInfo(deployment, state.labUsageSettings);
  if (!usage) return '';
  return ` · <span class="lab-usage${usage.forgotten ? ' lab-usage-forgotten' : ''}" title="${escapeHtmlAttr(usage.title)}">${usage.forgotten ? `${uiIcon('warning')} ` : ''}${escapeHtml(usage.text)}</span>`;
}

function isLabProbablyForgotten(deployment) {
  return Boolean(labUsageInfo(deployment, state.labUsageSettings)?.forgotten);
}

async function loadLabUsageSettings() {
  try {
    const settings = await fetchJson('/api/settings/lab-usage');
    if (Number.isInteger(settings?.forgottenAfterDays)) state.labUsageSettings = settings;
  } catch {
    // Default threshold (1 day) until the next page load.
  }
  const input = document.getElementById('labUsageForgottenDays');
  if (input && document.activeElement !== input) input.value = state.labUsageSettings.forgottenAfterDays;
  const meta = document.getElementById('labUsageMeta');
  if (meta) {
    const { updatedAt, updatedBy } = state.labUsageSettings;
    meta.textContent = updatedAt ? `Last change ${new Date(updatedAt).toLocaleString()}${updatedBy ? ` by ${updatedBy}` : ''}` : '';
  }
}

function syncLabVisibilityToggle() {
  if (showOnlyMyLabsToggle) {
    showOnlyMyLabsToggle.checked = state.showOnlyMyLabs;
  }
  if (showOnlyMyLabsLabel) {
    showOnlyMyLabsLabel.textContent = 'Only my labs';
  }
}

function getVisibleLifecycleDeployments() {
  return state.deployments.filter(d => (!state.showOnlyMyLabs || isDeploymentOwnedByCurrentUser(d)) &&
    matchesSearch(filterValue('labSearch'), d.blueprint.name, d.blueprint.course?.courseNumber, d.classroom.name, d.teacherEmail, d.deploymentNumber) &&
    (!filterValue('labStatusFilter') || (filterValue('labStatusFilter') === 'forgotten' ? isLabProbablyForgotten(d) : labStatusInFilterGroup(d.status, filterValue('labStatusFilter')))) &&
    (!filterValue('labClassroomFilter') || d.classroom.id === filterValue('labClassroomFilter')));
}

function renderLifecycleLabs() {
  if (!lifecycleList) return;
  syncLabVisibilityToggle();

  if (!state.deployments.length) {
    setHtmlIfChanged(lifecycleList, '<p class="placeholder">No labs yet. Create a lab from a blueprint and a classroom.</p>');
    return;
  }

  const visibleDeployments = getVisibleLifecycleDeployments();
  if (!visibleDeployments.length) {
    setHtmlIfChanged(lifecycleList, '<p class="placeholder">No labs match the current filter.</p>');
    return;
  }

  const html = visibleDeployments
    .map(deployment => {
      const actions = resolveLifecycleActions(deployment.status, deployment.hasExistingVms);
      const canManage = canManageDeployment(deployment);
      const foreign = isForeignDeployment(deployment);
      const visibleActions = actions.busy
        ? []
        : actions.items.filter(item => canManage || !['deploy', 'destroy'].includes(item.action));
      const readyCount = Number(deployment.readyCount ?? deployment.customizedCount ?? 0);
      const totalVmCount = Number(deployment.totalVmCount ?? 0);
      const customizationResults = deployment.customizationResults || [];
      const customizationSummary = customizationResults.length
        ? `${customizationResults.filter(vm => vm.status === 'succeeded').length} customized, ${customizationResults.filter(vm => vm.status === 'failed').length} failed, ${customizationResults.filter(vm => !['succeeded', 'failed'].includes(vm.status)).length} pending`
        : '';

      const actionButtons = actions.busy
        ? `<span class="loading-spinner" aria-hidden="true"></span>`
        : visibleActions
            .map(a => `<button class="btn lifecycle-action ${a.action === 'destroy' ? 'btn-danger' : ''}" type="button" data-action="${a.action}" data-deployment-id="${deployment.id}">${uiIcon(({deploy: 'start', start: 'start', stop: 'stop', destroy: 'delete'})[a.action])} ${a.label}</button>`)
            .join('');

      const s = deployment.status || 'idle';
      const statusPillClass = actions.busy ? 'status-pill-busy'
        : ['running', 'deployed'].includes(s) ? 'status-pill-running'
        : s === 'mixed' ? 'status-pill-mixed'
        : s === 'stopped' ? 'status-pill-stopped'
        : ['destroyed', 'idle'].includes(s) ? 'status-pill-destroyed'
        : '';

      return `
        <article class="panel deployment-card${foreign ? ' deployment-card-foreign' : ''}" data-deployment-id="${deployment.id}">
          <div class="panel-head deploy-head">
            <div>
              <p class="deploy-title">
                ${deployment.blueprint.course ? `${escapeHtml(String(deployment.blueprint.course.courseNumber))} · ` : ''}${escapeHtml(deployment.blueprint.name)}
                <span style="color:var(--muted);font-weight:400;">@</span>
                ${escapeHtml(deployment.classroom.name)}
                <span class="deploy-number">Lab #${escapeHtml(String(deployment.deploymentNumber))}</span>
                ${deployment.testMode ? '<span class="mini-pill test-pill">test</span>' : ''}
              </p>
              <p class="deploy-meta">${totalVmCount} VM${totalVmCount !== 1 ? 's' : ''}${actions.busy ? '' : ` · ${readyCount} ready`}${renderLabUsage(deployment)}</p>
              ${customizationSummary ? `<p class="deploy-meta">${escapeHtml(customizationSummary)}</p>` : ''}
            </div>
            <div class="inline-actions">
              ${renderTeacherBadge(deployment.teacher || { email: deployment.teacherEmail })}
              ${state.isAdmin ? `<button class="btn btn-ghost change-owner-button" type="button" data-deployment-id="${deployment.id}" ${actions.busy ? 'disabled' : ''}>Change owner</button>` : ''}
              <span class="pill ${statusPillClass}">${escapeHtml(deploymentStatusLabel(deployment, totalVmCount))}</span>
              ${['deployed', 'running', 'stopped', 'mixed', 'failed'].includes(s) ? `<button class="btn btn-ghost refresh-deployment-button" type="button" data-deployment-id="${deployment.id}" aria-label="Refresh lab state" title="Refresh lab state"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17"/></svg></button>` : ''}
              <button class="btn btn-ghost view-details-btn" type="button" data-deployment-id="${deployment.id}">Details ${uiIcon('arrow')}</button>
            </div>
          </div>
          ${renderLifecycleSteps(deployment.status)}
          ${actions.busy ? `<p class="deployment-progress" role="status">${escapeHtml(deploymentProgressText(deployment, totalVmCount, readyCount))}</p>` : ''}
          <div class="lc-actions">
            ${actionButtons}
            ${deployment.canResumeCustomization ? `<button class="btn lifecycle-action" type="button" data-action="resume-customization" data-deployment-id="${deployment.id}">Resume incomplete customizations</button>` : ''}
          </div>
        </article>`;
    })
    .join('');

  if (!setHtmlIfChanged(lifecycleList, html)) return;
  bindLifecycleActions(lifecycleList);

  lifecycleList.querySelectorAll('.change-owner-button').forEach(button => {
    button.addEventListener('click', event => {
      event.stopPropagation();
      void changeDeploymentOwner(button.dataset.deploymentId);
    });
  });

  lifecycleList.querySelectorAll('.refresh-deployment-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      const icon = button.innerHTML;
      button.innerHTML = '<span class="loading-spinner" aria-hidden="true"></span>';
      try {
        await fetchJson('/api/lifecycle/deployments/refresh-state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deploymentId: button.dataset.deploymentId })
        });
        await refreshLifecycleLabs();
        showMessage(globalStatus, 'Lab state refreshed.', 'success');
      } catch (error) {
        showMessage(globalStatus, error.message, 'danger');
      } finally {
        button.disabled = false;
        button.removeAttribute('aria-busy');
        button.innerHTML = icon;
      }
    });
  });

  lifecycleList.querySelectorAll('.view-details-btn').forEach(btn => {
    btn.addEventListener('click', async event => {
      event.stopPropagation();
      await openDeploymentDetails(btn.dataset.deploymentId);
    });
  });
}

async function changeDeploymentOwner(deploymentId) {
  if (!state.isAdmin || document.querySelector('.change-owner-dialog')) return;
  const deployment = state.deployments.find(item => item.id === deploymentId);
  if (!deployment) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'modal-dialog change-owner-dialog';
  dialog.setAttribute('aria-labelledby', 'changeOwnerTitle');
  dialog.innerHTML = `<form class="modal-card">
    <h2 id="changeOwnerTitle">Change lab owner</h2>
    <p>Lab #${escapeHtml(String(deployment.deploymentNumber))} — ${escapeHtml(deployment.blueprint.name)}</p>
    <label for="labOwnerSelect">New owner</label>
    <select id="labOwnerSelect" required disabled><option value="">Loading users...</option></select>
    <p class="owner-error" role="alert" hidden></p>
    <div class="inline-actions"><button type="button" class="btn btn-secondary owner-cancel">Cancel</button>
    <button type="submit" class="btn btn-primary" disabled>Save</button></div>
  </form>`;
  const select = dialog.querySelector('select');
  const save = dialog.querySelector('[type="submit"]');
  const errorEl = dialog.querySelector('.owner-error');
  const showError = error => { errorEl.textContent = error.message; errorEl.hidden = false; };
  dialog.querySelector('.owner-cancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled || !select.value) return;
    save.disabled = true;
    select.disabled = true;
    errorEl.hidden = true;
    try {
      await fetchJson(`/api/lifecycle/deployments/${encodeURIComponent(deploymentId)}/owner`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teacherEmail: select.value })
      });
      dialog.close();
      await refreshLifecycleLabs();
      showMessage(globalStatus, 'Lab owner updated.', 'success');
    } catch (error) {
      if (dialog.isConnected) showError(error);
      else showMessage(globalStatus, error.message, 'danger');
    } finally { save.disabled = false; select.disabled = false; }
  });
  document.body.append(dialog);
  dialog.showModal();
  try {
    const teachers = await fetchJson('/api/teachers');
    select.innerHTML = '<option value="">Select a user</option>' + teachers.map(teacher =>
      `<option value="${escapeHtmlAttr(teacher.email)}">${escapeHtml(teacher.displayName || teacher.email)} (${escapeHtml(teacher.email)})</option>`
    ).join('');
    select.value = deployment.teacherEmail || '';
    select.disabled = false;
    save.disabled = !teachers.length;
    if (dialog.open) select.focus();
  } catch (error) { showError(error); }
}

// Same wording whether the lab is deployed from the dialog or from its card.
function labActionQueuedMessage(action, jobId) {
  const subject = {
    deploy: 'Lab deployment', start: 'Lab start', stop: 'Lab stop',
    destroy: 'Deletion of the lab VMs', 'resume-customization': 'Customization resume'
  }[action] || 'Lab operation';
  return `${subject} queued${jobId ? ` (job ${jobId})` : ''}.`;
}

function bindLifecycleActions(container) {
  container.querySelectorAll('.lifecycle-action').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      const action = button.dataset.action;
      const target = state.deployments.find(d => d.id === button.dataset.deploymentId);
      if (['destroy', 'stop', 'deploy', 'cancel-pool-wait'].includes(action) && !await confirmLabAction(target, action)) return;
      if (action === 'deploy' || action === 'start') {
        const thisDeployment = state.deployments.find(d => d.id === button.dataset.deploymentId);
        const conflicting = state.deployments.find(
          d => d.id !== button.dataset.deploymentId &&
               d.classroom?.id === thisDeployment?.classroom?.id &&
               DEPLOY_ACTIVE_STATUSES.includes(d.status)
        );
        if (conflicting) {
          const confirmed = await promptDeploymentConflict(conflicting);
          if (!confirmed) return;
        }
      }
      button.disabled = true;
      try {
        const result = await fetchJson(
          `/api/lifecycle/deployments/${button.dataset.deploymentId}/${action}`,
          { method: 'POST' }
        );
        await refreshLifecycleLabs();
        if (state.isAdmin) {
          await refreshQueues();
        }
        showMessage(globalStatus, action === 'cancel-pool-wait'
          ? 'Deployment cancelled: the lab no longer waits for the Windows pool.'
          : labActionQueuedMessage(action, result?.jobId), 'success');
      } catch (error) {
        showMessage(globalStatus, error.message, 'danger');
      } finally {
        button.disabled = false;
      }
    });
  });
}

function renderDashboardPowerActions(deployment) {
  const actions = resolveLifecycleActions(deployment.status, deployment.hasExistingVms);
  if (actions.busy) return '<span class="loading-spinner" role="status" aria-label="Lab operation in progress"></span>';
  return actions.items.filter(item => ['start', 'stop'].includes(item.action)).map(item =>
    `<button class="btn btn-ghost lifecycle-action" type="button" data-action="${item.action}" data-deployment-id="${escapeHtmlAttr(deployment.id)}" aria-label="${item.label} #${escapeHtmlAttr(String(deployment.deploymentNumber))}" title="${item.label}">${uiIcon(item.action)}</button>`
  ).join('');
}

function renderDashboard() {
  const dashboardDeployments = state.deployments;
  const elById = id => document.getElementById(id);

  // Classrooms overview
  const classroomsGrid = elById('dashClassroomsGrid');
  let changed = false;
  if (classroomsGrid) {
    if (!state.classrooms.length) {
      changed = setHtmlIfChanged(classroomsGrid, '<p class="placeholder">No classrooms yet.</p>');
    } else {
      changed = setHtmlIfChanged(classroomsGrid, state.classrooms.map(classroom => {
        const labs = dashboardDeployments.filter(d => d.classroom.id === classroom.id);
        const labsHtml = labs.length
          ? labs.map(d => {
              const previewVms = state.blueprints.find(blueprint => blueprint.id === d.blueprint.id)?.previewVms || [];
              const osTypes = [...new Set(previewVms.map(vm => vm.osType).filter(Boolean))];
              const labIcon = osTypes.length === 1
                ? `<img src="${escapeHtmlAttr(getOsLogo(osTypes[0]))}" alt="${escapeHtmlAttr(getOsLabel(osTypes[0]))}" loading="lazy">`
                : uiIcon('lab');
              const badgeClass =
                d.status === 'mixed' ? 'dash-badge-preparing' : ['running', 'deployed'].includes(d.status) ? 'dash-badge-running' :
                ['queued', 'waiting_for_pool', 'deploying', 'customizing', 'starting'].includes(d.status) ? 'dash-badge-preparing' :
                d.status === 'stopped' ? 'dash-badge-stopped' :
                d.status === 'failed' ? 'dash-badge-failed' : 'dash-badge-destroyed';
              // Same wording as the status pill of the Labs page.
              const badgeText = escapeHtml(deploymentStatusLabel(d));
              return `
                <div class="dash-classroom-lab">
                  <span class="dash-classroom-lab-icon">${labIcon}</span>
                  <div class="dash-row-info">
                    <a class="dash-row-name" href="#/lifecycle/${encodeURIComponent(d.id)}">${d.blueprint.course ? `${escapeHtml(String(d.blueprint.course.courseNumber))} · ` : ''}${escapeHtml(d.blueprint.name)}</a>
                    <p class="dash-row-meta">Lab #${d.deploymentNumber} ${d.testMode ? '<span class="mini-pill test-pill">test</span>' : ''} · ${d.totalVmCount} VM${d.totalVmCount !== 1 ? 's' : ''}${isLabProbablyForgotten(d) ? renderLabUsage(d) : ''}</p>
                  </div>
                  <div class="dash-classroom-owner">${renderTeacherBadge(d.teacher || { email: d.teacherEmail })}</div>
                  <div class="dash-classroom-status"><span class="dash-badge ${badgeClass}">${badgeText}</span></div>
                  <div class="dash-lab-power">${renderDashboardPowerActions(d)}</div>
                  <a class="btn btn-ghost dash-classroom-details" href="#/lifecycle/${encodeURIComponent(d.id)}" aria-label="View lab #${escapeHtmlAttr(String(d.deploymentNumber))}" title="View lab details">${uiIcon('eye')}</a>
                </div>`;
            }).join('')
          : `<div class="dash-classroom-empty"><span class="dash-classroom-empty-icon">${uiIcon('lab')}</span><div><strong>No labs deployed</strong><p>Deploy a lab to this classroom.</p></div></div>`;

        return `
          <div class="dash-classroom-card">
            <div class="dash-classroom-header">
              <strong>${escapeHtml(classroom.name)}</strong>
              <span class="dash-classroom-seats">${classroom.workstationCount} workplace${classroom.workstationCount !== 1 ? 's' : ''} ${uiIcon('monitor')}</span>
              <button class="btn btn-primary dash-classroom-deploy" type="button" data-classroom-id="${escapeHtmlAttr(classroom.id)}">${uiIcon('start')} Deploy a lab</button>
            </div>
            <div class="dash-classroom-labs">${labsHtml}</div>
          </div>`;
      }).join(''));
    }
  }
  if (changed) {
    bindLifecycleActions(classroomsGrid);
    classroomsGrid.querySelectorAll('.dash-classroom-deploy').forEach(button => {
      button.addEventListener('click', async () => {
        openDeployLabDialog({ classroomId: button.dataset.classroomId });
      });
    });
  }
}

function isDeploymentBusy(status) {
  return ['queued', 'waiting_for_pool', 'deploying', 'customizing', 'starting', 'stopping', 'destroying'].includes(status);
}

function getDeploymentWorkstationNumber(vm) {
  const rawValue = String(vm?.workstationNumber ?? vm?.id ?? '').trim();
  const match = rawValue.match(/^(\d+)/);
  return match?.[1] ?? 'n/a';
}

const deploymentVmSelections = new Map();
const vmBulkActions = {
  'reset-ip': 'Reset IP',
  'reset-password': 'Reset password',
  'pause-updates': 'Pause updates',
  'snapshot-create': 'Create snapshot',
  'snapshot-restore': 'Restore snapshot',
  'snapshot-delete': 'Delete snapshot'
};

function renderVmActionIcon(action) {
  const shapes = {
    'snapshot-create': '<rect x="3" y="5" width="14" height="14" rx="2"/><path d="M17 12h6M20 9v6M7 10h6M7 14h3"/>',
    'snapshot-restore': '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v5l3 2"/>',
    'snapshot-delete': '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
    'reset-ip': '<circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15 15 0 0 1 0 20a15 15 0 0 1 0-20z"/>',
    'reset-password': '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    'pause-updates': '<circle cx="12" cy="12" r="10"/><path d="M9 8v8M15 8v8"/>'
  };
  return `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[action] || ''}</svg>`;
}

function getDeploymentVmSelection(deploymentId) {
  if (!deploymentVmSelections.has(deploymentId)) {
    deploymentVmSelections.set(deploymentId, { selected: new Set(), payload: null, running: false, results: [], action: null });
  }
  return deploymentVmSelections.get(deploymentId);
}

function getVmActionUnavailableReason(vm, deployment, action) {
  if (getDeploymentVmSelection(deployment.id).snapshotOperations?.get(String(vm.vmid))?.running) return 'Snapshot operation in progress';
  if (action.startsWith('snapshot-')) {
    if (!deployment.canManageSnapshots || !['running', 'mixed', 'deployed', 'stopped'].includes(deployment.status)) return 'Snapshot actions unavailable';
    if (!vm.snapshot || vm.snapshot.error) return 'Snapshot status unavailable';
    if (vm.snapshot.locked) return 'VM is busy';
    if (action === 'snapshot-create' && vm.snapshot.exists) return 'Delete the existing snapshot first';
    if (action !== 'snapshot-create' && !vm.snapshot.exists) return 'No snapshot';
    return '';
  }
  if (!['running', 'mixed', 'deployed'].includes(deployment.status)) return 'Lab is not ready';
  if (vm.proxmoxStatus !== 'running') return 'VM is not running';
  if (action === 'pause-updates' && !['windows11', 'windows-server'].includes(vm.osType)) return 'Windows only';
  if (action === 'reset-ip' && (!vm.ipAddress || ['dhcp', 'n/a'].includes(vm.ipAddress))) return 'No static IP configured';
  return '';
}

function renderVmBulkResults(selection) {
  if (!selection.results.length) return '';
  const completed = selection.results.filter(result => ['success', 'error', 'skipped'].includes(result.status)).length;
  return `<details class="vm-bulk-results" open>
    <summary aria-live="polite">${escapeHtml(vmBulkActions[selection.action])}: ${completed}/${selection.results.length} completed</summary>
    <ul>${selection.results.map(result => `<li><strong>${escapeHtml(result.name)} (${escapeHtml(result.vmid)})</strong>: ${escapeHtml(result.status)}${result.message ? ' — ' + escapeHtml(result.message) : ''}</li>`).join('')}</ul>
  </details>`;
}

function updateVmBulkControls(deploymentId) {
  if (state.activeDeploymentDetailsId !== deploymentId) return;
  const selection = getDeploymentVmSelection(deploymentId);
  const payload = selection.payload;
  if (!payload) return;
  const selected = payload.vms.filter(vm => selection.selected.has(String(vm.vmid)));
  const all = deploymentVmDetailsList.querySelector('.vm-select-all');
  if (all) {
    all.checked = selected.length > 0 && selected.length === payload.vms.length;
    all.indeterminate = selected.length > 0 && selected.length < payload.vms.length;
    all.disabled = selection.running;
  }
  const count = deploymentVmDetailsList.querySelector('.vm-selection-count');
  if (count) count.textContent = `${selected.length} / ${payload.vms.length} selected`;
  deploymentVmDetailsList.querySelectorAll('[data-vm-bulk-action]').forEach(button => {
    const action = button.dataset.vmBulkAction;
    const eligible = selected.filter(vm => !getVmActionUnavailableReason(vm, payload.deployment, action)).length;
    button.disabled = selection.running || eligible === 0;
    const label = `${vmBulkActions[action]}: ${eligible} compatible VM(s); ${selected.length - eligible} will be skipped`;
    button.title = label;
    button.setAttribute('aria-label', label);
  });
  const results = deploymentVmDetailsList.querySelector('.vm-bulk-feedback');
  if (results) results.innerHTML = renderVmBulkResults(selection);
}

async function runVmBulkAction(deploymentId, action) {
  const selection = getDeploymentVmSelection(deploymentId);
  if (selection.running || !vmBulkActions[action] || !selection.payload) return;
  const { deployment, vms } = selection.payload;
  const selected = vms.filter(vm => selection.selected.has(String(vm.vmid)));
  const eligible = selected.filter(vm => !getVmActionUnavailableReason(vm, deployment, action));
  if (!eligible.length) return;
  const snapshotAction = action.startsWith('snapshot-') ? action.slice(9) : null;
  const warning = snapshotAction ? vmSnapshotDescriptions[snapshotAction] : 'The blueprint settings will be re-applied.';
  const skipped = selected.length - eligible.length;
  if (action !== 'pause-updates' && !await confirmAction(
    `${vmBulkActions[action]} for ${eligible.length} VM${eligible.length !== 1 ? 's' : ''}?`,
    `${warning}${skipped ? ` ${skipped} incompatible VM${skipped !== 1 ? 's' : ''} will be skipped.` : ''}`,
    vmBulkActions[action]
  )) return;
  // The dialog is asynchronous: another batch may have started meanwhile.
  if (selection.running) return;
  selection.running = true;
  selection.action = action;
  selection.results = selected.map(vm => {
    const reason = getVmActionUnavailableReason(vm, deployment, action);
    return { vmid: String(vm.vmid), name: vm.name, status: reason ? 'skipped' : 'waiting', message: reason };
  });
  if (state.activeDeploymentDetailsId === deploymentId) renderDeploymentVmDetails(selection.payload);
  const pending = selection.results.filter(result => result.status === 'waiting');
  let next = 0;
  // Limit parallel guest-agent calls, and keep processing after individual failures.
  async function worker() {
    while (next < pending.length) {
      const result = pending[next++];
      result.status = 'running';
      updateVmBulkControls(deploymentId);
      try {
        const response = snapshotAction ? await executeVmSnapshotAction(deploymentId, result.vmid, snapshotAction) : await fetchJson(`/api/lifecycle/deployments/${encodeURIComponent(deploymentId)}/vms/${result.vmid}/${action}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }
        });
        result.status = 'success';
        result.message = snapshotAction ? response : action === 'pause-updates' ? `Paused for ${response.days} days` : action === 'reset-ip' ? `IP: ${response.ip}` : 'Password reset';
      } catch (error) {
        result.status = 'error';
        result.message = error.message;
      }
      updateVmBulkControls(deploymentId);
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(3, pending.length) }, () => worker()));
  } finally {
    selection.running = false;
    if (snapshotAction) await refreshOpenDeploymentDetails();
    if (state.activeDeploymentDetailsId === deploymentId) renderDeploymentVmDetails(selection.payload);
  }
}

const vmSnapshotDescriptions = {
  create: 'Create snapshot labfactory of the disks and configuration? RAM is not included.',
  delete: 'Delete snapshot labfactory? You will no longer be able to restore this saved state.',
  restore: 'Restore snapshot labfactory? Changes since the snapshot will be lost. A running VM will be interrupted and restarted. Saved passwords may also be reverted.'
};

async function executeVmSnapshotAction(deploymentId, vmid, action) {
  const url = `/api/lifecycle/deployments/${encodeURIComponent(deploymentId)}/vms/${encodeURIComponent(vmid)}/snapshot`;
  const { task } = await fetchJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
  // Task polling survives Details refreshes and does not report acceptance as success.
  const deadline = Date.now() + 30 * 60 * 1000;
  while (true) {
    const result = await fetchJson(`${url}?task=${encodeURIComponent(task)}`);
    if (result.complete) {
      if (!result.success) throw new Error(result.error || 'Snapshot operation failed');
      return { create: 'Snapshot created.', delete: 'Snapshot deleted.', restore: 'Snapshot restored.' }[action];
    }
    if (Date.now() >= deadline) throw new Error('Snapshot task is still running. Check Proxmox before retrying.');
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
}

function ansibleTaskSummary(result) {
  const output = String(result.output || result.error || '').replace(/\x1b\[[0-9;]*m/g, '');
  const recapIndex = output.lastIndexOf('PLAY RECAP');
  const recap = recapIndex >= 0 ? output.slice(recapIndex) : '';
  const counts = recap.match(/\b(?:ok|changed|unreachable|failed|skipped|rescued|ignored)=\d+/g);
  return 'Ansible: ' + result.name + ' \u2014 ' + result.status +
    (result.durationMs != null ? ' (' + (result.durationMs / 1000).toFixed(1) + 's)' : '') +
    (counts?.length ? ' \u00b7 ' + counts.join(' ') : '');
}

function showAnsibleTaskLogs(vm, result) {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal-dialog job-dialog ansible-logs-dialog';
  dialog.setAttribute('aria-label', 'Ansible logs');
  const card = document.createElement('div'); card.className = 'modal-card';
  const heading = document.createElement('h2'); heading.textContent = 'Ansible logs \u2014 ' + vm.name + ' \u2014 ' + result.name;
  const output = document.createElement('pre'); output.tabIndex = 0;
  output.textContent = [...new Set([result.error, result.output].filter(Boolean))].join('\n\n') || 'No Ansible logs available.';
  const close = document.createElement('button'); close.type = 'button'; close.className = 'btn'; close.textContent = 'Close';
  close.addEventListener('click', () => dialog.close());
  card.append(heading, output, close); dialog.append(card); document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal(); close.focus();
}

function renderDeploymentVmCards(vms, deploymentId, canResetIp = false, canResetPassword = false, canPauseUpdates = false, canManageSnapshots = false) {
  const copyButton = (vm, field, label) => vm[field] && vm[field] !== 'n/a' && !(field === 'ipAddress' && vm[field] === 'dhcp')
    ? `<button class="icon-btn vm-copy-button" type="button" data-vmid="${escapeHtmlAttr(String(vm.vmid))}" data-copy-field="${field}" title="Copy ${label}" aria-label="Copy ${label} for ${escapeHtmlAttr(vm.name)}">${uiIcon('copy')}</button>`
    : '';
  return vms
    .map(
      vm => {
        const snapshot = vm.snapshot;
        const snapshotOperation = getDeploymentVmSelection(deploymentId).snapshotOperations?.get(String(vm.vmid));
        const snapshotDisabled = !canManageSnapshots || !snapshot || snapshot.error || snapshot.locked || snapshotOperation?.running;
        const snapshotActions = canManageSnapshots && snapshot && !snapshot.error
          ? (snapshot.exists ? ['restore', 'delete'] : ['create']).map(action => {
            const label = { create: 'Create snapshot', delete: 'Delete snapshot', restore: 'Restore snapshot' }[action];
            return `<button class="icon-btn vm-snapshot-button" type="button" data-deployment-id="${escapeHtmlAttr(deploymentId || '')}" data-vmid="${escapeHtmlAttr(String(vm.vmid))}" data-snapshot-action="${action}" ${snapshotDisabled ? 'disabled' : ''} title="${label} labfactory" aria-label="${label} labfactory">${renderVmActionIcon(`snapshot-${action}`)}</button>`;
          }).join('') : '';
        const snapshotMarkup = `<span class="muted">${escapeHtml(snapshot?.error || (snapshot ? (snapshot.exists ? (snapshot.createdAt ? new Date(snapshot.createdAt * 1000).toLocaleString() : 'Date unavailable') : 'No snapshot') : 'Unavailable'))}${snapshot?.locked ? ' (VM busy)' : ''}</span>${snapshotOperation ? `<span class="muted" role="status">${escapeHtml(snapshotOperation.message)}</span>` : ''}`;
        const hasStaticIp = vm.ipAddress && vm.ipAddress !== 'dhcp' && vm.ipAddress !== 'n/a';
        const resetIpButton = canResetIp && hasStaticIp && vm.proxmoxStatus === 'running'
          ? `<button class="icon-btn reset-ip-button" type="button" title="Reset IP" aria-label="Reset IP" data-deployment-id="${escapeHtmlAttr(deploymentId || '')}" data-vmid="${escapeHtmlAttr(String(vm.vmid || ''))}">
              ${renderVmActionIcon('reset-ip')}
            </button>`
          : '';
        const resetPasswordButton = canResetPassword && vm.proxmoxStatus === 'running'
          ? `<button class="icon-btn reset-password-button" type="button" title="Reset password" aria-label="Reset password" data-deployment-id="${escapeHtmlAttr(deploymentId || '')}" data-vmid="${escapeHtmlAttr(String(vm.vmid || ''))}">
              ${renderVmActionIcon('reset-password')}
            </button>`
          : '';
        const pauseUpdatesButton = canPauseUpdates && ['windows11', 'windows-server'].includes(vm.osType) && vm.proxmoxStatus === 'running'
          ? `<button class="icon-btn pause-updates-button" type="button" title="Pause updates" aria-label="Pause updates" data-deployment-id="${escapeHtmlAttr(deploymentId || '')}" data-vmid="${escapeHtmlAttr(String(vm.vmid || ''))}">
              ${renderVmActionIcon('pause-updates')}
            </button>`
          : '';
        return `
        <article class="deployment-vm-card" data-vmid="${escapeHtmlAttr(String(vm.vmid))}" aria-label="${escapeHtmlAttr(vm.name)} (VMID ${escapeHtmlAttr(String(vm.vmid))})">
          <header class="deployment-vm-heading">
            <input class="vm-select" type="checkbox" data-vmid="${escapeHtmlAttr(String(vm.vmid))}" aria-label="Select ${escapeHtmlAttr(vm.name)} (VMID ${escapeHtmlAttr(String(vm.vmid))})" ${getDeploymentVmSelection(deploymentId).selected.has(String(vm.vmid)) ? 'checked' : ''} />
            <span class="deployment-vm-os"><img src="${escapeHtmlAttr(getOsLogo(vm.osType))}" alt="" loading="lazy"></span>
            <div class="deployment-vm-identity"><strong>${escapeHtml(vm.name)}</strong><span class="muted">${escapeHtml(getOsLabel(vm.osType))} &middot; VMID ${escapeHtml(String(vm.vmid))} &middot; ${escapeHtml(vm.node || 'n/a')}</span></div>
          </header>
          <dl class="deployment-vm-facts">
            <div><dt>IP address</dt><dd><div class="vm-copy-cell"><span>${escapeHtml(vm.ipAddress || 'n/a')}</span>${copyButton(vm, 'ipAddress', 'IP address')}</div></dd></div>
            <div><dt>VLAN</dt><dd>${escapeHtml(String(vm.vlanTag ?? 'n/a'))}</dd></div>
            <div><dt>Username</dt><dd><div class="vm-copy-cell"><span>${escapeHtml(vm.username || 'n/a')}</span>${copyButton(vm, 'username', 'username')}</div></dd></div>
            <div><dt>Password</dt><dd>${vm.password ? `<div class="vm-password-cell"><span class="vm-password-value" hidden></span><button class="icon-btn vm-password-toggle" type="button" data-vmid="${escapeHtmlAttr(String(vm.vmid))}" aria-label="Show password for ${escapeHtmlAttr(vm.name)}" aria-pressed="false" title="Show password">${uiIcon('eye')}</button>${copyButton(vm, 'password', 'password')}</div>` : '<span class="muted">n/a</span>'}</dd></div>
          </dl>
          <div class="deployment-vm-snapshot"><span class="muted">Snapshot</span><div class="vm-snapshot-cell">${snapshotMarkup}</div></div>
          ${Object.keys(vm.customization?.taskResults || {}).length ? `<div class="deployment-vm-customization vm-state-name-cell">
            ${Object.entries(vm.customization.taskResults).map(([taskId, result]) => `<div class="ansible-task-result"><span class="muted" title="${escapeHtmlAttr(ansibleTaskSummary(result))}">${escapeHtml(ansibleTaskSummary(result))}</span>${result.status === 'failed' || result.error ? `<button type="button" class="btn btn-ghost ansible-task-logs" data-vmid="${escapeHtmlAttr(String(vm.vmid))}" data-task-id="${escapeHtmlAttr(taskId)}" aria-label="Logs for ${escapeHtmlAttr(result.name)}">logs</button>` : ''}</div>`).join('')}</div>` : ''}
          <footer class="deployment-vm-footer">
            <div class="deployment-vm-status"><span class="vm-state-dot" data-state="${escapeHtmlAttr(vm.state || 'unknown')}" aria-hidden="true"></span><span>${escapeHtml(vm.state || 'unknown')}</span><span class="muted">Proxmox: ${escapeHtml(vm.proxmoxStatus || 'n/a')}</span></div>
            <div class="deployment-vm-actions" role="group" aria-label="Actions for ${escapeHtmlAttr(vm.name)}">${resetIpButton}${resetPasswordButton}${pauseUpdatesButton}${snapshotActions}</div>
          </footer>
        </article>
      `;
      }
    )
    .join('');
}

async function runVmSnapshotAction(deploymentId, vmid, action) {
  const selection = getDeploymentVmSelection(deploymentId);
  if (!selection.snapshotOperations) selection.snapshotOperations = new Map();
  if (selection.running || selection.snapshotOperations.get(String(vmid))?.running) return;

  if (!vmSnapshotDescriptions[action] || !await confirmAction('VM snapshot', vmSnapshotDescriptions[action], { create: 'Create', delete: 'Delete', restore: 'Restore' }[action])) return;
  if (selection.running || selection.snapshotOperations.get(String(vmid))?.running) return;
  const operation = { running: true, message: 'Snapshot operation in progress...' };
  selection.snapshotOperations.set(String(vmid), operation);
  const render = () => {
    if (state.activeDeploymentDetailsId === deploymentId && selection.payload) preserveDetailView(() => renderDeploymentVmDetails(selection.payload));
  };
  render();
  try {
    await executeVmSnapshotAction(deploymentId, vmid, action);
    selection.snapshotOperations.delete(String(vmid));
  } catch (error) {
    operation.message = `${error.message} Refresh snapshot status before retrying.`;
  } finally {
    operation.running = false;
    await refreshOpenDeploymentDetails();
    render();
  }
}

async function redeployDeploymentWorkstation(deploymentId, workstationNumber, button) {
  if (!await confirmAction('Redeploy workplace?', `Recreate the VMs for workplace ${workstationNumber}? Existing VM data will be lost.`, 'Redeploy')) return;
  if (!deploymentDetailsStatus) return;
  button.disabled = true;
  try {
    await fetchJson(`/api/lifecycle/deployments/${deploymentId}/workstations/${workstationNumber}/redeploy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    await Promise.all([refreshLifecycleLabs(), refreshOpenDeploymentDetails()]);
    showMessage(deploymentDetailsStatus, `Workplace ${workstationNumber} redeploy queued.`, 'success', 5000);
  } catch (error) {
    showMessage(deploymentDetailsStatus, error.message, 'danger', 5000);
  } finally {
    if (button.isConnected) {
      button.disabled = false;
    }
  }
}

async function resetVmIp(deploymentId, vmid, button) {
  if (!await confirmAction('Reset IP?', `Re-apply the blueprint network settings to VMID ${vmid} through the Proxmox guest agent.`, 'Reset IP')) return;
  button.disabled = true;
  const originalMarkup = button.innerHTML;
  button.textContent = 'Resetting…';
  try {
    const result = await fetchJson(`/api/lifecycle/deployments/${deploymentId}/vms/${vmid}/reset-ip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    if (deploymentDetailsStatus) {
      showMessage(deploymentDetailsStatus, `IP reset to ${result.ip || vmid}`, 'success', 6000);
    }
  } catch (error) {
    if (deploymentDetailsStatus) {
      showMessage(deploymentDetailsStatus, error.message, 'danger', 8000);
    }
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.innerHTML = originalMarkup;
    }
  }
}

async function resetVmPassword(deploymentId, vmid, button) {
  if (!await confirmAction('Reset password?', `Re-apply the blueprint admin password to VMID ${vmid} through the Proxmox guest agent.`, 'Reset password')) return;
  button.disabled = true;
  try {
    await fetchJson(`/api/lifecycle/deployments/${deploymentId}/vms/${vmid}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    if (deploymentDetailsStatus) {
      showMessage(deploymentDetailsStatus, `Password reset for VMID ${vmid}`, 'success', 6000);
    }
  } catch (error) {
    if (deploymentDetailsStatus) {
      showMessage(deploymentDetailsStatus, error.message, 'danger', 8000);
    }
  } finally {
    if (button.isConnected) {
      button.disabled = false;
    }
  }
}

async function pauseVmUpdates(deploymentId, vmid, button) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    const result = await fetchJson(`/api/lifecycle/deployments/${deploymentId}/vms/${vmid}/pause-updates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    if (deploymentDetailsStatus) {
      showMessage(deploymentDetailsStatus, `Windows Update pause configured for ${result.days} days for VMID ${vmid}. Updates will resume automatically.`, 'success', 8000);
    }
  } catch (error) {
    if (deploymentDetailsStatus) {
      showMessage(deploymentDetailsStatus, error.message, 'danger', 8000);
    }
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

function renderDeploymentVmDetails(payload) {
  if (!deploymentVmDetailsList) return;
  const deployment = payload?.deployment ?? {};
  const vms = Array.isArray(payload?.vms) ? payload.vms : [];
  const selection = getDeploymentVmSelection(deployment.id);
  selection.payload = { ...payload, deployment, vms };
  const availableVmids = new Set(vms.map(vm => String(vm.vmid)));
  selection.selected = new Set([...selection.selected].filter(vmid => availableVmids.has(vmid)));
  if (!vms.length) {
    deploymentVmDetailsList.innerHTML = '<p class="placeholder">No VMs found for this lab.</p>';
    return;
  }

  const workstationGroups = new Map();
  for (const vm of vms) {
    const workstationNumber = getDeploymentWorkstationNumber(vm);
    if (!workstationGroups.has(workstationNumber)) {
      workstationGroups.set(workstationNumber, []);
    }
    workstationGroups.get(workstationNumber).push(vm);
  }
  const orderedWorkstations = [...workstationGroups.keys()].sort((left, right) => Number(left) - Number(right));
  const activeWorkstationNumbers = new Set(Array.isArray(deployment.activeWorkstationNumbers) ? deployment.activeWorkstationNumbers : []);
  const canRedeployWorkstations = Boolean(deployment.canRedeployWorkstations) && !isDeploymentBusy(deployment.status);
  const canResetIp = ['running', 'mixed', 'deployed'].includes(deployment.status);
  const canResetPassword = ['running', 'mixed', 'deployed'].includes(deployment.status);
  const canPauseUpdates = ['running', 'mixed', 'deployed'].includes(deployment.status);

  deploymentVmDetailsList.innerHTML = `
    <div class="deployment-details-summary" aria-label="Lab summary">
      <span><strong>${orderedWorkstations.length}</strong> workplace${orderedWorkstations.length !== 1 ? 's' : ''}</span>
      <span><strong>${vms.filter(vm => vm.guestReady || vm.state === 'ready').length} / ${vms.length}</strong> VMs ready</span>
      <span><strong>${vms.filter(vm => vm.proxmoxStatus === 'running').length}</strong> running</span>
      <span><strong>${vms.filter(vm => vm.snapshot?.exists).length} / ${vms.length}</strong> snapshots${vms.some(vm => !vm.snapshot || vm.snapshot.error) ? ' (some unavailable)' : ''}</span>
    </div>
    <div class="vm-bulk-toolbar">
      <label><input class="vm-select-all" type="checkbox" /> Select all VMs</label>
      <span class="vm-selection-count" aria-live="polite"></span>
      <div class="vm-bulk-actions">${Object.entries(vmBulkActions).filter(([action]) => !action.startsWith('snapshot-') || deployment.canManageSnapshots).map(([action, label]) => `<button type="button" class="btn btn-secondary" data-vm-bulk-action="${action}" title="${label}" aria-label="${label}" disabled>${renderVmActionIcon(action)}<span>${label}</span></button>`).join('')}</div>
      <small class="muted">Actions apply to compatible VMs. Snapshots also support stopped VMs. Other selected VMs are skipped.</small>
    </div>
    <div class="vm-bulk-feedback"></div>
    <div class="workstation-detail-list">
      ${orderedWorkstations
        .map(workstationNumber => {
          const workstationVms = workstationGroups.get(workstationNumber) ?? [];
          const isActiveWorkstation = activeWorkstationNumbers.has(workstationNumber);
          const actionMarkup = canRedeployWorkstations
            ? `<button class="icon-btn workstation-redeploy-button" type="button" title="Redeploy VMs" aria-label="Redeploy VMs" data-deployment-id="${escapeHtmlAttr(deployment.id || '')}" data-workstation-number="${escapeHtmlAttr(workstationNumber)}">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 1 1-3-6.7"/>
                  <polyline points="21 3 21 9 15 9"/>
                </svg>
              </button>`
            : isActiveWorkstation
              ? '<button class="icon-btn" type="button" disabled aria-label="Redeploying" title="Redeploying...">…</button>'
              : '';

          return `
            <section class="workstation-detail-card" data-workstation-number="${escapeHtmlAttr(workstationNumber)}" aria-label="Workplace ${escapeHtmlAttr(workstationNumber)}">
              <div class="panel-head workstation-detail-head">
                <div class="workstation-detail-summary">
                  <span class="workstation-detail-icon">${uiIcon('monitor')}</span>
                  <strong>Workplace ${escapeHtml(workstationNumber)}</strong>
                  <span class="mini-pill">${workstationVms.length} VM${workstationVms.length !== 1 ? 's' : ''}</span>
                </div>
                ${actionMarkup}
              </div>
              <div class="workstation-vm-list">${renderDeploymentVmCards(workstationVms, deployment.id, canResetIp, canResetPassword, canPauseUpdates, Boolean(deployment.canManageSnapshots))}</div>
            </section>
          `;
        })
        .join('')}
    </div>
  `;

  if (selection.running) {
    deploymentVmDetailsList.querySelectorAll('button, input').forEach(control => { control.disabled = true; });
  }
  deploymentVmDetailsList.querySelectorAll('.ansible-task-logs').forEach(button => {
    button.addEventListener('click', () => {
      const vm = vms.find(item => String(item.vmid) === button.dataset.vmid);
      const result = vm?.customization?.taskResults?.[button.dataset.taskId];
      if (result) showAnsibleTaskLogs(vm, result);
    });
  });
  deploymentVmDetailsList.querySelector('.vm-select-all')?.addEventListener('change', event => {
    selection.selected = event.target.checked ? new Set(vms.map(vm => String(vm.vmid))) : new Set();
    deploymentVmDetailsList.querySelectorAll('.vm-select').forEach(input => { input.checked = selection.selected.has(input.dataset.vmid); });
    updateVmBulkControls(deployment.id);
  });
  deploymentVmDetailsList.querySelectorAll('.vm-select').forEach(input => {
    input.addEventListener('change', () => {
      if (input.checked) selection.selected.add(input.dataset.vmid);
      else selection.selected.delete(input.dataset.vmid);
      updateVmBulkControls(deployment.id);
    });
  });
  deploymentVmDetailsList.querySelectorAll('[data-vm-bulk-action]').forEach(button => {
    button.addEventListener('click', () => runVmBulkAction(deployment.id, button.dataset.vmBulkAction));
  });
  updateVmBulkControls(deployment.id);

  deploymentVmDetailsList.querySelectorAll('.workstation-redeploy-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      await redeployDeploymentWorkstation(
        button.dataset.deploymentId,
        button.dataset.workstationNumber,
        button
      );
    });
  });

  deploymentVmDetailsList.querySelectorAll('.vm-snapshot-button').forEach(button => {
    button.addEventListener('click', () => runVmSnapshotAction(button.dataset.deploymentId, button.dataset.vmid, button.dataset.snapshotAction));
  });

  deploymentVmDetailsList.querySelectorAll('.reset-ip-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      await resetVmIp(button.dataset.deploymentId, button.dataset.vmid, button);
    });
  });

  deploymentVmDetailsList.querySelectorAll('.pause-updates-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      await pauseVmUpdates(button.dataset.deploymentId, button.dataset.vmid, button);
    });
  });

  deploymentVmDetailsList.querySelectorAll('.vm-copy-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      const vm = payload.vms.find(item => String(item.vmid) === button.dataset.vmid);
      const field = button.dataset.copyField;
      if (!vm || !['ipAddress', 'username', 'password'].includes(field) || !vm[field]) return;
      const label = { ipAddress: 'IP address', username: 'Username', password: 'Password' }[field];
      try {
        await navigator.clipboard.writeText(String(vm[field]));
        showMessage(deploymentDetailsStatus, `${label} copied to clipboard.`, 'success', 3000);
      } catch {
        showMessage(deploymentDetailsStatus, 'Copy failed. Check your browser clipboard permissions and use HTTPS.', 'danger', 5000);
      }
    });
  });

  deploymentVmDetailsList.querySelectorAll('.vm-password-toggle').forEach(button => {
    button.addEventListener('click', event => {
      event.stopPropagation();
      const vm = payload.vms.find(item => String(item.vmid) === button.dataset.vmid);
      if (!vm) return;
      const reveal = button.getAttribute('aria-pressed') !== 'true';
      const value = button.parentElement.querySelector('.vm-password-value');
      value.textContent = reveal ? vm.password : '';
      value.hidden = !reveal;
      button.setAttribute('aria-pressed', String(reveal));
      button.setAttribute('aria-label', `${reveal ? 'Hide' : 'Show'} password for ${vm.name}`);
      button.title = `${reveal ? 'Hide' : 'Show'} password`;
      button.innerHTML = uiIcon(reveal ? 'eye-off' : 'eye');
    });
  });

  deploymentVmDetailsList.querySelectorAll('.reset-password-button').forEach(button => {
    button.addEventListener('click', async event => {
      event.stopPropagation();
      await resetVmPassword(button.dataset.deploymentId, button.dataset.vmid, button);
    });
  });
}

async function openDeploymentDetails(deploymentId) {
  if (!deploymentDetailsDialog || !deploymentVmDetailsList || !deploymentDetailsTitle || !deploymentDetailsStatus) return;
  if (await setActiveView('lifecycle', { fromRoute: true }) === false) return;
  state.activeDeploymentDetailsId = deploymentId;
  if (downloadDeploymentCsvButton) {
    downloadDeploymentCsvButton.href = `/api/lifecycle/deployments/${encodeURIComponent(deploymentId)}/vms.csv`;
  }
  deploymentDetailsTitle.textContent = 'Lab';
  const labNumber = state.deployments.find(d => d.id === deploymentId)?.deploymentNumber;
  const breadcrumbCurrent = document.getElementById('deploymentDetailsBreadcrumbCurrent');
  if (breadcrumbCurrent) breadcrumbCurrent.textContent = labNumber != null ? `Lab #${labNumber}` : 'Lab';
  deploymentVmDetailsList.innerHTML = '<p class="placeholder">Loading lab VMs…</p>';
  deploymentDetailsStatus.hidden = true;
  if (!deploymentDetailsDialog.open) deploymentDetailsDialog.showModal();
  deploymentDetailsTitle.focus();
  writeRoute('lifecycle', deploymentId);

  await refreshOpenDeploymentDetails({ replaceOnError: true });
}

async function refreshOpenDeploymentDetails({ replaceOnError = false } = {}) {
  const deploymentId = state.activeDeploymentDetailsId;
  if (!deploymentId || !deploymentDetailsDialog?.open || !deploymentVmDetailsList || !deploymentDetailsTitle || !deploymentDetailsStatus) {
    return;
  }

  try {
    const payload = await fetchJson(`/api/lifecycle/deployments/${deploymentId}/vms`);
    if (state.activeDeploymentDetailsId !== deploymentId || !deploymentDetailsDialog.open) return;
    document.getElementById('deploymentDetailsTestBadge')?.remove();
    if (payload.deployment.testMode) {
      const badge = document.createElement('span');
      badge.id = 'deploymentDetailsTestBadge'; badge.className = 'mini-pill test-pill'; badge.textContent = 'test';
      deploymentDetailsTitle.after(badge);
    }
    deploymentDetailsTitle.textContent = `${payload.deployment.blueprintName} @ ${payload.deployment.classroomName}`;
    const labNumber = payload.deployment.deploymentNumber ?? state.deployments.find(d => d.id === deploymentId)?.deploymentNumber;
    const breadcrumbCurrent = document.getElementById('deploymentDetailsBreadcrumbCurrent');
    if (breadcrumbCurrent) breadcrumbCurrent.textContent = labNumber != null ? `Lab #${labNumber}` : 'Lab';
    if (!getDeploymentVmSelection(deploymentId).running) preserveDetailView(() => renderDeploymentVmDetails(payload));
    deploymentDetailsStatus.hidden = true;
  } catch (error) {
    if (replaceOnError) {
      deploymentVmDetailsList.innerHTML = '<p class="placeholder">Unable to load lab VMs.</p>';
    }
    showMessage(deploymentDetailsStatus, error.message, 'danger', 5000);
  }
}

function resolveLifecycleActions(status, hasExistingVms = null) {
  // Windows pool: a waiting lab holds nothing; its owner can cancel it.
  if (status === 'waiting_for_pool') {
    return { busy: false, items: [{ action: 'cancel-pool-wait', icon: '✕', label: 'Cancel deployment' }] };
  }
  if (isDeploymentBusy(status)) {
    return { busy: true, items: [] };
  }
  if (status === 'destroyed' && hasExistingVms !== true) {
    return {
      busy: false,
      items: [{ action: 'deploy', icon: '⬆', label: 'Deploy lab' }]
    };
  }
  if ((!status || status === 'idle') && hasExistingVms !== true) {
    return {
      busy: false,
      items: [{ action: 'deploy', icon: '⬆', label: 'Deploy lab' }]
    };
  }
  if (status === 'running') {
    return { busy: false, items: [{ action: 'stop', icon: '■', label: 'Stop lab' }] };
  }
  if (status === 'mixed') {
    return {
      busy: false,
      items: [
        { action: 'start', icon: '▶', label: 'Start lab' },
        { action: 'stop', icon: '■', label: 'Stop lab' }
      ]
    };
  }
  if (status === 'stopped') {
    return {
      busy: false,
      items: [
        { action: 'start', icon: '▶', label: 'Start lab' },
        { action: 'destroy', icon: '✕', label: 'Delete lab VMs' }
      ]
    };
  }
  if (status === 'deployed') {
    return { busy: false, items: [{ action: 'stop', icon: '■', label: 'Stop lab' }] };
  }
  return {
    busy: false,
    items: [
      ...(hasExistingVms === false ? [{ action: 'deploy', label: 'Deploy lab' }] : []),
      { action: 'destroy', icon: '✕', label: 'Delete lab VMs' }
    ]
  };
}

function updateVm(vmId, mutator) {
  state.currentBlueprint.vms = state.currentBlueprint.vms.map(vm => {
    if (vm.id !== vmId) return vm;
    const next = {
      ...vm,
      config: { ...vm.config }
    };
    mutator(next);
    return next;
  });
}

function addVmFromTemplate(templateId) {
  if (isCurrentBlueprintLocked()) {
    showMessage(globalStatus, 'Blueprint is locked because it is used by an existing lab', 'danger');
    return;
  }

  const template = state.templates.find(item => item.id === templateId);
  if (!template) return;

  return promptVmIpLastOctet().then(ipLastOctet => {
    if (ipLastOctet == null) return;

    state.currentBlueprint.vms.push({
      id: crypto.randomUUID(),
      templateId,
      name: '',
      ipLastOctet,
      config: { customNameEnabled: false }
    });
    renderCanvas();
  });
}

function promptVmCustomization({ title, initialValue = '', onSubmit }) {
  if (!vmCustomizationDialog || !vmCustomizationForm || !vmCustomizationValueInput || !vmCustomizationTitle) {
    return Promise.resolve(false);
  }

  if (pendingVmCustomization?.resolve) {
    pendingVmCustomization.resolve(false);
  }

  vmCustomizationTitle.textContent = title;
  vmCustomizationValueInput.value = initialValue;

  return new Promise(resolve => {
    pendingVmCustomization = { resolve, onSubmit };
    vmCustomizationDialog.showModal();
    window.setTimeout(() => {
      vmCustomizationValueInput.focus();
      vmCustomizationValueInput.select();
    }, 0);
  });
}

async function promptVmName(vmId) {
  const vm = state.currentBlueprint.vms.find(item => item.id === vmId);
  if (!vm) return;
  const submitted = await promptVmCustomization({
    title: 'Set hostname',
    initialValue: vm.name || '',
    onSubmit: value => {
      updateVm(vmId, nextVm => {
        nextVm.config.customNameEnabled = true;
        nextVm.name = value.trim();
      });
      renderCanvas();
    }
  });
  if (!submitted) {
    renderCanvas();
  }
}

async function promptVmTimezone(vmId) {
  const vm = state.currentBlueprint.vms.find(item => item.id === vmId);
  if (!vm || !vmTimezoneDialog || !vmTimezoneForm || !vmTimezoneValueSelect) return;
  const template = state.templates.find(item => item.id === vm.templateId);
  const isWindows = ['windows11', 'windows-server'].includes(String(template?.osType || ''));
  const timezoneOptions = isWindows
    ? (state.timezoneOptions.windows.length ? state.timezoneOptions.windows : FALLBACK_WINDOWS_TIMEZONE_OPTIONS)
    : (state.timezoneOptions.linux.length ? state.timezoneOptions.linux : FALLBACK_LINUX_TIMEZONE_OPTIONS);
  const defaultTimezone = isWindows ? DEFAULT_WINDOWS_TIMEZONE : DEFAULT_LINUX_TIMEZONE;

  if (pendingVmTimezonePrompt?.resolve) {
    pendingVmTimezonePrompt.resolve(false);
  }

  vmTimezoneValueSelect.innerHTML = timezoneOptions
    .map(option => `<option value="${escapeHtmlAttr(option.id)}">${escapeHtml(option.label)}</option>`)
    .join('');
  vmTimezoneValueSelect.value = String(vm.config?.timezone || defaultTimezone).trim() || defaultTimezone;

  const submitted = await new Promise(resolve => {
    pendingVmTimezonePrompt = { resolve, vmId };
    vmTimezoneDialog.showModal();
    window.setTimeout(() => {
      vmTimezoneValueSelect.focus();
    }, 0);
  });

  if (!submitted) {
    renderCanvas();
  }
}

async function promptSecondDiskSize(vmId) {
  const vm = state.currentBlueprint.vms.find(item => item.id === vmId);
  if (!vm) return;
  const dialog = document.getElementById('vmSecondDiskDialog');
  const form = document.getElementById('vmSecondDiskForm');
  const input = document.getElementById('vmSecondDiskValue');
  const configureInput = document.getElementById('vmSecondDiskConfigureValue');
  const cancelBtn = document.getElementById('vmSecondDiskCancelButton');
  if (!dialog || !form || !input || !configureInput) return;

  input.value = vm.config?.secondDiskSizeGb ?? '';
  configureInput.checked = vm.config?.secondDiskConfigure !== false;

  return new Promise(resolve => {
    const onSubmit = event => {
      event.preventDefault();
      const sizeGb = Math.trunc(Number(input.value));
      if (!Number.isFinite(sizeGb) || sizeGb < 1) { resolve(false); return; }
      updateVm(vmId, nextVm => {
        nextVm.config.secondDiskSizeGb = sizeGb;
        nextVm.config.secondDiskConfigure = configureInput.checked;
      });
      renderCanvas();
      cleanup();
      dialog.close();
      resolve(true);
    };
    const onCancel = () => { cleanup(); dialog.close(); resolve(false); };
    const cleanup = () => {
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancel);
    };
    form.addEventListener('submit', onSubmit, { once: true });
    cancelBtn.addEventListener('click', onCancel, { once: true });
    dialog.showModal();
  });
}

async function promptDomainController(vmId) {
  const vm = state.currentBlueprint.vms.find(item => item.id === vmId);
  if (!vm) return;
  const dialog = document.getElementById('vmDomainControllerDialog');
  const form = document.getElementById('vmDomainControllerForm');
  const input = document.getElementById('vmDomainControllerValue');
  const cancelBtn = document.getElementById('vmDomainControllerCancelButton');
  if (!dialog || !form || !input) return;

  input.value = vm.config?.domainRole === 'controller' ? (vm.config.domainName ?? '') : '';

  return new Promise(resolve => {
    const onSubmit = event => {
      event.preventDefault();
      const domainName = input.value.trim();
      if (!domainName) { resolve(false); return; }
      updateVm(vmId, nextVm => {
        nextVm.config.domainRole = 'controller';
        nextVm.config.domainName = domainName;
      });
      renderCanvas();
      cleanup();
      dialog.close();
      resolve(true);
    };
    const onCancel = () => { cleanup(); dialog.close(); resolve(false); };
    const cleanup = () => {
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancel);
    };
    form.addEventListener('submit', onSubmit, { once: true });
    cancelBtn.addEventListener('click', onCancel, { once: true });
    dialog.showModal();
  });
}

async function promptDomainMember(vmId) {
  const vm = state.currentBlueprint.vms.find(item => item.id === vmId);
  if (!vm) return;

  const domains = state.currentBlueprint.vms
    .filter(v => v.id !== vmId && v.config?.domainRole === 'controller' && v.config?.domainName)
    .map(v => v.config.domainName)
    .filter((v, i, arr) => arr.indexOf(v) === i);

  if (!domains.length) {
    showMessage(globalStatus, 'No Domain Controller defined in this blueprint. Add a DC first.', 'warning', 4000);
    return;
  }

  const dialog = document.getElementById('vmDomainMemberDialog');
  const form = document.getElementById('vmDomainMemberForm');
  const select = document.getElementById('vmDomainMemberValue');
  const cancelBtn = document.getElementById('vmDomainMemberCancelButton');
  if (!dialog || !form || !select) return;

  select.innerHTML = domains.map(d => `<option value="${escapeHtmlAttr(d)}">${escapeHtml(d)}</option>`).join('');
  if (vm.config?.domainRole === 'member' && vm.config?.domainName) {
    select.value = vm.config.domainName;
  }

  return new Promise(resolve => {
    const onSubmit = event => {
      event.preventDefault();
      const domainName = select.value.trim();
      if (!domainName) { resolve(false); return; }
      updateVm(vmId, nextVm => {
        nextVm.config.domainRole = 'member';
        nextVm.config.domainName = domainName;
      });
      renderCanvas();
      cleanup();
      dialog.close();
      resolve(true);
    };
    const onCancel = () => { cleanup(); dialog.close(); resolve(false); };
    const cleanup = () => {
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancel);
    };
    form.addEventListener('submit', onSubmit, { once: true });
    cancelBtn.addEventListener('click', onCancel, { once: true });
    dialog.showModal();
  });
}

const DEPLOY_CONFLICT_PHRASE = 'deploy';
const DEPLOY_ACTIVE_STATUSES = ['queued', 'waiting_for_pool', 'deploying', 'customizing', 'starting', 'stopping', 'deployed', 'running', 'mixed'];

function promptDeploymentConflict(existingDeployment) {
  const dialog = document.getElementById('deploymentConflictDialog');
  const form = document.getElementById('deploymentConflictForm');
  const messageEl = document.getElementById('deploymentConflictMessage');
  const input = document.getElementById('deploymentConflictConfirmInput');
  const cancelBtn = document.getElementById('deploymentConflictCancelButton');
  const errorEl = document.getElementById('deploymentConflictError');
  if (!dialog || !form || !messageEl || !input || !cancelBtn) return Promise.resolve(false);
  if (dialog.open) return Promise.resolve(false);

  const teacher = existingDeployment.teacher || { email: existingDeployment.teacherEmail };
  const ownerName = escapeHtml(teacher.displayName || teacher.email || 'Unknown owner');
  const blueprintName = escapeHtml(existingDeployment.blueprint?.name || '');
  const labNum = escapeHtml(String(existingDeployment.deploymentNumber ?? '?'));
  const status = escapeHtml(deploymentStatusLabel(existingDeployment));

  messageEl.innerHTML =
    `Lab <strong>#${labNum} &ldquo;${blueprintName}&rdquo;</strong> owned by <strong>${ownerName}</strong>` +
    ` (status: ${status}) is already active in this classroom.` +
    ` Deploying a second lab may cause <strong>IP address conflicts</strong>.`;

  input.value = '';
  input.setCustomValidity('');
  input.removeAttribute('aria-invalid');
  errorEl.hidden = true;

  return new Promise(resolve => {
    let settled = false;
    const finish = confirmed => {
      if (settled) return;
      settled = true;
      cleanup();
      if (dialog.open) dialog.close();
      resolve(confirmed);
    };
    const onInput = () => {
      // A stale custom validity error can prevent the next submit event entirely.
      input.setCustomValidity('');
      input.removeAttribute('aria-invalid');
      errorEl.hidden = true;
    };
    const onSubmit = event => {
      event.preventDefault();
      if (input.value.trim().toLowerCase() !== DEPLOY_CONFLICT_PHRASE) {
        input.setAttribute('aria-invalid', 'true');
        errorEl.textContent = `Type “${DEPLOY_CONFLICT_PHRASE}” to confirm, or choose Cancel.`;
        errorEl.hidden = false;
        input.focus();
        return;
      }
      finish(true);
    };
    const onCancel = () => finish(false);
    const cleanup = () => {
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancel);
      input.removeEventListener('input', onInput);
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('close', onCancel);
    };
    form.addEventListener('submit', onSubmit);
    cancelBtn.addEventListener('click', onCancel);
    input.addEventListener('input', onInput);
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onCancel);
    dialog.showModal();
    window.setTimeout(() => { if (dialog.open) input.focus(); }, 0);
  });
}

async function loadTimezoneOptions() {
  try {
    const payload = await fetchJson('/api/timezones');
    state.timezoneOptions = {
      windows: Array.isArray(payload?.windows) && payload.windows.length ? payload.windows : FALLBACK_WINDOWS_TIMEZONE_OPTIONS,
      linux: Array.isArray(payload?.linux) && payload.linux.length ? payload.linux : FALLBACK_LINUX_TIMEZONE_OPTIONS
    };
  } catch {
    state.timezoneOptions = {
      windows: FALLBACK_WINDOWS_TIMEZONE_OPTIONS,
      linux: FALLBACK_LINUX_TIMEZONE_OPTIONS
    };
  }
}

function promptVmIpLastOctet({ initialValue = null, title = 'Set IP last octet', submitLabel = 'Add VM' } = {}) {
  if (!vmIpDialog || !vmIpForm || !vmIpValueInput) {
    return Promise.resolve(null);
  }

  if (pendingVmIpPrompt?.resolve) {
    pendingVmIpPrompt.resolve(null);
  }

  const dialogTitle = vmIpDialog.querySelector('h3');
  if (dialogTitle) {
    dialogTitle.textContent = title;
  }
  if (vmIpSubmitButton) {
    vmIpSubmitButton.textContent = submitLabel;
  }
  vmIpValueInput.value = initialValue == null ? '' : String(initialValue);
  if (vmIpHelp) {
    vmIpHelp.textContent = 'Enter the last IPv4 octet for this VM.';
  }

  return new Promise(resolve => {
    pendingVmIpPrompt = { resolve };
    vmIpDialog.showModal();
    window.setTimeout(() => {
      vmIpValueInput.focus();
      vmIpValueInput.select();
    }, 0);
  });
}

function parseIpLastOctet(value) {
  if (value === '' || value == null) return null;
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 254) {
    return null;
  }
  return numeric;
}

function parseVlanMaskBits(mask) {
  const match = /^\/(\d{1,2})$/.exec(String(mask || '').trim());
  if (!match) return null;
  const bits = Number(match[1]);
  if (bits < 24 || bits > 30) return null;
  return bits;
}

function getSubnetSizeFromMask(mask) {
  const bits = parseVlanMaskBits(mask);
  if (bits == null) return null;
  return 2 ** (32 - bits);
}

function getSubnetBaseOctet(ipLastOctet, mask) {
  const subnetSize = getSubnetSizeFromMask(mask);
  if (subnetSize == null || ipLastOctet == null) return null;
  return Math.floor(ipLastOctet / subnetSize) * subnetSize;
}

function getGatewayOctet(ipLastOctet, mask, gatewayHostOffset) {
  const subnetSize = getSubnetSizeFromMask(mask);
  const subnetBase = getSubnetBaseOctet(ipLastOctet, mask);
  const offset = Number(gatewayHostOffset);
  if (subnetSize == null || subnetBase == null || !Number.isInteger(offset) || offset < 1 || offset >= subnetSize - 1) {
    return null;
  }
  return subnetBase + offset;
}

function isIpLastOctetCompatibleWithMask(ipLastOctet, mask, gatewayHostOffset = 1) {
  if (ipLastOctet == null) return true;
  const subnetSize = getSubnetSizeFromMask(mask);
  if (subnetSize == null) return true;
  const offsetInSubnet = ipLastOctet % subnetSize;
  if (offsetInSubnet === 0 || offsetInSubnet === subnetSize - 1) return false;
  const gatewayOctet = getGatewayOctet(ipLastOctet, mask, gatewayHostOffset);
  return gatewayOctet == null ? true : ipLastOctet !== gatewayOctet;
}

function getIpLastOctetMaskMessage(mask, gatewayHostOffset = 1) {
  return `IP last octet is not compatible with VLAN mask ${mask} and gateway offset ${gatewayHostOffset}.`;
}

function deriveGatewayFromSubnet(subnet) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\.(\d{1,3}))?$/.exec(String(subnet || '').trim());
  if (!match) return '';
  const parts = match.slice(1, 4).map(Number);
  if (parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return '';
  return `${parts[0]}.${parts[1]}.${parts[2]}.1`;
}

function renderTeacherIdentity(teacher) {
  const email = String(teacher?.email || '').trim();
  const initials = String(teacher?.initials || '').trim();
  const displayName = String(teacher?.displayName || '').trim() || email || 'Unknown teacher';

  if (initials) {
    return `
      <span class="teacher-chip" title="${escapeHtmlAttr(displayName)}">
        <span class="teacher-chip-badge">${escapeHtml(initials)}</span>
        <span>${escapeHtml(email || displayName)}</span>
      </span>
    `;
  }

  return `<span>${escapeHtml(displayName)}</span>`;
}

function renderTeacherBadge(teacher) {
  const email = String(teacher?.email || '').trim();
  const displayName = String(teacher?.displayName || '').trim() || email || 'Unknown teacher';

  let initials = String(teacher?.initials || '').trim();
  if (!initials) {
    const firstName = String(teacher?.firstName || '').trim();
    const lastName = String(teacher?.lastName || '').trim();
    initials = (firstName.slice(0, 1) + lastName.slice(0, 2)).toUpperCase();
  }
  if (!initials) {
    initials = displayName.split(/\s+/).filter(Boolean).slice(0, 3).map(p => p[0]).join('').toUpperCase();
  }
  if (!initials) initials = '?';

  return `<span class="mini-pill teacher-pill" title="${escapeHtmlAttr(displayName)}">${escapeHtml(initials)}</span>`;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && payload.loginUrl) {
      const returnTo = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      window.location.assign(`${payload.loginUrl}?returnTo=${encodeURIComponent(returnTo)}`);
      throw new Error('Authentication required');
    }
    throw new Error(payload.error || firstFieldError(payload.errors) || 'Request failed');
  }
  return payload;
}

function firstFieldError(errors) {
  if (!errors || typeof errors !== 'object') return '';
  return Object.values(errors).flat().find(Boolean) || '';
}

async function loadTemplates() {
  state.templates = await fetchJson('/api/templates');
  renderTemplates();
  renderDashboard();
}

function populateTemplateForm(template) {
  templateForm.elements.name.value = template.name || '';
  templateForm.elements.description.value = template.description || '';
  templateForm.elements.proxmoxTemplateVmid.value = String(template.proxmoxTemplateVmid || '');
  templateForm.elements.language.value = template.language || 'en';
  templateForm.elements.fullClone.checked = Boolean(template.fullClone);
  const osRadio = templateForm.querySelector(`input[name="osType"][value="${template.osType}"]`);
  if (osRadio) {
    osRadio.checked = true;
  }
  templateForm.elements.poolEnabled.checked = Boolean(template.windowsPool?.enabled);
  templateForm.elements.poolReadyTarget.value = String(template.windowsPool?.readyTarget ?? 0);
  syncTemplatePoolFieldset();
  state.editingTemplateId = template.id;
  state.isTemplateEditorVisible = true;
  if (templateSubmitButton) {
    templateSubmitButton.textContent = 'Save template';
  }
  renderTemplateEditor();
  renderModelList();
}

// Windows pool section of the VM template editor: Windows templates only (user decision 2026-11-21).
function syncTemplatePoolFieldset() {
  const fieldset = document.getElementById('templatePoolFieldset');
  if (!fieldset) return;
  const osType = templateForm.querySelector('input[name="osType"]:checked')?.value;
  fieldset.hidden = !['windows11', 'windows-server'].includes(osType);
  templateForm.elements.poolReadyTarget.disabled = !templateForm.elements.poolEnabled.checked;
  fieldset.classList.toggle('is-off', !templateForm.elements.poolEnabled.checked);
}

function resetTemplateForm({ keepVisible = false } = {}) {
  state.editingTemplateId = null;
  state.isTemplateEditorVisible = keepVisible;
  templateForm.reset();
  syncTemplatePoolFieldset();
  if (templateSubmitButton) {
    templateSubmitButton.textContent = 'Add template';
  }
  renderTemplateEditor();
  renderModelList();
}

function populateClassroomForm(classroom) {
  if (!classroomForm) return;
  classroomForm.elements.name.value = classroom.name || '';
  classroomForm.elements.workstationCount.value = String(classroom.workstationCount || '');
  classroomForm.elements.startingVlan.value = String(classroom.startingVlan || '');
  classroomForm.elements.startingSubnet.value = classroom.startingSubnet || '';
  classroomForm.elements.networkGateway.value = classroom.networkGateway || '';
  classroomForm.elements.networkVlanMask.value = classroom.networkVlanMask || '/24';
  if (classroomNetworkGatewayInput) {
    classroomNetworkGatewayInput.dataset.autoDerived = 'false';
  }
  state.editingClassroomId = classroom.id;
  state.isClassroomEditorVisible = true;
  if (classroomSubmitButton) {
    classroomSubmitButton.textContent = 'Save classroom';
  }
  renderClassroomEditor();
  renderClassrooms();
}

function resetClassroomForm({ keepVisible = false } = {}) {
  state.editingClassroomId = null;
  state.isClassroomEditorVisible = keepVisible;
  classroomForm?.reset();
  if (classroomNetworkGatewayInput) {
    classroomNetworkGatewayInput.value = deriveGatewayFromSubnet(
      classroomStartingSubnetInput?.value || classroomStartingSubnetInput?.getAttribute('placeholder') || ''
    );
    classroomNetworkGatewayInput.dataset.autoDerived = 'true';
  }
  if (classroomSubmitButton) {
    classroomSubmitButton.textContent = 'Add classroom';
  }
  renderClassroomEditor();
  renderClassrooms();
}

function renderChangelog(markdown) {
  const lines = markdown.split('\n');
  let html = '';
  let inList = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.startsWith('## ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h2>${escapeHtml(line.slice(3))}</h2>`;
    } else if (line.startsWith('### ')) {
      if (inList) { html += '</ul>'; inList = false; }
      html += `<h3>${escapeHtml(line.slice(4))}</h3>`;
    } else if (line.startsWith('- ')) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${escapeHtml(line.slice(2)).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code>$1</code>')}</li>`;
    } else if (line === '---') {
      if (inList) { html += '</ul>'; inList = false; }
      html += '<hr>';
    } else if (line.startsWith('# ') || line === '') {
      if (inList) { html += '</ul>'; inList = false; }
    }
  }
  if (inList) html += '</ul>';
  return html;
}

if (changelogBtn && changelogDialog) {
  changelogBtn.addEventListener('click', async () => {
    if (!changelogContent.innerHTML) {
      try {
        const data = await fetchJson('/api/changelog');
        changelogContent.innerHTML = renderChangelog(data.content ?? '');
      } catch {
        changelogContent.textContent = 'Unable to load changelog.';
      }
    }
    changelogDialog.showModal();
  });
  changelogClose?.addEventListener('click', () => changelogDialog.close());
  changelogDialog.addEventListener('click', e => { if (e.target === changelogDialog) changelogDialog.close(); });
}

function hasRole(role) {
  return Array.isArray(state.currentUser?.roles) && state.currentUser.roles.includes(role);
}

function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

function getDeploymentOwnerEmail(deployment) {
  return normalizeEmail(deployment?.teacherEmail || deployment?.teacher?.email);
}

function isDeploymentOwnedByCurrentUser(deployment) {
  if (!state.auth.enabled) return true;
  const userEmail = normalizeEmail(state.currentUser?.email);
  const ownerEmail = getDeploymentOwnerEmail(deployment);
  return Boolean(userEmail && ownerEmail && userEmail === ownerEmail);
}

function isForeignDeployment(deployment) {
  return Boolean(state.auth.enabled && getDeploymentOwnerEmail(deployment) && !isDeploymentOwnedByCurrentUser(deployment));
}

function canManageDeployment(deployment) {
  return !state.auth.enabled || state.isAdmin || isDeploymentOwnedByCurrentUser(deployment);
}

function applyRoleVisibility() {
  // Auth disabled (local/dev mode): no real identity to gate on, same bypass as the backend's requireRole.
  state.isAdmin = !state.auth.enabled || hasRole('admin');
  state.isLabsUser = state.isAdmin || hasRole('teacher');

  if (!state.isLabsUser) {
    if (shellEl) shellEl.hidden = true;
    if (accessDeniedScreen) accessDeniedScreen.hidden = false;
    return false;
  }

  document.querySelectorAll('[data-role-group="admin"]').forEach(el => {
    el.hidden = !state.isAdmin;
  });

  return true;
}

async function loadAppInfo() {
  const info = await fetchJson('/api/app-info');
  state.auth = info.auth || { enabled: false };
  state.currentUser = info.auth?.user || null;

  if (appVersion) {
    const version = info.env === 'development' ? info.version : (info.buildTag ?? info.version);
    appVersion.textContent = `Version ${version ?? '--'}`;
  }

  if (info.env === 'development') {
    document.body.classList.add('dev-env');
    const devBannerText = document.querySelector('.dev-banner-text');
    if (devBannerText) {
      devBannerText.textContent = info.buildTag
        ? `Development instance (build ${info.buildTag})`
        : 'Development instance';
    }
  }

  if (!userSession || !userSessionName || !userSessionMeta) {
    return;
  }

  if (!state.auth.enabled || !state.currentUser) {
    userSession.hidden = true;
    return;
  }

  userSessionName.textContent = state.currentUser.name || state.currentUser.username || 'Authenticated user';
  const avatar = document.getElementById('userSessionInitials');
  if (avatar) {
    const words = userSessionName.textContent.match(/[\p{L}\p{N}]+/gu) || ['User'];
    const initials = words.length === 1 ? Array.from(words[0]).slice(0, 3).join('')
      : words.length === 2 ? Array.from(words[0])[0] + Array.from(words[1]).slice(0, 2).join('')
      : words.slice(0, 3).map(word => Array.from(word)[0]).join('');
    avatar.textContent = initials.toLocaleUpperCase().slice(0, 3);
  }
  userSessionMeta.textContent = state.currentUser.email || state.currentUser.username || '';
  userSession.hidden = false;
}

function applyHealthIndicator(indicator, labelNode, label, status, title) {
  if (!indicator || !labelNode) return;
  indicator.dataset.state = status;
  labelNode.textContent = label;
  indicator.title = title || label;
}

async function loadConnectionStatuses() {
  if (!proxmoxStatusIndicator || !proxmoxStatusLabel) return;

  try {
    const payload = await fetchJson('/api/health');
    applyHealthIndicator(
      postgresStatusIndicator,
      postgresStatusLabel,
      'Postgres',
      payload?.postgres?.ok ? 'ok' : 'error',
      payload?.postgres?.ok ? 'Connected to PostgreSQL' : String(payload?.postgres?.error || 'Unable to connect to PostgreSQL')
    );
    applyHealthIndicator(
      redisStatusIndicator,
      redisStatusLabel,
      'Redis',
      payload?.redis?.ok ? 'ok' : 'error',
      payload?.redis?.ok ? 'Connected to Redis' : String(payload?.redis?.error || 'Unable to connect to Redis')
    );
    applyHealthIndicator(
      proxmoxStatusIndicator,
      proxmoxStatusLabel,
      'Proxmox',
      payload?.proxmox?.ok ? 'ok' : 'error',
      payload?.proxmox?.ok ? 'Connected to Proxmox' : String(payload?.proxmox?.error || 'Unable to connect to Proxmox')
    );

    const terraformWorkerStatus = payload?.workers?.terraform ?? 'unknown';
    const ansibleWorkerStatus = payload?.workers?.ansible ?? 'unknown';
    applyHealthIndicator(
      terraformWorkerStatusIndicator,
      terraformWorkerStatusLabel,
      'Terraform Worker',
      terraformWorkerStatus === 'running' ? 'ok' : terraformWorkerStatus === 'paused' ? 'warning' : 'error',
      `Terraform worker: ${terraformWorkerStatus}`
    );
    applyHealthIndicator(
      ansibleWorkerStatusIndicator,
      ansibleWorkerStatusLabel,
      'Ansible Worker',
      ansibleWorkerStatus === 'running' ? 'ok' : ansibleWorkerStatus === 'paused' ? 'warning' : 'error',
      `Ansible worker: ${ansibleWorkerStatus}`
    );
    // Windows pool: OK when every enabled template has its ready VMs, hourglass while refilling.
    const pool = payload?.pool ?? { status: 'none', detail: [] };
    if (poolStatusIndicator) poolStatusIndicator.hidden = pool.status === 'none';
    applyHealthIndicator(poolStatusIndicator, poolStatusLabel, 'Pool', POOL_HEALTH_STATES[pool.status] ?? 'unknown',
      [`Windows pool: ${POOL_HEALTH_LABELS[pool.status] ?? pool.status}`, ...(pool.detail ?? [])].join('\n'));
    // Docker Hub cache: hidden when the deployment has no cache configured.
    const registryCache = payload?.registryCache ?? { status: 'none' };
    if (registryCacheStatusIndicator) registryCacheStatusIndicator.hidden = registryCache.status === 'none';
    applyHealthIndicator(registryCacheStatusIndicator, registryCacheStatusLabel, 'Docker cache', registryCache.status === 'ok' ? 'ok' : 'error',
      registryCache.status === 'ok' ? 'Docker Hub cache responding' : `Docker Hub cache: ${registryCache.error || 'unreachable'}`);
  } catch (error) {
    const message = error.message || 'Unable to load connection statuses';
    applyHealthIndicator(postgresStatusIndicator, postgresStatusLabel, 'Postgres', 'error', message);
    applyHealthIndicator(redisStatusIndicator, redisStatusLabel, 'Redis', 'error', message);
    applyHealthIndicator(proxmoxStatusIndicator, proxmoxStatusLabel, 'Proxmox', 'error', message);
    applyHealthIndicator(terraformWorkerStatusIndicator, terraformWorkerStatusLabel, 'Terraform Worker', 'error', message);
    applyHealthIndicator(ansibleWorkerStatusIndicator, ansibleWorkerStatusLabel, 'Ansible Worker', 'error', message);
    applyHealthIndicator(poolStatusIndicator, poolStatusLabel, 'Pool', 'error', message);
    applyHealthIndicator(registryCacheStatusIndicator, registryCacheStatusLabel, 'Docker cache', 'error', message);
  }
}

const POOL_HEALTH_STATES = { ok: 'ok', filling: 'filling', paused: 'warning', error: 'error' };
const POOL_HEALTH_LABELS = { ok: 'all templates ready', filling: 'VMs being prepared', paused: 'suspended', error: 'error' };

async function loadClassrooms() {
  state.classrooms = await fetchJson('/api/classrooms');
  renderClassrooms();
  syncFilterOptions();
  renderDashboard();
}

async function loadBlueprints() {
  state.blueprints = await fetchJson('/api/blueprints');
  syncCurrentBlueprintLockStateFromSummaries();
  renderBlueprintList();
  renderCourses();
  renderDeploymentSelectors();
  renderDashboard();
}

async function loadTeachers() {
  state.teachers = await fetchJson('/api/teachers');
  renderTeachers();
}

async function loadCourses() {
  state.courses = await fetchJson('/api/courses');
  renderCourses();
  renderBlueprintCourseOptions();
  syncFilterOptions();
}

async function refreshLifecycleLabs() {
  const previousDeploymentsById = new Map(state.deployments.map(deployment => [deployment.id, deployment]));
  const nextDeployments = await fetchJson('/api/lifecycle/deployments');
  state.deployments = nextDeployments.map(deployment => {
    const previous = previousDeploymentsById.get(deployment.id);
    const sameTransientPhase = previous
      && previous.status === deployment.status
      && ['queued', 'deploying', 'customizing'].includes(deployment.status);

    if (!sameTransientPhase) {
      return deployment;
    }

    return {
      ...deployment,
      createdCount: Math.max(Number(previous.createdCount ?? 0), Number(deployment.createdCount ?? 0)),
      startedCount: Math.max(Number(previous.startedCount ?? 0), Number(deployment.startedCount ?? 0)),
      readyCount: Math.max(Number(previous.readyCount ?? 0), Number(deployment.readyCount ?? 0)),
      customizedCount: Math.max(Number(previous.customizedCount ?? 0), Number(deployment.customizedCount ?? 0))
    };
  });
  renderLifecycleLabs();
  renderClassrooms();
  renderDashboard();
  const removedDeployments = [...previousDeploymentsById.keys()].filter(id => !state.deployments.some(deployment => deployment.id === id));
  if (removedDeployments.includes(state.activeDeploymentDetailsId)) {
    deploymentDetailsDialog.close();
  }
  const completedDeployments = state.deployments.some(deployment => {
    const previous = previousDeploymentsById.get(deployment.id);
    return previous && ['queued', 'deploying', 'customizing'].includes(previous.status)
      && ['deployed', 'running', 'stopped', 'mixed'].includes(deployment.status);
  });
  if (removedDeployments.length || completedDeployments) await loadBlueprints();
}

async function loadBlueprint(blueprintId) {
  if (!await guardBlueprintChanges()) {
    history.replaceState(null, '', '#/blueprint' + (state.currentBlueprint.id ? '/' + encodeURIComponent(state.currentBlueprint.id) : ''));
    return;
  }
  const blueprint = await fetchJson(`/api/blueprints/${blueprintId}`);
  state.currentBlueprint = {
    id: blueprint.id,
    name: blueprint.name,
    description: blueprint.description || '',
    status: blueprint.status,
    courseId: blueprint.course?.id || '',
    windowsAdminPassword: blueprint.windowsAdminPassword || '',
    guestPasswordMode: blueprint.guestPasswordMode || 'shared',
    linuxDefaultUsername: blueprint.linuxDefaultUsername || 'ubuntu',
    deploymentCount: Number(blueprint.deploymentCount ?? 0),
    isLocked: Boolean(blueprint.isLocked),
    vms: blueprint.vms.map(vm => ({
      id: vm.id,
      templateId: vm.template.id,
      name: vm.name,
      ipLastOctet: vm.ipLastOctet ?? null,
      config: { customNameEnabled: true, ...(vm.config || {}) }
    }))
  };
  state.isBlueprintWorkspaceVisible = true;
  syncBlueprintFields();
  renderBlueprintWorkspace();
  renderCanvas();
  renderBlueprintList();
  markBlueprintSaved();
  writeRoute('blueprint', blueprintId);
}

function resetBlueprintEditor({ keepVisible = false } = {}) {
  state.currentBlueprint = createEmptyBlueprint();
  markBlueprintSaved();
  state.isBlueprintWorkspaceVisible = keepVisible;
  syncBlueprintFields();
  renderBlueprintWorkspace();
  renderCanvas();
  renderBlueprintList();
}

async function saveBlueprint() {
  if (savingBlueprint) throw new Error('Blueprint save already in progress.');
  savingBlueprint = true;
  try {
  if (isCurrentBlueprintLocked()) {
    throw new Error('Blueprint is locked because it is used by an existing lab');
  }

  state.currentBlueprint.name = blueprintNameInput.value.trim();
  state.currentBlueprint.description = blueprintDescriptionInput.value.trim();
  state.currentBlueprint.courseId = blueprintCourseIdInput?.value || '';
  state.currentBlueprint.windowsAdminPassword = blueprintWindowsAdminPasswordInput?.value ?? '';
  state.currentBlueprint.guestPasswordMode = blueprintGuestPasswordModeInput?.checked ? 'per-workstation' : 'shared';
  state.currentBlueprint.linuxDefaultUsername = blueprintLinuxDefaultUsernameInput?.value?.trim() || 'ubuntu';
  state.currentBlueprint.status = 'draft';

  if (!state.currentBlueprint.name) {
    blueprintNameInput.setCustomValidity('Enter a blueprint name.'); blueprintNameInput.reportValidity(); blueprintNameInput.setCustomValidity('');
    throw new Error('Blueprint name is required');
  }
  if (!state.currentBlueprint.vms.length) {
    throw new Error('A lab must contain at least one VM');
  }
  if (!state.currentBlueprint.courseId) {
    blueprintCourseIdInput.reportValidity();
    throw new Error('A module must be selected');
  }

  const payload = {
    name: state.currentBlueprint.name,
    description: state.currentBlueprint.description,
    status: state.currentBlueprint.status,
    courseId: state.currentBlueprint.courseId,
    windowsAdminPassword: state.currentBlueprint.windowsAdminPassword,
    guestPasswordMode: state.currentBlueprint.guestPasswordMode,
    linuxDefaultUsername: state.currentBlueprint.linuxDefaultUsername,
    vms: state.currentBlueprint.vms.map(vm => ({
      id: state.currentBlueprint.id ? vm.id : undefined,
      templateId: vm.templateId || vm.template?.id,
      name: vm.name.trim(),
      ipLastOctet: vm.ipLastOctet,
      config: sanitizeConfig(vm.config)
    }))
  };

  payload.vms.forEach(vm => {
    if (vm.config.customNameEnabled && !vm.name) {
      throw new Error(`VM ${payload.vms.indexOf(vm) + 1}: enter a hostname.`);
    }
    if (vm.ipLastOctet != null && (vm.ipLastOctet < 1 || vm.ipLastOctet > 254)) {
      throw new Error(`VM ${vm.name || payload.vms.indexOf(vm) + 1}: IP last octet must be between 1 and 254.`);
    }
  });

  const url = state.currentBlueprint.id
    ? `/api/blueprints/${state.currentBlueprint.id}`
    : '/api/blueprints';
  const method = state.currentBlueprint.id ? 'PUT' : 'POST';

  blueprintWorkspace.inert = true;
  const blueprint = await fetchJson(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  state.currentBlueprint = {
    id: blueprint.id,
    name: blueprint.name,
    description: blueprint.description || '',
    status: blueprint.status,
    courseId: blueprint.course?.id || '',
    windowsAdminPassword: blueprint.windowsAdminPassword || '',
    guestPasswordMode: blueprint.guestPasswordMode || 'shared',
    linuxDefaultUsername: blueprint.linuxDefaultUsername || 'ubuntu',
    deploymentCount: Number(blueprint.deploymentCount ?? 0),
    isLocked: Boolean(blueprint.isLocked),
    vms: blueprint.vms.map(vm => ({
      id: vm.id,
      templateId: vm.template.id,
      name: vm.name,
      ipLastOctet: vm.ipLastOctet ?? null,
      config: { customNameEnabled: true, ...(vm.config || {}) }
    }))
  };

  markBlueprintSaved();
  syncBlueprintFields();
  renderCanvas();
  await loadBlueprints();
  try {
    await refreshLifecycleLabs();
  } catch (error) {
    console.error('Unable to refresh lifecycle labs after saving blueprint', error);
  }
  showMessage(globalStatus, 'Blueprint saved.', 'success');
  } finally { savingBlueprint = false; blueprintWorkspace.inert = false; updateSaveStatus(); }
}

function sanitizeConfig(config) {
  return Object.fromEntries(
    Object.entries(config || {}).filter(([, value]) => value !== '' && value !== null && value !== undefined)
  );
}

function getModelBadge(name) {
  const parts = String(name || 'VM')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2);
  return parts.map(part => part[0]).join('').toUpperCase() || 'VM';
}

function getOsLabel(osType) {
  if (osType === 'windows11') return 'Windows 11';
  if (osType === 'windows-server') return 'Windows Server';
  if (osType === 'other') return 'Other';
  return 'Ubuntu';
}

function getLanguageLabel(language) {
  return String(language || 'en').trim().toUpperCase() === 'FR' ? 'FR' : 'EN';
}

function getOsLogo(osType) {
  if (osType === 'windows11') return '/assets/os-windows11.png';
  if (osType === 'windows-server') return '/assets/os-windows-server.png';
  if (osType === 'other') return '/assets/os-other.svg';
  return '/assets/os-ubuntu.png';
}

function getCustomizationIcon(key) {
  if (key === 'timezone') return uiIcon('clock');
  if (key === 'second-disk') return uiIcon('disk');
  if (key === 'name') return uiIcon('name');
  if (key === 'domain-controller') {
    return `<svg viewBox="0 0 24 24" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>
      <path d="M7 8h.01"/><path d="M11 8h6"/>
    </svg>`;
  }
  if (key === 'domain-member') {
    return `<svg viewBox="0 0 24 24" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
    </svg>`;
  }
  if (key === 'docker-install') return '<img src="/assets/customization-docker.svg" alt="" draggable="false">';
  return uiIcon('warning');
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeHtmlAttr(value) {
  return escapeHtml(value ?? '');
}

function fillSettingsForm(settings) {
  if (!terraformSettingsForm) return;
  Object.entries(settings).forEach(([key, value]) => {
    const field = terraformSettingsForm.elements[key];
    if (!field) return;
    if (field.type === 'checkbox') {
      field.checked = Boolean(value);
    } else {
      field.value = value ?? '';
    }
  });
}

function collectSettingsPayload() {
  if (!terraformSettingsForm) return {};
  const payload = {};
  Array.from(terraformSettingsForm.elements).forEach(element => {
    if (!element.name) return;
    if (element.type === 'checkbox') {
      payload[element.name] = element.checked;
      return;
    }
    if (element.type === 'number') {
      if (element.value === '') return;
      payload[element.name] = Number(element.value);
      return;
    }
    payload[element.name] = element.value;
  });
  return payload;
}

function formatStorageBytes(bytes) {
  if (bytes === null || bytes === undefined || !Number.isFinite(Number(bytes))) return '\u2014';
  const value = Math.max(0, Number(bytes));
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const exponent = value ? Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1) : 0;
  return (value / 1024 ** exponent).toLocaleString(undefined, { maximumFractionDigits: exponent ? 2 : 0 }) + ' ' + units[exponent];
}

let uploadedFilesLoading = false;
async function loadUploadedFiles() {
  if (!state.isAdmin || uploadedFilesLoading) return;
  const panel = document.getElementById('uploadedFilesPanel');
  if (!panel) return;
  const button = document.getElementById('refreshUploadedFilesButton');
  const status = document.getElementById('uploadedFilesStatus');
  const body = document.getElementById('uploadedFilesBody');
  uploadedFilesLoading = true;
  button.disabled = true;
  panel.setAttribute('aria-busy', 'true');
  status.textContent = 'Loading storage information...';
  status.style.color = '';
  try {
    const storage = await fetchJson('/api/maintenance/files');
    document.getElementById('uploadedFilesCount').textContent = storage.storedFileCount.toLocaleString();
    for (const [element, value] of [['uploadedFilesTotal', storage.totalBytes], ['uploadedFilesAvailable', storage.availableBytes], ['uploadedFilesCapacity', storage.capacityBytes]]) {
      const node = document.getElementById(element);
      node.textContent = formatStorageBytes(value);
      node.title = value.toLocaleString() + ' bytes';
    }
    body.innerHTML = storage.files.length ? storage.files.map(file => {
      const note = file.status === 'missing' ? 'Missing from storage' : file.status === 'unreferenced' ? 'Upload in progress or unlinked file' : '';
      const blueprint = file.blueprintName
        ? '<button type="button" class="btn btn-ghost" data-open-file-blueprint="' + escapeHtmlAttr(file.blueprintId) + '">' + escapeHtml(file.blueprintName) + '</button>'
        : '<span class="muted">No linked blueprint</span>';
      return '<tr><td>' + escapeHtml(file.name) + (note ? '<span class="muted file-note">' + note + '</span>' : '') + '</td><td>' + blueprint + '</td><td title="' + escapeHtmlAttr(file.size === null ? '' : file.size.toLocaleString() + ' bytes') + '">' + formatStorageBytes(file.size) + '</td></tr>';
    }).join('') : '<tr><td colspan="3" class="muted">No uploaded files.</td></tr>';
    body.querySelectorAll('[data-open-file-blueprint]').forEach(link => {
      link.addEventListener('click', async () => {
        try { await loadBlueprint(link.dataset.openFileBlueprint); setActiveView('blueprint'); }
        catch (error) { showMessage(globalStatus, error.message, 'danger'); }
      });
    });
    status.textContent = 'Updated ' + new Date().toLocaleTimeString();
  } catch (error) {
    status.textContent = 'Unable to load uploaded files: ' + error.message;
    status.style.color = 'var(--danger)';
  } finally {
    uploadedFilesLoading = false;
    button.disabled = false;
    panel.setAttribute('aria-busy', 'false');
  }
}

document.getElementById('refreshUploadedFilesButton')?.addEventListener('click', loadUploadedFiles);

let registryCacheLoading = false;
async function loadRegistryCache({ refresh = false } = {}) {
  const panel = document.getElementById('registryCachePanel');
  if (!state.isAdmin || !panel || registryCacheLoading) return;
  const button = document.getElementById('refreshRegistryCacheButton');
  const status = document.getElementById('registryCacheStatus');
  const body = document.getElementById('registryCacheBody');
  registryCacheLoading = true;
  button.disabled = true;
  panel.setAttribute('aria-busy', 'true');
  status.textContent = 'Loading cache information...';
  status.style.color = '';
  try {
    const cache = await fetchJson('/api/maintenance/registry-cache' + (refresh ? '?refresh=1' : ''));
    panel.hidden = !cache.configured;
    if (!cache.configured) return;
    const setValue = (id, text, title = '') => {
      const node = document.getElementById(id);
      node.textContent = text;
      node.title = title;
    };
    const bytes = value => (Number.isFinite(value) ? formatStorageBytes(value) : '—');
    const bytesTitle = value => (Number.isFinite(value) ? value.toLocaleString() + ' bytes' : '');
    const { proxy, storage } = cache;
    setValue('registryCacheImages', cache.imageCount.toLocaleString(), `${cache.tagCount.toLocaleString()} tag(s)`);
    setValue('registryCacheUsed', bytes(storage.usedBytes), bytesTitle(storage.usedBytes));
    setValue('registryCacheAvailable', bytes(storage.freeBytes),
      Number.isFinite(storage.totalBytes) ? `${formatStorageBytes(storage.totalBytes)} volume` : '');
    setValue('registryCacheHitRatio', proxy.layerHitRatio === null ? '—' : Math.round(proxy.layerHitRatio * 100) + ' %',
      `${proxy.hits.toLocaleString()} hit(s), ${proxy.misses.toLocaleString()} miss(es), ${proxy.requests.toLocaleString()} request(s)`);
    setValue('registryCachePulled', bytes(proxy.pulledFromHubBytes), bytesTitle(proxy.pulledFromHubBytes));
    setValue('registryCacheServed', bytes(proxy.servedBytes), bytesTitle(proxy.servedBytes));
    body.innerHTML = cache.images.length ? cache.images.map(image => {
      const name = image.repository.replace(/^library\//, '');
      const tags = image.tags.map(tag => '<span class="registry-cache-tag" title="' + escapeHtmlAttr(tag.digest + (tag.sizeBytes ? ' · ' + formatStorageBytes(tag.sizeBytes) : '')) + '">' + escapeHtml(tag.tag) + '</span>').join('');
      const platforms = [...new Set(image.tags.flatMap(tag => tag.platforms ?? []))];
      const expires = image.expiresAt ? new Date(image.expiresAt) : null;
      return '<tr><td title="' + escapeHtmlAttr(image.repository) + '">' + escapeHtml(name) + '</td>'
        + '<td><div class="registry-cache-tags">' + (tags || '<span class="muted">—</span>') + '</div></td>'
        + '<td>' + (platforms.length ? escapeHtml(platforms.join(', ')) : '<span class="muted">Manifest only</span>') + '</td>'
        + '<td>' + (expires ? escapeHtml(expires.toLocaleDateString()) : '—') + '</td>'
        + '<td title="' + escapeHtmlAttr(bytesTitle(image.sizeBytes)) + '">' + bytes(image.sizeBytes) + '</td></tr>';
    }).join('') : '<tr><td colspan="5" class="muted">No image in the cache yet.</td></tr>';
    status.textContent = cache.ok
      ? 'Updated ' + new Date(cache.collectedAt || Date.now()).toLocaleTimeString()
      : 'The cache registry does not respond: deployments pull directly from Docker Hub.';
    status.style.color = cache.ok ? '' : 'var(--danger)';
  } catch (error) {
    panel.hidden = false;
    status.textContent = 'Unable to load the Docker Hub cache: ' + error.message;
    status.style.color = 'var(--danger)';
  } finally {
    registryCacheLoading = false;
    button.disabled = false;
    panel.setAttribute('aria-busy', 'false');
  }
}

document.getElementById('refreshRegistryCacheButton')?.addEventListener('click', () => loadRegistryCache({ refresh: true }));

async function loadTerraformSettings() {
  if (!terraformSettingsForm || !terraformSettingsStatus) return;
  try {
    const settings = await fetchJson('/api/settings/terraform');
    state.terraformSettings = settings;
    fillSettingsForm(settings);
  } catch (error) {
    showMessage(terraformSettingsStatus, error.message, 'danger');
  }
}

function renderWorkers(workers) {
  if (!workers.length) {
    setHtmlIfChanged(workersContainer, '<p class="placeholder">No workers detected.</p>');
    return;
  }

  const html = workers
    .map(worker => {
      const action = worker.status === 'running' ? 'pause' : 'resume';
      const lastBeat = worker.lastHeartbeat ? new Date(worker.lastHeartbeat).toLocaleTimeString() : 'n/a';
      return `
        <article class="worker-card">
          <div class="worker-top">
            <div>
              <strong>${escapeHtml(worker.name)}</strong>
              <p class="muted">Heartbeat: ${escapeHtml(lastBeat)}</p>
            </div>
            <span class="status-dot" data-state="${worker.status === 'running' ? 'running' : worker.status === 'paused' ? 'paused' : 'unknown'}"></span>
          </div>
          <div class="inline-actions">
            <span class="pill">${escapeHtml(worker.status || 'unknown')}</span>
            <button class="btn btn-ghost worker-toggle" data-worker="${worker.name}" data-action="${action}" type="button">${action}</button>
          </div>
        </article>
      `;
    })
    .join('');

  if (!setHtmlIfChanged(workersContainer, html)) return;
  workersContainer.querySelectorAll('.worker-toggle').forEach(button => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await fetchJson('/api/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            worker: button.dataset.worker,
            action: button.dataset.action
          })
        });
        await refreshWorkers();
      } catch (error) {
        showMessage(terraformStatus, error.message, 'danger');
      } finally {
        button.disabled = false;
      }
    });
  });
}

async function refreshQueues() {
  try {
    const queues = await fetchJson('/api/queues');
    setHtmlIfChanged(queueTableBody, queues
      .map(
        queue => `
          <tr>
            <td>${escapeHtml(queue.name)}</td>
            <td>${queue.waiting ?? 0}</td>
            <td>${queue.active ?? 0}</td>
            <td>${queue.delayed ?? 0}</td>
            <td>${queue.completed ?? 0}</td>
            <td>${queue.failed ?? 0}</td>
          </tr>
        `
      )
      .join(''));
  } catch {
    setHtmlIfChanged(queueTableBody, '<tr><td colspan="6">Unable to load queues.</td></tr>');
  }
}

function formatDuration(durationMs) {
  if (durationMs == null) return 'n/a';
  if (durationMs < 1000) return `${durationMs} ms`;
  const totalSeconds = Math.floor(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

function formatJobDetail(job) {
  if (job.failedReason) return job.failedReason;
  if (job.runId) return job.runId;
  return '-';
}

function formatAssociatedLab(job) {
  const label = String(job.associatedLab ?? 'n/a');
  if (job.deploymentNumber == null) {
    return label;
  }
  return `#${job.deploymentNumber} ${label}`;
}

// Latest list of /api/jobs: the "View details" buttons read it, as they are not re-bound
// when the table markup did not change.
let latestJobs = [];
async function refreshJobs() {
  if (!jobsTableBody) return;
  try {
    const jobs = await fetchJson('/api/jobs');
    latestJobs = jobs;
    if (!jobs.length) {
      setHtmlIfChanged(jobsTableBody, '<tr><td colspan="8">No jobs yet.</td></tr>');
      return;
    }

    const html = jobs
      .filter(job => matchesSearch(filterValue('jobSearch'), job.id, job.associatedLab, job.failedReason) && (!filterValue('jobStatusFilter') || job.state === filterValue('jobStatusFilter')) && (!filterValue('jobActionFilter') || job.action === filterValue('jobActionFilter')))
      .map(
        job => `
          <tr>
            <td>#${escapeHtml(job.id)}</td>
            <td>${escapeHtml(job.queue)}</td>
            <td>${escapeHtml(job.state ?? 'unknown')}</td>
            <td>${job.deploymentId ? `<a href="#/lifecycle/${encodeURIComponent(job.deploymentId)}">${escapeHtml(formatAssociatedLab(job))}</a>` : escapeHtml(formatAssociatedLab(job))}</td>
            <td>${escapeHtml(job.action ?? job.name ?? 'n/a')}</td>
            <td>${escapeHtml(formatDuration(job.durationMs))}</td>
            <td>${escapeHtml(job.createdAt ? new Date(job.createdAt).toLocaleString() : 'n/a')}</td>
            <td><button class="btn btn-ghost job-details" type="button" data-job-id="${escapeHtmlAttr(job.id)}" data-queue="${escapeHtmlAttr(job.queue)}">View details</button></td>
          </tr>
        `
      )
      .join('');
    if (!setHtmlIfChanged(jobsTableBody, html || '<tr><td colspan="8">No jobs match these filters.</td></tr>')) return;
    jobsTableBody.querySelectorAll('.job-details').forEach(button => button.addEventListener('click', () => {
      const job = latestJobs.find(j => j.id === button.dataset.jobId && j.queue === button.dataset.queue);
      const dialog = document.createElement('dialog'); dialog.className = 'modal-dialog job-dialog'; dialog.setAttribute('aria-label', 'Job details');
      const card = document.createElement('div'); card.className = 'modal-card';
      const heading = document.createElement('h2'); heading.textContent = 'Job #' + job.id + ' · ' + job.state;
      const output = document.createElement('pre'); output.tabIndex = 0; output.textContent = [formatAssociatedLab(job), job.action, job.createdAt, job.failedReason || formatJobDetail(job)].join('\n');
      const copy = document.createElement('button'); copy.className = 'btn'; copy.textContent = 'Copy details'; copy.onclick = async () => { try { await navigator.clipboard.writeText(output.textContent); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select and copy the text above'; } };
      const close = document.createElement('button'); close.className = 'btn'; close.textContent = 'Close'; close.onclick = () => dialog.close();
      card.append(heading, output, copy, close); dialog.append(card); document.body.append(dialog); dialog.addEventListener('close', () => dialog.remove()); dialog.showModal();
    }));
  } catch {
    setHtmlIfChanged(jobsTableBody, '<tr><td colspan="8">Unable to load jobs.</td></tr>');
  }
}

async function refreshWorkers() {
  try {
    const workers = await fetchJson('/api/workers');
    renderWorkers(workers);
  } catch {
    setHtmlIfChanged(workersContainer, '<p class="placeholder">Unable to load workers.</p>');
  }
}

navButtons.forEach(button => {
  button.addEventListener('click', () => {
    setActiveView(button.dataset.view);
  });
});


document.getElementById('dashGotoModels')?.addEventListener('click', () => setActiveView('models'));

showOnlyMyLabsToggle?.addEventListener('change', () => {
  state.showOnlyMyLabs = Boolean(showOnlyMyLabsToggle.checked);
  renderLifecycleLabs();
});

[blueprintNameInput, blueprintDescriptionInput, blueprintCourseIdInput, blueprintWindowsAdminPasswordInput, blueprintLinuxDefaultUsernameInput].forEach(input => {
  input.addEventListener('input', () => {
    if (isCurrentBlueprintLocked()) return;
    state.currentBlueprint.name = blueprintNameInput.value;
    state.currentBlueprint.description = blueprintDescriptionInput.value;
    state.currentBlueprint.courseId = blueprintCourseIdInput?.value || '';
    state.currentBlueprint.windowsAdminPassword = blueprintWindowsAdminPasswordInput?.value ?? '';
    state.currentBlueprint.linuxDefaultUsername = blueprintLinuxDefaultUsernameInput?.value?.trim() || 'ubuntu';
    state.currentBlueprint.status = 'draft';
    renderBlueprintList();
  });
});

templateForm.addEventListener('change', event => {
  if (event.target?.name === 'osType' || event.target?.name === 'poolEnabled') syncTemplatePoolFieldset();
});

templateForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (templateForm.dataset.busy) return;
  templateForm.dataset.busy = 'true';
  const submitButton = templateForm.querySelector('button[type="submit"]');
  submitButton.disabled = true; submitButton.setAttribute('aria-busy', 'true');
  const form = new FormData(templateForm);
  const editingTemplateId = state.editingTemplateId;
  const payload = {
    name: String(form.get('name') || '').trim(),
    description: String(form.get('description') || '').trim(),
    osType: String(form.get('osType') || 'ubuntu'),
    language: String(form.get('language') || 'en').trim().toLowerCase(),
    proxmoxTemplateVmid: Number(form.get('proxmoxTemplateVmid') || 0),
    fullClone: form.get('fullClone') === 'on'
  };

  const isWindows = ['windows11', 'windows-server'].includes(payload.osType);
  const previousPool = state.templates.find(item => item.id === editingTemplateId)?.windowsPool ?? null;
  const pool = { enabled: isWindows && form.get('poolEnabled') === 'on', readyTarget: Math.max(0, Number(templateForm.elements.poolReadyTarget.value || 0)) };
  if (!pool.enabled) pool.readyTarget = previousPool?.readyTarget ?? 0;
  const poolChanged = isWindows
    ? (pool.enabled !== Boolean(previousPool?.enabled) || (pool.enabled && pool.readyTarget !== (previousPool?.readyTarget ?? 0)))
    : false;
  if (poolChanged && previousPool?.enabled && !pool.enabled &&
      !await confirmAction('Disable the Windows pool?', 'The prepared VMs of this template will be destroyed. VMs already in labs are not affected.', 'Disable pool')) {
    delete templateForm.dataset.busy; submitButton.disabled = false; submitButton.removeAttribute('aria-busy');
    return;
  }

  try {
    const saved = await fetchJson(editingTemplateId ? `/api/templates/${editingTemplateId}` : '/api/templates', {
      method: editingTemplateId ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    let poolMessage = '';
    if (poolChanged) {
      try {
        await fetchJson(`/api/templates/${saved?.id ?? editingTemplateId}/windows-pool`, {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pool)
        });
        poolMessage = pool.enabled ? ` Windows pool enabled (${pool.readyTarget} VM(s) kept ready).` : ' Windows pool disabled.';
      } catch (error) {
        poolMessage = ` Windows pool not changed: ${error.message}`;
      }
    }
    resetTemplateForm();
    await loadTemplates();
    showMessage(globalStatus, `${editingTemplateId ? 'VM template updated.' : 'VM template created.'}${poolMessage}`, poolMessage.includes('not changed') ? 'warning' : 'success');
  } catch (error) {
    showMessage(globalStatus, error.message, 'danger');
  } finally { delete templateForm.dataset.busy; submitButton.disabled = false; submitButton.removeAttribute('aria-busy'); }
});

cancelTemplateEditButton?.addEventListener('click', () => {
  resetTemplateForm();
});

newTemplateButton?.addEventListener('click', () => {
  resetTemplateForm({ keepVisible: true });
  templateForm.elements.name?.focus();
});
// Escape / closing the dialog: same as Cancel (the editor state follows the dialog).
templateEditorPanel?.addEventListener('close', () => {
  if (state.isTemplateEditorVisible) resetTemplateForm();
});
templateEditorPanel?.addEventListener('cancel', event => {
  if (templateForm.dataset.busy) event.preventDefault();
});
document.getElementById('templateSearch')?.addEventListener('input', renderModelList);
document.getElementById('templateOsFilter')?.addEventListener('change', renderModelList);

newClassroomButton?.addEventListener('click', () => {
  resetClassroomForm({ keepVisible: true });
  classroomForm?.elements.name?.focus();
});
// Escape / closing the dialog: same as Cancel (the editor state follows the dialog).
classroomEditorPanel?.addEventListener('close', () => {
  if (state.isClassroomEditorVisible) resetClassroomForm();
});
classroomEditorPanel?.addEventListener('cancel', event => {
  if (classroomForm?.dataset.busy) event.preventDefault();
});
document.getElementById('classroomSearch')?.addEventListener('input', renderClassrooms);

classroomStartingSubnetInput?.addEventListener('input', () => {
  if (!classroomNetworkGatewayInput) return;
  if (classroomNetworkGatewayInput.dataset.autoDerived !== 'false') {
    classroomNetworkGatewayInput.value = deriveGatewayFromSubnet(classroomStartingSubnetInput.value);
    classroomNetworkGatewayInput.dataset.autoDerived = 'true';
  }
});

classroomNetworkGatewayInput?.addEventListener('input', () => {
  classroomNetworkGatewayInput.dataset.autoDerived = 'false';
});

cancelClassroomEditButton?.addEventListener('click', () => {
  resetClassroomForm();
});

classroomForm?.addEventListener('submit', async event => {
  event.preventDefault();
  if (classroomForm.dataset.busy) return;
  classroomForm.dataset.busy = 'true';
  const submitButton = classroomForm.querySelector('button[type="submit"]');
  submitButton.disabled = true; submitButton.setAttribute('aria-busy', 'true');
  const form = new FormData(classroomForm);
  const editingClassroomId = state.editingClassroomId;
  const payload = {
    name: String(form.get('name') || '').trim(),
    workstationCount: Number(form.get('workstationCount') || 0),
    startingVlan: Number(form.get('startingVlan') || 0),
    startingSubnet: String(form.get('startingSubnet') || '').trim(),
    networkGateway: String(form.get('networkGateway') || '').trim(),
    networkVlanMask: String(form.get('networkVlanMask') || '/24'),
    incrementVlan: true
  };

  try {
    await fetchJson(editingClassroomId ? `/api/classrooms/${editingClassroomId}` : '/api/classrooms', {
      method: editingClassroomId ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    resetClassroomForm();
    await loadClassrooms();
    showMessage(globalStatus, editingClassroomId ? 'Classroom updated.' : 'Classroom created.', 'success');
  } catch (error) {
    showMessage(globalStatus, error.message, 'danger');
  } finally { delete classroomForm.dataset.busy; submitButton.disabled = false; submitButton.removeAttribute('aria-busy'); }
});

function openModuleDialog(course = null) {
  if (courseSubmitButton.disabled) return;
  editingCourseId = course?.id || null;
  courseForm.reset();
  courseForm.elements.courseNumber.value = course?.courseNumber || '';
  courseForm.elements.description.value = course?.description || '';
  courseSubmitButton.textContent = course ? 'Save module' : 'Add module';
  document.getElementById('moduleDialogTitle').textContent = course ? 'Edit module' : 'Add module';
  document.getElementById('moduleFormError').hidden = true;
  document.getElementById('cancelCourseEdit').hidden = false;
  document.getElementById('moduleDialog').showModal();
  courseForm.elements.courseNumber.focus();
}
document.getElementById('newModuleButton')?.addEventListener('click', () => openModuleDialog());
document.getElementById('moduleSearch')?.addEventListener('input', renderCourses);
document.getElementById('moduleDialog')?.addEventListener('cancel', event => {
  if (courseSubmitButton.disabled) event.preventDefault();
});

courseForm?.addEventListener('submit', async event => {
  event.preventDefault();
  if (courseSubmitButton.disabled || !courseForm.reportValidity()) return;
  document.getElementById('moduleFormError').hidden = true;
  const form = new FormData(courseForm);
  const payload = {
    courseNumber: Number(form.get('courseNumber') || 0),
    description: String(form.get('description') || '').trim()
  };

  if (courseSubmitButton) {
    courseSubmitButton.disabled = true;
  }

  try {
    await fetchJson(editingCourseId ? `/api/courses/${editingCourseId}` : '/api/courses', {
      method: editingCourseId ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    document.getElementById('moduleDialog').close();
    courseForm.reset();
    editingCourseId = null; courseSubmitButton.textContent = 'Add module'; document.getElementById('cancelCourseEdit').hidden = true;
    await Promise.all([loadCourses(), loadBlueprints(), refreshLifecycleLabs()]);
    showMessage(globalStatus, 'Module saved.', 'success');
  } catch (error) {
    if (document.getElementById('moduleDialog').open) {
      const errorNode = document.getElementById('moduleFormError');
      errorNode.textContent = error.message;
      errorNode.hidden = false;
    } else showMessage(globalStatus, error.message, 'danger');
  } finally {
    if (courseSubmitButton) {
      courseSubmitButton.disabled = false;
    }
  }
});

deploymentBlueprintSelect?.addEventListener('change', updateDeploymentEstimate);
const deployLabDialog = document.getElementById('deployLabDialog');
const deploymentDialogError = document.getElementById('deploymentDialogError');
const deploymentTestMode = document.getElementById('deploymentTestMode');
deploymentTestMode.addEventListener('change', updateDeploymentEstimate);
let pendingDeploymentId = null;
function openDeployLabDialog({ blueprintId = '', classroomId = '' } = {}) {
  if (deploymentForm.dataset.busy) return;
  pendingDeploymentId = null;
  deploymentTestMode.checked = false;
  deploymentTestMode.disabled = false;
  renderDeploymentSelectors();
  deploymentBlueprintSelect.disabled = false;
  deploymentClassroomSelect.disabled = false;
  deploymentBlueprintSelect.value = blueprintId;
  deploymentClassroomSelect.value = classroomId;
  updateDeploymentEstimate();
  deploymentDialogError.hidden = true;
  deployLabDialog.showModal();
  (blueprintId ? deploymentClassroomSelect : deploymentBlueprintSelect).focus();
}
document.getElementById('openDeployLabButton')?.addEventListener('click', () => openDeployLabDialog());
document.getElementById('closeDeployLabButton')?.addEventListener('click', () => {
  if (!deploymentForm.dataset.busy) deployLabDialog.close();
});
deployLabDialog?.addEventListener('cancel', event => {
  if (deploymentForm.dataset.busy) event.preventDefault();
});

deploymentForm?.addEventListener('submit', async event => {
  event.preventDefault();
  if (deploymentForm.dataset.busy || !deploymentForm.reportValidity()) return;
  deploymentForm.dataset.busy = 'true';
  const submitButton = deploymentForm.querySelector('button[type="submit"]');
  submitButton.disabled = true; submitButton.setAttribute('aria-busy', 'true');
  const payload = {
    blueprintId: deploymentBlueprintSelect.value,
    classroomId: deploymentClassroomSelect.value,
    testMode: deploymentTestMode.checked
  };
  deploymentBlueprintSelect.disabled = true;
  deploymentClassroomSelect.disabled = true;
  deploymentTestMode.disabled = true;
  deploymentDialogError.hidden = true;

  try {
    const conflicting = state.deployments.find(d => d.id !== pendingDeploymentId && d.classroom?.id === payload.classroomId && DEPLOY_ACTIVE_STATUSES.includes(d.status));
    if (conflicting && !await promptDeploymentConflict(conflicting)) return;
    if (!pendingDeploymentId) {
      const result = await fetchJson('/api/lifecycle/deployments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      pendingDeploymentId = result.deployment.id;
    }
    const deployResult = await fetchJson(`/api/lifecycle/deployments/${encodeURIComponent(pendingDeploymentId)}/deploy`, { method: 'POST' });
    deployLabDialog.close();
    pendingDeploymentId = null;
    await setActiveView('lifecycle');
    if (state.isAdmin) {
      await loadTeachers();
    }
    await refreshLifecycleLabs();
    await loadBlueprints();
    showMessage(globalStatus, labActionQueuedMessage('deploy', deployResult?.jobId), 'success');
  } catch (error) {
    if (deployLabDialog.open) {
      deploymentDialogError.textContent = error.message;
      deploymentDialogError.hidden = false;
    } else showMessage(globalStatus, error.message, 'danger');
  } finally {
    delete deploymentForm.dataset.busy; submitButton.disabled = false; submitButton.removeAttribute('aria-busy');
    deploymentBlueprintSelect.disabled = Boolean(pendingDeploymentId);
    deploymentClassroomSelect.disabled = Boolean(pendingDeploymentId);
    deploymentTestMode.disabled = Boolean(pendingDeploymentId);
  }
});

newBlueprintButton.addEventListener('click', async () => {
  if (!await guardBlueprintChanges()) return;
  writeRoute('blueprint');
  resetBlueprintEditor({ keepVisible: true });
});

saveBlueprintButton.addEventListener('click', async () => {
  saveBlueprintButton.disabled = true;
  try {
    await saveBlueprint();
  } catch (error) {
    showMessage(globalStatus, error.message, 'danger');
  } finally {
    saveBlueprintButton.disabled = isCurrentBlueprintLocked();
  }
});

dropzone.addEventListener('dragover', event => {
  if (isCurrentBlueprintLocked()) {
    dropzone.classList.remove('dragover');
    return;
  }
  event.preventDefault();
  dropzone.classList.toggle('dragover', getDragItemType(event.dataTransfer) === 'template');
});

dropzone.addEventListener('dragleave', () => {
  dropzone.classList.remove('dragover');
});

dropzone.addEventListener('drop', event => {
  event.preventDefault();
  dropzone.classList.remove('dragover');
  if (isCurrentBlueprintLocked()) {
    activeDragItem = null;
    return;
  }
  const itemType = getDragItemType(event.dataTransfer);
  if (itemType !== 'template') {
    return;
  }
  const templateId =
    activeDragItem?.type === 'template'
      ? activeDragItem.value
      : event.dataTransfer.getData('text/plain');
  activeDragItem = null;
  addVmFromTemplate(templateId);
});

terraformSettingsForm?.addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await fetchJson('/api/settings/terraform', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(collectSettingsPayload())
    });
    showMessage(terraformSettingsStatus, 'Settings saved.', 'success');
    await loadTerraformSettings();
  } catch (error) {
    showMessage(terraformSettingsStatus, error.message, 'danger');
  }
});

refreshLabsStateButton?.addEventListener('click', async () => {
  refreshLabsStateButton.disabled = true;
  try {
    await fetchJson('/api/lifecycle/deployments/refresh-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    await refreshLifecycleLabs();
    showMessage(globalStatus, 'Labs state refreshed.', 'success');
  } catch (error) {
    showMessage(globalStatus, error.message, 'danger');
  } finally {
    refreshLabsStateButton.disabled = false;
  }
});

// ── Site-wide announcement banner ──────────────────────────────
function renderSiteAnnouncement(announcement) {
  const banner = document.getElementById('siteAnnouncement');
  const text = document.getElementById('siteAnnouncementText');
  if (!banner || !text) return;
  if (!announcement?.message) { banner.hidden = true; text.textContent = ''; return; }
  banner.dataset.level = announcement.level || 'info';
  banner.setAttribute('role', announcement.level === 'danger' ? 'alert' : 'status');
  text.textContent = announcement.message;
  banner.hidden = false;
}

async function loadSiteAnnouncement() {
  try {
    const payload = await fetchJson('/api/announcement');
    renderSiteAnnouncement(payload?.announcement ?? null);
  } catch {
    // Keep the current banner: a transient error must not hide an announced outage.
  }
}

function toDatetimeLocal(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function fillAnnouncementForm(announcement) {
  document.getElementById('announcementEnabled').checked = Boolean(announcement?.enabled);
  document.getElementById('announcementLevel').value = announcement?.level || 'info';
  document.getElementById('announcementMessage').value = announcement?.message || '';
  document.getElementById('announcementEndsAt').value = toDatetimeLocal(announcement?.endsAt);
  const meta = document.getElementById('announcementMeta');
  const expired = announcement?.enabled && announcement.endsAt && new Date(announcement.endsAt) <= new Date();
  meta.textContent = announcement?.updatedAt
    ? `Last change ${new Date(announcement.updatedAt).toLocaleString()}${announcement.updatedBy ? ` by ${announcement.updatedBy}` : ''}${expired ? ' · end time passed, banner hidden' : ''}`
    : '';
}

async function loadAnnouncementSettings() {
  if (!state.isAdmin || !document.getElementById('announcementForm')) return;
  try {
    fillAnnouncementForm(await fetchJson('/api/settings/announcement'));
  } catch (error) {
    showMessage(document.getElementById('announcementStatus'), error.message, 'danger');
  }
}

document.getElementById('announcementForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  const button = document.getElementById('announcementSaveButton');
  const status = document.getElementById('announcementStatus');
  const endsAtValue = document.getElementById('announcementEndsAt').value;
  const endsAt = endsAtValue ? new Date(endsAtValue) : null;
  if (endsAt && Number.isNaN(endsAt.getTime())) { showMessage(status, 'End time is not a valid date.', 'danger'); return; }
  const body = {
    enabled: document.getElementById('announcementEnabled').checked,
    level: document.getElementById('announcementLevel').value,
    message: document.getElementById('announcementMessage').value,
    endsAt: endsAt ? endsAt.toISOString() : null
  };
  button.disabled = true;
  try {
    const saved = await fetchJson('/api/settings/announcement', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    fillAnnouncementForm(saved);
    await loadSiteAnnouncement();
    showMessage(status, saved.enabled ? 'Banner saved and shown to every user.' : 'Banner saved (hidden).', 'success');
  } catch (error) {
    showMessage(status, error.message, 'danger');
  } finally {
    button.disabled = false;
  }
});

document.getElementById('labUsageForm')?.addEventListener('submit', async event => {
  event.preventDefault();
  const button = document.getElementById('labUsageSaveButton');
  const status = document.getElementById('labUsageStatus');
  const days = Number(document.getElementById('labUsageForgottenDays').value);
  if (!Number.isInteger(days) || days < 1 || days > 30) { showMessage(status, 'Enter a whole number of days between 1 and 30.', 'danger'); return; }
  button.disabled = true;
  try {
    state.labUsageSettings = await fetchJson('/api/settings/lab-usage', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forgottenAfterDays: days })
    });
    await loadLabUsageSettings();
    renderLifecycleLabs();
    renderDashboard();
    showMessage(status, `Saved: a running lab is flagged after ${days} day${days !== 1 ? 's' : ''}.`, 'success');
  } catch (error) {
    showMessage(status, error.message, 'danger');
  } finally {
    button.disabled = false;
  }
});

clearJobHistoryButton?.addEventListener('click', async () => {
  if (!await confirmAction('Clear finished job history?', 'Completed and failed jobs will be deleted. Their customization checkpoints will no longer be available for resume. Active and queued jobs are preserved.', 'Clear history')) return;
  clearJobHistoryButton.disabled = true;
  try {
    await fetchJson('/api/jobs/clear-history', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    await Promise.all([refreshQueues(), refreshJobs()]);
    showMessage(globalStatus, 'Finished job history cleared.', 'success');
  } catch (error) {
    showMessage(globalStatus, error.message, 'danger');
  } finally {
    clearJobHistoryButton.disabled = false;
  }
});

cleanOrphanedDisksButton?.addEventListener('click', async () => {
  const targetStatus = dangerZoneStatus || globalStatus;
  const confirmed = await confirmAction('Clean orphaned disks?', 'This permanently deletes unreferenced disks from the configured Ceph pool.', 'Delete orphaned disks');
  if (!confirmed) return;

  const originalButtonContent = cleanOrphanedDisksButton.innerHTML;
  cleanOrphanedDisksButton.disabled = true;
  cleanOrphanedDisksButton.setAttribute('aria-busy', 'true');
  cleanOrphanedDisksButton.innerHTML = '<span class="loading-spinner" aria-hidden="true"></span> Cleaning...';
  showMessage(targetStatus, 'Cleaning orphaned disks...', 'success', 300000);
  try {
    const result = await fetchJson('/api/settings/clean-orphaned-disks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    });
    const deletedCount = Array.isArray(result.deletedVolumes) ? result.deletedVolumes.length : 0;
    const skippedCount = Array.isArray(result.skippedVolumes) ? result.skippedVolumes.length : 0;
    const cleanupErrors = Array.isArray(result.errors) ? result.errors : [];
    showMessage(
      targetStatus,
      cleanupErrors.length
        ? `Cleanup incomplete: ${deletedCount} deleted; ${skippedCount} ignored. ${cleanupErrors.map(error => `${error.node}: ${error.reason}`).join('; ')}`
        : deletedCount === 0 && skippedCount === 0
        ? 'No orphaned disks found.'
        : `Deleted ${deletedCount} orphaned disk${deletedCount === 1 ? '' : 's'}; ignored ${skippedCount}.`,
      cleanupErrors.length ? 'danger' : 'success',
      cleanupErrors.length ? 30000 : 8000
    );
  } catch (error) {
    showMessage(targetStatus, error.message, 'danger', 10000);
  } finally {
    cleanOrphanedDisksButton.innerHTML = originalButtonContent;
    cleanOrphanedDisksButton.removeAttribute('aria-busy');
    cleanOrphanedDisksButton.disabled = false;
  }
});

closeDeploymentDetailsButton?.addEventListener('click', () => {
  deploymentDetailsDialog.close();
});

deploymentDetailsDialog?.addEventListener('cancel', event => {
  event.preventDefault();
  deploymentDetailsDialog.close();
});

deploymentDetailsDialog?.addEventListener('close', () => {
  // A queued close event from navigation must not clear a newly opened lab.
  if (deploymentDetailsDialog.open) return;
  const wasShowingLab = Boolean(state.activeDeploymentDetailsId);
  state.activeDeploymentDetailsId = null;
  downloadDeploymentCsvButton?.removeAttribute('href');
  if (wasShowingLab && activeView === 'lifecycle') writeRoute('lifecycle');
});

vmCustomizationForm?.addEventListener('submit', event => {
  event.preventDefault();
  if (!pendingVmCustomization) return;
  const value = String(vmCustomizationValueInput?.value ?? '').trim();
  if (!value) {
    vmCustomizationValueInput?.focus();
    return;
  }
  pendingVmCustomization.onSubmit(value);
  pendingVmCustomization.resolve(true);
  pendingVmCustomization = null;
  vmCustomizationDialog?.close();
});

vmCustomizationCancelButton?.addEventListener('click', () => {
  if (pendingVmCustomization?.resolve) {
    pendingVmCustomization.resolve(false);
  }
  pendingVmCustomization = null;
  vmCustomizationDialog?.close();
});

vmCustomizationDialog?.addEventListener('close', () => {
  if (pendingVmCustomization?.resolve) {
    pendingVmCustomization.resolve(false);
  }
  pendingVmCustomization = null;
});

vmIpForm?.addEventListener('submit', event => {
  event.preventDefault();
  if (!pendingVmIpPrompt || !vmIpValueInput) return;

  const ipLastOctet = parseIpLastOctet(vmIpValueInput.value);

  if (ipLastOctet == null) {
    if (vmIpHelp) {
      vmIpHelp.textContent = 'Enter a number between 1 and 254.';
    }
    vmIpValueInput.focus();
    return;
  }

  pendingVmIpPrompt.resolve(ipLastOctet);
  pendingVmIpPrompt = null;
  vmIpDialog?.close();
});

vmIpCancelButton?.addEventListener('click', () => {
  if (pendingVmIpPrompt?.resolve) {
    pendingVmIpPrompt.resolve(null);
  }
  pendingVmIpPrompt = null;
  vmIpDialog?.close();
});

vmIpDialog?.addEventListener('close', () => {
  if (pendingVmIpPrompt?.resolve) {
    pendingVmIpPrompt.resolve(null);
  }
  pendingVmIpPrompt = null;
});

vmTimezoneForm?.addEventListener('submit', event => {
  event.preventDefault();
  if (!pendingVmTimezonePrompt || !vmTimezoneValueSelect) return;

  const vm = state.currentBlueprint.vms.find(item => item.id === pendingVmTimezonePrompt.vmId);
  const template = state.templates.find(item => item.id === vm?.templateId);
  const fallbackTimezone = ['windows11', 'windows-server'].includes(String(template?.osType || ''))
    ? DEFAULT_WINDOWS_TIMEZONE
    : DEFAULT_LINUX_TIMEZONE;
  const timezone = String(vmTimezoneValueSelect.value || fallbackTimezone).trim() || fallbackTimezone;
  updateVm(pendingVmTimezonePrompt.vmId, vm => {
    vm.config.timezone = timezone;
  });
  renderCanvas();
  pendingVmTimezonePrompt.resolve(true);
  pendingVmTimezonePrompt = null;
  vmTimezoneDialog?.close();
});

vmTimezoneCancelButton?.addEventListener('click', () => {
  if (pendingVmTimezonePrompt?.resolve) {
    pendingVmTimezonePrompt.resolve(false);
  }
  pendingVmTimezonePrompt = null;
  vmTimezoneDialog?.close();
});

vmTimezoneDialog?.addEventListener('close', () => {
  if (pendingVmTimezonePrompt?.resolve) {
    pendingVmTimezonePrompt.resolve(false);
  }
  pendingVmTimezonePrompt = null;
});

let activeView = 'dashboard';
let savedBlueprintFingerprint = blueprintFingerprint(state.currentBlueprint);
let routeReady = false;
let routeBusy = false;
let savingBlueprint = false;
let editingCourseId = null;

function filterValue(id) { return document.getElementById(id)?.value || ''; }
function isBlueprintDirty() { return blueprintFingerprint(state.currentBlueprint) !== savedBlueprintFingerprint; }
function markBlueprintSaved() {
  savedBlueprintFingerprint = blueprintFingerprint(state.currentBlueprint);
  updateSaveStatus();
  updatePageHeader(); // the editor title shows the saved name
}
function updateSaveStatus() {
  const el = document.getElementById('blueprintSaveStatus');
  if (el) el.textContent = isBlueprintDirty() ? 'Unsaved changes' : 'All changes saved';
}

function chooseAction(title, message, choices) {
  if (document.querySelector('.confirmation-dialog')) return Promise.resolve('cancel');
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'modal-dialog confirmation-dialog';
    dialog.setAttribute('aria-labelledby', 'confirmationTitle');
    dialog.setAttribute('aria-describedby', 'confirmationMessage');
    dialog.innerHTML = '<form method="dialog" class="modal-card"><h2 id="confirmationTitle"></h2><p id="confirmationMessage"></p><div class="inline-actions"></div></form>';
    dialog.querySelector('h2').textContent = title;
    dialog.querySelector('p').textContent = message;
    for (const [value, label, style] of choices) {
      const button = document.createElement('button');
      button.type = 'submit'; button.value = value; button.textContent = label;
      button.className = `btn ${style || 'btn-secondary'}`;
      dialog.querySelector('.inline-actions').append(button);
    }
    dialog.addEventListener('close', () => { const result = dialog.returnValue; dialog.remove(); resolve(result); }, { once: true });
    document.body.append(dialog); dialog.showModal();
  });
}
async function confirmAction(title, message, label = 'Continue') {
  return await chooseAction(title, message, [['cancel', 'Cancel'], ['confirm', label, 'btn-danger']]) === 'confirm';
}
async function guardBlueprintChanges() {
  if (savingBlueprint) return false;
  if (!isBlueprintDirty()) return true;
  const choice = await chooseAction('Unsaved blueprint changes', 'Save your changes before leaving this blueprint?', [
    ['cancel', 'Stay here'], ['discard', 'Discard changes', 'btn-danger'], ['save', 'Save changes', 'btn-primary']
  ]);
  if (choice === 'discard') { resetBlueprintEditor(); return true; }
  if (choice !== 'save') return false;
  try { await saveBlueprint(); return true; }
  catch (error) { showMessage(globalStatus, error.message, 'danger'); return false; }
}
async function confirmLabAction(deployment, action) {
  if (!deployment) return false;
  const context = `${deployment.blueprint.name} — ${deployment.classroom.name}, lab #${deployment.deploymentNumber}, ${deployment.totalVmCount} VMs.`;
  if (action === 'destroy') return confirmAction('Delete lab VMs?', `${context} All VM data will be permanently deleted, then the lab is removed from the list. The blueprint is kept.`, 'Delete lab VMs');
  if (action === 'stop') return confirmAction('Stop lab?', `${context} Running sessions will be interrupted.`, 'Stop lab');
  if (action === 'cancel-pool-wait') return await chooseAction('Cancel deployment?', `${context} The lab is waiting for ready Windows VMs. Cancelling stops the deployment; the lab can be deployed again later.`, [['cancel', 'Keep waiting'], ['confirm', 'Cancel deployment', 'btn-danger']]) === 'confirm';
  return await chooseAction('Deploy lab?', `${context} ${deployment.testMode ? 'Only the first workplace will be deployed (test mode).' : 'The blueprint will be deployed to every workplace.'}`, [['cancel', 'Cancel'], ['confirm', 'Deploy lab', 'btn-primary']]) === 'confirm';
}

function writeRoute(view, id = '') {
  if (!routeReady || routeBusy) return;
  const hash = `#/${view}${id ? '/' + encodeURIComponent(id) : ''}`;
  if (location.hash !== hash) history.pushState(null, '', hash);
}
async function readRoute() {
  if (routeBusy) return;
  routeBusy = true;
  const oldView = activeView;
  const oldId = state.activeDeploymentDetailsId || (state.isBlueprintWorkspaceVisible ? state.currentBlueprint.id : '');
  try {
    const [view = 'dashboard', encodedId] = location.hash.replace(/^#\/?/, '').split('/');
    const id = encodedId ? decodeURIComponent(encodedId) : '';
    if (await setActiveView(view, { fromRoute: true }) === false) {
      history.replaceState(null, '', `#/${oldView}${oldId ? '/' + encodeURIComponent(oldId) : ''}`); return;
    }
    if (view === 'lifecycle' && id) await openDeploymentDetails(id);
    else { if (deploymentDetailsDialog.open) deploymentDetailsDialog.close(); state.activeDeploymentDetailsId = null; }
    if (view === 'blueprint' && id && (state.currentBlueprint.id !== id || !state.isBlueprintWorkspaceVisible)) await loadBlueprint(id);
  } catch (error) { showMessage(globalStatus, error.message, 'danger'); }
  finally { routeBusy = false; }
}

function preserveDetailView(render) {
  const root = deploymentVmDetailsList;
  const key = el => el.closest('.deployment-vm-card')?.dataset.vmid || el.closest('.workstation-detail-card')?.dataset.workstationNumber || '';
  const open = new Set([...root.querySelectorAll('details[open]')].map(el => key(el) + ':' + el.querySelector('summary')?.textContent.split(' — ')[0]));
  const focused = root.contains(document.activeElement) ? document.activeElement : null;
  const focusKey = focused && { vm: key(focused), cls: [...focused.classList][0], bulk: focused.dataset.vmBulkAction, snapshot: focused.dataset.snapshotAction, tag: focused.tagName };
  const scrollTop = deploymentDetailsDialog.scrollTop;
  render();
  root.querySelectorAll('details').forEach(el => { el.open = open.has(key(el) + ':' + el.querySelector('summary')?.textContent.split(' — ')[0]); });
  if (focusKey) {
    const candidates = [...root.querySelectorAll('button, input, summary')];
    candidates.find(el => key(el) === focusKey.vm && el.tagName === focusKey.tag && [...el.classList][0] === focusKey.cls && el.dataset.vmBulkAction === focusKey.bulk && el.dataset.snapshotAction === focusKey.snapshot)?.focus({ preventScroll: true });
  }
  deploymentDetailsDialog.scrollTop = scrollTop;
}

function syncFilterOptions() {
  const fill = (id, entries, label) => {
    const el = document.getElementById(id); if (!el) return;
    const previous = el.value;
    el.replaceChildren(new Option(label, ''), ...entries.map(([value, text]) => new Option(text, value)));
    el.value = previous;
  };
  fill('blueprintCourseFilter', state.courses.map(c => [c.id, `Module ${c.courseNumber}`]), 'All modules');
  fill('labClassroomFilter', state.classrooms.map(c => [c.id, c.name]), 'All classrooms');
}

function updateClassroomPreview() {
  const data = Object.fromEntries(new FormData(classroomForm));
  const rows = classroomPreview(data); const el = document.getElementById('classroomPreview');
  if (el) el.textContent = rows ? rows.map(row => `Workplace ${row.workstation}: VLAN ${row.vlan}, subnet ${row.subnet}, gateway ${row.gateway}`).join('\n') : 'Enter valid network settings to preview the first and last workplace.';
}

function initUx() {
  routeReady = true;
  document.getElementById('paletteToggle')?.addEventListener('click', event => {
    const collapsed = blueprintWorkspace.classList.toggle('palette-collapsed');
    event.currentTarget.setAttribute('aria-expanded', String(!collapsed));
  });
  document.getElementById('cancelCourseEdit')?.addEventListener('click', () => {
    if (courseSubmitButton.disabled) return;
    document.getElementById('moduleDialog').close();
    editingCourseId = null; courseForm.reset(); courseSubmitButton.textContent = 'Add module';
  });
  markBlueprintSaved();
  document.getElementById('blueprintForm')?.addEventListener('input', updateSaveStatus);
  new MutationObserver(updateSaveStatus).observe(canvasVmList, { childList: true, subtree: true });
  blueprintGuestPasswordModeInput?.addEventListener('change', updateSaveStatus);
  window.addEventListener('beforeunload', event => { if (isBlueprintDirty() || savingBlueprint) { event.preventDefault(); event.returnValue = ''; } });
  window.addEventListener('hashchange', readRoute);
  for (const [id, render] of Object.entries({ blueprintSearch: renderBlueprintList, blueprintCourseFilter: renderBlueprintList, labSearch: renderLifecycleLabs, labStatusFilter: renderLifecycleLabs, labClassroomFilter: renderLifecycleLabs, jobSearch: refreshJobs, jobStatusFilter: refreshJobs, jobActionFilter: refreshJobs })) {
    document.getElementById(id)?.addEventListener('input', render);
  }
  document.getElementById('menuToggle')?.addEventListener('click', event => {
    const open = document.body.classList.toggle('nav-open'); event.currentTarget.setAttribute('aria-expanded', String(open));
  });
  // Breadcrumb "Blueprints › <name>" of the editor: back to the list (replaces "Back to blueprints").
  document.getElementById('pageBreadcrumbLink')?.addEventListener('click', () => {
    if (activeView === 'blueprint' && state.isBlueprintWorkspaceVisible) void closeBlueprintWorkspace();
  });
  // Breadcrumb "Labs › Lab #N" of the lab details: back to the lab list.
  document.getElementById('deploymentDetailsBreadcrumbLink')?.addEventListener('click', () => deploymentDetailsDialog.close());
  document.getElementById('duplicateBlueprint')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    const originalId = state.currentBlueprint.id;
    if (!await guardBlueprintChanges()) return;
    const id = originalId; if (!id) return;
    button.disabled = true;
    try {
      const copy = await fetchJson(`/api/blueprints/${id}/duplicate`, { method: 'POST' });
      await loadBlueprints(); await loadBlueprint(copy.id);
      showMessage(globalStatus, 'Blueprint duplicated. Review access settings before deploying.');
    } catch (error) { showMessage(globalStatus, error.message, 'danger'); }
    finally { document.getElementById('duplicateBlueprint').disabled = false; }
  });
  document.getElementById('cancelJobsButton')?.addEventListener('click', async event => {
    const button = event.currentTarget;
    if (!await confirmAction('Cancel all jobs?', 'All active and queued jobs will be cancelled across all labs. Running deployments may be incomplete. Finished job history is preserved.', 'Cancel all jobs')) return;
    button.disabled = true;
    try { await fetchJson('/api/jobs/cancel-all', { method: 'POST' }); await Promise.all([refreshJobs(), refreshQueues(), refreshLifecycleLabs()]); showMessage(globalStatus, 'Job cancellation requested.'); }
    catch (error) { showMessage(globalStatus, error.message, 'danger'); }
    finally { button.disabled = false; }
  });
  classroomForm.addEventListener('input', updateClassroomPreview);
  syncFilterOptions(); updateClassroomPreview();
  document.querySelectorAll('dialog').forEach(dialog => {
    const heading = dialog.querySelector('h2, h3');
    if (heading) { heading.id ||= `${dialog.id}Title`; dialog.setAttribute('aria-labelledby', heading.id); }
  });
  // Resource cards retain their existing click behavior and expose a named keyboard action.
  const cards = () => document.querySelectorAll('#blueprintList article[data-blueprint-id]').forEach(card => {
    const title = card.querySelector('strong'); if (!title || title.querySelector('button')) return;
    const button = document.createElement('button'); button.type = 'button'; button.className = 'text-button'; button.textContent = title.textContent;
    button.addEventListener('click', event => { event.stopPropagation(); card.click(); }); title.replaceChildren(button);
  });
  cards(); new MutationObserver(cards).observe(document.querySelector('.main-content'), { childList: true, subtree: true });
  renderDashboard(); renderLifecycleLabs();
}


async function bootstrap() {
  setupTooltips();
  setActiveView('dashboard');
  syncBlueprintFields();
  renderBlueprintWorkspace();
  renderTemplateEditor();
  renderClassroomEditor();
  renderCanvas();

  await loadAppInfo();
  if (!applyRoleVisibility()) {
    return;
  }

  const loaders = [
    loadConnectionStatuses(),
    loadSiteAnnouncement(),
    loadLabUsageSettings(),
    loadCourses(),
    loadClassrooms(),
    loadTemplates(),
    loadBlueprints(),
    loadTimezoneOptions(),
    refreshLifecycleLabs()
  ];
  if (state.isAdmin) {
    loaders.push(loadTeachers(), loadTerraformSettings(), refreshQueues(), refreshJobs(), refreshWorkers());
  }
  const loaded = await Promise.allSettled(loaders);
  if (loaded.some(result => result.status === 'rejected')) showMessage(globalStatus, 'Some data could not be loaded. Reload the page to retry; available sections remain usable.', 'danger');
  state.showOnlyMyLabs = !state.isAdmin;
  initUx();
  await readRoute();

  // No refresh while the tab is hidden; an immediate one when it becomes visible again.
  const refreshLive = () => {
    if (document.hidden) return;
    refreshLifecycleLabs().catch(error => showMessage(globalStatus, error.message, 'danger'));
    refreshOpenDeploymentDetails();
    if (state.isAdmin) {
      refreshQueues();
      refreshJobs();
      refreshWorkers();
    }
  };
  const refreshStatuses = () => {
    if (document.hidden) return;
    loadConnectionStatuses();
    loadSiteAnnouncement();
  };
  setInterval(refreshLive, 5000);
  setInterval(refreshStatuses, 30000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { refreshLive(); refreshStatuses(); }
  });
}

bootstrap().catch(error => {
  showMessage(globalStatus, error.message || 'Unable to initialise dashboard', 'danger', 5000);
});


async function promptFileUpload(vmId, fileId = null) {
  if (isCurrentBlueprintLocked()) return;
  const vmIndex = state.currentBlueprint.vms.findIndex(item => item.id === vmId);
  const vm = state.currentBlueprint.vms[vmIndex];
  if (!vm) return;
  const template = state.templates.find(item => item.id === vm.templateId);
  const windows = ['windows11', 'windows-server'].includes(template?.osType);
  const current = fileId ? getVmFileUploads(vm.config).find(file => file.id === fileId) : null;
  if (fileId && !current) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'modal-dialog';
  dialog.setAttribute('aria-label', 'Upload file');
  dialog.innerHTML = '<form class="modal-card"><h3>Upload File</h3><p class="file-limit">Loading upload limit...</p><label class="field"><span>File</span><input type="file" name="file"></label><p class="file-current"></p><label class="field"><span>Destination directory</span><input name="directory" type="text" required></label><p>The directory will be created if needed. An existing file with the same name will be replaced.</p><p>Uploading saves the current blueprint and attaches the file to this VM.</p><p class="file-error" role="status" aria-live="polite"></p><div class="inline-actions"><button class="btn btn-ghost" type="button" data-cancel>Cancel</button><button class="btn btn-primary" type="submit" disabled>Save and upload</button></div></form>';
  const form = dialog.querySelector('form');
  const submit = form.querySelector('[type="submit"]');
  const status = dialog.querySelector('.file-error');
  form.elements.directory.placeholder = windows ? 'C:\\LabFiles' : '/opt/lab/files';
  form.elements.directory.value = current?.directory || '';
  form.elements.file.required = !current;
  dialog.querySelector('.file-current').textContent = current ? 'Current file: ' + current.name : '';
  let request;
  let uploading = false;
  let maxBytes;
  dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { request?.abort(); dialog.remove(); }, { once: true });
  form.onsubmit = async event => {
    event.preventDefault();
    if (uploading) return;
    uploading = true;
    submit.disabled = true;
    try {
      const file = form.elements.file.files[0];
      if (file && file.size > maxBytes) throw new Error('File exceeds the configured upload limit');
      const directory = form.elements.directory.value.trim();
      if (windows ? !/^[a-z]:[\\/]/i.test(directory) : !directory.startsWith('/')) throw new Error('Enter an absolute destination directory');
      if (!file) {
        updateVm(vmId, next => setVmFileUploads(next, getVmFileUploads(next.config).map(item => item.id === fileId ? { ...item, directory } : item)));
        await saveBlueprint();
        renderCanvas();
        dialog.close();
        return;
      }
      status.textContent = 'Saving blueprint...';
      await saveBlueprint();
      if (!dialog.open) return;
      const blueprintId = state.currentBlueprint.id;
      const savedVmId = state.currentBlueprint.vms[vmIndex].id;
      vmId = savedVmId;
      status.textContent = 'Uploading... 0%';
      const metadata = await new Promise((resolve, reject) => {
        request = new XMLHttpRequest();
        const query = new URLSearchParams({ name: file.name, directory });
        if (fileId) query.set('replaceId', fileId);
        request.open('PUT', '/api/blueprints/' + blueprintId + '/vms/' + savedVmId + '/file?' + query);
        request.setRequestHeader('Content-Type', 'application/octet-stream');
        request.upload.onprogress = progress => {
          if (progress.lengthComputable) status.textContent = 'Uploading... ' + Math.round(progress.loaded / progress.total * 100) + '%';
        };
        request.onload = () => {
          let body;
          try { body = JSON.parse(request.responseText); } catch { reject(new Error('Invalid upload response')); return; }
          if (request.status >= 200 && request.status < 300) resolve(body);
          else reject(new Error(body.error || 'File upload failed'));
        };
        request.onerror = () => reject(new Error('File upload failed. Check the connection and server upload limit.'));
        request.onabort = () => reject(new Error('Upload cancelled'));
        request.send(file);
      });
      updateVm(savedVmId, next => {
        const files = getVmFileUploads(next.config);
        setVmFileUploads(next, fileId ? files.map(item => item.id === fileId ? metadata : item) : [...files, metadata]);
      });
      markBlueprintSaved();
      renderCanvas();
      showMessage(globalStatus, 'Blueprint and uploaded file saved.', 'success');
      dialog.close();
    } catch (error) {
      status.textContent = error.message;
    } finally { uploading = false; submit.disabled = false; }
  };
  document.body.append(dialog);
  dialog.showModal();
  try {
    const settings = await fetchJson('/api/blueprint-file-settings');
    maxBytes = settings.maxBytes;
    dialog.querySelector('.file-limit').textContent = 'Windows and Linux - maximum ' + Math.round(maxBytes / 1024 / 1024) + ' MiB per file.';
    submit.disabled = false;
  } catch (error) { status.textContent = error.message; }
}


function promptAnsibleTasks(vmId, blockId) {
  const readOnly = isCurrentBlueprintLocked();
  const vm = state.currentBlueprint.vms.find(item => item.id === vmId);
  if (!vm) return;
  const blocks = vm.config?.ansibleTasks || [];
  if (readOnly && !blocks.some(block => block.id === blockId)) return;
  if (!blockId && blocks.length >= 20) {
    showMessage(globalStatus, 'A VM supports at most 20 Ansible task blocks.', 'danger', 4000);
    return;
  }
  const existing = blocks.find(block => block.id === blockId);
  const id = existing?.id || crypto.randomUUID();
  const dialog = document.getElementById('ansibleTasksDialog');
  const editorSession = Symbol('ansible-editor');
  dialog.ansibleEditorSession = editorSession;
  const form = document.getElementById('ansibleTasksForm');
  const message = document.getElementById('ansibleTasksValidation');
  const cancel = document.getElementById('ansibleTasksCancel');
  const field = name => form.elements.namedItem(name);
  form.reset();
  field('blockName').value = existing?.name || '';
  field('yaml').value = existing?.yaml || 'tasks:\n  - name: Example\n    ansible.builtin.debug:\n      msg: Hello\n';
  field('variables').value = JSON.stringify(existing?.variables || {}, null, 2);
  field('enabled').checked = existing?.enabled !== false;
  field('position').value = existing ? blocks.indexOf(existing) + 1 : blocks.length + 1;
  message.textContent = 'Syntax will also be checked before customization.';
  let revision = 0;
  let busy = false;
  form.oninput = () => { revision++; message.textContent = 'Changes will be checked when you apply.'; };
  cancel.onclick = () => dialog.close();
  async function submit() {
    if (busy || !form.reportValidity() || isCurrentBlueprintLocked()) return;
    busy = true;
    const version = revision;
    const block = { id, name: field('blockName').value.trim(), yaml: field('yaml').value, enabled: field('enabled').checked };
    const position = Number(field('position').value) - 1;
    const buttons = [...form.querySelectorAll('button')].filter(button => button !== cancel);
    buttons.forEach(button => { button.disabled = true; });
    message.textContent = 'Checking YAML...';
    try {
      const result = await fetchJson('/api/ansible-tasks/validate', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ block, variablesYaml: field('variables').value, checkSyntax: false })
      });
      if (!dialog.open || dialog.ansibleEditorSession !== editorSession || version !== revision || isCurrentBlueprintLocked()) return;
      block.variables = result.variables;
      updateVm(vmId, next => {
        const list = (next.config.ansibleTasks || []).filter(item => item.id !== id);
        list.splice(Math.min(position, list.length), 0, block);
        next.config.ansibleTasks = list;
      });
      renderCanvas();
      dialog.close();
    } catch (error) {
      if (dialog.open && dialog.ansibleEditorSession === editorSession && version === revision) message.textContent = error.message;
    } finally {
      busy = false;
      if (dialog.ansibleEditorSession === editorSession) buttons.forEach(button => { button.disabled = false; });
    }
  }
  form.onsubmit = event => { event.preventDefault(); void submit(); };
  form.querySelectorAll('button').forEach(button => { button.disabled = false; });
  for (const name of ['blockName', 'yaml', 'variables', 'position']) field(name).readOnly = readOnly;
  field('enabled').disabled = readOnly;
  const apply = document.getElementById('ansibleTasksApply');
  if (apply) apply.hidden = readOnly;
  const title = document.getElementById('ansibleTasksTitle');
  if (title) title.textContent = readOnly ? 'Ansible tasks (read only)' : 'Ansible tasks';
  cancel.textContent = readOnly ? 'Close' : 'Cancel';
  if (readOnly) {
    form.oninput = null;
    message.textContent = 'Blueprint locked. Duplicate it to change these tasks.';
  }
  dialog.showModal();
  (readOnly ? cancel : field('blockName')).focus?.();
}
