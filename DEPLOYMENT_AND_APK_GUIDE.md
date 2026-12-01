# CBMCE & CBVSD Multi-Platform Deployment & Android APK Build Guide

This repository contains one unified codebase powering three connected interfaces on one shared Firebase backend (`pure-blend-gk4jk`, Firestore database `ai-studio-122651d8-7150-4f0e-b105-5fd13a2551c5`):

1. **Web Portal & Web Admin Console (`/admin`)** — Browser dashboard for Super Admin & Organization Admins (desktop & mobile responsive).
2. **Centre Director & Field Inspector Android App (`com.cbmce.cbvsd.inspection`)** — Capacitor Android Studio project in `/android/` supporting role-based login (Centre Director, Field Inspector, Organization Admin).
3. **Automatic PDF & Email System** — Express proxy (`/api/submissions/email-dispatch`) + Firebase Cloud Functions (`/functions/`) writing honest delivery telemetry to `email_outbox/{jobId}`.

---

## 1. Web App & Web Admin Panel (`/admin`) Deployment

1. Configure environment variables (see `/.env.example`):
   - `GEMINI_API_KEY` (if AI features are enabled)
   - `APP_URL` (public HTTPS URL of the web deployment)
   - Mail provider credentials (configure **at least one** on your server):
     - **Resend**: `RESEND_API_KEY`, `MAIL_FROM_EMAIL`
     - **SendGrid**: `SENDGRID_API_KEY`, `MAIL_FROM_EMAIL`
     - **SMTP (Nodemailer)**: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
   - Optional webhook verification: `RESEND_WEBHOOK_SECRET`
2. Build and start production Node server:
   ```bash
   npm install
   npm run build
   npm start
   ```
3. Access portals in any desktop or mobile browser:
   - **Centre & Inspector Web Portal**: `https://<your-domain>/`
   - **Web Admin Console**: `https://<your-domain>/admin` (auto-routes Super Admins and Organization Admins into Admin Console after sign-in).

---

## 2. Firebase Rules & Cloud Functions Deployment

1. Ensure Firebase CLI is installed and authenticated:
   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use pure-blend-gk4jk
   ```
2. Deploy **Firestore Security Rules** and **Storage Security Rules**:
   ```bash
   firebase deploy --only firestore:rules,storage
   ```
3. Install dependencies and deploy **Cloud Functions**:
   ```bash
   cd functions
   npm install
   npm run build
   cd ..
   firebase deploy --only functions
   ```
4. Set Cloud Functions secrets (for automated server-side retries & triggers):
   ```bash
   firebase functions:secrets:set RESEND_API_KEY
   # Or configure SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS in Cloud Functions environment
   ```

---

## 3. Building the Android APK (Centre Director + Field Inspector Unified App)

> **Important Note**: Compiling `.apk` / `.aab` binaries requires **JDK 17+** and the **Android SDK** on your local build workstation or CI runner (GitHub Actions / Bitrise / Codemagic).

### Step A — Sync Latest Web Bundle to Capacitor Android
```bash
npm run cap:sync
```

### Step B — Firebase Google Services JSON (For FCM Push & Google Sign-In on Android)
1. In Firebase Console (`pure-blend-gk4jk`), add an Android app with package name **`com.cbmce.cbvsd.inspection`**.
2. Register both your **Debug SHA-1** and **Release Keystore SHA-1** fingerprints in Firebase Console.
3. Download `google-services.json` from Firebase Console and place it at:
   ```
   android/app/google-services.json
   ```
   *(See `android/app/google-services.json.example` for reference — never commit secrets if private.)*

### Step C — Build Debug APK (Testing on Android Phones)
```bash
cd android
./gradlew assembleDebug
```
Output APK:
`android/app/build/outputs/apk/debug/app-debug.apk`

### Step D — Build Signed Release APK (Production Rollout)
1. Generate a release keystore once (keep `.jks` file and passwords strictly offline/in CI secrets):
   ```bash
   keytool -genkey -v -keystore cbmce-release-key.jks -keyalg RSA -keysize 2048 -validity 10000 -alias cbmce-release
   ```
2. Set signing properties in `android/keystore.properties` (excluded from Git) or environment variables:
   ```properties
   RELEASE_STORE_FILE=/absolute/path/to/cbmce-release-key.jks
   RELEASE_STORE_PASSWORD=YOUR_STORE_PASSWORD
   RELEASE_KEY_ALIAS=cbmce-release
   RELEASE_KEY_PASSWORD=YOUR_KEY_PASSWORD
   ```
3. Build Signed Release APK:
   ```bash
   cd android
   ./gradlew assembleRelease
   ```
   Output APK:
   `android/app/build/outputs/apk/release/app-release.apk`

### Step E — Publish APK Update Banner to Mobile Users
1. Open the Web Admin Panel (`/admin`) -> **23. Mobile App & APK**.
2. Upload the signed `.apk` binary (or paste its hosted HTTPS download URL), set `Version Name` (e.g. `1.0.1`), `Version Code` (e.g. `101`), and release notes.
3. Save **Publish Mobile APK Release**. Installed Android apps automatically compare against `APP_VERSION_CODE` and prompt users to download/install the update.
