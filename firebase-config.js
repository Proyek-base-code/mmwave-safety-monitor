// Konfigurasi Firebase Web App Anda.
// Ganti nilai placeholder di bawah setelah proyek Firebase dibuat.
// Selama apiKey masih "YOUR_API_KEY", aplikasi otomatis menawarkan Mode Demo
// agar Tahap 1 (3 ESP32 paralel) & Tahap 2 (1 ESP32 Master) tetap bisa diuji di GitHub Pages.

export const firebaseConfig = {
  apiKey: "YOUR_API_KEY",
  authDomain: "YOUR_PROJECT_ID.firebaseapp.com",
  databaseURL: "https://YOUR_PROJECT_ID-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "YOUR_PROJECT_ID",
  storageBucket: "YOUR_PROJECT_ID.firebasestorage.app",
  messagingSenderId: "YOUR_MESSAGING_SENDER_ID",
  appId: "YOUR_APP_ID"
};

export const appSettings = {
  rtdbRootPath: "devices",
  staleTimeoutMs: 5000,
  firebaseSdkVersion: "13.4.0",
  defaultDangerLimitM: 2.25,
  defaultWarningLimitM: 3.75,

  // Tahap 1: 3 ESP32 paralel (masing-masing menjalankan 1 metode)
  // Path RTDB: devices/<id>/latest
  stage1Nodes: [
    { id: "esp32-mmwave-01", label: "ESP32 #1 · Metode A", defaultMethod: "A", owner: "Lanazla" },
    { id: "esp32-mmwave-02", label: "ESP32 #2 · Metode B", defaultMethod: "B", owner: "Anderson" },
    { id: "esp32-mmwave-03", label: "ESP32 #3 · Metode C", defaultMethod: "C", owner: "Suhesti" }
  ],

  // Tahap 2: 1 ESP32 Master (metode A/B/C diganti pada firmware untuk uji henti robot & konveyor)
  stage2MasterId: "esp32-mmwave-01"
};

export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig.apiKey &&
    firebaseConfig.apiKey !== "YOUR_API_KEY" &&
    firebaseConfig.databaseURL &&
    !firebaseConfig.databaseURL.includes("YOUR_PROJECT_ID") &&
    firebaseConfig.projectId &&
    firebaseConfig.projectId !== "YOUR_PROJECT_ID"
  );
}
