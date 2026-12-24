# PharmaMedic (Medical Zen) — Tomorrow's Demonstration Walkthrough

## Starting Environment
- **Live Preview URL**: `https://ais-dev-fgazdrbgcg6lf442eiuptx-743181658191.asia-northeast1.run.app`
- **Database**: `ai-studio-remixremixmedica-e58a6c6c-7327-4ef7-8c05-31ef88cab16f` (Firebase project `magnificent-handbook-15wls`)
- **Authentication**: **Google Sign-In only** (email/password authentication was intentionally removed per prior request).
- **Important**: Always demonstrate from the `*.run.app` URL, NOT `http://localhost:3000` inside the sandbox container (which has `VITE_USE_FIREBASE_EMULATORS=true` in its container env and tries to reach `127.0.0.1:8080`).

## Pre-Demo Checklist (10 Minutes Before Pitch)
1. Confirm internet access and sign in once with your verified Google account (`frustratedaditya002@gmail.com` for Platform Admin, or a separate Google test account for a clean Pharmacy Owner demo workspace).
2. Confirm your browser allows pop-ups for the `*.run.app` domain (required for Google Sign-In).
3. If using a fresh Pharmacy Owner Google account, complete **Set Up Your Pharmacy** once before presenting so your isolated QA workspace is ready (or demonstrate onboarding live using realistic fictional store details — e.g. `Demo Care General Store`).
4. Add 2–3 non-regulated synthetic **General Items** (e.g., *Herbal Handwash 250ml*, *Surgical Face Mask Box*, *Cotton Roll 100g*) so Inventory, Low Stock Alerts, and Billing have clean sample data. Do NOT use real patient or regulated drug records.

## Exact Demonstration Sequence (7–10 Minutes)
1. **Public Landing Page (`/`)**
   - Show the hero (`Illustrative Preview` clearly labeled), feature showcase (POS, 253,973 Indian Medicine Index, FEFO batch tracking), pricing plans, and FAQ.
   - Resize briefly or open on mobile (`390×844`) to show clean responsive reflow with zero horizontal scrolling.
2. **Authentication (`/login`)**
   - Click **Continue with Google**.
   - Highlight strict verified Google ownership and tenant-isolated Firestore tenancy.
3. **Pharmacy Onboarding (if using a fresh test account)**
   - Fill out Pharmacy Name, Street Address (≥ 3 chars), City, State, 6-digit Indian Pincode, 10-digit Phone, Invoice Prefix (e.g. `MZ`), and submit.
   - Confirm immediate transition into the workspace (no bounce back to onboarding).
4. **Dashboard (`/`)**
   - Point out the four live KPI cards (Today's Sales, Low Stock, Expiring Soon, Active Catalog).
   - Emphasize that new accounts start genuinely empty — zero fake sales or pre-seeded mock inventory.
5. **General Items & Inventory (`/inventory`)**
   - Create/view non-regulated synthetic General Items with SKU, cost, MRP/selling price, stock quantity, and reorder threshold.
   - Show stock quantity visibility and packaging/pricing status.
6. **Indian Medicine Reference Catalogue Search (`/search`)**
   - Search e.g. `Dolo`, `Augmentin`, or `Azithral`.
   - Highlight the live backend index: **253,973 total records (246,068 active)** loaded from `server-data/indian_medicines_250k.csv.gz`.
7. **Counter POS & Customer Management (`/pos`, `/sales`)**
   - Add a General Item to the cart, select Cash/UPI or fictional customer Udhaar credit, and show GST & total calculation.
   - Open an invoice preview and show printable/ESC-POS formatting and N/A display for items without expiry dates.
8. **Alerts & Reports (`/alerts`, `/reports`)**
   - Show low-stock / expiry alert visibility and report date filtering.
   - Note that figures reflect real Firestore documents (zero fabricated chart values).
9. **Settings (`/settings`) & Platform Administration (`/admin`)**
   - Show Account Security (Google-linked identity) and, if signed in as `frustratedaditya002@gmail.com`, Platform Admin pharmacy overview.

## Features NOT to Demonstrate Live (Starter Tier Limitations)
Do NOT trigger these flows during tomorrow's live pitch unless Cloud Functions (`asia-northeast1`) have been deployed on a Blaze-enabled project:
- **Operating Expense recording / voiding** (`operatingExpenses` rules are server-only; UI now returns a clear unavailable message instead of failing silently).
- **Supplier creation / editing & Purchase Order posting** (`suppliers` / `purchases` rules are server-only).
- **Direct Medicine Product creation (`upsertProduct`)** (requires deployed `upsertProduct` Cloud Function; use **General Items** for live client-side CRUD).
- **Email/Password login, signup, password reset, or Gmail OTP signup** (removed/disabled per prior instruction; Google Sign-In only).
- **AI photo identification / OCR as verified clinical data** (supplementary only; never present as clinical truth).
- **Server-side public invoice share token rotation/lookup** (`rotateShareLink` / `getSharedInvoice` require deployed Cloud Functions).

## Recovery Steps If Connectivity Fails
1. **Google Sign-In popup blocked**: Enable pop-ups for the `*.run.app` origin and click **Continue with Google** again.
2. **Offline / Firestore error banner**: Click **Retry Connection**; check Wi-Fi or mobile hotspot. Do NOT repeatedly submit failed write forms before checking whether the record already appeared.
3. **Catalogue search returns error**: Confirm you are signed in (catalogue search requires a verified Bearer token; `/api/catalog/stats` is public).
4. **Slow cold start**: Open the app URL 5 minutes before the demo so the Node/Express server finishes indexing the 253,973-row CSV into memory.
