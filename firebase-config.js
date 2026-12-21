// Konfigurasi Firebase Web App Anda.
// Ganti nilai placeholder di bawah setelah proyek Firebase dibuat.
// Selama apiKey masih "YOUR_API_KEY", aplikasi otomatis menawarkan Mode Demo
// agar Tahap 1 (3 ESP32 paralel) & Tahap 2 (1 ESP32 Master) tetap bisa diuji di GitHub Pages.

export const firebaseConfig = {
  apiKey: "AIzaSyDLm8hE8fu7DUnw6rRrL9vEDk70hR1zkDA",
  authDomain: "mmwave-223-461f3.firebaseapp.com",
  databaseURL: "https://mmwave-223-461f3-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "mmwave-223-461f3",
  storageBucket: "mmwave-223-461f3.firebasestorage.app",
  messagingSenderId: "755493702813",
  appId: "1:755493702813:web:c5fb873d24464211001874"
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
