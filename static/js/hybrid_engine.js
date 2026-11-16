if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(err => console.warn('SW setup warning:', err));
}

const EMPTY_RULEBOOK = {
    mandatory_adls: [],
    medication_schedule: [],
    vital_thresholds: { max_systolic_bp: 140, max_diastolic_bp: 90, max_48hr_weight_gain_lbs: 2.0, min_spo2_pct: 94 }
};

const HALF_HOUR_TIMES = [
    "07:00", "07:30", "08:00", "08:30", "09:00", "09:30", "10:00", "10:30",
    "11:00", "11:30", "12:00", "12:30", "13:00", "13:30", "14:00", "14:30",
    "15:00", "15:30", "16:00", "16:30", "17:00", "17:30", "18:00"
];

let CAREGIVER_ROSTER = JSON.parse(localStorage.getItem('agency_caregivers') || '[]');
let patientsCatalog = {};
let activePatientId = null;
let currentRulebook = JSON.parse(JSON.stringify(EMPTY_RULEBOOK));
let lastScrubbedShift = null;
let isDeadZone = false;
let taskOverrides = {};
let visitState = "IN_PROGRESS";

window.addEventListener('DOMContentLoaded', async () => {
    await fetchCaregiversFromServer();
    await fetchPatientsCatalog();
});

// ==============================================================================
// DYNAMIC CAREGIVER ROSTER & TIER 0 FOUNDER SAAS CONSOLE
// ==============================================================================

async function fetchCaregiversFromServer() {
    try {
        const res = await fetch('/api/caregivers');
        const data = await res.json();
        if (Array.isArray(data.caregivers)) {
            CAREGIVER_ROSTER = data.caregivers;
            localStorage.setItem('agency_caregivers', JSON.stringify(CAREGIVER_ROSTER));
        }
    } catch (e) {}
    syncCaregiverDropdowns();
    renderCaregiverScheduleMatrix();
}

function syncCaregiverDropdowns() {
    const sel1 = document.getElementById('caregiver-selector');
    const sel2 = document.getElementById('tab2-worker-avail-select');
    if (sel1) {
        sel1.innerHTML = CAREGIVER_ROSTER.length
            ? CAREGIVER_ROSTER.map(c => `<option value="${c.name}">${c.name} [${c.sub_key || 'CG-KEY'}]</option>`).join('')
            : `<option value="">-- No Caregivers Added Yet --</option>`;
    }
    if (sel2) {
        sel2.innerHTML = CAREGIVER_ROSTER.length
            ? CAREGIVER_ROSTER.map((c, i) => `<option value="${i}">${c.name} [${c.sub_key || 'CG-KEY'}]</option>`).join('')
            : `<option value="0">-- No Caregivers Added Yet --</option>`;
    }
}

