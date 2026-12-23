const ADMIN_ACCESS_CODE = 'BBMP-ADMIN-01';
const MAX_ACTIVE_TASKS = 10;
const OVERDUE_HOURS = 48;

const DEFAULT_WORKERS = [
  { id: '101', name: 'Sidda', zone: 'Central Division', lat: 12.9716, lng: 77.5946 },
  { id: '102', name: 'Ravi', zone: 'East Division', lat: 12.9784, lng: 77.6408 },
  { id: '103', name: 'Chandru', zone: 'South Division', lat: 12.9279, lng: 77.6271 }
];

let registeredWorkers = JSON.parse(localStorage.getItem('cc_workers') || 'null') || DEFAULT_WORKERS;
let reports = [];
let currentUser = JSON.parse(localStorage.getItem('cc_user') || 'null');
let selectedRole = 'citizen';
let selectedReportLat = null;
let selectedReportLng = null;
let currentCommunityFilter = 'All';
let currentWorkerFilter = 'Mine';
let currentWorkerMapFilter = 'All';
let currentAdminFilter = 'All';
let realMap = null, citizenMarkers = [];
let workerMap = null, workerMarkers = [];
let adminMap = null, adminMarkers = [];
let suggestTimer = null;

function saveWorkers() {
  localStorage.setItem('cc_workers', JSON.stringify(registeredWorkers));
}

function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function togglePasswordVisibility(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  if (input.type === 'password') {
    input.type = 'text';
    btn.textContent = '🙈';
  } else {
    input.type = 'password';
    btn.textContent = '👁️';
  }
}

// Timestamp Helpers
function formatRelativeTime(iso) {
  if (!iso) return 'Just now';
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatDuration(ms) {
  if (!ms || ms < 0) return '—';
  const totalMins = Math.floor(ms / 60000);
  const days = Math.floor(totalMins / 1440);
  const hrs = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}d ${hrs}h`;
  if (hrs > 0) return `${hrs}h ${mins}m`;
  return `${mins}m`;
}

function getHoursOpen(report) {
  if (!report.createdAtRaw) return 0;
  return (Date.now() - new Date(report.createdAtRaw).getTime()) / 3600000;
}

function isOverdue(report) {
  return report.status === 'Pending' && getHoursOpen(report) >= OVERDUE_HOURS;
}

// Distance calculation (Haversine km)
function getDistanceKm(lat1, lon1, lat2, lon2) {
  if (lat1 == null || lon1 == null || lat2 == null || lon2 == null) return null;
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Built-in Smart AI: Category & Priority Scorer
function analyzeIssueText(text) {
  const t = (text || '').toLowerCase();
  let category = null;
  let priority = 'Low';
  let reason = 'Standard sanitation issue';

  if (/drain|sewage|block|overflow|manhole|gutter|waterlog/.test(t)) {
    category = 'Drain blockage';
    priority = 'High';
    reason = 'Health & flooding risk detected';
  } else if (/toxic|chemical|hospital|medical|dead|animal|burn|smoke|school|hospital/.test(t)) {
    priority = 'High';
    reason = 'Urgent public safety / sensitive zone keyword';
  } else if (/huge|massive|pile|dump|illegal|truck|debris|rotting|smell|stink/.test(t)) {
    category = /illegal|truck|debris/.test(t) ? 'Illegal dumping' : 'Garbage dump';
    priority = 'High';
    reason = 'Large-scale waste accumulation detected';
  } else if (/bin|dustbin|full|overflowing/.test(t)) {
    category = 'Overflowing bin';
    priority = 'Medium';
    reason = 'Active bin overflow needs prompt pickup';
  } else if (/plastic|bottle|polythene|wrapper/.test(t)) {
    category = 'Plastic pollution';
    priority = 'Medium';
    reason = 'Non-biodegradable plastic waste';
  } else if (/litter|paper|trash|garbage|waste|dirty|road|street/.test(t)) {
    category = 'Street litter';
    priority = 'Low';
    reason = 'Routine street cleaning required';
  }
  return { category, priority, reason };
}

function getReportPriority(r) {
  return r.priority || analyzeIssueText(`${r.type} ${r.description}`).priority;
}
function getWorkerStats(workerId) {
  const assigned = reports.filter(r => String(r.assignedWorkerId) === String(workerId));
  const pending = assigned.filter(r => r.status === 'Pending').length;
  const inProgress = assigned.filter(r => r.status === 'In Progress').length;
  const resolvedList = assigned.filter(r => r.status === 'Resolved');
  const resolved = resolvedList.length;
  const activeLoad = pending + inProgress;

  let avgMs = 0;
  const timed = resolvedList.filter(r => r.createdAtRaw && r.resolvedAtRaw);
  if (timed.length > 0) {
    const sum = timed.reduce((acc, r) => {
      const diff = new Date(r.resolvedAtRaw).getTime() - new Date(r.createdAtRaw).getTime();
      return acc + Math.max(0, diff);
    }, 0);
    avgMs = sum / timed.length;
  }
  return { pending, inProgress, resolved, activeLoad, avgMs, avgLabel: timed.length ? formatDuration(avgMs) : '—' };
}

function getTopPerformerId() {
  let bestId = null, bestCount = 0;
  registeredWorkers.forEach(w => {
    const s = getWorkerStats(w.id);
    if (s.resolved > bestCount) { bestCount = s.resolved; bestId = w.id; }
  });
  return bestCount > 0 ? bestId : null;
}

// Coordinate-Based Zone Matching + Workload Fallback
function recommendWorker(report) {
  const available = registeredWorkers.map(w => {
    const stats = getWorkerStats(w.id);
    const dist = getDistanceKm(report.lat, report.lng, w.lat, w.lng);
    return { worker: w, stats, dist };
  }).filter(item => item.stats.activeLoad < MAX_ACTIVE_TASKS);

  if (available.length === 0) return null;

  const hasCoords = report.lat != null && report.lng != null;
  available.sort((a, b) => {
    if (hasCoords && a.dist != null && b.dist != null) {
      return a.dist - b.dist || a.stats.activeLoad - b.stats.activeLoad;
    }
    return a.stats.activeLoad - b.stats.activeLoad;
  });

  const best = available[0];
  const distText = (hasCoords && best.dist != null) ? `closest (${best.dist.toFixed(1)} km)` : 'lowest active load';
  const reason = `Recommended ${best.worker.name} (ID ${best.worker.id}): ${distText}, ${best.stats.activeLoad}/${MAX_ACTIVE_TASKS} active, avg ${best.stats.avgLabel}.`;
  return { worker: best.worker, stats: best.stats, dist: best.dist, reason };
}

// Built-in Smart AI: Duplicate Report Detector
function checkDuplicateReport(lat, lng, locationText, type) {
  const loc = (locationText || '').toLowerCase().trim();
  return reports.find(r => {
    if (r.status === 'Resolved') return false;
    const sameType = !type || r.type === type;
    if (lat != null && lng != null && r.lat != null && r.lng != null) {
      const d = getDistanceKm(lat, lng, r.lat, r.lng);
      if (d !== null && d < 0.25 && sameType) return true;
    }
    if (loc.length >= 6 && r.location && r.location.toLowerCase().includes(loc) && sameType) return true;
    return false;
  }) || null;
}
// Cloud Sync Helpers (Supabase with localStorage fallback)
function mapDbRowToReport(row) {
  return {
    id: row.id,
    type: row.type || 'Garbage dump',
    location: row.location || 'Unknown location',
    description: row.description || '',
    status: row.status || 'Pending',
    citizenName: row.citizen_name || 'Citizen',
    citizenMobile: row.citizen_mobile || '',
    photo: row.photo || '',
    afterPhoto: row.after_photo || '',
    workerNote: row.worker_note || '',
    assignedWorkerId: row.assigned_worker_id || '',
    assignedWorkerName: row.assigned_worker_name || '',
    lat: row.lat != null ? Number(row.lat) : null,
    lng: row.lng != null ? Number(row.lng) : null,
    createdAtRaw: row.created_at || new Date().toISOString(),
    resolvedAtRaw: row.resolved_at || null,
    createdAt: row.created_at ? new Date(row.created_at).toLocaleString() : new Date().toLocaleString(),
    resolvedAt: row.resolved_at ? new Date(row.resolved_at).toLocaleString() : ''
  };
}
/* =========================================================
   FIX STORAGE QUOTA ERROR (Paste at the bottom of script.js)
   ========================================================= */
refreshReportsFromCloud = async function () {
  if (window.supabaseClient) {
    try {
      const { data, error } = await window.supabaseClient
        .from('reports')
        .select('*')
        .order('created_at', { ascending: false });

      if (!error && Array.isArray(data)) {
        reports = data.map(mapDbRowToReport);
        // Safely try to cache locally without crashing if photos exceed 5 MB
        try {
          localStorage.setItem('cc_reports', JSON.stringify(reports));
        } catch (storageErr) {
          localStorage.removeItem('cc_reports');
        }
        renderAllViews();
        return showToast(`Synced ${reports.length} live report(s) ✓`);
      }
      if (error) {
        showToast(`Supabase error: ${error.message}`);
      }
    } catch (err) {
      showToast(`Network error: ${err.message}`);
    }
  }
  try {
    reports = JSON.parse(localStorage.getItem('cc_reports') || '[]');
  } catch (_) {
    reports = [];
  }
  renderAllViews();
};

  reports = JSON.parse(localStorage.getItem('cc_reports') || '[]');
  renderAllViews();


function saveLocalReports() {
  localStorage.setItem('cc_reports', JSON.stringify(reports));
}

// Auth & Portal Switching
function showLogin(role) {
  selectedRole = role;
  document.getElementById('loginPanel').hidden = false;
  const citizenFields = document.getElementById('citizenLoginFields');
  const workerFields = document.getElementById('workerLoginFields');
  const adminFields = document.getElementById('adminLoginFields');
  const mobile = document.getElementById('loginMobile');
  const heading = document.getElementById('loginHeading');
  const desc = document.getElementById('loginDescription');

  citizenFields.hidden = role !== 'citizen';
  workerFields.hidden = role !== 'worker';
  adminFields.hidden = role !== 'admin';
  mobile.required = role === 'citizen';

  if (role === 'citizen') {
    heading.textContent = 'Citizen Sign In';
    desc.textContent = 'Enter your full name and 10-digit mobile number to continue.';
  } else if (role === 'worker') {
    heading.textContent = 'Field Staff Sign In';
    desc.textContent = 'Enter your registered BBMP Worker Name and Official ID.';
  } else {
    heading.textContent = 'Supervisor Sign In';
    desc.textContent = 'Authorized BBMP Head Supervisor credentials required.';
  }
  document.getElementById('loginPanel').scrollIntoView({ behavior: 'smooth' });
}

function backToPortals() {
  document.getElementById('loginPanel').hidden = true;
}

function logout() {
  currentUser = null;
  localStorage.removeItem('cc_user');
  document.getElementById('mainApp').hidden = true;
  document.getElementById('loginPage').hidden = false;
  document.getElementById('loginPanel').hidden = true;
  showToast('Signed out');
}

function applySession() {
  if (!currentUser) return;
  document.getElementById('loginPage').hidden = true;
  document.getElementById('mainApp').hidden = false;
  document.getElementById('userDisplay').textContent = currentUser.name;
  document.getElementById('roleDisplay').textContent =
    currentUser.role === 'admin' ? 'Head Supervisor' :
    currentUser.role === 'worker' ? `Worker #${currentUser.workerId}` : 'Citizen';
  document.getElementById('userAvatar').textContent =
    currentUser.role === 'admin' ? '🛡️' : currentUser.role === 'worker' ? '👷' : '👤';

  document.getElementById('citizenApp').hidden = currentUser.role !== 'citizen';
  document.getElementById('workerApp').hidden = currentUser.role !== 'worker';
  document.getElementById('adminApp').hidden = currentUser.role !== 'admin';

  if (currentUser.role === 'citizen') {
    document.getElementById('citizenName').textContent = currentUser.name;
  } else if (currentUser.role === 'worker') {
    document.getElementById('workerZoneDisplay').textContent = currentUser.zone || 'Assigned Ward';
  } else if (currentUser.role === 'admin') {
    document.getElementById('adminZoneDisplay').textContent = currentUser.zone || 'All City Wards';
  }
  refreshReportsFromCloud();
}

