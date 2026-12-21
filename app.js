import { firebaseConfig, appSettings, isFirebaseConfigured } from "./firebase-config.js";

(() => {
  const MAX_RADAR_RANGE = 6.0;
  const FOV_DEG = 60;
  const GATE_COUNT = 9;
  const GATE_STEP = 0.75;
  const HISTORY_LEN = 80; // 8 detik @ 10 Hz
  const MAX_LOGS = 180;
  const DANGER_HOLD_SEC = 5.0; // Bab 3.1.2: tahan keputusan Bahaya selama 5 detik
  const DEMO_SESSION_KEY = "mmwave_ta_demo_session";
  const THEME_STORAGE_KEY = "mmwave_ta_theme";
  const S1_NODES_KEY = "mmwave_ta_s1_nodes";
  const S2_MASTER_KEY = "mmwave_ta_s2_master";

  const METHOD_LABELS = {
    A: "Metode A: Ambang Terfilter",
    B: "Metode B: Kalman Filter",
    C: "Metode C: Fuzzy Sugeno"
  };

  function loadSavedStage1Ids() {
    try {
      const raw = JSON.parse(localStorage.getItem(S1_NODES_KEY) || "null");
      if (Array.isArray(raw) && raw.length === 3 && raw.every((x) => typeof x === "string" && x.trim())) {
        return raw.map((x) => x.trim());
      }
    } catch {}
    return appSettings.stage1Nodes.map((n) => n.id);
  }

  function loadSavedMasterId() {
    const saved = localStorage.getItem(S2_MASTER_KEY);
    return saved && saved.trim() ? saved.trim() : appSettings.stage2MasterId;
  }

  function createNodeState(id, defaultMethod, owner) {
    return {
      id,
      defaultMethod,
      owner,
      connStatus: "demo", // "demo" | "waiting" | "live" | "stale" | "error"
      lastArrivalMs: 0,
      frameCount: 0,
      target: { x: 0.25, y: 5.0, vx: -0.05, vy: -1.0, present: true, trail: [] },
      gatesMoving: new Array(GATE_COUNT).fill(0),
      gatesStat: new Array(GATE_COUNT).fill(0),
      algoA: { window: [], committedZone: "AMAN", candidateZone: "AMAN", candidateCount: 0 },
      algoB: { initialized: false, d: 5.0, v: 0, p00: 0.5, p01: 0, p10: 0, p11: 0.5 },
      dangerHoldRemaining: 0,
      dangerCrossedAtMs: null,
      lastLoggedZone: null,
      lastLogTimeMs: 0,
      historyDist: new Array(HISTORY_LEN).fill(null),
      historyRawDist: new Array(HISTORY_LEN).fill(null),
      historyEnergy: new Array(HISTORY_LEN).fill(0),
      historyRisk: new Array(HISTORY_LEN).fill(0),
      telemetry: {
        method: defaultMethod,
        zone: "AMAN",
        distanceRawM: 5.0,
        distanceFilteredM: 5.0,
        angleDeg: 0,
        velocityMps: 0,
        energy: 0,
        movingEnergy: 0,
        stationaryEnergy: 0,
        targetState: 0,
        tauS: null,
        fuzzyRisk: 15,
        relayClosed: true,
        robotRunning: true,
        conveyorRunning: true,
        ledState: "AMAN",
        buzzerOn: false,
        uartOk: true,
        holdRemainingS: 0,
        dangerLimitM: appSettings.defaultDangerLimitM,
        warningLimitM: appSettings.defaultWarningLimitM,
        dtIotMs: null,
        execTimeUs: null,
        stopTimeMs: null
      }
    };
  }

  function createEmptyBenchmarks() {
    return {
      A: { stops: 0, lastStopMs: null, stopSumMs: 0, execSumUs: 0, execCount: 0, latSumMs: 0, latCount: 0 },
      B: { stops: 0, lastStopMs: null, stopSumMs: 0, execSumUs: 0, execCount: 0, latSumMs: 0, latCount: 0 },
      C: { stops: 0, lastStopMs: null, stopSumMs: 0, execSumUs: 0, execCount: 0, latSumMs: 0, latCount: 0 }
    };
  }

  const savedS1Ids = loadSavedStage1Ids();
  const state = {
    sourceMode: "demo", // "demo" | "firebase"
    firebaseReady: isFirebaseConfigured(),
    firebaseUser: null,
    activeStage: "stage1", // "stage1" | "stage2"
    s2ChartMode: "distance", // "distance" | "risk" | "gates"
    s1Scenario: "s1_normal",
    s2Scenario: "s1_normal",
    s2DemoMethod: "B",
    paused: false,
    soundEnabled: false,
    simTime: 0,
    sweepAngle: -FOV_DEG,
    draggingTarget: null, // "stage1" | "stage2" | null
    lastDomUpdate: 0,
    lastS1AlgoTime: 0,
    lastS2AlgoTime: 0,
    demoPhysicalTarget: { x: 0.25, y: 5.0, vx: -0.05, vy: -1.0, present: true, dangerEnterTime: null },
    stage1Nodes: appSettings.stage1Nodes.map((cfg, i) =>
      createNodeState(savedS1Ids[i] || cfg.id, cfg.defaultMethod, cfg.owner)
    ),
    masterNode: createNodeState(loadSavedMasterId(), "B", "Master"),
    benchmarks: createEmptyBenchmarks(),
    logs: [],
    stats: {
      warnCount: 0,
      dangerCount: 0,
      latencySumMs: 0,
      latencyCount: 0
    }
  };

  let fbAuth = null;
  let fbDb = null;
  let fbModules = null;
  let rtdbUnsubscribers = [];
  let audioCtx = null;

  // DOM References
  const loginView = document.getElementById("loginView");
  const dashboardView = document.getElementById("dashboardView");
  const loginThemeBtn = document.getElementById("loginThemeBtn");
  const themeToggleBtn = document.getElementById("themeToggleBtn");
  const firebaseConfigNotice = document.getElementById("firebaseConfigNotice");
  const authErrorBox = document.getElementById("authErrorBox");
  const loginForm = document.getElementById("loginForm");
  const emailInput = document.getElementById("emailInput");
  const passwordInput = document.getElementById("passwordInput");
  const loginSubmitBtn = document.getElementById("loginSubmitBtn");
  const resetPwdBtn = document.getElementById("resetPwdBtn");
  const demoModeBtn = document.getElementById("demoModeBtn");

  const sourceBadge = document.getElementById("sourceBadge");
  const sourceText = document.getElementById("sourceText");
  const stageButtons = Array.from(document.querySelectorAll("#stageTabs [data-stage]"));
  const soundToggleBtn = document.getElementById("soundToggleBtn");
  const userBadge = document.getElementById("userBadge");
  const logoutBtn = document.getElementById("logoutBtn");

  // Stage 1 DOM
  const stage1View = document.getElementById("stage1View");
  const stage1NodesForm = document.getElementById("stage1NodesForm");
  const nodeIdInputs = [0, 1, 2].map((i) => document.getElementById(`nodeIdInput${i}`));
  const stage1DemoControls = document.getElementById("stage1DemoControls");
  const s1ScenarioSelect = document.getElementById("s1ScenarioSelect");
  const s1PauseBtn = document.getElementById("s1PauseBtn");
  const stage1LiveMeta = document.getElementById("stage1LiveMeta");
  const stage1CompareCanvas = document.getElementById("stage1CompareCanvas");
  const stage1CompareCtx = stage1CompareCanvas.getContext("2d");

  const s1CardEls = [0, 1, 2].map((i) => ({
    card: document.getElementById(`nodeCard${i}`),
    title: document.getElementById(`nodeTitle${i}`),
    connBadge: document.getElementById(`nodeConnBadge${i}`),
    zoneBadge: document.getElementById(`nodeZoneBadge${i}`),
    radarCanvas: document.getElementById(`nodeRadar${i}`),
    dist: document.getElementById(`nodeDist${i}`),
    raw: document.getElementById(`nodeRaw${i}`),
    vel: document.getElementById(`nodeVel${i}`),
    energy: document.getElementById(`nodeEnergy${i}`),
    extra: document.getElementById(`nodeExtra${i}`),
    relay: document.getElementById(`nodeRelay${i}`),
    hold: document.getElementById(`nodeHold${i}`),
    footer: document.getElementById(`nodeFooter${i}`)
  }));

  // Stage 2 DOM
  const stage2View = document.getElementById("stage2View");
  const masterDeviceForm = document.getElementById("masterDeviceForm");
  const masterIdInput = document.getElementById("masterIdInput");
  const masterZoneBadge = document.getElementById("masterZoneBadge");
  const masterZoneText = document.getElementById("masterZoneText");
  const masterMethodText = document.getElementById("masterMethodText");
  const stage2DemoControls = document.getElementById("stage2DemoControls");
  const s2MethodSelect = document.getElementById("s2MethodSelect");
  const s2ScenarioSelect = document.getElementById("s2ScenarioSelect");
  const s2PauseBtn = document.getElementById("s2PauseBtn");
  const stage2LiveMeta = document.getElementById("stage2LiveMeta");

  const alertBanner = document.getElementById("alertBanner");
  const alertBannerText = document.getElementById("alertBannerText");
  const alertBannerMeta = document.getElementById("alertBannerMeta");

  const robotStateVal = document.getElementById("robotStateVal");
  const robotStateSub = document.getElementById("robotStateSub");
  const conveyorStateVal = document.getElementById("conveyorStateVal");
  const conveyorStateSub = document.getElementById("conveyorStateSub");
  const relayStateVal = document.getElementById("relayStateVal");
  const relayStateSub = document.getElementById("relayStateSub");
  const nodeIoVal = document.getElementById("nodeIoVal");
  const nodeIoSub = document.getElementById("nodeIoSub");
  const iotPerfVal = document.getElementById("iotPerfVal");
  const iotPerfSub = document.getElementById("iotPerfSub");

  const s2ChartButtons = Array.from(document.querySelectorAll("#s2ChartTabs [data-mode]"));
  const masterRadarCanvas = document.getElementById("masterRadarCanvas");
  const masterSignalCanvas = document.getElementById("masterSignalCanvas");
  const masterSignalCtx = masterSignalCanvas.getContext("2d");
  const masterRadarHint = document.getElementById("masterRadarHint");
  const masterPolarReadout = document.getElementById("masterPolarReadout");
  const zoneLimitsTag = document.getElementById("zoneLimitsTag");

  const kpiDistVal = document.getElementById("kpiDistVal");
  const kpiDistRaw = document.getElementById("kpiDistRaw");
  const kpiVelVal = document.getElementById("kpiVelVal");
  const kpiEnergyVal = document.getElementById("kpiEnergyVal");
  const kpiEnergySub = document.getElementById("kpiEnergySub");
  const kpiTauVal = document.getElementById("kpiTauVal");
  const kpiRiskVal = document.getElementById("kpiRiskVal");

  const s2ChartTitle = document.getElementById("s2ChartTitle");
  const s2ChartLegend = document.getElementById("s2ChartLegend");
  const masterPacketStrip = document.getElementById("masterPacketStrip");
  const benchmarkTableBody = document.getElementById("benchmarkTableBody");
  const resetBenchmarkBtn = document.getElementById("resetBenchmarkBtn");

  // Shared Bottom DOM
  const statTotalLogs = document.getElementById("statTotalLogs");
  const statWarnCount = document.getElementById("statWarnCount");
  const statDangerCount = document.getElementById("statDangerCount");
  const statAvgLatency = document.getElementById("statAvgLatency");
  const eventTableBody = document.getElementById("eventTableBody");
  const exportCsvBtn = document.getElementById("exportCsvBtn");
  const clearLogBtn = document.getElementById("clearLogBtn");
  const rtdbPathsSummary = document.getElementById("rtdbPathsSummary");
  const schemaCode = document.getElementById("schemaCode");
  const copySchemaBtn = document.getElementById("copySchemaBtn");

  // =========================================================================
  // THEME & AUDIO
  // =========================================================================

  function applyTheme(theme) {
    const valid = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = valid;
    localStorage.setItem(THEME_STORAGE_KEY, valid);
    const label = valid === "dark" ? "Tema: Gelap" : "Tema: Terang";
    loginThemeBtn.textContent = label;
    themeToggleBtn.textContent = label;
    if (!dashboardView.classList.contains("hidden")) {
      renderActiveStageCanvases();
    }
  }

  function toggleTheme() {
    applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
  }

  function getThemeColors() {
    const cs = getComputedStyle(document.documentElement);
    const read = (token, fallback) => cs.getPropertyValue(token).trim() || fallback;
    return {
      fg: read("--text", "#f1f5f9"),
      muted: read("--text-muted", "#94a3b8"),
      card: read("--card", "#141c2b"),
      border: read("--border", "#27344a"),
      primary: read("--primary", "#3b82f6"),
      success: read("--success", "#22c55e"),
      warning: read("--warning", "#f59e0b"),
      danger: read("--danger", "#ef4444"),
      chart1: read("--chart-1", "#38bdf8"),
      chart2: read("--chart-2", "#2dd4bf"),
      chart3: read("--chart-3", "#a78bfa"),
      chart4: read("--chart-4", "#fb7185")
    };
  }

  function playAlertTone(zone) {
    if (!state.soundEnabled || !audioCtx) return;
    if (zone !== "PERINGATAN" && zone !== "BAHAYA" && zone !== "GANGGUAN") return;
    try {
      const now = audioCtx.currentTime;
      const playBeep = (offset, freq, dur) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + offset);
        gain.gain.setValueAtTime(0.07, now + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, now + offset + dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + offset);
        osc.stop(now + offset + dur);
      };
      if (zone === "PERINGATAN") playBeep(0, 740, 0.14);
      else {
        playBeep(0, 960, 0.14);
        playBeep(0.18, 960, 0.22);
      }
    } catch {}
  }

  // =========================================================================
  // AUTH & STAGE ROUTING
  // =========================================================================

  function showAuthMessage(message, kind = "error") {
    if (!message) {
      authErrorBox.classList.add("hidden");
      authErrorBox.textContent = "";
      return;
    }
    authErrorBox.className = `notice-box ${kind}`;
    authErrorBox.textContent = message;
    authErrorBox.classList.remove("hidden");
  }

  function mapFirebaseAuthError(err) {
    const code = err?.code || "";
    switch (code) {
      case "auth/invalid-credential":
      case "auth/wrong-password":
      case "auth/user-not-found":
        return "Email atau password salah, atau akun belum terdaftar di Firebase Auth.";
      case "auth/invalid-email":
        return "Format email tidak valid.";
      case "auth/too-many-requests":
        return "Terlalu banyak percobaan login. Tunggu sebentar lalu coba lagi.";
      case "auth/network-request-failed":
        return "Gagal terhubung ke Firebase. Periksa koneksi internet Anda.";
      default:
        return err?.message || "Gagal autentikasi Firebase.";
    }
  }

  function resetNodeRuntime(node) {
    node.lastArrivalMs = 0;
    node.frameCount = 0;
    node.target.trail = [];
    node.gatesMoving.fill(0);
    node.gatesStat.fill(0);
    node.algoA = { window: [], committedZone: "AMAN", candidateZone: "AMAN", candidateCount: 0 };
    node.algoB = { initialized: false, d: 5.0, v: 0, p00: 0.5, p01: 0, p10: 0, p11: 0.5 };
    node.dangerHoldRemaining = 0;
    node.dangerCrossedAtMs = null;
    node.lastLoggedZone = null;
    node.lastLogTimeMs = 0;
    node.historyDist.fill(null);
    node.historyRawDist.fill(null);
    node.historyEnergy.fill(0);
    node.historyRisk.fill(0);
  }

  function enterDashboard(mode, userLabel) {
    state.sourceMode = mode;
    loginView.classList.add("hidden");
    dashboardView.classList.remove("hidden");
    userBadge.textContent = userLabel;

    const isDemo = mode === "demo";
    stage1DemoControls.classList.toggle("hidden", !isDemo);
    stage1LiveMeta.classList.toggle("hidden", isDemo);
    stage2DemoControls.classList.toggle("hidden", !isDemo);
    stage2LiveMeta.classList.toggle("hidden", isDemo);

    s1CardEls.forEach((el) => el.radarCanvas.classList.toggle("interactive", isDemo));
    masterRadarCanvas.classList.toggle("interactive", isDemo);
    masterRadarHint.textContent = isDemo ? "Klik/seret target (Mode Demo)" : "Read-only dari Firebase RTDB";

    nodeIdInputs.forEach((inp, i) => {
      inp.value = state.stage1Nodes[i].id;
    });
    masterIdInput.value = state.masterNode.id;

    if (isDemo) {
      sessionStorage.setItem(DEMO_SESSION_KEY, "1");
      detachAllSubscriptions();
      state.stage1Nodes.forEach((n) => {
        resetNodeRuntime(n);
        n.connStatus = "demo";
      });
      resetNodeRuntime(state.masterNode);
      state.masterNode.connStatus = "demo";
      resetDemoTarget(state.activeStage === "stage1" ? state.s1Scenario : state.s2Scenario);
      if (state.activeStage === "stage1") {
        state.stage1Nodes.forEach((n, idx) =>
          evaluateNodeDemoCycle(n, n.defaultMethod, 0.1, idx * 1.37, "Tahap 1", false)
        );
      } else {
        evaluateNodeDemoCycle(state.masterNode, state.s2DemoMethod, 0.1, 0.4, "Tahap 2", true);
      }
    } else {
      sessionStorage.removeItem(DEMO_SESSION_KEY);
      state.stage1Nodes.forEach((n) => {
        resetNodeRuntime(n);
        n.target.present = false;
        n.connStatus = "waiting";
      });
      resetNodeRuntime(state.masterNode);
      state.masterNode.target.present = false;
      state.masterNode.connStatus = "waiting";
      subscribeActiveStage();
    }

    applyStageVisibility();
    updateS2Legend();
    updatePathsAndSchema();
    renderBenchmarkTable();
    updateAllReadouts();
    renderActiveStageCanvases();
  }

  function showLoginScreen() {
    detachAllSubscriptions();
    sessionStorage.removeItem(DEMO_SESSION_KEY);
    state.firebaseUser = null;
    dashboardView.classList.add("hidden");
    loginView.classList.remove("hidden");
  }

  function applyStageVisibility() {
    const isS1 = state.activeStage === "stage1";
    stage1View.classList.toggle("hidden", !isS1);
    stage2View.classList.toggle("hidden", isS1);
    stageButtons.forEach((btn) => {
      btn.dataset.active = String(btn.dataset.stage === state.activeStage);
    });
  }

  async function initFirebaseIfConfigured() {
    if (!state.firebaseReady) {
      firebaseConfigNotice.classList.remove("hidden");
      loginSubmitBtn.disabled = true;
      resetPwdBtn.disabled = true;
      return;
    }

    firebaseConfigNotice.classList.add("hidden");
    const base = `https://www.gstatic.com/firebasejs/${appSettings.firebaseSdkVersion}`;

    try {
      const [appMod, authMod, dbMod] = await Promise.all([
        import(`${base}/firebase-app.js`),
        import(`${base}/firebase-auth.js`),
        import(`${base}/firebase-database.js`)
      ]);

      fbModules = { appMod, authMod, dbMod };
      const fbApp = appMod.initializeApp(firebaseConfig);
      fbAuth = authMod.getAuth(fbApp);
      fbDb = dbMod.getDatabase(fbApp);

      authMod.onAuthStateChanged(fbAuth, (user) => {
        state.firebaseUser = user;
        if (user) {
          showAuthMessage("");
          enterDashboard("firebase", user.email || user.uid);
        } else if (sessionStorage.getItem(DEMO_SESSION_KEY) === "1") {
          enterDashboard("demo", "demo@lokal");
        } else {
          showLoginScreen();
        }
      });
    } catch (err) {
      showAuthMessage(`Gagal memuat Firebase SDK: ${err.message}`, "error");
    }
  }

  // =========================================================================
  // FIREBASE RTDB MULTI-NODE & MASTER SUBSCRIPTIONS (READ-ONLY)
  // =========================================================================

  function detachAllSubscriptions() {
    while (rtdbUnsubscribers.length > 0) {
      const unsub = rtdbUnsubscribers.pop();
      if (typeof unsub === "function") unsub();
    }
  }

  function subscribeNodeToPath(node, stageLabel, isMaster) {
    if (!fbDb || !fbModules) return;
    const { ref, onValue } = fbModules.dbMod;
    const path = `${appSettings.rtdbRootPath}/${node.id}/latest`;
    const nodeRef = ref(fbDb, path);

    node.connStatus = "waiting";
    node.lastArrivalMs = 0;

    const unsub = onValue(
      nodeRef,
      (snapshot) => {
        if (!snapshot.exists()) {
          node.connStatus = "waiting";
          node.target.present = false;
          updateStageMetaText();
          updateAllReadouts();
          return;
        }
        ingestSnapshotIntoNode(node, snapshot.val(), stageLabel, isMaster);
      },
      (err) => {
        node.connStatus = "error";
        if (isMaster) {
          stage2LiveMeta.textContent = `Error RTDB (${err.code || "err"}): ${err.message}`;
        } else {
          stage1LiveMeta.textContent = `Error node ${node.id}: ${err.code || err.message}`;
        }
        updateAllReadouts();
      }
    );

    rtdbUnsubscribers.push(unsub);
  }

  function subscribeActiveStage() {
    detachAllSubscriptions();
    if (state.sourceMode !== "firebase" || !fbDb || !fbModules) return;

    if (state.activeStage === "stage1") {
      state.stage1Nodes.forEach((node) => subscribeNodeToPath(node, "Tahap 1", false));
    } else {
      subscribeNodeToPath(state.masterNode, "Tahap 2", true);
    }
    updateStageMetaText();
    updateSourceBadge();
  }

  function updateStageMetaText() {
    if (state.sourceMode !== "firebase") return;
    if (state.activeStage === "stage1") {
      const liveCount = state.stage1Nodes.filter((n) => n.connStatus === "live").length;
      stage1LiveMeta.textContent = `${liveCount}/3 node aktif dari Firebase RTDB (${state.stage1Nodes.map((n) => n.id).join(", ")})`;
    } else {
      const m = state.masterNode;
      if (m.connStatus === "live" && m.lastArrivalMs > 0) {
        const ageSec = ((Date.now() - m.lastArrivalMs) / 1000).toFixed(1);
        stage2LiveMeta.textContent = `Master: ${appSettings.rtdbRootPath}/${m.id}/latest · Update ${ageSec} dtk lalu`;
      } else if (m.connStatus === "waiting") {
        stage2LiveMeta.textContent = `Terhubung ke ${appSettings.rtdbRootPath}/${m.id}/latest — menunggu data ESP32 Master...`;
      }
    }
  }

  function normalizeZoneName(raw) {
    if (raw.uart_ok === false) return "GANGGUAN";
    if (typeof raw.zone === "string") {
      const z = raw.zone.trim().toUpperCase();
      if (z === "AMAN" || z === "PERINGATAN" || z === "BAHAYA" || z === "GANGGUAN") return z;
    }
    if (raw.zone_code === 2) return "BAHAYA";
    if (raw.zone_code === 1) return "PERINGATAN";
    if (raw.zone_code === 3) return "GANGGUAN";
    return "AMAN";
  }

  function ingestSnapshotIntoNode(node, raw, stageLabel, isMaster) {
    if (!raw || typeof raw !== "object") return;
    const nowMs = Date.now();
    const prevZone = node.telemetry.zone;

    node.lastArrivalMs = nowMs;
    node.connStatus = "live";
    node.frameCount = (node.frameCount + 1) % 10000;

    const method = ["A", "B", "C"].includes(String(raw.method).toUpperCase())
      ? String(raw.method).toUpperCase()
      : node.defaultMethod;
    const zone = normalizeZoneName(raw);

    const distRaw =
      raw.distance_raw_m !== undefined
        ? Number(raw.distance_raw_m) || 0
        : raw.distance_cm !== undefined
          ? (Number(raw.distance_cm) || 0) / 100
          : Number(raw.distance_m) || 0;
    const distFilt =
      raw.distance_filtered_m !== undefined ? Number(raw.distance_filtered_m) || distRaw : distRaw;

    const angleDeg = Number(raw.angle_deg) || 0;
    const vel = Number(raw.velocity_mps) || 0;
    const movingE = clamp(Number(raw.moving_energy ?? raw.energy) || 0, 0, 100);
    const statE = clamp(Number(raw.stationary_energy ?? raw.energy) || 0, 0, 100);
    const energy = clamp(Number(raw.energy ?? Math.max(movingE, statE)), 0, 100);

    const uartOk = raw.uart_ok !== false;
    const relayClosed =
      raw.relay_closed !== undefined ? Boolean(raw.relay_closed) : zone !== "BAHAYA" && zone !== "GANGGUAN" && uartOk;
    const robotRunning = raw.robot_running !== undefined ? Boolean(raw.robot_running) : relayClosed;
    const conveyorRunning = raw.conveyor_running !== undefined ? Boolean(raw.conveyor_running) : relayClosed;
    const holdRemainingS = Math.max(0, Number(raw.hold_remaining_s) || 0);

    const dangerLimitM = Number(raw.danger_limit_m) || appSettings.defaultDangerLimitM;
    const warningLimitM = Number(raw.warning_limit_m) || appSettings.defaultWarningLimitM;

    const tauS =
      raw.tau_s !== undefined && raw.tau_s !== null && Number.isFinite(Number(raw.tau_s))
        ? Math.max(0, Number(raw.tau_s))
        : null;
    const fuzzyRisk =
      raw.fuzzy_risk !== undefined && raw.fuzzy_risk !== null
        ? clamp(Number(raw.fuzzy_risk) || 0, 0, 100)
        : evaluateFuzzySugeno(distFilt || 6, Math.max(0, vel), energy).risk;

    let dtIotMs = null;
    if (raw.t_keputusan_ms !== undefined && Number(raw.t_keputusan_ms) > 1e12) {
      const diff = nowMs - Number(raw.t_keputusan_ms);
      if (diff >= 0 && diff < 60000) dtIotMs = Math.round(diff);
    }

    const execTimeUs = raw.exec_time_us !== undefined ? Number(raw.exec_time_us) : null;

    // Lacak estimasi waktu henti untuk Tahap 2 Master
    const targetPresent =
      uartOk && Number(raw.target_state ?? 1) > 0 && distFilt > 0.05 && distFilt <= MAX_RADAR_RANGE;

    if (targetPresent && distFilt <= dangerLimitM && node.dangerCrossedAtMs === null) {
      node.dangerCrossedAtMs = nowMs;
    } else if (!targetPresent || distFilt > dangerLimitM) {
      if (relayClosed) node.dangerCrossedAtMs = null;
    }

    let stopTimeMs =
      raw.response_time_ms !== undefined && raw.response_time_ms !== null
        ? Number(raw.response_time_ms)
        : raw.stop_time_ms !== undefined && raw.stop_time_ms !== null
          ? Number(raw.stop_time_ms)
          : node.telemetry.stopTimeMs;

    if (isMaster && zone === "BAHAYA" && prevZone !== "BAHAYA") {
      if (raw.response_time_ms === undefined && raw.stop_time_ms === undefined) {
        stopTimeMs = node.dangerCrossedAtMs ? Math.max(1, nowMs - node.dangerCrossedAtMs) : execTimeUs ? Math.round(execTimeUs / 1000 + 12) : 18;
      }
      recordMasterBenchmark(method, stopTimeMs, execTimeUs, dtIotMs);
    }

    if (targetPresent) {
      const rad = (angleDeg * Math.PI) / 180;
      const xm = distFilt * Math.sin(rad);
      const ym = distFilt * Math.cos(rad);
      node.target.x = xm;
      node.target.y = ym;
      node.target.vx = -vel * Math.sin(rad);
      node.target.vy = -vel * Math.cos(rad);
      node.target.present = true;
      node.target.trail.push({ x: xm, y: ym });
      if (node.target.trail.length > 14) node.target.trail.shift();
    } else {
      node.target.present = false;
    }

    if (Array.isArray(raw.gates_moving) && raw.gates_moving.length > 0) {
      for (let g = 0; g < GATE_COUNT; g++) {
        node.gatesMoving[g] = clamp(Number(raw.gates_moving[g]) || 0, 0, 100);
        node.gatesStat[g] = clamp(
          Array.isArray(raw.gates_stationary) ? Number(raw.gates_stationary[g]) || 0 : statE * 0.5,
          0,
          100
        );
      }
    } else {
      for (let g = 0; g < GATE_COUNT; g++) {
        const spread = targetPresent ? Math.exp(-Math.pow(distFilt - g * GATE_STEP, 2) / (2 * 0.42 * 0.42)) : 0;
        node.gatesMoving[g] = clamp(movingE * spread, 0, 100);
        node.gatesStat[g] = clamp(statE * spread, 0, 100);
      }
    }

    node.telemetry = {
      method,
      zone,
      distanceRawM: distRaw,
      distanceFilteredM: distFilt,
      angleDeg,
      velocityMps: vel,
      energy: Math.round(energy),
      movingEnergy: Math.round(movingE),
      stationaryEnergy: Math.round(statE),
      targetState: Number(raw.target_state ?? (targetPresent ? 3 : 0)),
      tauS,
      fuzzyRisk,
      relayClosed,
      robotRunning,
      conveyorRunning,
      ledState: raw.led_state || zone,
      buzzerOn: raw.buzzer_on !== undefined ? Boolean(raw.buzzer_on) : zone === "PERINGATAN" || zone === "BAHAYA",
      uartOk,
      holdRemainingS,
      dangerLimitM,
      warningLimitM,
      dtIotMs,
      execTimeUs,
      stopTimeMs
    };

    pushNodeHistories(node);
    maybeLogNodeEvent(node, stageLabel, true);
    updateSourceBadge();
    updateStageMetaText();
    updateAllReadouts();
  }

  // =========================================================================
  // 3 METODE PROPOSAL TA (SIMULASI MODE DEMO)
  // =========================================================================

  function trapDown(x, a, b) {
    if (x <= a) return 1;
    if (x >= b) return 0;
    return (b - x) / (b - a);
  }
  function trapUp(x, a, b) {
    if (x <= a) return 0;
    if (x >= b) return 1;
    return (x - a) / (b - a);
  }
  function tri(x, a, b, c) {
    if (x <= a || x >= c) return 0;
    if (x === b) return 1;
    if (x < b) return (x - a) / (b - a);
    return (c - x) / (c - b);
  }

  function evaluateFuzzySugeno(distM, approachVel, energy) {
    const muDekat = trapDown(distM, 1.5, 3.0);
    const muSedang = tri(distM, 1.5, 2.25, 3.75);
    const muJauh = trapUp(distM, 2.25, 3.75);
    const vPos = Math.max(0, approachVel);
    const muVRendah = trapDown(vPos, 0.2, 0.8);
    const muVTinggi = trapUp(vPos, 0.2, 0.8);
    const muERendah = trapDown(energy, 20, 50);
    const muETinggi = trapUp(energy, 20, 50);

    const rules = [
      { a: muJauh, z: 15 },
      { a: Math.min(muSedang, muVRendah, muERendah), z: 35 },
      { a: Math.min(muSedang, muVRendah, muETinggi), z: 55 },
      { a: Math.min(muSedang, muVTinggi), z: 70 },
      { a: Math.min(muDekat, muVRendah, muERendah), z: 60 },
      { a: Math.min(muDekat, muVRendah, muETinggi), z: 85 },
      { a: Math.min(muDekat, muVTinggi), z: 100 }
    ];

    let num = 0;
    let den = 0;
    for (const r of rules) {
      num += r.a * r.z;
      den += r.a;
    }
    const yStar = den > 0 ? num / den : 15;

    let zone = "AMAN";
    if (yStar > 75) zone = "BAHAYA";
    else if (yStar >= 40) zone = "PERINGATAN";
    return { risk: yStar, zone };
  }

  function stepNodeMethodA(node, rawDist, hasTarget) {
    const dEval = hasTarget ? rawDist : 6.0;
    node.algoA.window.push(dEval);
    if (node.algoA.window.length > 5) node.algoA.window.shift();
    const avg = node.algoA.window.reduce((s, v) => s + v, 0) / node.algoA.window.length;

    let instantZone = "AMAN";
    if (hasTarget) {
      if (avg <= appSettings.defaultDangerLimitM) instantZone = "BAHAYA";
      else if (avg <= appSettings.defaultWarningLimitM) instantZone = "PERINGATAN";
    }

    if (instantZone === node.algoA.candidateZone) node.algoA.candidateCount += 1;
    else {
      node.algoA.candidateZone = instantZone;
      node.algoA.candidateCount = 1;
    }
    if (node.algoA.candidateCount >= 3) node.algoA.committedZone = instantZone;
    return { distFilt: avg, zone: node.algoA.committedZone, count: node.algoA.candidateCount };
  }

  function stepNodeMethodB(node, rawDist, hasTarget, dt) {
    const z = hasTarget ? rawDist : 6.0;
    const kb = node.algoB;
    if (!kb.initialized) {
      kb.initialized = true;
      kb.d = z;
      kb.v = 0;
    }

    const dPred = kb.d - dt * kb.v;
    const vPred = kb.v;
    const p00 = kb.p00 - dt * (kb.p10 + kb.p01) + dt * dt * kb.p11 + 0.015;
    const p01 = kb.p01 - dt * kb.p11;
    const p10 = kb.p10 - dt * kb.p11;
    const p11 = kb.p11 + 0.14;

    const s = p00 + 0.09;
    const k0 = p00 / s;
    const k1 = p10 / s;
    const innov = z - dPred;

    kb.d = clamp(dPred + k0 * innov, 0.1, 6.5);
    kb.v = clamp(vPred + k1 * innov, -2.5, 2.5);
    kb.p00 = (1 - k0) * p00;
    kb.p01 = (1 - k0) * p01;
    kb.p10 = p10 - k1 * p00;
    kb.p11 = p11 - k1 * p01;

    const tau = kb.v > 0.05 ? Math.max(0, (kb.d - appSettings.defaultDangerLimitM) / kb.v) : null;
    let zone = "AMAN";
    if (hasTarget) {
      if (kb.d <= appSettings.defaultDangerLimitM || (tau !== null && tau <= 1.5)) zone = "BAHAYA";
      else if (kb.d <= appSettings.defaultWarningLimitM) zone = "PERINGATAN";
    }
    return { distFilt: kb.d, velEst: kb.v, tau, zone };
  }

  function resetDemoTarget(scenario) {
    state.simTime = 0;
    state.lastS1AlgoTime = 0;
    state.lastS2AlgoTime = 0;
    const pt = state.demoPhysicalTarget;
    pt.dangerEnterTime = null;

    if (scenario === "s1_normal") Object.assign(pt, { x: 0.25, y: 5.0, vx: -0.05, vy: -1.0, present: true });
    else if (scenario === "s1_fast") Object.assign(pt, { x: 0.15, y: 5.2, vx: -0.03, vy: -1.5, present: true });
    else if (scenario === "s2_still") Object.assign(pt, { x: 0.12, y: 1.5, vx: 0, vy: 0, present: true });
    else if (scenario === "s3_cross") Object.assign(pt, { x: -2.4, y: 3.0, vx: 1.0, vy: 0, present: true });
    else if (scenario === "s4_machine") Object.assign(pt, { x: 0, y: 1.9, vx: 0, vy: 0, present: false });
    else if (scenario === "s6_empty") Object.assign(pt, { x: 0, y: 6.0, vx: 0, vy: 0, present: false });
    else Object.assign(pt, { x: 0.3, y: 2.8, vx: 0, vy: 0, present: true });

    state.stage1Nodes.forEach((n) => resetNodeRuntime(n));
    resetNodeRuntime(state.masterNode);
  }

  function clampPointToFOV(pt) {
    const r = clamp(Math.hypot(pt.x, pt.y), 0.35, MAX_RADAR_RANGE - 0.1);
    const maxRad = ((FOV_DEG - 2) * Math.PI) / 180;
    const ang = clamp(Math.atan2(pt.x, Math.max(0.1, pt.y)), -maxRad, maxRad);
    pt.x = r * Math.sin(ang);
    pt.y = r * Math.cos(ang);
  }

  function stepDemoPhysics(dt) {
    state.simTime += dt;
    const t = state.simTime;
    state.sweepAngle = Math.sin(t * 2.1) * FOV_DEG;

    const scenario = state.activeStage === "stage1" ? state.s1Scenario : state.s2Scenario;
    const pt = state.demoPhysicalTarget;

    if (scenario === "s1_normal" || scenario === "s1_fast") {
      const speed = scenario === "s1_fast" ? 1.5 : 1.0;
      const cycle = t % 11;
      let targetY = 5.0;
      if (cycle < 4.0) targetY = Math.max(1.1, 5.0 - cycle * speed);
      else if (cycle < 7.0) targetY = Math.max(1.1, 5.0 - 4.0 * speed);
      else targetY = Math.min(5.0, Math.max(1.1, 5.0 - 4.0 * speed) + (cycle - 7.0) * speed);
      const nx = 0.2 * Math.sin(t * 0.7);
      pt.vx = (nx - pt.x) / Math.max(dt, 0.016);
      pt.vy = (targetY - pt.y) / Math.max(dt, 0.016);
      pt.x = nx;
      pt.y = targetY;
      pt.present = true;
    } else if (scenario === "s2_still") {
      const nx = 0.1 + 0.02 * Math.sin(t * 1.4);
      const ny = 1.5 + 0.015 * Math.cos(t * 1.1);
      pt.vx = (nx - pt.x) / Math.max(dt, 0.016);
      pt.vy = (ny - pt.y) / Math.max(dt, 0.016);
      pt.x = nx;
      pt.y = ny;
      pt.present = true;
    } else if (scenario === "s3_cross") {
      const nx = 2.6 * Math.sin(t * 0.65);
      pt.vx = (nx - pt.x) / Math.max(dt, 0.016);
      pt.vy = 0;
      pt.x = nx;
      pt.y = 3.0;
      pt.present = true;
      clampPointToFOV(pt);
    } else if (scenario === "s4_machine" || scenario === "s6_empty") {
      pt.present = false;
      pt.vx = 0;
      pt.vy = 0;
    } else if (scenario === "manual" && !state.draggingTarget) {
      pt.vx *= Math.pow(0.08, dt);
      pt.vy *= Math.pow(0.08, dt);
    }

    const physDist = pt.present ? Math.hypot(pt.x, pt.y) : 6.0;
    if (pt.present && physDist <= appSettings.defaultDangerLimitM) {
      if (pt.dangerEnterTime === null) pt.dangerEnterTime = t;
    } else {
      pt.dangerEnterTime = null;
    }

    if (state.activeStage === "stage1") {
      state.stage1Nodes.forEach((n) => {
        if (n.dangerHoldRemaining > 0) n.dangerHoldRemaining = Math.max(0, n.dangerHoldRemaining - dt);
      });
      if (t - state.lastS1AlgoTime >= 0.1) {
        const algoDt = Math.max(0.05, t - state.lastS1AlgoTime);
        state.lastS1AlgoTime = t;
        state.stage1Nodes.forEach((node, idx) =>
          evaluateNodeDemoCycle(node, node.defaultMethod, algoDt, idx * 1.37, "Tahap 1", false)
        );
      }
    } else {
      const m = state.masterNode;
      if (m.dangerHoldRemaining > 0) m.dangerHoldRemaining = Math.max(0, m.dangerHoldRemaining - dt);
      if (t - state.lastS2AlgoTime >= 0.1) {
        const algoDt = Math.max(0.05, t - state.lastS2AlgoTime);
        state.lastS2AlgoTime = t;
        evaluateNodeDemoCycle(m, state.s2DemoMethod, algoDt, 0.4, "Tahap 2", true);
      }
    }
  }

  function evaluateNodeDemoCycle(node, method, algoDt, noisePhaseOffset, stageLabel, isMaster) {
    const t = state.simTime;
    const pt = state.demoPhysicalTarget;
    const scenario = state.activeStage === "stage1" ? state.s1Scenario : state.s2Scenario;
    const prevZone = node.telemetry.zone;

    const trueDist = pt.present ? Math.hypot(pt.x, pt.y) : 6.0;
    const angleDeg = pt.present ? (Math.atan2(pt.x, pt.y) * 180) / Math.PI : 0;
    const trueSpeed = pt.present ? Math.hypot(pt.vx, pt.vy) : 0;
    const radialApproach = pt.present ? -(pt.x * pt.vx + pt.y * pt.vy) / Math.max(0.1, trueDist) : 0;

    // Sedikit variasi noise antar sensor agar ketiga node Tahap 1 tampak independen
    const jitter = (Math.sin(t * 19.3 + noisePhaseOffset) * 0.6 + Math.cos(t * 31.7 + noisePhaseOffset) * 0.4) * 0.14;
    const rawDist = pt.present ? clamp(trueDist + jitter, 0.3, 6.0) : 6.0;

    let movingE = 4 + Math.abs(Math.sin(t * 6.3 + noisePhaseOffset)) * 5;
    let statE = 5 + Math.abs(Math.cos(t * 4.1 + noisePhaseOffset)) * 5;
    if (scenario === "s4_machine") {
      movingE = 15 + Math.abs(Math.sin(t * 7.8 + noisePhaseOffset)) * 13;
      statE = 12 + Math.abs(Math.cos(t * 4.9 + noisePhaseOffset)) * 9;
    } else if (pt.present) {
      const atten = 1 / (1 + 0.06 * trueDist * trueDist);
      movingE = clamp((18 + trueSpeed * 58) * atten + jitter * 22, 0, 100);
      statE = clamp(55 + 15 * atten + jitter * 18, 0, 100);
    }
    const energy = Math.max(movingE, statE);

    for (let g = 0; g < GATE_COUNT; g++) {
      let gm = 4 + Math.abs(Math.sin(t * 5.1 + g)) * 4;
      let gs = 5 + Math.abs(Math.cos(t * 3.7 + g)) * 4;
      if (scenario === "s4_machine" && g === 2) {
        gm = movingE;
        gs = statE;
      } else if (pt.present) {
        const spread = Math.exp(-Math.pow(trueDist - g * GATE_STEP, 2) / (2 * 0.42 * 0.42));
        gm = Math.max(gm, movingE * spread);
        gs = Math.max(gs, statE * spread);
      }
      node.gatesMoving[g] = clamp(gm, 0, 100);
      node.gatesStat[g] = clamp(gs, 0, 100);
    }

    const resA = stepNodeMethodA(node, rawDist, pt.present);
    const resB = stepNodeMethodB(node, rawDist, pt.present, algoDt);
    const velWindow = pt.present ? clamp(radialApproach + jitter * 0.4, -2.5, 2.5) : 0;
    const resC = evaluateFuzzySugeno(rawDist, velWindow, energy);

    let distFilt = rawDist;
    let velOut = velWindow;
    let decidedZone = "AMAN";

    if (method === "A") {
      distFilt = resA.distFilt;
      decidedZone = resA.zone;
    } else if (method === "B") {
      distFilt = resB.distFilt;
      velOut = resB.velEst;
      decidedZone = resB.zone;
    } else {
      distFilt = resA.distFilt;
      decidedZone = pt.present ? resC.zone : "AMAN";
    }

    if (decidedZone === "BAHAYA") {
      node.dangerHoldRemaining = DANGER_HOLD_SEC;
    } else if (node.dangerHoldRemaining > 0) {
      decidedZone = "BAHAYA";
    }

    // Update target posisi pada radar node ini
    if (pt.present) {
      const rad = (angleDeg * Math.PI) / 180;
      const xm = distFilt * Math.sin(rad);
      const ym = distFilt * Math.cos(rad);
      node.target.x = xm;
      node.target.y = ym;
      node.target.vx = pt.vx;
      node.target.vy = pt.vy;
      node.target.present = true;
      const last = node.target.trail[node.target.trail.length - 1];
      if (!last || Math.hypot(xm - last.x, ym - last.y) > 0.05) {
        node.target.trail.push({ x: xm, y: ym });
        if (node.target.trail.length > 14) node.target.trail.shift();
      }
    } else {
      node.target.present = false;
      node.target.trail = [];
    }

    const relayClosed = decidedZone !== "BAHAYA";
    const execTimeUs = method === "A" ? 38 : method === "B" ? 136 : 184;
    const dtIotMs = Math.round(62 + Math.abs(Math.sin(t * 2.9 + noisePhaseOffset)) * 45);

    // Hitung simulasi waktu respons henti (ms) saat transisi masuk ke BAHAYA
    let stopTimeMs = node.telemetry.stopTimeMs;
    if (decidedZone === "BAHAYA" && prevZone !== "BAHAYA") {
      if (pt.dangerEnterTime !== null) {
        stopTimeMs = Math.round((t - pt.dangerEnterTime) * 1000 + execTimeUs / 1000 + 12);
      } else {
        // Berhenti dini sebelum garis 2.25 m (prediksi Kalman tau <= 1.5s / Fuzzy)
        stopTimeMs = Math.round(execTimeUs / 1000 + 14);
      }
      if (isMaster) {
        recordMasterBenchmark(method, stopTimeMs, execTimeUs, dtIotMs);
      }
    }

    node.frameCount = (node.frameCount + 1) % 10000;
    node.telemetry = {
      method,
      zone: decidedZone,
      distanceRawM: rawDist,
      distanceFilteredM: distFilt,
      angleDeg,
      velocityMps: velOut,
      energy: Math.round(energy),
      movingEnergy: Math.round(movingE),
      stationaryEnergy: Math.round(statE),
      targetState: pt.present ? (movingE > 25 ? 3 : 2) : 0,
      tauS: resB.tau,
      fuzzyRisk: resC.risk,
      relayClosed,
      robotRunning: relayClosed,
      conveyorRunning: relayClosed,
      ledState: decidedZone,
      buzzerOn: decidedZone === "PERINGATAN" || decidedZone === "BAHAYA",
      uartOk: true,
      holdRemainingS: node.dangerHoldRemaining,
      dangerLimitM: appSettings.defaultDangerLimitM,
      warningLimitM: appSettings.defaultWarningLimitM,
      dtIotMs,
      execTimeUs,
      stopTimeMs
    };

    pushNodeHistories(node);
    maybeLogNodeEvent(node, stageLabel, false);
  }

  function pushNodeHistories(node) {
    const tm = node.telemetry;
    node.historyDist.push(tm.distanceFilteredM <= MAX_RADAR_RANGE ? tm.distanceFilteredM : null);
    node.historyDist.shift();
    node.historyRawDist.push(tm.distanceRawM <= MAX_RADAR_RANGE ? tm.distanceRawM : null);
    node.historyRawDist.shift();
    node.historyEnergy.push(tm.energy);
    node.historyEnergy.shift();
    node.historyRisk.push(tm.fuzzyRisk);
    node.historyRisk.shift();
  }

  function recordMasterBenchmark(method, stopTimeMs, execTimeUs, dtIotMs) {
    const b = state.benchmarks[method];
    if (!b) return;
    b.stops += 1;
    if (stopTimeMs !== null && Number.isFinite(stopTimeMs)) {
      b.lastStopMs = stopTimeMs;
      b.stopSumMs += stopTimeMs;
    }
    if (execTimeUs !== null && Number.isFinite(execTimeUs)) {
      b.execSumUs += execTimeUs;
      b.execCount += 1;
    }
    if (dtIotMs !== null && Number.isFinite(dtIotMs)) {
      b.latSumMs += dtIotMs;
      b.latCount += 1;
    }
    renderBenchmarkTable();
  }

  function maybeLogNodeEvent(node, stageLabel, fromFirebase) {
    const tm = node.telemetry;
    const nowMs = Date.now();
    const zoneChanged = node.lastLoggedZone !== tm.zone;
    const periodicDemo = !fromFirebase && nowMs - node.lastLogTimeMs >= 3000;

    if (!zoneChanged && !fromFirebase && !periodicDemo) return;

    if (zoneChanged) {
      if (tm.zone === "PERINGATAN") state.stats.warnCount += 1;
      if (tm.zone === "BAHAYA" || tm.zone === "GANGGUAN") state.stats.dangerCount += 1;
      playAlertTone(tm.zone);
    }

    node.lastLoggedZone = tm.zone;
    node.lastLogTimeMs = nowMs;

    if (tm.dtIotMs !== null) {
      state.stats.latencySumMs += tm.dtIotMs;
      state.stats.latencyCount += 1;
    }

    const now = new Date();
    state.logs.unshift({
      iso: now.toISOString(),
      time: now.toTimeString().slice(0, 8),
      stage: stageLabel,
      nodeId: node.id,
      method: tm.method,
      zone: tm.zone,
      distRaw: tm.distanceRawM,
      distFilt: tm.distanceFilteredM,
      vel: tm.velocityMps,
      energy: tm.energy,
      tau: tm.tauS,
      risk: tm.fuzzyRisk,
      relayClosed: tm.relayClosed,
      stopTimeMs: tm.stopTimeMs,
      dtIotMs: tm.dtIotMs
    });

    if (state.logs.length > MAX_LOGS) state.logs.pop();
    renderLogTable();
  }

  // =========================================================================
  // CANVAS RENDERING
  // =========================================================================

  function setupCanvasDPR(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(10, Math.round(rect.width));
    const h = Math.max(10, Math.round(rect.height));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    return { w, h, dpr };
  }

  function getRadarGeometry(w, h) {
    const padTop = 20;
    const padBottom = 14;
    const availH = h - padTop - padBottom;
    const availW = (w - 72) / (2 * Math.sin((FOV_DEG * Math.PI) / 180));
    const scale = Math.max(10, Math.min(availH / MAX_RADAR_RANGE, availW / MAX_RADAR_RANGE));
    const maxPxR = MAX_RADAR_RANGE * scale;
    const cx = w / 2;
    const cy = Math.round(padTop + (availH + maxPxR) / 2);
    return { scale, maxPxR, cx, cy };
  }

  function polarToCanvas(r, angleDeg, cx, cy, scale) {
    const rad = (angleDeg * Math.PI) / 180;
    return { px: cx + r * scale * Math.sin(rad), py: cy - r * scale * Math.cos(rad) };
  }

  function drawPolarRadar(canvas, node) {
    const { w, h, dpr } = setupCanvasDPR(canvas);
    const ctx = canvas.getContext("2d");
    const c = getThemeColors();
    const tm = node.telemetry;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const { scale, maxPxR, cx, cy } = getRadarGeometry(w, h);
    const minRad = (-FOV_DEG * Math.PI) / 180 - Math.PI / 2;
    const maxRad = (FOV_DEG * Math.PI) / 180 - Math.PI / 2;
    const dangerR = clamp(tm.dangerLimitM, 0.75, 5.5) * scale;
    const warnR = clamp(tm.warningLimitM, tm.dangerLimitM + 0.5, 6.0) * scale;

    const fillWedge = (rPx, col, alpha) => {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, rPx, minRad, maxRad);
      ctx.closePath();
      ctx.fillStyle = col;
      ctx.globalAlpha = alpha;
      ctx.fill();
      ctx.restore();
    };
    fillWedge(maxPxR, c.success, 0.08);
    fillWedge(warnR, c.warning, 0.13);
    fillWedge(dangerR, c.danger, 0.18);

    ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const r of [1.5, 3.0, 4.5, 6.0]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * scale, minRad, maxRad);
      ctx.strokeStyle = c.border;
      ctx.lineWidth = 1;
      ctx.setLineDash(r === 6.0 ? [] : [3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      const lbl = polarToCanvas(r, FOV_DEG, cx, cy, scale);
      ctx.fillStyle = c.muted;
      ctx.fillText(`${r.toFixed(1)}m`, Math.min(w - 36, lbl.px + 4), lbl.py);
    }

    [
      { rPx: warnR, col: c.warning },
      { rPx: dangerR, col: c.danger }
    ].forEach(({ rPx, col }) => {
      ctx.beginPath();
      ctx.arc(cx, cy, rPx, minRad, maxRad);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    for (const deg of [-60, -30, 0, 30, 60]) {
      const end = polarToCanvas(MAX_RADAR_RANGE, deg, cx, cy, scale);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(end.px, end.py);
      ctx.strokeStyle = c.border;
      ctx.lineWidth = deg === 0 ? 1.2 : 1;
      ctx.stroke();

      const lblPos = polarToCanvas(MAX_RADAR_RANGE + 0.38, deg, cx, cy, scale);
      ctx.fillStyle = c.muted;
      ctx.fillText(deg === 0 ? "0°" : deg > 0 ? `+${deg}°` : `${deg}°`, lblPos.px, Math.max(14, lblPos.py));
    }

    const sweepRad = (state.sweepAngle * Math.PI) / 180 - Math.PI / 2;
    const beamSpan = (14 * Math.PI) / 180;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, maxPxR, sweepRad - beamSpan / 2, sweepRad + beamSpan / 2);
    ctx.closePath();
    ctx.fillStyle = c.primary;
    ctx.globalAlpha = 0.12;
    ctx.fill();
    ctx.restore();

    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fillStyle = c.fg;
    ctx.fill();

    const trg = node.target;
    if (trg.present) {
      const r = Math.hypot(trg.x, trg.y);
      const ang = (Math.atan2(trg.x, trg.y) * 180) / Math.PI;
      const col =
        tm.zone === "BAHAYA" || tm.zone === "GANGGUAN"
          ? c.danger
          : tm.zone === "PERINGATAN"
            ? c.warning
            : c.success;

      for (let i = 0; i < trg.trail.length; i++) {
        const pt = trg.trail[i];
        const cpos = polarToCanvas(Math.hypot(pt.x, pt.y), (Math.atan2(pt.x, pt.y) * 180) / Math.PI, cx, cy, scale);
        ctx.save();
        ctx.beginPath();
        ctx.arc(cpos.px, cpos.py, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.globalAlpha = ((i + 1) / trg.trail.length) * 0.45;
        ctx.fill();
        ctx.restore();
      }

      const pos = polarToCanvas(r, ang, cx, cy, scale);
      ctx.save();
      ctx.beginPath();
      ctx.arc(pos.px, pos.py, 8 + 4.5 * Math.sin(state.simTime * 5), 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.globalAlpha = 0.25;
      ctx.fill();
      ctx.restore();

      if (Math.hypot(trg.vx, trg.vy) > 0.08) {
        const tip = polarToCanvas(
          Math.hypot(trg.x + trg.vx * 0.45, trg.y + trg.vy * 0.45),
          (Math.atan2(trg.x + trg.vx * 0.45, trg.y + trg.vy * 0.45) * 180) / Math.PI,
          cx,
          cy,
          scale
        );
        ctx.beginPath();
        ctx.moveTo(pos.px, pos.py);
        ctx.lineTo(tip.px, tip.py);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.arc(pos.px, pos.py, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = c.card;
      ctx.stroke();

      ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = c.fg;
      ctx.fillText(`${r.toFixed(2)}m`, clamp(pos.px + 7, 4, w - 54), Math.max(14, pos.py - 8));
    }

    ctx.restore();
  }

  function drawStage1CompareChart() {
    const { w, h, dpr } = setupCanvasDPR(stage1CompareCanvas);
    const ctx = stage1CompareCtx;
    const c = getThemeColors();

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const padL = 40;
    const padR = 12;
    const padT = 10;
    const padB = 22;
    const plotW = Math.max(20, w - padL - padR);
    const plotH = Math.max(20, h - padT - padB);
    ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";

    for (const val of [0, 2, 4, 6]) {
      const y = padT + plotH - (val / MAX_RADAR_RANGE) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.strokeStyle = c.border;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = c.muted;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(`${val}m`, padL - 6, y);
    }

    [
      { m: appSettings.defaultWarningLimitM, col: c.warning },
      { m: appSettings.defaultDangerLimitM, col: c.danger }
    ].forEach(({ m, col }) => {
      const y = padT + plotH - (m / MAX_RADAR_RANGE) * plotH;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.3;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    });

    const nodeColors = [c.chart1, c.chart2, c.chart3];
    state.stage1Nodes.forEach((node, idx) => {
      ctx.beginPath();
      let started = false;
      node.historyDist.forEach((v, i) => {
        if (v === null || !Number.isFinite(v)) {
          started = false;
          return;
        }
        const x = padL + (i / (node.historyDist.length - 1)) * plotW;
        const y = padT + plotH - (clamp(v, 0, MAX_RADAR_RANGE) / MAX_RADAR_RANGE) * plotH;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = nodeColors[idx];
      ctx.lineWidth = 2;
      ctx.stroke();
    });

    ctx.fillStyle = c.muted;
    ctx.textBaseline = "top";
    ctx.textAlign = "left";
    ctx.fillText("-8s", padL, padT + plotH + 5);
    ctx.textAlign = "center";
    ctx.fillText("-4s", padL + plotW / 2, padT + plotH + 5);
    ctx.textAlign = "right";
    ctx.fillText("Kini", padL + plotW, padT + plotH + 5);

    ctx.restore();
  }

  function drawMasterSignalChart() {
    const { w, h, dpr } = setupCanvasDPR(masterSignalCanvas);
    const ctx = masterSignalCtx;
    const c = getThemeColors();
    const node = state.masterNode;
    const tm = node.telemetry;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const padL = 40;
    const padR = 10;
    const padT = 10;
    const padB = 24;
    const plotW = Math.max(20, w - padL - padR);
    const plotH = Math.max(20, h - padT - padB);
    ctx.font = "12px ui-monospace, SFMono-Regular, Menlo, monospace";

    if (state.s2ChartMode === "distance") {
      for (const val of [0, 2, 4, 6]) {
        const y = padT + plotH - (val / MAX_RADAR_RANGE) * plotH;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.strokeStyle = c.border;
        ctx.stroke();
        ctx.fillStyle = c.muted;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(`${val}m`, padL - 6, y);
      }
      [
        { m: tm.warningLimitM, col: c.warning },
        { m: tm.dangerLimitM, col: c.danger }
      ].forEach(({ m, col }) => {
        const y = padT + plotH - (clamp(m, 0, MAX_RADAR_RANGE) / MAX_RADAR_RANGE) * plotH;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.3;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      });

      const plotDist = (arr, col, dashed) => {
        ctx.beginPath();
        let started = false;
        arr.forEach((v, i) => {
          if (v === null || !Number.isFinite(v)) {
            started = false;
            return;
          }
          const x = padL + (i / (arr.length - 1)) * plotW;
          const y = padT + plotH - (clamp(v, 0, MAX_RADAR_RANGE) / MAX_RADAR_RANGE) * plotH;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = col;
        ctx.lineWidth = dashed ? 1.4 : 2.2;
        if (dashed) ctx.setLineDash([3, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      };
      plotDist(node.historyRawDist, c.muted, true);
      plotDist(node.historyDist, c.chart1, false);

      ctx.fillStyle = c.muted;
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.fillText("-8s", padL, padT + plotH + 6);
      ctx.textAlign = "center";
      ctx.fillText("-4s", padL + plotW / 2, padT + plotH + 6);
      ctx.textAlign = "right";
      ctx.fillText("Kini", padL + plotW, padT + plotH + 6);
    } else if (state.s2ChartMode === "risk") {
      for (const val of [0, 40, 75, 100]) {
        const y = padT + plotH - (val / 100) * plotH;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.strokeStyle = val === 40 ? c.warning : val === 75 ? c.danger : c.border;
        if (val === 40 || val === 75) ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = c.muted;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(String(val), padL - 6, y);
      }

      const plotPct = (arr, col, alpha) => {
        ctx.beginPath();
        arr.forEach((v, i) => {
          const x = padL + (i / (arr.length - 1)) * plotW;
          const y = padT + plotH - (clamp(v, 0, 100) / 100) * plotH;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.save();
        ctx.lineTo(padL + plotW, padT + plotH);
        ctx.lineTo(padL, padT + plotH);
        ctx.closePath();
        ctx.fillStyle = col;
        ctx.globalAlpha = alpha;
        ctx.fill();
        ctx.restore();
      };
      plotPct(node.historyEnergy, c.chart2, 0.14);
      plotPct(node.historyRisk, c.chart4, 0.18);

      ctx.fillStyle = c.muted;
      ctx.textBaseline = "top";
      ctx.textAlign = "left";
      ctx.fillText("-8s", padL, padT + plotH + 6);
      ctx.textAlign = "right";
      ctx.fillText("Peringatan≥40 · Bahaya>75", padL + plotW, padT + plotH + 6);
    } else {
      for (const val of [0, 50, 100]) {
        const y = padT + plotH - (val / 100) * plotH;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.strokeStyle = c.border;
        ctx.stroke();
        ctx.fillStyle = c.muted;
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(String(val), padL - 6, y);
      }
      const groupW = plotW / GATE_COUNT;
      const barW = Math.max(5, Math.min(18, groupW * 0.34));
      for (let g = 0; g < GATE_COUNT; g++) {
        const gx = padL + g * groupW + groupW / 2;
        const mvH = (node.gatesMoving[g] / 100) * plotH;
        const stH = (node.gatesStat[g] / 100) * plotH;
        ctx.fillStyle = g * GATE_STEP <= tm.dangerLimitM ? c.danger : c.chart1;
        ctx.fillRect(gx - barW - 1, padT + plotH - mvH, barW, mvH);
        ctx.fillStyle = c.chart3;
        ctx.fillRect(gx + 1, padT + plotH - stH, barW, stH);
        ctx.fillStyle = c.fg;
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText(`G${g}`, gx, padT + plotH + 6);
      }
    }

    ctx.restore();
  }

  function renderActiveStageCanvases() {
    if (state.activeStage === "stage1") {
      state.stage1Nodes.forEach((node, i) => drawPolarRadar(s1CardEls[i].radarCanvas, node));
      drawStage1CompareChart();
    } else {
      drawPolarRadar(masterRadarCanvas, state.masterNode);
      drawMasterSignalChart();
    }
  }

  // =========================================================================
  // UI READOUTS & TABLES
  // =========================================================================

  function setZoneBadgeEl(el, zone, compact) {
    if (zone === "BAHAYA" || zone === "GANGGUAN") {
      el.className = "badge badge-danger";
      el.textContent = zone === "GANGGUAN" ? "GANGGUAN" : compact ? "BAHAYA" : "ZONA BAHAYA · STOP";
    } else if (zone === "PERINGATAN") {
      el.className = "badge badge-warning";
      el.textContent = compact ? "PERINGATAN" : "ZONA PERINGATAN";
    } else {
      el.className = "badge badge-success";
      el.textContent = compact ? "AMAN" : "ZONA AMAN";
    }
  }

  function setConnBadgeEl(el, status) {
    if (status === "demo") {
      el.className = "badge badge-warning";
      el.textContent = "DEMO";
    } else if (status === "live") {
      el.className = "badge badge-success";
      el.textContent = "LIVE";
    } else if (status === "stale") {
      el.className = "badge badge-warning";
      el.textContent = "STALE";
    } else if (status === "error") {
      el.className = "badge badge-danger";
      el.textContent = "ERR";
    } else {
      el.className = "badge badge-muted";
      el.textContent = "TUNGGU";
    }
  }

  function updateSourceBadge() {
    if (state.sourceMode === "demo") {
      sourceBadge.className = "badge badge-warning";
      sourceText.textContent = "MODE DEMO";
      return;
    }

    const activeNodes = state.activeStage === "stage1" ? state.stage1Nodes : [state.masterNode];
    const hasLive = activeNodes.some((n) => n.connStatus === "live");
    const hasStale = activeNodes.some((n) => n.connStatus === "stale");
    const hasErr = activeNodes.some((n) => n.connStatus === "error");

    if (hasLive) {
      sourceBadge.className = "badge badge-success";
      sourceText.textContent = "LIVE FIREBASE";
    } else if (hasStale) {
      sourceBadge.className = "badge badge-warning";
      sourceText.textContent = "FIREBASE STALE";
    } else if (hasErr) {
      sourceBadge.className = "badge badge-danger";
      sourceText.textContent = "RTDB ERROR";
    } else {
      sourceBadge.className = "badge badge-muted";
      sourceText.textContent = "MENUNGGU ESP32";
    }
  }

  function updateS2Legend() {
    if (state.s2ChartMode === "distance") {
      s2ChartTitle.textContent = "Tren Jarak & Batas Zona";
      s2ChartLegend.innerHTML = `
        <span class="legend-item"><span class="legend-swatch" style="background: var(--chart-1)"></span>Olahan</span>
        <span class="legend-item"><span class="legend-swatch" style="background: var(--text-muted)"></span>Mentah</span>
        <span class="legend-item"><span class="legend-swatch" style="background: var(--warning)"></span>Peringatan</span>
        <span class="legend-item"><span class="legend-swatch" style="background: var(--danger)"></span>Bahaya</span>`;
    } else if (state.s2ChartMode === "risk") {
      s2ChartTitle.textContent = "Energi Sinyal & Indeks Risiko Fuzzy";
      s2ChartLegend.innerHTML = `
        <span class="legend-item"><span class="legend-swatch" style="background: var(--chart-2)"></span>Energi (E)</span>
        <span class="legend-item"><span class="legend-swatch" style="background: var(--chart-4)"></span>Risiko (y*)</span>`;
    } else {
      s2ChartTitle.textContent = "Spektrum Gerbang HLK-LD2410C (0,75 m/bin)";
      s2ChartLegend.innerHTML = `
        <span class="legend-item"><span class="legend-swatch" style="background: var(--chart-1)"></span>Gerak</span>
        <span class="legend-item"><span class="legend-swatch" style="background: var(--chart-3)"></span>Diam</span>`;
    }
  }

  function updateAllReadouts() {
    if (state.activeStage === "stage1") {
      state.stage1Nodes.forEach((node, idx) => {
        const el = s1CardEls[idx];
        const tm = node.telemetry;

        el.title.textContent = node.id;
        setConnBadgeEl(el.connBadge, node.connStatus);
        setZoneBadgeEl(el.zoneBadge, tm.zone, true);

        el.card.classList.toggle("zone-warn", tm.zone === "PERINGATAN");
        el.card.classList.toggle("zone-danger", tm.zone === "BAHAYA" || tm.zone === "GANGGUAN");

        el.dist.textContent = node.target.present || tm.distanceFilteredM < 6 ? `${tm.distanceFilteredM.toFixed(2)} m` : "-- m";
        el.raw.textContent = `Raw: ${tm.distanceRawM.toFixed(2)} m`;
        el.vel.textContent = `${tm.velocityMps >= 0 ? "+" : ""}${tm.velocityMps.toFixed(2)} m/s`;
        el.energy.textContent = `Energi: ${tm.energy}%`;

        if (idx === 0) {
          el.extra.textContent = `${node.algoA.candidateCount}/3 baca`;
        } else if (idx === 1) {
          el.extra.textContent = tm.tauS !== null ? `${tm.tauS.toFixed(2)} s` : "-- s";
        } else {
          el.extra.textContent = tm.fuzzyRisk.toFixed(1);
        }

        el.relay.textContent = tm.relayClosed ? "TUTUP (JALAN)" : "LEPAS (STOP)";
        el.relay.style.color = tm.relayClosed ? "var(--success)" : "var(--danger)";
        el.hold.textContent = `Tahan: ${tm.holdRemainingS.toFixed(1)} dtk`;

        const latStr = tm.dtIotMs !== null ? `${tm.dtIotMs} ms` : "-- ms";
        const execStr = tm.execTimeUs !== null ? `${tm.execTimeUs} µs` : "-- µs";
        el.footer.textContent = `UART: ${tm.uartOk ? "OK" : "PUTUS"} · Δt_IoT: ${latStr} · ${execStr}`;
      });
    } else {
      const node = state.masterNode;
      const tm = node.telemetry;

      masterZoneBadge.className =
        tm.zone === "BAHAYA" || tm.zone === "GANGGUAN"
          ? "badge badge-danger"
          : tm.zone === "PERINGATAN"
            ? "badge badge-warning"
            : "badge badge-success";
      masterZoneText.textContent =
        tm.zone === "GANGGUAN" ? "GANGGUAN SENSOR" : tm.zone === "BAHAYA" ? "ZONA BAHAYA · STOP" : `ZONA ${tm.zone}`;
      masterMethodText.textContent = METHOD_LABELS[tm.method] || `Metode ${tm.method}`;

      if (tm.zone === "BAHAYA" || tm.zone === "GANGGUAN") {
        alertBanner.className = "alert-banner danger";
        alertBannerText.textContent =
          tm.zone === "GANGGUAN"
            ? "FAIL-SAFE MASTER: Frame UART HLK-LD2410C tidak valid — Relay dilepas."
            : "ZONA BAHAYA MASTER: Auto-stop aktif — Relay melepas jalur Konveyor & Lengan Robot.";
        alertBannerMeta.textContent =
          tm.holdRemainingS > 0 ? `Tahan Bahaya: ${tm.holdRemainingS.toFixed(1)} dtk` : `Stop: ${tm.stopTimeMs ?? "--"} ms`;
        alertBanner.classList.remove("hidden");
      } else if (tm.zone === "PERINGATAN") {
        alertBanner.className = "alert-banner warning";
        alertBannerText.textContent = "NOTIFIKASI ZONA PERINGATAN: Manusia di zona peringatan — LED & Buzzer aktif.";
        alertBannerMeta.textContent = `Jarak: ${tm.distanceFilteredM.toFixed(2)} m · Laju: ${tm.velocityMps.toFixed(2)} m/s`;
        alertBanner.classList.remove("hidden");
      } else {
        alertBanner.classList.add("hidden");
      }

      robotStateVal.textContent = tm.robotRunning ? "BEROPERASI" : "BERHENTI (STOP)";
      robotStateVal.style.color = tm.robotRunning ? "var(--success)" : "var(--danger)";
      robotStateSub.textContent = tm.robotRunning ? "Sinyal izin-jalan aktif" : "Diputus relay auto-stop";

      conveyorStateVal.textContent = tm.conveyorRunning ? "BEROPERASI" : "BERHENTI (STOP)";
      conveyorStateVal.style.color = tm.conveyorRunning ? "var(--success)" : "var(--danger)";
      conveyorStateSub.textContent = tm.conveyorRunning ? "Jalur catu motor tertutup" : "Jalur catu motor terbuka";

      relayStateVal.textContent = tm.relayClosed ? "ENERGI (TUTUP)" : "LEPAS (BUKA)";
      relayStateVal.style.color = tm.relayClosed ? "var(--success)" : "var(--danger)";
      relayStateSub.textContent = `Tahan Bahaya: ${tm.holdRemainingS.toFixed(1)} dtk`;

      nodeIoVal.textContent = `LED ${tm.ledState}`;
      nodeIoVal.style.color =
        tm.zone === "BAHAYA" || tm.zone === "GANGGUAN"
          ? "var(--danger)"
          : tm.zone === "PERINGATAN"
            ? "var(--warning)"
            : "var(--success)";
      nodeIoSub.textContent = `Buzzer: ${tm.buzzerOn ? "ON" : "OFF"} · UART: ${tm.uartOk ? "OK" : "PUTUS"}`;

      iotPerfVal.textContent = `Stop: ${tm.stopTimeMs !== null ? tm.stopTimeMs : "--"} ms`;
      iotPerfSub.textContent = `Δt_IoT: ${tm.dtIotMs !== null ? tm.dtIotMs : "--"} ms · ${tm.execTimeUs !== null ? tm.execTimeUs : "--"} µs`;

      if (node.target.present) {
        const angStr = `${tm.angleDeg >= 0 ? "+" : ""}${Math.round(tm.angleDeg)}°`;
        const gate = Math.min(GATE_COUNT - 1, Math.round(tm.distanceFilteredM / GATE_STEP));
        masterPolarReadout.textContent = `Az: ${angStr} · R: ${tm.distanceFilteredM.toFixed(2)} m · G${gate}`;
      } else {
        masterPolarReadout.textContent = "Az: -- · R: -- · Zona kerja kosong";
      }
      zoneLimitsTag.textContent = `Bahaya ≤${tm.dangerLimitM.toFixed(2)}m · Peringatan ≤${tm.warningLimitM.toFixed(2)}m`;

      kpiDistVal.textContent = node.target.present || tm.distanceFilteredM < 6 ? `${tm.distanceFilteredM.toFixed(2)} m` : "-- m";
      kpiDistRaw.textContent = `Raw: ${tm.distanceRawM.toFixed(2)} m`;
      kpiVelVal.textContent = `${tm.velocityMps >= 0 ? "+" : ""}${tm.velocityMps.toFixed(2)} m/s`;
      kpiEnergyVal.textContent = `${tm.energy}%`;
      kpiEnergySub.textContent = `G ${tm.movingEnergy} · D ${tm.stationaryEnergy}`;
      kpiTauVal.textContent = tm.tauS !== null ? `${tm.tauS.toFixed(2)} s` : "-- s";
      kpiRiskVal.textContent = tm.fuzzyRisk.toFixed(1);

      masterPacketStrip.textContent = `MASTER=${node.id} · FRM=#${String(node.frameCount).padStart(4, "0")} · METODE=${tm.method} · ZONA=${tm.zone} · RELAY=${tm.relayClosed ? "CLOSE" : "OPEN"} · STOP=${tm.stopTimeMs ?? "--"}ms`;
    }

    updateStageMetaText();
  }

  function renderBenchmarkTable() {
    benchmarkTableBody.innerHTML = ["A", "B", "C"]
      .map((m) => {
        const b = state.benchmarks[m];
        const avgStop = b.stops > 0 && b.stopSumMs > 0 ? `${Math.round(b.stopSumMs / b.stops)} ms` : "-- ms";
        const lastStop = b.lastStopMs !== null ? `${Math.round(b.lastStopMs)} ms` : "-- ms";
        const avgExec = b.execCount > 0 ? `${Math.round(b.execSumUs / b.execCount)} µs` : "-- µs";
        const avgLat = b.latCount > 0 ? `${Math.round(b.latSumMs / b.latCount)} ms` : "-- ms";
        return `
          <tr>
            <td><strong>${escapeHtml(METHOD_LABELS[m])}</strong></td>
            <td class="mono tabular">${b.stops}</td>
            <td class="mono tabular">${lastStop}</td>
            <td class="mono tabular"><strong>${avgStop}</strong></td>
            <td class="mono tabular">${avgExec}</td>
            <td class="mono tabular">${avgLat}</td>
          </tr>`;
      })
      .join("");
  }

  function renderLogTable() {
    statTotalLogs.textContent = `Total Log: ${state.logs.length}`;
    statWarnCount.textContent = `Peringatan: ${state.stats.warnCount}`;
    statDangerCount.textContent = `Bahaya: ${state.stats.dangerCount}`;
    const avgLat =
      state.stats.latencyCount > 0 ? `${Math.round(state.stats.latencySumMs / state.stats.latencyCount)} ms` : "-- ms";
    statAvgLatency.textContent = `Rata-rata Δt_IoT: ${avgLat}`;

    if (state.logs.length === 0) {
      eventTableBody.innerHTML = `<tr><td colspan="9" class="card-meta">Belum ada log telemetri tercatat.</td></tr>`;
      return;
    }

    eventTableBody.innerHTML = state.logs
      .slice(0, 45)
      .map((row) => {
        const stopOrLat = `${row.stopTimeMs !== null ? `${row.stopTimeMs}ms` : "--"} / ${row.dtIotMs !== null ? `${row.dtIotMs}ms` : "--"}`;
        return `
          <tr>
            <td class="mono">${row.time}</td>
            <td class="mono">${escapeHtml(row.stage)}</td>
            <td class="mono">${escapeHtml(row.nodeId)}</td>
            <td class="mono">${escapeHtml(row.method)}</td>
            <td class="mono"><strong>${escapeHtml(row.zone)}</strong></td>
            <td class="mono tabular">${row.distFilt.toFixed(2)}m</td>
            <td class="mono tabular">${row.vel.toFixed(2)}</td>
            <td class="mono">${row.relayClosed ? "CLOSE" : "OPEN"}</td>
            <td class="mono tabular">${stopOrLat}</td>
          </tr>`;
      })
      .join("");
  }

  function updatePathsAndSchema() {
    const s1Paths = state.stage1Nodes.map((n) => `${appSettings.rtdbRootPath}/${n.id}/latest`).join(", ");
    rtdbPathsSummary.textContent = `Tahap 1: ${s1Paths} · Tahap 2 Master: ${appSettings.rtdbRootPath}/${state.masterNode.id}/latest`;

    const sample = {
      device_id: state.activeStage === "stage1" ? state.stage1Nodes[1].id : state.masterNode.id,
      sensor: "HLK-LD2410C",
      method: "B",
      zone: "BAHAYA",
      zone_code: 2,
      distance_raw_m: 2.32,
      distance_filtered_m: 2.28,
      velocity_mps: 0.95,
      energy: 74,
      moving_energy: 74,
      stationary_energy: 42,
      target_state: 3,
      tau_s: 0.03,
      fuzzy_risk: 88.5,
      gates_moving: [12, 18, 42, 74, 30, 14, 8, 5, 4],
      gates_stationary: [10, 16, 36, 42, 24, 12, 8, 5, 4],
      relay_closed: false,
      robot_running: false,
      conveyor_running: false,
      led_state: "BAHAYA",
      buzzer_on: true,
      uart_ok: true,
      hold_remaining_s: 4.8,
      danger_limit_m: 2.25,
      warning_limit_m: 3.75,
      response_time_ms: 18,
      t_keputusan_ms: 1733745000120,
      exec_time_us: 136
    };
    schemaCode.textContent = JSON.stringify(sample, null, 2);
  }

  function exportLogsToCsv() {
    if (state.logs.length === 0) return;
    const headers = [
      "waktu_iso",
      "tahap",
      "node_id",
      "metode",
      "zona",
      "jarak_raw_m",
      "jarak_olah_m",
      "laju_mps",
      "energi",
      "tau_s",
      "fuzzy_risk",
      "relay_closed",
      "stop_time_ms",
      "dt_iot_ms"
    ];
    const lines = [headers.join(",")];
    for (const r of [...state.logs].reverse()) {
      lines.push(
        [
          r.iso,
          r.stage,
          r.nodeId,
          r.method,
          r.zone,
          r.distRaw.toFixed(3),
          r.distFilt.toFixed(3),
          r.vel.toFixed(3),
          r.energy,
          r.tau !== null ? r.tau.toFixed(3) : "",
          r.risk.toFixed(2),
          r.relayClosed,
          r.stopTimeMs !== null ? r.stopTimeMs : "",
          r.dtIotMs !== null ? r.dtIotMs : ""
        ].join(",")
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    a.href = url;
    a.download = `mmwave-ta-log-${stamp}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // =========================================================================
  // POINTER DRAG ON RADARS (MODE DEMO)
  // =========================================================================

  function handleRadarPointer(canvas, ev, stageTarget) {
    if (state.sourceMode !== "demo") return;
    const rect = canvas.getBoundingClientRect();
    const { scale, cx, cy } = getRadarGeometry(rect.width, rect.height);
    const nx = (ev.clientX - rect.left - cx) / scale;
    const ny = Math.max(0.35, (cy - (ev.clientY - rect.top)) / scale);

    if (stageTarget === "stage1") {
      if (state.s1Scenario !== "manual") {
        state.s1Scenario = "manual";
        s1ScenarioSelect.value = "manual";
      }
    } else {
      if (state.s2Scenario !== "manual") {
        state.s2Scenario = "manual";
        s2ScenarioSelect.value = "manual";
      }
    }

    const pt = state.demoPhysicalTarget;
    pt.present = true;
    pt.vx = clamp((nx - pt.x) * 12, -2.5, 2.5);
    pt.vy = clamp((ny - pt.y) * 12, -2.5, 2.5);
    pt.x = nx;
    pt.y = ny;
    clampPointToFOV(pt);

    if (stageTarget === "stage1") {
      state.stage1Nodes.forEach((n, idx) =>
        evaluateNodeDemoCycle(n, n.defaultMethod, 0.1, idx * 1.37, "Tahap 1", false)
      );
    } else {
      evaluateNodeDemoCycle(state.masterNode, state.s2DemoMethod, 0.1, 0.4, "Tahap 2", true);
    }
    updateAllReadouts();
    renderActiveStageCanvases();
  }

  s1CardEls.forEach((el) => {
    const c = el.radarCanvas;
    c.addEventListener("pointerdown", (ev) => {
      if (state.sourceMode !== "demo") return;
      state.draggingTarget = "stage1";
      c.setPointerCapture(ev.pointerId);
      handleRadarPointer(c, ev, "stage1");
    });
    c.addEventListener("pointermove", (ev) => {
      if (state.draggingTarget === "stage1") handleRadarPointer(c, ev, "stage1");
    });
    c.addEventListener("pointerup", (ev) => {
      state.draggingTarget = null;
      if (c.hasPointerCapture(ev.pointerId)) c.releasePointerCapture(ev.pointerId);
    });
    c.addEventListener("pointercancel", () => (state.draggingTarget = null));
  });

  masterRadarCanvas.addEventListener("pointerdown", (ev) => {
    if (state.sourceMode !== "demo") return;
    state.draggingTarget = "stage2";
    masterRadarCanvas.setPointerCapture(ev.pointerId);
    handleRadarPointer(masterRadarCanvas, ev, "stage2");
  });
  masterRadarCanvas.addEventListener("pointermove", (ev) => {
    if (state.draggingTarget === "stage2") handleRadarPointer(masterRadarCanvas, ev, "stage2");
  });
  masterRadarCanvas.addEventListener("pointerup", (ev) => {
    state.draggingTarget = null;
    if (masterRadarCanvas.hasPointerCapture(ev.pointerId)) masterRadarCanvas.releasePointerCapture(ev.pointerId);
  });
  masterRadarCanvas.addEventListener("pointercancel", () => (state.draggingTarget = null));

  // =========================================================================
  // UI EVENT LISTENERS
  // =========================================================================

  loginThemeBtn.addEventListener("click", toggleTheme);
  themeToggleBtn.addEventListener("click", toggleTheme);

  soundToggleBtn.addEventListener("click", () => {
    state.soundEnabled = !state.soundEnabled;
    if (state.soundEnabled && !audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    soundToggleBtn.textContent = `Alert Suara: ${state.soundEnabled ? "On" : "Off"}`;
  });

  demoModeBtn.addEventListener("click", () => {
    showAuthMessage("");
    enterDashboard("demo", "demo@lokal");
  });

  loginForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!state.firebaseReady || !fbAuth || !fbModules) {
      showAuthMessage("Firebase belum dikonfigurasi di firebase-config.js. Gunakan Mode Demo terlebih dahulu.", "error");
      return;
    }
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    if (!email || !password) {
      showAuthMessage("Email dan password wajib diisi.", "error");
      return;
    }
    loginSubmitBtn.disabled = true;
    loginSubmitBtn.textContent = "Memproses...";
    showAuthMessage("");
    try {
      await fbModules.authMod.signInWithEmailAndPassword(fbAuth, email, password);
    } catch (err) {
      showAuthMessage(mapFirebaseAuthError(err), "error");
    } finally {
      loginSubmitBtn.disabled = false;
      loginSubmitBtn.textContent = "Masuk dengan Firebase Auth";
    }
  });

  resetPwdBtn.addEventListener("click", async () => {
    if (!state.firebaseReady || !fbAuth || !fbModules) return;
    const email = emailInput.value.trim();
    if (!email) {
      showAuthMessage("Isi email terlebih dahulu untuk mengirim link reset password.", "info");
      return;
    }
    try {
      await fbModules.authMod.sendPasswordResetEmail(fbAuth, email);
      showAuthMessage(`Link reset password dikirim ke ${email}.`, "info");
    } catch (err) {
      showAuthMessage(mapFirebaseAuthError(err), "error");
    }
  });

  logoutBtn.addEventListener("click", async () => {
    if (state.sourceMode === "firebase" && fbAuth && fbModules) {
      await fbModules.authMod.signOut(fbAuth);
    } else {
      showLoginScreen();
    }
  });

  stageButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.activeStage === btn.dataset.stage) return;
      state.activeStage = btn.dataset.stage;
      applyStageVisibility();

      if (state.sourceMode === "firebase") {
        subscribeActiveStage();
      } else {
        resetDemoTarget(state.activeStage === "stage1" ? state.s1Scenario : state.s2Scenario);
      if (state.activeStage === "stage1") {
        state.stage1Nodes.forEach((n, idx) =>
          evaluateNodeDemoCycle(n, n.defaultMethod, 0.1, idx * 1.37, "Tahap 1", false)
        );
      } else {
        evaluateNodeDemoCycle(state.masterNode, state.s2DemoMethod, 0.1, 0.4, "Tahap 2", true);
      }
      }

      updatePathsAndSchema();
      updateSourceBadge();
      updateAllReadouts();
      renderActiveStageCanvases();
    });
  });

  stage1NodesForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const nextIds = nodeIdInputs.map((inp, i) => {
      const cleaned = inp.value.trim().replace(/[^a-zA-Z0-9_-]/g, "");
      const finalId = cleaned || appSettings.stage1Nodes[i].id;
      inp.value = finalId;
      return finalId;
    });
    localStorage.setItem(S1_NODES_KEY, JSON.stringify(nextIds));
    state.stage1Nodes.forEach((node, i) => {
      node.id = nextIds[i];
      resetNodeRuntime(node);
    });
    if (state.sourceMode === "firebase") subscribeActiveStage();
    updatePathsAndSchema();
    updateAllReadouts();
    renderActiveStageCanvases();
  });

  masterDeviceForm.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const cleaned = masterIdInput.value.trim().replace(/[^a-zA-Z0-9_-]/g, "") || appSettings.stage2MasterId;
    masterIdInput.value = cleaned;
    localStorage.setItem(S2_MASTER_KEY, cleaned);
    state.masterNode.id = cleaned;
    resetNodeRuntime(state.masterNode);
    if (state.sourceMode === "firebase") subscribeActiveStage();
    updatePathsAndSchema();
    updateAllReadouts();
    renderActiveStageCanvases();
  });

  s1ScenarioSelect.addEventListener("change", (ev) => {
    state.s1Scenario = ev.target.value;
    resetDemoTarget(state.s1Scenario);
    state.stage1Nodes.forEach((n, idx) =>
      evaluateNodeDemoCycle(n, n.defaultMethod, 0.1, idx * 1.37, "Tahap 1", false)
    );
    updateAllReadouts();
    renderActiveStageCanvases();
  });

  s2ScenarioSelect.addEventListener("change", (ev) => {
    state.s2Scenario = ev.target.value;
    resetDemoTarget(state.s2Scenario);
    evaluateNodeDemoCycle(state.masterNode, state.s2DemoMethod, 0.1, 0.4, "Tahap 2", true);
    updateAllReadouts();
    renderActiveStageCanvases();
  });

  s2MethodSelect.addEventListener("change", (ev) => {
    state.s2DemoMethod = ev.target.value;
    state.masterNode.dangerHoldRemaining = 0;
    evaluateNodeDemoCycle(state.masterNode, state.s2DemoMethod, 0.1, 0.4, "Tahap 2", true);
    updateAllReadouts();
    renderActiveStageCanvases();
  });

  function togglePause() {
    state.paused = !state.paused;
    const lbl = state.paused ? "Lanjut" : "Jeda";
    s1PauseBtn.textContent = lbl;
    s2PauseBtn.textContent = lbl;
  }
  s1PauseBtn.addEventListener("click", togglePause);
  s2PauseBtn.addEventListener("click", togglePause);

  s2ChartButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.s2ChartMode = btn.dataset.mode;
      s2ChartButtons.forEach((b) => (b.dataset.active = String(b.dataset.mode === state.s2ChartMode)));
      updateS2Legend();
      drawMasterSignalChart();
    });
  });

  resetBenchmarkBtn.addEventListener("click", () => {
    state.benchmarks = createEmptyBenchmarks();
    renderBenchmarkTable();
  });

  exportCsvBtn.addEventListener("click", exportLogsToCsv);

  clearLogBtn.addEventListener("click", () => {
    state.logs = [];
    state.stats = { warnCount: 0, dangerCount: 0, latencySumMs: 0, latencyCount: 0 };
    renderLogTable();
  });

  copySchemaBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(schemaCode.textContent);
      copySchemaBtn.textContent = "Tersalin!";
      setTimeout(() => (copySchemaBtn.textContent = "Salin JSON"), 1400);
    } catch {}
  });

  // Utilities
  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  new ResizeObserver(() => {
    if (!dashboardView.classList.contains("hidden")) renderActiveStageCanvases();
  }).observe(document.body);

  // Animation Loop
  let prevTs = performance.now();
  function loop(now) {
    const dt = Math.min(0.08, (now - prevTs) / 1000);
    prevTs = now;

    if (!dashboardView.classList.contains("hidden")) {
      if (state.sourceMode === "demo") {
        if (!state.paused) stepDemoPhysics(dt);
      } else {
        state.simTime += dt;
        state.sweepAngle = Math.sin(state.simTime * 2.1) * FOV_DEG;

        const watched = state.activeStage === "stage1" ? state.stage1Nodes : [state.masterNode];
        let staleChanged = false;
        watched.forEach((n) => {
          if (n.connStatus === "live" && n.lastArrivalMs > 0 && Date.now() - n.lastArrivalMs > appSettings.staleTimeoutMs) {
            n.connStatus = "stale";
            staleChanged = true;
          }
        });
        if (staleChanged) updateSourceBadge();
      }

      renderActiveStageCanvases();

      if (now - state.lastDomUpdate > 130) {
        state.lastDomUpdate = now;
        updateAllReadouts();
      }
    }

    requestAnimationFrame(loop);
  }

  // Bootstrap
  applyTheme(localStorage.getItem(THEME_STORAGE_KEY) || "dark");
  updateS2Legend();
  updatePathsAndSchema();
  renderBenchmarkTable();
  renderLogTable();
  initFirebaseIfConfigured();

  if (!state.firebaseReady && sessionStorage.getItem(DEMO_SESSION_KEY) === "1") {
    enterDashboard("demo", "demo@lokal");
  }

  requestAnimationFrame(loop);
})();
