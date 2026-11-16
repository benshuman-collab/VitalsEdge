# ⚡ VitalsEdge.ai — Hybrid AI Rural Home-Health EVV Compliance & Clinical Handoff Engine

**Built for the Google `#BuildHybridAI` 2026 Hackathon (Web / Chrome Track)**  
**Live Production Demo:** [https://vitalsedge.ai](https://vitalsedge.ai) | **License:** Apache-2.0

---

## 🟢 Instant Frictionless Demo Mode (Zero Login Required for Judges)

For immediate hackathon evaluation at **[https://vitalsedge.ai](https://vitalsedge.ai)**, all three role-scoped portals (**Tab 1: Supervising RN & Agency Command**, **Tab 2: Rural Field Caregiver Edge Device**, and **Tab 3: Out-of-State Family Portal**) are **unlocked by default in Demo Mode** so judges can test the full workflow with zero friction.  
*(To inspect the production Zero-Trust HIPAA cryptographic key gates for `MASTER-XXXX`, `CG-XXXX`, and `FAM-XXXX`, click the **🔒 Sign Out / Preview Gate** button on Tab 2 or Tab 3).*

---

## 🚨 The Problem: Rural Cellular Dead Zones, EVV Billing Denials & 30-Day Readmissions

In rural home healthcare (such as Waupaca County, Wisconsin), field caregivers (CNAs, HHAs, LPNs) routinely travel into cellular dead zones where cloud-only Electronic Visit Verification (EVV) apps fail. As a result:
1. **Unverified Visits & Medicaid Denials:** Caregivers scribble notes on paper, miss federal 21st Century Cures Act GPS/timestamp site-visit verification stamps, and forget mandatory Plan of Care (CMS-485) tasks, leading to costly EVV billing audits and claim denials.
2. **HIPAA PII Exposure:** Raw shift dictations containing patient names and rural street addresses are transmitted to cloud LLMs without local on-device scrubbing.
3. **Preventable Hospital Readmissions:** Early signs of clinical deterioration (such as a +2.5 lb 48-hour fluid weight gain or creeping blood pressure in Congestive Heart Failure patients) are buried in unstructured text until the patient is readmitted to the ER.

---

## 💡 The Solution: VitalsEdge.ai Hybrid Cloud-to-Edge Architecture

**VitalsEdge.ai** bridges Cloud AI and On-Device Edge AI using **Firebase AI Logic (`PREFER_ON_DEVICE`)**, **Gemini Nano 4**, **Firebase App Check**, **Google Cloud Firestore**, and **Vertex AI (Gemini Flash)**:

### How We Use Firebase AI Logic & Hybrid Inference at Runtime
* **On-Device Edge Inference (`PREFER_ON_DEVICE` / Gemini Nano 4):** In `templates/index.html` and `static/js/hybrid_engine.js`, VitalsEdge initializes the official `@firebase/ai` v11 modular SDK (`getAI`, `getGenerativeModel`) with `mode: "PREFER_ON_DEVICE"` and **Firebase App Check** (`initializeAppCheck` with `ReCaptchaEnterpriseProvider` and debug token support).
* **Zero-Cloud HIPAA PII Scrubber:** When a rural caregiver dictates or types a shift note in an offline dead zone (Tab 2), VitalsEdge scrubs Patient Names (`[PATIENT_REDACTED]`) and Rural Street Addresses (`[ADDRESS_REDACTED]`) **100% locally on the device** before auditing vitals, medications, and Activities of Daily Living (ADLs).
* **📍 Offline Hardware GPS EVV Site-Visit Stamp:** Captures hardware satellite geolocation coordinates (`Latitude / Longitude ±Accuracy`) and an immutable timestamp even in zero-bar cellular dead zones to satisfy federal 21st Century Cures Act EVV mandates.
* **📸 Multimodal Blood Pressure & Pulse Oximeter LCD Scanner:** Caregivers can snap/upload a photo of a digital BP monitor or pulse oximeter LCD display (or trigger the built-in LCD Simulator) to automatically extract **Systolic BP, Diastolic BP, Pulse (BPM), and SpO2 (%)** directly into the shift log and verification table.
* **🔘 Screen-Free Wearable Voice Pendant (Edge Triage):** Elderly patients wear a voice pendant (`webkitSpeechRecognition` + edge triage) that classifies spoken requests into either `ROUTINE_SHIFT_TASK` (dynamically locking the request into the caregiver's pre-clock-out checklist) or `ACUTE_EMERGENCY` (firing a STAT 99%-Risk escalation banner to the Supervising RN).
* **🔒 Deterministic Pre-Clock-Out Verification Gate:** Caregivers are physically blocked from clicking **Complete Visit & Clock Out** until 100% of prescribed tasks and medications achieve `0 Variance` (or have a documented clinical exception override).
* **☁️ Cloud Longitudinal Synthesis & Firestore Sync:** Once the caregiver re-enters cellular coverage, the PII-scrubbed JSON payload syncs to **Google Cloud Firestore** (`vitalsedge_patients` & `vitalsedge_config`), computing a **7-Day Longitudinal Readmission Risk Score** for the Supervising RN (Tab 1) and a plain-English **Peace-of-Mind Daily Card** for out-of-state family members (Tab 3).

---

## 🖥️ Key Product Features Across 3 Role-Scoped Portals

* **👑 Tier 0 Founder Multi-Tenant SaaS Console:** Mint and revoke `MASTER-XXXXXX` license keys for B2B home care agencies, or trigger a 1-click **Clean Slate Factory Reset**.
* **🏥 Tab 1 — Agency Command Center (Supervising RN & Dispatcher):**
  * Full 6-field **Clinical Intake Onboarding** & **RN AI Protocol Co-Pilot**.
  * **Cryptographic 3-Tier Key Minting** (`MASTER-XXXX`, `CG-XXXX`, `FAM-XXXX`) & **Editable Patient Vital Thresholds**.
  * **Interactive Weekly Caregiver Availability & Multi-Shift Dispatch Board** (with 1-click shift transfers, sick-call coverage flags, and emerald-green completion badges).
  * **Master Agency Firestore Vault** with expandable multi-visit clinical backlogs.
* **🚐 Tab 2 — Rural Field Caregiver Device (Offline Edge Mode):**
  * **Unlocked Demo Mode** + toggleable Zero-Trust HIPAA Sub-Key Sign-In Gate.
  * **Federal EVV Geolocation Stamp** & **Multimodal BP Cuff Photo Scanner**.
  * **Wearable Voice Pendant Simulator** (Preset A: Non-Emergency Checklist Injection vs. Preset B: Acute RN Escalation).
  * **Tab 2.1:** Self-service 30-minute caregiver availability blocks synced live to Tab 1.
  * **Tab 2.2:** Verified EVV Timesheet Ledger & Completed Shift Hours counter (`+1.50 hrs EVV`).
* **💛 Tab 3 — Out-of-State Family Peace-of-Mind Portal:**
  * Plain-English daily care summary, verified medication/ADL pills, 7-day vital sign log, and two-way family-to-caregiver note routing.

---

## 🚀 Quick-Start & Local Installation Instructions

### 1. Optional Chrome On-Device AI Flags (For Local Gemini Nano 4 Execution)
To run local **Gemini Nano** on-device inference directly inside desktop Chrome:
1. Enable `chrome://flags/#optimization-guide-on-device-model` -> **Enabled BypassPerfRequirement**
2. Enable `chrome://flags/#prompt-api-for-gemini-nano` -> **Enabled**  
*(Note: In browsers without local Gemini Nano flags enabled, `@firebase/ai` (`PREFER_ON_DEVICE`) and our deterministic edge engine automatically handle execution with zero interruption).*

### 2. Clone & Set Up Virtual Environment
```bash
git clone [https://github.com/ben-shuman/VitalsEdge.git](https://github.com/ben-shuman/VitalsEdge.git)
cd VitalsEdge
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt