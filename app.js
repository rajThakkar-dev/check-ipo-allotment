"use strict";

const defaultRegistrars = {
  mufg: { name: "MUFG Intime India", portal: "https://in.mpms.mufg.com/Initial_Offer/public-issues.html", automated: true },
  kfin: { name: "KFin Technologies", portal: "https://ipostatus.kfintech.com/", automated: true },
  bigshare: { name: "Bigshare Services", portal: "https://ipo.bigshareonline.com/IPO_Status.html", automated: true },
  cameo: { name: "Cameo Corporate Services", portal: "https://ipo.cameoindia.com/", automated: false },
  skyline: { name: "Skyline Financial Services", portal: "https://www.skylinerta.com/display_ipo_rightissue_allotment.php", automated: false },
  maashitla: { name: "Maashitla Securities", portal: "https://www.maashitla.com/allotment-status/public-issues", automated: false },
  purva: { name: "Purva Sharegistry", portal: "https://www.purvashare.com/investor-service/ipo-query", automated: false },
  integrated: { name: "Integrated Registry", portal: "https://ipostatus.integratedregistry.in/IPOlink_v2.aspx", automated: false },
};
const registrars = Object.fromEntries(Object.entries(defaultRegistrars).map(([key, value]) => [key, { ...value }]));

const storageKey = "ipo-allotments-v1";
const calendarKey = "ipo-calendar-v1";
const calendarUrl = "https://rahulgokhale.in/api/v1/ipos/latest.json";
const calendarInterval = 6 * 60 * 60 * 1000;
const registrarInterval = 5 * 60 * 1000;
const panFormat = /^[A-Z]{5}\d{4}[A-Z]$/;
const manualStatuses = new Set(["pending", "allotted", "notAllotted", "noRecord"]);
const closedPhaseTones = new Set(["awaiting", "due", "listed"]);

const issueSearch = document.querySelector("#issue-search");
const clearSearch = document.querySelector("#clear-search");
const issueList = document.querySelector("#issue-list");
const issueCount = document.querySelector("#issue-count");
const filterButtons = [...document.querySelectorAll(".filter-chip")];
const statTotal = document.querySelector("#stat-total");
const statLive = document.querySelector("#stat-live");
const statProfiles = document.querySelector("#stat-profiles");
const profiles = document.querySelector("#profile-list");
const results = document.querySelector("#results-body");
const notice = document.querySelector("#notice");
const profileForm = document.querySelector("#profile-form");
const issueForm = document.querySelector("#issue-form");
const resultForm = document.querySelector("#result-form");
const removeForm = document.querySelector("#remove-form");
const sharesField = document.querySelector("#shares-field");
const calendarStatus = document.querySelector("#calendar-status");
const retryCalendar = document.querySelector("#retry-calendar");
const registrarStatus = document.querySelector("#registrar-status");
const refreshRegistrars = document.querySelector("#refresh-registrars");
const registrarSelect = document.querySelector("#registrar-select");
const selectedProfiles = new Set();
const liveResults = new Map();

let state = blankState();
let calendar = [];
let registrarIndex = new Map();
let lookupService = "loading";
let registrarUnavailable = new Set();
let lastLookupAttempt = -Infinity;
let nextLookupAttempt = 0;
let lastLookupSnapshot;
let lookupLoading = false;
let calendarLoading = false;
let nextCalendarRefresh = 0;
let issueQuery = "";
let issueFilter = "all";
let runningIssue;
let nextPanCheckAt = 0;
let noticeTimer;
let resultTarget;
let removeTarget;

function blankState() {
  return { profiles: [], issues: [], selectedIssue: null, calendarResults: {}, registrarChoices: {} };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sanitizeResult(value) {
  if (!isRecord(value) || typeof value.status !== "string" || !manualStatuses.has(value.status)) return null;
  const result = { status: value.status };
  if (value.status === "allotted") {
    const shares = Number(value.shares);
    if (!Number.isSafeInteger(shares) || shares < 1) return null;
    result.shares = shares;
  }
  return result;
}

function sanitizeResultMap(value) {
  const clean = {};
  if (!isRecord(value)) return clean;
  for (const [profileId, result] of Object.entries(value)) {
    const sanitized = sanitizeResult(result);
    if (sanitized) clean[profileId] = sanitized;
  }
  return clean;
}

function normalizeState(parsed) {
  if (!isRecord(parsed) || !Array.isArray(parsed.profiles) || !Array.isArray(parsed.issues)) throw new Error("Invalid data");
  const savedProfiles = parsed.profiles
    .filter((profile) => isRecord(profile) && typeof profile.id === "string" && typeof profile.label === "string" && typeof profile.pan === "string")
    .map((profile) => ({ id: profile.id, label: profile.label, pan: profile.pan.toUpperCase() }))
    .filter((profile) => profile.label.trim() && panFormat.test(profile.pan));
  const savedIssues = parsed.issues
    .filter((issue) => isRecord(issue) && typeof issue.id === "string" && typeof issue.name === "string" && typeof issue.registrar === "string")
    .map((issue) => ({ id: issue.id, name: issue.name, registrar: issue.registrar, results: sanitizeResultMap(issue.results) }));
  const calendarResults = {};
  if (isRecord(parsed.calendarResults)) {
    for (const [issueId, issueResults] of Object.entries(parsed.calendarResults)) {
      calendarResults[issueId] = sanitizeResultMap(issueResults);
    }
  }
  const registrarChoices = {};
  if (isRecord(parsed.registrarChoices)) {
    for (const [issueId, registrar] of Object.entries(parsed.registrarChoices)) {
      if (typeof registrar === "string" && Object.hasOwn(registrars, registrar)) registrarChoices[issueId] = registrar;
    }
  }
  return {
    profiles: savedProfiles,
    issues: savedIssues,
    selectedIssue: typeof parsed.selectedIssue === "string" ? parsed.selectedIssue : null,
    calendarResults,
    registrarChoices,
  };
}

function pruneSelectedProfiles() {
  const valid = new Set(state.profiles.map((profile) => profile.id));
  for (const id of [...selectedProfiles]) if (!valid.has(id)) selectedProfiles.delete(id);
}

function showNotice(message, persistent = false) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  if (!persistent) noticeTimer = setTimeout(() => { notice.textContent = ""; }, 3600);
}

function load() {
  try {
    const saved = localStorage.getItem(storageKey);
    state = saved === null ? blankState() : normalizeState(JSON.parse(saved));
    pruneSelectedProfiles();
  } catch {
    state = blankState();
    selectedProfiles.clear();
    showNotice("Saved data couldn’t be loaded. Check that browser storage is available.", true);
  }
}

