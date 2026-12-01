# LocalBuddy – Idswyft eKYC integration

## 1. Architecture

- The browser and LocalBuddyMobile never receive the Idswyft API key.
- The authenticated LocalBuddy backend creates the Idswyft verification session (`POST /api/users/me/kyc/initialize`) and returns only the hosted verification URL (`/user-verification?session=...`).
- `FE/src/pages/LocalSafetyEKYC.jsx` embeds that URL directly inside an `<iframe>` (`embed=true&theme=light`, with `allow="camera; microphone; fullscreen"` and no `redirect_url`) so the user completes eKYC without leaving LocalBuddy.
- When Idswyft completes (both desktop `UserVerificationPage` and mobile `MobileVerificationPage`), it notifies the parent page via `window.parent.postMessage({ type: 'VERIFICATION_COMPLETE', result }, '*')`.
- LocalBuddy FE verifies `event.origin === new URL(frameUrl).origin` and uses the message **only as a trigger** to call `GET /api/users/me/kyc/status` on its own backend (never trusting message payloads to mark a user `Verified`). A 15-second polling interval remains active while `Pending` as a safety net. Once status leaves `Pending`, the iframe closes and displays the backend-verified result.
- LocalBuddy stores the Idswyft verification ID, a generated UUID used as the provider user ID, sandbox/mode metadata, timestamps and normalized status. It does not persist the hosted session token, ID images, OCR payload, selfie, face embeddings or biometric results.
- `BuddyProfile.verified` remains a separate Admin approval flag. Successful eKYC does not automatically publish a Local profile.

### Embedding headers (`frame-ancestors`)

- `IdswyftCommunity/frontend/nginx.conf` removes `X-Frame-Options: SAMEORIGIN` and configures `Content-Security-Policy` with `frame-ancestors 'self' ${LOCALBUDDY_ORIGINS}`.
- `IdswyftCommunity/frontend/Dockerfile` copies `frontend/nginx.conf` to `/etc/nginx/templates/default.conf.template` and substitutes only `${LOCALBUDDY_ORIGINS}` at container startup (via `NGINX_ENVSUBST_FILTER="^LOCALBUDDY_ORIGINS$"`).
- Default for local development: `LOCALBUDDY_ORIGINS=http://localhost:5173`.
- For production or HTTPS tunnel testing, set `LOCALBUDDY_ORIGINS` (space-separated origins) in your Idswyft Docker environment, e.g. `LOCALBUDDY_ORIGINS="https://localbuddy.example.com"`.
- The root `IdswyftCommunity/nginx/nginx.conf` is not used by the Community Docker Compose stack and does not need modification.

## 2. Local development – Backend

Add these variables to `BE/.env` (do not commit this file):

```env
IDSWYFT_BASE_URL=http://localhost
IDSWYFT_FRONTEND_URL=http://localhost
IDSWYFT_API_KEY=YOUR_SANDBOX_API_KEY
IDSWYFT_SANDBOX=true
IDSWYFT_VERIFICATION_MODE=full
IDSWYFT_REQUIRE_TRAVELER_KYC=false
```

`IDSWYFT_BASE_URL` is the origin that exposes the Idswyft API reverse-proxy path `/api/v2/verify/...`; do not append `/api`.
`IDSWYFT_FRONTEND_URL` is the origin used to build the hosted `/user-verification` URL. For desktop localhost testing, it can remain `http://localhost`.

`IDSWYFT_REQUIRE_TRAVELER_KYC=false` preserves the existing Traveler browsing and booking flow. Local eKYC remains mandatory before a Local profile can be approved/listed and before bookings can be created with that Local. Set this variable to `true` only if product policy requires Travelers to verify before booking; the frontend gate can be enabled separately with `VITE_REQUIRE_TRAVELER_KYC=true`.

## 3. Local development – Website

1. Rebuild/start Idswyft Community Edition with Docker (`LOCALBUDDY_ORIGINS=http://localhost:5173` by default) and confirm it is reachable at your configured `IDSWYFT_FRONTEND_URL`.
2. Start LocalBuddy backend from `BE/` (`npm install`, then `npm run dev`).
3. Start LocalBuddy frontend from `FE/` (`npm install`, then `npm run dev`).
4. Open `http://localhost:5173`, sign in as a Local test account and open **An toàn và eKYC**.
5. Accept the consent and start verification. LocalBuddy backend creates the Idswyft session and the hosted Idswyft flow renders directly inside an embedded iframe on the page.
6. Complete the verification flow inside the iframe. On completion, Idswyft posts `VERIFICATION_COMPLETE` to the parent window; LocalBuddy refreshes `GET /api/users/me/kyc/status`, closes the iframe, and displays the normalized result.

## 4. Local development – LocalBuddyMobile (Expo WebView)

The supplied `LocalBuddyMobile` app is a WebView shell for the same LocalBuddy website. It shares the embedded iframe eKYC page and translations with the web version. In `LocalBuddyMobile/src/app/index.tsx`, the WebView enables inline media playback and media capture permission grants, and handles the `LOCALBUDDY_EKYC_CAMERA_PERMISSION` postMessage bridge (requesting native camera permission on Android and dispatching `localbuddy-native-camera-permission` back to the page). `LocalBuddyMobile/app.json` declares Android `CAMERA` and iOS `NSCameraUsageDescription` / `NSMicrophoneUsageDescription` / `NSPhotoLibraryUsageDescription`.

