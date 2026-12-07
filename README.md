# Oýun Salony (Çek-çek)

Toparlaýyn oýunlar üçin mobil web uygulaması. Birinji oýun: **Çek-çek** (halat çekme).

## Işe salmak
```
npm install
npm start          # http://localhost:3000
npm test           # 20 oýunçy simulýasiýasy
```
Port üýtgetmek üçin: `PORT=8080 npm start` (PowerShell: `$env:PORT=8080; npm start`).

## Nähili işleýär
1. Biri "Täze otag aç" basýar, 4 harply kod we salgy (`/o/ABCD`) alýar.
2. Salgy Link toparyna ugradylýar, hemmeler tyklap ady ýazyp girýär.
3. Otag eýesi toparlary garýar/üýtgedýär, raund we wagty saýlaýar, "Oýuna başla" basýar.
4. Iki topar telefonda çalt-çalt basýar. Her basyş toparyň oýunçy sanyna bölünýär (adalatly).

## Gurluş
- `server.js` HTTP + Socket.IO
- `lib/rooms.js` otag, oýunçy, topar, host
- `games/` her oýun aýratyn modul (`games/cekcek.js`). Täze oýun: modul ýazyp `games/index.js`-e goşuň.
- `public/` Türkmençe mobil UI (şriftler lokal, daşky CDN ýok)