function save(next, form) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    const message = "Couldn’t save to this browser. Check that local storage is available.";
    if (form) form.querySelector(".form-error").textContent = message;
    else showNotice(message, true);
    return false;
  }
  state = next;
  return true;
}

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function button(label, className, action) {
  const node = element("button", className, label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function externalLink(label, href, className = "source-link") {
  if (!href) return null;
  const node = element("a", className, label);
  node.href = href;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}

function openForm(form) {
  form.reset();
  form.querySelector(".form-error").textContent = "";
  form.closest("dialog").showModal();
}

function openProfile() {
  openForm(profileForm);
}

function openIssue() {
  openForm(issueForm);
}

function emptyState(heading, detail, action) {
  const content = element("div", "empty");
  if (heading) content.append(element("strong", "", heading));
  content.append(element("p", "", detail));
  if (action) content.append(action);
  return content;
}

function identity(profile) {
  const content = element("div", "identity");
  content.append(element("strong", "", profile.label), element("code", "", `••••••${profile.pan.slice(-4)}`));
  return content;
}

// Keep this identical to companyKey() in lib/registrars.mjs so calendar names match registrar lists.
function companyKey(name) {
  let key = String(name ?? "").toLowerCase().replace(/&/g, " and ");
  key = key.replace(/\b(?:limited|ltd|private|pvt)\b/g, " ");
  key = key.replace(/[^a-z0-9]+/g, " ").trim();
  key = key.replace(/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+20\d{2}$/g, "").trim();
  while (/\b(?:ipo|ncd|ncds)$/.test(key)) key = key.replace(/\b(?:ipo|ncd|ncds)$/, "").trim();
  return key.replace(/[^a-z0-9]/g, "");
}

function indianDate() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts();
  const value = (type) => parts.find((part) => part.type === type).value;
  return `${value("year")}-${value("month")}-${value("day")}`;
}

function shortDate(date) {
  if (!date) return "";
  return new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })
    .format(new Date(`${date}T00:00:00+05:30`));
}

function formatNumber(value) {
  return Number(value).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function formatShares(value) {
  if (value >= 10000000) return `${formatNumber(Math.round(value / 100000) / 100)} crore shares`;
  if (value >= 100000) return `${formatNumber(Math.round(value / 1000) / 100)} lakh shares`;
  return `${formatNumber(value)} shares`;
}

function formatCrore(rupees) {
  return `₹${formatNumber(Math.round(rupees / 100000) / 100)} crore`;
}

function isDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function safeSebiUrl(value) {
  return typeof value === "string" && /^https:\/\/(?:www\.)?sebi\.gov\.in\//i.test(value) ? value : "";
}

function safeTrackerUrl(value) {
  return typeof value === "string" && /^https:\/\/(?:www\.)?rahulgokhale\.in\//i.test(value) ? value : "";
}

function parseCalendar(payload) {
  if (!Array.isArray(payload?.issues)) throw new Error("Invalid IPO feed");
  const today = indianDate();
  const cutoffDate = new Date(`${today}T00:00:00Z`);
  cutoffDate.setUTCDate(cutoffDate.getUTCDate() - 14);
  const cutoff = cutoffDate.toISOString().slice(0, 10);
  const items = new Map();

  for (const issue of payload.issues) {
    if (!isRecord(issue) || issue.board !== "Mainboard" || !issue.id || !issue.name) continue;
    const open = isDate(issue.dates?.open) ? issue.dates.open : null;
    const close = isDate(issue.dates?.close) ? issue.dates.close : null;
    if (!close || close < cutoff) continue;

    const band = isRecord(issue.price_band) ? issue.price_band : null;
    const bandMin = positiveNumber(band?.min);
    const bandMax = positiveNumber(band?.max);
    let priceBandText = typeof band?.text === "string" ? band.text.trim() : "";
    if (!priceBandText && bandMin && bandMax) {
      priceBandText = bandMin === bandMax ? `₹${formatNumber(bandMin)}` : `₹${formatNumber(bandMin)}–${formatNumber(bandMax)}`;
    }
    const documents = Array.isArray(issue.documents)
      ? issue.documents
        .filter((doc) => isRecord(doc))
        .map((doc) => ({
          title: typeof doc.title === "string" ? doc.title : "",
          kind: typeof doc.kind === "string" ? doc.kind : "",
          url: safeSebiUrl(doc.url),
        }))
        .filter((doc) => doc.url)
      : [];
    const rhp = safeSebiUrl(issue.prospectus?.rhp)
      || documents.find((doc) => /^RHP$/i.test(doc.kind.trim()))?.url || "";
    const drhp = safeSebiUrl(issue.prospectus?.drhp)
      || documents.find((doc) => /^DRHP$/i.test(doc.kind.trim()))?.url || "";
    const lotSize = positiveNumber(issue.lot_size);
    const minInvestment = positiveNumber(issue.min_investment);
    const sharesOffered = positiveNumber(issue.shares_offered);
    const faceValue = positiveNumber(issue.face_value);
    const issuePrice = positiveNumber(issue.issue_price);
    const symbols = isRecord(issue.symbol) ? [issue.symbol.nse, issue.symbol.bse].filter((s) => typeof s === "string" && s) : [];
    const exchanges = Array.isArray(issue.exchanges) ? issue.exchanges.filter((s) => typeof s === "string" && s) : [];

    items.set(`calendar:${issue.id}`, {
      id: `calendar:${issue.id}`,
      name: String(issue.name),
      exchanges: exchanges.join(" / "),
      symbol: symbols.join(" / "),
      isin: typeof issue.isin === "string" ? issue.isin : "",
      industry: typeof issue.industry === "string" ? issue.industry : "",
      about: typeof issue.about === "string" ? issue.about : "",
      priceBand: priceBandText,
      bandMin,
      bandMax,
      issuePrice,
      lotSize: lotSize ? Math.floor(lotSize) : null,
      minInvestment: minInvestment ? Math.floor(minInvestment) : null,
      sharesOffered: sharesOffered ? Math.floor(sharesOffered) : null,
      faceValue,
      dates: {
        open,
        close,
        allotment: isDate(issue.dates?.allotment) ? issue.dates.allotment : null,
        allotmentExpected: Boolean(issue.dates?.allotment_expected),
        listing: isDate(issue.dates?.listing) ? issue.dates.listing : null,
        listingExpected: Boolean(issue.dates?.listing_expected),
      },
      prospectus: { rhp, drhp },
      tracker: safeTrackerUrl(issue.links?.tracker),
    });
  }
  return [...items.values()].sort((first, second) => second.dates.close.localeCompare(first.dates.close));
}

function calendarStatusText(updatedAt) {
  const date = new Date(updatedAt ?? NaN);
  if (Number.isNaN(date.getTime())) return "IPO calendar · daily source";
  const formatted = new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
  }).format(date);
  return `IPO calendar · updated ${formatted} IST`;
}