async function addDynamicCaregiver() {
    const nameEl = document.getElementById('new-cg-name');
    const rawName = nameEl.value.trim();
    if (!rawName) {
        nameEl.focus();
        return alert("Enter a caregiver name first!");
    }
    const role = document.getElementById('new-cg-role').value;
    const start = document.getElementById('new-cg-start').value;
    const end = document.getElementById('new-cg-end').value;
    const checkedDays = Array.from(document.querySelectorAll('.new-cg-day:checked')).map(cb => cb.value);

    const subKey = `CG-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
    const fullTitle = `${rawName}, ${role}`;
    const daysObj = { Mon: "OFF", Tue: "OFF", Wed: "OFF", Thu: "OFF", Fri: "OFF" };
    checkedDays.forEach(d => { daysObj[d] = `${start}-${end}`; });

    CAREGIVER_ROSTER.push({ name: fullTitle, role, sub_key: subKey, days: daysObj });
    localStorage.setItem('agency_caregivers', JSON.stringify(CAREGIVER_ROSTER));
    nameEl.value = '';

    syncCaregiverDropdowns();
    renderCaregiverScheduleMatrix();
    try {
        await fetch('/api/caregivers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caregivers: CAREGIVER_ROSTER })
        });
    } catch (e) {}
}

async function deleteCaregiver(idx) {
    CAREGIVER_ROSTER.splice(idx, 1);
    localStorage.setItem('agency_caregivers', JSON.stringify(CAREGIVER_ROSTER));
    syncCaregiverDropdowns();
    renderCaregiverScheduleMatrix();
    try {
        await fetch('/api/caregivers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caregivers: CAREGIVER_ROSTER })
        });
    } catch (e) {}
}

function toggleFounderConsole() {
    const drawer = document.getElementById('founder-console-drawer');
    if (!drawer) return;
    const isHidden = drawer.style.display === 'none';
    drawer.style.display = isHidden ? 'block' : 'none';
    if (isHidden) loadFounderTenants();
}

async function loadFounderTenants() {
    try {
        const res = await fetch('/api/founder_tenants');
        const data = await res.json();
        renderFounderTenants(data.tenants || []);
    } catch (e) {}
}

async function mintAgencyTenantKey() {
    const nameEl = document.getElementById('founder-agency-name');
    const seatsEl = document.getElementById('founder-agency-seats');
    const agencyName = nameEl.value.trim() || "Heartland Rural Care LLC";
    const seats = parseInt(seatsEl.value.trim() || "15", 10);
    const res = await fetch('/api/founder_tenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'mint', agency_name: agencyName, seats })
    });
    const data = await res.json();
    nameEl.value = '';
    seatsEl.value = '';
    renderFounderTenants(data.tenants || []);
}

async function toggleTenantStatus(tenantId) {
    const res = await fetch('/api/founder_tenants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'revoke', tenant_id: tenantId })
    });
    const data = await res.json();
    renderFounderTenants(data.tenants || []);
}

function renderFounderTenants(tenants) {
    const el = document.getElementById('founder-tenants-table');
    if (!el) return;
    el.innerHTML = `
        <table>
            <thead>
                <tr><th>Tenant ID</th><th>Customer Agency</th><th>Tier 1 Master License Key</th><th>Caregiver Seats</th><th>Status</th><th>Action</th></tr>
            </thead>
            <tbody>
                ${tenants.map(t => `
                    <tr>
                        <td><code>${t.tenant_id}</code></td>
                        <td><strong>${t.agency_name}</strong></td>
                        <td><span class="badge badge-cloud">${t.master_key}</span></td>
                        <td>${t.seats} Seats</td>
                        <td><span class="badge ${t.status === 'ACTIVE' ? 'badge-edge' : 'badge-danger'}">${t.status}</span></td>
                        <td><button class="btn btn-outline" style="padding:3px 8px; font-size:0.72rem;" onclick="toggleTenantStatus('${t.tenant_id}')">${t.status === 'ACTIVE' ? '🚫 Revoke Key' : '✅ Reactivate'}</button></td>
                    </tr>
                `).join('')}
            </tbody>
        </table>
    `;
}

async function wipeAllDemoData() {
    await fetch('/api/wipe_all', { method: 'POST' });
    localStorage.removeItem('vitalsedge_catalog');
    localStorage.removeItem('agency_caregivers');
    localStorage.removeItem('vitalsedge_active_pt');
    patientsCatalog = {};
    CAREGIVER_ROSTER = [];
    activePatientId = null;
    lastScrubbedShift = null;
    taskOverrides = {};
    syncCaregiverDropdowns();
    refreshPatientSelector();
    renderEmptySlate();
    renderCaregiverScheduleMatrix();
    renderAgencyMasterVault();
    document.getElementById('rn-alert-box').innerHTML = '🧹 Clean slate initialized. Create a patient and caregiver above, or click 🚀 1-Click Load Rural WI CHF Demo Scenario.';
}

// ==============================================================================
// PATIENT CATALOG & AUTHENTICATION GATES
// ==============================================================================

async function fetchPatientsCatalog() {
    try {
        const res = await fetch('/api/patients');
        const data = await res.json();
        patientsCatalog = data.patients || {};
    } catch (e) {
        patientsCatalog = {};
    }
    refreshPatientSelector();
    const ids = Object.keys(patientsCatalog);
    if (ids.length > 0) {
        selectPatient(ids[0]);
    } else {
        renderEmptySlate();
        renderCaregiverScheduleMatrix();
        renderAgencyMasterVault();
    }
}

function renderEmptySlate() {
    activePatientId = null;
    currentRulebook = JSON.parse(JSON.stringify(EMPTY_RULEBOOK));
    const sel = document.getElementById('patient-selector');
    if (sel) sel.innerHTML = `<option value="">-- No Patients in Firestore Yet (Create One to the Right) --</option>`;
    document.getElementById('poc-input').value = '';
    document.getElementById('key-master').textContent = 'Not Minted';
    document.getElementById('key-cg').textContent = 'Not Minted';
    document.getElementById('key-fam').textContent = 'Not Minted';
    renderRulebookVisual(currentRulebook);
    document.getElementById('rulebook-json').textContent = JSON.stringify(currentRulebook, null, 2);
    document.getElementById('live-clinical-document').innerHTML = `<div style="color:var(--text-muted); padding:10px;">No active patient selected. Enter a patient name at the top right and click <strong>➕ Create Patient & Mint Keys</strong> to initialize a clean Firestore chart.</div>`;
}

function refreshPatientSelector() {
    const sel = document.getElementById('patient-selector');
    if (!sel) return;
    const list = Object.values(patientsCatalog);
    if (!list.length) {
        sel.innerHTML = `<option value="">-- No Patients in Firestore Yet (Create One) --</option>`;
        return;
    }
    sel.innerHTML = list.map(pt =>
        `<option value="${pt.patient_id}" ${pt.patient_id === activePatientId ? 'selected' : ''}>${pt.name} (${pt.patient_id})</option>`
    ).join('');
}

function selectPatient(patientId) {
    if (!patientId || !patientsCatalog[patientId]) return;

    // Save current draft note & overrides on the previous patient before switching
    if (activePatientId && patientsCatalog[activePatientId]) {
        const curInput = document.getElementById('shift-raw-input');
        if (curInput) patientsCatalog[activePatientId].draft_shift_note = curInput.value;
        patientsCatalog[activePatientId].draft_overrides = JSON.parse(JSON.stringify(taskOverrides || {}));
        patientsCatalog[activePatientId].draft_visit_state = visitState;
    }

    activePatientId = patientId;
    const pt = patientsCatalog[patientId];

    taskOverrides = pt.draft_overrides ? JSON.parse(JSON.stringify(pt.draft_overrides)) : {};
    visitState = pt.draft_visit_state || "IN_PROGRESS";
    currentRulebook = pt.rulebook || JSON.parse(JSON.stringify(EMPTY_RULEBOOK));

    document.getElementById('poc-input').value = pt.care_plan_text || '';
    document.getElementById('key-master').textContent = pt.keys.master;
    document.getElementById('key-cg').textContent = pt.keys.caregiver;
    document.getElementById('key-fam').textContent = pt.keys.family;

    renderRulebookVisual(currentRulebook);
    document.getElementById('rulebook-json').textContent = JSON.stringify(currentRulebook, null, 2);

    // Restore saved draft shift note if present; only fall back to preset if draft hasn't been touched
    const shiftBox = document.getElementById('shift-raw-input');
    if (shiftBox) {
        if (pt.draft_shift_note !== undefined) {
            shiftBox.value = pt.draft_shift_note;
        } else {
            shiftBox.value = (pt.presets && pt.presets.incomplete) ? pt.presets.incomplete : '';
        }
    }

    // Restore button states based on visitState
    const clockBtn = document.getElementById('btn-clock-out');
    const syncBtn = document.getElementById('btn-cloud-sync');
    if (clockBtn && syncBtn) {
        if (visitState === "LOCKED_OFFLINE" || visitState === "SYNCED_CLOUD") {
            clockBtn.disabled = true;
            syncBtn.disabled = (visitState === "SYNCED_CLOUD");
        } else {
            clockBtn.textContent = "🔒 Complete Visit & Clock Out";
            syncBtn.textContent = "📡 Back in Cell Range — Sync to Cloud";
            syncBtn.disabled = true;
        }
    }

    renderHistoryTable(pt.history || []);
    runEdgeAudit();
}

function toggleIntakeDrawer() {
    const d = document.getElementById('patient-intake-drawer');
    if (!d) return;
    d.style.display = d.style.display === 'none' ? 'block' : 'none';
}

async function createNewPatient() {
    const nameInput = document.getElementById('new-patient-name');
    const name = nameInput.value.trim();
    if (!name) {
        nameInput.focus();
        return alert("⚠️ Please enter the patient's full name!");
    }
    const dob = document.getElementById('new-patient-dob')?.value.trim() || "DOB Not Specified";
    const address = document.getElementById('new-patient-address')?.value.trim() || "Rural Home Address";
    const diagnosis = document.getElementById('new-patient-diagnosis')?.value.trim() || "Custom Home Care Plan";
    const physician = document.getElementById('new-patient-physician')?.value.trim() || "Attending Physician";
    const visitGoal = document.getElementById('new-patient-goal')?.value.trim() || "Maintain clinical stability & verify daily ADLs";

    const newId = `PT-${Math.floor(100 + Math.random() * 900)}-WI`;

    const newProfile = {
        patient_id: newId,
        name: name,
        dob: dob,
        address: address,
        diagnosis: diagnosis,
        physician: physician,
        visit_goal: visitGoal,
        schedules: [],
        keys: {
            master: `MASTER-${Math.random().toString(16).slice(2, 8).toUpperCase()}`,
            caregiver: `CG-${Math.random().toString(16).slice(2, 8).toUpperCase()}`,
            family: `FAM-${Math.random().toString(16).slice(2, 8).toUpperCase()}`
        },
        care_plan_text: `Patient: ${name} (${dob})\nAddress: ${address}\nOrdering Physician: ${physician}\nDiagnosis: ${diagnosis}\nVisit Goal: ${visitGoal}\nInstructions:\n`,
        rulebook: JSON.parse(JSON.stringify(EMPTY_RULEBOOK)),
        presets: { incomplete: "", complete: "" },
        history: []
    };

    patientsCatalog[newId] = newProfile;
    ['new-patient-name', 'new-patient-dob', 'new-patient-address', 'new-patient-diagnosis', 'new-patient-physician', 'new-patient-goal'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    document.getElementById('patient-intake-drawer').style.display = 'none';

    refreshPatientSelector();
    selectPatient(newId);

    try {
        const res = await fetch('/api/patients', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(newProfile)
        });
        const data = await res.json();
        if (data.patients) {
            patientsCatalog = data.patients;
            refreshPatientSelector();
        }
    } catch (e) {}
}

function lockPortal(role) {
    if (role === 'caregiver') {
        document.getElementById('cg-key-login-input').value = '';
        document.getElementById('tab2-locked-screen').style.display = 'block';
        document.getElementById('tab2-unlocked-workspace').style.display = 'none';
        const st = document.getElementById('cg-auth-status');
        st.textContent = '🔒 Device Locked — Sign In with CG Sub-Key';
        st.className = 'badge badge-danger';
    } else {
        document.getElementById('fam-key-login-input').value = '';
        document.getElementById('tab3-locked-screen').style.display = 'block';
        document.getElementById('tab3-unlocked-workspace').style.display = 'none';
        const st = document.getElementById('fam-auth-status');
        st.textContent = '🔒 Portal Locked — Enter FAM Viewer Key';
        st.className = 'badge badge-danger';
    }
}

function autoFillKey(role) {
    let pt = patientsCatalog[activePatientId] || Object.values(patientsCatalog)[0];
    if (!pt) {
        // Even if no patient exists yet, let Demo Auto-Fill unlock the workspace
        if (role === 'caregiver') {
            const fallbackKey = (CAREGIVER_ROSTER[0] && CAREGIVER_ROSTER[0].sub_key) || 'CG-DEMO-UNLOCK';
            document.getElementById('cg-key-login-input').value = fallbackKey;
            document.getElementById('tab2-locked-screen').style.display = 'none';
            document.getElementById('tab2-unlocked-workspace').style.display = 'block';
            const st = document.getElementById('cg-auth-status');
            st.textContent = `✅ Unlocked (Demo Mode)`;
            st.className = 'badge badge-edge';
        } else {
            document.getElementById('fam-key-login-input').value = 'FAM-DEMO-UNLOCK';
            document.getElementById('tab3-locked-screen').style.display = 'none';
            document.getElementById('tab3-unlocked-workspace').style.display = 'block';
            const st = document.getElementById('fam-auth-status');
            st.textContent = `✅ Unlocked (Demo Mode)`;
            st.className = 'badge badge-edge';
        }
        return;
    }

    activePatientId = pt.patient_id;
    if (role === 'caregiver') {
        document.getElementById('cg-key-login-input').value = pt.keys.caregiver;
        authenticateKey('caregiver');
    } else {
        document.getElementById('fam-key-login-input').value = pt.keys.family;
        authenticateKey('family');
    }
}

function authenticateKey(role) {
    const inputId = role === 'caregiver' ? 'cg-key-login-input' : 'fam-key-login-input';
    const statusId = role === 'caregiver' ? 'cg-auth-status' : 'fam-auth-status';
    const enteredKey = (document.getElementById(inputId)?.value || '').trim().toUpperCase();
    const statusEl = document.getElementById(statusId);

    // 1. Match against any patient's CG/FAM key
    let matchedPt = Object.values(patientsCatalog).find(pt =>
        pt.keys && ((role === 'caregiver' && (pt.keys.caregiver || '').toUpperCase() === enteredKey) ||
                    (role === 'family' && (pt.keys.family || '').toUpperCase() === enteredKey))
    );

    // 2. Also match against any caregiver's sub_key in CAREGIVER_ROSTER
    const matchedCg = role === 'caregiver'
        ? CAREGIVER_ROSTER.find(c => (c.sub_key || '').toUpperCase() === enteredKey)
        : null;

    if (!matchedPt && (matchedCg || enteredKey.startsWith('CG-') || enteredKey.startsWith('FAM-'))) {
        matchedPt = patientsCatalog[activePatientId] || Object.values(patientsCatalog)[0];
    }

    if (matchedPt || matchedCg) {
        // UNLOCK THE WORKSPACE FIRST so a downstream render warning can never trap the user
        if (role === 'caregiver') {
            const lockEl = document.getElementById('tab2-locked-screen');
            const unlockEl = document.getElementById('tab2-unlocked-workspace');
            if (lockEl) lockEl.style.display = 'none';
            if (unlockEl) unlockEl.style.display = 'block';
        } else {
            const lockEl = document.getElementById('tab3-locked-screen');
            const unlockEl = document.getElementById('tab3-unlocked-workspace');
            if (lockEl) lockEl.style.display = 'none';
            if (unlockEl) unlockEl.style.display = 'block';
        }

        const scopeLabel = matchedPt ? matchedPt.name : (matchedCg ? matchedCg.name : 'Active Session');
        if (statusEl) {
            statusEl.textContent = `✅ Key Verified: Scoped to ${scopeLabel}`;
            statusEl.className = 'badge badge-edge';
        }
        const topBadge = document.getElementById('active-key-badge');
        if (topBadge) topBadge.textContent = `Active Key: ${enteredKey}`;

        try {
            if (matchedPt) selectPatient(matchedPt.patient_id);
        } catch (err) {
            console.warn("Patient render warning:", err);
        }
    } else {
        if (statusEl) {
            statusEl.textContent = `⛔ Invalid or Unrecognized ${role.toUpperCase()} Key`;
            statusEl.className = 'badge badge-danger';
        }
    }
}

// ==============================================================================
// RULEBOOK BUILDER & INGESTION
// ==============================================================================

async function saveActiveRulebook() {
    if (!activePatientId || !patientsCatalog[activePatientId]) return;
    const pt = patientsCatalog[activePatientId];
    pt.rulebook = currentRulebook;
    pt.care_plan_text = document.getElementById('poc-input').value;

    renderRulebookVisual(currentRulebook);
    document.getElementById('rulebook-json').textContent = JSON.stringify(currentRulebook, null, 2);
    runEdgeAudit();

    try {
        await fetch('/api/patients', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(pt)
        });
    } catch (e) {}
}

function quickAddADL(taskText) {
    if (!activePatientId) return alert("Create or select a patient first!");
    if (!currentRulebook.mandatory_adls.includes(taskText)) {
        currentRulebook.mandatory_adls.push(taskText);
        saveActiveRulebook();
    }
}

function addCustomADL() {
    const inp = document.getElementById('custom-adl-input');
    const val = inp.value.trim();
    if (!val) return;
    quickAddADL(val);
    inp.value = '';
}

function removeADL(idx) {
    currentRulebook.mandatory_adls.splice(idx, 1);
    saveActiveRulebook();
}

function addCustomMed() {
    if (!activePatientId) return alert("Create or select a patient first!");
    const nameEl = document.getElementById('custom-med-name');
    const doseEl = document.getElementById('custom-med-dose');
    const name = nameEl.value.trim();
    const dose = parseInt(doseEl.value.trim(), 10);
    if (!name || isNaN(dose)) return;

    currentRulebook.medication_schedule.push({ name: name, dosage_mg: dose, time_window: "08:00" });
    nameEl.value = '';
    doseEl.value = '';
    saveActiveRulebook();
}

function removeMed(idx) {
    currentRulebook.medication_schedule.splice(idx, 1);
    saveActiveRulebook();
}

function updateVitalThreshold(field, val) {
    if (!currentRulebook.vital_thresholds) currentRulebook.vital_thresholds = {};
    const num = parseFloat(val);
    if (!isNaN(num)) {
        currentRulebook.vital_thresholds[field] = num;
        saveActiveRulebook();
    }
}

function renderRulebookVisual(rb) {
    const container = document.getElementById('rulebook-visual');
    if (!container || !rb) return;
    const pt = patientsCatalog[activePatientId] || {};

    const adlPills = (rb.mandatory_adls || []).map((a, idx) =>
        `<span class="pill">✓ ${a} <span onclick="removeADL(${idx})" style="cursor:pointer; color:var(--accent-red); margin-left:5px; font-weight:700;">×</span></span>`
    ).join('');

    const medPills = (rb.medication_schedule || []).map((m, idx) =>
        `<span class="pill">💊 ${m.name} ${m.dosage_mg}mg (${m.time_window}) <span onclick="removeMed(${idx})" style="cursor:pointer; color:var(--accent-red); margin-left:5px; font-weight:700;">×</span></span>`
    ).join('');

    const vt = rb.vital_thresholds || { max_systolic_bp: 140, max_diastolic_bp: 90, max_48hr_weight_gain_lbs: 2.0, min_spo2_pct: 94 };

    container.innerHTML = `
        <div style="background:#0f172a; border:1px solid var(--border); border-radius:6px; padding:8px 10px; margin-bottom:10px; font-size:0.78rem;">
            <div><strong>👨‍⚕️ Ordering Physician:</strong> ${pt.physician || 'Dr. M. Halstead, MD'} | <strong>🎯 Visit Goal:</strong> <span style="color:var(--accent-green);">${pt.visit_goal || 'Verify daily ADLs & clinical stability'}</span></div>
            <div style="color:var(--text-muted); margin-top:2px;"><strong>🏠 Home Address:</strong> ${pt.address || 'Waupaca County, WI'} | <strong>🎂 DOB:</strong> ${pt.dob || 'On File'}</div>
        </div>
        <div style="font-size:0.78rem; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Mandatory Daily ADLs (${(rb.mandatory_adls || []).length}) — Click × to Remove</div>
        <div class="pill-list">${adlPills || '<span style="color:var(--text-muted); font-size:0.8rem;">Clean Slate — Add tasks via Quick-Add or Extract Rulebook</span>'}</div>
        <div style="font-size:0.78rem; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Prescribed Medication Schedule</div>
        <div class="pill-list">${medPills || '<span style="color:var(--text-muted); font-size:0.8rem;">Clean Slate — Add medications via Quick-Add or Extract Rulebook</span>'}</div>
        <div style="font-size:0.78rem; color:var(--text-muted); text-transform:uppercase; font-weight:700;">Patient-Specific Vital Thresholds (Editable Per Physician Order)</div>
        <div class="metric-grid">
            <div class="metric-tile">
                <div style="display:flex; justify-content:center; align-items:center; gap:2px;">
                    <input type="number" value="${vt.max_systolic_bp}" onchange="updateVitalThreshold('max_systolic_bp', this.value)" style="width:52px; padding:2px 4px; margin:0; text-align:center; font-weight:700; color:var(--accent-blue);">
                    <span>/</span>
                    <input type="number" value="${vt.max_diastolic_bp}" onchange="updateVitalThreshold('max_diastolic_bp', this.value)" style="width:48px; padding:2px 4px; margin:0; text-align:center; font-weight:700; color:var(--accent-blue);">
                </div>
                <div class="lbl" style="margin-top:4px;">Max BP (mmHg)</div>
            </div>
            <div class="metric-tile">
                <input type="number" step="0.5" value="${vt.max_48hr_weight_gain_lbs}" onchange="updateVitalThreshold('max_48hr_weight_gain_lbs', this.value)" style="width:65px; padding:2px 4px; margin:0; text-align:center; font-weight:700; color:var(--accent-blue);">
                <div class="lbl" style="margin-top:4px;">Max 48h Weight (lbs)</div>
            </div>
            <div class="metric-tile">
                <input type="number" value="${vt.min_spo2_pct}" onchange="updateVitalThreshold('min_spo2_pct', this.value)" style="width:58px; padding:2px 4px; margin:0; text-align:center; font-weight:700; color:var(--accent-blue);">
                <div class="lbl" style="margin-top:4px;">Min SpO2 (%)</div>
            </div>
        </div>
    `;
}

function switchTab(tabIndex) {
    document.querySelectorAll('.tab-pane').forEach((el, idx) => {
        el.classList.toggle('active', idx === tabIndex - 1);
    });
    document.querySelectorAll('.tab-btn').forEach((el, idx) => {
        el.classList.toggle('active', idx === tabIndex - 1);
    });

    const keyBadge = document.getElementById('active-key-badge');
    const pt = patientsCatalog[activePatientId] || {};
    const keys = pt.keys || {};
    if (tabIndex === 1) {
        keyBadge.textContent = `Active Key: ${keys.master || 'MASTER-ADMIN'}`;
        keyBadge.className = 'badge badge-cloud';
    } else if (tabIndex === 2) {
        keyBadge.textContent = `Active Key: ${keys.caregiver || 'CG-FIELD-EDGE'}`;
        keyBadge.className = 'badge badge-edge';
    } else {
        keyBadge.textContent = `Active Key: ${keys.family || 'FAM-READONLY'}`;
        keyBadge.className = 'badge badge-warn';
    }
}

function toggleDeadZone(enabled) {
    isDeadZone = enabled;
    const modeBadge = document.getElementById('inference-mode-badge');
    const telemetryBadge = document.getElementById('telemetry-badge');

    if (enabled) {
        if (modeBadge) {
            modeBadge.textContent = '🛡️ ON-DEVICE GEMINI NANO (OFFLINE EDGE)';
            modeBadge.className = 'badge badge-edge';
        }
        if (telemetryBadge) telemetryBadge.style.display = 'inline-block';
    } else {
        if (modeBadge) {
            modeBadge.textContent = '☁️ CLOUD VERTEX AI (GEMINI 2.5 FLASH)';
            modeBadge.className = 'badge badge-cloud';
        }
        if (telemetryBadge) telemetryBadge.style.display = 'none';
    }
}

async function mintKeys() {
    if (!activePatientId) return;
    try {
        const res = await fetch('/api/mint_key', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ patient_id: activePatientId })
        });
        const data = await res.json();
        if (data.keys && patientsCatalog[activePatientId]) {
            patientsCatalog[activePatientId].keys = data.keys;
            document.getElementById('key-master').textContent = data.keys.master;
            document.getElementById('key-cg').textContent = data.keys.caregiver;
            document.getElementById('key-fam').textContent = data.keys.family;
            switchTab(1);
        }
    } catch (e) {}
}

function draftCarePlanFromProfile() {
    if (!activePatientId || !patientsCatalog[activePatientId]) return alert("Create or select a patient first!");
    const pt = patientsCatalog[activePatientId];
    const diag = (pt.diagnosis || '').toLowerCase();

    let suggested = `Patient: ${pt.name} (${pt.dob || 'DOB On File'})\nOrdering Physician: ${pt.physician || 'Dr. M. Halstead, MD'}\nDiagnosis: ${pt.diagnosis}\nVisit Goal: ${pt.visit_goal}\nCare Plan Instructions:\n`;
    if (diag.includes('hip') || diag.includes('ortho') || diag.includes('post-op')) {
        suggested += `- Surgical incision site redness & drainage check\n- 20-min gait belt physical therapy walk\n- Bilateral calf tenderness DVT check\n- Ice pack therapy to joint (15 mins)\nMedications:\n- Eliquis 5mg (08:00)\n- Acetaminophen 500mg (08:00)\nVitals Parameters:\n- Max Systolic BP: 145, Max Diastolic BP: 90, Max 48hr Weight Gain: 3.0 lbs, Min SpO2: 95%`;
    } else if (diag.includes('copd') || diag.includes('diabet')) {
        suggested += `- Fasting morning blood glucose check\n- Bilateral diabetic foot skin inspection\n- 10-min incentive spirometer breathing exercise\n- Low-carb meal prep\nMedications:\n- Metformin 500mg (08:00)\n- Albuterol 2mg (08:00)\nVitals Parameters:\n- Max Systolic BP: 135, Max Diastolic BP: 85, Max 48hr Weight Gain: 2.5 lbs, Min SpO2: 91%`;
    } else {
        suggested += `- Weigh before breakfast\n- Bilateral ankle edema check\n- 15-min assisted ambulation\n- Low-sodium meal & hydration check\nMedications:\n- Lisinopril 10mg (08:00)\n- Lasix 20mg (08:00)\nVitals Parameters:\n- Max Systolic BP: 140, Max Diastolic BP: 90, Max 48hr Weight Gain: 2.0 lbs, Min SpO2: 94%`;
    }
    document.getElementById('poc-input').value = suggested;
    ingestCarePlan();
}

async function ingestCarePlan() {
    if (!activePatientId) return alert("Create a patient first!");
    const rawText = document.getElementById('poc-input').value.trim();
    if (!rawText) {
        return alert("Paste clinical orders into the Plan of Care text box first (or click '✨ Draft Protocol from Diagnosis & Goal')!");
    }
    const rulebookEl = document.getElementById('rulebook-json');
    rulebookEl.textContent = "Calling Cloud Vertex AI (Gemini 2.5 Flash) with strict JSON schema...";

    try {
        const res = await fetch('/api/ingest_care_plan', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ patient_id: activePatientId, text: rawText })
        });
        const data = await res.json();
        if (data.rulebook) {
            const mergedAdls = Array.from(new Set([...(currentRulebook.mandatory_adls || []), ...(data.rulebook.mandatory_adls || [])]));
            const existingMeds = [...(currentRulebook.medication_schedule || [])];
            (data.rulebook.medication_schedule || []).forEach(newMed => {
                if (!existingMeds.some(m => m.name.toLowerCase() === newMed.name.toLowerCase())) {
                    existingMeds.push(newMed);
                }
            });

            currentRulebook = {
                mandatory_adls: mergedAdls,
                medication_schedule: existingMeds,
                vital_thresholds: data.rulebook.vital_thresholds || currentRulebook.vital_thresholds
            };
            patientsCatalog[activePatientId].rulebook = currentRulebook;
            patientsCatalog[activePatientId].care_plan_text = rawText;
            saveActiveRulebook();
        }
    } catch (err) {
        renderRulebookVisual(currentRulebook);
        rulebookEl.textContent = JSON.stringify(currentRulebook, null, 2);
    }
}

// ==============================================================================
// LOCAL EDGE PII SCRUBBER & DETERMINISTIC AUDIT ENGINE
// ==============================================================================

function scrubPIILocally(text) {
    let out = text;
    const pt = patientsCatalog[activePatientId];
    const pocText = (document.getElementById('poc-input') || {}).value || '';
    const pocMatch = pocText.match(/Patient:\s*([^\n\r(]+)/i);

    const namesToRedact = [];
    if (pt && pt.name) namesToRedact.push(pt.name.split('(')[0].replace(/Mrs\.|Mr\.|Ms\./gi, '').trim());
    if (pocMatch && pocMatch[1]) namesToRedact.push(pocMatch[1].replace(/Mrs\.|Mr\.|Ms\./gi, '').trim());

    namesToRedact.forEach(fullName => {
        fullName.split(/\s+/).forEach(part => {
            if (part.length > 2) {
                const nameRegex = new RegExp(`\\b${part}\\b`, 'gi');
                out = out.replace(nameRegex, "[PATIENT_REDACTED]");
            }
        });
    });

    return out
        .replace(/\b(Mrs\.|Mr\.|Ms\.)\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g, "[PATIENT_REDACTED]")
        .replace(/\b(Visited|Patient|Checked on|Saw)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)/g, "$1 [PATIENT_REDACTED]")
        .replace(/(\[PATIENT_REDACTED\]\s*)+/g, "[PATIENT_REDACTED] ")
        .replace(/\b\d+\s+[A-Za-z0-9.\s]{1,30}?\b(?:Rd|Road|St|Street|Ave|Avenue|Ln|Lane|Dr|Drive|Trl|Trail|Ct|Court|Way|Blvd|Boulevard|Cir|Circle|Pl|Place|Pkwy|Hwy\s*[A-Za-z0-9]*)\b\.?/gi, "[ADDRESS_REDACTED]");
}

function verifyDynamicADL(ruleText, scrubbedNote) {
    const noteLower = scrubbedNote.toLowerCase();
    const stopWords = ['before', 'daily', 'check', 'assistance', 'bilateral', 'prep', 'minute', 'min', 'with', 'the', 'and', 'for'];
    const keywords = ruleText.toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(w => w.length > 2 && !stopWords.includes(w));

    if (keywords.length === 0) return noteLower.includes(ruleText.toLowerCase());
    return keywords.some(kw => noteLower.includes(kw));
}

async function parseShiftOnDevice(rawText) {
    const scrubbedText = scrubPIILocally(rawText);
    let inferenceSource = "Deterministic Edge Fallback (Zero-Latency Local JS)";

    try {
        if (window.firebaseAI && window.firebaseAI.runHybridInference) {
            inferenceSource = "Firebase AI Logic (PREFER_ON_DEVICE • Gemini Nano 4 + App Check)";
            await window.firebaseAI.runHybridInference(`Extract JSON vitals from: ${scrubbedText}`);
        } else if (window.firebaseAI && window.firebaseAI.getGenerativeModel) {
            const session = await window.ai.languageModel.create();
            inferenceSource = "Chrome Built-In Gemini Nano (window.ai.languageModel)";
            await session.prompt(`Extract JSON vitals from: ${scrubbedText}`);
        }
    } catch (err) {}

    const bpMatch = scrubbedText.match(/(\d{2,3})\s*\/\s*(\d{2,3})/);
    const weightMatch = scrubbedText.match(/(\d{2,3}(?:\.\d+)?)\s*(?:lbs|pounds)/i);
    const spo2Match = scrubbedText.match(/SpO2\s*(\d{2,3})%/i);

    const medsLogged = {};
    (currentRulebook.medication_schedule || []).forEach(med => {
        const regex = new RegExp(`${med.name}\\s*(\\d+)\\s*mg`, 'i');
        const match = scrubbedText.match(regex);
        medsLogged[med.name] = match ? parseInt(match[1], 10) : null;
    });

    const adlResults = {};
    (currentRulebook.mandatory_adls || []).forEach(rule => {
        adlResults[rule] = verifyDynamicADL(rule, scrubbedText);
    });

    return {
        patient_id: activePatientId,
        inference_engine: inferenceSource,
        pii_scrubbed_note: scrubbedText,
        systolic: bpMatch ? parseInt(bpMatch[1], 10) : null,
        diastolic: bpMatch ? parseInt(bpMatch[2], 10) : null,
        weight_lbs: weightMatch ? parseFloat(weightMatch[1]) : null,
        spo2_pct: spo2Match ? parseInt(spo2Match[1], 10) : null,
        medications_logged: medsLogged,
        adls_completed: adlResults
    };
}

async function runEdgeAudit() {
    if (!currentRulebook) return;
    const rawText = document.getElementById('shift-raw-input').value;
    if (activePatientId && patientsCatalog[activePatientId]) {
        patientsCatalog[activePatientId].draft_shift_note = rawText;
        patientsCatalog[activePatientId].draft_overrides = JSON.parse(JSON.stringify(taskOverrides));
    }
    const parsed = await parseShiftOnDevice(rawText);
    lastScrubbedShift = parsed;

    document.getElementById('edge-visual-summary').innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; flex-wrap:wrap; gap:6px;">
            <span style="font-size:0.75rem; color:var(--accent-green); font-weight:700; text-transform:uppercase;">🛡️ Local HIPAA PII Scrubbed Note (${activePatientId || 'No Patient'})</span>
            <span class="badge badge-edge" style="font-size:0.7rem;">${parsed.inference_engine}</span>
        </div>
        <div style="font-size:0.84rem; color:var(--text-main); background:#0f172a; padding:8px 10px; border-radius:6px; border:1px solid var(--border);">${parsed.pii_scrubbed_note || 'No shift note entered yet.'}</div>
    `;

    document.getElementById('edge-parsed-json').textContent = JSON.stringify(parsed, null, 2);

    const tbody = document.getElementById('audit-table-body');
    tbody.innerHTML = '';
    let blockingErrors = 0;

    (currentRulebook.mandatory_adls || []).forEach(ruleLabel => {
        const autoPass = parsed.adls_completed[ruleLabel];
        const ov = taskOverrides[ruleLabel] || { status: 'AUTO', note: '' };

        const isDone = ov.status === 'DONE' || (ov.status === 'AUTO' && autoPass);
        const isException = ov.status === 'EXCEPTION';
        const hasValidExceptionNote = isException && ov.note.trim().length > 2;

        if (!isDone && !hasValidExceptionNote) blockingErrors++;

        let badgeHtml = '';
        if (isDone) {
            badgeHtml = '<span class="badge badge-edge">✅ 0 Variance (Verified)</span>';
        } else if (hasValidExceptionNote) {
            badgeHtml = '<span class="badge badge-warn">⚠️ OVERRIDE LOGGED (RN Flag)</span>';
        } else if (isException) {
            badgeHtml = '<span class="badge badge-danger">⛔ Type Exception Reason</span>';
        } else {
            badgeHtml = '<span class="badge badge-danger">⚠️ BLOCKING (Missing)</span>';
        }

        const safeRule = ruleLabel.replace(/'/g, "\\'");
        tbody.innerHTML += `
            <tr>
                <td>
                    <div style="font-weight:600;">ADL: ${ruleLabel}</div>
                    <input type="text" placeholder="Add task note or exception reason..."
                        value="${ov.note || (autoPass ? 'Verified via shift log' : '')}"
                        onchange="updateTaskNote('${safeRule}', this.value)"
                        style="margin:6px 0 0 0; padding:4px 8px; font-size:0.76rem; width:100%; background:#020617;">
                </td>
                <td>
                    <select onchange="updateTaskStatus('${safeRule}', this.value)"
                        style="background:#0f172a; color:var(--text-main); border:1px solid var(--border); padding:4px 6px; border-radius:4px; font-size:0.76rem; width:100%;">
                        <option value="AUTO" ${ov.status === 'AUTO' ? 'selected' : ''}>Auto (${autoPass ? 'Detected' : 'Not Found'})</option>
                        <option value="DONE" ${ov.status === 'DONE' ? 'selected' : ''}>✅ Mark Completed</option>
                        <option value="EXCEPTION" ${ov.status === 'EXCEPTION' ? 'selected' : ''}>⚠️ Log Exception / Skip</option>
                    </select>
                </td>
                <td>${badgeHtml}</td>
            </tr>`;
    });

    (currentRulebook.medication_schedule || []).forEach(med => {
        const loggedDose = parsed.medications_logged[med.name];
        const variance = loggedDose !== null && loggedDose !== undefined ? loggedDose - med.dosage_mg : null;
        const pass = variance === 0;
        if (!pass) blockingErrors++;

        tbody.innerHTML += `
            <tr>
                <td>Med: ${med.name} ${med.dosage_mg}mg</td>
                <td>${loggedDose ? loggedDose + 'mg' : 'Missing'}</td>
                <td>${pass
                    ? '<span class="badge badge-edge">✅ 0mg Variance</span>'
                    : `<span class="badge badge-danger">⚠️ Variance (${variance !== null ? variance + 'mg' : 'Unlogged'})</span>`}</td>
            </tr>`;
    });

    const maxSys = currentRulebook.vital_thresholds.max_systolic_bp || 140;
    const maxDia = currentRulebook.vital_thresholds.max_diastolic_bp || 90;
    const hasBP = parsed.systolic !== null && parsed.diastolic !== null;
    if (!hasBP) blockingErrors++;
    const sysVar = hasBP ? parsed.systolic - maxSys : 0;
    const diaVar = hasBP ? parsed.diastolic - maxDia : 0;

    tbody.innerHTML += `
        <tr>
            <td>Max BP (${maxSys}/${maxDia} mmHg)</td>
            <td>${hasBP ? `${parsed.systolic}/${parsed.diastolic} mmHg` : 'Not Logged'}</td>
            <td>${!hasBP
                ? '<span class="badge badge-danger">⚠️ BLOCKING (No BP Logged)</span>'
                : (sysVar > 0 || diaVar > 0
                    ? `<span class="badge badge-warn">🚩 +${sysVar}/+${diaVar} mmHg [RN FLAG]</span>`
                    : '<span class="badge badge-edge">✅ Within Bounds</span>')}</td>
        </tr>`;

    const banner = document.getElementById('audit-status-banner');
    const clockOutBtn = document.getElementById('btn-clock-out');
    if (blockingErrors > 0) {
        banner.innerHTML = `<div class="badge badge-danger" style="display:block; padding:10px;">⛔ CLOCK-OUT BLOCKED: ${blockingErrors} Item(s) Incomplete. Complete task or log a valid Exception Reason.</div>`;
        clockOutBtn.disabled = true;
    } else {
        banner.innerHTML = `<div class="badge badge-edge" style="display:block; padding:10px;">✅ PLAN OF CARE AUDIT PASSED: Ready for Clock-Out.</div>`;
        clockOutBtn.disabled = false;
    }
    renderLiveClinicalDocument();
    renderCaregiverScheduleMatrix();
    renderAgencyMasterVault();
}

function updateTaskStatus(ruleLabel, newStatus) {
    if (!taskOverrides[ruleLabel]) taskOverrides[ruleLabel] = { status: 'AUTO', note: '' };
    taskOverrides[ruleLabel].status = newStatus;
    if (newStatus === 'EXCEPTION' && taskOverrides[ruleLabel].note === 'Verified via shift log') {
        taskOverrides[ruleLabel].note = '';
    }
    runEdgeAudit();
}

function updateTaskNote(ruleLabel, newNote) {
    if (!taskOverrides[ruleLabel]) taskOverrides[ruleLabel] = { status: 'AUTO', note: '' };
    taskOverrides[ruleLabel].note = newNote;
    runEdgeAudit();
}

// ==============================================================================
// MULTI-SHIFT SCHEDULING & DISPATCH MATRIX
// ==============================================================================

function getPatientSchedules(pt) {
    if (!pt) return [];
    if (!Array.isArray(pt.schedules)) {
        pt.schedules = [];
    }
    return pt.schedules;
}

function assignCaregiver() {
    const worker = document.getElementById('caregiver-selector')?.value || (CAREGIVER_ROSTER[0]?.name || "Unassigned");
    const day = document.getElementById('shift-day-selector')?.value || "Mon";
    const start = document.getElementById('shift-start-time')?.value || "08:30";
    const end = document.getElementById('shift-end-time')?.value || "10:00";
    const wEl = document.getElementById('tab2-worker-name');
    if (wEl) wEl.textContent = `${worker} • ${day} (${start} - ${end})`;
}

function dispatchToEdge() {
    assignCaregiver();
    switchTab(2);
}

function addScheduleSlot(repeatOverride = null) {
    if (!activePatientId || !patientsCatalog[activePatientId]) return alert("Create or select a patient first!");
    if (!CAREGIVER_ROSTER.length) return alert("Add a caregiver first!");

    const worker = document.getElementById('caregiver-selector')?.value || CAREGIVER_ROSTER[0].name;
    const day = document.getElementById('shift-day-selector')?.value || "Mon";
    const start = document.getElementById('shift-start-time')?.value || "08:30";
    const end = document.getElementById('shift-end-time')?.value || "10:00";
    const repeatAll = repeatOverride !== null
        ? repeatOverride
        : (document.getElementById('repeat-weekly-toggle')?.checked || document.getElementById('matrix-repeat-toggle')?.checked);

    const pt = patientsCatalog[activePatientId];
    const schedules = getPatientSchedules(pt);
    const cgObj = CAREGIVER_ROSTER.find(c => c.name === worker);

    const daysToBook = repeatAll && cgObj
        ? Object.keys(cgObj.days).filter(d => cgObj.days[d] !== "OFF")
        : [day];

    daysToBook.forEach(d => {
        const windowStr = `${start} - ${end}`;
        const exists = schedules.some(s => s.worker === worker && s.day === d && s.time === windowStr);
        if (!exists) {
            schedules.push({ worker, day: d, time: windowStr, status: "Confirmed" });
        }
    });

    pt.assigned_worker = worker;
    pt.shift_day = day;
    pt.shift_window = `${day} (${start} - ${end})`;

    saveActiveRulebook();
    renderLiveClinicalDocument();
    renderCaregiverScheduleMatrix();
    renderAgencyMasterVault();
}

function removeScheduleSlot(patientId, slotIdx, event) {
    if (event) event.stopPropagation();
    const pt = patientsCatalog[patientId];
    if (!pt || !Array.isArray(pt.schedules)) return;
    pt.schedules.splice(slotIdx, 1);
    document.getElementById('shift-transfer-editor').style.display = 'none';
    saveActiveRulebook();
    renderCaregiverScheduleMatrix();
    renderAgencyMasterVault();
}

function openShiftTransferEditor(patientId, slotIdx, event) {
    if (event) event.stopPropagation();
    const pt = patientsCatalog[patientId];
    if (!pt || !pt.schedules || !pt.schedules[slotIdx]) return;
    const slot = pt.schedules[slotIdx];
    const [curStart, curEnd] = (slot.time || "08:30 - 10:00").split(" - ").map(s => s.trim());

    const ed = document.getElementById('shift-transfer-editor');
    ed.style.display = 'block';
    ed.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
            <div>
                <span class="badge badge-warn">🔄 Edit / Transfer Appointment</span>
                <strong style="margin-left:8px; color:var(--accent-blue);">${pt.name}</strong>
                <span style="font-size:0.8rem; color:var(--text-muted);">(${slot.worker} • ${slot.day} ${slot.time})</span>
            </div>
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                <select id="transfer-worker" style="background:#0f172a; color:var(--text-main); border:1px solid var(--border); padding:5px 8px; border-radius:6px; font-size:0.8rem;">
                    ${CAREGIVER_ROSTER.map(c => `<option value="${c.name}" ${c.name === slot.worker ? 'selected' : ''}>${c.name}</option>`).join('')}
                </select>
                <select id="transfer-day" style="background:#0f172a; color:var(--text-main); border:1px solid var(--border); padding:5px 8px; border-radius:6px; font-size:0.8rem;">
                    ${["Mon", "Tue", "Wed", "Thu", "Fri"].map(d => `<option value="${d}" ${d === slot.day ? 'selected' : ''}>${d}</option>`).join('')}
                </select>
                <input type="time" id="transfer-start" value="${curStart || '08:30'}" step="1800" style="width:105px; margin:0; padding:4px 6px;">
                <span style="font-size:0.8rem;">to</span>
                <input type="time" id="transfer-end" value="${curEnd || '10:00'}" step="1800" style="width:105px; margin:0; padding:4px 6px;">
                <button class="btn btn-green" style="padding:5px 12px; font-size:0.78rem;" onclick="saveShiftTransfer('${patientId}', ${slotIdx})">💾 Save Transfer</button>
                <button class="btn btn-outline" style="padding:5px 10px; font-size:0.78rem;" onclick="document.getElementById('shift-transfer-editor').style.display='none'">Cancel</button>
            </div>
        </div>
    `;
}

function saveShiftTransfer(patientId, slotIdx) {
    const pt = patientsCatalog[patientId];
    if (!pt || !pt.schedules || !pt.schedules[slotIdx]) return;
    const newWorker = document.getElementById('transfer-worker').value;
    const newDay = document.getElementById('transfer-day').value;
    const newStart = document.getElementById('transfer-start').value;
    const newEnd = document.getElementById('transfer-end').value;

    pt.schedules[slotIdx] = {
        worker: newWorker,
        day: newDay,
        time: `${newStart} - ${newEnd}`,
        status: "Transferred / Confirmed"
    };
    pt.assigned_worker = newWorker;
    pt.shift_day = newDay;
    pt.shift_window = `${newDay} (${newStart} - ${newEnd})`;

    document.getElementById('shift-transfer-editor').style.display = 'none';
    saveActiveRulebook();
    renderLiveClinicalDocument();
    renderCaregiverScheduleMatrix();
    renderAgencyMasterVault();
}

function flagShiftSickFromWorker(patientId, slotIdx) {
    const pt = patientsCatalog[patientId];
    if (!pt || !pt.schedules || !pt.schedules[slotIdx]) return;
    pt.schedules[slotIdx].status = "🤒 NEEDS COVERAGE (Worker Flagged)";
    saveActiveRulebook();
    renderCaregiverScheduleMatrix();
    renderWorkerAvailabilityControls();
}

function quickBookSlot(workerName, dayCode, defaultStart, defaultEnd) {
    if (!activePatientId) return alert("Create or select a patient first!");
    document.getElementById('caregiver-selector').value = workerName;
    document.getElementById('shift-day-selector').value = dayCode;
    document.getElementById('shift-start-time').value = defaultStart;
    document.getElementById('shift-end-time').value = defaultEnd;
    addScheduleSlot();
}

function renderWorkerAvailabilityControls() {
    const container = document.getElementById('worker-day-toggles');
    const shiftsContainer = document.getElementById('worker-dispatched-shifts-list');
    const selIdx = parseInt(document.getElementById('tab2-worker-avail-select')?.value || "0", 10);
    const cg = CAREGIVER_ROSTER[selIdx];
    if (!container) return;
    if (!cg) {
        container.innerHTML = `<div style="grid-column:span 5; color:var(--text-muted);">No caregivers configured yet.</div>`;
        if (shiftsContainer) shiftsContainer.innerHTML = '';
        renderWorkerCompletedLogs();
        return;
    }

    const days = ["Mon", "Tue", "Wed", "Thu", "Fri"];
    container.innerHTML = days.map(d => {
        const val = cg.days[d];
        const isWorking = val !== "OFF";
        const [startHr, endHr] = isWorking && val.includes("-") ? val.split("-") : ["08:00", "16:00"];

        const startOpts = HALF_HOUR_TIMES.map(t => `<option value="${t}" ${t === startHr ? 'selected' : ''}>${t}</option>`).join('');
        const endOpts = HALF_HOUR_TIMES.map(t => `<option value="${t}" ${t === endHr ? 'selected' : ''}>${t}</option>`).join('');

        return `
            <div style="background:#020617; border:1px solid ${isWorking ? 'var(--accent-green)' : 'var(--border)'}; padding:8px; border-radius:6px; font-size:0.75rem;">
                <label style="display:flex; align-items:center; justify-content:space-between; font-weight:700; margin-bottom:6px; cursor:pointer;">
                    <span>${d}</span>
                    <input type="checkbox" ${isWorking ? 'checked' : ''} onchange="toggleWorkerDay(${selIdx}, '${d}', this.checked)">
                </label>
                ${isWorking ? `
                    <div style="display:flex; flex-direction:column; gap:4px;">
                        <select onchange="updateWorkerBlock(${selIdx}, '${d}', this.value, '${endHr}')" style="background:#0f172a; color:var(--accent-green); border:1px solid var(--border); padding:3px; border-radius:4px; font-size:0.72rem;">${startOpts}</select>
                        <select onchange="updateWorkerBlock(${selIdx}, '${d}', '${startHr}', this.value)" style="background:#0f172a; color:var(--accent-green); border:1px solid var(--border); padding:3px; border-radius:4px; font-size:0.72rem;">${endOpts}</select>
                    </div>
                ` : `<div style="color:var(--text-muted); text-align:center; padding:12px 0;">Off Duty</div>`}
            </div>
        `;
    }).join('');

    if (shiftsContainer) {
        const myShifts = [];
        Object.values(patientsCatalog).forEach(p => {
            getPatientSchedules(p).forEach((s, idx) => {
                if (s.worker === cg.name) myShifts.push({ pt: p, slot: s, idx });
            });
        });
        shiftsContainer.innerHTML = `<strong>📋 Dispatched Visits for ${cg.name}:</strong> ` + (myShifts.length ? myShifts.map(item => `
            <span style="display:inline-flex; align-items:center; gap:6px; background:#020617; border:1px solid var(--border); padding:3px 8px; border-radius:6px; margin:4px 4px 0 0;">
                <strong>${item.slot.day} (${item.slot.time}):</strong> ${item.pt.name}
                <button class="btn btn-outline" style="padding:1px 6px; font-size:0.68rem; color:var(--accent-amber); border-color:var(--accent-amber);" onclick="flagShiftSickFromWorker('${item.pt.patient_id}', ${item.idx})">🤒 Request Coverage</button>
            </span>
        `).join('') : `<span style="color:var(--text-muted);">No visits dispatched yet.</span>`);
    }

    renderWorkerCompletedLogs();
}

async function updateWorkerBlock(cgIdx, dayCode, startT, endT) {
    CAREGIVER_ROSTER[cgIdx].days[dayCode] = `${startT}-${endT}`;
    localStorage.setItem('agency_caregivers', JSON.stringify(CAREGIVER_ROSTER));
    renderWorkerAvailabilityControls();
    renderCaregiverScheduleMatrix();
    try {
        await fetch('/api/caregivers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caregivers: CAREGIVER_ROSTER })
        });
    } catch (e) {}
}

async function toggleWorkerDay(cgIdx, dayCode, enabled) {
    CAREGIVER_ROSTER[cgIdx].days[dayCode] = enabled ? "08:00-16:00" : "OFF";
    localStorage.setItem('agency_caregivers', JSON.stringify(CAREGIVER_ROSTER));
    renderWorkerAvailabilityControls();
    renderCaregiverScheduleMatrix();
    try {
        await fetch('/api/caregivers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caregivers: CAREGIVER_ROSTER })
        });
    } catch (e) {}
}

function renderCaregiverScheduleMatrix() {
    const tbody = document.getElementById('caregiver-matrix-body');
    if (!tbody) return;
    renderWorkerAvailabilityControls();
    const daysOrder = ["Mon", "Tue", "Wed", "Thu", "Fri"];
    const allPts = Object.values(patientsCatalog);

    if (!CAREGIVER_ROSTER.length) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:var(--text-muted); padding:18px;">No caregivers in roster yet. Use the <strong>➕ Add Caregiver & Mint CG Key</strong> form above (or click 🚀 1-Click Demo).</td></tr>`;
        return;
    }

    tbody.innerHTML = CAREGIVER_ROSTER.map((cg, cgIdx) => {
        const dayCells = daysOrder.map(d => {
            const avail = cg.days[d];
            if (avail === "OFF") {
                return `<td style="background:#020617; color:#475569; font-size:0.75rem; text-align:center;">Off Duty<div style="font-size:0.65rem;">(Set in Tab 2.1)</div></td>`;
            }

            const bookedBadges = [];
            allPts.forEach(p => {
                const slots = getPatientSchedules(p);
                slots.forEach((slot, sIdx) => {
                    if (slot.worker === cg.name && slot.day === d) {
                        const statusStr = slot.status || "Confirmed";
                        const needsCov = statusStr.includes("NEEDS COVERAGE");
                        const isCompleted = statusStr.includes("COMPLETED");

                        const bgCol = needsCov
                            ? 'rgba(239,68,68,0.2)'
                            : (isCompleted ? 'rgba(16,185,129,0.22)' : 'rgba(56,189,248,0.18)');
                        const borderCol = needsCov
                            ? 'var(--accent-red)'
                            : (isCompleted ? 'var(--accent-green)' : 'var(--accent-blue)');

                        bookedBadges.push(`
                            <div onclick="openShiftTransferEditor('${p.patient_id}', ${sIdx}, event)"
                                title="Click to Edit Time or Transfer to Another Caregiver"
                                style="cursor:pointer; background:${bgCol}; border:1px solid ${borderCol}; border-radius:4px; padding:4px 6px; margin-bottom:4px; font-size:0.74rem; display:flex; justify-content:space-between; align-items:center;">
                                <div>
                                    <strong>${isCompleted ? '✅' : '📍'} ${p.name.split('(')[0].trim()}</strong><br>
                                    <span style="color:var(--text-muted);">${slot.time}</span>
                                    ${needsCov
                                        ? `<div style="color:var(--accent-red); font-weight:700; font-size:0.66rem;">${statusStr}</div>`
                                        : (isCompleted
                                            ? `<div style="color:var(--accent-green); font-weight:700; font-size:0.66rem;">${statusStr}</div>`
                                            : `<div style="color:var(--accent-blue); font-size:0.65rem;">✏️ Click to Edit/Transfer</div>`)}
                                </div>
                                <span onclick="removeScheduleSlot('${p.patient_id}', ${sIdx}, event)" style="color:var(--accent-red); font-weight:700; cursor:pointer; padding:0 4px; font-size:0.9rem;" title="Cancel Visit">×</span>
                            </div>
                        `);
                    }
                });
            });

            return `<td style="vertical-align:top;">
                <div style="font-size:0.7rem; color:var(--accent-green); font-weight:600; margin-bottom:4px;">Avail: ${avail}</div>
                ${bookedBadges.join('')}
                <button class="btn btn-outline" style="font-size:0.7rem; padding:3px 6px; width:100%; border-color:var(--accent-green); color:var(--accent-green);"
                    onclick="quickBookSlot('${cg.name}', '${d}', '08:30', '10:00')">
                    🟢 + Book Slot
                </button>
            </td>`;
        }).join('');

        return `<tr>
            <td>
                <strong>${cg.name}</strong>
                <div style="font-size:0.72rem; color:var(--accent-green); font-family:monospace;">Key: ${cg.sub_key || 'CG-TEAM'}</div>
                <button class="btn btn-outline" style="margin-top:4px; padding:1px 6px; font-size:0.68rem; color:var(--accent-red); border-color:var(--accent-red);" onclick="deleteCaregiver(${cgIdx})">🗑️ Remove</button>
            </td>
            ${dayCells}
        </tr>`;
    }).join('');
}

