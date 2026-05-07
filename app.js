const routes = {
  asia_europe: {
    label: "Shanghai to Rotterdam",
    badge: "Asia-Europe",
    origin: "Shanghai",
    destination: "Rotterdam",
    base: 28600,
    markup: 1.28,
    fuelBias: 0.08,
    distanceNm: 10500
  },
  pacific: {
    label: "Singapore to Los Angeles",
    badge: "Trans-Pacific",
    origin: "Singapore",
    destination: "Los Angeles",
    base: 27300,
    markup: 1.25,
    fuelBias: 0.06,
    distanceNm: 7600
  },
  middle_east_africa: {
    label: "Jebel Ali to Mombasa",
    badge: "Middle East-Africa",
    origin: "Jebel Ali",
    destination: "Mombasa",
    base: 17100,
    markup: 1.31,
    fuelBias: 0.04,
    distanceNm: 2300
  },
  south_america_europe: {
    label: "Santos to Antwerp",
    badge: "South America-Europe",
    origin: "Santos",
    destination: "Antwerp",
    base: 22800,
    markup: 1.29,
    fuelBias: 0.05,
    distanceNm: 5300
  },
  us_asia: {
    label: "Houston to Busan",
    badge: "US-Asia",
    origin: "Houston",
    destination: "Busan",
    base: 25700,
    markup: 1.26,
    fuelBias: 0.07,
    distanceNm: 9300
  }
};

const vessels = {
  feeder: { label: "Feeder", multiplier: 0.72, handling: 680 },
  handy: { label: "Handysize", multiplier: 0.9, handling: 820 },
  panamax: { label: "Panamax", multiplier: 1, handling: 980 },
  neo_panamax: { label: "Neo-Panamax", multiplier: 1.18, handling: 1240 }
};

const riskProfiles = {
  conservative: {
    label: "Conservative",
    clearance: 0.54,
    targetMargin: 0.035,
    requiredMargin: 0.12,
    maxOverMedian: 0.065
  },
  balanced: {
    label: "Balanced",
    clearance: 0.57,
    targetMargin: 0.055,
    requiredMargin: 0.09,
    maxOverMedian: 0.085
  },
  aggressive: {
    label: "Aggressive",
    clearance: 0.61,
    targetMargin: 0.075,
    requiredMargin: 0.075,
    maxOverMedian: 0.11
  }
};

const dayLabels = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const carrierNames = ["Atlas Maritime", "Blue Keel", "HarborLine", "NorthBridge", "Pelican Sea", "Quartz Fleet", "Triton Bulk", "WavePort"];

const el = (id) => document.getElementById(id);
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0 });
const percentOne = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

