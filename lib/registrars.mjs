import { getMufgIssues } from "./mufg.mjs";
import { getKfinIssues } from "./kfin.mjs";
import { getBigshareIssues } from "./bigshare.mjs";

const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const cacheTime = 5 * 60 * 1000;
let catalogueCache;
let catalogueRequest;

export const registrars = {
  mufg: {
    name: "MUFG Intime India",
    portal: "https://in.mpms.mufg.com/Initial_Offer/public-issues.html",
    automated: true,
  },
  kfin: {
    name: "KFin Technologies",
    portal: "https://ipostatus.kfintech.com/",
    automated: true,
  },
  bigshare: {
    name: "Bigshare Services",
    portal: "https://ipo.bigshareonline.com/IPO_Status.html",
    automated: true,
  },
  cameo: {
    name: "Cameo Corporate Services",
    portal: "https://ipo.cameoindia.com/",
    automated: false,
  },
  skyline: {
    name: "Skyline Financial Services",
    portal: "https://www.skylinerta.com/display_ipo_rightissue_allotment.php",
    automated: false,
  },
  maashitla: {
    name: "Maashitla Securities",
    portal: "https://www.maashitla.com/allotment-status/public-issues",
    automated: false,
  },
  purva: {
    name: "Purva Sharegistry",
    portal: "https://www.purvashare.com/investor-service/ipo-query",
    automated: false,
  },
  integrated: {
    name: "Integrated Registry",
    portal: "https://ipostatus.integratedregistry.in/IPOlink_v2.aspx",
    automated: false,
  },
};

// Keep this identical to companyKey() in app.js so calendar names match registrar lists.
export function companyKey(name) {
  let key = String(name ?? "").toLowerCase().replace(/&/g, " and ");
  key = key.replace(/\b(?:limited|ltd|private|pvt)\b/g, " ");
  key = key.replace(/[^a-z0-9]+/g, " ").trim();
  key = key.replace(/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+20\d{2}$/g, "").trim();
  while (/\b(?:ipo|ncd|ncds)$/.test(key)) key = key.replace(/\b(?:ipo|ncd|ncds)$/, "").trim();
  return key.replace(/[^a-z0-9]/g, "");
}

async function fetchText(url, timeout = 8000) {
  const response = await fetch(url, {
    headers: { "User-Agent": userAgent, Accept: "text/html,application/xhtml+xml" },
    redirect: "follow",
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error(`Request failed for ${new URL(url).host}`);
  return response.text();
}

function decodeEntities(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseSelect(html, selectPattern) {
  const select = html.match(selectPattern)?.[0];
  if (!select) throw new Error("Expected company selector was not found");
  const issues = [];
  for (const match of select.matchAll(/<option[^>]*value=["']([^"']*)["'][^>]*>([\s\S]*?)<\/option>/gi)) {
    const id = match[1].trim();
    const name = decodeEntities(match[2].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    if (id && name && !/^-+/.test(name) && !/^select/i.test(name)) issues.push({ id, name });
  }
  return issues;
}

async function getSkylineIssues() {
  const html = await fetchText("https://www.skylinerta.com/display_ipo_rightissue_allotment.php");
  return parseSelect(html, /<select[^>]*id=["']?company["']?[\s\S]*?<\/select>/i);
}

async function getCameoIssues() {
  const html = await fetchText("https://ipostatus1.cameoindia.com/");
  return parseSelect(html, /<select[^>]*name=["']?drpCompany["']?[\s\S]*?<\/select>/i).filter((item) => item.id !== "0");
}

async function getPurvaIssues() {
  const html = await fetchText("https://www.purvashare.com/investor-service/ipo-query");
  return parseSelect(html, /<select[^>]*name=["']?company_id["']?[\s\S]*?<\/select>/i);
}

async function getIntegratedIssues() {
  const html = await fetchText("https://ipostatus.integratedregistry.in/IPOlink_v2.aspx");
  return parseSelect(html, /<select[^>]*name=["']?CompDdl2["']?[\s\S]*?<\/select>/i).filter((item) => item.id !== "0");
}

export async function getRegistrarCatalogue({ shareInFlight = true } = {}) {
  if (catalogueCache?.expires > Date.now()) return catalogueCache.catalogue;
  if (!shareInFlight) return refreshRegistrarCatalogue();
  catalogueRequest ??= refreshRegistrarCatalogue().finally(() => { catalogueRequest = undefined; });
  return catalogueRequest;
}

async function refreshRegistrarCatalogue() {
  const sources = [
    ["mufg", getMufgIssues],
    ["kfin", getKfinIssues],
    ["bigshare", getBigshareIssues],
    ["skyline", getSkylineIssues],
    ["cameo", getCameoIssues],
    ["purva", getPurvaIssues],
    ["integrated", getIntegratedIssues],
  ];
  const settled = await Promise.allSettled(sources.map(([, load]) => load()));
  const issues = [];
  const unavailable = [];
  for (const [index, outcome] of settled.entries()) {
    const registrar = sources[index][0];
    if (outcome.status !== "fulfilled") {
      unavailable.push(registrar);
      continue;
    }
    for (const item of outcome.value) {
      if (!item?.id || typeof item.name !== "string" || !item.name) continue;
      issues.push({ registrar, id: String(item.id), name: item.name, key: companyKey(item.name) });
    }
  }
  if (unavailable.length === sources.length) throw new Error("No registrar IPO lists are available");
  const catalogue = { registrars, issues, checkedAt: Date.now(), unavailable };
  catalogueCache = { catalogue, expires: Date.now() + cacheTime };
  return catalogue;
}