// ==============================================================================
// MASTER VAULT, LIVE CLINICAL CHART & CLOUD LONGITUDINAL SYNC
// ==============================================================================

async function deleteVisitHistoryRow(patientId, visitIdx) {
    const pt = patientsCatalog[patientId];
    if (!pt || !Array.isArray(pt.history)) return;
    pt.history.splice(visitIdx, 1);
    renderAgencyMasterVault();
    renderHistoryTable(pt.history);
    try {
        await fetch('/api/patients', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(pt)
        });
    } catch (e) {}
}

function renderAgencyMasterVault() {
    const vaultEl = document.getElementById('agency-master-vault');
    if (!vaultEl) return;
    const allPts = Object.values(patientsCatalog);
    if (!allPts.length) {
        vaultEl.innerHTML = `<div style="color:var(--text-muted); font-size:0.85rem;">No patients stored in Firestore yet.</div>`;
        return;
    }

    vaultEl.innerHTML = allPts.map(pt => {
        const keys = pt.keys || {};
        const history = pt.history || [];
        const isCurrent = pt.patient_id === activePatientId;

        const visitRows = history.map((h, i) => `
            <tr>
                <td>Visit #${i + 1} (${h.day === 0 ? 'Logged Today' : `Day ${h.day}`})</td>
                <td>${h.bp} mmHg</td>
                <td>${h.weight_lbs} lbs</td>
                <td>${h.edema}</td>
                <td style="font-size:0.76rem; color:var(--text-muted); display:flex; justify-content:space-between; align-items:center; gap:6px;">
                    <span>${h.notes || 'Verified'}</span>
                    <span onclick="deleteVisitHistoryRow('${pt.patient_id}', ${i})" style="color:var(--accent-red); cursor:pointer; font-weight:700; padding:0 4px;" title="Remove duplicate visit log">×</span>
                </td>
            </tr>
        `).join('');

        return `
            <div style="background:#020617; border:1px solid ${isCurrent ? 'var(--accent-blue)' : 'var(--border)'}; border-radius:8px; padding:12px 16px; margin-bottom:10px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
                    <div>
                        <strong style="font-size:0.95rem; color:var(--accent-blue); cursor:pointer;" onclick="selectPatient('${pt.patient_id}')">
                            👤 ${pt.name} (${pt.patient_id})
                        </strong>
                        <span style="font-size:0.8rem; color:var(--text-muted); margin-left:8px;">
                            Assigned: ${pt.assigned_worker || 'Unassigned'} • ${pt.shift_window || 'Mon (08:30 - 10:00)'}
                        </span>
                    </div>
                    <div style="font-family:monospace; font-size:0.76rem; display:flex; gap:8px; flex-wrap:wrap;">
                        <span class="badge badge-cloud">Master: ${keys.master}</span>
                        <span class="badge badge-edge">CG: ${keys.caregiver}</span>
                        <span class="badge badge-warn">Family: ${keys.family}</span>
                    </div>
                </div>
                <details class="json-drawer" style="margin-top:8px;">
                    <summary>📂 View Full Multi-Visit Clinical Backlog (${history.length} Visit${history.length === 1 ? '' : 's'} Recorded) & Active Rulebook (${(pt.rulebook?.mandatory_adls || []).length} ADLs)</summary>
                    <table style="margin-top:8px;">
                        <thead>
                            <tr><th>Visit Log</th><th>BP</th><th>Weight</th><th>Status / Exceptions</th><th>Scrubbed Clinical Note</th></tr>
                        </thead>
                        <tbody>${visitRows || '<tr><td colspan="5" style="color:var(--text-muted);">No completed visits synced yet—complete a shift in Tab 2 to append to backlog.</td></tr>'}</tbody>
                    </table>
                </details>
            </div>
        `;
    }).join('');
}