let rateTouched = false;
let latestResult = null;
let dataset = [];

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function hashString(input) {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  return function next() {
    let t = seed += 0x6d2b79f5;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalSample(rng) {
  const u = Math.max(rng(), 1e-7);
  const v = Math.max(rng(), 1e-7);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function percentileValue(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = clamp((sorted.length - 1) * p, 0, sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const mix = idx - lo;
  return sorted[lo] * (1 - mix) + sorted[hi] * mix;
}

function volumeFactor(teu) {
  return clamp(0.76 + Math.sqrt(teu / 950) * 0.24, 0.82, 1.28);
}

function baseProcurementCost(settings) {
  const route = routes[settings.route];
  const vessel = vessels[settings.vessel];
  return route.base * vessel.multiplier * volumeFactor(settings.volume);
}

function defaultCustomerCharge(settings) {
  const route = routes[settings.route];
  const base = baseProcurementCost(settings);
  const marketAdjustedCost = base * marketPressure(settings);
  return Math.round((marketAdjustedCost * route.markup * 1.045) / 250) * 250;
}

function marketPressure(settings) {
  const weekdayLift = settings.day > 0 && settings.day < 6 ? 1.045 : 0.99;
  const route = routes[settings.route];
  return (
    weekdayLift *
    (1 + 0.42 * settings.demand + 0.24 * settings.congestion + 0.17 * settings.weather + (0.18 + route.fuelBias) * settings.bunker)
  );
}

function operatingCost(settings) {
  const vessel = vessels[settings.vessel];
  const route = routes[settings.route];
  const admin = 780 + vessel.handling;
  const paperwork = Math.max(320, settings.volume * 1.35);
  const distanceBuffer = route.distanceNm * 0.018;
  return admin + paperwork + distanceBuffer;
}

function settingsSeed(settings, offset = 0) {
  const key = [
    settings.route,
    settings.vessel,
    settings.competitors,
    Math.round(settings.customerRate),
    Math.round(settings.volume),
    Math.round(settings.demand * 100),
    Math.round(settings.congestion * 100),
    Math.round(settings.weather * 100),
    Math.round(settings.bunker * 100),
    settings.day,
    settings.risk,
    offset
  ].join("|");
  return hashString(key);
}

function generateCarrierBids(settings, offset = 0) {
  const rng = mulberry32(settingsSeed(settings, offset));
  const base = baseProcurementCost(settings);
  const mean = base * marketPressure(settings);
  const sigma = 0.105 + settings.demand * 0.045 + settings.congestion * 0.025 + settings.weather * 0.018;
  const bids = [];

  for (let i = 0; i < settings.competitors; i += 1) {
    const draw = Math.exp(Math.log(mean) + sigma * normalSample(rng));
    bids.push(clamp(draw, base * 0.9, base * 1.85));
  }

  return bids.sort((a, b) => a - b);
}

function evaluateScenario(settings, offset = 0) {
  const route = routes[settings.route];
  const risk = riskProfiles[settings.risk];
  const bids = generateCarrierBids(settings, offset);
  const clearing = percentileValue(bids, risk.clearance);
  const median = percentileValue(bids, 0.5);
  const revenue = settings.customerRate;
  const costToServe = operatingCost(settings);
  const requiredProfit = revenue * risk.requiredMargin;
  const profitCap = settings.profitLock
    ? revenue - costToServe - requiredProfit
    : revenue - costToServe - revenue * 0.025;
  const rng = mulberry32(settingsSeed(settings, offset + 97));
  const anchorNoise = 1 + (rng() - 0.5) * 0.014;
  const pressureNudge = settings.demand * 0.008 + settings.congestion * 0.006 + Math.max(0, settings.weather - 0.55) * 0.012;
  const targetBid = clearing * anchorNoise * (1 + risk.targetMargin + pressureNudge);
  const overpayCap = Math.max(clearing * 0.985, median * (1 + risk.maxOverMedian));
  const cap = Math.max(0, Math.min(profitCap, overpayCap, 90000));
  const recommended = Math.max(0, Math.min(targetBid, cap));
  const expectedProfit = revenue - recommended - costToServe;
  const minProfit = settings.profitLock ? requiredProfit : revenue * 0.025;
  const tooLowToWin = recommended < clearing * 0.99;
  const profitShortfall = expectedProfit < minProfit;
  const pass = settings.profitLock && (tooLowToWin || profitShortfall);
  const watch = !pass && (tooLowToWin || expectedProfit < requiredProfit);
  const spread = Math.max(clearing * (0.045 + settings.weather * 0.025), 620);
  const z = (recommended - clearing) / spread;
  const winProbability = pass ? Math.max(0.04, 0.18 + z * 0.12) : clamp(0.08 + 0.84 / (1 + Math.exp(-1.6 * z)), 0.06, 0.95);
  const overpay = Math.max(0, recommended - clearing);
  const overpayPct = clearing > 0 ? overpay / clearing : 0;
  const unguardedBid = clearing * (1.13 + settings.demand * 0.04 + settings.congestion * 0.018);
  const guardedSavings = Math.max(0, unguardedBid - recommended);
  const margin = revenue > 0 ? expectedProfit / revenue : 0;
  const action = pass ? "Pass" : watch ? "Watch" : "Bid";

  return {
    route,
    risk,
    bids,
    clearing,
    median,
    cap,
    targetBid,
    recommended,
    revenue,
    costToServe,
    expectedProfit,
    requiredProfit,
    minProfit,
    margin,
    overpay,
    overpayPct,
    winProbability: clamp(winProbability, 0, 1),
    guardedSavings,
    unguardedBid,
    action,
    pass,
    watch,
    settings
  };
}

function readSettings() {
  return {
    route: el("routeSelect").value,
    vessel: el("vesselSelect").value,
    customerRate: Number(el("customerRateInput").value || 0),
    volume: Number(el("volumeInput").value || 920),
    competitors: Number(el("competitorSelect").value || 5),
    day: Number(el("daySelect").value || 2),
    demand: Number(el("demandInput").value) / 100,
    congestion: Number(el("congestionInput").value) / 100,
    weather: Number(el("weatherInput").value) / 100,
    bunker: Number(el("bunkerInput").value) / 100,
    risk: document.querySelector('input[name="risk"]:checked').value,
    profitLock: el("profitLockInput").checked
  };
}

function setDefaultRate(force = false) {
  if (rateTouched && !force) return;
  const settings = readSettings();
  settings.customerRate = defaultCustomerCharge(settings);
  el("customerRateInput").value = settings.customerRate;
}

function updateRangeLabels() {
  el("demandValue").textContent = percent.format(Number(el("demandInput").value) / 100);
  el("congestionValue").textContent = percent.format(Number(el("congestionInput").value) / 100);
  el("weatherValue").textContent = percent.format(Number(el("weatherInput").value) / 100);
  el("bunkerValue").textContent = percent.format(Number(el("bunkerInput").value) / 100);
}

function signalClass(value) {
  if (value === "Pass") return "stop";
  if (value === "Watch") return "warn";
  return "";
}

function renderDashboard(result) {
  latestResult = result;
  el("laneTitle").textContent = result.route.label;
  el("routeBadge").textContent = result.route.badge;
  el("recommendedBid").textContent = money.format(result.recommended);
  el("bidDelta").textContent = result.recommended >= result.clearing
    ? `${percentOne.format(result.overpayPct)} over clearing`
    : `${percentOne.format((result.clearing - result.recommended) / result.clearing)} under clearing`;
  el("winProbability").textContent = percent.format(result.winProbability);
  el("thresholdPrice").textContent = `Clearing ${money.format(result.clearing)}`;
  el("expectedProfit").textContent = money.format(result.expectedProfit);
  el("profitMargin").textContent = `${percentOne.format(result.margin)} margin`;
  el("savingsAmount").textContent = money.format(result.guardedSavings);
  el("capPrice").textContent = `Cap ${money.format(result.cap)}`;
  el("decisionPrice").textContent = money.format(result.recommended);
  el("guardClearing").textContent = money.format(result.clearing);
  el("guardCap").textContent = money.format(result.cap);

  const actionPill = el("actionPill");
  actionPill.textContent = result.action;
  actionPill.classList.toggle("is-pass", result.action === "Pass");
  actionPill.classList.toggle("is-watch", result.action === "Watch");

  if (result.pass) {
    el("decisionCopy").textContent = "Profit lock blocks this auction because the winning range would leave too little margin.";
  } else if (result.watch) {
    el("decisionCopy").textContent = "The bid protects margin, but the simulated clearing range is tight enough to monitor before committing.";
  } else {
    el("decisionCopy").textContent = "Bid is within the profit ceiling and near the simulated clearing threshold.";
  }

  const guardRatio = result.cap > 0 ? clamp(result.recommended / result.cap, 0, 1) : 0;
  el("guardFill").style.width = `${Math.round(guardRatio * 100)}%`;

  renderStrategyTable(result);
  renderAuctionTable(result);
  drawPriceCanvas(result);
}

function renderStrategyTable(result) {
  const rows = [
    {
      label: "Profit guard",
      bid: result.recommended,
      profit: result.expectedProfit,
      signal: result.action
    },
    {
      label: "Win priority",
      bid: result.unguardedBid,
      profit: result.revenue - result.unguardedBid - result.costToServe,
      signal: result.revenue - result.unguardedBid - result.costToServe < result.requiredProfit ? "Watch" : "Bid"
    },
    {
      label: "Hard ceiling",
      bid: result.cap,
      profit: result.revenue - result.cap - result.costToServe,
      signal: result.cap >= result.clearing ? "Bid" : "Pass"
    }
  ];

  el("strategyTable").innerHTML = rows.map((row) => `
    <tr>
      <td>${row.label}</td>
      <td>${money.format(row.bid)}</td>
      <td>${money.format(row.profit)}</td>
      <td><span class="signal ${signalClass(row.signal)}">${row.signal}</span></td>
    </tr>
  `).join("");
}

function renderAuctionTable(result) {
  const bid = result.recommended;
  const rows = result.bids.map((ask, index) => {
    const gap = bid - ask;
    const status = gap >= 0 ? "Covered" : "Above bid";
    return {
      carrier: carrierNames[index % carrierNames.length],
      ask,
      gap,
      status
    };
  });

  el("auctionSummary").textContent = `${result.bids.length} carrier asks`;
  el("auctionResultBadge").textContent = result.action === "Bid" ? "Bid ready" : result.action;
  el("auctionTable").innerHTML = rows.map((row) => `
    <tr>
      <td>${row.carrier}</td>
      <td>${money.format(row.ask)}</td>
      <td>${row.gap >= 0 ? "+" : ""}${money.format(row.gap)}</td>
      <td><span class="signal ${row.status === "Above bid" ? "warn" : ""}">${row.status}</span></td>
    </tr>
  `).join("");
}

function roundedLabel(ctx, x, y, text, color) {
  ctx.save();
  ctx.font = "700 13px Inter, sans-serif";
  const width = ctx.measureText(text).width + 18;
  const left = clamp(x - width / 2, 8, ctx.canvas.width - width - 8);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(left, y - 22, width, 26, 6);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.fillText(text, left + 9, y - 5);
  ctx.restore();
}

function drawPriceCanvas(result) {
  const canvas = el("priceCanvas");
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);

  const values = [...result.bids, result.clearing, result.recommended, result.cap, result.unguardedBid];
  const min = Math.min(...values) * 0.93;
  const max = Math.max(...values) * 1.07;
  const xFor = (value) => 54 + ((value - min) / (max - min)) * (w - 108);

  ctx.strokeStyle = "#d9e0da";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) {
    const x = 54 + (i / 4) * (w - 108);
    ctx.beginPath();
    ctx.moveTo(x, 54);
    ctx.lineTo(x, h - 52);
    ctx.stroke();
    ctx.fillStyle = "#64706b";
    ctx.font = "12px Inter, sans-serif";
    ctx.fillText(money.format(min + ((max - min) * i) / 4), x - 34, h - 22);
  }

  ctx.fillStyle = "#eef4ed";
  ctx.fillRect(54, 100, w - 108, 64);

  result.bids.forEach((bid, index) => {
    const x = xFor(bid);
    ctx.strokeStyle = index % 2 ? "#87a7a2" : "#6a8f89";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(x, 88);
    ctx.lineTo(x, 176);
    ctx.stroke();
  });

  const markers = [
    { value: result.clearing, label: "Clearing", color: "#d98921", y: 74 },
    { value: result.recommended, label: "Bid", color: result.pass ? "#c64f3d" : "#087f7a", y: 214 },
    { value: result.cap, label: "Cap", color: "#243533", y: 42 }
  ];

  markers.forEach((marker) => {
    const x = xFor(marker.value);
    ctx.strokeStyle = marker.color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x, 42);
    ctx.lineTo(x, 210);
    ctx.stroke();
    roundedLabel(ctx, x, marker.y, marker.label, marker.color);
  });
}

function generateDataset(count = 160) {
  const routeKeys = Object.keys(routes);
  const vesselKeys = Object.keys(vessels);
  const riskKeys = Object.keys(riskProfiles);
  const rng = mulberry32(5027);
  const rows = [];

  for (let i = 0; i < count; i += 1) {
    const route = routeKeys[i % routeKeys.length];
    const vessel = vesselKeys[(i + Math.floor(i / 5)) % vesselKeys.length];
    const demand = clamp(0.2 + rng() * 0.76 + Math.sin(i / 11) * 0.08, 0.08, 0.98);
    const congestion = clamp(0.12 + rng() * 0.78, 0.04, 0.96);
    const weather = clamp(0.04 + rng() * 0.64, 0.02, 0.88);
    const bunker = clamp(0.22 + rng() * 0.7, 0.08, 0.98);
    const volume = Math.round(260 + rng() * 1900);
    const baseSettings = {
      route,
      vessel,
      volume,
      competitors: 4 + Math.floor(rng() * 5),
      day: i % 7,
      demand,
      congestion,
      weather,
      bunker,
      risk: riskKeys[i % riskKeys.length],
      profitLock: true,
      customerRate: 0
    };
    baseSettings.customerRate = Math.round(defaultCustomerCharge(baseSettings) * (0.96 + rng() * 0.12) / 50) * 50;
    const result = evaluateScenario(baseSettings, i + 400);
    const date = new Date(Date.UTC(2026, 0, 1 + i));

    rows.push({
      date: date.toISOString().slice(0, 10),
      route: routes[route].label,
      vessel: vessels[vessel].label,
      demand_index: demand,
      congestion_index: congestion,
      weather_risk: weather,
      bunker_pressure: bunker,
      competitor_count: baseSettings.competitors,
      clearing_price_usd: result.clearing,
      customer_charge_usd: result.revenue,
      optimized_bid_usd: result.recommended,
      do_not_cross_usd: result.cap,
      expected_profit_usd: result.expectedProfit,
      win_probability: result.winProbability,
      action: result.action
    });
  }

  return rows;
}

function renderDataset() {
  el("datasetCount").textContent = `${number.format(dataset.length)} lane observations`;
  el("datasetTable").innerHTML = dataset.slice(0, 14).map((row) => `
    <tr>
      <td>${row.date}</td>
      <td>${row.route}</td>
      <td>${money.format(row.clearing_price_usd)}</td>
      <td>${money.format(row.optimized_bid_usd)}</td>
      <td>${money.format(row.expected_profit_usd)}</td>
    </tr>
  `).join("");
  drawDatasetCanvas();
}

function drawDatasetCanvas() {
  const canvas = el("datasetCanvas");
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  const sample = dataset.slice(-64);
  const values = sample.flatMap((row) => [row.clearing_price_usd, row.optimized_bid_usd]);
  const min = Math.min(...values) * 0.92;
  const max = Math.max(...values) * 1.08;
  const xFor = (idx) => 48 + (idx / Math.max(1, sample.length - 1)) * (w - 88);
  const yFor = (value) => h - 44 - ((value - min) / (max - min)) * (h - 86);

  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#d9e0da";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) {
    const y = 24 + (i / 4) * (h - 70);
    ctx.beginPath();
    ctx.moveTo(44, y);
    ctx.lineTo(w - 30, y);
    ctx.stroke();
  }

  function drawLine(key, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.beginPath();
    sample.forEach((row, idx) => {
      const x = xFor(idx);
      const y = yFor(row[key]);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  drawLine("clearing_price_usd", "#d98921");
  drawLine("optimized_bid_usd", "#087f7a");

  ctx.fillStyle = "#64706b";
  ctx.font = "12px Inter, sans-serif";
  ctx.fillText("Clearing", 52, 22);
  ctx.fillStyle = "#d98921";
  ctx.fillRect(112, 13, 26, 4);
  ctx.fillStyle = "#64706b";
  ctx.fillText("Optimized bid", 156, 22);
  ctx.fillStyle = "#087f7a";
  ctx.fillRect(252, 13, 26, 4);
}

function toCsv(rows) {
  const headers = Object.keys(rows[0]);
  const escape = (value) => {
    const text = String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [
    headers.join(","),
    ...rows.map((row) => headers.map((header) => escape(row[header])).join(","))
  ].join("\n");
}

function downloadCsv() {
  const blob = new Blob([toCsv(dataset)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "synthetic_spot_freight_rates.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function updateAll(offset = 0) {
  updateRangeLabels();
  setDefaultRate(false);
  const result = evaluateScenario(readSettings(), offset);
  renderDashboard(result);
}

function resetInputs() {
  rateTouched = false;
  el("routeSelect").value = "asia_europe";
  el("vesselSelect").value = "panamax";
  el("volumeInput").value = 920;
  el("competitorSelect").value = 5;
  el("daySelect").value = 2;
  el("demandInput").value = 72;
  el("congestionInput").value = 48;
  el("weatherInput").value = 24;
  el("bunkerInput").value = 56;
  el("profitLockInput").checked = true;
  document.querySelector('input[name="risk"][value="balanced"]').checked = true;
  setDefaultRate(true);
  updateAll();
}

function switchView(viewId) {
  document.querySelectorAll(".view").forEach((view) => {
    view.classList.toggle("is-active", view.id === viewId);
  });
  document.querySelectorAll(".nav-button").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === viewId);
  });
}

function bindEvents() {
  document.querySelectorAll(".nav-button").forEach((button) => {
    button.addEventListener("click", () => switchView(button.dataset.view));
  });

  ["routeSelect", "vesselSelect", "volumeInput"].forEach((id) => {
    el(id).addEventListener("change", () => {
      setDefaultRate(false);
      updateAll();
    });
  });

  el("customerRateInput").addEventListener("input", () => {
    rateTouched = true;
    updateAll();
  });

  [
    "competitorSelect",
    "daySelect",
    "demandInput",
    "congestionInput",
    "weatherInput",
    "bunkerInput",
    "profitLockInput"
  ].forEach((id) => {
    el(id).addEventListener("input", () => updateAll());
    el(id).addEventListener("change", () => updateAll());
  });

  document.querySelectorAll('input[name="risk"]').forEach((input) => {
    input.addEventListener("change", () => updateAll());
  });

  el("resetButton").addEventListener("click", resetInputs);
  el("simulateAuctionButton").addEventListener("click", () => {
    updateAll(Math.floor(Date.now() / 1000) % 100000);
    switchView("auction");
  });
  el("auctionRefreshButton").addEventListener("click", () => {
    updateAll(Math.floor(Date.now() / 1000) % 100000);
  });
  el("downloadCsvButton").addEventListener("click", downloadCsv);
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  dataset = generateDataset();
  renderDataset();
  setDefaultRate(true);
  updateAll();
  if (window.lucide) {
    window.lucide.createIcons();
  }
});