function navigate(page) {
  document.querySelectorAll('#citizenApp .page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('#citizenNav .nav-item').forEach(b => b.classList.remove('selected'));
  const target = document.getElementById(`${page}Page`);
  if (target) target.classList.add('active');
  const mapOrder = { home: 0, report: 1, map: 2, rewards: 3, community: 4 };
  const btn = document.querySelectorAll('#citizenNav .nav-item')[mapOrder[page]];
  if (btn) btn.classList.add('selected');
  if (page === 'map') setTimeout(() => refreshCitizenMap(), 120);
}
//
function renderAllViews() {
  renderCitizenHome();
  renderCitizenCommunity();
  renderCitizenRewards();
  renderWorkerDashboard();
  renderAdminDashboard();
}

function renderCitizenHome() {
  const myReports = currentUser && currentUser.role === 'citizen'
    ? reports.filter(r => r.citizenMobile === currentUser.mobile)
    : [];
  const pts = myReports.length * 20;
  const level = Math.floor(pts / 250) + 1;
  const progress = Math.min(100, ((pts % 250) / 250) * 100);

  document.getElementById('points').textContent = pts;
  document.getElementById('level').textContent = `LEVEL ${level}`;
  document.getElementById('levelName').textContent =
    level >= 4 ? 'Civic Champion' : level >= 2 ? 'Ward Guardian' : 'Eco Explorer';
  document.getElementById('progressText').textContent = `${pts % 250} / 250`;
  document.getElementById('progressFill').style.width = `${progress}%`;
  document.getElementById('reportsCount').textContent = reports.length;
  document.getElementById('resolvedCount').textContent = reports.filter(r => r.status === 'Resolved').length;
  document.getElementById('ecoCount').textContent = myReports.length;

  const recentBox = document.getElementById('homeRecent');
  if (!recentBox) return;
  const recent = reports.slice(0, 3);
  recentBox.innerHTML = recent.length
    ? recent.map(buildCitizenCardHtml).join('')
    : '<p class="location-status">No grievances reported yet. Be the first to report an issue.</p>';
}

function buildCitizenCardHtml(r) {
  const statusClass = r.status === 'Resolved' ? 'status-resolved' : r.status === 'In Progress' ? 'status-progress' : 'status-pending';
  const assignedHtml = r.assignedWorkerName
    ? `<span class="assigned-pill">👷 ${escapeHtml(r.assignedWorkerName)}</span>`
    : `<span class="unassigned-pill">Unassigned</span>`;
  const overdueHtml = isOverdue(r) ? `<span class="overdue-pill">⚠️ Overdue (${Math.floor(getHoursOpen(r))}h)</span>` : '';
  const prio = getReportPriority(r);
  const prioHtml = `<span class="priority-pill priority-${prio.toLowerCase()}">${prio}</span>`;
  const timeText = r.status === 'Resolved' && r.resolvedAtRaw && r.createdAtRaw
    ? `Resolved in ${formatDuration(new Date(r.resolvedAtRaw) - new Date(r.createdAtRaw))}`
    : `${formatRelativeTime(r.createdAtRaw)} • Open ${formatDuration(Date.now() - new Date(r.createdAtRaw).getTime())}`;

  return `
    <article class="community-card">
      <span class="badge ${statusClass}">${escapeHtml(r.status)}</span>${assignedHtml}${prioHtml}${overdueHtml}
      <h3>${escapeHtml(r.type)} — ${escapeHtml(r.location)}</h3>
      <p>${escapeHtml(r.description)}</p>
      ${r.photo ? `<img class="report-photo" src="${escapeHtml(r.photo)}" alt="Complaint photo">` : ''}
      ${r.afterPhoto ? `<div class="resolved-proof"><strong>✓ Completion Proof</strong><img class="after-photo" src="${escapeHtml(r.afterPhoto)}" alt="Resolved proof"></div>` : ''}
      <small>Reported by ${escapeHtml(r.citizenName)} • ${escapeHtml(timeText)}</small>
    </article>`;
}

function renderCitizenCommunity() {
  const box = document.getElementById('feedContainer');
  if (!box) return;
  document.getElementById('commAllCount').textContent = reports.length;
  document.getElementById('commPendingCount').textContent = reports.filter(r => r.status === 'Pending').length;
  document.getElementById('commProgressCount').textContent = reports.filter(r => r.status === 'In Progress').length;
  document.getElementById('commResolvedCount').textContent = reports.filter(r => r.status === 'Resolved').length;

  const list = currentCommunityFilter === 'All' ? reports : reports.filter(r => r.status === currentCommunityFilter);
  document.getElementById('feedCount').textContent = `${list.length} report${list.length === 1 ? '' : 's'}`;
  box.innerHTML = list.length ? list.map(buildCitizenCardHtml).join('') : '<p class="location-status">No reports in this category.</p>';
}

function filterCommunityFeed(status, btn) {
  currentCommunityFilter = status;
  document.querySelectorAll('.comm-stat-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderCitizenCommunity();
}

function renderCitizenRewards() {
  const myCount = currentUser && currentUser.role === 'citizen'
    ? reports.filter(r => r.citizenMobile === currentUser.mobile).length : 0;
  const pts = myCount * 20;
  const el = document.getElementById('rewardPoints');
  if (el) el.textContent = pts;
  const grid = document.getElementById('badgesGrid');
  if (!grid) return;
  const badges = [
    { icon: '🌱', title: 'First Report', desc: 'Submit 1 report', unlocked: myCount >= 1 },
    { icon: '🛡️', title: 'Ward Watcher', desc: 'Submit 3 reports', unlocked: myCount >= 3 },
    { icon: '🏆', title: 'Eco Hero', desc: 'Earn 100 points', unlocked: pts >= 100 },
    { icon: '👑', title: 'CleanCity Legend', desc: 'Earn 250 points', unlocked: pts >= 250 }
  ];
  grid.innerHTML = badges.map(b => `
    <div class="badge-card ${b.unlocked ? '' : 'locked'}">
      <span>${b.icon}</span><h3>${b.title}</h3><p>${b.desc}</p><small>${b.unlocked ? 'Unlocked ✓' : 'Locked'}</small>
    </div>`).join('');
}
// Worker Dashboard Rendering
function renderWorkerDashboard() {
  const box = document.getElementById('workerReports');
  if (!box || !currentUser || currentUser.role !== 'worker') return;
  const mine = reports.filter(r => String(r.assignedWorkerId) === String(currentUser.workerId));
  document.getElementById('pendingWorker').textContent = mine.filter(r => r.status === 'Pending').length;
  document.getElementById('progressWorker').textContent = mine.filter(r => r.status === 'In Progress').length;
  document.getElementById('resolvedWorker').textContent = mine.filter(r => r.status === 'Resolved').length;

  let list = reports;
  if (currentWorkerFilter === 'Mine') list = mine;
  else if (currentWorkerFilter !== 'All') list = reports.filter(r => r.status === currentWorkerFilter);

  box.innerHTML = list.length ? list.map(r => {
    const statusClass = r.status === 'Resolved' ? 'status-resolved' : r.status === 'In Progress' ? 'status-progress' : 'status-pending';
    const overdueHtml = isOverdue(r) ? `<span class="overdue-pill">⚠️ Overdue (${Math.floor(getHoursOpen(r))}h)</span>` : '';
    const resolvedTime = r.status === 'Resolved' && r.resolvedAtRaw && r.createdAtRaw
      ? ` • Resolved in ${formatDuration(new Date(r.resolvedAtRaw) - new Date(r.createdAtRaw))}` : '';
    return `
      <article class="worker-report">
        <span class="badge ${statusClass}">${escapeHtml(r.status)}</span>${overdueHtml}
        <h3>${escapeHtml(r.type)} — ${escapeHtml(r.location)}</h3>
        <p>${escapeHtml(r.description)}</p>
        <small>Reported ${formatRelativeTime(r.createdAtRaw)}${resolvedTime}</small>
        ${r.photo ? `<img class="report-photo" src="${escapeHtml(r.photo)}" alt="Issue photo">` : ''}
        <label>Completion Note</label>
        <textarea id="note-${r.id}" rows="2" placeholder="Add field update...">${escapeHtml(r.workerNote || '')}</textarea>
        <label>Upload After Photo (optional)</label>
        <input type="file" id="after-${r.id}" accept="image/*" capture="environment">
        <div class="worker-actions">
          <button class="btn-progress" onclick="updateReportStatus('${r.id}','In Progress')">Mark In Progress</button>
          <button class="btn-resolved" onclick="updateReportStatus('${r.id}','Resolved')">Mark Resolved ✓</button>
        </div>
      </article>`;
  }).join('') : '<p class="location-status">No tasks match this filter.</p>';
}

function filterWorkerReports(filter, btn) {
  currentWorkerFilter = filter;
  document.querySelectorAll('#workerApp .filter-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderWorkerDashboard();
}

async function updateReportStatus(reportId, newStatus) {
  const r = reports.find(x => String(x.id) === String(reportId));
  if (!r) return;
  const noteEl = document.getElementById(`note-${reportId}`);
  const fileEl = document.getElementById(`after-${reportId}`);
  const note = noteEl ? noteEl.value.trim() : r.workerNote;
  const finishUpdate = async (afterDataUrl) => {
    r.status = newStatus;
    r.workerNote = note;
    if (afterDataUrl) r.afterPhoto = afterDataUrl;
    if (newStatus === 'Resolved') {
      r.resolvedAtRaw = new Date().toISOString();
      r.resolvedAt = new Date().toLocaleString();
    }
    if (window.supabaseClient) {
      await window.supabaseClient.from('reports').update({
        status: newStatus,
        worker_note: note,
        after_photo: r.afterPhoto || null,
        resolved_at: newStatus === 'Resolved' ? r.resolvedAtRaw : null
      }).eq('id', r.id);
    }
    saveLocalReports();
    renderAllViews();
    showToast(`Marked as ${newStatus} ✓`);
  };

  if (fileEl && fileEl.files && fileEl.files[0]) {
    const reader = new FileReader();
    reader.onload = e => finishUpdate(e.target.result);
    reader.readAsDataURL(fileEl.files[0]);
  } else {
    finishUpdate(null);
  }
}
// -
function toggleRosterManager() {
  const card = document.getElementById('rosterManagerCard');
  if (card) card.hidden = !card.hidden;
  renderRosterList();
}

function renderRosterList() {
  const listEl = document.getElementById('registeredWorkersList');
  if (!listEl) return;
  const topId = getTopPerformerId();
  listEl.innerHTML = registeredWorkers.map(w => {
    const s = getWorkerStats(w.id);
    const pct = Math.min(100, (s.activeLoad / MAX_ACTIVE_TASKS) * 100);
    const barClass = s.activeLoad >= MAX_ACTIVE_TASKS ? 'wl-full' : s.activeLoad >= 7 ? 'wl-mid' : 'wl-low';
    const topBadge = String(w.id) === String(topId) ? '<span class="top-performer-badge">🏆 Top Performer</span>' : '';
    return `
      <div class="roster-worker-card">
        <div class="roster-worker-top">
          <div><strong>${escapeHtml(w.name)} (#${escapeHtml(w.id)})</strong>${topBadge}<br><small>${escapeHtml(w.zone || 'General Zone')}</small></div>
          <button type="button" onclick="removeWorker('${escapeHtml(w.id)}')" title="Remove worker">×</button>
        </div>
        <div class="roster-metrics">
          <span>Pending: ${s.pending}</span>
          <span>Progress: ${s.inProgress}</span>
          <span>Resolved: ${s.resolved}</span>
          <span>Avg: ${s.avgLabel}</span>
        </div>
        <div class="workload-bar"><div class="workload-fill ${barClass}" style="width:${pct}%"></div></div>
        <div class="workload-caption"><span>Active Load</span><span><strong>${s.activeLoad} / ${MAX_ACTIVE_TASKS}</strong>${s.activeLoad >= MAX_ACTIVE_TASKS ? ' FULL' : ''}</span></div>
      </div>`;
  }).join('');
}

function removeWorker(id) {
  registeredWorkers = registeredWorkers.filter(w => String(w.id) !== String(id));
  saveWorkers();
  renderRosterList();
  renderAdminDashboard();
  showToast('Worker removed');
}

function renderAdminDashboard() {
  const box = document.getElementById('adminReports');
  if (!box) return;
  document.getElementById('adminTotalCount').textContent = reports.length;
  document.getElementById('adminUnassignedCount').textContent = reports.filter(r => !r.assignedWorkerId).length;
  document.getElementById('adminPendingCount').textContent = reports.filter(r => r.status === 'Pending').length;
  document.getElementById('adminProgressCount').textContent = reports.filter(r => r.status === 'In Progress').length;
  document.getElementById('adminResolvedCount').textContent = reports.filter(r => r.status === 'Resolved').length;
  renderRosterList();

  let list = reports;
  if (currentAdminFilter === 'Unassigned') list = reports.filter(r => !r.assignedWorkerId);
  else if (currentAdminFilter === 'Overdue') list = reports.filter(isOverdue);
  else if (currentAdminFilter !== 'All') list = reports.filter(r => r.status === currentAdminFilter);

  box.innerHTML = list.length ? list.map(r => {
    const statusClass = r.status === 'Resolved' ? 'status-resolved' : r.status === 'In Progress' ? 'status-progress' : 'status-pending';
    const overdueHtml = isOverdue(r) ? `<span class="overdue-pill">⚠️ Overdue (${Math.floor(getHoursOpen(r))}h)</span>` : '';
    const prio = getReportPriority(r);
    const prioHtml = `<span class="priority-pill priority-${prio.toLowerCase()}">${prio}</span>`;
    const rec = recommendWorker(r);
    const options = registeredWorkers.map(w => {
      const s = getWorkerStats(w.id);
      const full = s.activeLoad >= MAX_ACTIVE_TASKS && String(r.assignedWorkerId) !== String(w.id);
      const selected = String(r.assignedWorkerId) === String(w.id) || (!r.assignedWorkerId && rec && String(rec.worker.id) === String(w.id));
      return `<option value="${escapeHtml(w.id)}" ${full ? 'disabled' : ''} ${selected ? 'selected' : ''}>${escapeHtml(w.name)} (#${escapeHtml(w.id)}) — ${s.activeLoad}/${MAX_ACTIVE_TASKS} active • ${s.resolved} resolved${full ? ' [FULL]' : ''}</option>`;
    }).join('');
    const resolvedTime = r.status === 'Resolved' && r.resolvedAtRaw && r.createdAtRaw
      ? ` • Resolved in ${formatDuration(new Date(r.resolvedAtRaw) - new Date(r.createdAtRaw))}` : '';

    return `
      <article class="worker-report">
        <span class="badge ${statusClass}">${escapeHtml(r.status)}</span>${prioHtml}${overdueHtml}
        ${r.assignedWorkerName ? `<span class="assigned-pill">👷 ${escapeHtml(r.assignedWorkerName)}</span>` : `<span class="unassigned-pill">Unassigned</span>`}
        <h3>${escapeHtml(r.type)} — ${escapeHtml(r.location)}</h3>
        <p>${escapeHtml(r.description)}</p>
        <small>Reported by ${escapeHtml(r.citizenName)} • ${formatRelativeTime(r.createdAtRaw)}${resolvedTime}</small>
        <div class="assign-box">
          <label>Assign Field Worker (Manual or AI Recommended)</label>
          ${rec ? `<div class="ai-rec-note">🤖 ${escapeHtml(rec.reason)}</div>` : `<div class="ai-rec-note">⚠️ All workers are at the ${MAX_ACTIVE_TASKS}-task active limit.</div>`}
          <div class="assign-row">
            <select id="assign-${r.id}" class="assign-select">${options}</select>
            <button type="button" class="btn-assign" onclick="assignWorkerToReport('${r.id}')">Assign ✓</button>
          </div>
        </div>
      </article>`;
  }).join('') : '<p class="location-status">No reports match this filter.</p>';
}

function filterAdminReports(filter, btn) {
  currentAdminFilter = filter;
  document.querySelectorAll('#adminFilters .filter-btn').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  renderAdminDashboard();
}

async function assignWorkerToReport(reportId, workerIdOverride) {
  const r = reports.find(x => String(x.id) === String(reportId));
  if (!r) return;
  const sel = document.getElementById(`assign-${reportId}`);
  const wId = workerIdOverride || (sel ? sel.value : '');
  const worker = registeredWorkers.find(w => String(w.id) === String(wId));
  if (!worker) return showToast('Select a valid worker');
  const stats = getWorkerStats(worker.id);
  if (stats.activeLoad >= MAX_ACTIVE_TASKS && String(r.assignedWorkerId) !== String(worker.id)) {
    return showToast(`${worker.name} is at max limit (${MAX_ACTIVE_TASKS}/${MAX_ACTIVE_TASKS})`);
  }
  r.assignedWorkerId = worker.id;
  r.assignedWorkerName = worker.name;
  if (window.supabaseClient) {
    await window.supabaseClient.from('reports').update({
      assigned_worker_id: worker.id,
      assigned_worker_name: worker.name
    }).eq('id', r.id);
  }
  saveLocalReports();
  renderAllViews();
  showToast(`Assigned to ${worker.name} ✓`);
}

async function smartDispatchAll() {
  const unassigned = reports.filter(r => !r.assignedWorkerId && r.status !== 'Resolved');
  if (!unassigned.length) return showToast('All open reports are already assigned ✓');
  let count = 0;
  for (const r of unassigned) {
    const rec = recommendWorker(r);
    if (!rec) break;
    await assignWorkerToReport(r.id, rec.worker.id);
    count++;
  }
  showToast(`Smart Dispatch assigned ${count} report${count === 1 ? '' : 's'} ⚡`);
}

function exportReportsCSV() {
  const headers = ['ID', 'Type', 'Location', 'Priority', 'Status', 'Citizen', 'Assigned Worker', 'Created At', 'Resolved At', 'Resolution Time'];
  const rows = reports.map(r => {
    const resTime = r.resolvedAtRaw && r.createdAtRaw ? formatDuration(new Date(r.resolvedAtRaw) - new Date(r.createdAtRaw)) : '';
    return [r.id, r.type, r.location, getReportPriority(r), r.status, r.citizenName, r.assignedWorkerName || 'Unassigned', r.createdAt, r.resolvedAt || '', resTime]
      .map(v => `"${String(v || '').replace(/"/g, '""')}"`).join(',');
  });
  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `CleanCity_Reports_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  showToast('CSV report exported ⬇');
}

// Form Handlers & Initialization
document.addEventListener('DOMContentLoaded', () => {
  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    loginForm.addEventListener('submit', e => {
      e.preventDefault();
      const name = document.getElementById('loginName').value.trim();
      if (selectedRole === 'citizen') {
        const mobile = document.getElementById('loginMobile').value.trim();
        if (!/^\d{10}$/.test(mobile)) return showToast('Enter a valid 10-digit mobile number');
        currentUser = { role: 'citizen', name, mobile };
     } else if (selectedRole === 'worker') {
  const wId = document.getElementById('loginWorkerId').value.trim();
  const found = registeredWorkers.find(w => String(w.id).trim() === String(wId));
  if (!found) return showToast('Worker ID not found in roster');
  if (String(found.name).trim().toLowerCase() !== String(name).trim().toLowerCase()) {
    return showToast(`Name does not match Worker ID #${wId}`);
  }
  currentUser = { role: 'worker', name: found.name, workerId: found.id, zone: found.zone };
}else {
        const code = document.getElementById('loginAdminId').value.trim();
        const zone = document.getElementById('loginAdminZone').value.trim() || 'All City Wards';
        if (code !== ADMIN_ACCESS_CODE) return showToast('Invalid Supervisor Access Code');
        currentUser = { role: 'admin', name, zone };
      }
      localStorage.setItem('cc_user', JSON.stringify(currentUser));
      applySession();
    });
  }

  const addWorkerForm = document.getElementById('addWorkerForm');
  if (addWorkerForm) {
    addWorkerForm.addEventListener('submit', e => {
      e.preventDefault();
      const id = document.getElementById('newWorkerId').value.trim();
      const name = document.getElementById('newWorkerName').value.trim();
      const zone = document.getElementById('newWorkerZone').value.trim() || 'General Ward';
      if (registeredWorkers.some(w => String(w.id) === String(id))) return showToast('Worker ID already exists');
      registeredWorkers.push({ id, name, zone, lat: 12.9716, lng: 77.5946 });
      saveWorkers();
      addWorkerForm.reset();
      renderRosterList();
      renderAdminDashboard();
      showToast(`Added ${name} ✓`);
    });
  }

  const descInput = document.getElementById('issueDescription');
  const locInput = document.getElementById('issueLocation');
  const updateAIHints = () => {
    const desc = descInput ? descInput.value.trim() : '';
    const loc = locInput ? locInput.value.trim() : '';
    const typeSel = document.getElementById('issueType');
    const hintBox = document.getElementById('aiSuggestionBox');
    const dupBox = document.getElementById('aiDuplicateBox');
    if (desc.length > 8 && hintBox) {
      const res = analyzeIssueText(desc);
      if (res.category && typeSel) typeSel.value = res.category;
      hintBox.hidden = false;
      hintBox.innerHTML = `🤖 <strong>AI Assessment:</strong> Priority <strong>${res.priority}</strong> (${escapeHtml(res.reason)})${res.category ? ` • Suggested category: <strong>${res.category}</strong>` : ''}`;
    } else if (hintBox) hintBox.hidden = true;
    if (dupBox) {
      const dup = checkDuplicateReport(selectedReportLat, selectedReportLng, loc, typeSel ? typeSel.value : '');
      if (dup) {
        dupBox.hidden = false;
        dupBox.innerHTML = `⚠️ <strong>Possible Duplicate:</strong> A similar open <em>${escapeHtml(dup.type)}</em> report already exists near <strong>${escapeHtml(dup.location)}</strong>.`;
      } else dupBox.hidden = true;
    }
  };
  if (descInput) descInput.addEventListener('input', updateAIHints);
  if (locInput) locInput.addEventListener('input', updateAIHints);

  if (currentUser) applySession();
});
// --- END OF SCRIPT.JS ---
function previewPhoto() {
  const input = document.getElementById('issuePhoto');
  const box = document.getElementById('photoPreview');
  if (!input || !box || !input.files || !input.files[0]) return;
  const reader = new FileReader();
  reader.onload = e => {
    box.innerHTML = `<div class="photo-preview-card"><img src="${e.target.result}" alt="Preview"><p>Photo attached ✓</p></div>`;
  };
  reader.readAsDataURL(input.files[0]);
}

