"use strict";

const VERSION_LIST = process.env.GOOGLE_ADS_API_VERSION
  ? [String(process.env.GOOGLE_ADS_API_VERSION).trim()]
  : ["v26", "v25", "v24", "v23", "v22", "v21", "v20", "v19"];

const YONETIM_ETIKET_ADI = "PANEL";
const GUN_ADS_ADLARI = {
  "1": "MONDAY", "2": "TUESDAY", "3": "WEDNESDAY", "4": "THURSDAY",
  "5": "FRIDAY", "6": "SATURDAY", "7": "SUNDAY"
};
const SHORT_TO_GUN = {
  Mon: "1", Tue: "2", Wed: "3", Thu: "4", Fri: "5", Sat: "6", Sun: "7"
};

let cachedAccessToken = null;
let tokenExpiresAt = 0;
let activeVersion = null;

function govdeOku(req) {
  if (!req || !req.body) return {};
  if (typeof req.body === "object") return req.body;
  try { return JSON.parse(String(req.body)); } catch (_) { return {}; }
}

function adsIdRakam(v) {
  return String(v == null ? "" : v).replace(/\D/g, "");
}

async function getAccessToken() {
  if (cachedAccessToken && Date.now() < tokenExpiresAt) {
    return cachedAccessToken;
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_ADS_CLIENT_ID || "",
      client_secret: process.env.GOOGLE_ADS_CLIENT_SECRET || "",
      refresh_token: process.env.GOOGLE_ADS_REFRESH_TOKEN || "",
      grant_type: "refresh_token"
    })
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    const err = new Error("OAuth erişim bileti alınamadı.");
    err.status = res.status;
    err.detail = data;
    throw err;
  }
  cachedAccessToken = data.access_token;
  tokenExpiresAt = Date.now() + Math.max(60, (Number(data.expires_in) || 3600) - 300) * 1000;
  return cachedAccessToken;
}

