"use strict";

const {
  govdeOku,
  adsRequest,
  kampanyaVeHarcamaOku,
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
    const komut = String(body.komut || "").toUpperCase() === "ACIK" ? "ACIK" : "DURAKLATILDI";

    const dog = await appsScriptPost({ islem: "api_dogrula", id, tok });
    if (!dog || !dog.ok) {
      return res.status(200).json(dog || { ok: false, kod: "oturum_bitti", mesaj: "Oturum doğrulanamadı." });
    }

    const ilk = await kampanyaVeHarcamaOku(dog.ads_id);
    if (!ilk.yonetilen.length) {
      return res.status(200).json({ ok: false, mesaj: "Hesapta yönetilecek kampanya bulunamadı." });
    }

    const hedefStatus = komut === "ACIK" ? "ENABLED" : "PAUSED";
    const operations = ilk.yonetilen
      .filter((c) => c.status !== hedefStatus)
      .map((c) => ({
        update: { resourceName: c.resourceName, status: hedefStatus },
        updateMask: "status"
      }));

    if (operations.length > 0) {
      await adsRequest(dog.ads_id, "campaigns:mutate", { operations });
      for (const c of ilk.yonetilen) c.status = hedefStatus;
    }

    const durum = gercekDurumHesapla(ilk.yonetilen, dog.oto_acik, dog.oto_plan);

    const kayit = await appsScriptPost({
      islem: "api_sonuc_yaz",
      id: dog.id,
      yayin_komutu: komut,
      komut_durum: "UYGULANDI",
      gercek_durum: durum.kod,
      gercek_durum_detay: durum.detay,
      omur_maliyet: ilk.omurMaliyet,
      hizli_guncelleme: true
    });

    return res.status(200).json({
      ok: true,
      yayin_komutu: komut,
      komut_durum: "UYGULANDI",
      gercek_durum: durum.kod,
      gercek_durum_detay: durum.detay,
      omur_maliyet: kayit && kayit.ok ? kayit.omur_maliyet : ilk.omurMaliyet,
      mevcut_bakiye: kayit && kayit.ok ? kayit.mevcut_bakiye : dog.mevcut_bakiye,
      toplam_odeme: kayit && kayit.ok ? kayit.toplam_odeme : dog.toplam_odeme,
      son_hizli_ms: kayit && kayit.ok ? kayit.son_hizli_ms : Date.now()
    });
  } catch (err) {
    return res.status(200).json({
      ok: false,
      kod: err.status === 429 ? "kota_dolu" : "api_hatasi",
      mesaj: err.status === 429
        ? "Yoğunluk nedeniyle işlem gecikti, birkaç saniye sonra tekrar deneyin."
        : (err.message || "İşlem uygulanamadı.")
    });
  }
};