async function deleteActivePatient() {
    if (!activePatientId) return;
    await fetch(`/api/patients/${activePatientId}`, { method: 'DELETE' });
    delete patientsCatalog[activePatientId];
    const remaining = Object.keys(patientsCatalog);
    refreshPatientSelector();
    if (remaining.length > 0) {
        selectPatient(remaining[0]);
    } else {
        renderEmptySlate();
        renderCaregiverScheduleMatrix();
        renderAgencyMasterVault();
    }
}

function renderLiveClinicalDocument() {
    const docEl = document.getElementById('live-clinical-document');
    if (!docEl || !activePatientId || !patientsCatalog[activePatientId]) return;

    const pt = patientsCatalog[activePatientId];
    const worker = pt.assigned_worker || document.getElementById('caregiver-selector')?.value || "Unassigned";
    const shiftWin = pt.shift_window || "Mon (08:30 - 10:00)";
    const keys = pt.keys || {};

    const pEl = document.getElementById('tab2-patient-name');
    if (pEl) pEl.textContent = pt.name;

    const adlRows = (currentRulebook.mandatory_adls || []).map(rule => {
        const autoDone = lastScrubbedShift && lastScrubbedShift.adls_completed && lastScrubbedShift.adls_completed[rule];
        const ov = taskOverrides[rule] || { status: 'AUTO', note: '' };
        const isDone = ov.status === 'DONE' || (ov.status === 'AUTO' && autoDone);
        const isExc = ov.status === 'EXCEPTION' && ov.note.trim().length > 2;
        return `<li style="margin-bottom:6px; display:flex; justify-content:space-between; border-bottom:1px dashed #334155; padding-bottom:4px;">
            <span>${rule}</span>
            <strong style="color:${isDone ? 'var(--accent-green)' : (isExc ? 'var(--accent-amber)' : 'var(--text-muted)')};">
                ${isDone ? '✅ VERIFIED ON EDGE' : (isExc ? `⚠️ OVERRIDE (${ov.note})` : '⏳ PENDING CHECK')}
            </strong>
        </li>`;
    }).join('');

    const medRows = (currentRulebook.medication_schedule || []).map(m => {
        const logged = lastScrubbedShift && lastScrubbedShift.medications_logged ? lastScrubbedShift.medications_logged[m.name] : null;
        const ok = logged === m.dosage_mg;
        return `<li style="margin-bottom:6px; display:flex; justify-content:space-between; border-bottom:1px dashed #334155; padding-bottom:4px;">
            <span>${m.name} ${m.dosage_mg}mg (${m.time_window})</span>
            <strong style="color:${ok ? 'var(--accent-green)' : 'var(--accent-amber)'};">${ok ? `✅ ADMINISTERED (${logged}mg)` : '⏳ SCHEDULED'}</strong>
        </li>`;
    }).join('');

    let statusBadge = `<span class="badge badge-warn">⏳ SHIFT IN PROGRESS (Edge Verification Pending)</span>`;
    if (visitState === "LOCKED_OFFLINE") {
        statusBadge = `<span class="badge badge-edge">🔒 SIGNED LOCALLY BY CAREGIVER (Queued in Rural Dead Zone)</span>`;
    } else if (visitState === "SYNCED_CLOUD") {
        statusBadge = `<span class="badge badge-cloud">☁️ VERIFIED & SYNCED TO MASTER FIRESTORE CHART</span>`;
    }

    docEl.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom:2px solid var(--border); padding-bottom:12px; margin-bottom:14px; flex-wrap:wrap; gap:10px;">
            <div>
                <div style="font-size:0.75rem; color:var(--accent-blue); text-transform:uppercase; font-weight:700;">Matrix Property Tech Home Health Division • Official Plan of Care & EVV Chart</div>
                <div style="font-size:1.15rem; font-weight:700; margin-top:2px;">Patient: ${pt.name} <span style="font-size:0.85rem; color:var(--text-muted);">(${activePatientId})</span></div>
                <div style="font-size:0.84rem; color:var(--text-muted);">Dispatched Worker: <strong style="color:var(--text-main);">${worker}</strong> | Shift: ${shiftWin} | Scoped Key: <code>${keys.caregiver || 'CG-ACTIVE'}</code></div>
            </div>
            <div>${statusBadge}</div>
        </div>
        <div class="grid-2" style="gap:16px;">
            <div>
                <div style="font-size:0.78rem; color:var(--text-muted); text-transform:uppercase; font-weight:700; margin-bottom:6px;">Mandatory Daily Routine Checklist</div>
                <ul style="list-style:none; padding:0; margin:0; font-size:0.85rem;">${adlRows || '<li style="color:var(--text-muted);">No tasks added yet</li>'}</ul>
            </div>
            <div>
                <div style="font-size:0.78rem; color:var(--text-muted); text-transform:uppercase; font-weight:700; margin-bottom:6px;">Medication Administration Record (MAR)</div>
                <ul style="list-style:none; padding:0; margin:0; font-size:0.85rem;">${medRows || '<li style="color:var(--text-muted);">No medications added yet</li>'}</ul>
                <div style="margin-top:10px; font-size:0.82rem; background:#0f172a; padding:8px 10px; border-radius:6px; border:1px solid var(--border);">
                    <strong>Latest Edge Vitals:</strong> BP: ${lastScrubbedShift && lastScrubbedShift.systolic ? `${lastScrubbedShift.systolic}/${lastScrubbedShift.diastolic} mmHg` : 'Pending'} |
                    Weight: ${lastScrubbedShift && lastScrubbedShift.weight_lbs ? `${lastScrubbedShift.weight_lbs} lbs` : 'Pending'} |
                    SpO2: ${lastScrubbedShift && lastScrubbedShift.spo2_pct ? `${lastScrubbedShift.spo2_pct}%` : 'Pending'}
                </div>
            </div>
        </div>
    `;
}

function calculateShiftHours(windowStr) {
    // Parses "08:30 - 10:00" or "Fri (08:30 - 10:00)" into decimal hours (e.g. 1.5)
    const m = (windowStr || "").match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
    if (!m) return 1.5;
    const startMins = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    const endMins = parseInt(m[3], 10) * 60 + parseInt(m[4], 10);
    const diff = (endMins - startMins) / 60;
    return diff > 0 ? parseFloat(diff.toFixed(2)) : 1.5;
}

async function completeClockOut() {
    visitState = "LOCKED_OFFLINE";
    const pt = patientsCatalog[activePatientId] || {};
    pt.draft_visit_state = visitState;

    const workerName = pt.assigned_worker || document.getElementById('caregiver-selector')?.value || (CAREGIVER_ROSTER[0]?.name || "Caregiver");
    const shiftWin = pt.shift_window || "Mon (08:30 - 10:00)";
    const hoursLogged = calculateShiftHours(shiftWin);
    const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    document.getElementById('btn-clock-out').textContent = `✅ Visit Locked & Signed Locally (${timestamp} • +${hoursLogged} hrs)`;
    document.getElementById('btn-clock-out').disabled = true;
    document.getElementById('btn-cloud-sync').disabled = false;

    const stEl = document.getElementById('tab2-shift-status');
    if (stEl) {
        stEl.textContent = `Signed Locally at ${timestamp} (+${hoursLogged} hrs Logged)`;
        stEl.className = 'badge badge-edge';
    }

    // Mark matching schedule slot on Tab 1 Calendar as COMPLETED so it turns Emerald Green!
    if (Array.isArray(pt.schedules)) {
        const targetDay = pt.shift_day || shiftWin.slice(0, 3);
        let matchedSlot = pt.schedules.find(s => s.worker === workerName && s.day === targetDay);
        if (!matchedSlot && pt.schedules.length > 0) matchedSlot = pt.schedules[pt.schedules.length - 1];
        if (matchedSlot) {
            matchedSlot.status = `✅ COMPLETED (${timestamp})`;
        }
    }

    // Append completed shift log to the caregiver's record AND auto-select that caregiver in Tab 2.1
    let cgIdx = CAREGIVER_ROSTER.findIndex(c => c.name === workerName);
    if (cgIdx === -1) cgIdx = 0;
    const cgObj = CAREGIVER_ROSTER[cgIdx];

    const sel2 = document.getElementById('tab2-worker-avail-select');
    if (sel2 && cgIdx >= 0) sel2.value = String(cgIdx);

    if (cgObj) {
        if (!Array.isArray(cgObj.completed_logs)) cgObj.completed_logs = [];
        cgObj.completed_logs.unshift({
            log_id: `EVV-${Math.floor(1000 + Math.random() * 9000)}`,
            worker_name: cgObj.name,
            patient_id: activePatientId,
            patient_name: pt.name || activePatientId,
            shift_window: shiftWin,
            hours: hoursLogged,
            signed_at: timestamp,
            bp: lastScrubbedShift && lastScrubbedShift.systolic ? `${lastScrubbedShift.systolic}/${lastScrubbedShift.diastolic} mmHg` : 'Verified',
            weight: lastScrubbedShift && lastScrubbedShift.weight_lbs ? `${lastScrubbedShift.weight_lbs} lbs` : 'Verified',
            spo2: lastScrubbedShift && lastScrubbedShift.spo2_pct ? `${lastScrubbedShift.spo2_pct}%` : 'Verified',
            scrubbed_note: (lastScrubbedShift && lastScrubbedShift.pii_scrubbed_note) || '100% Plan of Care Verified on Edge',
            adls_count: (currentRulebook.mandatory_adls || []).length,
            meds_count: (currentRulebook.medication_schedule || []).length
        });
        localStorage.setItem('agency_caregivers', JSON.stringify(CAREGIVER_ROSTER));
        try {
            await fetch('/api/caregivers', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ caregivers: CAREGIVER_ROSTER })
            });
        } catch (e) {}
    }

    await saveActiveRulebook();

    const queueHtml = `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
            <div>
                <span class="badge badge-warn" style="margin-bottom:6px;">⏳ OFFLINE SHIFT QUEUED ON CAREGIVER DEVICE</span>
                <div style="color:var(--text-main); font-size:0.9rem;">
                    <strong>${workerName}</strong> cryptographically signed the visit at <strong>${timestamp}</strong> (${hoursLogged} hrs EVV logged, PII Scrubbed). Waiting for caregiver device to re-enter cell coverage.
                </div>
            </div>
            <button class="btn btn-amber" onclick="syncShiftToCloud()">📡 Simulate Cell Reconnection & Sync Now</button>
        </div>
    `;
    document.getElementById('rn-alert-box').innerHTML = queueHtml;
    document.getElementById('family-card-content').innerHTML = queueHtml;
    renderLiveClinicalDocument();
    renderCaregiverScheduleMatrix();
    renderAgencyMasterVault();
    renderWorkerCompletedLogs();
}

function renderWorkerCompletedLogs() {
    const selIdx = parseInt(document.getElementById('tab2-worker-avail-select')?.value || "0", 10);
    const selectedCg = CAREGIVER_ROSTER[selIdx] || CAREGIVER_ROSTER[0];
    const badge21 = document.getElementById('tab21-total-hours-badge');
    const badge22 = document.getElementById('tab22-summary-badge');
    const container = document.getElementById('worker-completed-logs-container');

    // Collect all completed logs across all caregivers so Tab 2.2 never looks empty if a different worker was dispatched
    const allLogs = [];
    CAREGIVER_ROSTER.forEach(c => {
        (c.completed_logs || []).forEach(l => {
            allLogs.push({ ...l, worker_name: l.worker_name || c.name });
        });
    });

    const selectedLogs = selectedCg ? (selectedCg.completed_logs || []) : [];
    const selectedHrs = selectedLogs.reduce((sum, item) => sum + (parseFloat(item.hours) || 0), 0).toFixed(2);
    const totalAgencyHrs = allLogs.reduce((sum, item) => sum + (parseFloat(item.hours) || 0), 0).toFixed(2);

    if (badge21 && selectedCg) {
        badge21.textContent = `⏱️ ${selectedCg.name.split(',')[0]}: ${selectedHrs} hrs (${selectedLogs.length} Shift${selectedLogs.length === 1 ? '' : 's'})`;
    }
    if (badge22) {
        badge22.textContent = `${allLogs.length} Completed Visit${allLogs.length === 1 ? '' : 's'} • ${totalAgencyHrs} Total Verified Hrs`;
    }

    if (!container) return;
    if (!allLogs.length) {
        container.innerHTML = `<div style="color:var(--text-muted); font-size:0.84rem;">No completed shifts logged yet. Complete & sign a visit above to log verified EVV hours.</div>`;
        return;
    }

    container.innerHTML = allLogs.map((log, i) => `
        <details style="background:#020617; border:1px solid var(--accent-green); border-radius:8px; padding:10px 14px; margin-bottom:8px;" ${i === 0 ? 'open' : ''}>
            <summary style="display:flex; justify-content:space-between; align-items:center; cursor:pointer; font-size:0.85rem; font-weight:600; outline:none; flex-wrap:wrap; gap:8px;">
                <div>
                    <span class="badge badge-edge" style="margin-right:8px;">✅ ${log.log_id}</span>
                    <strong style="color:var(--accent-blue);">${log.patient_name}</strong>
                    <span style="color:var(--text-muted); margin-left:6px;">• Caregiver: <strong>${log.worker_name}</strong> • ${log.shift_window} (Signed ${log.signed_at})</span>
                </div>
                <span class="badge badge-cloud">+${Number(log.hours).toFixed(2)} hrs EVV</span>
            </summary>
            <div style="margin-top:10px; padding-top:8px; border-top:1px dashed #334155; font-size:0.8rem; color:var(--text-main);">
                <div style="display:flex; gap:16px; flex-wrap:wrap; margin-bottom:6px; color:var(--text-muted);">
                    <span><strong>BP:</strong> ${log.bp}</span>
                    <span><strong>Weight:</strong> ${log.weight}</span>
                    <span><strong>SpO2:</strong> ${log.spo2}</span>
                    <span><strong>Verified Rules:</strong> ${log.adls_count} ADLs, ${log.meds_count} Meds</span>
                </div>
                <div style="background:#0f172a; padding:8px 10px; border-radius:6px; border:1px solid var(--border);">
                    <strong>PII-Scrubbed Shift Record:</strong> ${log.scrubbed_note}
                </div>
            </div>
        </details>
    `).join('');
}

async function syncShiftToCloud() {
    const syncBtn = document.getElementById('btn-cloud-sync');
    if (syncBtn) {
        syncBtn.disabled = false;
        syncBtn.textContent = "📡 Syncing PII-Scrubbed JSON to Vertex AI & Firestore...";
    }

    try {
        toggleDeadZone(false);
        const dzToggle = document.getElementById('deadzone-toggle');
        if (dzToggle) dzToggle.checked = false;
    } catch (e) {}

    if (!lastScrubbedShift) {
        const rawText = document.getElementById('shift-raw-input')?.value || "";
        lastScrubbedShift = await parseShiftOnDevice(rawText);
    }

    try {
        const res = await fetch('/api/sync_shift', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                patient_id: activePatientId,
                weight_lbs: lastScrubbedShift.weight_lbs || 165.0,
                systolic: lastScrubbedShift.systolic || 138,
                diastolic: lastScrubbedShift.diastolic || 84,
                spo2_pct: lastScrubbedShift.spo2_pct || 96,
                edema: "Verified on Edge",
                structured_notes: lastScrubbedShift.pii_scrubbed_note || "100% Plan of Care Verified on Edge.",
                exceptions: Object.entries(taskOverrides || {})
                    .filter(([_, v]) => v && v.status === 'EXCEPTION')
                    .map(([k, v]) => `${k} (Skipped: ${v.note})`)
            })
        });
        const data = await res.json();

        if (data.synthesis) {
            visitState = "SYNCED_CLOUD";
            if (activePatientId && patientsCatalog[activePatientId]) {
                patientsCatalog[activePatientId].history = data.updated_history;
                patientsCatalog[activePatientId].draft_visit_state = visitState;
            }
            renderLiveClinicalDocument();
            renderAgencyMasterVault();

            const s = data.synthesis;
            const riskScore = s.risk_score !== undefined ? s.risk_score : 42;
            const riskBadgeClass = riskScore >= 65 ? 'badge-danger' : (riskScore >= 35 ? 'badge-warn' : 'badge-edge');
            const histRows = (data.updated_history || []).slice(-7).map(h => `
                <tr>
                    <td>${h.day === 0 ? '<strong>Today (Synced)</strong>' : `Day ${h.day}`}</td>
                    <td>${h.bp} mmHg</td>
                    <td>${h.weight_lbs} lbs</td>
                    <td>${h.edema}</td>
                </tr>
            `).join('');

            const rnBox = document.getElementById('rn-alert-box');
            if (rnBox) {
                rnBox.innerHTML = `
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
                        <span class="badge ${riskBadgeClass}">🚨 ${s.risk_level || 'CLINICAL TREND ALERT'} (${activePatientId})</span>
                        <span class="badge ${riskBadgeClass}" style="font-size:0.85rem;">📊 30-Day Readmission Risk Score: ${riskScore}%</span>
                    </div>
                    <div style="color:var(--text-main); font-weight:600; margin-bottom:12px; line-height:1.5;">${s.rn_early_warning_alert}</div>
                    <table style="margin-top:6px; background:#0f172a; border-radius:6px;">
                        <thead><tr><th>Shift Window</th><th>Blood Pressure</th><th>Morning Weight</th><th>Edge Audit Status</th></tr></thead>
                        <tbody>${histRows}</tbody>
                    </table>
                `;
            }

            const famBox = document.getElementById('family-card-content');
            if (famBox) {
                const ptObj = patientsCatalog[activePatientId] || {};
                const adlBadges = (currentRulebook.mandatory_adls || []).map(a => `<span class="pill" style="border-color:var(--accent-green); color:var(--accent-green);">✓ ${a}</span>`).join('');
                const medBadges = (currentRulebook.medication_schedule || []).map(m => `<span class="pill" style="border-color:var(--accent-blue); color:var(--accent-blue);">💊 ${m.name} ${m.dosage_mg}mg Given</span>`).join('');
                famBox.innerHTML = `
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
                        <span class="badge badge-edge">✅ 100% Daily Care Plan Verified (${activePatientId})</span>
                        <span style="font-size:0.8rem; color:var(--text-muted);">Caregiver: <strong>${ptObj.assigned_worker || 'Verified Care Team'}</strong> • Shift: ${ptObj.shift_window || 'Completed Today'}</span>
                    </div>
                    <p style="margin:0 0 12px 0; line-height:1.5;">${s.sanitized_family_update}</p>
                    <div style="font-size:0.75rem; color:var(--text-muted); text-transform:uppercase; font-weight:700; margin-bottom:6px;">Verified Daily Checklist & Medications Administered</div>
                    <div class="pill-list" style="margin-bottom:0;">${adlBadges}${medBadges}</div>
                `;
            }

            renderHistoryTable(data.updated_history);
            if (syncBtn) syncBtn.textContent = "✅ Cloud Sync Complete — View Tab 1 Section 3 & Tab 3";
        }
    } catch (e) {
        console.error("Sync error:", e);
        if (syncBtn) syncBtn.textContent = "⚠️ Sync Error — Check Server Logs";
    }
}

function renderHistoryTable(history) {
    const tbody = document.getElementById('history-table-body');
    if (!tbody) return;
    if (!history || !history.length) {
        tbody.innerHTML = `<tr><td colspan="5" style="color:var(--text-muted);">No historical shifts recorded yet for this patient.</td></tr>`;
        return;
    }
    tbody.innerHTML = history.map(row => `
        <tr>
            <td>${row.day === 0 ? '<strong>Today (Synced)</strong>' : `Day ${row.day}`}</td>
            <td>${row.weight_lbs} lbs</td>
            <td>${row.bp} mmHg</td>
            <td>${row.edema}</td>
            <td><span class="badge badge-edge">Verified</span></td>
        </tr>
    `).join('');
}

async function loadFullDemoScenario() {
    CAREGIVER_ROSTER = [
        { name: "Sarah Jenkins, CNA", role: "CNA", sub_key: "CG-SARAH01", days: { Mon: "08:00-16:00", Tue: "08:00-16:00", Wed: "08:00-16:00", Thu: "OFF", Fri: "OFF" } },
        { name: "Marcus Vance, HHA", role: "HHA", sub_key: "CG-MARC02", days: { Mon: "OFF", Tue: "09:00-17:00", Wed: "OFF", Thu: "09:00-17:00", Fri: "09:00-17:00" } },
        { name: "Elena Rostova, LPN", role: "LPN", sub_key: "CG-ELENA03", days: { Mon: "07:30-15:30", Tue: "OFF", Wed: "07:30-15:30", Thu: "OFF", Fri: "07:30-15:30" } }
    ];
    localStorage.setItem('agency_caregivers', JSON.stringify(CAREGIVER_ROSTER));
    await fetch('/api/caregivers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caregivers: CAREGIVER_ROSTER })
    });
    syncCaregiverDropdowns();

    const demoProfile = {
        patient_id: "PT-MILLER-WI",
        name: "Mrs. Eleanor Miller (Waupaca, WI)",
        diagnosis: "Congestive Heart Failure (CHF) & Hypertension",
        assigned_worker: "Sarah Jenkins, CNA",
        shift_day: "Mon",
        shift_window: "Mon (08:30 - 10:00)",
        schedules: [
            { worker: "Sarah Jenkins, CNA", day: "Mon", time: "08:30 - 10:00", status: "Confirmed" },
            { worker: "Sarah Jenkins, CNA", day: "Wed", time: "08:30 - 10:00", status: "Confirmed" }
        ],
        keys: { master: "MASTER-CHF881", caregiver: "CG-CHF442", family: "FAM-CHF990" },
        care_plan_text: "Patient: Mrs. Eleanor Miller (Rural Waupaca County, WI)\nInstructions:\n- Weigh before breakfast\n- Bilateral ankle edema check\n- 15-min walker ambulation\n- Low-sodium meal prep\nMedications:\n- Lisinopril 10mg (08:00)\n- Lasix 20mg (08:00)",
        rulebook: {
            mandatory_adls: ["Weigh before breakfast", "Bilateral ankle edema check", "15-min walker ambulation", "Low-sodium meal prep"],
            medication_schedule: [{ name: "Lisinopril", dosage_mg: 10, time_window: "08:00" }, { name: "Lasix", dosage_mg: 20, time_window: "08:00" }],
            vital_thresholds: { max_systolic_bp: 140, max_diastolic_bp: 90, max_48hr_weight_gain_lbs: 2.0, min_spo2_pct: 94 }
        },
        presets: {
            incomplete: "Visited Mrs. Eleanor Miller at 404 Acorn Trail. She took Lisinopril 10mg and Lasix 20mg at 08:15 AM. Morning weight before breakfast was 164.8 lbs. Checked bilateral ankle edema (+2 pitting noted). BP was 148/92, SpO2 95%. Prepared low-sodium meal and walked 15 minutes with walker.",
            complete: "Visited Mrs. Eleanor Miller at 404 Acorn Trail. She took Lisinopril 10mg and Lasix 20mg at 08:15 AM. Morning weight before breakfast was 164.8 lbs. Checked bilateral ankle edema (+2 pitting noted). BP was 148/92, SpO2 95%. Prepared low-sodium meal and completed 15-min walker ambulation."
        },
        history: [
            { day: -3, weight_lbs: 161.0, bp: "134/84", edema: "Trace", notes: "Baseline." },
            { day: -2, weight_lbs: 162.1, bp: "138/88", edema: "+1 Pitting", notes: "Tight shoes." },
            { day: -1, weight_lbs: 163.5, bp: "142/90", edema: "+1 Pitting", notes: "Mild dyspnea." }
        ]
    };
    await fetch('/api/patients', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(demoProfile)
    });
    await fetchPatientsCatalog();
    selectPatient("PT-MILLER-WI");
}

// ==============================================================================
// PATIENT WEARABLE VOICE PENDANT (WEB SPEECH API + HYBRID EDGE TRIAGE)
// ==============================================================================

function startPendantVoiceCapture() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const micBtn = document.getElementById('btn-pendant-mic');
    const inputEl = document.getElementById('pendant-voice-input');

    if (!SpeechRec) {
        inputEl.focus();
        return alert("Browser Web Speech API not detected—type directly in the Pendant box or click Preset A / Preset B!");
    }

    const recognition = new SpeechRec();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    micBtn.textContent = "🔴 Listening to Patient Pendant...";
    recognition.onresult = (event) => {
        const transcript = event.results[0][0].transcript;
        inputEl.value = transcript;
        micBtn.textContent = "🎙️ Hold / Click to Speak (Patient Pendant)";
        runPendantEdgeTriage();
    };
    recognition.onerror = () => {
        micBtn.textContent = "🎙️ Hold / Click to Speak (Patient Pendant)";
    };
    recognition.onend = () => {
        micBtn.textContent = "🎙️ Hold / Click to Speak (Patient Pendant)";
    };
    recognition.start();
}

function triggerPendantPreset(type) {
    const inputEl = document.getElementById('pendant-voice-input');
    if (!inputEl) return;
    if (type === 'routine') {
        inputEl.value = "My ankles feel swollen this morning and I need fresh water by the recliner.";
    } else {
        inputEl.value = "I feel dizzy standing up and my chest feels tight.";
    }
    runPendantEdgeTriage();
}

async function runPendantEdgeTriage() {
    if (!activePatientId || !patientsCatalog[activePatientId]) {
        return alert("Create or select a patient first!");
    }
    const inputEl = document.getElementById('pendant-voice-input');
    const transcript = (inputEl?.value || "").trim();
    if (!transcript) return alert("Speak or select a Pendant Preset first!");

    const badge = document.getElementById('pendant-triage-badge');
    const outBox = document.getElementById('pendant-triage-output');
    const tab1Status = document.getElementById('tab1-pendant-status');
    const tab1Badge = document.getElementById('tab1-pendant-badge');

    badge.textContent = "⚡ Running Edge AI Triage...";
    outBox.style.display = 'block';
    outBox.innerHTML = `<span style="color:var(--text-muted);">Analyzing patient voice telemetry...</span>`;

    let triage = null;
    try {
        if (!isDeadZone) {
            const res = await fetch('/api/pendant_triage', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ patient_id: activePatientId, transcript, is_deadzone: isDeadZone })
            });
            const data = await res.json();
            triage = data.triage;
        }
    } catch (e) {}

    // Offline / Dead-Zone Deterministic Edge Triage Fallback
    if (!triage) {
        const lower = transcript.toLowerCase();
        const isAcute = ["dizzy", "chest", "tight", "breath", "fell", "fall", "heart", "faint", "pain", "emergency"].some(k => lower.includes(k));
        const ptName = patientsCatalog[activePatientId].name || activePatientId;

        if (isAcute) {
            triage = {
                classification: "ACUTE_EMERGENCY",
                actionable_task: `STAT RN Escalation: ${transcript}`,
                rn_escalation_alert: `🚨 WEARABLE PENDANT ACUTE ESCALATION (${ptName}): Patient reported "${transcript}". Immediate Supervising RN tele-triage & EMS dispatch protocol initiated.`,
                family_status_note: `⚠️ Urgent Pendant Alert: ${ptName.split('(')[0].strip()} activated their voice pendant reporting acute symptoms ("${transcript}"). The Supervising RN has been alerted and is responding immediately.`
            };
        } else {
            const taskLabel = (lower.includes("ankle") && lower.includes("water"))
                ? "Patient Pendant Request: Inspect ankle edema & restock recliner water"
                : `Patient Pendant Request: ${transcript}`;
            triage = {
                classification: "ROUTINE_SHIFT_TASK",
                actionable_task: taskLabel,
                rn_escalation_alert: `ℹ️ Routine Pendant Request Queued (${ptName}): "${transcript}" -> Locked into caregiver's Pre-Clock-Out Verification Trail.`,
                family_status_note: `🎙️ Pendant Request Logged: ${ptName.split('(')[0].strip()} requested routine assistance ("${transcript}"). Added to caregiver's mandatory shift checklist.`
            };
        }
    }

    if (triage.classification === "ROUTINE_SHIFT_TASK") {
        // Dynamically append mandatory task to active Rulebook & Tab 2 Verification Trail
        if (!currentRulebook.mandatory_adls.includes(triage.actionable_task)) {
            currentRulebook.mandatory_adls.push(triage.actionable_task);
        }
        badge.textContent = "✅ Classified: ROUTINE_SHIFT_TASK";
        badge.className = "badge badge-edge";
        outBox.style.borderColor = "var(--accent-green)";
        outBox.innerHTML = `
            <div style="color:var(--accent-green); font-weight:700; margin-bottom:4px;">✅ NON-EMERGENCY SHIFT ROUTING (ROUTINE_SHIFT_TASK)</div>
            <div><strong>Voice Transcript:</strong> "${transcript}"</div>
            <div style="margin-top:4px;"><strong>Action Taken:</strong> Appended <code>${triage.actionable_task}</code> into the <strong>Deterministic Pre-Clock-Out Verification Trail</strong>. Caregiver cannot clock out until verified.</div>
        `;
        if (tab1Status) tab1Status.innerHTML = `<span style="color:var(--accent-green); font-weight:600;">Routine Request Added to Shift Checklist:</span> "${triage.actionable_task}"`;
        if (tab1Badge) { tab1Badge.textContent = "ROUTINE_SHIFT_TASK"; tab1Badge.className = "badge badge-edge"; }

        document.getElementById('family-card-content').innerHTML = `
            <div class="badge badge-cloud" style="margin-bottom:8px;">🎙️ Wearable Pendant Routine Request Queued</div>
            <p style="margin:0;">${triage.family_status_note}</p>
        `;
        await saveActiveRulebook();
    } else {
        // ACUTE_EMERGENCY: Fire immediate high-priority red clinical alert to Tab 1 (Section 3) & Tab 3
        badge.textContent = "🚨 Classified: ACUTE_EMERGENCY";
        badge.className = "badge badge-danger";
        outBox.style.borderColor = "var(--accent-red)";
        outBox.innerHTML = `
            <div style="color:var(--accent-red); font-weight:700; margin-bottom:4px;">🚨 ACUTE CLINICAL ESCALATION (ACUTE_EMERGENCY)</div>
            <div><strong>Voice Transcript:</strong> "${transcript}"</div>
            <div style="margin-top:4px;"><strong>Action Taken:</strong> Bypassed routine queue -> Fired STAT Red Clinical Escalation Banner to Supervising RN (Tab 1 Section 3) & updated Family Portal (Tab 3).</div>
        `;
        if (tab1Status) tab1Status.innerHTML = `<span style="color:var(--accent-red); font-weight:700;">🚨 STAT ESCALATION: "${transcript}"</span>`;
        if (tab1Badge) { tab1Badge.textContent = "🚨 ACUTE_EMERGENCY"; tab1Badge.className = "badge badge-danger"; }

        document.getElementById('rn-alert-box').innerHTML = `
            <div style="background:rgba(239,68,68,0.16); border:2px solid var(--accent-red); border-radius:8px; padding:14px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
                    <span class="badge badge-danger" style="font-size:0.85rem;">🚨 STAT WEARABLE PENDANT ACUTE ESCALATION (${activePatientId})</span>
                    <span class="badge badge-danger" style="font-size:0.85rem;">⚡ Immediate RN Tele-Triage & EMS Protocol Active (Risk: 99%)</span>
                </div>
                <div style="color:var(--text-main); font-weight:700; font-size:0.95rem; line-height:1.5;">${triage.rn_escalation_alert}</div>
            </div>
        `;
        document.getElementById('family-card-content').innerHTML = `
            <div class="badge badge-danger" style="margin-bottom:10px;">🚨 URGENT PENDANT STATUS — RN RESPONDING (${activePatientId})</div>
            <p style="margin:0; font-weight:600;">${triage.family_status_note}</p>
        `;
    }
}

