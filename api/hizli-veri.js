"use strict";

const {
  govdeOku,
  kampanyaVeHarcamaOku,
  gercekDurumHesapla,
  appsScriptPost
} = require("./_lib/googleAds");

const HIZLI_SOGUMA_MS = (15 * 60 + 2) * 1000;

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, mesaj: "Yalnızca POST desteklenir." });
  }

  try {
    const body = govdeOku(req);
    const id = String(body.id || "").trim();
    const tok = String(body.tok || "").trim();

    const dog = await appsScriptPost({ islem: "api_dogrula", id, tok });
    if (!dog || !dog.ok) {
      return res.status(200).json(dog || { ok: false, kod: "oturum_bitti", mesaj: "Oturum doğrulanamadı." });
    }

    const sonMs = Number(dog.son_hizli_ms || 0);
    if (sonMs > 0 && (Date.now() - sonMs) < HIZLI_SOGUMA_MS) {
      return res.status(200).json({
        ok: true,
        onbellekten: true,
        gercek_durum: dog.gercek_durum,
        gercek_durum_detay: dog.gercek_durum_detay,
        omur_maliyet: dog.omur_maliyet,
        mevcut_bakiye: dog.mevcut_bakiye,
        toplam_odeme: dog.toplam_odeme,
        son_hizli_ms: sonMs
      });
    }

    try {
      const veri = await kampanyaVeHarcamaOku(dog.ads_id);
      const durum = gercekDurumHesapla(veri.yonetilen, dog.oto_acik, dog.oto_plan);

      const kayit = await appsScriptPost({
        islem: "api_sonuc_yaz",
        id: dog.id,
        gercek_durum: durum.kod,
        gercek_durum_detay: durum.detay,
        omur_maliyet: veri.omurMaliyet,
        hizli_guncelleme: true
      });

      return res.status(200).json({
        ok: true,
        onbellekten: false,
        gercek_durum: durum.kod,
        gercek_durum_detay: durum.detay,
        omur_maliyet: kayit && kayit.ok ? kayit.omur_maliyet : veri.omurMaliyet,
        mevcut_bakiye: kayit && kayit.ok ? kayit.mevcut_bakiye : dog.mevcut_bakiye,
        toplam_odeme: kayit && kayit.ok ? kayit.toplam_odeme : dog.toplam_odeme,
        son_hizli_ms: kayit && kayit.ok ? kayit.son_hizli_ms : Date.now()
      });
    } catch (_) {
      return res.status(200).json({
        ok: true,
        onbellekten: true,
        gercek_durum: dog.gercek_durum,
        gercek_durum_detay: dog.gercek_durum_detay,
        omur_maliyet: dog.omur_maliyet,
        mevcut_bakiye: dog.mevcut_bakiye,
        toplam_odeme: dog.toplam_odeme,
        son_hizli_ms: sonMs
      });
    }
  } catch (err) {
    return res.status(200).json({ ok: false, mesaj: err.message || "Hızlı veri alınamadı." });
  }
};