> **Important — Camera (`getUserMedia`) requires HTTPS on physical phones:**
> Mobile browsers and WebViews only allow `navigator.mediaDevices.getUserMedia()` in secure contexts (`https://` or `localhost`). Testing with `http://<LAPTOP_LAN_IP>:5173` or `http://<LAPTOP_LAN_IP>` will **not** enable the camera inside the eKYC iframe on a physical phone.
> To test camera capture on a real Android/iOS device during development:
> 1. Expose **both** LocalBuddy FE (`5173`) and Idswyft over HTTPS tunnels (e.g. `cloudflared tunnel --url ...` or `ngrok http ...`).
> 2. Set `EXPO_PUBLIC_WEB_URL` in `LocalBuddyMobile/.env` to the HTTPS LocalBuddy FE tunnel URL.
> 3. Set `IDSWYFT_FRONTEND_URL` in `BE/.env` to the HTTPS Idswyft tunnel URL (keep `IDSWYFT_BASE_URL` pointing to your local Idswyft origin for server-to-server calls).
> 4. Add the HTTPS LocalBuddy FE tunnel origin to `LOCALBUDDY_ORIGINS` on Idswyft (for CSP `frame-ancestors`) and to `CLIENT_URL` on LocalBuddy BE.

Set `LocalBuddyMobile/.env` using the appropriate URL:

- Android emulator on the same PC (non-camera UI checks): `EXPO_PUBLIC_WEB_URL=http://10.0.2.2:5173`
- Physical Android/iPhone with live camera eKYC: `EXPO_PUBLIC_WEB_URL=https://<your-fe-tunnel-domain>`
- Production app: `EXPO_PUBLIC_WEB_URL=https://<your-localbuddy-frontend-domain>`

Run `npx expo start -c` inside `LocalBuddyMobile/`. Native permission changes in `app.json` require rebuilding the native app (`npx expo prebuild` / EAS Build); Expo Go may not reflect app-specific native config.

## 5. Production

- Deploy Idswyft at a public HTTPS origin that the LocalBuddy backend and end-user devices can reach.
- Set `LOCALBUDDY_ORIGINS` on the Idswyft frontend container to your production LocalBuddy web origin(s) (e.g. `https://localbuddy.example.com`) so CSP `frame-ancestors` permits embedding.
- Set `IDSWYFT_BASE_URL` and `IDSWYFT_FRONTEND_URL` to that HTTPS Idswyft origin on the LocalBuddy backend host.
- Use a production API key and `IDSWYFT_SANDBOX=false`. The backend rejects sandbox configuration in production/Render.
- Set `VITE_API_URL` to the deployed LocalBuddy backend URL ending in `/api`; rebuild and redeploy the frontend after changing it.
- Set `CLIENT_URL` to the deployed frontend origin(s) on the LocalBuddy backend.
- Set `EXPO_PUBLIC_WEB_URL` to the deployed HTTPS LocalBuddy website before building the mobile app.
- Never put `IDSWYFT_API_KEY` in `FE/.env`, `LocalBuddyMobile/.env`, client-side code, screenshots or Git.

## 6. API routes added

- `POST /api/users/me/kyc/initialize` – authenticated Local/Traveler creates a hosted Idswyft session.
- `GET /api/users/me/kyc/status` – authenticated user retrieves their own normalized KYC state; pending sessions are refreshed from Idswyft at a bounded interval.

The legacy `PATCH /api/users/me/kyc-demo/complete` endpoint has been removed. A frontend-supplied list of steps can no longer mark a user Verified.

## 7. Status mapping

| Idswyft `final_result` | LocalBuddy `kycStatus` |
| --- | --- |
| `verified` | `Verified` |
| `failed` | `Rejected` |
| `manual_review` | `Manual Review` |
| no terminal result | `Pending` |

A Local must have a non-Sandbox provider verification in production and a separate Admin-approved Buddy profile before being listed. Sandbox results can be used to test local flows only; they are never accepted as proof of real identity in production.

## 8. Legacy demo migration

The old demo page could mark users Verified without a provider result. A guarded one-time script is provided at `BE/scripts/resetLegacyDemoKyc.js`.

Before running it:

1. Back up MongoDB.
2. Confirm the target database and review the script.
3. Set `CONFIRM_RESET_LEGACY_DEMO_KYC=true` only in the current terminal.
4. Run `npm run migrate:legacy-demo-kyc` from `BE/`.
5. Remove the confirmation variable afterwards.

The script resets legacy `Verified` users that do not have a non-Sandbox Idswyft verified record and sets their Local Buddy profile approval flag to false. Do not run it against production without an approved migration plan.

## 9. Security and limitations

- API keys remain server-side. The session token is short-lived and only used in the hosted verification URL; LocalBuddy does not store it.
- LocalBuddy stores status/metadata only; it does not retain raw identity documents or biometric payloads.
- Do not treat Sandbox success as real-world identity verification.
- Before public launch, validate Idswyft's Vietnamese national ID OCR and liveness/face-match accuracy, user consent and privacy notices, retention/deletion procedures, and applicable legal requirements.
- The Idswyft hosted flow does not by itself imply NFC chip reading or legally binding electronic signature.
- The mobile app is a WebView wrapper; the KYC experience is the shared responsive website running inside that WebView. Camera behavior must be tested on actual Android/iOS devices, not only in desktop browser or emulator.