async function loadCalendar(force = false) {
  if (calendarLoading || (!force && Date.now() < nextCalendarRefresh)) return;
  retryCalendar.hidden = true;
  let cached;
  try {
    cached = JSON.parse(localStorage.getItem(calendarKey));
    if (cached?.payload) {
      calendar = parseCalendar(cached.payload);
      renderResults();
    }
  } catch {
    cached = undefined;
  }
  if (!force && cached && Date.now() - cached.fetchedAt < calendarInterval) {
    nextCalendarRefresh = cached.fetchedAt + calendarInterval;
    calendarStatus.textContent = calendarStatusText(cached.payload?.meta?.updated_at);
    return;
  }
  calendarLoading = true;
  calendarStatus.textContent = "Loading IPO calendar…";
  try {
    const response = await fetch(calendarUrl, {
      credentials: "omit", redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("IPO feed unavailable");
    const payload = await response.json();
    calendar = parseCalendar(payload);
    calendarStatus.textContent = calendarStatusText(payload.meta?.updated_at);
    const fetchedAt = Date.now();
    nextCalendarRefresh = fetchedAt + calendarInterval;
    renderResults();
    try {
      localStorage.setItem(calendarKey, JSON.stringify({ fetchedAt, payload: { issues: payload.issues, meta: { updated_at: payload.meta?.updated_at } } }));
    } catch {
      // A successful fetch is still usable when caching is unavailable.
    }
  } catch {
    nextCalendarRefresh = Date.now() + 30 * 60 * 1000;
    calendarStatus.textContent = cached?.payload
      ? "Live calendar unavailable. Showing the last saved calendar."
      : "Couldn’t load the IPO calendar.";
    retryCalendar.hidden = false;
  } finally {
    calendarLoading = false;
  }
}

function registrarCandidates(issue) {
  return registrarIndex.get(companyKey(issue.name)) ?? [];
}

function detectedRegistrar(issue) {
  const candidates = registrarCandidates(issue);
  if (!candidates.length) return null;
  return candidates.slice().sort((first, second) => Number(Boolean(registrars[second.registrar]?.automated)) - Number(Boolean(registrars[first.registrar]?.automated)))[0];
}

function resolveLookup(issue) {
  const candidates = registrarCandidates(issue);
  const detected = detectedRegistrar(issue);
  const manualChoice = Object.hasOwn(state.registrarChoices, issue.id) ? state.registrarChoices[issue.id] : "";
  const registrarKey = manualChoice || detected?.registrar || "";
  const definition = registrarKey ? registrars[registrarKey] ?? null : null;
  const match = registrarKey ? candidates.find((item) => item.registrar === registrarKey) ?? null : null;
  return {
    registrarKey,
    definition,
    match,
    detectedKey: detected?.registrar ?? "",
    canCheck: Boolean(lookupService === "ready" && match && definition?.automated),
  };
}

function registrarSummary(lookup) {
  if (lookupService === "loading") return "Matching this IPO against registrar lists…";
  if (lookupService === "local_file") return "Live checks need the local server. Start the app with npm start, or record results manually.";
  if (lookupService === "unavailable") return "Registrar IPO lists couldn’t be loaded, so live checks are off for now. You can still record results manually.";
  if (!lookup.definition) return "Registrar not detected for this IPO yet. Choose one above if you know it, or record results manually.";
  if (lookup.canCheck) return `Live check available with ${lookup.definition.name}.`;
  if (registrarUnavailable.has(lookup.registrarKey)) return `${lookup.definition.name}’s IPO list could not be checked.`;
  if (lookup.definition.automated) return `${lookup.definition.name} hasn’t listed this IPO for online checks yet. Open their portal to check manually.`;
  return `${lookup.definition.name} doesn’t offer automatic checks here. Open their portal to check manually.`;
}

async function loadLookupService(force = false) {
  if (location.protocol === "file:") {
    lookupService = "local_file";
    registrarStatus.textContent = "Allotment updates need the app server.";
    refreshRegistrars.hidden = true;
    renderResults();
    return;
  }
  const now = Date.now();
  if (lookupLoading || now < nextLookupAttempt || now - lastLookupAttempt < (force ? 30_000 : registrarInterval)) return;
  lookupLoading = true;
  lastLookupAttempt = Date.now();
  refreshRegistrars.disabled = true;
  const previousService = lookupService;
  let changed = false;
  try {
    const response = await fetch("/api/allotment", { signal: AbortSignal.timeout(25000) });
    if (response.status === 429) {
      const retryAfter = Number(response.headers.get("Retry-After"));
      nextLookupAttempt = Date.now() + Math.max(15 * 60, retryAfter || 0) * 1000;
    }
    if (!response.ok) throw new Error("Lookup service unavailable");
    const data = await response.json();
    if (!Array.isArray(data.issues)) throw new Error("Invalid registrar list");
    if (isRecord(data.registrars)) {
      for (const [key, definition] of Object.entries(data.registrars)) {
        if (isRecord(definition) && typeof definition.name === "string" && typeof definition.portal === "string") {
          registrars[key] = { name: definition.name, portal: definition.portal, automated: Boolean(definition.automated) };
        }
      }
    }
    const index = new Map();
    for (const item of data.issues) {
      if (!isRecord(item) || typeof item.registrar !== "string" || typeof item.id !== "string" || typeof item.name !== "string") continue;
      const key = typeof item.key === "string" && item.key ? item.key : companyKey(item.name);
      const list = index.get(key) ?? [];
      list.push({ registrar: item.registrar, id: item.id, name: item.name });
      index.set(key, list);
    }
    registrarUnavailable = new Set(Array.isArray(data.unavailable) ? data.unavailable : []);
    const snapshot = JSON.stringify([data.registrars, data.issues, data.unavailable]);
    changed = snapshot !== lastLookupSnapshot;
    lastLookupSnapshot = snapshot;
    registrarIndex = index;
    lookupService = "ready";
    const checkedAt = new Date(Number.isFinite(data.checkedAt) ? data.checkedAt : NaN);
    const time = Number.isNaN(checkedAt.getTime()) ? "" : new Intl.DateTimeFormat("en-IN", {
      hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata",
    }).format(checkedAt);
    const partial = [...registrarUnavailable].some((key) => registrars[key]?.automated);
    registrarStatus.textContent = [
      time ? `Registrar lists checked ${time} IST` : "Registrar lists loaded",
      partial ? "Some live sources unavailable" : "",
    ].filter(Boolean).join(" · ");
  } catch {
    lookupService = "unavailable";
    registrarStatus.textContent = "Couldn’t refresh registrar lists.";
  } finally {
    lookupLoading = false;
    refreshRegistrars.disabled = false;
  }
  if (changed || previousService !== lookupService) renderResults();
}

function issueRecordedResults(issue) {
  if (issue.id.startsWith("calendar:")) return state.calendarResults[issue.id] ?? {};
  return issue.results ?? {};
}

function findIssue(id) {
  return calendar.find((issue) => issue.id === id) ?? state.issues.find((issue) => issue.id === id) ?? null;
}

function openRemove(kind, item) {
  removeTarget = { kind, id: item.id };
  document.querySelector("#remove-title").textContent = `Remove ${item.label ?? item.name}?`;
  document.querySelector("#remove-description").textContent = kind === "profile"
    ? "This removes the saved PAN and every result recorded for it from this browser."
    : "This removes the manually added IPO and its recorded results from this browser.";
  openForm(removeForm);
}

async function copyPan(profile) {
  try {
    await navigator.clipboard.writeText(profile.pan);
    showNotice(`PAN copied for ${profile.label}.`);
  } catch {
    const dialog = document.querySelector("#copy-dialog");
    const field = dialog.querySelector("input");
    field.value = profile.pan;
    dialog.showModal();
    field.select();
  }
}

function issuePhase(issue) {
  const today = indianDate();
  const { open, close, allotment, listing } = issue.dates;
  if (open && today < open) return { tone: "upcoming", label: "Upcoming", detail: `Bidding opens ${shortDate(open)}` };
  if (today <= close) return { tone: "open", label: "Bidding open", detail: today === close ? "Closes today" : `Closes ${shortDate(close)}` };
  if (listing && today >= listing) return { tone: "listed", label: "Listed", detail: `Listed ${shortDate(listing)}` };
  if (allotment && today >= allotment) return { tone: "due", label: "Allotment due", detail: `Expected ${shortDate(allotment)}` };
  return { tone: "awaiting", label: "Awaiting allotment", detail: allotment ? `Expected ${shortDate(allotment)}` : "Closed" };
}

function buildFactsNode(issue) {
  const facts = [];
  if (issue.priceBand) facts.push(["Price band", issue.priceBand]);
  if (issue.issuePrice) facts.push(["Issue price", `₹${formatNumber(issue.issuePrice)}`]);
  if (issue.lotSize) facts.push(["Lot size", `${formatNumber(issue.lotSize)} shares`]);
  if (issue.minInvestment) facts.push(["Minimum investment", `₹${formatNumber(issue.minInvestment)}`, "1 lot at upper band"]);
  const upperPrice = issue.issuePrice ?? issue.bandMax;
  if (issue.sharesOffered) {
    if (upperPrice) {
      facts.push([
        "Issue size",
        formatCrore(issue.sharesOffered * upperPrice),
        `${formatShares(issue.sharesOffered)} · approx. at ${issue.issuePrice ? "issue price" : "upper band"}`,
      ]);
    } else {
      facts.push(["Shares offered", formatShares(issue.sharesOffered)]);
    }
  }
  if (issue.faceValue) facts.push(["Face value", `₹${formatNumber(issue.faceValue)}`]);
  if (issue.isin) facts.push(["ISIN", issue.isin]);
  if (!facts.length) return null;
  const list = element("dl", "facts");
  for (const [label, value, note] of facts) {
    const item = element("div", "fact");
    const detail = element("dd", "", value);
    if (note) detail.append(element("small", "", note));
    item.append(element("dt", "", label), detail);
    list.append(item);
  }
  return list;
}

function buildDatesNode(issue) {
  const entries = [
    ["Bidding opens", issue.dates.open, false],
    ["Bidding closes", issue.dates.close, false],
    ["Allotment", issue.dates.allotment, issue.dates.allotmentExpected],
    ["Listing", issue.dates.listing, issue.dates.listingExpected],
  ].filter(([, date]) => Boolean(date));
  if (!entries.length) return null;
  const today = indianDate();
  const dates = element("div", "dates");
  for (const [label, date, expected] of entries) {
    const item = element("div", "date-item");
    if (date < today) item.classList.add("is-past");
    else if (date === today) item.classList.add("is-today");
    const heading = element("span", "date-label", label);
    if (expected) heading.append(element("em", "expected-tag", "Expected"));
    item.append(heading, element("strong", "date-value", shortDate(date)));
    dates.append(item);
  }
  return dates;
}

function updateSharesField() {
  const allotted = resultForm.elements.status.value === "allotted";
  sharesField.hidden = !allotted;
  resultForm.elements.shares.required = allotted;
  resultForm.elements.shares.disabled = !allotted;
}

function openResult(issue, profile) {
  resultTarget = { issueId: issue.id, profileId: profile.id };
  const prior = issueRecordedResults(issue)[profile.id];
  document.querySelector("#result-context").textContent = `${issue.name} · ${profile.label}`;
  openForm(resultForm);
  resultForm.elements.status.value = prior?.status ?? "pending";
  resultForm.elements.shares.value = prior?.shares ?? "";
  updateSharesField();
}

function buildRegistrarSelect(issue, lookup) {
  const select = document.createElement("select");
  select.id = "registrar-override";
  let autoLabel = "Auto-detect (not found)";
  if (lookupService === "loading") autoLabel = "Auto-detect (loading registrar lists…)";
  else if (lookupService === "unavailable") autoLabel = "Auto-detect (registrar lists unavailable)";
  else if (lookupService === "local_file") autoLabel = "Auto-detect (needs local server)";
  else if (lookup.detectedKey && registrars[lookup.detectedKey]) autoLabel = `Auto (${registrars[lookup.detectedKey].name})`;
  select.add(new Option(autoLabel, "auto"));
  for (const [key, definition] of Object.entries(registrars)) select.add(new Option(definition.name, key));
  select.value = Object.hasOwn(state.registrarChoices, issue.id) ? state.registrarChoices[issue.id] : "auto";
  select.setAttribute("aria-label", `Registrar for ${issue.name}`);
  select.addEventListener("change", () => {
    const choices = { ...state.registrarChoices };
    if (select.value === "auto") delete choices[issue.id];
    else choices[issue.id] = select.value;
    if (save({ ...state, registrarChoices: choices })) renderResults();
  });
  return select;
}

function buildSourceLinks(issue) {
  const links = element("div", "issue-links");
  if (issue.prospectus.rhp) links.append(externalLink("View RHP on SEBI ↗", issue.prospectus.rhp));
  if (issue.prospectus.drhp) links.append(externalLink("View DRHP on SEBI ↗", issue.prospectus.drhp));
  if (issue.tracker) links.append(externalLink("IPO tracker ↗", issue.tracker));
  return links.childElementCount ? links : null;
}

function resultTone(status) {
  switch (status) {
    case "allotted": return "allotted";
    case "not_allotted":
    case "notAllotted": return "notAllotted";
    case "no_record":
    case "noRecord": return "noRecord";
    case "verification_required":
    case "busy": return "warn";
    case "checking":
    case "pending": return "pending";
    case "unavailable": return "unavailable";
    default: return "";
  }
}

function resultText(result, lookup) {
  switch (result?.status) {
    case "allotted": {
      const shares = Number(result.shares ?? 0);
      return shares === 1 ? "1 share allotted" : `${formatNumber(shares)} shares allotted`;
    }
    case "not_allotted":
    case "notAllotted": return "Not allotted";
    case "no_record":
    case "noRecord": return "No application found";
    case "verification_required": {
      const name = lookup?.definition?.name;
      return name ? `Verification needed — finish on ${name}` : "Verification needed — finish on registrar portal";
    }
    case "busy": return "Registrar busy — try again shortly";
    case "checking": return "Checking…";
    case "unavailable": return "Check unavailable — try again";
    case "pending": return "Pending";
    default: return "Unchecked";
  }
}

function buildLookupPanel(issue, lookup) {
  const panel = element("div", "lookup-panel");
  const message = element("p", "lookup-message", "");
  message.setAttribute("role", "status");
  const actions = element("div", "lookup-actions");
  panel.append(message, actions);
  let update = () => {};

  if (lookupService === "unavailable") {
    message.textContent = "Registrar IPO lists couldn’t be loaded, so live checks are off. You can still record results manually.";
    actions.append(button("Retry registrar lists", "secondary", () => void loadLookupService(true)));
  } else if (lookupService === "local_file") {
    message.textContent = "Live checks need the local server. Open the tracker at http://127.0.0.1:4173 (npm start), or record results manually.";
  } else if (lookupService === "loading") {
    message.textContent = "Loading registrar IPO lists…";
  } else if (lookup.canCheck) {
    const definition = lookup.definition;
    const check = button(`Check with ${definition.name}`, "primary", () => void checkAllotment(issue, lookup));
    update = () => {
      const count = state.profiles.filter((profile) => selectedProfiles.has(profile.id)).length;
      check.disabled = !count || Boolean(runningIssue);
      if (runningIssue === issue.id) message.textContent = `Checking selected PANs with ${definition.name}…`;
      else if (runningIssue) message.textContent = "Another check is running. Wait for it to finish.";
      else if (count) message.textContent = `${count} ${count === 1 ? "PAN" : "PANs"} selected. Only these PANs are sent to ${definition.name} when you press Check.`;
      else if (!state.profiles.length) message.textContent = `Add a PAN profile to run a live check with ${definition.name}.`;
      else message.textContent = "Select at least one PAN above to run a live check.";
    };
    update();
    actions.append(check);
    if (definition.portal) actions.append(externalLink(`Open ${definition.name} ↗`, definition.portal, "link-button"));
  } else if (lookup.definition) {
    const definition = lookup.definition;
    message.textContent = registrarUnavailable.has(lookup.registrarKey)
      ? `${definition.name}’s IPO list is temporarily unavailable. You can check on its portal.`
      : definition.automated
      ? `${definition.name} hasn’t listed this IPO for online checks yet. Open their portal to check, then record the result.`
      : `Automatic checks aren’t available for ${definition.name}. Open their portal to check, then record the result.`;
    if (definition.portal) actions.append(externalLink(`Open ${definition.name} portal ↗`, definition.portal, "link-button"));
  } else {
    message.textContent = "Registrar not detected yet. Choose the registrar above for a portal link, or record results manually.";
  }
  return { panel, update };
}

async function checkAllotment(issue, lookup) {
  if (runningIssue || !lookup.canCheck) return;
  if (Date.now() < nextPanCheckAt) {
    showNotice("The checker is cooling down. Try again shortly or open the registrar’s portal.");
    return;
  }
  const selected = state.profiles.filter((profile) => selectedProfiles.has(profile.id));
  if (!selected.length) return;
  runningIssue = issue.id;
  const outcomes = liveResults.get(issue.id) ?? new Map();
  liveResults.set(issue.id, outcomes);
  for (const profile of selected) outcomes.set(profile.id, { status: "checking" });
  renderResults();

  try {
    for (let offset = 0; offset < selected.length; offset += 3) {
      const batch = selected.slice(offset, offset + 3);
      const response = await fetch("/api/allotment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ registrar: lookup.registrarKey, issueId: lookup.match.id, pans: batch.map((profile) => profile.pan) }),
        signal: AbortSignal.timeout(90000),
      });
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        // Handled below as an unavailable check.
      }
      if (response.status === 429) {
        nextPanCheckAt = Date.now() + (Number(response.headers.get("Retry-After")) || 60) * 1000;
        for (const profile of selected.slice(offset)) outcomes.set(profile.id, { status: "busy" });
        showNotice(payload?.error || "The lookup limit has been reached. Try again later or open the registrar’s portal.");
        return;
      }
      if (!response.ok || !Array.isArray(payload?.results) || payload.results.length !== batch.length) {
        throw new Error(payload?.error || "The allotment check was unavailable.");
      }
      batch.forEach((profile, index) => outcomes.set(profile.id, payload.results[index]));
      renderResults();
    }
  } catch (error) {
    for (const profile of selected) {
      if (outcomes.get(profile.id)?.status === "checking") outcomes.set(profile.id, { status: "unavailable" });
    }
    let message = "The allotment check was unavailable. Check your connection and try again.";
    if (error?.name === "TimeoutError" || error?.name === "AbortError") message = "The check timed out. Try again shortly.";
    else if (error instanceof Error && error.message && !/failed to fetch|networkerror|load failed/i.test(error.message)) message = error.message;
    showNotice(message);
  } finally {
    runningIssue = undefined;
    renderResults();
  }
}

