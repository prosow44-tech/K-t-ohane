"use strict";

const {
  GUN_ADS_ADLARI,
  govdeOku,
  adsRequest,
  searchStream,
  kampanyaVeHarcamaOku,
  planiGunlukAraliklaraCevir,
  dakikaEnum,
  gercekDurumHesapla,
  appsScriptPost
} = require("./_lib/googleAds");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, mesaj: "Yalnızca POST desteklenir." });
  }

  try {
    const body = govdeOku(req);
    const id = String(body.id || "").trim();
    const tok = String(body.tok || "").trim();
    const otoAcik = String(body.oto_acik || "").toUpperCase() === "ACIK" ? "ACIK" : "KAPALI";
    const otoPlan = String(body.oto_plan || "").trim();

    const dog = await appsScriptPost({ islem: "api_dogrula", id, tok });
    if (!dog || !dog.ok) {
      return res.status(200).json(dog || { ok: false, kod: "oturum_bitti", mesaj: "Oturum doğrulanamadı." });
    }

    const ilk = await kampanyaVeHarcamaOku(dog.ads_id);
    const standartlar = ilk.yonetilen.filter((c) => c.channel !== "PERFORMANCE_MAX");
    if (!standartlar.length) {
      return res.status(200).json({ ok: false, mesaj: "Zamanlayıcı destekleyen standart kampanya bulunamadı." });
    }

    const idler = standartlar.map((c) => c.id).filter((x) => /^\d+$/.test(x));
    const mevcutRows = await searchStream(
      dog.ads_id,
      `SELECT campaign_criterion.resource_name FROM campaign_criterion WHERE campaign_criterion.type = 'AD_SCHEDULE' AND campaign.id IN (${idler.join(",")})`
    );

    const ops = [];
    for (const r of mevcutRows) {
      const rn = r.campaignCriterion && r.campaignCriterion.resourceName;
      if (rn) ops.push({ remove: rn });
    }

    if (otoAcik === "ACIK") {
      const gunlukAraliklar = planiGunlukAraliklaraCevir(otoPlan);
      for (const camp of standartlar) {
        for (let g = 1; g <= 7; g++) {
          const gunAdi = GUN_ADS_ADLARI[String(g)];
          const araliklar = gunlukAraliklar[String(g)] || [];
          for (const a of araliklar) {
            if (a[1] > a[0]) {
              ops.push({
                create: {
                  campaign: camp.resourceName,
                  adSchedule: {
                    dayOfWeek: gunAdi,
                    startHour: Math.floor(a[0] / 60),
                    startMinute: dakikaEnum(a[0] % 60),
                    endHour: a[1] === 1440 ? 24 : Math.floor(a[1] / 60),
                    endMinute: a[1] === 1440 ? "ZERO" : dakikaEnum(a[1] % 60)
                  }
                }
              });
            }
          }
        }
      }
    }

    if (ops.length > 0) {
      await adsRequest(dog.ads_id, "campaignCriteria:mutate", { operations: ops });
    }

    if (otoAcik === "ACIK") {
      const acilacak = ilk.yonetilen
        .filter((c) => c.status !== "ENABLED")
        .map((c) => ({ update: { resourceName: c.resourceName, status: "ENABLED" }, updateMask: "status" }));
      if (acilacak.length > 0) {
        await adsRequest(dog.ads_id, "campaigns:mutate", { operations: acilacak });
        for (const c of ilk.yonetilen) c.status = "ENABLED";
      }
    }

    const durum = gercekDurumHesapla(ilk.yonetilen, otoAcik, otoPlan);

    const kayit = await appsScriptPost({
      islem: "api_sonuc_yaz",
      id: dog.id,
      yayin_komutu: otoAcik === "ACIK" ? "ACIK" : undefined,
      oto_acik: otoAcik,
      oto_plan: otoPlan,
      oto_komut_durum: "UYGULANDI",
      gercek_durum: durum.kod,
      gercek_durum_detay: durum.detay,
      omur_maliyet: ilk.omurMaliyet,
      hizli_guncelleme: true
    });

    return res.status(200).json({
      ok: true,
      oto_acik: otoAcik,
      oto_plan: kayit && kayit.ok && kayit.oto_plan ? kayit.oto_plan : otoPlan,
      oto_komut_durum: "UYGULANDI",
      gercek_durum: durum.kod,
      gercek_durum_detay: durum.detay,
      omur_maliyet: kayit && kayit.ok ? kayit.omur_maliyet : ilk.omurMaliyet,
      mevcut_bakiye: kayit && kayit.ok ? kayit.mevcut_bakiye : dog.mevcut_bakiye,
      son_hizli_ms: kayit && kayit.ok ? kayit.son_hizli_ms : Date.now()
    });
  } catch (err) {
    return res.status(200).json({
      ok: false,
      kod: err.status === 429 ? "kota_dolu" : "api_hatasi",
      mesaj: err.status === 429
        ? "Yoğunluk nedeniyle plan kaydedilemedi, birkaç saniye sonra tekrar deneyin."
        : (err.message || "Plan kaydedilemedi.")
    });
  }
};