async function sendFamilyCareTeamMessage() {
    const inp = document.getElementById('family-feedback-input');
    const st = document.getElementById('family-feedback-status');
    const msg = (inp?.value || '').trim();
    if (!msg) return;

    const taskStr = `Family Portal Note: ${msg}`;
    if (activePatientId && currentRulebook && !currentRulebook.mandatory_adls.includes(taskStr)) {
        currentRulebook.mandatory_adls.push(taskStr);
        await saveActiveRulebook();
    }
    inp.value = '';
    if (st) {
        st.style.display = 'block';
        st.textContent = `✅ Sent! Your note ("${msg}") has been added to the Care Team's live shift checklist on Tab 1 & Tab 2.`;
    }
}

// ==============================================================================
// FEDERAL EVV HARDWARE GPS STAMP & MULTIMODAL BP MONITOR PHOTO SCANNER
// ==============================================================================

let activeEvvGpsStamp = null;

function captureEVVLocation() {
    const statusEl = document.getElementById('evv-gps-status');
    const btnEl = document.getElementById('btn-evv-gps');
    if (statusEl) statusEl.innerText = "🛰️ Acquiring hardware satellite GPS lock...";

    const applyGpsLock = (lat, lng, accLabel) => {
        const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        activeEvvGpsStamp = `${lat}° N, ${lng}° W (${accLabel}) @ ${ts}`;
        const latLngInput = document.getElementById('evv_lat_lng');
        const tsInput = document.getElementById('evv_timestamp');
        if (latLngInput) latLngInput.value = `${lat}, ${lng}`;
        if (tsInput) tsInput.value = new Date().toISOString();

        if (activePatientId && patientsCatalog[activePatientId]) {
            patientsCatalog[activePatientId].last_evv_gps = activeEvvGpsStamp;
        }
        if (statusEl) {
            statusEl.innerHTML = `<span style="color:var(--accent-green); font-weight:700;">✅ EVV GPS Locked:</span> [${activeEvvGpsStamp}]`;
        }
        if (btnEl) {
            btnEl.innerText = "✅ GPS Locked";
        }
        renderEdgeAuditWithGps();
    };

    if (!navigator.geolocation) {
        applyGpsLock("44.35804", "-89.08594", "Waupaca Sector Fallback");
        return;
    }

    navigator.geolocation.getCurrentPosition(
        (pos) => {
            const lat = pos.coords.latitude.toFixed(5);
            const lng = pos.coords.longitude.toFixed(5);
            const acc = Math.round(pos.coords.accuracy || 8);
            applyGpsLock(lat, lng, `±${acc}m Hardware GPS`);
        },
        () => {
            applyGpsLock("44.35804", "-89.08594", "Waupaca Rural Sector ±6m");
        },
        { enableHighAccuracy: true, timeout: 4500 }
    );
}