function renderProfiles() {
  if (state.profiles.length === 0) {
    const item = element("li", "profile-empty-item");
    item.append(emptyState("", "Saved PANs will appear here.", button("+ Add PAN", "secondary", openProfile)));
    profiles.replaceChildren(item);
    return;
  }
  profiles.replaceChildren(...state.profiles.map((profile) => {
    const row = element("li", "profile-row");
    const actions = element("div", "row-actions");
    const copy = button("Copy PAN", "secondary small", () => void copyPan(profile));
    copy.setAttribute("aria-label", `Copy PAN for ${profile.label}`);
    const remove = button("Remove", "quiet small", () => openRemove("profile", profile));
    remove.setAttribute("aria-label", `Remove PAN profile for ${profile.label}`);
    actions.append(copy, remove);
    row.append(identity(profile), actions);
    return row;
  }));
}

function issueRegistrarInfo(issue) {
  if (issue.id.startsWith("calendar:")) {
    const lookup = resolveLookup(issue);
    const definition = lookup.definition;
    return {
      name: definition?.name ?? "",
      portal: Boolean(definition),
      automated: Boolean(definition?.automated),
      canCheck: lookup.canCheck,
    };
  }
  const definition = registrars[issue.registrar] ?? null;
  return {
    name: definition?.name ?? "Registrar",
    portal: Boolean(definition),
    automated: Boolean(definition?.automated),
    canCheck: false,
  };
}

