(function (global) {
  "use strict";

  const VARIABLES = [
    { key: "wt", csvCol: "Water Table", label: "Muka Air Tanah (WT)", unit: "m", decimals: 4, clampMinZero: false },
    { key: "sm", csvCol: "Soil Moisture", label: "Kelembapan Tanah (SM)", unit: "%", decimals: 2, clampMinZero: true },
    { key: "temp", csvCol: "Temperature", label: "Suhu Permukaan (Temp)", unit: "°C", decimals: 2, clampMinZero: false },
    { key: "rf", csvCol: "Rainfall", label: "Curah Hujan (Rf)", unit: "m/hari", decimals: 5, clampMinZero: true }
  ];

  const IMPUTATION_METHODS = {
    linear: {
      id: "linear",
      name: "Interpolasi Linier (Wajib)",
      shortName: "Interpolasi Linier",
      ref: "Syam'ani (2025) Bab III.H (konsep interp1d) & baseline peatfr"
    },
    spline: {
      id: "spline",
      name: "Natural Cubic Spline",
      shortName: "Cubic Spline",
      ref: "Baseline paket R peatfr (Mahdiyasa et al., 2025)"
    },
    knn: {
      id: "knn",
      name: "k-NN Temporal (k = 4)",
      shortName: "k-NN (k=4)",
      ref: "Baseline paket R peatfr (pembobotan jarak waktu terbalik)"
    },
    ma: {
      id: "ma",
      name: "Rata-Rata Bergerak (w = ±3)",
      shortName: "Rata-Rata Bergerak",
      ref: "Pemulusan jendela bergerak terpusat (Centered Moving Average)"
    }
  };

  const RISK_CLASSES = {
    Rendah: {
      level: "Rendah",
      order: 1,
      color: "#10b981",
      ruleText: "WT >= -0,40 m",
      conditionDesc: "Sesuai baku mutu PP No. 57/2016; gambut masih basah.",
      recommendation: "Jaga tinggi air di sekat kanal dan lakukan pengecekan rutin mingguan."
    },
    Sedang: {
      level: "Sedang",
      order: 2,
      color: "#f59e0b",
      ruleText: "-0,65 m <= WT < -0,40 m dan SM >= 48%",
      conditionDesc: "Melewati batas -0,40 m; permukaan gambut mulai mengering.",
      recommendation: "Tutup pintu air sekat kanal, perketat patroli area tepi, dan cek kondisi sumur bor."
    },
    Tinggi: {
      level: "Tinggi",
      order: 3,
      color: "#f97316",
      ruleText: "(-0,90 m <= WT < -0,65 m dan SM >= 48%) atau (-0,65 m <= WT < -0,40 m dan SM < 48%)",
      conditionDesc: "Muka air turun cukup dalam; lapisan organik atas mudah terbakar.",
      recommendation: "Mulai pembasahan lahan (rewetting) dari sumur bor, siagakan regu pemadam, dan larang pembakaran."
    },
    Ekstrem: {
      level: "Ekstrem",
      order: 4,
      color: "#ef4444",
      ruleText: "WT < -0,90 m atau (WT < -0,65 m dan SM < 48%)",
      conditionDesc: "Kekeringan gambut dalam; rawan kebakaran bawah permukaan.",
      recommendation: "Operasikan pompa pembasahan secara penuh di titik rawan, patroli harian bersama BPBD/KPH, dan siapkan sekat bakar basah."
    }
  };

  function splitCSVLine(line) {
    const cells = [];
    let current = "";
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === "," && !inQuotes) {
        cells.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  }

  function parseLocaleNumber(raw) {
    if (raw === undefined || raw === null) return null;
    const cleaned = String(raw).replace(/^"|"$/g, "").trim();
    if (cleaned === "" || cleaned.toLowerCase() === "na" || cleaned.toLowerCase() === "nan" || cleaned.toLowerCase() === "null") {
      return null;
    }
    const normalized = cleaned.replace(",", ".");
    const num = Number(normalized);
    return Number.isFinite(num) ? num : null;
  }

  function parseSabangauCSV(csvText) {
    const lines = csvText
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n")
      .filter((l) => l.trim().length > 0);

    if (lines.length < 2) {
      throw new Error("File CSV kosong atau tidak memiliki baris data.");
    }

    const headerCells = splitCSVLine(lines[0]).map((h) => h.replace(/^"|"$/g, "").trim().toLowerCase());
    const findIdx = (patterns) =>
      headerCells.findIndex((h) => patterns.some((p) => h.includes(p)));

    const idxDay = findIdx(["day", "hari", "no"]);
    const idxTemp = findIdx(["temp", "suhu"]);
    const idxWT = findIdx(["water table", "wt", "muka air"]);
    const idxSM = findIdx(["soil moisture", "sm", "kelembapan"]);
    const idxRf = findIdx(["rainfall", "rf", "hujan"]);

    if (idxWT === -1 || idxSM === -1 || idxTemp === -1 || idxRf === -1) {
      throw new Error("Header kolom wajib memuat Temperature, Water Table, Soil Moisture, dan Rainfall.");
    }

    const rows = [];
    const missingDetails = [];
    const missingByVar = { wt: [], sm: [], temp: [], rf: [] };

    for (let i = 1; i < lines.length; i++) {
      const cells = splitCSVLine(lines[i]);
      const dayVal = idxDay !== -1 ? parseLocaleNumber(cells[idxDay]) : i;
      const day = dayVal !== null ? Math.round(dayVal) : i;

      const row = {
        index: rows.length,
        day,
        temp: parseLocaleNumber(cells[idxTemp]),
        wt: parseLocaleNumber(cells[idxWT]),
        sm: parseLocaleNumber(cells[idxSM]),
        rf: parseLocaleNumber(cells[idxRf])
      };

      const missingVars = [];
      for (const v of VARIABLES) {
        if (row[v.key] === null) {
          missingVars.push(v.label);
          missingByVar[v.key].push(day);
        }
      }
      row.hasMissing = missingVars.length > 0;
      row.missingVars = missingVars;

      if (row.hasMissing) {
        missingDetails.push({ day, missingVars });
      }
      rows.push(row);
    }

    const totalMissingCells =
      missingByVar.wt.length +
      missingByVar.sm.length +
      missingByVar.temp.length +
      missingByVar.rf.length;

    return {
      rows,
      missingDetails,
      missingByVar,
      totalMissingCells,
      totalDaysWithMissing: missingDetails.length
    };
  }

  function imputeLinear(series, clampMinZero = false) {
    const n = series.length;
    const out = series.slice();

    for (let i = 0; i < n; i++) {
      if (out[i] !== null) continue;

      let left = i - 1;
      while (left >= 0 && series[left] === null) left--;

      let right = i + 1;
      while (right < n && series[right] === null) right++;

      let val = 0;
      if (left >= 0 && right < n) {
        const ratio = (i - left) / (right - left);
        val = series[left] + ratio * (series[right] - series[left]);
      } else if (left >= 0) {
        val = series[left];
      } else if (right < n) {
        val = series[right];
      }

      out[i] = clampMinZero ? Math.max(0, val) : val;
    }
    return out;
  }

  function imputeCubicSpline(series, clampMinZero = false) {
    const n = series.length;
    const xs = [];
    const ys = [];

    for (let i = 0; i < n; i++) {
      if (series[i] !== null) {
        xs.push(i);
        ys.push(series[i]);
      }
    }

    if (xs.length < 3) {
      return imputeLinear(series, clampMinZero);
    }

    const m = xs.length;
    const h = new Array(m - 1);
    for (let i = 0; i < m - 1; i++) {
      h[i] = xs[i + 1] - xs[i];
    }

    const alpha = new Array(m).fill(0);
    for (let i = 1; i < m - 1; i++) {
      alpha[i] =
        (3 / h[i]) * (ys[i + 1] - ys[i]) -
        (3 / h[i - 1]) * (ys[i] - ys[i - 1]);
    }

    const l = new Array(m).fill(1);
    const mu = new Array(m).fill(0);
    const z = new Array(m).fill(0);

    for (let i = 1; i < m - 1; i++) {
      l[i] = 2 * (xs[i + 1] - xs[i - 1]) - h[i - 1] * mu[i - 1];
      mu[i] = h[i] / l[i];
      z[i] = (alpha[i] - h[i - 1] * z[i - 1]) / l[i];
    }

    const c = new Array(m).fill(0);
    const b = new Array(m - 1).fill(0);
    const d = new Array(m - 1).fill(0);

    for (let j = m - 2; j >= 0; j--) {
      c[j] = z[j] - mu[j] * c[j + 1];
      b[j] = (ys[j + 1] - ys[j]) / h[j] - (h[j] * (c[j + 1] + 2 * c[j])) / 3;
      d[j] = (c[j + 1] - c[j]) / (3 * h[j]);
    }

    const out = series.slice();
    for (let i = 0; i < n; i++) {
      if (out[i] !== null) continue;

      let val;
      if (i <= xs[0]) {
        val = ys[0];
      } else if (i >= xs[m - 1]) {
        val = ys[m - 1];
      } else {
        let lo = 0;
        let hi = m - 2;
        let seg = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (xs[mid] <= i && i <= xs[mid + 1]) {
            seg = mid;
            break;
          } else if (i < xs[mid]) {
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        const dx = i - xs[seg];
        val = ys[seg] + b[seg] * dx + c[seg] * dx * dx + d[seg] * dx * dx * dx;
      }

      out[i] = clampMinZero ? Math.max(0, val) : val;
    }
    return out;
  }

  function imputeKNN(series, clampMinZero = false, k = 4) {
    const n = series.length;
    const known = [];
    for (let i = 0; i < n; i++) {
      if (series[i] !== null) {
        known.push({ idx: i, val: series[i] });
      }
    }
    if (known.length === 0) return new Array(n).fill(0);

    const out = series.slice();
    for (let i = 0; i < n; i++) {
      if (out[i] !== null) continue;

      const neighbors = known
        .map((pt) => ({ dist: Math.abs(pt.idx - i), val: pt.val }))
        .sort((a, b) => a.dist - b.dist)
        .slice(0, k);

      let weightedSum = 0;
      let weightTotal = 0;
      for (const nb of neighbors) {
        const w = 1 / Math.max(nb.dist, 1e-6);
        weightedSum += w * nb.val;
        weightTotal += w;
      }
      const val = weightTotal > 0 ? weightedSum / weightTotal : neighbors[0].val;
      out[i] = clampMinZero ? Math.max(0, val) : val;
    }
    return out;
  }

  function imputeMovingAverage(series, clampMinZero = false, halfWindow = 3) {
    const n = series.length;
    const out = series.slice();

    for (let i = 0; i < n; i++) {
      if (out[i] !== null) continue;

      let radius = halfWindow;
      let validVals = [];
      while (validVals.length === 0 && radius < n) {
        const start = Math.max(0, i - radius);
        const end = Math.min(n - 1, i + radius);
        for (let j = start; j <= end; j++) {
          if (series[j] !== null) validVals.push(series[j]);
        }
        radius += 2;
      }

      const val =
        validVals.length > 0
          ? validVals.reduce((acc, v) => acc + v, 0) / validVals.length
          : 0;
      out[i] = clampMinZero ? Math.max(0, val) : val;
    }
    return out;
  }

  function runImputationById(methodId, series, clampMinZero = false) {
    switch (methodId) {
      case "linear":
        return imputeLinear(series, clampMinZero);
      case "spline":
        return imputeCubicSpline(series, clampMinZero);
      case "knn":
        return imputeKNN(series, clampMinZero, 4);
      case "ma":
        return imputeMovingAverage(series, clampMinZero, 3);
      default:
        return imputeLinear(series, clampMinZero);
    }
  }

  function buildImputedDataset(rows, methodId) {
    const imputedCols = {};
    for (const v of VARIABLES) {
      const rawSeries = rows.map((r) => r[v.key]);
      imputedCols[v.key] = runImputationById(methodId, rawSeries, v.clampMinZero);
    }

    return rows.map((r, idx) => {
      const wt = imputedCols.wt[idx];
      const sm = imputedCols.sm[idx];
      const temp = imputedCols.temp[idx];
      const rf = imputedCols.rf[idx];
      const risk = classifyFireRisk(wt, sm, rf);

      return {
        ...r,
        raw: { wt: r.wt, sm: r.sm, temp: r.temp, rf: r.rf },
        wt,
        sm,
        temp,
        rf,
        risk
      };
    });
  }

  function createSeededRandom(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function evaluateImputationMethods(rows, maskRatio = 0.1, seed = 2026) {
    const rng = createSeededRandom(seed);
    const methodIds = Object.keys(IMPUTATION_METHODS);
    const byVariable = {};

    for (const v of VARIABLES) {
      const original = rows.map((r) => r[v.key]);
      const candidateIndices = [];
      for (let i = 1; i < original.length - 1; i++) {
        if (original[i] !== null) candidateIndices.push(i);
      }

      const maskCount = Math.max(1, Math.round(original.filter((x) => x !== null).length * maskRatio));
      const shuffled = candidateIndices.slice();
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = shuffled[i];
        shuffled[i] = shuffled[j];
        shuffled[j] = tmp;
      }
      const maskedIndices = shuffled.slice(0, Math.min(maskCount, shuffled.length)).sort((a, b) => a - b);

      const maskedSeries = original.slice();
      for (const idx of maskedIndices) {
        maskedSeries[idx] = null;
      }

      const metrics = {};
      for (const mId of methodIds) {
        const predicted = runImputationById(mId, maskedSeries, v.clampMinZero);
        let sqErrSum = 0;
        let apeSum = 0;
        let nonZeroCount = 0;

        for (const idx of maskedIndices) {
          const actual = original[idx];
          const pred = predicted[idx];
          const err = actual - pred;
          sqErrSum += err * err;

          if (Math.abs(actual) > 1e-9) {
            apeSum += Math.abs(err / actual);
            nonZeroCount++;
          }
        }

        const rmse = Math.sqrt(sqErrSum / maskedIndices.length);
        const mape =
          v.key !== "rf" && nonZeroCount > 0
            ? (apeSum / nonZeroCount) * 100
            : null;

        metrics[mId] = { rmse, mape };
      }

      let bestMethodId = methodIds[0];
      for (const mId of methodIds) {
        if (metrics[mId].rmse < metrics[bestMethodId].rmse) {
          bestMethodId = mId;
        }
      }

      byVariable[v.key] = {
        variable: v,
        maskedCount: maskedIndices.length,
        maskedDays: maskedIndices.map((idx) => rows[idx].day),
        metrics,
        bestMethodId
      };
    }

    const summaryByMethod = methodIds.map((mId) => {
      const wtRmse = byVariable.wt.metrics[mId].rmse;
      const wtMape = byVariable.wt.metrics[mId].mape;
      const avgMape3 =
        (byVariable.wt.metrics[mId].mape +
          byVariable.sm.metrics[mId].mape +
          byVariable.temp.metrics[mId].mape) /
        3;

      return {
        methodId: mId,
        name: IMPUTATION_METHODS[mId].name,
        shortName: IMPUTATION_METHODS[mId].shortName,
        wtRmse,
        wtMape,
        smRmse: byVariable.sm.metrics[mId].rmse,
        smMape: byVariable.sm.metrics[mId].mape,
        tempRmse: byVariable.temp.metrics[mId].rmse,
        tempMape: byVariable.temp.metrics[mId].mape,
        rfRmse: byVariable.rf.metrics[mId].rmse,
        avgMape3
      };
    });

    summaryByMethod.sort((a, b) => a.wtRmse - b.wtRmse);
    const overallBest = summaryByMethod[0];

    return {
      seed,
      maskRatio,
      byVariable,
      summaryByMethod,
      overallBest
    };
  }

  function forecastWaterTable(imputedRows, method = "linear_reg", horizon = 4, windowN = 14) {
    const n = imputedRows.length;
    const wtSeries = imputedRows.map((r) => r.wt);
    const smSeries = imputedRows.map((r) => r.sm);
    const tempSeries = imputedRows.map((r) => r.temp);
    const lastDay = imputedRows[n - 1].day;

    const recentSM =
      smSeries.slice(-7).reduce((a, b) => a + b, 0) / Math.min(7, smSeries.length);
    const recentTemp =
      tempSeries.slice(-7).reduce((a, b) => a + b, 0) / Math.min(7, tempSeries.length);

    let forecastedWT = [];
    let details = {};

    if (method === "linear_reg") {
      const N = Math.min(windowN, n);
      const startIdx = n - N;
      let sumX = 0,
        sumY = 0,
        sumXY = 0,
        sumXX = 0;

      for (let i = 0; i < N; i++) {
        const x = i;
        const y = wtSeries[startIdx + i];
        sumX += x;
        sumY += y;
        sumXY += x * y;
        sumXX += x * x;
      }

      const denom = N * sumXX - sumX * sumX;
      const slope = denom !== 0 ? (N * sumXY - sumX * sumY) / denom : 0;
      const intercept = (sumY - slope * sumX) / N;

      for (let h = 1; h <= horizon; h++) {
        const xFuture = N - 1 + h;
        forecastedWT.push(intercept + slope * xFuture);
      }

      details = {
        methodName: `Regresi Linier Lokal (N = ${N} hari terakhir)`,
        slopePerDay: slope,
        rationale:
          `Regresi linier lokal pada ${N} hari terakhir dipilih karena mampu menangkap arah kecenderungan (tren resesi maupun pemulihan pasca-hujan) ` +
          `muka air tanah gambut secara langsung sesuai konsep kecenderungan linier deret waktu pada Bab III.H modul Syam'ani (2025), ` +
          `tanpa tertinggal (lagging) seperti rata-rata bergerak datar dan tanpa risiko overfitting model kompleks pada horizon pendek h = 4 hari.`
      };
    } else if (method === "exp_smoothing") {
      const alpha = 0.6;
      const beta = 0.25;
      let level = wtSeries[0];
      let trend = wtSeries.length > 1 ? wtSeries[1] - wtSeries[0] : 0;

      for (let i = 1; i < n; i++) {
        const prevLevel = level;
        level = alpha * wtSeries[i] + (1 - alpha) * (level + trend);
        trend = beta * (level - prevLevel) + (1 - beta) * trend;
      }

      for (let h = 1; h <= horizon; h++) {
        forecastedWT.push(level + h * trend);
      }

      details = {
        methodName: "Holt Exponential Smoothing (α = 0,60; β = 0,25)",
        slopePerDay: trend,
        rationale:
          "Exponential Smoothing memberikan bobot eksponensial yang lebih besar pada pengamatan muka air tanah terbaru (Hari ke-188 s/d 192), " +
          "sehingga sangat responsif terhadap dinamika pembasahan atau pengeringan terkini di lapangan untuk proyeksi jangka pendek h = 4 langkah."
      };
    } else {
      const M = Math.min(7, n);
      const buffer = wtSeries.slice(-M);
      for (let h = 1; h <= horizon; h++) {
        const slice = buffer.slice(-M);
        const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
        forecastedWT.push(mean);
        buffer.push(mean);
      }

      details = {
        methodName: `Rata-Rata Bergerak (Moving Average, N = ${M} hari)`,
        slopePerDay: 0,
        rationale:
          "Rata-rata bergerak 7 hari meredam fluktuasi harian jangka pendek untuk menghasilkan estimasi tingkat keseimbangan (baseline) muka air tanah selama 4 hari ke depan."
      };
    }

    const steps = forecastedWT.map((wtVal, idx) => {
      const stepH = idx + 1;
      const day = lastDay + stepH;
      const risk = classifyFireRisk(wtVal, recentSM, 0);
      return {
        isForecast: true,
        h: stepH,
        day,
        wt: wtVal,
        sm: recentSM,
        temp: recentTemp,
        rf: 0,
        risk
      };
    });

    return {
      method,
      horizon,
      details,
      steps
    };
  }

  function classifyFireRisk(wt, sm, rf = 0) {
    if (wt === null || wt === undefined || Number.isNaN(wt)) {
      return RISK_CLASSES.Sedang;
    }

    if (wt >= -0.4) {
      return RISK_CLASSES.Rendah;
    }

    if (wt < -0.9 || (wt < -0.65 && sm !== null && sm < 48)) {
      return RISK_CLASSES.Ekstrem;
    }

    if (wt < -0.65 || (sm !== null && sm < 48)) {
      return RISK_CLASSES.Tinggi;
    }

    return RISK_CLASSES.Sedang;
  }

  function summarizeRiskDistribution(imputedRows) {
    const counts = { Rendah: 0, Sedang: 0, Tinggi: 0, Ekstrem: 0 };
    let belowThresholdCount = 0;
    let minWT = Infinity;
    let minWTDay = null;
    let maxWT = -Infinity;
    let maxWTDay = null;

    for (const r of imputedRows) {
      counts[r.risk.level] = (counts[r.risk.level] || 0) + 1;
      if (r.wt < -0.4) belowThresholdCount++;
      if (r.wt < minWT) {
        minWT = r.wt;
        minWTDay = r.day;
      }
      if (r.wt > maxWT) {
        maxWT = r.wt;
        maxWTDay = r.day;
      }
    }

    return {
      counts,
      total: imputedRows.length,
      belowThresholdCount,
      belowThresholdPct: (belowThresholdCount / imputedRows.length) * 100,
      minWT,
      minWTDay,
      maxWT,
      maxWTDay
    };
  }

  global.PeatMath = {
    VARIABLES,
    IMPUTATION_METHODS,
    RISK_CLASSES,
    parseSabangauCSV,
    imputeLinear,
    imputeCubicSpline,
    imputeKNN,
    imputeMovingAverage,
    runImputationById,
    buildImputedDataset,
    evaluateImputationMethods,
    forecastWaterTable,
    classifyFireRisk,
    summarizeRiskDistribution
  };
})(window);