function getReportLocation() {
  const status = document.getElementById('locationStatus');
  if (!navigator.geolocation) {
    if (status) status.textContent = 'Geolocation is not supported on this device.';
    return;
  }
  if (status) status.textContent = 'Fetching GPS coordinates…';
  navigator.geolocation.getCurrentPosition(pos => {
    selectedReportLat = pos.coords.latitude;
    selectedReportLng = pos.coords.longitude;
    if (status) status.textContent = `GPS captured ✓ (${selectedReportLat.toFixed(5)}, ${selectedReportLng.toFixed(5)})`;
    const locInput = document.getElementById('issueLocation');
    if (locInput && !locInput.value.trim()) {
      locInput.value = `GPS ${selectedReportLat.toFixed(4)}, ${selectedReportLng.toFixed(4)}`;
    }
  }, () => {
    if (status) status.textContent = 'Could not get GPS. Please allow location access or type the address.';
  });
}
function locateMe() {
  if (!navigator.geolocation || !realMap) return showToast('Open the map first or allow location');
  navigator.geolocation.getCurrentPosition(pos => {
    realMap.setView([pos.coords.latitude, pos.coords.longitude], 15);
    L.circleMarker([pos.coords.latitude, pos.coords.longitude], { radius: 8, color: '#176b43', fillOpacity: 0.9 })
      .addTo(realMap).bindPopup('You are here').openPopup();
  }, () => showToast('Location permission denied'));
}