function buildIssueCollections() {
  const active = [];
  const closed = [];
  for (const issue of calendar) {
    const phase = issuePhase(issue);
    const entry = { issue, phase, manual: false };
    if (closedPhaseTones.has(phase.tone)) closed.push(entry);
    else active.push(entry);
  }
  active.sort((first, second) => first.issue.dates.close.localeCompare(second.issue.dates.close));
  closed.sort((first, second) => second.issue.dates.close.localeCompare(first.issue.dates.close));
  const manual = state.issues.map((issue) => ({
    issue,
    phase: { tone: "manual", label: "Added manually", detail: "" },
    manual: true,
  }));
  const all = [...active, ...closed, ...manual];
  const selected = all.find((entry) => entry.issue.id === state.selectedIssue) ?? all[0] ?? null;
  return { active, closed, manual, all, selected };
}

function issueHaystack(entry) {
  const { issue, phase, manual } = entry;
  if (manual) {
    const definition = registrars[issue.registrar];
    return [issue.name, definition?.name, "manual", "added manually"].filter(Boolean).join(" ").toLowerCase();
  }
  return [
    issue.name, issue.symbol, issue.exchanges, issue.industry, issue.isin, issue.about,
    phase.label, phase.detail, issueRegistrarInfo(issue).name,
  ].filter(Boolean).join(" ").toLowerCase();
}