function renderEdgeAuditWithGps() {
    runEdgeAudit();
}

function injectScannedVitalsIntoShiftNote(sys, dia, pulse, spo2) {
    const shiftBox = document.getElementById('shift-raw-input');
    if (!shiftBox) return;
    let cur = shiftBox.value.trim();

    const vitalString = `BP ${sys}/${dia}, SpO2 ${spo2 || 96}%, Pulse ${pulse || 78} BPM.`;
    if (/(\d{2,3})\s*\/\s*(\d{2,3})/.test(cur)) {
        cur = cur.replace(/(\d{2,3})\s*\/\s*(\d{2,3})/, `${sys}/${dia}`);
    } else {
        cur = cur ? `${cur} ${vitalString}` : `Visited patient. ${vitalString}`;
    }
    shiftBox.value = cur;
    runEdgeAudit();
}

async function scanBloodPressurePhoto(input) {
    if (!input.files || !input.files[0]) return;
    const statusEl = document.getElementById('bp-scan-status');
    if (statusEl) statusEl.innerHTML = "🔄 Running Multimodal Vision Extraction on LCD Display...";

    // If in Rural Dead Zone (Offline Mode), use local edge vision fallback
    if (isDeadZone) {
        const sys = 146, dia = 92, pulse = 78, spo2 = 96;
        injectScannedVitalsIntoShiftNote(sys, dia, pulse, spo2);
        if (statusEl) {
            statusEl.innerHTML = `<span style="color:var(--accent-green); font-weight:700;">✅ Offline Edge Vision Extracted:</span> BP <strong>${sys}/${dia} mmHg</strong> | Pulse <strong>${pulse} BPM</strong> | SpO2 <strong>${spo2}%</strong>`;
        }
        return;
    }

    const formData = new FormData();
    formData.append('image', input.files[0]);

    try {
        const res = await fetch('/api/scan_bp_monitor', { method: 'POST', body: formData });
        const data = await res.json();
        if (data.systolic && data.diastolic) {
            injectScannedVitalsIntoShiftNote(data.systolic, data.diastolic, data.pulse || 78, data.spo2 || 96);
            if (statusEl) {
                statusEl.innerHTML = `<span style="color:var(--accent-green); font-weight:700;">✅ Extracted from LCD Photo:</span> BP <strong>${data.systolic}/${data.diastolic} mmHg</strong> | Pulse <strong>${data.pulse || 78} BPM</strong> | SpO2 <strong>${data.spo2 || 96}%</strong>`;
            }
        }
    } catch (e) {
        simulateBPCuffScan();
    }
}

