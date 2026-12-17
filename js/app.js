(function () {
  "use strict";

  const SABANGAU_STATION = {
    name: "Menara Fluks Gambut Sabangau",
    dms: "2°19'00\" LS, 113°54'00\" BT",
    lat: -2.3167,
    lng: 113.9,
    source: "Hirano dkk. (2012); Taufik dkk. (2022)"
  };

  const REGIONAL_LANDMARKS = [
    {
      name: "Kota Palangka Raya",
      lat: -2.21,
      lng: 113.92,
      role: "Pusat wilayah (±12 km utara stasiun)"
    },
    {
      name: "Sungai Sebangau",
      lat: -2.295,
      lng: 113.955,
      role: "Batas hidrologis timur kubah gambut"
    }
  ];

  const PLAY_SPEEDS = [
    { label: "1x", ms: 220 },
    { label: "2x", ms: 110 },
    { label: "4x", ms: 55 }
  ];

  const state = {
    datasetName: "Kalimantan Tengah",
    isCustomCsv: false,
    parsed: null,
    activeImputeMethod: "linear",
    activeForecastMethod: "linear_reg",
    evalSeed: 2026,
    evalVar: "wt",
    chartVar: "wt",
    chartZoom: "all",
    selectedTimelineIndex: 191,
    imputedRows: [],
    forecastResult: null,
    timelineItems: [],
    evalResult: null,
    riskSummary: null,
    isPlaying: false,
    playTimer: null,
    playSpeedIdx: 0
  };

  let map = null;
  let stationMarker = null;
  let stationZoneCircle = null;
  let tsChart = null;
  let evalChart = null;
  let fcChart = null;

  Chart.defaults.font.family = "'Plus Jakarta Sans', -apple-system, sans-serif";
  Chart.defaults.color = "#71717a";

  function fmt(num, digits = 3) {
    if (num === null || num === undefined || Number.isNaN(num)) return "-";
    return Number(num).toLocaleString("id-ID", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    });
  }

  function renderDotPill(label, dotColor) {
    return `<span class="status-pill"><span class="dot" style="background:${dotColor};"></span>${label}</span>`;
  }

  function switchTab(tabId) {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === tabId);
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === tabId);
    });

    if (tabId === "tab-peta" && map) {
      setTimeout(() => map.invalidateSize(), 60);
    } else if (tabId === "tab-data") {
      renderTimeSeriesSection();
    } else if (tabId === "tab-evaluasi") {
      renderForecastSection();
      renderEvaluationSection();
    }
  }

  async function loadInitialCSV() {
    let csvText = window.DEFAULT_SABANGAU_CSV || "";
    try {
      const resp = await fetch("./data/sabangau.csv", { cache: "no-store" });
      if (resp.ok) {
        csvText = await resp.text();
      }
    } catch (_) {

    }
    ingestCSV(csvText, "Kalimantan Tengah", false);
  }

  function ingestCSV(csvText, sourceLabel, isCustom) {
    const parsed = window.PeatMath.parseSabangauCSV(csvText);
    state.parsed = parsed;
    state.datasetName = sourceLabel;
    state.isCustomCsv = isCustom;
    state.selectedTimelineIndex = parsed.rows.length - 1;

    document.getElementById("datasetSourceLabel").textContent = sourceLabel;
    document.getElementById("btnResetCsv").style.display = isCustom ? "inline-flex" : "none";

    recomputeAll();
  }

  function recomputeAll() {
    const { rows } = state.parsed;

    state.imputedRows = window.PeatMath.buildImputedDataset(rows, state.activeImputeMethod);
    state.evalResult = window.PeatMath.evaluateImputationMethods(rows, 0.1, state.evalSeed);
    state.forecastResult = window.PeatMath.forecastWaterTable(
      state.imputedRows,
      state.activeForecastMethod,
      4,
      14
    );

    state.timelineItems = [
      ...state.imputedRows.map((r) => ({ ...r, isForecast: false })),
      ...state.forecastResult.steps
    ];

    if (state.selectedTimelineIndex >= state.timelineItems.length) {
      state.selectedTimelineIndex = state.imputedRows.length - 1;
    }

    state.riskSummary = window.PeatMath.summarizeRiskDistribution(state.imputedRows);

    renderKPIs();
    setupTimelineControls();
    updateMapAndInspector(false);
    renderRiskMatrixSection();
    renderTimeSeriesSection();
    renderDataTable();
    renderForecastSection();
    renderEvaluationSection();
  }

  function renderKPIs() {
    const { rows, totalMissingCells, totalDaysWithMissing } = state.parsed;
    const best = state.evalResult.overallBest;
    const rs = state.riskSummary;

    document.getElementById("kpiObsCount").textContent = `${rows.length} Hari`;
    document.getElementById("kpiObsSub").textContent = `Hari 1 – ${rows[rows.length - 1].day}`;

    document.getElementById("kpiMissingCount").textContent = `${totalMissingCells} Sel`;
    const missingDaysList = state.parsed.missingDetails.map((d) => `H-${d.day}`).join(", ");
    document.getElementById("kpiMissingSub").textContent =
      totalDaysWithMissing > 0 ? missingDaysList : "Lengkap";

    document.getElementById("kpiBestMethod").textContent = best.shortName;
    document.getElementById("kpiBestSub").textContent =
      `RMSE ${fmt(best.wtRmse, 4)}m · MAPE ${fmt(best.wtMape, 2)}%`;

    document.getElementById("kpiMinWT").textContent = `${fmt(rs.minWT, 3)} m`;
    document.getElementById("kpiCriticalSub").textContent = `Puncak kering Hari ke-${rs.minWTDay}`;
    document.getElementById("kpiCriticalPct").textContent = `${rs.belowThresholdCount}/${rs.total} < -0,40m`;
  }

  function initMap() {
    if (map) return;

    const satelliteBase = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      { maxZoom: 18, attribution: "&copy; Esri" }
    );

    const satelliteLabels = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
      { maxZoom: 18 }
    );

    const satelliteHybrid = L.layerGroup([satelliteBase, satelliteLabels]);

    const topoLayer = L.tileLayer(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
      { maxZoom: 18, attribution: "&copy; Esri" }
    );

    const osmLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: "&copy; OpenStreetMap"
    });

    map = L.map("sabangauMap", {
      center: [SABANGAU_STATION.lat, SABANGAU_STATION.lng],
      zoom: 11,
      layers: [satelliteHybrid],
      zoomControl: true
    });

    L.control
      .layers(
        {
          "Citra Satelit Hutan (Esri Hybrid)": satelliteHybrid,
          "Peta Topografi & Sungai (Esri Topo)": topoLayer,
          "OpenStreetMap": osmLayer
        },
        {},
        { position: "topright" }
      )
      .addTo(map);

    L.control.scale({ metric: true, imperial: false, position: "bottomleft" }).addTo(map);

    stationZoneCircle = L.circle([SABANGAU_STATION.lat, SABANGAU_STATION.lng], {
      radius: 4500,
      color: "#ef4444",
      weight: 1.8,
      fillColor: "#ef4444",
      fillOpacity: 0.18
    }).addTo(map);

    stationMarker = L.marker([SABANGAU_STATION.lat, SABANGAU_STATION.lng], {
      icon: createStationIcon("#ef4444")
    }).addTo(map);

    for (const lm of REGIONAL_LANDMARKS) {
      L.circleMarker([lm.lat, lm.lng], {
        radius: 5,
        color: "#ffffff",
        weight: 2,
        fillColor: "#38bdf8",
        fillOpacity: 1
      })
        .addTo(map)
        .bindPopup(
          `<div class="map-popup">
            <strong style="font-size:12.5px;">${lm.name}</strong>
            <div class="mono" style="font-size:11px;color:#71717a;margin:2px 0 4px;">${lm.lat.toFixed(4)}, ${lm.lng.toFixed(4)}</div>
            <div style="color:#52525b;">${lm.role}</div>
          </div>`
        );
    }
  }

  function createStationIcon(colorHex) {
    return L.divIcon({
      className: "",
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      popupAnchor: [0, -12],
      html: `
        <div class="gis-pin">
          <span class="gis-pin-ring" style="background:${colorHex};"></span>
          <span class="gis-pin-dot" style="background:${colorHex};"></span>
        </div>
      `
    });
  }

  function buildStationPopupHTML(item) {
    const risk = item.risk;
    const methodShort = window.PeatMath.IMPUTATION_METHODS[state.activeImputeMethod].shortName;
    let subtitle = `Hari ke-${item.day}`;
    if (item.isForecast) subtitle += ` · Proyeksi h+${item.h}`;
    else if (item.hasMissing) subtitle += ` · Imputasi ${methodShort}`;

    return `
      <div class="map-popup">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong style="font-size:12.5px;">${SABANGAU_STATION.name}</strong>
          ${renderDotPill(risk.level, risk.color)}
        </div>
        <div style="font-size:11px;color:#71717a;margin-top:3px;">
          <span class="mono">${SABANGAU_STATION.dms}</span> · ${SABANGAU_STATION.source}
        </div>
        <div style="font-size:11.5px;font-weight:600;margin-top:8px;color:#09090b;">${subtitle}</div>
        <div class="map-popup-grid mono">
          <div><small style="color:#71717a;font-family:'Plus Jakarta Sans',sans-serif;font-size:10.5px;">Muka Air</small><br/><strong>${fmt(item.wt, 3)} m</strong></div>
          <div><small style="color:#71717a;font-family:'Plus Jakarta Sans',sans-serif;font-size:10.5px;">Kelembapan</small><br/><strong>${fmt(item.sm, 1)}%</strong></div>
          <div><small style="color:#71717a;font-family:'Plus Jakarta Sans',sans-serif;font-size:10.5px;">Suhu</small><br/><strong>${fmt(item.temp, 1)} °C</strong></div>
          <div><small style="color:#71717a;font-family:'Plus Jakarta Sans',sans-serif;font-size:10.5px;">Hujan</small><br/><strong>${fmt(item.rf, 4)}</strong></div>
        </div>
        <div style="font-size:11.5px;color:#52525b;">
          <strong style="color:#09090b;">Tindakan:</strong> ${risk.recommendation}
        </div>
      </div>
    `;
  }

  function setupTimelineControls() {
    const slider = document.getElementById("daySlider");
    slider.min = 0;
    slider.max = state.timelineItems.length - 1;
    slider.value = state.selectedTimelineIndex;

    const jumps = [{ label: "H-1", idx: 0 }];

    if (state.parsed.missingDetails.length > 0) {
      const g1 = state.parsed.missingDetails[0].day;
      const g1Idx = state.timelineItems.findIndex((x) => x.day === g1);
      if (g1Idx !== -1) jumps.push({ label: `Gap H-${g1}`, idx: g1Idx });

      const gLast = state.parsed.missingDetails[state.parsed.missingDetails.length - 1].day;
      const gLastIdx = state.timelineItems.findIndex((x) => x.day === gLast);
      if (gLastIdx !== -1 && gLastIdx !== g1Idx) {
        jumps.push({ label: `Gap H-${gLast}`, idx: gLastIdx });
      }
    }

    jumps.push({
      label: `H-${state.imputedRows[state.imputedRows.length - 1].day}`,
      idx: state.imputedRows.length - 1
    });
    jumps.push({
      label: `Proyeksi H-${state.timelineItems[state.timelineItems.length - 1].day}`,
      idx: state.timelineItems.length - 1
    });

    const container = document.getElementById("quickJumpContainer");
    container.innerHTML = "";
    for (const jp of jumps) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "jump-btn" + (jp.idx === state.selectedTimelineIndex ? " active" : "");
      btn.textContent = jp.label;
      btn.addEventListener("click", () => {
        stopTimelapse();
        state.selectedTimelineIndex = jp.idx;
        document.getElementById("daySlider").value = jp.idx;
        updateMapAndInspector(true);
        setupTimelineControls();
      });
      container.appendChild(btn);
    }
  }

  function updateMapAndInspector(openPopupNow = false) {
    initMap();
    const item = state.timelineItems[state.selectedTimelineIndex];
    if (!item) return;

    const risk = item.risk;
    const methodShort = window.PeatMath.IMPUTATION_METHODS[state.activeImputeMethod].shortName;

    document.getElementById("selectedDayLabel").textContent = item.isForecast
      ? `Hari ke-${item.day} (h+${item.h})`
      : `Hari ke-${item.day} / ${state.imputedRows.length}`;

    const tagEl = document.getElementById("selectedDayTag");
    tagEl.className = "status-pill";
    if (item.isForecast) {
      tagEl.innerHTML = `<span class="dot" style="background:#0284c7;"></span>Proyeksi`;
    } else if (item.hasMissing) {
      tagEl.innerHTML = `<span class="dot" style="background:#ef4444;"></span>Imputasi ${methodShort}`;
    } else {
      tagEl.textContent = "Sensor Asli";
    }

    stationMarker.setIcon(createStationIcon(risk.color));
    const dynamicRadius = Math.round(2500 + Math.min(1.25, Math.max(0.25, Math.abs(item.wt))) * 2500);
    stationZoneCircle.setRadius(dynamicRadius);
    stationZoneCircle.setStyle({ color: risk.color, fillColor: risk.color });
    stationMarker.bindPopup(buildStationPopupHTML(item), { maxWidth: 295 });

    if (openPopupNow || !stationMarker.isPopupOpen()) {
      stationMarker.openPopup();
    } else {
      stationMarker.setPopupContent(buildStationPopupHTML(item));
    }

    document.getElementById("spotDayTitle").textContent = item.isForecast
      ? `PROYEKSI HARI ${item.day} (H+${item.h})`
      : `HARI KE-${item.day}`;

    const badge = document.getElementById("spotRiskBadge");
    badge.innerHTML = `<span class="dot" style="background:${risk.color};"></span>Risiko ${risk.level}`;

    const deltaWT = item.wt - -0.4;
    document.getElementById("spotWT").textContent = `${fmt(item.wt, 3)} m`;
    document.getElementById("spotWTSub").textContent =
      `${deltaWT >= 0 ? "+" : ""}${fmt(deltaWT, 2)}m vs batas`;

    const pctPos = Math.max(3, Math.min(97, ((item.wt + 1.2) / 1.0667) * 100));
    const thumb = document.getElementById("wtDepthPointer");
    thumb.style.left = `${pctPos}%`;
    thumb.style.background = risk.color;

    document.getElementById("spotSM").textContent = `${fmt(item.sm, 1)}%`;
    document.getElementById("spotTemp").textContent = `${fmt(item.temp, 1)}°C`;
    document.getElementById("spotRf").textContent = fmt(item.rf, 4);

    document.getElementById("spotActionText").textContent = risk.recommendation;

    const c = state.riskSummary.counts;
    const tot = state.riskSummary.total || 1;
    document.getElementById("riskSegBar").innerHTML = `
      ${c.Rendah ? `<div style="width:${(c.Rendah / tot) * 100}%;background:#10b981;"></div>` : ""}
      ${c.Sedang ? `<div style="width:${(c.Sedang / tot) * 100}%;background:#f59e0b;"></div>` : ""}
      ${c.Tinggi ? `<div style="width:${(c.Tinggi / tot) * 100}%;background:#f97316;"></div>` : ""}
      ${c.Ekstrem ? `<div style="width:${(c.Ekstrem / tot) * 100}%;background:#ef4444;"></div>` : ""}
    `;

    document.getElementById("riskDistSummary").innerHTML = `
      <div><span style="display:inline-flex;align-items:center;gap:4px;color:#52525b;"><span class="dot" style="background:#10b981;"></span>Rendah</span><br/><strong class="mono">${c.Rendah}</strong></div>
      <div><span style="display:inline-flex;align-items:center;gap:4px;color:#52525b;"><span class="dot" style="background:#f59e0b;"></span>Sedang</span><br/><strong class="mono">${c.Sedang}</strong></div>
      <div><span style="display:inline-flex;align-items:center;gap:4px;color:#52525b;"><span class="dot" style="background:#f97316;"></span>Tinggi</span><br/><strong class="mono">${c.Tinggi}</strong></div>
      <div><span style="display:inline-flex;align-items:center;gap:4px;color:#52525b;"><span class="dot" style="background:#ef4444;"></span>Ekstrem</span><br/><strong class="mono">${c.Ekstrem}</strong></div>
    `;
  }

  function renderRiskMatrixSection() {
    const classes = Object.values(window.PeatMath.RISK_CLASSES);
    const counts = state.riskSummary.counts;

    document.getElementById("riskRulesGrid").innerHTML = classes
      .map((c) => {
        const nDays = counts[c.level] || 0;
        return `
          <div class="bento-cell">
            <div class="bento-cell-head">
              <span class="bento-level">
                <span class="dot" style="background:${c.color};"></span>${c.level}
              </span>
              <span class="mono" style="font-size:11.5px;color:var(--ink-muted);">${nDays} hari</span>
            </div>
            <code class="code-chip mono">${c.ruleText}</code>
            <p class="bento-desc">${c.recommendation}</p>
          </div>
        `;
      })
      .join("");
  }

  function renderTimeSeriesSection() {
    const varMeta = window.PeatMath.VARIABLES.find((v) => v.key === state.chartVar);
    const methodMeta = window.PeatMath.IMPUTATION_METHODS[state.activeImputeMethod];

    let sliceRows = state.imputedRows;
    if (state.chartZoom === "gap_114") {
      sliceRows = state.imputedRows.filter((r) => r.day >= 102 && r.day <= 128);
    } else if (state.chartZoom === "gap_145") {
      sliceRows = state.imputedRows.filter((r) => r.day >= 135 && r.day <= 156);
    }

    const labels = sliceRows.map((r) => `H-${r.day}`);
    const rawData = sliceRows.map((r) => r.raw[varMeta.key]);
    const imputedOverlay = sliceRows.map((r, i) => {
      const isMissingHere = r.raw[varMeta.key] === null;
      const prevMissing = i > 0 && sliceRows[i - 1].raw[varMeta.key] === null;
      const nextMissing = i < sliceRows.length - 1 && sliceRows[i + 1].raw[varMeta.key] === null;
      return isMissingHere || prevMissing || nextMissing ? r[varMeta.key] : null;
    });

    const missingPoints = sliceRows.map((r) =>
      r.raw[varMeta.key] === null ? r[varMeta.key] : null
    );

    const datasets = [
      {
        label: "Sensor Asli",
        data: rawData,
        borderColor: "#1b4332",
        backgroundColor: "rgba(27, 67, 50, 0.06)",
        borderWidth: 1.85,
        pointRadius: sliceRows.length > 50 ? 0 : 3,
        pointHoverRadius: 4,
        spanGaps: false,
        tension: 0.15
      },
      {
        label: `Imputasi (${methodMeta.shortName})`,
        data: imputedOverlay,
        borderColor: "#ef4444",
        borderDash: [4, 3],
        borderWidth: 2,
        pointRadius: 0,
        spanGaps: true,
        tension: 0.15
      },
      {
        label: "Titik Kosong",
        data: missingPoints,
        borderColor: "#ffffff",
        borderWidth: 1.5,
        backgroundColor: "#ef4444",
        pointRadius: 5,
        pointHoverRadius: 6.5,
        showLine: false
      }
    ];

    if (varMeta.key === "wt") {
      datasets.push({
        label: "Ambang -0,40 m",
        data: sliceRows.map(() => -0.4),
        borderColor: "#d97706",
        borderDash: [5, 5],
        borderWidth: 1.35,
        pointRadius: 0
      });
    }

    const ctx = document.getElementById("timeSeriesChart").getContext("2d");
    if (tsChart) tsChart.destroy();

    tsChart = new Chart(ctx, {
      type: "line",
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: {
            align: "end",
            labels: { color: "#18181b", boxWidth: 12, usePointStyle: true, font: { size: 12, weight: "500" } }
          }
        },
        scales: {
          x: { ticks: { color: "#71717a", maxTicksLimit: 16 }, grid: { display: false } },
          y: {
            title: { display: true, text: `${varMeta.label} (${varMeta.unit})`, color: "#71717a" },
            ticks: { color: "#71717a" },
            grid: { color: "#f4f4f5" },
            border: { display: false }
          }
        }
      }
    });

    const mb = state.parsed.missingByVar;
    const parts = [];
    if (mb.wt.length) parts.push(`WT (H-${mb.wt.join(", ")})`);
    if (mb.sm.length) parts.push(`SM (H-${mb.sm.join(", ")})`);
    if (mb.rf.length) parts.push(`Hujan (H-${mb.rf.join(", ")})`);
    if (mb.temp.length) parts.push(`Suhu (H-${mb.temp.join(", ")})`);

    document.getElementById("missingSummaryBanner").innerHTML =
      parts.length > 0
        ? `<span>Titik kosong: <strong style="color:var(--ink);">${parts.join(" · ")}</strong></span>
           <span class="status-pill status-pill-subtle">${state.parsed.totalMissingCells} sel diisi (${methodMeta.shortName})</span>`
        : "<span>Seluruh data terisi lengkap.</span>";
  }

  function renderDataTable() {
    const filterVal = document.getElementById("tableFilterSelect").value;
    const dayQuery = document.getElementById("tableSearchDay").value.trim();

    const filtered = state.imputedRows.filter((r) => {
      if (filterVal === "missing" && !r.hasMissing) return false;
      if (["Rendah", "Sedang", "Tinggi", "Ekstrem"].includes(filterVal) && r.risk.level !== filterVal) {
        return false;
      }
      if (dayQuery !== "" && !String(r.day).includes(dayQuery)) return false;
      return true;
    });

    document.getElementById("tableRowCount").textContent = `${filtered.length} dari ${state.imputedRows.length} baris`;

    const tbody = document.getElementById("dataTableBody");
    const cellFmt = (rawVal, impVal, digits) =>
      rawVal === null
        ? `<span class="imputed-val" title="Hasil imputasi">${fmt(impVal, digits)}*</span>`
        : fmt(rawVal, digits);

    tbody.innerHTML = filtered
      .map((r) => {
        const risk = r.risk;
        const statusCell = r.hasMissing
          ? `<span class="status-pill status-pill-subtle" style="font-family:'Plus Jakarta Sans',sans-serif;"><span class="dot" style="background:#ef4444;"></span>Imputasi (${r.missingVars.length})</span>`
          : `<span style="color:var(--ink-muted);font-family:'Plus Jakarta Sans',sans-serif;">Sensor</span>`;

        return `
          <tr class="${r.hasMissing ? "missing-row" : ""}" style="cursor:pointer;" data-day="${r.day}">
            <td>H-${r.day}</td>
            <td>${statusCell}</td>
            <td>${cellFmt(r.raw.wt, r.wt, 4)}</td>
            <td>${cellFmt(r.raw.sm, r.sm, 2)}</td>
            <td>${cellFmt(r.raw.temp, r.temp, 1)}</td>
            <td>${cellFmt(r.raw.rf, r.rf, 5)}</td>
            <td style="font-family:'Plus Jakarta Sans',sans-serif;">
              ${renderDotPill(risk.level, risk.color)}
            </td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("tr[data-day]").forEach((tr) => {
      tr.addEventListener("click", () => {
        const dayNum = Number(tr.getAttribute("data-day"));
        const idx = state.timelineItems.findIndex((x) => !x.isForecast && x.day === dayNum);
        if (idx !== -1) {
          stopTimelapse();
          state.selectedTimelineIndex = idx;
          document.getElementById("daySlider").value = idx;
          switchTab("tab-peta");
          updateMapAndInspector(true);
        }
      });
    });
  }

  function renderForecastSection() {
    const fc = state.forecastResult;
    const historyTail = state.imputedRows.slice(-24);

    const combinedLabels = [
      ...historyTail.map((r) => `H-${r.day}`),
      ...fc.steps.map((s) => `H-${s.day} (+${s.h})`)
    ];

    const histData = [...historyTail.map((r) => r.wt), ...fc.steps.map(() => null)];
    const projData = [
      ...historyTail.slice(0, -1).map(() => null),
      historyTail[historyTail.length - 1].wt,
      ...fc.steps.map((s) => s.wt)
    ];

    const ctx = document.getElementById("forecastChart").getContext("2d");
    if (fcChart) fcChart.destroy();

    fcChart = new Chart(ctx, {
      type: "line",
      data: {
        labels: combinedLabels,
        datasets: [
          {
            label: "24 Hari Terakhir",
            data: histData,
            borderColor: "#18181b",
            borderWidth: 1.8,
            pointRadius: 2,
            tension: 0.15
          },
          {
            label: `Proyeksi (${fc.details.methodName})`,
            data: projData,
            borderColor: "#0284c7",
            borderDash: [4, 3],
            borderWidth: 2,
            pointRadius: 4,
            pointBackgroundColor: "#0284c7",
            tension: 0.15
          },
          {
            label: "Batas -0,40 m",
            data: combinedLabels.map(() => -0.4),
            borderColor: "#a1a1aa",
            borderDash: [5, 5],
            borderWidth: 1.2,
            pointRadius: 0
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { align: "end", labels: { color: "#18181b", boxWidth: 12, usePointStyle: true, font: { size: 12, weight: "500" } } }
        },
        scales: {
          x: { ticks: { color: "#71717a" }, grid: { display: false } },
          y: {
            title: { display: true, text: "Muka Air Tanah (m)", color: "#71717a" },
            ticks: { color: "#71717a" },
            grid: { color: "#f4f4f5" },
            border: { display: false }
          }
        }
      }
    });

    document.getElementById("forecastCardsContainer").innerHTML = fc.steps
      .map((s) => {
        const risk = s.risk;
        return `
          <div class="bento-cell">
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--ink-muted);">
              <span>Hari ke-${s.day}</span>
              <span class="mono">h+${s.h}</span>
            </div>
            <div class="kpi-val mono">${fmt(s.wt, 4)} m</div>
            <div>${renderDotPill(risk.level, risk.color)}</div>
          </div>
        `;
      })
      .join("");

    document.getElementById("forecastRationaleText").innerHTML =
      `<span><strong style="color:var(--ink);">Alasan metode:</strong> ${fc.details.rationale}</span>`;
  }

  function renderEvaluationSection() {
    const ev = state.evalResult;
    const varBlock = ev.byVariable[state.evalVar];
    const methodIds = Object.keys(window.PeatMath.IMPUTATION_METHODS);

    document.getElementById("evalSeedLabel").textContent =
      `Seed ${ev.seed} · ${varBlock.maskedCount} titik uji`;

    const bestMethodMeta = window.PeatMath.IMPUTATION_METHODS[varBlock.bestMethodId];
    const bestMetric = varBlock.metrics[varBlock.bestMethodId];

    const sortedMethods = methodIds.slice().sort(
      (a, b) => varBlock.metrics[a].rmse - varBlock.metrics[b].rmse
    );

    document.getElementById("evalTableBody").innerHTML = sortedMethods
      .map((mId, rankIdx) => {
        const mMeta = window.PeatMath.IMPUTATION_METHODS[mId];
        const mVal = varBlock.metrics[mId];
        const wtM = ev.byVariable.wt.metrics[mId];
        const isTop = rankIdx === 0;
        return `
          <tr>
            <td style="font-family:'Plus Jakarta Sans',sans-serif;">
              <strong style="color:var(--ink);">${mMeta.shortName}</strong>
              ${isTop ? '<span class="status-pill status-pill-subtle" style="margin-left:6px;height:20px;font-size:10.5px;">Terbaik</span>' : ""}
            </td>
            <td>${fmt(mVal.rmse, 5)} ${varBlock.variable.unit}</td>
            <td>${mVal.mape !== null ? `${fmt(mVal.mape, 3)}%` : "N/A"}</td>
            <td>${fmt(wtM.rmse, 5)}m / ${fmt(wtM.mape, 2)}%</td>
          </tr>
        `;
      })
      .join("");

    document.getElementById("evalWinnerBanner").innerHTML =
      `<span>Metode terbaik (${varBlock.variable.label}): <strong style="color:var(--ink);">${bestMethodMeta.shortName}</strong> — RMSE ${fmt(bestMetric.rmse, 5)} ${varBlock.variable.unit}${bestMetric.mape !== null ? `, MAPE ${fmt(bestMetric.mape, 3)}%` : ""}</span>
       <span class="mono" style="font-size:11.5px;color:var(--ink-muted);">Sampel H: ${varBlock.maskedDays.join(", ")}</span>`;

    const ctx = document.getElementById("evalBarChart").getContext("2d");
    if (evalChart) evalChart.destroy();

    evalChart = new Chart(ctx, {
      type: "bar",
      data: {
        labels: sortedMethods.map((id) => window.PeatMath.IMPUTATION_METHODS[id].shortName),
        datasets: [
          {
            label: `RMSE (${varBlock.variable.unit})`,
            data: sortedMethods.map((id) => varBlock.metrics[id].rmse),
            backgroundColor: sortedMethods.map((_, i) => (i === 0 ? "#1b4332" : "#d8e0db")),
            borderRadius: 4,
            barThickness: 24
          }
        ]
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { beginAtZero: true, ticks: { color: "#6e7d74" }, grid: { color: "#edf2ef" }, border: { display: false } },
          y: { ticks: { color: "#111b15", font: { weight: "600" } }, grid: { display: false }, border: { display: false } }
        }
      }
    });
  }

  function exportResultsToCSV() {
    const methodShort = window.PeatMath.IMPUTATION_METHODS[state.activeImputeMethod].shortName;
    const header = [
      "Day",
      "Type",
      "Was_Missing",
      "Method",
      "Temperature_C",
      "Water_Table_m",
      "Soil_Moisture_pct",
      "Rainfall_m",
      "Risk_Class",
      "Recommendation"
    ];

    const lines = [header.join(",")];
    for (const r of state.imputedRows) {
      lines.push(
        [
          r.day,
          "Observed",
          r.hasMissing ? "Yes" : "No",
          r.hasMissing ? `"${methodShort}"` : "Original",
          r.temp.toFixed(2),
          r.wt.toFixed(6),
          r.sm.toFixed(4),
          r.rf.toFixed(6),
          r.risk.level,
          `"${r.risk.recommendation}"`
        ].join(",")
      );
    }

    for (const s of state.forecastResult.steps) {
      lines.push(
        [
          s.day,
          `Forecast_h+${s.h}`,
          "N/A",
          `"${state.forecastResult.details.methodName}"`,
          s.temp.toFixed(2),
          s.wt.toFixed(6),
          s.sm.toFixed(4),
          s.rf.toFixed(6),
          s.risk.level,
          `"${s.risk.recommendation}"`
        ].join(",")
      );
    }

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sabangau_hasil_${state.activeImputeMethod}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function stopTimelapse() {
    if (state.playTimer) {
      clearInterval(state.playTimer);
      state.playTimer = null;
    }
    state.isPlaying = false;
    const btn = document.getElementById("btnPlayTimelapse");
    const lbl = document.getElementById("playBtnLabel");
    const svg = document.getElementById("iconPlaySvg");
    if (btn) btn.classList.remove("playing");
    if (lbl) lbl.textContent = "Putar";
    if (svg) svg.innerHTML = '<polygon points="5 3 19 12 5 21 5 3"></polygon>';
  }

  function startTimelapse() {
    stopTimelapse();
    if (state.selectedTimelineIndex >= state.imputedRows.length - 1) {
      state.selectedTimelineIndex = 0;
      document.getElementById("daySlider").value = 0;
      updateMapAndInspector(false);
    }

    state.isPlaying = true;
    const btn = document.getElementById("btnPlayTimelapse");
    const lbl = document.getElementById("playBtnLabel");
    const svg = document.getElementById("iconPlaySvg");
    btn.classList.add("playing");
    lbl.textContent = "Jeda";
    svg.innerHTML = '<rect x="6" y="4" width="4" height="16"></rect><rect x="14" y="4" width="4" height="16"></rect>';

    const intervalMs = PLAY_SPEEDS[state.playSpeedIdx].ms;
    state.playTimer = setInterval(() => {
      if (state.selectedTimelineIndex < state.timelineItems.length - 1) {
        state.selectedTimelineIndex++;
        document.getElementById("daySlider").value = state.selectedTimelineIndex;
        updateMapAndInspector(false);
        setupTimelineControls();
      } else {
        stopTimelapse();
        setupTimelineControls();
      }
    }, intervalMs);
  }

  function toggleTimelapse() {
    if (state.isPlaying) {
      stopTimelapse();
    } else {
      startTimelapse();
    }
  }

  function cyclePlaySpeed() {
    state.playSpeedIdx = (state.playSpeedIdx + 1) % PLAY_SPEEDS.length;
    document.getElementById("btnPlaySpeed").textContent = PLAY_SPEEDS[state.playSpeedIdx].label;
    if (state.isPlaying) {
      startTimelapse();
    }
  }

  function bindEvents() {
    document.getElementById("btnPlayTimelapse").addEventListener("click", toggleTimelapse);
    document.getElementById("btnPlaySpeed").addEventListener("click", cyclePlaySpeed);

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        stopTimelapse();
        switchTab(btn.getAttribute("data-tab"));
      });
    });

    const syncImputeMethod = (newMethod) => {
      state.activeImputeMethod = newMethod;
      document.getElementById("mapImputeSelect").value = newMethod;
      document.getElementById("w12ImputeSelect").value = newMethod;
      recomputeAll();
    };

    document.getElementById("mapImputeSelect").addEventListener("change", (e) =>
      syncImputeMethod(e.target.value)
    );
    document.getElementById("w12ImputeSelect").addEventListener("change", (e) =>
      syncImputeMethod(e.target.value)
    );

    document.getElementById("daySlider").addEventListener("input", (e) => {
      stopTimelapse();
      state.selectedTimelineIndex = Number(e.target.value);
      updateMapAndInspector(false);
    });

    document.getElementById("btnPrevDay").addEventListener("click", () => {
      stopTimelapse();
      if (state.selectedTimelineIndex > 0) {
        state.selectedTimelineIndex--;
        document.getElementById("daySlider").value = state.selectedTimelineIndex;
        updateMapAndInspector(true);
      }
    });

    document.getElementById("btnNextDay").addEventListener("click", () => {
      stopTimelapse();
      if (state.selectedTimelineIndex < state.timelineItems.length - 1) {
        state.selectedTimelineIndex++;
        document.getElementById("daySlider").value = state.selectedTimelineIndex;
        updateMapAndInspector(true);
      }
    });

    document.getElementById("btnCenterStation").addEventListener("click", () => {
      if (map) {
        map.setView([SABANGAU_STATION.lat, SABANGAU_STATION.lng], 11);
        stationMarker.openPopup();
      }
    });

    document.getElementById("w12VarSelect").addEventListener("change", (e) => {
      state.chartVar = e.target.value;
      renderTimeSeriesSection();
    });

    document.getElementById("w12ZoomSelect").addEventListener("change", (e) => {
      state.chartZoom = e.target.value;
      renderTimeSeriesSection();
    });

    document.getElementById("tableFilterSelect").addEventListener("change", renderDataTable);
    document.getElementById("tableSearchDay").addEventListener("input", renderDataTable);

    document.getElementById("evalVarSelect").addEventListener("change", (e) => {
      state.evalVar = e.target.value;
      renderEvaluationSection();
    });

    document.getElementById("btnReseedEval").addEventListener("click", () => {
      state.evalSeed = Math.floor(1000 + Math.random() * 9000);
      state.evalResult = window.PeatMath.evaluateImputationMethods(
        state.parsed.rows,
        0.1,
        state.evalSeed
      );
      renderKPIs();
      renderEvaluationSection();
    });

    document.getElementById("btnDefaultSeed").addEventListener("click", () => {
      state.evalSeed = 2026;
      state.evalResult = window.PeatMath.evaluateImputationMethods(state.parsed.rows, 0.1, 2026);
      renderKPIs();
      renderEvaluationSection();
    });

    document.getElementById("btnCopyEvalMd").addEventListener("click", () => {
      const ev = state.evalResult;
      const lines = [
        "| No | Metode Imputasi | RMSE WT (m) | MAPE WT (%) | RMSE SM (%) | MAPE SM (%) | RMSE Suhu (C) | MAPE Suhu (%) | RMSE Hujan |",
        "| :-: | :--- | :-: | :-: | :-: | :-: | :-: | :-: | :-: |"
      ];
      ev.summaryByMethod.forEach((s, i) => {
        lines.push(
          `| ${i + 1} | ${s.shortName} | ${s.wtRmse.toFixed(5)} | ${s.wtMape.toFixed(3)}% | ${s.smRmse.toFixed(4)} | ${s.smMape.toFixed(3)}% | ${s.tempRmse.toFixed(4)} | ${s.tempMape.toFixed(3)}% | ${s.rfRmse.toFixed(5)} |`
        );
      });
      navigator.clipboard.writeText(lines.join("\n")).then(() => {
        const btn = document.getElementById("btnCopyEvalMd");
        const old = btn.textContent;
        btn.textContent = "Tersalin";
        setTimeout(() => (btn.textContent = old), 1800);
      });
    });

    document.getElementById("forecastMethodSelect").addEventListener("change", (e) => {
      state.activeForecastMethod = e.target.value;
      recomputeAll();
    });

    document.getElementById("btnUploadCsv").addEventListener("click", () => {
      document.getElementById("csvFileInput").click();
    });

    document.getElementById("csvFileInput").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          ingestCSV(String(ev.target.result), `CSV: ${file.name}`, true);
        } catch (err) {
          alert("Format CSV tidak sesuai: " + err.message);
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });

    document.getElementById("btnResetCsv").addEventListener("click", loadInitialCSV);
    document.getElementById("btnExportCsv").addEventListener("click", exportResultsToCSV);
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindEvents();
    loadInitialCSV();
  });
})();