function renderIssueOption(entry, selectedId) {
  const { issue, phase, manual } = entry;
  const info = issueRegistrarInfo(issue);
  const option = element("button", "issue-option");
  option.type = "button";
  option.dataset.issueId = issue.id;
  if (issue.id === selectedId) {
    option.classList.add("is-selected");
    option.setAttribute("aria-current", "true");
  }
  const rail = element("span", "option-rail");
  rail.classList.add(manual ? "manual" : phase.tone);
  const body = element("span", "option-body");
  body.append(element("span", "option-name", issue.name));
  const meta = element("span", "option-meta");
  if (manual) {
    meta.append(element("span", "", "Added manually"));
  } else {
    meta.append(element("span", "", phase.label), element("span", "option-dot", "·"), element("span", "", `Close ${shortDate(issue.dates.close)}`));
  }
  body.append(meta);
  const sub = element("span", "option-sub");
  const dot = element("span", "mini-dot");
  if (info.canCheck) dot.classList.add("live");
  else if (info.portal) dot.classList.add("portal");
  let registrarText = info.name;
  if (!registrarText) {
    if (lookupService === "loading") registrarText = "Matching registrar…";
    else if (lookupService === "unavailable") registrarText = "Registrar lists unavailable";
    else registrarText = "Registrar not detected";
  }
  sub.append(dot, element("span", "", registrarText));
  body.append(sub);
  option.append(rail, body);
  if (info.canCheck) option.append(element("span", "option-tag live", "Live"));
  else if (manual) option.append(element("span", "option-tag manual", "Manual"));
  else if (info.portal) option.append(element("span", "option-tag portal", "Portal"));
  option.addEventListener("click", (event) => selectIssue(issue.id, event.detail === 0));
  return option;
}

function renderIssueList(model = buildIssueCollections()) {
  const previousScroll = issueList.scrollTop;
  const tokens = issueQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matchesQuery = (entry) => {
    if (!tokens.length) return true;
    const haystack = issueHaystack(entry);
    return tokens.every((token) => haystack.includes(token));
  };
  const matchesFilter = (entry) => {
    switch (issueFilter) {
      case "checkable": return issueRegistrarInfo(entry.issue).canCheck;
      case "open": return !entry.manual && !closedPhaseTones.has(entry.phase.tone);
      case "closed": return !entry.manual && closedPhaseTones.has(entry.phase.tone);
      default: return true;
    }
  };

  issueList.replaceChildren();
  let visible = 0;
  const groups = [
    ["Ready to check", [...model.closed, ...model.active].filter((entry) => issueRegistrarInfo(entry.issue).canCheck)],
    ["Open & upcoming", model.active.filter((entry) => !issueRegistrarInfo(entry.issue).canCheck)],
    ["Recently closed", model.closed.filter((entry) => !issueRegistrarInfo(entry.issue).canCheck)],
    ["Added manually", model.manual],
  ];
  for (const [label, entries] of groups) {
    const filtered = entries.filter((entry) => matchesQuery(entry) && matchesFilter(entry));
    if (!filtered.length) continue;
    visible += filtered.length;
    const group = element("section", "issue-group");
    const heading = element("div", "issue-group-head");
    heading.append(element("span", "issue-group-label", label), element("span", "issue-group-count", String(filtered.length)));
    const list = element("ul", "issue-options");
    for (const entry of filtered) {
      const item = element("li", "");
      item.append(renderIssueOption(entry, model.selected?.issue.id));
      list.append(item);
    }
    group.append(heading, list);
    issueList.append(group);
  }

  if (!visible) {
    const empty = element("div", "list-empty");
    empty.append(element("p", "", issueQuery.trim() || issueFilter !== "all" ? "No IPOs match your search or filter." : "No IPOs available yet."));
    if (issueQuery.trim() || issueFilter !== "all") {
      empty.append(button("Clear search & filters", "secondary small", () => {
        issueQuery = "";
        issueSearch.value = "";
        issueFilter = "all";
        updateSearchClear();
        syncFilterButtons();
        renderIssueList();
        issueSearch.focus();
      }));
    }
    issueList.append(empty);
  }

  const total = model.all.length;
  if (!total) issueCount.textContent = "0";
  else if (visible === total) issueCount.textContent = `${visible} IPO${visible === 1 ? "" : "s"}`;
  else issueCount.textContent = `${visible} of ${total}`;

  statTotal.textContent = String(total);
  const liveTotal = model.all.filter((entry) => issueRegistrarInfo(entry.issue).canCheck).length;
  statLive.textContent = lookupService === "ready" ? String(liveTotal) : lookupService === "loading" ? "…" : "—";
  statProfiles.textContent = String(state.profiles.length);
  issueList.scrollTop = previousScroll;
}