function getPinColor(status) {
  if (status === 'Resolved') return '#18844c';
  if (status === 'In Progress') return '#2863ad';
  return '#d92d20';
}

function refreshCitizenMap() {
  const el = document.getElementById('realMap');
  if (!el || typeof L === 'undefined') return;
  if (!realMap) {
    realMap = L.map('realMap').setView([12.9716, 77.5946], 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(realMap);
  }
  citizenMarkers.forEach(m => realMap.removeLayer(m));
  citizenMarkers = [];
  const mapped = reports.filter(r => r.lat != null && r.lng != null);
  mapped.forEach(r => {
    const m = L.circleMarker([r.lat, r.lng], { radius: 9, color: getPinColor(r.status), fillColor: getPinColor(r.status), fillOpacity: 0.85 })
      .addTo(realMap)
      .bindPopup(`<strong>${escapeHtml(r.type)}</strong><br>${escapeHtml(r.location)}<br>Status: ${escapeHtml(r.status)}`);
    citizenMarkers.push(m);
  });
  setTimeout(() => realMap.invalidateSize(), 150);
}

function refreshWorkerMap() {
  const el = document.getElementById('workerMap');
  if (!el || typeof L === 'undefined') return;
  if (!workerMap) {
    workerMap = L.map('workerMap').setView([12.9716, 77.5946], 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(workerMap);
  }
  workerMarkers.forEach(m => workerMap.removeLayer(m));
  workerMarkers = [];
  const list = reports.filter(r => r.lat != null && r.lng != null && (currentWorkerMapFilter === 'All' || r.status === currentWorkerMapFilter));
  list.forEach(r => {
    const m = L.circleMarker([r.lat, r.lng], { radius: 9, color: getPinColor(r.status), fillColor: getPinColor(r.status), fillOpacity: 0.85 })
      .addTo(workerMap)
      .bindPopup(`<div class="worker-map-popup"><span class="map-popup-status">${escapeHtml(r.status)}</span><p><strong>${escapeHtml(r.type)}</strong><br>${escapeHtml(r.location)}</p><a target="_blank" href="https://www.google.com/maps?q=${r.lat},${r.lng}">Directions →</a></div>`);
    workerMarkers.push(m);
  });
  const countEl = document.getElementById('workerMapCount');
  if (countEl) countEl.textContent = `Showing ${list.length} mapped task${list.length === 1 ? '' : 's'}`;
  setTimeout(() => workerMap.invalidateSize(), 150);
}

function filterWorkerMap(status, btn) {
  currentWorkerMapFilter = status;
  document.querySelectorAll('.map-filter').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  refreshWorkerMap();
}

function refreshAdminMap() {
  const el = document.getElementById('adminMap');
  if (!el || typeof L === 'undefined') return;
  if (!adminMap) {
    adminMap = L.map('adminMap').setView([12.9716, 77.5946], 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(adminMap);
  }
  adminMarkers.forEach(m => adminMap.removeLayer(m));
  adminMarkers = [];
  const mapped = reports.filter(r => r.lat != null && r.lng != null);
  mapped.forEach(r => {
    const m = L.circleMarker([r.lat, r.lng], { radius: 9, color: getPinColor(r.status), fillColor: getPinColor(r.status), fillOpacity: 0.85 })
      .addTo(adminMap)
      .bindPopup(`<strong>${escapeHtml(r.type)}</strong><br>${escapeHtml(r.location)}<br>Status: ${escapeHtml(r.status)}<br>Worker: ${escapeHtml(r.assignedWorkerName || 'Unassigned')}`);
    adminMarkers.push(m);
  });
  const countEl = document.getElementById('adminMapCount');
  if (countEl) countEl.textContent = `Showing ${mapped.length} mapped complaint${mapped.length === 1 ? '' : 's'}`;
  setTimeout(() => adminMap.invalidateSize(), 150);
}

// Submit handler for Citizen Report Form
document.addEventListener('DOMContentLoaded', () => {
  const reportForm = document.getElementById('reportForm');
  if (!reportForm) return;
  reportForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (!currentUser) return showToast('Please sign in first');

    const type = document.getElementById('issueType').value;
    const location = document.getElementById('issueLocation').value.trim();
    const description = document.getElementById('issueDescription').value.trim();
    const fileEl = document.getElementById('issuePhoto');
    const createdAtRaw = new Date().toISOString();

    const saveReport = async (photoData) => {
      const newReport = {
        id: 'R' + Date.now(),
        type,
        location,
        description,
        status: 'Pending',
        citizenName: currentUser.name,
        citizenMobile: currentUser.mobile || '',
        photo: photoData || '',
        afterPhoto: '',
        workerNote: '',
        assignedWorkerId: '',
        assignedWorkerName: '',
        lat: selectedReportLat,
        lng: selectedReportLng,
        createdAtRaw,
        resolvedAtRaw: null,
        createdAt: new Date(createdAtRaw).toLocaleString(),
        resolvedAt: ''
      };

      if (window.supabaseClient) {
           const { error } = await window.supabaseClient.from('reports').insert([{
      id: 'CC-' + Date.now() + '-' + Math.floor(Math.random() * 1000),

      type: newReport.type,
      location: newReport.location,
      description: newReport.description,
      status: 'Pending',
      citizen_name: newReport.citizenName,
      citizen_mobile: newReport.citizenMobile,
      photo: newReport.photo || null,
      lat: newReport.lat,
      lng: newReport.lng,
      created_at: newReport.createdAtRaw
    }]);
    if (error) {
      console.error(error);
      showToast(`Cloud sync failed: ${error.message}`);
    }

      }

      reports.unshift(newReport);
      saveLocalReports();
      reportForm.reset();
      selectedReportLat = null;
      selectedReportLng = null;
      document.getElementById('photoPreview').innerHTML = '';
      document.getElementById('locationStatus').textContent = '';
      document.getElementById('aiSuggestionBox').hidden = true;
      document.getElementById('aiDuplicateBox').hidden = true;
      renderAllViews();
      showToast('Report submitted successfully ✓ (+20 eco-points)');
      navigate('community');
    };

    if (fileEl && fileEl.files && fileEl.files[0]) {
  compressImage(fileEl.files[0], 800, 0.6)
    .then((compressed) => saveReport(compressed))
    .catch(() => showToast('Could not read the selected photo.'));
} else {
  saveReport('');
}

  });
});
const _origRenderWorker = renderWorkerDashboard;
renderWorkerDashboard = function () {
  const box = document.getElementById('workerReports');
  if (!box || !currentUser || currentUser.role !== 'worker') return;
  const mine = reports.filter(r => String(r.assignedWorkerId) === String(currentUser.workerId));
  document.getElementById('pendingWorker').textContent = mine.filter(r => r.status === 'Pending').length;
  document.getElementById('progressWorker').textContent = mine.filter(r => r.status === 'In Progress').length;
  document.getElementById('resolvedWorker').textContent = mine.filter(r => r.status === 'Resolved').length;

  let list = reports;
  if (currentWorkerFilter === 'Mine') list = mine;
  else if (currentWorkerFilter !== 'All') list = reports.filter(r => r.status === currentWorkerFilter);

  box.innerHTML = list.length ? list.map(r => {
    const isMine = String(r.assignedWorkerId) === String(currentUser.workerId);
    const statusClass = r.status === 'Resolved' ? 'status-resolved' : r.status === 'In Progress' ? 'status-progress' : 'status-pending';
    const overdueHtml = isOverdue(r) ? `<span class="overdue-pill">⚠️ Overdue (${Math.floor(getHoursOpen(r))}h)</span>` : '';
    const resolvedTime = r.status === 'Resolved' && r.resolvedAtRaw && r.createdAtRaw
      ? ` • Resolved in ${formatDuration(new Date(r.resolvedAtRaw) - new Date(r.createdAtRaw))}` : '';
    const assignedTag = r.assignedWorkerName
      ? `<span class="assigned-pill">👷 ${escapeHtml(r.assignedWorkerName)}</span>`
      : `<span class="unassigned-pill">Unassigned</span>`;

    const controlsHtml = isMine ? `
      <label>Completion Note</label>
      <textarea id="note-${r.id}" rows="2" placeholder="Add field update...">${escapeHtml(r.workerNote || '')}</textarea>
      <label>Upload After Photo (optional)</label>
      <input type="file" id="after-${r.id}" accept="image/*" capture="environment">
      <div class="worker-actions">
        <button class="btn-progress" onclick="updateReportStatus('${r.id}','In Progress')">Mark In Progress</button>
        <button class="btn-resolved" onclick="updateReportStatus('${r.id}','Resolved')">Mark Resolved ✓</button>
      </div>` : `
      <p class="location-status">🔒 Read-only: ${r.assignedWorkerName ? `Assigned to <strong>${escapeHtml(r.assignedWorkerName)}</strong>` : 'Awaiting Admin assignment'}.</p>`;

    return `
      <article class="worker-report">
        <span class="badge ${statusClass}">${escapeHtml(r.status)}</span>${assignedTag}${overdueHtml}
        <h3>${escapeHtml(r.type)} — ${escapeHtml(r.location)}</h3>
        <p>${escapeHtml(r.description)}</p>
        <small>Reported ${formatRelativeTime(r.createdAtRaw)}${resolvedTime}</small>
        ${r.photo ? `<img class="report-photo" src="${escapeHtml(r.photo)}" alt="Issue photo">` : ''}
        ${r.afterPhoto ? `<div class="resolved-proof"><strong>✓ Completion Proof</strong><img class="after-photo" src="${escapeHtml(r.afterPhoto)}" alt="Resolved proof"></div>` : ''}
        ${controlsHtml}
      </article>`;
  }).join('') : '<p class="location-status">No tasks match this filter.</p>';
};

const _origUpdateStatus = updateReportStatus;
updateReportStatus = async function (reportId, newStatus) {
  const r = reports.find(x => String(x.id) === String(reportId));
  if (!r) return;
  if (currentUser && currentUser.role === 'worker' && String(r.assignedWorkerId) !== String(currentUser.workerId)) {
    return showToast('You can only update reports assigned to you');
  }
  return _origUpdateStatus(reportId, newStatus);
};

// 2. Enhanced Leaflet Map Rendering (auto-fit bounds + richer popups)
function fitMapToMarkers(map, markers) {
  if (!markers.length) return;
  const group = L.featureGroup(markers);
  map.fitBounds(group.getBounds().pad(0.2), { maxZoom: 15 });
}

refreshCitizenMap = function () {
  const el = document.getElementById('realMap');
  if (!el || typeof L === 'undefined') return;
  if (!realMap) {
    realMap = L.map('realMap').setView([12.9716, 77.5946], 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(realMap);
  }
  citizenMarkers.forEach(m => realMap.removeLayer(m));
  citizenMarkers = [];
  reports.filter(r => r.lat != null && r.lng != null).forEach(r => {
    const color = getPinColor(r.status);
    const m = L.circleMarker([r.lat, r.lng], { radius: 9, color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.92 })
      .addTo(realMap)
      .bindPopup(`<div class="worker-map-popup"><span class="map-popup-status">${escapeHtml(r.status)}</span><p><strong>${escapeHtml(r.type)}</strong><br>${escapeHtml(r.location)}</p><small>Worker: ${escapeHtml(r.assignedWorkerName || 'Unassigned')}</small></div>`);
    citizenMarkers.push(m);
  });
  fitMapToMarkers(realMap, citizenMarkers);
  setTimeout(() => realMap.invalidateSize(), 150);
};

refreshWorkerMap = function () {
  const el = document.getElementById('workerMap');
  if (!el || typeof L === 'undefined') return;
  if (!workerMap) {
    workerMap = L.map('workerMap').setView([12.9716, 77.5946], 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(workerMap);
  }
  workerMarkers.forEach(m => workerMap.removeLayer(m));
  workerMarkers = [];
  const list = reports.filter(r => r.lat != null && r.lng != null && (currentWorkerMapFilter === 'All' || r.status === currentWorkerMapFilter));
  list.forEach(r => {
    const color = getPinColor(r.status);
    const m = L.circleMarker([r.lat, r.lng], { radius: 9, color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.92 })
      .addTo(workerMap)
      .bindPopup(`<div class="worker-map-popup"><span class="map-popup-status">${escapeHtml(r.status)}</span><p><strong>${escapeHtml(r.type)}</strong><br>${escapeHtml(r.location)}</p><small>Assigned: ${escapeHtml(r.assignedWorkerName || 'Unassigned')}</small><br><a target="_blank" href="https://www.google.com/maps?q=${r.lat},${r.lng}">Open in Google Maps →</a></div>`);
    workerMarkers.push(m);
  });
  const countEl = document.getElementById('workerMapCount');
  if (countEl) countEl.textContent = `Showing ${list.length} mapped task${list.length === 1 ? '' : 's'}`;
  fitMapToMarkers(workerMap, workerMarkers);
  setTimeout(() => workerMap.invalidateSize(), 150);
};

refreshAdminMap = function () {
  const el = document.getElementById('adminMap');
  if (!el || typeof L === 'undefined') return;
  if (!adminMap) {
    adminMap = L.map('adminMap').setView([12.9716, 77.5946], 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap' }).addTo(adminMap);
  }
  adminMarkers.forEach(m => adminMap.removeLayer(m));
  adminMarkers = [];
  const mapped = reports.filter(r => r.lat != null && r.lng != null);
  mapped.forEach(r => {
    const color = getPinColor(r.status);
    const m = L.circleMarker([r.lat, r.lng], { radius: 9, color: '#fff', weight: 2, fillColor: color, fillOpacity: 0.92 })
      .addTo(adminMap)
      .bindPopup(`<div class="worker-map-popup"><span class="map-popup-status">${escapeHtml(r.status)}</span><p><strong>${escapeHtml(r.type)}</strong><br>${escapeHtml(r.location)}</p><small>By ${escapeHtml(r.citizenName)} • Worker: ${escapeHtml(r.assignedWorkerName || 'Unassigned')}</small><br><a target="_blank" href="https://www.google.com/maps?q=${r.lat},${r.lng}">Open in Google Maps →</a></div>`);
    adminMarkers.push(m);
  });
  const countEl = document.getElementById('adminMapCount');
  if (countEl) countEl.textContent = `Showing ${mapped.length} mapped complaint${mapped.length === 1 ? '' : 's'}`;
  fitMapToMarkers(adminMap, adminMarkers);
  setTimeout(() => adminMap.invalidateSize(), 150);
};
// 3. Manual Location Autocomplete (OpenStreetMap Nominatim)
document.addEventListener('DOMContentLoaded', () => {
  const locInput = document.getElementById('issueLocation');
  const sugBox = document.getElementById('locationSuggestions');
  const statusEl = document.getElementById('locationStatus');
  if (!locInput || !sugBox) return;

  locInput.addEventListener('input', () => {
    const q = locInput.value.trim();
    clearTimeout(suggestTimer);
    if (q.length < 3) {
      sugBox.innerHTML = '';
      return;
    }
    suggestTimer = setTimeout(async () => {
      sugBox.innerHTML = '<div class="location-suggestion loading">Searching locations…</div>';
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=in&q=${encodeURIComponent(q)}`);
        const data = await res.json();
        if (!data.length) {
          sugBox.innerHTML = '<div class="location-suggestion loading">No matching places found</div>';
          return;
        }
        sugBox.innerHTML = data.map(p => {
          const safeName = escapeHtml(p.display_name);
          return `<button type="button" class="location-suggestion" data-lat="${p.lat}" data-lng="${p.lon}" data-name="${safeName}">📍 ${safeName}</button>`;
        }).join('');
        sugBox.querySelectorAll('button').forEach(btn => {
          btn.addEventListener('click', () => {
            locInput.value = btn.getAttribute('data-name');
            selectedReportLat = Number(btn.getAttribute('data-lat'));
            selectedReportLng = Number(btn.getAttribute('data-lng'));
            sugBox.innerHTML = '';
            if (statusEl) statusEl.textContent = `Location selected ✓ (${selectedReportLat.toFixed(5)}, ${selectedReportLng.toFixed(5)})`;
          });
        });
      } catch (err) {
        sugBox.innerHTML = '';
      }
    }, 500);
  });
});
/* =========================================================
   BENGALURU UPGRADE PATCH (PASTE AT BOTTOM OF script.js)
   ========================================================= */
const BLR_CENTER = [12.9716, 77.5946];
const BLR_BOUNDS = [
  [12.7343, 77.3792], // South-West
  [13.1737, 77.8827]  // North-East
];

const BLR_AREAS = [
  { name: 'Indiranagar', lat: 12.9784, lng: 77.6408, zone: 'East Division' },
  { name: 'Koramangala', lat: 12.9352, lng: 77.6245, zone: 'South Division' },
  { name: 'Jayanagar', lat: 12.9308, lng: 77.5838, zone: 'South Division' },
  { name: 'JP Nagar', lat: 12.9063, lng: 77.5857, zone: 'South Division' },
  { name: 'Malleswaram', lat: 13.0031, lng: 77.5643, zone: 'West Division' },
  { name: 'Rajajinagar', lat: 12.9982, lng: 77.5530, zone: 'West Division' },
  { name: 'Hebbal', lat: 13.0358, lng: 77.5970, zone: 'North Division' },
  { name: 'Yelahanka', lat: 13.1007, lng: 77.5963, zone: 'North Division' },
  { name: 'Whitefield', lat: 12.9698, lng: 77.7500, zone: 'East Division' },
  { name: 'Marathahalli', lat: 12.9591, lng: 77.6974, zone: 'East Division' },
  { name: 'Electronic City', lat: 12.8452, lng: 77.6602, zone: 'South Division' },
  { name: 'BTM Layout', lat: 12.9166, lng: 77.6101, zone: 'South Division' },
  { name: 'Banashankari', lat: 12.9255, lng: 77.5468, zone: 'South Division' },
  { name: 'Basavanagudi', lat: 12.9406, lng: 77.5738, zone: 'South Division' },
  { name: 'HSR Layout', lat: 12.9121, lng: 77.6446, zone: 'South Division' },
  { name: 'MG Road', lat: 12.9756, lng: 77.6066, zone: 'Central Division' },
  { name: 'Yeshwanthpur', lat: 13.0285, lng: 77.5400, zone: 'West Division' },
  { name: 'Kengeri', lat: 12.9077, lng: 77.4820, zone: 'West Division' },
  { name: 'RT Nagar', lat: 13.0206, lng: 77.5979, zone: 'North Division' },
  { name: 'Vijayanagar', lat: 12.9719, lng: 77.5301, zone: 'West Division' },
  { name: 'KR Puram', lat: 13.0170, lng: 77.7044, zone: 'East Division' },
  { name: 'Bellandur', lat: 12.9304, lng: 77.6784, zone: 'East Division' },
  { name: 'Bommanahalli', lat: 12.9038, lng: 77.6242, zone: 'South Division' },
  { name: 'RR Nagar', lat: 12.9141, lng: 77.5200, zone: 'West Division' },
  { name: 'Shivajinagar', lat: 12.9857, lng: 77.6057, zone: 'Central Division' }
];

// 1. Lock every Leaflet map to Bengaluru
(function lockMapsToBengaluru() {
  if (typeof L === 'undefined' || !L.map || L._blrLocked) return;
  const origMap = L.map;
  L.map = function (id, options = {}) {
    const merged = Object.assign({
      center: BLR_CENTER,
      zoom: 11,
      minZoom: 10,
      maxZoom: 18,
      maxBounds: BLR_BOUNDS,
      maxBoundsViscosity: 1.0
    }, options);
    const map = origMap.call(this, id, merged);
    map.setMaxBounds(BLR_BOUNDS);
    map.setMinZoom(10);
    return map;
  };
  L._blrLocked = true;
})();

// 2. Bengaluru-only autocomplete + Worker zone coordinates
document.addEventListener('DOMContentLoaded', () => {
  const locInput = document.getElementById('issueLocation');
  const sugBox = document.getElementById('locationSuggestions');
  const statusEl = document.getElementById('locationStatus');

  if (locInput && sugBox) {
    const newLocInput = locInput.cloneNode(true);
    locInput.parentNode.replaceChild(newLocInput, locInput);
    newLocInput.placeholder = 'Search Bengaluru area (e.g., Indiranagar, Koramangala)...';

    newLocInput.addEventListener('input', () => {
      const q = newLocInput.value.trim().toLowerCase();
      clearTimeout(suggestTimer);
      if (q.length < 2) { sugBox.innerHTML = ''; return; }

      const localMatches = BLR_AREAS.filter(a => a.name.toLowerCase().includes(q));
      if (localMatches.length) {
        sugBox.innerHTML = localMatches.slice(0, 5).map(a =>
          `<button type="button" class="location-suggestion" data-lat="${a.lat}" data-lng="${a.lng}" data-name="${escapeHtml(a.name)}, Bengaluru">📍 ${escapeHtml(a.name)}, Bengaluru (${escapeHtml(a.zone)})</button>`
        ).join('');
        sugBox.querySelectorAll('button').forEach(btn => {
          btn.addEventListener('click', () => {
            newLocInput.value = btn.getAttribute('data-name');
            selectedReportLat = Number(btn.getAttribute('data-lat'));
            selectedReportLng = Number(btn.getAttribute('data-lng'));
            sugBox.innerHTML = '';
            if (statusEl) statusEl.textContent = `Bengaluru area ✓ (${selectedReportLat.toFixed(4)}, ${selectedReportLng.toFixed(4)})`;
          });
        });
      }

      suggestTimer = setTimeout(async () => {
        try {
          const url = `https://nominatim.openstreetmap.org/search?format=json&limit=5&countrycodes=in&bounded=1&viewbox=77.3792,13.1737,77.8827,12.7343&q=${encodeURIComponent(q + ' Bengaluru')}`;
          const res = await fetch(url);
          const data = await res.json();
          if (data.length) {
            sugBox.innerHTML = data.map(p =>
              `<button type="button" class="location-suggestion" data-lat="${p.lat}" data-lng="${p.lon}" data-name="${escapeHtml(p.display_name)}">📍 ${escapeHtml(p.display_name)}</button>`
            ).join('');
            sugBox.querySelectorAll('button').forEach(btn => {
              btn.addEventListener('click', () => {
                newLocInput.value = btn.getAttribute('data-name');
                selectedReportLat = Number(btn.getAttribute('data-lat'));
                selectedReportLng = Number(btn.getAttribute('data-lng'));
                sugBox.innerHTML = '';
                if (statusEl) statusEl.textContent = `Location selected ✓ (${selectedReportLat.toFixed(5)}, ${selectedReportLng.toFixed(5)})`;
              });
            });
          }
        } catch (err) {}
      }, 450);
    });
  }

  const addWorkerForm = document.getElementById('addWorkerForm');
  const zoneInput = document.getElementById('newWorkerZone');
  if (zoneInput && !document.getElementById('blrWorkerZones')) {
    const dl = document.createElement('datalist');
    dl.id = 'blrWorkerZones';
    BLR_AREAS.forEach(a => {
      const opt = document.createElement('option');
      opt.value = `${a.name} (${a.zone})`;
      dl.appendChild(opt);
    });
    document.body.appendChild(dl);
    zoneInput.setAttribute('list', 'blrWorkerZones');
  }
  if (addWorkerForm) {
    addWorkerForm.addEventListener('submit', () => {
      setTimeout(() => {
        const last = registeredWorkers[registeredWorkers.length - 1];
        if (!last) return;
        const match = BLR_AREAS.find(a => (last.zone || '').toLowerCase().includes(a.name.toLowerCase()));
        if (match) {
          last.lat = match.lat;
          last.lng = match.lng;
          saveWorkers();
        }
      }, 0);
    });
  }
});
/* =========================================================
   FORCE-WORKING MARK RESOLVED + LOCK + PHOTO CHECK
   (Paste at the very bottom of script.js)
   ========================================================= */
(function () {
  // 1. Always sync Supabase cleanly so deleted rows disappear
  refreshReportsFromCloud = async function () {
    if (window.supabaseClient) {
      try {
        const { data, error } = await window.supabaseClient
          .from('reports')
          .select('*')
          .order('created_at', { ascending: false });
        if (!error && Array.isArray(data)) {
          reports = data.map(mapDbRowToReport);
          localStorage.setItem('cc_reports', JSON.stringify(reports));
          renderAllViews();
          return;
        }
      } catch (e) {}
    }
    reports = JSON.parse(localStorage.getItem('cc_reports') || '[]');
    renderAllViews();
  };

  // 2. Direct, unblocked updateReportStatus (no silent hanging)
  updateReportStatus = async function (reportId, newStatus) {
    const r = reports.find(x => String(x.id) === String(reportId));
    if (!r) {
      return showToast('Error: Report not found (ID mismatch).');
    }

    if (currentUser && currentUser.role === 'worker' && String(r.assignedWorkerId) !== String(currentUser.workerId)) {
      return showToast('You can only update reports assigned to you.');
    }

    if (r.status === 'Resolved') {
      return showToast('This complaint is already Resolved and locked.');
    }

    const noteEl = document.getElementById(`note-${reportId}`);
    const fileEl = document.getElementById(`after-${reportId}`);
    const note = noteEl ? noteEl.value.trim() : (r.workerNote || '');
    const hasNewPhoto = fileEl && fileEl.files && fileEl.files[0];

    if (newStatus === 'Resolved' && !hasNewPhoto && !r.afterPhoto) {
      if (fileEl) fileEl.focus();
      return showToast('Please upload the cleaned photo before marking Resolved!');
    }

    const applyUpdate = async (afterDataUrl) => {
      r.status = newStatus;
      r.workerNote = note;
      if (afterDataUrl) r.afterPhoto = afterDataUrl;
      if (newStatus === 'Resolved') {
        r.resolvedAtRaw = new Date().toISOString();
        r.resolvedAt = new Date().toLocaleString();
      }

      try {
        saveLocalReports();
      } catch (e) {
        showToast('Photo too large for local storage—try a smaller photo.');
      }

      renderAllViews();
      showToast(`Marked as ${newStatus} ✓`);

      if (window.supabaseClient) {
        try {
          const { error } = await window.supabaseClient
            .from('reports')
            .update({
              status: newStatus,
              worker_note: note,
              after_photo: r.afterPhoto || null,
              resolved_at: newStatus === 'Resolved' ? r.resolvedAtRaw : null
            })
            .eq('id', r.id);

          if (error) {
            showToast(`Cloud sync error: ${error.message}`);
          }
        } catch (err) {
          showToast(`Network error: ${err.message}`);
        }
      }
    };

if (hasNewPhoto) {
  compressImage(fileEl.files[0], 800, 0.6)
    .then((compressed) => applyUpdate(compressed))
    .catch(() => showToast('Could not read the selected photo.'));
} else {
  applyUpdate(null);
}
  };
   // 3. Replace buttons with "Resolved & Locked" once resolved
  const _prevRenderWorker = renderWorkerDashboard;
  renderWorkerDashboard = function () {
    _prevRenderWorker();
    const box = document.getElementById('workerReports');
    if (!box) return;
    box.querySelectorAll('.worker-report').forEach(card => {
      const badge = card.querySelector('.badge');
      if (badge && badge.textContent.trim() === 'Resolved') {
        const actions = card.querySelector('.worker-actions');
        if (actions) {
          actions.innerHTML = '<p class="location-status">✅ <strong>Resolved & Locked</strong> — No further changes allowed.</p>';
        }
        const fileInput = card.querySelector('input[type="file"]');
        const noteArea = card.querySelector('textarea');
        if (fileInput) fileInput.disabled = true;
        if (noteArea) noteArea.disabled = true;
      }
    });
  };
})();
/* =========================================================
   ADMIN LOGIN ROLE FIX (Paste at very bottom of script.js)
   ========================================================= */
(function () {
  const _origShowLogin = showLogin;
  showLogin = function (role) {
    selectedRole = role;
    _origShowLogin(role);
  };

  document.addEventListener('DOMContentLoaded', () => {
    const loginForm = document.getElementById('loginForm');
    if (!loginForm) return;

    loginForm.addEventListener('submit', (e) => {
      if (selectedRole !== 'admin') return;
      e.preventDefault();
      e.stopImmediatePropagation();

      const codeEl = document.getElementById('adminAccessCode') ||
                     document.getElementById('adminCode') ||
                     document.querySelector('#adminLoginFields input');
      const entered = codeEl ? codeEl.value.trim() : '';

      if (entered !== ADMIN_ACCESS_CODE) {
        return showToast('Invalid Admin access code.');
      }

      currentUser = {
        role: 'admin',
        name: 'Head Supervisor',
        zone: 'All City Wards'
      };
      localStorage.setItem('cc_user', JSON.stringify(currentUser));
      applySession();
      showToast('Signed in as Admin ✓');
    }, true);
  });
})();
/* =========================================================
   ADMIN PORTAL: LOCK ASSIGNED WORKER + % ANALYTICS BAR
   (Paste at the very bottom of script.js)
   ========================================================= */
(function () {
  // 1. Prevent reassigning once a worker is already assigned
  const _origAssignWorker = typeof assignWorkerToReport === 'function' ? assignWorkerToReport : null;
  assignWorkerToReport = async function (reportId) {
    const r = reports.find(x => String(x.id) === String(reportId));
    if (r && r.assignedWorkerId) {
      return showToast(`Already assigned to ${r.assignedWorkerName || 'a worker'} and locked.`);
    }
    if (_origAssignWorker) return _origAssignWorker(reportId);
  };

  // 2. Lock assigned cards + render percentage breakdown at bottom of Admin Portal
  const _prevRenderAdmin = renderAdminDashboard;
  renderAdminDashboard = function () {
    _prevRenderAdmin();

    const box = document.getElementById('adminReports');
    if (!box) return;

    // Lock each report card that already has an assigned worker
    box.querySelectorAll('.worker-report').forEach(card => {
      const assignBtn = card.querySelector('.btn-assign');
      const assignBox = card.querySelector('.assign-box');
      if (!assignBtn || !assignBox) return;

      const onclickAttr = assignBtn.getAttribute('onclick') || '';
      const match = onclickAttr.match(/assignWorkerToReport\(['"]([^'"]+)['"]\)/);
      if (!match) return;

      const reportId = match[1];
      const r = reports.find(x => String(x.id) === String(reportId));
      if (r && r.assignedWorkerId) {
        assignBox.innerHTML = `<p class="location-status">🔒 <strong>Assigned to ${escapeHtml(r.assignedWorkerName || 'Worker #' + r.assignedWorkerId)}</strong> — Locked (cannot be reassigned).</p>`;
      }
    });

    // Add / update Pending, In Progress & Resolved percentage breakdown at the bottom
    const total = reports.length;
    const pending = reports.filter(r => r.status === 'Pending').length;
    const inProgress = reports.filter(r => r.status === 'In Progress').length;
    const resolved = reports.filter(r => r.status === 'Resolved').length;

    const pPct = total ? Math.round((pending / total) * 100) : 0;
    const iPct = total ? Math.round((inProgress / total) * 100) : 0;
    const rPct = total ? Math.round((resolved / total) * 100) : 0;

    let statsEl = document.getElementById('adminPercentSummary');
    if (!statsEl) {
      statsEl = document.createElement('div');
      statsEl.id = 'adminPercentSummary';
      statsEl.style.cssText = 'margin-top:18px;padding:14px;border-radius:12px;border:1px solid rgba(128,128,128,0.25);background:rgba(128,128,128,0.06);';
      box.parentNode.appendChild(statsEl);
    }

    statsEl.innerHTML = `
      <h3 style="margin:0 0 10px 0;font-size:15px;">📊 Complaint Status Breakdown (${total} total)</h3>
      <div style="display:flex;height:12px;border-radius:999px;overflow:hidden;background:#e5e7eb;margin-bottom:10px;">
        <div style="width:${rPct}%;background:#18844c;" title="Resolved ${rPct}%"></div>
        <div style="width:${iPct}%;background:#2863ad;" title="In Progress ${iPct}%"></div>
        <div style="width:${pPct}%;background:#d92d20;" title="Pending ${pPct}%"></div>
      </div>
      <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;font-size:13px;">
        <span style="color:#18844c;"><strong>● Resolved:</strong> ${rPct}% (${resolved})</span>
        <span style="color:#2863ad;"><strong>● In Progress:</strong> ${iPct}% (${inProgress})</span>
        <span style="color:#d92d20;"><strong>● Pending:</strong> ${pPct}% (${pending})</span>
      </div>
    `;
  };
})();
/* =========================================================
   ADMIN PORTAL: LOCK ASSIGNED WORKER + CIRCLE % CHART
   (Hidden on "Unassigned" filter; paste at bottom of script.js)
   ========================================================= */
(function () {
  // 1. Prevent reassigning once a worker is already assigned
  const _origAssignWorker = typeof assignWorkerToReport === 'function' ? assignWorkerToReport : null;
  assignWorkerToReport = async function (reportId) {
    const r = reports.find(x => String(x.id) === String(reportId));
    if (r && r.assignedWorkerId) {
      return showToast(`Already assigned to ${r.assignedWorkerName || 'a worker'} and locked.`);
    }
    if (_origAssignWorker) return _origAssignWorker(reportId);
  };

  // 2. Lock assigned cards + show circular % chart on all filters EXCEPT "Unassigned"
  const _prevRenderAdmin = renderAdminDashboard;
  renderAdminDashboard = function () {
    _prevRenderAdmin();

    const box = document.getElementById('adminReports');
    if (!box) return;

    // Lock each report card that already has an assigned worker
    box.querySelectorAll('.worker-report').forEach(card => {
      const assignBtn = card.querySelector('.btn-assign');
      const assignBox = card.querySelector('.assign-box');
      if (!assignBtn || !assignBox) return;

      const onclickAttr = assignBtn.getAttribute('onclick') || '';
      const match = onclickAttr.match(/assignWorkerToReport\(['"]([^'"]+)['"]\)/);
      if (!match) return;

      const reportId = match[1];
      const r = reports.find(x => String(x.id) === String(reportId));
      if (r && r.assignedWorkerId) {
        assignBox.innerHTML = `<p class="location-status">🔒 <strong>Assigned to ${escapeHtml(r.assignedWorkerName || 'Worker #' + r.assignedWorkerId)}</strong> — Locked (cannot be reassigned).</p>`;
      }
    });

    // Get or create the chart container at the bottom
    let statsEl = document.getElementById('adminPercentSummary');
    if (!statsEl) {
      statsEl = document.createElement('div');
      statsEl.id = 'adminPercentSummary';
      statsEl.style.cssText = 'margin-top:18px;padding:16px;border-radius:14px;border:1px solid rgba(128,128,128,0.25);background:rgba(128,128,128,0.06);';
      box.parentNode.appendChild(statsEl);
    }

    // Hide the circle chart when viewing the "Unassigned" filter
    if (currentAdminFilter === 'Unassigned') {
      statsEl.hidden = true;
      return;
    }
    statsEl.hidden = false;

    const total = reports.length;
    const pending = reports.filter(r => r.status === 'Pending').length;
    const inProgress = reports.filter(r => r.status === 'In Progress').length;
    const resolved = reports.filter(r => r.status === 'Resolved').length;

    const pPct = total ? Math.round((pending / total) * 100) : 0;
    const iPct = total ? Math.round((inProgress / total) * 100) : 0;
    const rPct = total ? Math.round((resolved / total) * 100) : 0;

    // Donut gradient stops
    const rEnd = rPct;
    const iEnd = rPct + iPct;
    const donutBg = total
      ? `conic-gradient(#18844c 0% ${rEnd}%, #2863ad ${rEnd}% ${iEnd}%, #d92d20 ${iEnd}% 100%)`
      : '#e5e7eb';

    statsEl.innerHTML = `
      <h3 style="margin:0 0 14px 0;font-size:15px;">📊 Complaint Status Breakdown</h3>
      <div style="display:flex;align-items:center;justify-content:space-around;flex-wrap:wrap;gap:16px;">
        <div style="position:relative;width:130px;height:130px;border-radius:50%;background:${donutBg};display:flex;align-items:center;justify-content:center;flex-shrink:0;">
          <div style="width:86px;height:86px;border-radius:50%;background:var(--card-bg, #ffffff);display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,0.08);">
            <strong style="font-size:20px;line-height:1;">${total}</strong>
            <small style="font-size:11px;opacity:0.75;margin-top:2px;">Total</small>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;font-size:13px;min-width:145px;">
          <div style="display:flex;justify-content:space-between;gap:12px;">
            <span style="color:#18844c;">● <strong>Resolved</strong></span>
            <span>${rPct}% (${resolved})</span>
          </div>
          <div style="display:flex;justify-content:space-between;gap:12px;">
            <span style="color:#2863ad;">● <strong>In Progress</strong></span>
            <span>${iPct}% (${inProgress})</span>
          </div>
          <div style="display:flex;justify-content:space-between;gap:12px;">
            <span style="color:#d92d20;">● <strong>Pending</strong></span>
            <span>${pPct}% (${pending})</span>
          </div>
        </div>
      </div>
    `;
  };
})();
/* =========================================================
   FORCE CLEAN SUPABASE SYNC (Clear stale localStorage cache)
   (Paste at the very bottom of script.js)
   ========================================================= */
(function () {
  // 1. Immediately clear old cached reports once on load if Supabase is connected
  if (window.supabaseClient) {
    localStorage.removeItem('cc_reports');
  }

  // 2. Always overwrite local cache with live Supabase data (even if empty [])
  refreshReportsFromCloud = async function () {
    if (!window.supabaseClient) {
      reports = [];
      localStorage.removeItem('cc_reports');
      renderAllViews();
      return showToast('Supabase not connected — showing 0 reports.');
    }

    try {
      const { data, error } = await window.supabaseClient
        .from('reports')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) {
        reports = [];
        localStorage.removeItem('cc_reports');
        renderAllViews();
        return showToast(`Supabase error: ${error.message}`);
      }

      reports = Array.isArray(data) ? data.map(mapDbRowToReport) : [];
      localStorage.setItem('cc_reports', JSON.stringify(reports));
      renderAllViews();
      showToast(`Synced ${reports.length} live report(s) ✓`);
    } catch (err) {
      showToast(`Network error: ${err.message}`);
    }
  };
})();

/* =========================================================
   SAFE SUPABASE SYNC + SLEEK CIRCULAR '+' QUICK REPORT
   (No Dark Mode; hides automatically on the Report section)
   ========================================================= */
(function () {
  // 1. Safe sync: only wipe cache if Supabase actually returns live data
  refreshReportsFromCloud = async function () {
    if (window.supabaseClient) {
      try {
        const { data, error } = await window.supabaseClient
          .from('reports')
          .select('*')
          .order('created_at', { ascending: false });

        if (!error && Array.isArray(data)) {
          reports = data.map(mapDbRowToReport);
          localStorage.setItem('cc_reports', JSON.stringify(reports));
          renderAllViews();
          return showToast(`Synced ${reports.length} live report(s) ✓`);
        }
        if (error) {
          showToast(`Supabase error: ${error.message}`);
        }
      } catch (err) {
        showToast(`Network error: ${err.message}`);
      }
    }
    reports = JSON.parse(localStorage.getItem('cc_reports') || '[]');
    renderAllViews();
  };

  // 2. Remove any old Dark Mode button/class if present
  function removeDarkMode() {
    document.body.classList.remove('cc-dark');
    localStorage.removeItem('cc_dark');
    const oldToggle = document.getElementById('ccDarkToggle');
    if (oldToggle) oldToggle.remove();
    const oldStyle = document.getElementById('cc-dark-style');
    if (oldStyle) oldStyle.remove();
  }

  // 3. Show/hide Quick Report button depending on active page & role
  function updateQuickReportVisibility() {
    const fab = document.getElementById('ccQuickReportBtn');
    if (!fab) return;
    const isCitizen = currentUser && currentUser.role === 'citizen';
    const reportPage = document.getElementById('reportPage');
    const isOnReportPage = reportPage && reportPage.classList.contains('active');
    const citizenApp = document.getElementById('citizenApp');
    const isCitizenVisible = citizenApp && !citizenApp.hidden;

    fab.style.display = (isCitizen && isCitizenVisible && !isOnReportPage) ? 'flex' : 'none';
  }

  // Hook into navigation, login, and logout so visibility stays accurate
  if (typeof navigate === 'function') {
    const _origNavigate = navigate;
    navigate = function (page) {
      _origNavigate(page);
      updateQuickReportVisibility();
    };
  }
  if (typeof applySession === 'function') {
    const _origApplySession = applySession;
    applySession = function () {
      _origApplySession();
      updateQuickReportVisibility();
    };
  }
  if (typeof logout === 'function') {
    const _origLogout = logout;
    logout = function () {
      _origLogout();
      updateQuickReportVisibility();
    };
  }

  // 4. Sleek circular '+' button (Citizen portal only)
  document.addEventListener('DOMContentLoaded', () => {
    removeDarkMode();

    if (!document.getElementById('ccQuickReportBtn')) {
      const fab = document.createElement('button');
      fab.id = 'ccQuickReportBtn';
      fab.type = 'button';
      fab.setAttribute('aria-label', 'Quick Report');
      fab.innerHTML = `
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none"
             stroke="currentColor" stroke-width="2.6"
             stroke-linecap="round" stroke-linejoin="round">
          <line x1="12" y1="5" x2="12" y2="19"></line>
          <line x1="5" y1="12" x2="19" y2="12"></line>
        </svg>
      `;
      fab.style.cssText = `
        position: fixed;
        right: 18px;
        bottom: 82px;
        z-index: 9999;
        width: 54px;
        height: 54px;
        padding: 0;
        display: none;
        align-items: center;
        justify-content: center;
        background: linear-gradient(135deg, #22c55e, #15803d);
        color: #ffffff;
        border: none;
        border-radius: 50%;
        cursor: pointer;
        box-shadow: 0 6px 18px rgba(21, 128, 61, 0.42);
        transition: transform 0.15s ease, box-shadow 0.15s ease;
      `;
      fab.onpointerdown = () => { fab.style.transform = 'scale(0.92)'; };
      fab.onpointerup = () => { fab.style.transform = 'scale(1)'; };
      fab.onpointerleave = () => { fab.style.transform = 'scale(1)'; };
      fab.onclick = () => navigate('report');
      document.body.appendChild(fab);
    }
    updateQuickReportVisibility();
  });
})();
/* =========================================================
   ADMIN PORTAL: LOCK ASSIGNED WORKER + UPGRADED CIRCLE CHART
   (Visible ONLY on "All" filter; paste at bottom of script.js)
   ========================================================= */
(function () {
  // 1. Prevent reassigning once a worker is already assigned
  const _origAssignWorker = typeof assignWorkerToReport === 'function' ? assignWorkerToReport : null;
  assignWorkerToReport = async function (reportId) {
    const r = reports.find(x => String(x.id) === String(reportId));
    if (r && r.assignedWorkerId) {
      return showToast(`Already assigned to ${r.assignedWorkerName || 'a worker'} and locked.`);
    }
    if (_origAssignWorker) return _origAssignWorker(reportId);
  };

  // 2. Lock assigned cards + render upgraded circular % chart ONLY on "All" filter
  const _prevRenderAdmin = renderAdminDashboard;
  renderAdminDashboard = function () {
    _prevRenderAdmin();

    const box = document.getElementById('adminReports');
    if (!box) return;

    // Lock each report card that already has an assigned worker
    box.querySelectorAll('.worker-report').forEach(card => {
      const assignBtn = card.querySelector('.btn-assign');
      const assignBox = card.querySelector('.assign-box');
      if (!assignBtn || !assignBox) return;

      const onclickAttr = assignBtn.getAttribute('onclick') || '';
      const match = onclickAttr.match(/assignWorkerToReport\(['"]([^'"]+)['"]\)/);
      if (!match) return;

      const reportId = match[1];
      const r = reports.find(x => String(x.id) === String(reportId));
      if (r && r.assignedWorkerId) {
        assignBox.innerHTML = `<p class="location-status">🔒 <strong>Assigned to ${escapeHtml(r.assignedWorkerName || 'Worker #' + r.assignedWorkerId)}</strong> — Locked (cannot be reassigned).</p>`;
      }
    });

    // Get or create the chart container at the bottom
    let statsEl = document.getElementById('adminPercentSummary');
    if (!statsEl) {
      statsEl = document.createElement('div');
      statsEl.id = 'adminPercentSummary';
      box.parentNode.appendChild(statsEl);
    }

    // Show ONLY on the "All" reports filter
    if (currentAdminFilter !== 'All') {
      statsEl.style.display = 'none';
      return;
    }

    const total = reports.length;
    const pending = reports.filter(r => r.status === 'Pending').length;
    const inProgress = reports.filter(r => r.status === 'In Progress').length;
    const resolved = reports.filter(r => r.status === 'Resolved').length;

    const rPct = total ? Math.round((resolved / total) * 100) : 0;
    const iPct = total ? Math.round((inProgress / total) * 100) : 0;
    const pPct = total ? Math.max(0, 100 - rPct - iPct) : 0;

    const rEnd = rPct;
    const iEnd = rPct + iPct;
    const donutBg = total
      ? `conic-gradient(#16a34a 0% ${rEnd}%, #2563eb ${rEnd}% ${iEnd}%, #dc2626 ${iEnd}% 100%)`
      : '#e5e7eb';

    statsEl.style.cssText = `
      display: block;
      margin-top: 20px;
      padding: 18px;
      border-radius: 16px;
      background: #ffffff;
      border: 1px solid #e5e7eb;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.06);
    `;

    statsEl.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
        <h3 style="margin:0;font-size:15px;font-weight:700;color:#111827;">Complaint Status Overview</h3>
        <span style="font-size:12px;font-weight:600;color:#6b7280;background:#f3f4f6;padding:3px 9px;border-radius:999px;">${total} total</span>
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:18px;">
        <div style="position:relative;width:136px;height:136px;border-radius:50%;background:${donutBg};display:flex;align-items:center;justify-content:center;flex-shrink:0;margin:0 auto;box-shadow:inset 0 0 0 1px rgba(0,0,0,0.04), 0 4px 12px rgba(0,0,0,0.08);">
          <div style="width:88px;height:88px;border-radius:50%;background:#ffffff;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,0.06);">
            <strong style="font-size:22px;line-height:1;color:#111827;">${rPct}%</strong>
            <small style="font-size:10px;font-weight:600;letter-spacing:0.4px;text-transform:uppercase;color:#16a34a;margin-top:4px;">Resolved</small>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:9px;flex:1;min-width:165px;">
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-radius:10px;background:#f0fdf4;border:1px solid #dcfce7;">
            <span style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:#166534;">
              <span style="width:9px;height:9px;border-radius:50%;background:#16a34a;display:inline-block;"></span>Resolved
            </span>
            <span style="font-size:13px;font-weight:700;color:#166534;">${rPct}% <small style="font-weight:500;opacity:0.8;">(${resolved})</small></span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-radius:10px;background:#eff6ff;border:1px solid #dbeafe;">
            <span style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:#1e40af;">
              <span style="width:9px;height:9px;border-radius:50%;background:#2563eb;display:inline-block;"></span>In Progress
            </span>
            <span style="font-size:13px;font-weight:700;color:#1e40af;">${iPct}% <small style="font-weight:500;opacity:0.8;">(${inProgress})</small></span>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;border-radius:10px;background:#fef2f2;border:1px solid #fee2e2;">
            <span style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;color:#991b1b;">
              <span style="width:9px;height:9px;border-radius:50%;background:#dc2626;display:inline-block;"></span>Pending
            </span>
            <span style="font-size:13px;font-weight:700;color:#991b1b;">${pPct}% <small style="font-weight:500;opacity:0.8;">(${pending})</small></span>
          </div>
        </div>
      </div>
    `;
  };
})();
/* =========================================================
   EASY-TO-READ CSV EXPORT (Paste at bottom of script.js)
   ========================================================= */
function exportReportsCSV() {
  if (!reports || !reports.length) {
    return showToast('No reports available to export.');
  }

  // Clean, plain-English column headers
  const headers = [
    'Report ID',
    'Issue Type',
    'Location',
    'Description',
    'Current Status',
    'Priority',
    'Reported By',
    'Citizen Mobile',
    'Assigned Worker',
    'Worker Note',
    'Reported Date & Time',
    'Resolved Date & Time'
  ];

  // Safely wrap text for Excel / Google Sheets
  const cleanCell = (val) => {
    const str = String(val == null ? '' : val).replace(/\r?\n/g, ' ').trim();
    return `"${str.replace(/"/g, '""')}"`;
  };

  const rows = reports.map(r => {
    const assigned = r.assignedWorkerName
      ? `${r.assignedWorkerName} (ID: ${r.assignedWorkerId || '-'})`
      : 'Not assigned yet';

    const reportedOn = r.createdAtRaw
      ? new Date(r.createdAtRaw).toLocaleString('en-IN')
      : (r.createdAt || 'Not recorded');

    const resolvedOn = r.resolvedAtRaw
      ? new Date(r.resolvedAtRaw).toLocaleString('en-IN')
      : (r.status === 'Resolved' ? (r.resolvedAt || 'Resolved') : 'Not resolved yet');

    return [
      r.id || '',
      r.type || 'Garbage dump',
      r.location || 'Unknown location',
      r.description || 'No description provided',
      r.status || 'Pending',
      typeof getReportPriority === 'function' ? getReportPriority(r) : 'Normal',
      r.citizenName || 'Citizen',
      r.citizenMobile || 'Not provided',
      assigned,
      r.workerNote || 'No note added',
      reportedOn,
      resolvedOn
    ].map(cleanCell).join(',');
  });

  // '\uFEFF' helps Excel open symbols/characters cleanly in UTF-8
  const csvContent = '\uFEFF' + [headers.map(cleanCell).join(','), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  const today = new Date().toISOString().slice(0, 10);
  link.href = url;
  link.download = `CleanCity_Reports_${today}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  showToast(`Exported ${reports.length} report(s) to CSV ✓`);
}
/* =========================================================
   QUICK SUPABASE CONNECTION CHECK (Paste at bottom)
   ========================================================= */
document.addEventListener('DOMContentLoaded', () => {
  if (!window.supabaseClient) {
    showToast('⚠️ Supabase client NOT loaded in index.html');
    return;
  }
  window.supabaseClient.from('reports').select('id').limit(1)
    .then(({ error }) => {
      if (error) showToast('Supabase error: ' + error.message);
      else showToast('Supabase connected ✓');
    });
});
/* =========================================================
   SHOW EXACT SUPABASE INSERT ERROR (Paste at bottom of script.js)
   ========================================================= */
(function () {
  if (!window.supabaseClient) return;
  const _origFrom = window.supabaseClient.from.bind(window.supabaseClient);
  window.supabaseClient.from = function (table) {
    const query = _origFrom(table);
    if (table === 'reports' && typeof query.insert === 'function') {
      const _origInsert = query.insert.bind(query);
      query.insert = function (payload, options) {
        const res = _origInsert(payload, options);
        if (res && typeof res.then === 'function') {
          res.then(({ error }) => {
            if (error) {
              showToast(`Insert FAILED: ${error.message}`);
            } else {
              showToast('Inserted into Supabase ✓');
            }
          });
        }
        return res;
      };
    }
    return query;
  };
})();
/* =========================================================
   CATCH ALL SUPABASE WRITES (insert / upsert on any table)
   (Paste at the very bottom of script.js)
   ========================================================= */
(function () {
  if (!window.supabaseClient) return;

  const _origFrom = window.supabaseClient.from.bind(window.supabaseClient);
  window.supabaseClient.from = function (table) {
    const query = _origFrom(table);

    ['insert', 'upsert'].forEach((method) => {
      if (typeof query[method] === 'function') {
        const _origMethod = query[method].bind(query);
        query[method] = function (payload, options) {
          showToast(`Sending ${method} to "${table}"...`);
          const res = _origMethod(payload, options);
          if (res && typeof res.then === 'function') {
            res.then(({ error }) => {
              if (error) {
                showToast(`${table}.${method} FAILED: ${error.message}`);
              } else {
                showToast(`${table}.${method} OK ✓`);
              }
            });
          }
          return res;
        };
      }
    });

    return query;
  };
})();
/* =========================================================
   GLOBAL FIX: PREVENT cc_reports STORAGE QUOTA CRASH
   (Paste at the very bottom of script.js)
   ========================================================= */
(function () {
  const _origSetItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    try {
      return _origSetItem.call(this, key, value);
    } catch (err) {
      if (key === 'cc_reports') {
        try { this.removeItem('cc_reports'); } catch (_) {}
        return; // Ignore quota error; Supabase holds the live data
      }
      throw err;
    }
  };
})();
async function compressImage(file, maxWidth = 800, quality = 0.6) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, maxWidth / img.width);
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}


  
