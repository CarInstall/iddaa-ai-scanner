# İddaa AI Scanner

Gerçek futbol fikstürünü API-Football üzerinden alan ilk web sürümü.

## Şu anki özellikler
- Tarihe göre gerçek fikstür sorgulama.
- Lig ve UEFA Avrupa kupaları için ayrı sayımlar ve filtre.
- Takım/lig araması.
- Veri bağlantısı kurulmadığında açık uyarı; sahte maç veya tahmin üretmez.
- API anahtarı yalnızca Cloudflare Worker secret olarak tutulur.

## Vercel ön yüzü
Vercel'de bu depoyu import edin. Framework Preset: **Other**, Root Directory: **./**. Build Command ve Output Directory boş bırakılabilir; uygulama statik HTML/CSS/JS'dir.

## Cloudflare Worker
Cloudflare'da bir Worker oluşturun ve `worker/index.js` içeriğini Worker kodu olarak yayınlayın. Wrangler ile dağıtım için `wrangler.toml` dosyası da eklidir.
Worker Settings > Variables and Secrets bölümüne `API_FOOTBALL_KEY` adlı secret ekleyin. API anahtarını frontend'e veya GitHub'a yazmayın.

API-Football zamanlanmış cron taraması varsayılan olarak kapalıdır; kota tüketmemesi için yalnızca `ENABLE_API_FOOTBALL_CRON=true` değişkeni açıkça tanımlanırsa çalışır. Nesine birincil kaynak entegrasyonu henüz doğrulanmadığı için bu sürüm Nesine'den otomatik fikstür/oran çektiğini iddia etmez. `/nesine/probe` yalnızca herkese açık HTML erişimini teşhis eder; gerçek veri akışı değildir.
Worker adresinin `/health` yolunda `ok: true` ve `apiKeyConfigured: true` görünmelidir.

## Ön yüzü Worker'a bağlama
`config.js` içindeki `SCANNER_API_URL` alanına Worker kök adresini (sonunda slash olmadan) yazın. Commit sonrası Vercel otomatik deploy eder.

## Henüz yapılmayanlar
Bu sürüm tahmin hesaplamaz. Son 5/10 maç formu, rakip kalitesi, sakatlık/rotasyon, oran hareketi, MS/Alt-Üst/KG/ilk yarı/korner olasılıkları, tahmin geçmişi ve gerçek başarı oranı sonraki geliştirme aşamalarıdır. Bunlar için ek veri uçları, sonuç verisi, depolama ve doğrulanmış model gerekir. Veri eksikken tahmin uydurulmaz.

API-Football planının lig/turnuva kapsamını ve istek limitlerini kendi hesabınızda doğrulayın. UEFA sınıflandırması kaynakta dönen lig adına göre yapılır; eksiksiz turnuva kapsamı garanti edilmez.

**Not:** Uygulama otomatik bahis yapmaz. Tahminler olasılıksaldır ve kesin sonuç garantisi değildir.