function updateSearchClear() {
  clearSearch.hidden = issueQuery.length === 0;
}

function syncFilterButtons() {
  for (const buttonNode of filterButtons) {
    const active = buttonNode.dataset.filter === issueFilter;
    buttonNode.classList.toggle("is-active", active);
    buttonNode.setAttribute("aria-pressed", String(active));
  }
}

function selectIssue(id, keepFocus = false) {
  if (!save({ ...state, selectedIssue: id })) return;
  renderResults();
  if (keepFocus) {
    [...issueList.querySelectorAll(".issue-option")].find((node) => node.dataset.issueId === id)?.focus();
  } else if (window.matchMedia("(max-width: 900px)").matches) {
    results.closest(".panel")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function renderCalendarIssue(issue) {
  const phase = issuePhase(issue);
  const lookup = resolveLookup(issue);
  const card = element("article", "issue-card");
  const head = element("div", "issue-head");
  const title = element("div", "issue-title");
  const kicker = element("div", "issue-kicker");
  kicker.append(element("span", `phase ${phase.tone}`, phase.label));
  if (phase.detail) kicker.append(element("span", "phase-detail", phase.detail));
  title.append(kicker);
  title.append(element("h3", "issue-name", issue.name));
  const meta = [
    issue.exchanges ? `${issue.exchanges} mainboard` : "",
    issue.symbol ? `Symbol ${issue.symbol}` : "",
    issue.industry,
  ].filter(Boolean).join(" · ");
  if (meta) title.append(element("p", "issue-meta-line", meta));
  head.append(title);
  card.append(head);
  if (issue.about) card.append(element("p", "issue-about", issue.about));
  const facts = buildFactsNode(issue);
  if (facts) card.append(facts);
  const dates = buildDatesNode(issue);
  if (dates) card.append(dates);
  const issueMeta = element("div", "issue-meta");
  const regLabel = element("label", "registrar-pick");
  regLabel.append(element("span", "field-label", "Registrar"));
  regLabel.append(buildRegistrarSelect(issue, lookup));
  issueMeta.append(regLabel);
  const links = buildSourceLinks(issue);
  if (links) issueMeta.append(links);
  card.append(issueMeta);
  card.append(element("p", "hint registrar-summary", registrarSummary(lookup)));

  results.replaceChildren(card);
  if (!state.profiles.length) {
    results.append(emptyState("No PAN profiles yet", "Add the PANs you want to check. They stay in this browser.", button("+ Add PAN", "secondary", openProfile)));
    const panel = buildLookupPanel(issue, lookup);
    results.append(panel.panel);
    panel.update();
    return;
  }

  let updateLookup = () => {};
  const list = element("ul", "result-list");
  for (const profile of state.profiles) {
    const row = element("li", "result-row");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedProfiles.has(profile.id);
    checkbox.disabled = runningIssue === issue.id;
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) selectedProfiles.add(profile.id);
      else selectedProfiles.delete(profile.id);
      updateLookup();
    });
    const choice = element("label", "profile-choice");
    choice.append(checkbox, identity(profile));
    const live = liveResults.get(issue.id)?.get(profile.id);
    const saved = issueRecordedResults(issue)[profile.id];
    const shown = live ?? saved;
    const resultBox = element("div", "row-result");
    resultBox.append(element("span", `status ${resultTone(shown?.status)}`, resultText(shown, lookup)));
    if (live && live.status !== "checking") resultBox.append(element("span", "result-source", "live"));
    else if (!live && saved) resultBox.append(element("span", "result-source", "saved"));
    const actions = element("div", "row-actions");
    const copy = button("Copy PAN", "secondary small", () => void copyPan(profile));
    copy.setAttribute("aria-label", `Copy PAN for ${profile.label}`);
    const record = button(saved ? "Edit result" : "Record result", "secondary small", () => openResult(issue, profile));
    record.setAttribute("aria-label", `${saved ? "Edit" : "Record"} result for ${profile.label}`);
    actions.append(copy, record);
    resultBox.append(actions);
    row.append(choice, resultBox);
    list.append(row);
  }
  results.append(list);
  const panel = buildLookupPanel(issue, lookup);
  updateLookup = panel.update;
  results.append(panel.panel);
  updateLookup();
}

function renderManualIssue(issue) {
  const definition = registrars[issue.registrar] ?? null;
  const card = element("article", "issue-card");
  const head = element("div", "issue-head");
  const title = element("div", "issue-title");
  const kicker = element("div", "issue-kicker");
  kicker.append(element("span", "phase manual", "Added manually"));
  title.append(kicker);
  title.append(element("h3", "issue-name", issue.name));
  title.append(element("p", "issue-meta-line", `${definition?.name ?? "Registrar"} · result tracking only`));
  head.append(title);
  card.append(head);
  const actions = element("div", "issue-links");
  if (definition?.portal) actions.append(externalLink(`Open ${definition.name} portal ↗`, definition.portal, "link-button"));
  actions.append(button("Remove IPO", "quiet", () => openRemove("issue", issue)));
  card.append(actions);
  card.append(element("p", "hint", "Check each PAN on the registrar's portal, then record the result for that PAN."));
  results.replaceChildren(card);

  if (!state.profiles.length) {
    results.append(emptyState("No PAN profiles yet", "Add a PAN profile to record results for this IPO.", button("+ Add PAN", "secondary", openProfile)));
    return;
  }
  const list = element("ul", "result-list");
  for (const profile of state.profiles) {
    const row = element("li", "result-row");
    const saved = issue.results[profile.id];
    const resultBox = element("div", "row-result");
    resultBox.append(element("span", `status ${resultTone(saved?.status)}`, resultText(saved)));
    if (saved) resultBox.append(element("span", "result-source", "saved"));
    const rowActions = element("div", "row-actions");
    const copy = button("Copy PAN", "secondary small", () => void copyPan(profile));
    copy.setAttribute("aria-label", `Copy PAN for ${profile.label}`);
    const record = button(saved ? "Edit result" : "Record result", "secondary small", () => openResult(issue, profile));
    record.setAttribute("aria-label", `${saved ? "Edit" : "Record"} result for ${profile.label}`);
    rowActions.append(copy, record);
    resultBox.append(rowActions);
    row.append(identity(profile), resultBox);
    list.append(row);
  }
  results.append(list);
}

function renderResults() {
  const model = buildIssueCollections();
  renderIssueList(model);
  const selected = model.selected;
  if (!selected) {
    results.replaceChildren(emptyState("No IPOs to display", "Current and recently closed mainboard IPOs appear here when the calendar loads. You can also add an IPO manually."));
    return;
  }
  if (selected.issue.id.startsWith("calendar:")) renderCalendarIssue(selected.issue);
  else renderManualIssue(selected.issue);
}