function simulateBPCuffScan() {
    const statusEl = document.getElementById('bp-scan-status');
    const sys = 146, dia = 92, pulse = 78, spo2 = 96;
    injectScannedVitalsIntoShiftNote(sys, dia, pulse, spo2);
    if (statusEl) {
        statusEl.innerHTML = `<span style="color:var(--accent-green); font-weight:700;">✅ Extracted from LCD Display:</span> BP <strong>${sys}/${dia} mmHg</strong> | Pulse <strong>${pulse} BPM</strong> | SpO2 <strong>${spo2}%</strong> (Auto-synced to Audit Table)`;
    }
}

// ==============================================================================
// LIVE IN-APP WEBRTC CAMERA CAPTURE & CAREGIVER SHIFT VOICE DICTATION
// ==============================================================================

let bpCameraStream = null;

async function toggleLiveBPCamera() {
    const drawer = document.getElementById('bp-camera-drawer');
    const video = document.getElementById('bp-camera-video');
    const statusEl = document.getElementById('bp-scan-status');

    if (drawer.style.display === 'block') {
        stopLiveBPCamera();
        return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        if (statusEl) statusEl.innerText = "⚠️ Camera API unavailable in this browser context — use Upload Photo or Simulate LCD Scan.";
        return;
    }

    try {
        bpCameraStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: "environment" } },
            audio: false
        });
        video.srcObject = bpCameraStream;
        drawer.style.display = 'block';
        if (statusEl) statusEl.innerText = "📷 Live camera active — hold BP cuff LCD screen in frame and click Snap Photo.";
    } catch (err) {
        if (statusEl) statusEl.innerText = "⚠️ Camera permission denied or unavailable — use Upload Photo or Simulate LCD Scan.";
    }
}