async function adsRequest(customerId, pathSuffix, body) {
  const cid = adsIdRakam(customerId);
  if (cid.length < 7) throw new Error("Geçersiz Google Ads hesap kimliği.");
  const loginCid = adsIdRakam(process.env.GOOGLE_ADS_LOGIN_CUSTOMER_ID || "");
  const token = await getAccessToken();

  const headers = {
    "Content-Type": "application/json",
    Authorization: "Bearer " + token
  };
  if (loginCid) headers["login-customer-id"] = loginCid;
  if (process.env.GOOGLE_ADS_DEVELOPER_TOKEN) {
    headers["developer-token"] = String(process.env.GOOGLE_ADS_DEVELOPER_TOKEN).trim();
  }

  const candidates = activeVersion ? [activeVersion] : VERSION_LIST;
  let lastErr = null;

  for (const v of candidates) {
    const res = await fetch(`https://googleads.googleapis.com/${v}/customers/${cid}/${pathSuffix}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body)
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) {}

    if (res.status === 404 && !activeVersion) {
      lastErr = new Error("API sürümü bulunamadı: " + v);
      lastErr.status = 404;
      continue;
    }

    activeVersion = v;

    if (!res.ok) {
      const msg =
        (Array.isArray(json) && json[0] && json[0].error && json[0].error.message) ||
        (json && json.error && json.error.message) ||
        text.slice(0, 220) ||
        "Google Ads API hatası";
      const err = new Error(msg);
      err.status = res.status;
      err.detail = json || text;
      throw err;
    }
    return json;
  }
  throw lastErr || new Error("Google Ads API bağlantısı kurulamadı.");
}

async function searchStream(customerId, query) {
  const batches = await adsRequest(customerId, "googleAds:searchStream", { query });
  const rows = [];
  if (Array.isArray(batches)) {
    for (const b of batches) {
      if (b && Array.isArray(b.results)) {
        for (const r of b.results) rows.push(r);
      }
    }
  }
  return rows;
}

async function kampanyaVeHarcamaOku(customerId) {
  let rows;
  try {
    rows = await searchStream(
      customerId,
      "SELECT campaign.id, campaign.resource_name, campaign.status, campaign.serving_status, campaign.advertising_channel_type, campaign.primary_status, campaign.primary_status_reasons, campaign.labels, metrics.cost_micros FROM campaign"
    );
  } catch (_) {
    rows = await searchStream(
      customerId,
      "SELECT campaign.id, campaign.resource_name, campaign.status, campaign.serving_status, campaign.advertising_channel_type, campaign.labels, metrics.cost_micros FROM campaign"
    );
  }

  const tum = rows.map((r) => {
    const c = r.campaign || {};
    const m = r.metrics || {};
    const reasons = Array.isArray(c.primaryStatusReasons)
      ? c.primaryStatusReasons.join(",")
      : String(c.primaryStatusReasons || "");
    return {
      id: String(c.id || ""),
      resourceName: String(c.resourceName || ""),
      status: String(c.status || "").toUpperCase(),
      serving: String(c.servingStatus || "").toUpperCase(),
      channel: String(c.advertisingChannelType || "").toUpperCase(),
      primary: String(c.primaryStatus || "").toUpperCase(),
      reasons,
      labels: Array.isArray(c.labels) ? c.labels : [],
      costMicros: Number(m.costMicros || 0) || 0
    };
  });

  const aktifVeDurak = tum.filter((c) => c.status !== "REMOVED");
  let yonetilen = aktifVeDurak;
  let etiketModu = false;

  const silinmisHarcamaVar = tum.some((c) => c.status === "REMOVED" && c.costMicros > 0);
  const etiketKontrolGerekli =
    (aktifVeDurak.length > 1 || (aktifVeDurak.length === 1 && silinmisHarcamaVar)) &&
    aktifVeDurak.some((c) => c.labels.length > 0);

  if (etiketKontrolGerekli) {
    try {
      const lblRows = await searchStream(
        customerId,
        `SELECT label.resource_name FROM label WHERE label.name = '${YONETIM_ETIKET_ADI}' LIMIT 1`
      );
      const panelRes = lblRows[0] && lblRows[0].label && lblRows[0].label.resourceName;
      if (panelRes) {
        const eslesen = aktifVeDurak.filter((c) => c.labels.includes(panelRes));
        if (eslesen.length > 0) {
          yonetilen = eslesen;
          etiketModu = true;
        }
      }
    } catch (_) {}
  }

  const harcamaKaynak = etiketModu ? yonetilen : tum;
  let toplamMicros = 0;
  for (const k of harcamaKaynak) toplamMicros += k.costMicros;
  const omurMaliyet = Number((toplamMicros / 1000000).toFixed(2));

  return { yonetilen, etiketModu, omurMaliyet };
}

function nedenTurkcelestir(reasons, serving, primary) {
  const r = String(reasons || "").toUpperCase();
  if (r.includes("BILLING") || r.includes("PAYMENT") || r.includes("BUDGET_ENDED") || r.includes("ACCOUNT_BUDGET")) {
    return "Ödeme veya bakiye sorunu nedeniyle yayın durdu";
  }
  if (r.includes("ACCOUNT_PAUSED") || r.includes("ACCOUNT_CANCELLED") || r.includes("ACCOUNT_REMOVED")) {
    return "Reklam hesabı duraklatılmış veya iptal edilmiş";
  }
  if (r.includes("SUSPENDED") || serving === "SUSPENDED") return "Hesap askıda veya incelemede";
  if (r.includes("DISAPPROVED") || r.includes("POLICY")) return "Reklam politika nedeniyle reddedildi";
  if (r.includes("UNDER_REVIEW")) return "Reklam inceleme aşamasında";
  if (r.includes("AD_GROUPS_PAUSED") || r.includes("NO_AD_GROUPS") || r.includes("ADS_PAUSED") || r.includes("NO_ADS")) {
    return "Kampanya içinde aktif reklam bulunmuyor";
  }
  if (serving === "ENDED" || primary === "ENDED") return "Kampanya bitiş tarihi dolmuş";
  if (serving === "PENDING" || primary === "PENDING") return "Kampanya başlangıç tarihi bekleniyor";
  return "Yayın engeli (" + (primary || serving || "kontrol gerekli") + ")";
}

function dakikaCeyrek(saatStr, bitisMi) {
  const temiz = String(saatStr || "").trim();
  if (bitisMi && (temiz === "23:59" || temiz === "24:00")) return 1440;
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(temiz);
  if (!m) return bitisMi ? 1260 : 480;
  return parseInt(m[1], 10) * 60 + Math.floor(parseInt(m[2], 10) / 15) * 15;
}

function dakikaEnum(dk) {
  if (dk === 15) return "FIFTEEN";
  if (dk === 30) return "THIRTY";
  if (dk === 45) return "FORTY_FIVE";
  return "ZERO";
}

function planiGunlukAraliklaraCevir(planStr) {
  const p = String(planStr || "").split(";");
  const ortak = String(p[0] || "1").trim() !== "0";
  const genel = String(p[1] || "08:00-21:00").trim();
  const secili = {};
  String(p[2] || "1,2,3,4,5,6,7").split(",").forEach((x) => {
    const gNo = parseInt(x, 10);
    if (gNo >= 1 && gNo <= 7) secili[String(gNo)] = true;
  });
  const ozel = {};
  String(p[3] || "").split(",").forEach((x) => {
    const kv = x.split("=");
    if (kv.length === 2) ozel[String(parseInt(kv[0], 10))] = kv[1].trim();
  });

  const ham = { "1": [], "2": [], "3": [], "4": [], "5": [], "6": [], "7": [] };
  for (let g = 1; g <= 7; g++) {
    const k = String(g);
    if (!secili[k]) continue;
    const aralik = (ortak ? genel : (ozel[k] || genel)).split("-");
    if (aralik.length !== 2) continue;
    const bas = dakikaCeyrek(aralik[0], false);
    const bit = dakikaCeyrek(aralik[1], true);
    if (bas === bit) {
      ham[k].push([0, 1440]);
    } else if (bas < bit) {
      ham[k].push([bas, bit]);
    } else {
      ham[k].push([bas, 1440]);
      const sonrakiGun = String(g === 7 ? 1 : g + 1);
      if (bit > 0) ham[sonrakiGun].push([0, bit]);
    }
  }

  const temiz = {};
  for (let d = 1; d <= 7; d++) {
    const dk = String(d);
    const liste = ham[dk].sort((a, b) => a[0] - b[0]);
    const birlesik = [];
    for (const ar of liste) {
      if (!birlesik.length || ar[0] > birlesik[birlesik.length - 1][1]) {
        birlesik.push([ar[0], ar[1]]);
      } else {
        birlesik[birlesik.length - 1][1] = Math.max(birlesik[birlesik.length - 1][1], ar[1]);
      }
    }
    temiz[dk] = birlesik;
  }
  return temiz;
}

function zamanlayiciIcindeMiYerel(otoPlanStr) {
  const araliklarMap = planiGunlukAraliklaraCevir(otoPlanStr);
  const parcalar = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Istanbul",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(new Date());

  let wd = "Mon", hh = 0, mm = 0;
  for (const part of parcalar) {
    if (part.type === "weekday") wd = part.value;
    else if (part.type === "hour") hh = parseInt(part.value, 10) || 0;
    else if (part.type === "minute") mm = parseInt(part.value, 10) || 0;
  }
  if (hh === 24) hh = 0;
  const gunNo = SHORT_TO_GUN[wd] || "1";
  const simdiDk = hh * 60 + mm;
  const bugunAralik = araliklarMap[gunNo] || [];
  for (const a of bugunAralik) {
    if (simdiDk >= a[0] && simdiDk < a[1]) return true;
  }
  return false;
}

function gercekDurumHesapla(yonetilen, otoAcik, otoPlan) {
  if (!yonetilen || yonetilen.length === 0) {
    return { kod: "KAPALI", detay: "Hesapta aktif kampanya bulunmuyor" };
  }
  const aktifler = yonetilen.filter((c) => c.status === "ENABLED");
  if (aktifler.length === 0) {
    return { kod: "KAPALI", detay: "Kampanya duraklatıldı" };
  }

  let yayinlanabilirVar = false;
  let sorunNedeni = "";

  for (const k of aktifler) {
    const rUst = String(k.reasons || "").toUpperCase();
    const kritik = /(BILLING|PAYMENT|BUDGET_ENDED|ACCOUNT_BUDGET|ACCOUNT_PAUSED|ACCOUNT_CANCELLED|ACCOUNT_REMOVED|SUSPENDED|DISAPPROVED|NO_ADS|ADS_PAUSED|NO_AD_GROUPS|AD_GROUPS_PAUSED|NO_KEYWORDS|KEYWORDS_PAUSED|UNDER_REVIEW)/.test(rUst);
    const engel =
      (k.serving && k.serving !== "SERVING") ||
      k.primary === "NOT_ELIGIBLE" ||
      k.primary === "MISCONFIGURED" ||
      k.primary === "ENDED" ||
      k.primary === "PENDING" ||
      (k.primary === "LIMITED" && kritik);

    if (!engel) {
      yayinlanabilirVar = true;
      break;
    } else if (!sorunNedeni) {
      sorunNedeni = nedenTurkcelestir(k.reasons, k.serving, k.primary);
    }
  }

  if (!yayinlanabilirVar) {
    return { kod: "SORUN_VAR", detay: sorunNedeni || "Ödeme, bakiye veya reklam onayı nedeniyle yayın durdu" };
  }

  if (String(otoAcik || "").toUpperCase() === "ACIK" && !zamanlayiciIcindeMiYerel(otoPlan)) {
    return { kod: "ZAMANLAYICI_BEKLEMEDE", detay: "Otomatik zamanlayıcı beklemede (seçili saat aralığı dışında)" };
  }

  return { kod: "ACIK", detay: "Reklam yayında" };
}

async function appsScriptPost(govde) {
  const url = process.env.APPS_SCRIPT_URL;
  const anahtar = process.env.ADS_SCRIPT_ANAHTAR;
  if (!url || !anahtar) {
    throw new Error("Vercel ortam değişkenleri eksik (APPS_SCRIPT_URL veya ADS_SCRIPT_ANAHTAR).");
  }
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(Object.assign({}, govde, { anahtar })),
    redirect: "follow"
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch (_) {
    throw new Error("E-Tablo sunucusu geçersiz yanıt döndürdü.");
  }
}

module.exports = {
  GUN_ADS_ADLARI,
  govdeOku,
  adsIdRakam,
  adsRequest,
  searchStream,
  kampanyaVeHarcamaOku,
  planiGunlukAraliklaraCevir,
  dakikaEnum,
  gercekDurumHesapla,
  appsScriptPost
};