function render() {
  renderProfiles();
  renderResults();
}

function finishSave(event, next, message) {
  const form = event.currentTarget;
  if (!save(next, form)) return;
  form.closest("dialog").close();
  render();
  showNotice(message);
}

profileForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const label = profileForm.elements.label.value.trim();
  const pan = profileForm.elements.pan.value.trim().toUpperCase();
  const error = profileForm.querySelector(".form-error");
  if (!label || !panFormat.test(pan)) {
    error.textContent = "Enter a profile name and a PAN in the format ABCDE1234F.";
    return;
  }
  if (state.profiles.some((profile) => profile.pan === pan)) {
    error.textContent = "This PAN already has a profile.";
    return;
  }
  const profile = { id: crypto.randomUUID(), label, pan };
  finishSave(event, { ...state, profiles: [...state.profiles, profile] }, "PAN profile saved.");
});

issueForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const name = issueForm.elements.name.value.trim();
  const registrar = issueForm.elements.registrar.value;
  const error = issueForm.querySelector(".form-error");
  if (!name || !Object.hasOwn(defaultRegistrars, registrar)) {
    error.textContent = "Enter a company name and select its registrar.";
    return;
  }
  if (state.issues.some((issue) => issue.name.toLowerCase() === name.toLowerCase() && issue.registrar === registrar)) {
    error.textContent = "This IPO is already saved.";
    return;
  }
  const issue = { id: crypto.randomUUID(), name, registrar, results: {} };
  finishSave(event, { ...state, issues: [...state.issues, issue], selectedIssue: issue.id }, "IPO saved.");
});

resultForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const { issueId, profileId } = resultTarget ?? {};
  const issue = issueId ? findIssue(issueId) : null;
  const error = resultForm.querySelector(".form-error");
  if (!issue || !state.profiles.some((profile) => profile.id === profileId)) {
    error.textContent = "This IPO or PAN profile was removed.";
    return;
  }
  const status = resultForm.elements.status.value;
  if (!manualStatuses.has(status)) {
    error.textContent = "Choose an allotment status.";
    return;
  }
  const result = { status };
  if (status === "allotted") {
    const shares = resultForm.elements.shares.valueAsNumber;
    if (!Number.isSafeInteger(shares) || shares < 1) {
      error.textContent = "Enter the number of shares allotted as a whole number above 0.";
      return;
    }
    result.shares = shares;
  }
  let next;
  if (issue.id.startsWith("calendar:")) {
    const current = state.calendarResults[issue.id] ?? {};
    next = { ...state, calendarResults: { ...state.calendarResults, [issue.id]: { ...current, [profileId]: result } } };
  } else {
    next = {
      ...state,
      issues: state.issues.map((item) => item.id === issue.id ? { ...item, results: { ...item.results, [profileId]: result } } : item),
    };
  }
  finishSave(event, next, "Allotment result saved.");
});

removeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const { kind, id } = removeTarget ?? {};
  let next = { ...state };
  if (kind === "profile") {
    next.profiles = state.profiles.filter((profile) => profile.id !== id);
    selectedProfiles.delete(id);
    next.issues = state.issues.map((issue) => {
      const issueResults = { ...issue.results };
      delete issueResults[id];
      return { ...issue, results: issueResults };
    });
    const calendarResults = {};
    for (const [issueId, issueResults] of Object.entries(state.calendarResults)) {
      const copy = { ...issueResults };
      delete copy[id];
      calendarResults[issueId] = copy;
    }
    next.calendarResults = calendarResults;
  } else {
    next.issues = state.issues.filter((issue) => issue.id !== id);
    if (next.selectedIssue === id) next.selectedIssue = next.issues[0]?.id ?? null;
    const choices = { ...state.registrarChoices };
    delete choices[id];
    next.registrarChoices = choices;
  }
  finishSave(event, next, kind === "profile" ? "PAN profile removed." : "IPO removed.");
});

issueSearch.addEventListener("input", () => {
  issueQuery = issueSearch.value;
  updateSearchClear();
  renderIssueList();
});
issueSearch.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown") {
    const first = issueList.querySelector(".issue-option");
    if (first) {
      event.preventDefault();
      first.focus();
    }
  } else if (event.key === "Escape" && issueSearch.value) {
    event.preventDefault();
    issueQuery = "";
    issueSearch.value = "";
    updateSearchClear();
    renderIssueList();
  }
});
clearSearch.addEventListener("click", () => {
  issueQuery = "";
  issueSearch.value = "";
  updateSearchClear();
  renderIssueList();
  issueSearch.focus();
});
for (const buttonNode of filterButtons) {
  buttonNode.addEventListener("click", () => {
    issueFilter = buttonNode.dataset.filter || "all";
    syncFilterButtons();
    renderIssueList();
  });
}
issueList.addEventListener("keydown", (event) => {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const options = [...issueList.querySelectorAll(".issue-option")];
  const current = options.indexOf(document.activeElement);
  if (current === -1) return;
  let next = current;
  if (event.key === "ArrowDown") next = Math.min(options.length - 1, current + 1);
  else if (event.key === "ArrowUp") next = Math.max(0, current - 1);
  else if (event.key === "Home") next = 0;
  else if (event.key === "End") next = options.length - 1;
  event.preventDefault();
  options[next]?.focus();
});

resultForm.elements.status.addEventListener("change", updateSharesField);
document.querySelector("#add-profile").addEventListener("click", openProfile);
document.querySelector("#add-issue").addEventListener("click", openIssue);
retryCalendar.addEventListener("click", () => void loadCalendar(true));
refreshRegistrars.addEventListener("click", () => void loadLookupService(true));
document.querySelectorAll("[data-close]").forEach((node) => {
  node.addEventListener("click", () => node.closest("dialog").close());
});
document.querySelector("#copy-dialog").addEventListener("close", (event) => {
  event.currentTarget.querySelector("input").value = "";
});

registrarSelect.add(new Option("Choose a registrar", "", true, true));
for (const [key, definition] of Object.entries(defaultRegistrars)) registrarSelect.add(new Option(definition.name, key));

window.addEventListener("storage", (event) => {
  if (event.key === storageKey || event.key === null) {
    load();
    render();
  }
});

updateSearchClear();
syncFilterButtons();
load();
render();
function refreshVisibleData() {
  if (document.hidden) return;
  void loadCalendar();
  if (lookupService !== "local_file") void loadLookupService();
}

refreshVisibleData();
document.addEventListener("visibilitychange", refreshVisibleData);
window.setInterval(refreshVisibleData, registrarInterval);