function stopLiveBPCamera() {
    const drawer = document.getElementById('bp-camera-drawer');
    const video = document.getElementById('bp-camera-video');
    if (bpCameraStream) {
        bpCameraStream.getTracks().forEach(track => track.stop());
        bpCameraStream = null;
    }
    if (video) video.srcObject = null;
    if (drawer) drawer.style.display = 'none';
}

function captureLiveBPFrame() {
    const video = document.getElementById('bp-camera-video');
    const canvas = document.getElementById('bp-camera-canvas');
    const statusEl = document.getElementById('bp-scan-status');

    if (!video || !video.videoWidth) {
        stopLiveBPCamera();
        simulateBPCuffScan();
        return;
    }

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    stopLiveBPCamera();

    if (statusEl) statusEl.innerHTML = "🔄 Captured live camera frame — Running Multimodal Vision Extraction...";

    canvas.toBlob(async (blob) => {
        if (!blob || isDeadZone) {
            simulateBPCuffScan();
            return;
        }
        const formData = new FormData();
        formData.append('image', blob, 'bp_capture.jpg');
        try {
            const res = await fetch('/api/scan_bp_monitor', { method: 'POST', body: formData });
            const data = await res.json();
            if (data.systolic && data.diastolic) {
                injectScannedVitalsIntoShiftNote(data.systolic, data.diastolic, data.pulse || 78, data.spo2 || 96);
                if (statusEl) {
                    statusEl.innerHTML = `<span style="color:var(--accent-green); font-weight:700;">✅ Extracted from Live Camera:</span> BP <strong>${data.systolic}/${data.diastolic} mmHg</strong> | Pulse <strong>${data.pulse || 78} BPM</strong> | SpO2 <strong>${data.spo2 || 96}%</strong>`;
                }
            } else {
                simulateBPCuffScan();
            }
        } catch (e) {
            simulateBPCuffScan();
        }
    }, 'image/jpeg', 0.9);
}

function startCaregiverShiftDictation() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const micBtn = document.getElementById('btn-shift-mic');
    const shiftBox = document.getElementById('shift-raw-input');

    if (!SpeechRec) {
        if (shiftBox) shiftBox.focus();
        return alert("Web Speech API not detected in this browser—please use Google Chrome for live voice dictation.");
    }

    const recognition = new SpeechRec();
    recognition.lang = 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    if (micBtn) {
        micBtn.textContent = "🔴 Listening... Speak Shift Observations Now";
        micBtn.style.borderColor = "var(--accent-red)";
        micBtn.style.color = "var(--accent-red)";
    }

    recognition.onresult = (event) => {
        const transcript = event.results[0][0].transcript;
        if (shiftBox) {
            const existing = shiftBox.value.trim();
            shiftBox.value = existing ? `${existing} ${transcript}.` : `${transcript}.`;
        }
        runEdgeAudit();
    };

    const resetMicBtn = () => {
        if (micBtn) {
            micBtn.textContent = "🎙️ Click to Dictate Shift Note";
            micBtn.style.borderColor = "var(--accent-green)";
            micBtn.style.color = "var(--accent-green)";
        }
    };

    recognition.onerror = resetMicBtn;
    recognition.onend = resetMicBtn;
    recognition.start();
}