(() => {
  "use strict";

  /* ------------------------------------------------------------------
     Data rute nyata (assets/route-data.js, hasil sampling OSM + OSRM)
     ------------------------------------------------------------------ */

  const DATA = window.URBANLOGIX_ROUTE;
  if (!DATA) {
    console.error("assets/route-data.js belum dimuat.");
    return;
  }

  const FLOW_VIEWS = ["home", "detail", "route", "track"];
  const COLLECTOR_VIEWS = [
    ...FLOW_VIEWS,
    "history",
    "batch",
    "profile",
    "edit-profile",
    "security",
    "map",
  ];
  const HOUSEHOLD_VIEWS = [
    "household",
    "track",
    "map",
    "rewards",
    "profile",
    "edit-profile",
    "security",
  ];
  const COMPANY_VIEWS = ["pt", "map"];
  const ALL_VIEWS = [
    "auth",
    "home",
    "detail",
    "route",
    "track",
    "household",
    "map",
    "pt",
    "rewards",
    "history",
    "batch",
    "profile",
    "edit-profile",
    "security",
  ];

  const viewEls = new Map(
    [...document.querySelectorAll(".view")].map((el) => [el.dataset.view, el])
  );

  const navItems = [...document.querySelectorAll(".bottom-nav [data-nav]")];
  const steps = [...document.querySelectorAll(".step")];
  const stepItems = steps.map((step) => step.closest("li"));
  const toastEl = document.getElementById("toast");
  const notesToggle = document.getElementById("notes-toggle");
  const body = document.body;

  function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  const stopLabel = document.getElementById("stop-label");
  const stopNum = document.getElementById("stop-num");
  const stopAddress = document.getElementById("stop-address");
  const stopEta = document.getElementById("stop-eta");
  const stopNext = document.getElementById("stop-next");
  const routeFoot = document.getElementById("route-foot");
  const routeBadgeText = document.getElementById("route-badge-text");

  const briefLede = document.getElementById("brief-lede");
  const briefNote = document.getElementById("brief-note");
  const metricsEl = document.getElementById("metrics");

  const depot = DATA.depot;
  const stopsData = DATA.stops;
  const matrix = DATA.matrixKm;

  // Matriks memakai indeks 0 = depot, 1..N = stopsData.
  const stopByMatrixIndex = {};
  const stopById = {};
  stopsData.forEach((stop) => {
    stopByMatrixIndex[stop.matrixIndex] = stop;
    stopById[stop.id] = stop;
  });

  const stopIndices = [];
  for (let i = 1; i < matrix.length; i += 1) stopIndices.push(i);
  const stopCount = stopsData.length;

  const SPEED_KMH = 30;
  const BUFFERS = [3, 2, 1];

  // Foto contoh mengikuti jenis barang (Kabel -> foto kabel, HP -> foto HP, dst.)
  const TYPE_PHOTOS = {
    Kabel: ["foto-kabel.jpg"],
    "Kabel & Charger": ["foto-kabel.jpg"],
    "Adaptor/Charger": ["foto-kabel.jpg"],
    HP: ["foto-hp.jpg"],
    "HP/Laptop": ["foto-hp.jpg", "foto-laptop.jpg"],
    Baterai: ["foto-hp.jpg"],
    Laptop: ["foto-laptop.jpg"],
  };

  function photosForTypes(types) {
    const files = [];
    (types || []).forEach((type) => {
      (TYPE_PHOTOS[type] || []).forEach((file) => {
        if (!files.includes(file)) files.push(file);
      });
    });
    return files;
  }

  function photoLabel(file) {
    if (file.includes("kabel")) return "Foto kabel";
    if (file.includes("hp")) return "Foto HP";
    if (file.includes("laptop")) return "Foto laptop";
    return "Foto barang";
  }

  // Geometri jalan per pasangan berarah (dari OSRM). Fallback: garis lurus.
  const legGeometry = new Map(
    DATA.legs.map((leg) => [`${leg.from}>${leg.to}`, leg.geometry])
  );

  function pointByIndex(index) {
    return index === 0 ? depot : stopByMatrixIndex[index];
  }

  function geometryFor(fromIndex, toIndex) {
    const from = pointByIndex(fromIndex);
    const to = pointByIndex(toIndex);
    return (
      legGeometry.get(`${from.id}>${to.id}`) || [from.coord, to.coord]
    );
  }

  function legKm(fromIndex, toIndex) {
    return matrix[fromIndex][toIndex];
  }

  function legMinutes(fromIndex, toIndex, buffer) {
    return Math.round((matrix[fromIndex][toIndex] / SPEED_KMH) * 60 + buffer);
  }

  /* ------------------------------------------------------------------
     Perencanaan rute: gabungan (mulai dari order terpilih, sisa stop
     diurutkan agar total waktu paling cepat) atau individu (1 order).
     ------------------------------------------------------------------ */

  const MERGE_START_ID = "melati"; // rute gabungan selalu dimulai dari order Melati (sesuai desain)

  function permute(items) {
    if (items.length <= 1) return [items.slice()];
    const result = [];
    items.forEach((item, index) => {
      const rest = items.slice(0, index).concat(items.slice(index + 1));
      permute(rest).forEach((tail) => result.push([item, ...tail]));
    });
    return result;
  }

  function buildPlan(mode, primaryId) {
    const selected = stopById[primaryId] || stopsData[0];
    const melati = stopById[MERGE_START_ID] || stopsData[0];
    const primary = mode === "merged" ? melati : selected;
    let order;

    if (mode === "individual") {
      order = [primary.matrixIndex];
    } else {
      const rest = stopIndices.filter(
        (index) => index !== primary.matrixIndex
      );
      const permutations = permute(rest);
      let best = null;

      permutations.forEach((perm) => {
        const sequence = [primary.matrixIndex, ...perm];
        let minutes = 0;
        let km = 0;
        let previous = 0;

        sequence.forEach((index, position) => {
          minutes += legMinutes(
            previous,
            index,
            BUFFERS[Math.min(position, BUFFERS.length - 1)]
          );
          km += legKm(previous, index);
          previous = index;
        });

        minutes += legMinutes(previous, 0, BUFFERS[0]);
        km += legKm(previous, 0);

        if (
          !best ||
          minutes < best.minutes ||
          (minutes === best.minutes && km < best.km)
        ) {
          best = { minutes, km, sequence };
        }
      });

      order = best.sequence;
    }

    let elapsed = 0;
    let totalKm = 0;
    let previous = 0;

    const stops = order.map((index, position) => {
      const data = stopByMatrixIndex[index];
      const buffer = BUFFERS[Math.min(position, BUFFERS.length - 1)];
      const minutes = legMinutes(previous, index, buffer);
      totalKm += legKm(previous, index);
      elapsed += minutes;
      const stop = {
        ...data,
        eta: elapsed,
        legFrom: previous,
        legGeometry: geometryFor(previous, index),
      };
      previous = index;
      return stop;
    });

    const returnMinutes = legMinutes(previous, 0, BUFFERS[0]);
    totalKm += legKm(previous, 0);
    const totalMinutes = elapsed + returnMinutes;
    const returnGeometry = geometryFor(previous, 0);

    return {
      mode,
      primaryId: primary.id,
      primaryIndex: primary.matrixIndex,
      order,
      stops,
      totalKm,
      totalMinutes,
      returnGeometry,
    };
  }

  // Baseline: semua order dilayani trip terpisah (depot -> stop -> depot).
  const baselineKm = stopIndices.reduce(
    (sum, index) => sum + matrix[0][index] + matrix[index][0],
    0
  );
  const baselineMinutes = stopIndices.reduce(
    (sum, index) =>
      sum + legMinutes(0, index, 3) + legMinutes(index, 0, 3),
    0
  );
  const maxRadiusKm = Math.max(...stopIndices.map((index) => matrix[0][index]));

  function savingsFor(plan) {
    return {
      km: Math.max(0, Math.round(baselineKm - plan.totalKm)),
      minutes: Math.max(0, baselineMinutes - plan.totalMinutes),
    };
  }

  const homePlan = buildPlan("merged", MERGE_START_ID);
  const bestMergeSavings = savingsFor(homePlan);
  const bestMergeSavingsKm = bestMergeSavings.km;

  /* ------------------------------------------------------------------
     State
     ------------------------------------------------------------------ */

  const state = {
    view: "auth",
    role: null,
    stop: 0,
    simulated: false,
    toastTimer: null,
    routeTimer: null,
    orderId: "melati",
    plan: buildPlan("merged", "melati"),
    trackOverride: null,
    trackPhase: 0,
    weighDone: false,
    processDone: false,
  };

  const authState = {
    selectedRole: null,
    loggedIn: false,
    user: "",
    name: "",
  };

  const ROLE_META = {
    household: {
      label: "Rumah Tangga",
      eyebrow: "MASUK · RUMAH TANGGA",
      title: "Masuk sebagai Rumah Tangga",
      sub: "Gunakan akun Rumah Tangga untuk memesan penjemputan sampah elektronik dari rumah.",
      idLabel: "Email / No. HP",
      demoId: "ibu.sari@email.com",
      placeholder: "contoh: ibu.sari@email.com",
    },
    collector: {
      label: "Pengepul",
      eyebrow: "MASUK · PENGEPUL",
      title: "Masuk sebagai Pengepul",
      sub: "Gunakan akun Pengepul untuk menerima order, mengatur rute pickup AI, dan memantau ETA.",
      idLabel: "Email / ID Mitra",
      demoId: "pak.joko@urbanlogix.id",
      placeholder: "contoh: pak.joko@urbanlogix.id",
    },
    company: {
      label: "PT Pengelola Sampah Elektronik",
      eyebrow: "MASUK · PT PENGELOLA",
      title: "Masuk sebagai PT Pengelola",
      sub: "Gunakan akun perusahaan untuk membuka dashboard setoran, batch, dan pengepul mitra.",
      idLabel: "Email Perusahaan",
      demoId: "admin@pt-pengelola.id",
      placeholder: "contoh: admin@pt-pengelola.id",
    },
  };

  /* ------------------------------------------------------------------
     Poin insentif rumah tangga (seperti Google Play Points) & voucher
     ------------------------------------------------------------------ */

  const WASTE_RULES = {
    Kabel: { kg: 1.0, pointsPerKg: 120 },
    HP: { kg: 0.35, pointsPerKg: 80 },
    Laptop: { kg: 2.2, pointsPerKg: 60 },
    Baterai: { kg: 0.2, pointsPerKg: 90 },
    "Adaptor/Charger": { kg: 0.25, pointsPerKg: 80 },
    Printer: { kg: 6.0, pointsPerKg: 40 },
    "Elektronik Besar": { kg: 8.0, pointsPerKg: 30 },
    Lainnya: { kg: 1.0, pointsPerKg: 20 },
  };

  const REWARD_TIERS = [
    { id: "bronze", label: "Bronze", min: 0, next: 300, mult: 1.0, color: "#cd7f32" },
    { id: "silver", label: "Silver", min: 300, next: 900, mult: 1.1, color: "#c0c7d1" },
    { id: "gold", label: "Gold", min: 900, next: 2000, mult: 1.2, color: "#f0c05a" },
    { id: "platinum", label: "Platinum", min: 2000, next: null, mult: 1.3, color: "#9fe0ff" },
  ];

  const REWARD_CATALOG = [
    {
      id: "indomaret-10",
      cat: "sembako",
      brand: "Indomaret",
      short: "IDM",
      color: "#e11d2e",
      title: "Voucher Indomaret Rp10.000",
      points: 100,
      desc: "Belanja apa saja di gerai Indomaret Jabodetabek. 100 poin = Rp10.000.",
    },
    {
      id: "indomaret-25",
      cat: "sembako",
      brand: "Indomaret",
      short: "IDM",
      color: "#e11d2e",
      title: "Voucher Indomaret Rp25.000",
      points: 250,
      desc: "Belanja apa saja di gerai Indomaret Jabodetabek. 250 poin = Rp25.000.",
    },
    {
      id: "indomaret-50",
      cat: "sembako",
      brand: "Indomaret",
      short: "IDM",
      color: "#e11d2e",
      title: "Voucher Indomaret Rp50.000",
      points: 500,
      desc: "Belanja apa saja di gerai Indomaret Jabodetabek. 500 poin = Rp50.000.",
    },
    {
      id: "alfamart-10",
      cat: "sembako",
      brand: "Alfamart",
      short: "ALF",
      color: "#d71920",
      title: "Voucher Alfamart Rp10.000",
      points: 100,
      desc: "Belanja apa saja di gerai Alfamart Jabodetabek. 100 poin = Rp10.000.",
    },
    {
      id: "alfamart-25",
      cat: "sembako",
      brand: "Alfamart",
      short: "ALF",
      color: "#d71920",
      title: "Voucher Alfamart Rp25.000",
      points: 250,
      desc: "Belanja apa saja di gerai Alfamart Jabodetabek. 250 poin = Rp25.000.",
    },
    {
      id: "alfamart-50",
      cat: "sembako",
      brand: "Alfamart",
      short: "ALF",
      color: "#d71920",
      title: "Voucher Alfamart Rp50.000",
      points: 500,
      desc: "Belanja apa saja di gerai Alfamart Jabodetabek. 500 poin = Rp50.000.",
    },
    {
      id: "makan-25",
      cat: "makan",
      brand: "Voucher Makan",
      short: "FOOD",
      color: "#e07a2f",
      title: "Voucher Makan Restoran Rp25.000",
      points: 250,
      desc: "Berlaku di restoran mitra se-Jabodetabek (dine-in / takeaway). 250 poin = Rp25.000.",
    },
    {
      id: "makan-50",
      cat: "makan",
      brand: "Voucher Makan",
      short: "FOOD",
      color: "#e07a2f",
      title: "Voucher Makan Restoran Rp50.000",
      points: 500,
      desc: "Berlaku di restoran mitra se-Jabodetabek (dine-in / takeaway). 500 poin = Rp50.000.",
    },
    {
      id: "topup-25",
      cat: "topup",
      brand: "Top Up E-Wallet",
      short: "TOP",
      color: "#2f9e6b",
      title: "Top Up E-Wallet Rp25.000",
      points: 250,
      providers: ["GoPay", "OVO", "DANA", "ShopeePay"],
      desc: "Top up saldo e-wallet pilihanmu. 250 poin = Rp25.000.",
    },
    {
      id: "topup-50",
      cat: "topup",
      brand: "Top Up E-Wallet",
      short: "TOP",
      color: "#2f9e6b",
      title: "Top Up E-Wallet Rp50.000",
      points: 500,
      providers: ["GoPay", "OVO", "DANA", "ShopeePay"],
      desc: "Top up saldo e-wallet pilihanmu. 500 poin = Rp50.000.",
    },
  ];

  const rewardsState = {
    filter: "all",
    redeemItem: null,
    redeemProvider: null,
  };

  function estimatePickupReward(qty, types) {
    const chosen = [...types].filter((type) => WASTE_RULES[type]);
    const list = chosen.length ? chosen : ["Lainnya"];
    const counts = list.map(() => 0);
    for (let i = 0; i < qty; i += 1) {
      counts[i % list.length] += 1;
    }
    let weightKg = 0;
    let basePoints = 0;
    const items = list.map((type, index) => {
      const rule = WASTE_RULES[type];
      const kg = Number((counts[index] * rule.kg).toFixed(2));
      const points = Math.round(counts[index] * rule.kg * rule.pointsPerKg);
      weightKg += kg;
      basePoints += points;
      return {
        type,
        count: counts[index],
        kg,
        points,
        pointsPerKg: rule.pointsPerKg,
        unitKg: rule.kg,
      };
    });
    return {
      qty,
      types: list,
      items,
      weightKg: Number(weightKg.toFixed(2)),
      basePoints,
    };
  }

  function tierForLifetime(lifetime) {
    const value = Math.max(0, Number(lifetime) || 0);
    let tier = REWARD_TIERS[0];
    REWARD_TIERS.forEach((item) => {
      if (value >= item.min) tier = item;
    });
    return tier;
  }

  const defaultHouseholdStop = stopById.melati || stopsData[0];

  const householdState = {
    qty: 2,
    chips: new Set(["Kabel", "HP"]),
    uploads: [],
    pickup: {
      id: defaultHouseholdStop.id,
      coord: defaultHouseholdStop.coord.slice(),
      label: defaultHouseholdStop.short,
    },
    schedule: "Sekarang",
    matchTimer: null,
    requestToken: 0,
    busy: false,
  };

  /* ------------------------------------------------------------------
     Teks yang mengikuti data rute
     ------------------------------------------------------------------ */

  const saveText = document.getElementById("save-text");
  const homeSave = document.getElementById("home-save");
  if (homeSave) {
    homeSave.textContent = `Potensi hemat ±${bestMergeSavingsKm} km jika digabung`;
  }

  document.querySelectorAll("[data-dist]").forEach((el) => {
    const index = Number(el.dataset.dist);
    if (matrix[0][index] != null) {
      el.textContent = `${matrix[0][index].toFixed(1)} km`;
    }
  });

  /* ------------------------------------------------------------------
     Panel catatan presentasi
     ------------------------------------------------------------------ */

  const briefs = {
    home: {
      lede:
        "Alur pengepul: lima order berdekatan di Pondok Aren, Bintaro, Ciputat, Ceger, dan Pondok Pucung. AI membaca jarak dan kategori barang.",
      note:
        "Jarak dan peta diambil dari rute jalan nyata (OpenStreetMap + OSRM). AI mencari kombinasi stop yang paling dekat untuk memangkas jarak dan waktu tempuh.",
      metrics: [
        [String(stopCount), "order"],
        [maxRadiusKm.toFixed(1), "km radius"],
        ["240k", "estimasi"],
      ],
    },
    auth: {
      lede:
        "Pilih salah satu dari 3 mode: Rumah Tangga, Pengepul, atau PT Pengelola Sampah Elektronik, lalu masuk dengan akun mode tersebut.",
      note:
        "Mode memisahkan aplikasi sesuai peran. Untuk pindah mode, keluar (logout) dulu lalu pilih mode lagi. Refresh halaman selalu kembali ke layar pilih mode (demo).",
      metrics: [
        ["3", "pilihan mode"],
        ["1", "akun demo"],
        ["AI", "rute & ETA"],
      ],
    },
    household: {
      lede:
        "Mode Rumah Tangga: isi jumlah & jenis sampah, tambah foto, tentukan titik di peta. AI memilih pengepul terdekat dan rute tercepat ke rumah.",
      note:
        "Konfirmasi Pickup memanggil OSRM untuk rute tercepat dari depot pengepul ke titik peta yang dipilih (titik dari daftar memakai data baked). Di produksi, pencocokan pengepul memakai lokasi & lalu lintas aktual.",
      metrics: [
        ["2", "item contoh"],
        ["Peta", "titik jemput"],
        ["AI", "rute tercepat"],
      ],
    },
    map: {
      lede:
        "Peta AI ala Google Maps: pilih titik awal & tujuan dari daftar atau dengan mengetuk peta, AI mencari rute tercepat OSRM lalu menampilkannya.",
      note:
        "Pasangan titik yang sudah di-bake memakai data OSRM lokal; titik kustom dihitung online ke router.project-osrm.org (rute tercepat + alternatif) lalu hasilnya bisa disalin sebagai sample data JSON. Offline: fallback garis lurus + estimasi.",
      metrics: [
        ["2", "titik"],
        ["OSRM", "rute tercepat"],
        ["JSON", "output sample"],
      ],
    },
    pt: {
      lede:
        "Mode PT Pengelola Sampah Elektronik: dashboard batch setoran dari pengepul, total berat, emas, tembaga, dan pengepul mitra aktif.",
      note:
        "Angka dashboard berasal dari copy demo Riwayat Batch (#A102–#A098): 193 kg, 772 gr emas, 9.5 kg tembaga. Di produksi, data ini tersambung ke serah terima pabrik & pembayaran.",
      metrics: [
        ["5", "batch"],
        ["193 kg", "total"],
        ["772 gr", "emas"],
      ],
    },
    history: {
      lede:
        "Menu Riwayat menampilkan performa pengepul: total tonase, pendapatan, dan daftar batch yang sudah selesai.",
      note:
        "Ringkasan bulan ini: 340 kg terangkut dan Rp 1.2 juta pendapatan (+15% MoM). Grafik performa mingguan dan daftar batch mengikuti desain Figma Riwayat & Pendapatan.",
      metrics: [
        ["340", "kg bulan ini"],
        ["1.2", "juta Rp"],
        ["+15%", "MoM"],
      ],
    },
    batch: {
      lede:
        "Riwayat Batch berisi detail setiap batch yang sudah selesai: tanggal, berat, serta kandungan emas dan tembaga.",
      note:
        "Cari cepat berdasarkan nomor batch, tanggal, atau driver. Di produksi, data ini bisa tersambung ke riwayat serah terima pabrik dan pembayaran.",
      metrics: [
        ["5", "batch"],
        ["193 kg", "total"],
        ["100%", "selesai"],
      ],
    },
    profile: {
      lede:
        "Menu Profil menampilkan identitas pengepul, status online, alamat, kendaraan, dan pengaturan akun.",
      note:
        "Status Online/Offline di Profil tersinkron dengan tombol di Beranda. Edit Profil menyimpan nama, telepon, alamat, dan kendaraan; Keamanan Akun mengatur PIN dan verifikasi nomor saat masuk.",
      metrics: [
        ["4.8", "rating"],
        ["128", "pickup"],
        ["1", "mitra"],
      ],
    },
    "edit-profile": {
      lede:
        "Edit Profil mengganti nama, nomor telepon, alamat, dan kendaraan pengepul.",
      note:
        "Perubahan disimpan di localStorage sehingga tetap menjadi profil baru setelah reload, dan langsung tampil di Beranda, Profil, kartu driver Lacak Pickup, serta toast pencarian pengepul.",
      metrics: [
        ["4", "field"],
        ["1", "profil"],
        ["Auto", "tersimpan"],
      ],
    },
    security: {
      lede:
        "Keamanan Akun menambahkan syarat PIN 6 angka dan verifikasi nomor (OTP placeholder) untuk masuk ke akun.",
      note:
        "Keluar atau Kunci Akun menampilkan layar kunci: kirim kode OTP demo, masukkan OTP + PIN, lalu akun terbuka. PIN, status kunci, dan verifikasi nomor disimpan di perangkat — semuanya placeholder demo, bukan keamanan produksi.",
      metrics: [
        ["2", "langkah masuk"],
        ["6", "digit PIN"],
        ["Demo", "placeholder"],
      ],
    },
    rewards: {
      lede:
        "Poin insentif Rumah Tangga: setiap setoran sukses dapat poin sesuai jenis & berat sampah, lalu ditukar voucher Indomaret, Alfamart, makan, atau top up e-wallet.",
      note:
        "1 poin = Rp100; tier Bronze/Silver/Gold/Platinum memberi bonus multiplier 1.0×–1.3× seperti Google Play Points. Katalog: voucher sembako, voucher makan restoran Jabodetabek, dan top up GoPay/OVO/DANA/ShopeePay.",
      metrics: [
        ["1 poin", "Rp100"],
        ["10", "voucher"],
        ["4", "tier"],
      ],
    },
  };

  function getDetailBrief() {
    const merged = buildPlan("merged", state.orderId);
    const savings = savingsFor(merged);
    return {
      lede:
        `Daripada ${stopCount} trip terpisah, AI mengusulkan satu rute gabungan mulai dari ${merged.stops[0].short}. Hemat sekitar ${savings.km} km dan ${savings.minutes} menit.`,
      note:
        `Gabung = satu rute untuk ${stopCount} order yang selalu dimulai dari ${merged.stops[0].short}. Terima Order = rute individu untuk order ini saja. Di produksi, algoritma bisa diganti VRP dengan time window dan kapasitas truk.`,
      metrics: [
        [String(savings.km), "km hemat"],
        [String(savings.minutes), "mnt hemat"],
        [String(stopCount), "stop"],
      ],
    };
  }

  function getRouteBrief() {
    const plan = state.plan;
    return {
      lede:
        plan.mode === "merged"
          ? "Urutan stop dimulai dari Jl. Melati (sesuai desain), lalu sisa order diurutkan agar total waktu paling cepat."
          : "Rute individu: pengepul hanya menjemput order ini lalu kembali ke depot lewat rute tercepat.",
      note:
        "Garis peta mengikuti rute tercepat OSRM. Rumus ETA demo: jarak ÷ 30 km/jam + buffer per stop. Di produksi, ETA bisa memakai model regresi dan data lalu lintas aktual.",
      metrics: [
        [plan.totalKm.toFixed(1), "km"],
        [String(plan.totalMinutes), "mnt"],
        [plan.stops.map((stop) => stop.eta).join("/"), "ETA stop"],
      ],
    };
  }

  function currentTrackTarget() {
    if (state.trackOverride) return state.trackOverride;
    const first = state.plan.stops[0];
    return {
      geometry: first.legGeometry,
      coord: first.coord,
      eta: first.eta,
      label: first.short,
      summary: "",
    };
  }

  function getTrackBrief() {
    const target = currentTrackTarget();
    return {
      lede:
        "Prediksi tiba yang sama ditampilkan ke rumah tangga. Pelanggan melihat posisi pengepul dan estimasi waktu secara live.",
      note:
        target.summary
          ? `Rumah tangga memesan: ${target.summary}. ETA ${target.eta} menit dari rute tercepat AI.`
          : `Tampilan sisi rumah tangga untuk ${target.label}. ETA ${target.eta} menit dihitung dari jarak depot ke stop 1 + buffer layanan; di aplikasi nyata nilainya mengikuti posisi dan lalu lintas.`,
      metrics: [
        [String(target.eta), "mnt ETA"],
        ["4.8", "rating"],
        ["1", "pickup"],
      ],
    };
  }

  function briefFor(name) {
    if (name === "detail") return getDetailBrief();
    if (name === "route") return getRouteBrief();
    if (name === "track") return getTrackBrief();
    return briefs[name];
  }

  /* ------------------------------------------------------------------
     Peta interaktif (Leaflet)
     Basemap utama: tile.openstreetmap.de (detail sampai z19).
     Fallback: Esri World Dark Gray (maxNativeZoom 16, di-upscale Leaflet).
     ------------------------------------------------------------------ */

  const BASEMAPS = {
    osm: {
      url: "https://{s}.tile.openstreetmap.de/{z}/{x}/{y}.png",
      options: {
        subdomains: "abc",
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors (tile: openstreetmap.de)',
      },
    },
    esri: {
      url:
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      options: {
        maxZoom: 19,
        maxNativeZoom: 16,
        attribution:
          'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      },
    },
  };

  function addBaseLayer(map, container, key = "osm") {
    const spec = BASEMAPS[key];
    container.dataset.basemap = key;
    const layer = L.tileLayer(spec.url, spec.options);

    if (key === "osm") {
      let errors = 0;
      let loaded = 0;
      layer.on("tileerror", () => {
        errors += 1;
        if (
          loaded === 0 &&
          errors >= 3 &&
          container.dataset.basemap === "osm"
        ) {
          map.removeLayer(layer);
          addBaseLayer(map, container, "esri");
        }
      });
      layer.on("tileload", () => {
        loaded += 1;
      });
    }

    layer.addTo(map);
    return layer;
  }

  const LEG_STYLES = {
    done: {
      color: "#8a624f",
      weight: 3,
      opacity: 0.55,
      dashArray: "2 8",
      lineCap: "round",
    },
    active: {
      color: "#f0a67e",
      weight: 4,
      opacity: 1,
      dashArray: "7 9",
      lineCap: "round",
    },
    pending: {
      color: "#d4825a",
      weight: 3,
      opacity: 0.72,
      dashArray: "7 9",
      lineCap: "round",
    },
  };

  const TRUCK_SVG =
    '<svg viewBox="0 0 34 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
    '<rect x="2" y="4.5" width="19" height="12.5" rx="2.2" fill="#d4825a"/>' +
    '<path d="M21 8.6h5.1l4.4 4.5v3.9H21V8.6Z" fill="#d4825a"/>' +
    '<rect x="23.3" y="10.1" width="4.1" height="3.1" rx=".8" fill="#24130c" opacity=".5"/>' +
    '<circle cx="8.2" cy="18.3" r="3.1" fill="#1d1f23" stroke="#f0a67e" stroke-width="1.9"/>' +
    '<circle cx="25.8" cy="18.3" r="3.1" fill="#1d1f23" stroke="#f0a67e" stroke-width="1.9"/>' +
    "</svg>";

  let routeMap = null;
  let routeLayers = null;
  let routeLegLines = [];
  let routeStopMarkers = [];
  let routePulse = null;
  let routeTruck = null;
  let routeTruckAnim = null;

  let trackMap = null;
  let trackLayers = null;
  let trackTruck = null;
  let trackTruckAnim = null;
  let trackGeom = null;
  let trackCum = null;
  let trackWeighRaf = 0;
  let trackProcessRaf = 0;

  let homeMap = null;
  let homeLayers = null;

  let householdMap = null;
  let householdLayers = null;
  let householdMarker = null;

  let explorerMap = null;
  let explorerRouteLayer = null;
  let explorerAltLines = [];
  let explorerOriginMarker = null;
  let explorerDestMarker = null;
  let explorerResult = null;

  function leafletReady() {
    return typeof window.L !== "undefined";
  }

  function latLngOf(coord) {
    return L.latLng(coord[0], coord[1]);
  }

  function makePinIcon(label, variant = "") {
    return L.divIcon({
      className: "ul-icon",
      html: `<span class="map-pin ${variant}"><span class="map-pin-face">${label}</span></span>`,
      iconSize: [30, 40],
      iconAnchor: [15, 39],
    });
  }

  function makeDepotIcon() {
    return L.divIcon({
      className: "ul-icon",
      html: '<span class="map-depot">Depot</span>',
      iconSize: [48, 18],
      iconAnchor: [24, 9],
    });
  }

  function makeTruckIcon() {
    return L.divIcon({
      className: "ul-icon",
      html: `<span class="map-truck">${TRUCK_SVG}</span>`,
      iconSize: [34, 24],
      iconAnchor: [17, 12],
    });
  }

  function makePulseIcon() {
    return L.divIcon({
      className: "ul-icon",
      html: '<span class="map-ping"></span>',
      iconSize: [34, 34],
      iconAnchor: [17, 17],
    });
  }

  function toRad(value) {
    return (value * Math.PI) / 180;
  }

  function haversine(a, b) {
    const dLat = toRad(b[0] - a[0]);
    const dLon = toRad(b[1] - a[1]);
    const lat1 = toRad(a[0]);
    const lat2 = toRad(b[0]);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  }

  function pathCumulative(points) {
    const cum = [0];
    for (let i = 1; i < points.length; i += 1) {
      cum.push(cum[i - 1] + haversine(points[i - 1], points[i]));
    }
    return cum;
  }

  function pointAlong(points, cum, t) {
    if (!points || points.length === 0) return [0, 0];
    if (points.length === 1) return points[0];

    const total = cum[cum.length - 1];
    const target = Math.max(0, Math.min(1, t)) * total;
    let low = 0;
    let high = cum.length - 1;

    while (low < high - 1) {
      const mid = (low + high) >> 1;
      if (cum[mid] <= target) {
        low = mid;
      } else {
        high = mid;
      }
    }

    const segment = cum[high] - cum[low] || 1;
    const fraction = (target - cum[low]) / segment;
    return [
      points[low][0] + (points[high][0] - points[low][0]) * fraction,
      points[low][1] + (points[high][1] - points[low][1]) * fraction,
    ];
  }

  function animateAlong(marker, points, options = {}) {
    if (!marker || !points || points.length < 2) return null;

    const cum = options.cum || pathCumulative(points);
    const from = options.from ?? 0;
    const to = options.to ?? 1;
    const duration = options.duration ?? 1600;
    const ease = (p) => 1 - (1 - p) * (1 - p);
    let raf = 0;
    let start = null;
    let cancelled = false;

    const step = (timestamp) => {
      if (cancelled) return;
      if (start === null) start = timestamp;
      const progress = Math.min(1, (timestamp - start) / duration);
      marker.setLatLng(
        pointAlong(points, cum, from + (to - from) * ease(progress))
      );
      if (progress < 1) {
        raf = window.requestAnimationFrame(step);
      } else if (options.onDone) {
        options.onDone();
      }
    };

    marker.setLatLng(pointAlong(points, cum, from));
    raf = window.requestAnimationFrame(step);

    return {
      cancel() {
        cancelled = true;
        window.cancelAnimationFrame(raf);
      },
    };
  }

  /* ---------- Peta Rute Pickup ---------- */

  function initRouteMap() {
    if (routeMap || !leafletReady()) return;
    const el = document.getElementById("route-map");
    if (!el) return;

    routeMap = L.map(el, {
      zoomControl: false,
      attributionControl: false,
      minZoom: 11,
      maxZoom: 19,
      zoomSnap: 0.25,
    });

    addBaseLayer(routeMap, el, "osm");

    L.control
      .attribution({ position: "bottomleft", prefix: false })
      .addTo(routeMap);

    L.control.zoom({ position: "bottomright" }).addTo(routeMap);

    const RecenterControl = L.Control.extend({
      options: { position: "bottomright" },
      onAdd() {
        const btn = L.DomUtil.create("button", "map-recenter");
        btn.type = "button";
        btn.title = "Pusatkan ke rute";
        btn.setAttribute("aria-label", "Pusatkan peta ke rute");
        btn.innerHTML =
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">' +
          '<circle cx="12" cy="12" r="6.2"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/>' +
          '<path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/></svg>';
        L.DomEvent.disableClickPropagation(btn);
        L.DomEvent.on(btn, "click", () => {
          fitRoute(true);
          showToast("Peta dipusatkan ke rute");
        });
        return btn;
      },
    });
    new RecenterControl().addTo(routeMap);

    routeLayers = L.layerGroup().addTo(routeMap);
    drawRouteOverlays();
  }

  function drawRouteOverlays() {
    if (!routeMap || !routeLayers) return;
    if (routeTruckAnim) {
      routeTruckAnim.cancel();
      routeTruckAnim = null;
    }

    routeLayers.clearLayers();
    const plan = state.plan;
    routeLegLines = [];
    routeStopMarkers = [];

    L.marker(depot.coord, {
      icon: makeDepotIcon(),
      interactive: false,
      zIndexOffset: 200,
    }).addTo(routeLayers);

    plan.stops.forEach((stop, position) => {
      const marker = L.marker(stop.coord, {
        icon: makePinIcon(String(position + 1)),
        keyboard: false,
        zIndexOffset: 300,
      }).addTo(routeLayers);
      marker.bindTooltip(stop.short, {
        direction: "top",
        offset: [0, -34],
        className: "map-tip",
      });
      routeStopMarkers.push(marker);

      routeLegLines.push(
        L.polyline(stop.legGeometry, LEG_STYLES.pending).addTo(routeLayers)
      );
    });

    routeLegLines.push(
      L.polyline(plan.returnGeometry, LEG_STYLES.pending).addTo(routeLayers)
    );

    routePulse = L.marker(plan.stops[0].coord, {
      icon: makePulseIcon(),
      interactive: false,
      zIndexOffset: 350,
    }).addTo(routeLayers);

    routeTruck = L.marker(depot.coord, {
      icon: makeTruckIcon(),
      interactive: false,
      zIndexOffset: 400,
    }).addTo(routeLayers);
  }

  function routeBounds() {
    const plan = state.plan;
    const points = [depot.coord, ...plan.stops.map((stop) => stop.coord)];
    plan.stops.forEach((stop) => {
      stop.legGeometry.forEach((point) => points.push(point));
    });
    plan.returnGeometry.forEach((point) => points.push(point));
    return L.latLngBounds(points.map((point) => [point[0], point[1]]));
  }

  function fitRoute(animate = true) {
    if (!routeMap) return;
    routeMap.invalidateSize();
    routeMap.fitBounds(routeBounds(), {
      paddingTopLeft: [24, 126],
      paddingBottomRight: [62, 48],
      animate,
      duration: 0.4,
    });
  }

  /* ---------- Mini-map Lacak Pickup ---------- */

  function initTrackMap() {
    if (trackMap || !leafletReady()) return;
    const el = document.getElementById("track-map");
    if (!el) return;

    trackMap = L.map(el, {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      touchZoom: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      zoomSnap: 0.25,
    });

    addBaseLayer(trackMap, el, "osm");
    trackLayers = L.layerGroup().addTo(trackMap);
    drawTrackRoute();
  }

  function trackReward() {
    const target = currentTrackTarget();
    if (target.reward) return target.reward;
    return {
      qty: 0,
      types: [],
      items: [],
      weightKg: 4.2,
      basePoints: 150,
    };
  }

  function trackLegToFactory() {
    return state.trackPhase >= 2;
  }

  function drawTrackRoute() {
    if (!trackMap || !trackLayers) return;
    if (trackTruckAnim) {
      trackTruckAnim.cancel();
      trackTruckAnim = null;
    }

    trackLayers.clearLayers();
    const target = currentTrackTarget();
    const toFactory = trackLegToFactory();
    const baseGeom = target.geometry;
    trackGeom = toFactory ? baseGeom.slice().reverse() : baseGeom;
    trackCum = pathCumulative(trackGeom);
    const goalCoord = toFactory ? depot.coord : target.coord;
    const startCoord = toFactory ? target.coord : depot.coord;

    L.polyline(trackGeom, {
      color: "#d4825a",
      weight: 3.5,
      opacity: 0.95,
      dashArray: "7 8",
      lineCap: "round",
    }).addTo(trackLayers);

    L.circleMarker(startCoord, {
      radius: 5,
      color: "#f0a67e",
      weight: 2,
      fillColor: "#1d1f23",
      fillOpacity: 1,
      interactive: false,
    }).addTo(trackLayers);

    L.marker(goalCoord, {
      icon: makePinIcon(toFactory ? "P" : "1", "small"),
      interactive: false,
      zIndexOffset: 300,
    }).addTo(trackLayers);

    trackTruck = L.marker(trackGeom[0], {
      icon: makeTruckIcon(),
      interactive: false,
      zIndexOffset: 400,
    }).addTo(trackLayers);
  }

  function fitTrack() {
    if (!trackMap || !trackGeom) return;
    trackMap.invalidateSize();
    trackMap.fitBounds(
      L.latLngBounds(trackGeom.map((point) => [point[0], point[1]])),
      { padding: [34, 34], animate: false }
    );
  }

  function startTrackTruck() {
    if (!trackMap || !trackTruck || !trackGeom || state.simulated) return;
    if (trackTruckAnim) {
      trackTruckAnim.cancel();
      trackTruckAnim = null;
    }
    if (state.trackPhase === 1 || state.trackPhase >= 3) {
      trackTruck.setLatLng(latLngOf(trackGeom[trackGeom.length - 1]));
      return;
    }
    trackTruckAnim = animateAlong(trackTruck, trackGeom, {
      cum: trackCum,
      from: 0.02,
      to: 0.92,
      duration: 24000,
    });
  }

  /* ---------- Peta AI di Beranda Pengepul ---------- */

  function initHomeMap() {
    if (homeMap || !leafletReady()) return;
    const el = document.getElementById("home-map");
    if (!el) return;

    homeMap = L.map(el, {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      touchZoom: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      zoomSnap: 0.25,
    });

    addBaseLayer(homeMap, el, "osm");
    homeLayers = L.layerGroup().addTo(homeMap);
    drawHomeMap();
  }

  function drawHomeMap() {
    if (!homeMap || !homeLayers) return;
    homeLayers.clearLayers();

    homePlan.stops.forEach((stop) => {
      L.polyline(stop.legGeometry, {
        color: "#d4825a",
        weight: 3,
        opacity: 0.9,
        dashArray: "6 8",
        lineCap: "round",
        interactive: false,
      }).addTo(homeLayers);
    });

    L.polyline(homePlan.returnGeometry, {
      color: "#8a624f",
      weight: 2.5,
      opacity: 0.65,
      dashArray: "4 8",
      lineCap: "round",
      interactive: false,
    }).addTo(homeLayers);

    L.marker(depot.coord, {
      icon: makeDepotIcon(),
      interactive: false,
      zIndexOffset: 200,
    }).addTo(homeLayers);

    homePlan.stops.forEach((stop, index) => {
      L.marker(stop.coord, {
        icon: makePinIcon(String(index + 1), "small"),
        interactive: false,
        zIndexOffset: 300,
      }).addTo(homeLayers);
    });

    fitHomeMap();
  }

  function fitHomeMap() {
    if (!homeMap) return;
    const points = [depot.coord, ...homePlan.stops.map((stop) => stop.coord)];
    homePlan.stops.forEach((stop) => {
      stop.legGeometry.forEach((point) => points.push(point));
    });
    homeMap.invalidateSize();
    homeMap.fitBounds(
      L.latLngBounds(points.map((point) => [point[0], point[1]])),
      { paddingTopLeft: [24, 24], paddingBottomRight: [24, 34], animate: false }
    );
  }

  /* ---------- Peta Rumah Tangga: pilih titik jemput ---------- */

  const STOP_LABELS = {
    melati: "Melati",
    mawar: "Mawar",
    anggrek: "Anggrek",
    cendana: "Cendana",
    cempaka: "Cempaka",
    merpati: "Merpati",
  };

  function initHouseholdMap() {
    if (householdMap || !leafletReady()) return;
    const el = document.getElementById("household-map");
    if (!el) return;

    householdMap = L.map(el, {
      zoomControl: false,
      attributionControl: false,
      scrollWheelZoom: true,
      zoomSnap: 0.25,
      minZoom: 11,
      maxZoom: 19,
    });

    addBaseLayer(householdMap, el, "osm");
    L.control
      .attribution({ position: "bottomleft", prefix: false })
      .addTo(householdMap);
    L.control.zoom({ position: "bottomright" }).addTo(householdMap);
    householdLayers = L.layerGroup().addTo(householdMap);

    householdMap.on("click", (event) => {
      setHouseholdPickup({
        id: null,
        coord: [
          Number(event.latlng.lat.toFixed(6)),
          Number(event.latlng.lng.toFixed(6)),
        ],
      });
    });
  }

  function pickupLabel(pickup) {
    if (pickup.id && stopById[pickup.id]) return stopById[pickup.id].short;
    const [lat, lon] = pickup.coord;
    return `Titik peta (${lat.toFixed(5)}, ${lon.toFixed(5)})`;
  }

  function setHouseholdPickup(pickup) {
    const stop = pickup.id ? stopById[pickup.id] : null;
    const coord = stop ? stop.coord.slice() : pickup.coord.slice();
    householdState.pickup = {
      id: stop ? stop.id : null,
      coord,
      label: pickupLabel({ id: stop ? stop.id : null, coord }),
    };
    if (state.view === "household") renderHousehold();
  }

  function drawHouseholdPreview() {
    if (!householdMap) return;
    // Hanya tampilkan pin di koordinat yang ditentukan user (tanpa depot / garis rute).
    const pickup = householdState.pickup;
    const stop = pickup.id ? stopById[pickup.id] : null;

    if (!householdMarker || !householdMap.hasLayer(householdMarker)) {
      householdMarker = L.marker(pickup.coord, {
        icon: makePinIcon("R"),
        draggable: true,
        zIndexOffset: 300,
      }).addTo(householdMap);
      householdMarker.bindTooltip("Titik jemput", {
        direction: "top",
        offset: [0, -34],
        className: "map-tip",
      });
      householdMarker.on("dragend", () => {
        const pos = householdMarker.getLatLng();
        setHouseholdPickup({
          id: null,
          coord: [Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6))],
        });
      });
    } else {
      householdMarker.setLatLng(pickup.coord);
    }

    const km = stop
      ? matrix[0][stop.matrixIndex]
      : haversine(depot.coord, pickup.coord) / 1000;
    const dist = document.getElementById("household-dist");
    if (dist) {
      dist.textContent = stop
        ? `≈ ${km.toFixed(1)} km dari depot pengepul (rute OSRM)`
        : `≈ ${km.toFixed(1)} km dari depot · rute tercepat dihitung saat konfirmasi`;
    }
  }

  function fitHouseholdMap() {
    if (!householdMap) return;
    householdMap.invalidateSize();
    householdMap.setView(householdState.pickup.coord, 15, { animate: false });
  }

  /* ---------- Layar scanning "Mencari pengepul terdekat" ala Gojek ---------- */

  let scanMap = null;
  let scanLayers = null;

  function initScanMap() {
    if (scanMap || !leafletReady()) return;
    const el = document.getElementById("scan-map");
    if (!el) return;

    scanMap = L.map(el, {
      zoomControl: false,
      attributionControl: false,
      dragging: false,
      touchZoom: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      zoomSnap: 0.25,
      minZoom: 11,
      maxZoom: 19,
    });

    addBaseLayer(scanMap, el, "osm");
    L.control
      .attribution({ position: "bottomleft", prefix: false })
      .addTo(scanMap);
    scanLayers = L.layerGroup().addTo(scanMap);
  }

  function prepareScanScreen() {
    const screen = document.getElementById("scan-screen");
    if (!screen) return;
    const pickup = householdState.pickup;

    screen.classList.remove("is-found");
    const title = document.getElementById("scan-title");
    const subtitle = document.getElementById("scan-subtitle");
    const order = document.getElementById("scan-order");
    const cancel = document.getElementById("scan-cancel");
    if (title) title.textContent = "Mencari pengepul terdekat…";
    if (subtitle) subtitle.textContent = "Memindai area sekitar titik jemput…";
    if (order) {
      order.textContent = `${householdState.qty} item · ${[...householdState.chips].join(", ") || "Sampah elektronik"} · ${pickup.label}`;
    }
    if (cancel) {
      cancel.hidden = false;
      cancel.disabled = false;
    }

    screen.hidden = false;
    setAppInert(true);

    if (scanMap) {
      window.requestAnimationFrame(() => {
        scanMap.invalidateSize();
        scanMap.setView(pickup.coord, 15, { animate: false });
        scanLayers.clearLayers();
        const icon = L.divIcon({
          className: "ul-icon",
          html: '<span class="scan-pin"><span class="scan-ring"></span><span class="scan-ring"></span><span class="scan-ring"></span><span class="scan-pin-core"></span></span>',
          iconSize: [34, 34],
          iconAnchor: [17, 17],
        });
        L.marker(pickup.coord, {
          icon,
          interactive: false,
          zIndexOffset: 500,
        }).addTo(scanLayers);
      });
    }
    cancel?.focus();
  }

  function closeScanScreen() {
    const screen = document.getElementById("scan-screen");
    if (screen) screen.hidden = true;
    const nav = document.querySelector(".bottom-nav");
    if (nav) nav.inert = false;
    viewEls.forEach((el, key) => {
      el.inert = key !== state.view;
    });
  }

  function cancelHouseholdScan() {
    if (!householdState.busy && !householdState.matchTimer) return;
    householdState.requestToken += 1;
    householdState.busy = false;
    if (householdState.matchTimer) {
      window.clearTimeout(householdState.matchTimer);
      householdState.matchTimer = null;
    }
    const confirmBtn = document.getElementById("household-confirm");
    if (confirmBtn) confirmBtn.disabled = false;
    closeScanScreen();
    showToast("Pencarian pengepul dibatalkan");
  }

  /* ---------- Poin insentif & voucher rumah tangga ---------- */

  function rewardEquivalentText(points) {
    const value = Math.max(0, Math.round(points)) * 100;
    return `≈ Rp${value.toLocaleString("id-ID")}`;
  }

  function formatRewardDate(iso) {
    try {
      const date = iso ? new Date(iso) : new Date();
      return date.toLocaleDateString("id-ID", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
    } catch (error) {
      return "Hari ini";
    }
  }

  function makeVoucherCode(item, provider) {
    const prefix =
      item.cat === "topup"
        ? String(provider || "TOP").replace(/[^A-Za-z]/g, "").toUpperCase().slice(0, 3).padEnd(3, "X")
        : String(item.short || "ULG").toUpperCase().slice(0, 3);
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mid = "";
    let last = "";
    for (let i = 0; i < 4; i += 1) {
      mid += chars[Math.floor(Math.random() * chars.length)];
    }
    for (let i = 0; i < 4; i += 1) {
      last += chars[Math.floor(Math.random() * chars.length)];
    }
    return `${prefix}-${mid}-${last}`;
  }

  function currentTierInfo() {
    const tier = tierForLifetime(rewards.lifetime);
    const index = REWARD_TIERS.findIndex((item) => item.id === tier.id);
    const next = REWARD_TIERS[index + 1] || null;
    const span = next ? next.min - tier.min : 1;
    const progress = next
      ? Math.min(1, Math.max(0, (rewards.lifetime - tier.min) / span))
      : 1;
    return { tier, next, progress };
  }

  function syncHouseholdPoints() {
    const { tier, next } = currentTierInfo();
    setText("hh-points", String(rewards.points));
    setText("hh-tier", tier.label);
    setText(
      "hh-points-hint",
      next
        ? `${Math.max(0, next.min - rewards.lifetime)} poin lagi ke ${next.label} · tukar voucher`
        : "Tier tertinggi · tukar voucher"
    );
  }

  function renderRewards() {
    const { tier, next, progress } = currentTierInfo();
    setText("rewards-points", String(rewards.points));
    setText(
      "rewards-eq",
      `${rewardEquivalentText(rewards.points)} · 100 poin = Rp10.000`
    );
    const tierBadge = document.getElementById("rewards-tier");
    if (tierBadge) {
      tierBadge.textContent = tier.label;
      tierBadge.dataset.tier = tier.id;
    }
    setText(
      "rewards-tier-next",
      next
        ? `${Math.max(0, next.min - rewards.lifetime)} poin lagi ke ${next.label}`
        : "Tier tertinggi tercapai"
    );
    const fill = document.getElementById("rewards-tier-fill");
    if (fill) fill.style.width = `${Math.round(progress * 100)}%`;
    setText(
      "rewards-tier-hint",
      `Tier ${tier.label} · ${tier.mult.toFixed(1)}× poin tiap setoran · 1 poin = Rp100`
    );

    document.querySelectorAll("[data-reward-cat]").forEach((btn) => {
      const active = btn.dataset.rewardCat === rewardsState.filter;
      btn.classList.toggle("is-on", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    const list = document.getElementById("reward-list");
    if (list) {
      list.replaceChildren();
      const items = REWARD_CATALOG.filter(
        (item) => rewardsState.filter === "all" || item.cat === rewardsState.filter
      );
      items.forEach((item) => {
        const affordable = rewards.points >= item.points;
        const article = document.createElement("article");
        article.className = `reward-card${affordable ? "" : " is-locked"}`;

        const brand = document.createElement("span");
        brand.className = "reward-brand";
        brand.style.setProperty("--brand", item.color);
        brand.textContent = item.short;

        const copy = document.createElement("div");
        copy.className = "reward-copy";
        const title = document.createElement("strong");
        title.textContent = item.title;
        const desc = document.createElement("small");
        desc.textContent = `${item.brand} · ${item.desc}`;
        const cost = document.createElement("span");
        cost.className = "reward-cost";
        cost.textContent = `${item.points} poin`;
        copy.append(title, desc, cost);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "reward-btn";
        btn.dataset.redeem = item.id;
        btn.textContent = "Tukar";
        btn.setAttribute(
          "aria-label",
          `Tukar ${item.points} poin dengan ${item.title}`
        );
        article.append(brand, copy, btn);
        list.append(article);
      });
    }

    const voucherList = document.getElementById("voucher-list");
    const voucherEmpty = document.getElementById("voucher-empty");
    if (voucherList) {
      voucherList.replaceChildren();
      rewards.vouchers.forEach((voucher) => {
        const card = document.createElement("article");
        card.className = "voucher-card";
        const copy = document.createElement("div");
        copy.className = "voucher-copy";
        const title = document.createElement("strong");
        title.textContent = voucher.title;
        const meta = document.createElement("small");
        meta.textContent = `Berlaku s.d. ${voucher.expires || "31 Des 2027"} · ${formatRewardDate(voucher.createdAt)}`;
        copy.append(title, meta);
        const code = document.createElement("span");
        code.className = "voucher-code";
        code.textContent = voucher.code;
        const stateTag = document.createElement("span");
        stateTag.className = "voucher-status";
        stateTag.textContent = "Aktif";
        card.append(copy, code, stateTag);
        voucherList.append(card);
      });
      if (voucherEmpty) voucherEmpty.hidden = rewards.vouchers.length > 0;
      setText("voucher-count", String(rewards.vouchers.length));
    }

    const historyEl = document.getElementById("reward-history");
    const historyEmpty = document.getElementById("reward-history-empty");
    if (historyEl) {
      historyEl.replaceChildren();
      rewards.history.forEach((entry) => {
        const row = document.createElement("div");
        row.className = `reward-history-row ${entry.points >= 0 ? "is-plus" : "is-minus"}`;
        const copy = document.createElement("span");
        copy.className = "reward-history-copy";
        const title = document.createElement("strong");
        title.textContent = entry.title;
        const detail = document.createElement("small");
        detail.textContent = `${entry.detail || ""} · ${formatRewardDate(entry.date)}`;
        copy.append(title, detail);
        const pts = document.createElement("span");
        pts.className = "reward-history-points";
        pts.textContent = `${entry.points >= 0 ? "+" : ""}${entry.points} poin`;
        row.append(copy, pts);
        historyEl.append(row);
      });
      if (historyEmpty) historyEmpty.hidden = rewards.history.length > 0;
    }

    syncHouseholdPoints();
  }

  function awardHouseholdReward(reward) {
    if (!reward) return 0;
    if (reward.awarded) return reward.earnedPoints || 0;
    const tier = tierForLifetime(rewards.lifetime);
    const earned = Math.round(reward.basePoints * tier.mult);
    reward.awarded = true;
    reward.earnedPoints = earned;
    rewards.points += earned;
    rewards.lifetime += earned;
    rewards.pickups += 1;
    rewards.history.unshift({
      id: `earn-${Date.now()}`,
      kind: "earn",
      title: `Setoran ${reward.qty} item · ${reward.types.join(", ")}`,
      detail: `${reward.weightKg.toFixed(2)} kg · ${reward.items
        .map((item) => `${item.type} ${item.count}× (${item.kg} kg)`)
        .join(" + ")} · tier ${tier.label} ${tier.mult.toFixed(1)}×`,
      points: earned,
      date: new Date().toISOString(),
    });
    rewards.history = rewards.history.slice(0, 50);
    saveRewards();
    renderRewards();
    syncProfileUI();
    return earned;
  }

  function openRedeem(itemId) {
    const item = REWARD_CATALOG.find((entry) => entry.id === itemId);
    if (!item) return;
    if (rewards.points < item.points) {
      showToast(
        `Poin belum cukup · kurang ${item.points - rewards.points} poin untuk ${item.title}`
      );
      return;
    }
    rewardsState.redeemItem = item;
    rewardsState.redeemProvider = item.providers ? item.providers[0] : null;
    const modal = document.getElementById("redeem-modal");
    if (!modal) return;
    setText("redeem-title", item.title);
    setText(
      "redeem-desc",
      `Poin dibutuhkan: ${item.points} poin (${rewardEquivalentText(
        item.points
      )}). Saldo poinmu: ${rewards.points} poin.`
    );
    setText(
      "redeem-note",
      item.providers
        ? "Pilih e-wallet tujuan top up:"
        : "Kode voucher langsung dibuat & masuk ke Voucher Saya."
    );
    const providers = document.getElementById("redeem-providers");
    if (providers) {
      providers.hidden = !item.providers;
      providers.replaceChildren();
      (item.providers || []).forEach((provider) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "chip";
        btn.dataset.redeemProvider = provider;
        btn.textContent = provider;
        btn.classList.toggle("is-on", provider === rewardsState.redeemProvider);
        providers.append(btn);
      });
    }
    modal.hidden = false;
    document.getElementById("redeem-confirm")?.focus();
  }

  function closeRedeemModal() {
    rewardsState.redeemItem = null;
    rewardsState.redeemProvider = null;
    const modal = document.getElementById("redeem-modal");
    if (modal) modal.hidden = true;
  }

  function confirmRedeem() {
    const item = rewardsState.redeemItem;
    if (!item) return;
    if (rewards.points < item.points) {
      closeRedeemModal();
      renderRewards();
      showToast("Poin tidak cukup");
      return;
    }
    const provider = item.providers ? rewardsState.redeemProvider : null;
    if (item.providers && !provider) {
      showToast("Pilih e-wallet dulu");
      return;
    }
    rewards.points -= item.points;
    const code = makeVoucherCode(item, provider);
    const title = item.providers
      ? item.title.replace("E-Wallet", provider)
      : item.title;
    const voucher = {
      id: `v-${Date.now()}`,
      itemId: item.id,
      title,
      code,
      provider: provider || null,
      points: item.points,
      createdAt: new Date().toISOString(),
      expires: "31 Des 2027",
    };
    rewards.vouchers.unshift(voucher);
    rewards.history.unshift({
      id: `redeem-${Date.now()}`,
      kind: "redeem",
      title: `Tukar ${title}`,
      detail: `${item.points} poin · kode ${code}`,
      points: -item.points,
      date: new Date().toISOString(),
    });
    rewards.history = rewards.history.slice(0, 50);
    saveRewards();
    closeRedeemModal();
    renderRewards();
    syncProfileUI();
    showToast(`Selamat! ${title} berhasil ditukar · kode ${code}`);
  }

  /* ---------- Panggilan (call) pengepul ---------- */

  const callState = {
    connectTimer: null,
    tickTimer: null,
    seconds: 0,
    connected: false,
    muted: false,
    speaker: false,
  };

  function callFormat(seconds) {
    const m = String(Math.floor(seconds / 60)).padStart(2, "0");
    const s = String(seconds % 60).padStart(2, "0");
    return `${m}:${s}`;
  }

  function updateCallStatus() {
    const status = document.getElementById("call-status");
    if (!status) return;
    status.textContent = callState.connected
      ? `Terhubung · ${callFormat(callState.seconds)}`
      : "Memanggil…";
  }

  function openCallScreen() {
    const screen = document.getElementById("call-screen");
    if (!screen) return;
    const driverName = profile.name;
    setText("call-avatar", initialsFor(driverName));
    setText("call-name", driverName);
    setText("call-sub", `${profile.vehicle} · ★ 4.8`);
    setText("call-phone", profile.phone);
    setText("call-status", "Memanggil…");
    screen.classList.remove("is-connected");

    const muteBtn = document.getElementById("call-mute");
    const speakerBtn = document.getElementById("call-speaker");
    callState.connected = false;
    callState.seconds = 0;
    callState.muted = false;
    callState.speaker = false;
    if (muteBtn) {
      muteBtn.classList.remove("is-active");
      muteBtn.setAttribute("aria-pressed", "false");
    }
    if (speakerBtn) {
      speakerBtn.classList.remove("is-active");
      speakerBtn.setAttribute("aria-pressed", "false");
    }

    screen.hidden = false;
    setAppInert(true);
    window.clearTimeout(callState.connectTimer);
    window.clearInterval(callState.tickTimer);
    callState.connectTimer = window.setTimeout(() => {
      callState.connected = true;
      callState.seconds = 0;
      screen.classList.add("is-connected");
      updateCallStatus();
      callState.tickTimer = window.setInterval(() => {
        callState.seconds += 1;
        updateCallStatus();
      }, 1000);
    }, 1200);
    document.getElementById("call-end")?.focus();
  }

  function closeCallScreen(announce = true) {
    window.clearTimeout(callState.connectTimer);
    window.clearInterval(callState.tickTimer);
    callState.connectTimer = null;
    callState.tickTimer = null;
    callState.connected = false;
    const screen = document.getElementById("call-screen");
    if (screen) screen.hidden = true;
    if (!isLocked()) setAppInert(false);
    if (announce) showToast("Panggilan diakhiri");
  }

  function toggleCallControl(which) {
    const btn = document.getElementById(
      which === "mute" ? "call-mute" : "call-speaker"
    );
    if (!btn) return;
    const active = !btn.classList.contains("is-active");
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
    if (which === "mute") callState.muted = active;
    else callState.speaker = active;
    showToast(
      which === "mute"
        ? active
          ? "Mikrofon dibisukan"
          : "Mikrofon aktif"
        : active
          ? "Speaker aktif"
          : "Speaker nonaktif"
    );
  }

  /* ---------- Pencarian rute tercepat (baked OSRM / OSRM online / fallback) ---------- */

  async function computeFastestRoute(origin, dest) {
    const fromStop = origin.id === "depot" ? { id: "depot", matrixIndex: 0 } : stopById[origin.id];
    const toStop = dest.id === "depot" ? { id: "depot", matrixIndex: 0 } : stopById[dest.id];
    const fromIdx = fromStop?.matrixIndex;
    const toIdx = toStop?.matrixIndex;

    if (
      Number.isInteger(fromIdx) &&
      Number.isInteger(toIdx) &&
      fromIdx !== toIdx &&
      legGeometry.has(`${fromStop.id}>${toStop.id}`) &&
      Array.isArray(DATA.matrixMinutes?.[fromIdx]) &&
      DATA.matrixMinutes[fromIdx][toIdx] != null
    ) {
      return {
        distanceKm: Number(matrix[fromIdx][toIdx].toFixed(2)),
        durationMin: Number(DATA.matrixMinutes[fromIdx][toIdx].toFixed(1)),
        geometry: legGeometry
          .get(`${fromStop.id}>${toStop.id}`)
          .map((point) => [point[0], point[1]]),
        alternativeGeometries: [],
        alternatives: 0,
        source: "baked-osrm",
        fallback: false,
        fastest: true,
      };
    }

    try {
      const coords = `${origin.coord[1]},${origin.coord[0]};${dest.coord[1]},${dest.coord[0]}`;
      const url = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&alternatives=true&steps=false`;
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      let response;
      try {
        response = await fetch(url, { signal: controller.signal });
      } finally {
        window.clearTimeout(timer);
      }
      if (!response.ok) throw new Error(`OSRM HTTP ${response.status}`);
      const json = await response.json();
      if (json.code !== "Ok" || !Array.isArray(json.routes) || !json.routes.length) {
        throw new Error("OSRM tidak mengembalikan rute");
      }
      const sorted = json.routes.slice().sort((a, b) => a.duration - b.duration);
      const best = sorted[0];
      const toLatLngs = (route) =>
        route.geometry.coordinates.map(([lon, lat]) => [
          Number(lat.toFixed(6)),
          Number(lon.toFixed(6)),
        ]);
      return {
        distanceKm: Number((best.distance / 1000).toFixed(2)),
        durationMin: Number((best.duration / 60).toFixed(1)),
        geometry: toLatLngs(best),
        alternativeGeometries: sorted.slice(1).map(toLatLngs),
        alternatives: Math.max(0, sorted.length - 1),
        source: "osrm-online",
        fallback: false,
        fastest: true,
      };
    } catch (error) {
      const km = haversine(origin.coord, dest.coord) / 1000;
      return {
        distanceKm: Number(km.toFixed(2)),
        durationMin: Math.max(1, Math.round((km / SPEED_KMH) * 60 + 3)),
        geometry: [origin.coord.slice(), dest.coord.slice()],
        alternativeGeometries: [],
        alternatives: 0,
        source: "fallback-lurus",
        fallback: true,
        fastest: true,
        error: String(error?.message || error),
      };
    }
  }

  /* ---------- Peta AI Explorer: Google-Maps-style titik ke titik ---------- */

  const EXPLORER_POINTS = [
    { id: "depot", label: depot.short || "Depot Pengepul", coord: depot.coord, matrixIndex: 0 },
    ...stopsData.map((stop) => ({
      id: stop.id,
      label: stop.short,
      coord: stop.coord,
      matrixIndex: stop.matrixIndex,
    })),
  ];

  function clonePoint(point) {
    return {
      id: point.id,
      label: point.label,
      coord: point.coord.slice(),
      matrixIndex: point.matrixIndex,
      custom: Boolean(point.custom),
    };
  }

  const explorerState = {
    pick: "dest",
    origin: clonePoint(EXPLORER_POINTS[0]),
    dest: clonePoint(
      EXPLORER_POINTS.find((point) => point.id === "melati") || EXPLORER_POINTS[1]
    ),
    result: null,
  };

  function formatDuration(minutes) {
    const value = Number(minutes);
    if (!Number.isFinite(value)) return "– mnt";
    if (value >= 60) {
      const hours = Math.floor(value / 60);
      const mins = Math.round(value - hours * 60);
      return `${hours} j ${mins} mnt`;
    }
    return `${value.toFixed(1)} mnt`;
  }

  function makePointIcon(label) {
    return L.divIcon({
      className: "ul-icon",
      html: `<span class="map-point">${label}</span>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
  }

  function initExplorerMap() {
    if (explorerMap || !leafletReady()) return;
    const el = document.getElementById("explorer-map");
    if (!el) return;

    explorerMap = L.map(el, {
      zoomControl: false,
      attributionControl: false,
      minZoom: 11,
      maxZoom: 19,
      zoomSnap: 0.25,
    });

    addBaseLayer(explorerMap, el, "osm");
    L.control
      .attribution({ position: "bottomleft", prefix: false })
      .addTo(explorerMap);
    L.control.zoom({ position: "bottomright" }).addTo(explorerMap);

    const RecenterControl = L.Control.extend({
      options: { position: "bottomright" },
      onAdd() {
        const btn = L.DomUtil.create("button", "map-recenter");
        btn.type = "button";
        btn.title = "Pusatkan ke rute";
        btn.setAttribute("aria-label", "Pusatkan peta ke rute tercepat");
        btn.innerHTML =
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true">' +
          '<circle cx="12" cy="12" r="6.2"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/>' +
          '<path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/></svg>';
        L.DomEvent.disableClickPropagation(btn);
        L.DomEvent.on(btn, "click", () => {
          if (explorerState.result) fitExplorerBounds(explorerState.result.geometry);
          else fitExplorerBounds(explorerState.origin.coord);
          showToast("Peta dipusatkan ke rute");
        });
        return btn;
      },
    });
    new RecenterControl().addTo(explorerMap);

    explorerRouteLayer = L.layerGroup().addTo(explorerMap);

    explorerMap.on("click", (event) => {
      const coord = [
        Number(event.latlng.lat.toFixed(6)),
        Number(event.latlng.lng.toFixed(6)),
      ];
      setExplorerCustomPoint(explorerState.pick, coord);
    });

    syncExplorerSelects();
  }

  function fillExplorerSelect(select, current) {
    if (!select) return;
    select.replaceChildren();
    EXPLORER_POINTS.forEach((point) => {
      const option = document.createElement("option");
      option.value = point.id;
      option.textContent = point.label;
      select.append(option);
    });
    if (current.custom) {
      const option = document.createElement("option");
      option.value = "__custom__";
      option.textContent = current.label;
      select.append(option);
    }
    select.value = current.custom ? "__custom__" : current.id;
  }

  function syncExplorerSelects() {
    fillExplorerSelect(document.getElementById("explorer-origin"), explorerState.origin);
    fillExplorerSelect(document.getElementById("explorer-dest"), explorerState.dest);
  }

  function ensureExplorerMarker(kind) {
    let marker = kind === "origin" ? explorerOriginMarker : explorerDestMarker;
    if (marker) return marker;
    const point = kind === "origin" ? explorerState.origin : explorerState.dest;
    const icon = kind === "origin" ? makePointIcon("A") : makePinIcon("B");
    marker = L.marker(point.coord, {
      icon,
      draggable: true,
      zIndexOffset: kind === "origin" ? 500 : 520,
    }).addTo(explorerMap);
    marker.bindTooltip(
      `${kind === "origin" ? "Titik awal" : "Tujuan"}: ${point.label}`,
      { direction: "top", offset: [0, -34], className: "map-tip" }
    );
    marker.on("dragend", () => {
      const pos = marker.getLatLng();
      setExplorerCustomPoint(kind, [
        Number(pos.lat.toFixed(6)),
        Number(pos.lng.toFixed(6)),
      ]);
    });
    if (kind === "origin") explorerOriginMarker = marker;
    else explorerDestMarker = marker;
    return marker;
  }

  function updateExplorerMarkers() {
    if (!explorerMap) return;
    const originMarker = ensureExplorerMarker("origin");
    const destMarker = ensureExplorerMarker("dest");
    originMarker.setLatLng(explorerState.origin.coord);
    destMarker.setLatLng(explorerState.dest.coord);
    originMarker.setTooltipContent(`Titik awal: ${explorerState.origin.label}`);
    destMarker.setTooltipContent(`Tujuan: ${explorerState.dest.label}`);
  }

  function setExplorerPick(kind) {
    explorerState.pick = kind;
    document.querySelectorAll("[data-pick]").forEach((btn) => {
      const active = btn.dataset.pick === kind;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
    const hint = document.getElementById("explorer-hint");
    if (hint) {
      hint.textContent =
        kind === "origin"
          ? "Ketuk peta / geser penanda A untuk memilih TITIK AWAL."
          : "Ketuk peta / geser penanda B untuk memilih TUJUAN.";
    }
  }

  function setExplorerCustomPoint(kind, coord) {
    const point = {
      id: `__custom_${kind}__`,
      label: `Titik peta (${coord[0].toFixed(5)}, ${coord[1].toFixed(5)})`,
      coord: coord.slice(),
      custom: true,
    };
    if (kind === "origin") {
      explorerState.origin = point;
      explorerOriginMarker?.setLatLng(coord);
    } else {
      explorerState.dest = point;
      explorerDestMarker?.setLatLng(coord);
    }
    syncExplorerSelects();
    updateExplorerMarkers();
    if (kind === "origin") setExplorerPick("dest");
    if (explorerState.result) {
      explorerState.result = null;
      explorerRouteLayer?.clearLayers();
      const resultEl = document.getElementById("explorer-result");
      if (resultEl) resultEl.hidden = true;
    }
  }

  function fitExplorerBounds(geometry) {
    if (!explorerMap) return;
    const points = [explorerState.origin.coord, explorerState.dest.coord, ...(geometry || [])];
    explorerMap.fitBounds(
      L.latLngBounds(points.map((point) => [point[0], point[1]])),
      { paddingTopLeft: [26, 112], paddingBottomRight: [26, 40], animate: false }
    );
  }

  function renderExplorerRoute(result, options = {}) {
    if (!explorerMap || !explorerRouteLayer) return;
    explorerRouteLayer.clearLayers();
    if (!result) return;

    (result.alternativeGeometries || []).forEach((geometry) => {
      L.polyline(geometry, {
        color: "#8f949c",
        weight: 3,
        opacity: 0.55,
        dashArray: "3 7",
        lineCap: "round",
        interactive: false,
      }).addTo(explorerRouteLayer);
    });

    L.polyline(result.geometry, {
      color: "#f0a67e",
      weight: 5,
      opacity: 1,
      lineCap: "round",
      interactive: false,
    }).addTo(explorerRouteLayer);

    L.polyline(result.geometry, {
      color: "#d4825a",
      weight: 2.5,
      opacity: 0.95,
      dashArray: "7 9",
      lineCap: "round",
      interactive: false,
    }).addTo(explorerRouteLayer);

    updateExplorerMarkers();
    if (options.fit !== false) fitExplorerBounds(result.geometry);
  }

  function buildExplorerSample() {
    const origin = explorerState.origin;
    const dest = explorerState.dest;
    const result = explorerState.result;
    if (!result) return "";
    return JSON.stringify(
      {
        sample_type: "fastest_route",
        generated_at: new Date().toISOString(),
        origin: {
          id: origin.id && !origin.custom ? origin.id : null,
          label: origin.label,
          lat: origin.coord[0],
          lon: origin.coord[1],
        },
        destination: {
          id: dest.id && !dest.custom ? dest.id : null,
          label: dest.label,
          lat: dest.coord[0],
          lon: dest.coord[1],
        },
        fastest_route: {
          distance_km: result.distanceKm,
          duration_min: result.durationMin,
          source: result.source,
          fastest: true,
          alternatives_considered: result.alternatives + 1,
          geometry_points: result.geometry.length,
          geometry: result.geometry,
        },
      },
      null,
      2
    );
  }

  function showExplorerResult() {
    const result = explorerState.result;
    const resultEl = document.getElementById("explorer-result");
    if (!result || !resultEl) return;
    resultEl.hidden = false;
    const sourceLabel =
      result.source === "baked-osrm"
        ? "OSRM · data lokal"
        : result.source === "osrm-online"
          ? "OSRM online"
          : "Fallback offline";
    const title = document.getElementById("explorer-result-title");
    const badge = document.getElementById("explorer-result-badge");
    const distance = document.getElementById("route-distance");
    const duration = document.getElementById("route-duration");
    const alts = document.getElementById("route-alts");
    const sample = document.getElementById("route-sample");
    if (title) {
      title.textContent =
        result.alternatives > 0
          ? `Rute tercepat (dari ${result.alternatives + 1} opsi)`
          : "Rute tercepat";
    }
    if (badge) badge.textContent = sourceLabel;
    if (distance) distance.textContent = `${result.distanceKm.toFixed(1)} km`;
    if (duration) duration.textContent = formatDuration(result.durationMin);
    if (alts) {
      alts.textContent = result.fallback
        ? "· estimasi garis lurus (OSRM tidak tersedia)"
        : result.alternatives > 0
          ? `· ${result.alternatives} alternatif dibandingkan`
          : "· 1 rute tercepat";
    }
    if (sample) sample.textContent = buildExplorerSample();
  }

  async function runExplorerSearch() {
    const btn = document.getElementById("find-route-btn");
    if (!btn) return;
    const origin = explorerState.origin;
    const dest = explorerState.dest;
    if (
      origin.coord[0] === dest.coord[0] &&
      origin.coord[1] === dest.coord[1]
    ) {
      showToast("Titik awal dan tujuan tidak boleh sama");
      return;
    }
    btn.disabled = true;
    btn.textContent = "Mencari rute tercepat…";
    const result = await computeFastestRoute(origin, dest);
    explorerState.result = result;
    btn.disabled = false;
    btn.textContent = "Cari Rute Tercepat";
    if (state.view === "map") {
      renderExplorerRoute(result, { fit: true });
      showExplorerResult();
      showToast(
        result.fallback
          ? "OSRM offline · memakai estimasi garis lurus"
          : `Rute tercepat · ${result.distanceKm.toFixed(1)} km · ${formatDuration(result.durationMin)}`
      );
    }
  }

  function refreshExplorerView() {
    if (!explorerMap) return;
    explorerMap.invalidateSize();
    updateExplorerMarkers();
    if (explorerState.result) {
      renderExplorerRoute(explorerState.result, { fit: false });
      fitExplorerBounds(explorerState.result.geometry);
      showExplorerResult();
    } else {
      fitExplorerBounds(null);
    }
  }

  /* ------------------------------------------------------------------
     Detail order (dinamis per order)
     ------------------------------------------------------------------ */

  function renderDetail() {
    const stop = stopById[state.orderId] || stopsData[0];
    const merged = buildPlan("merged", stop.id);
    const individual = buildPlan("individual", stop.id);
    const savings = savingsFor(merged);

    const line = document.getElementById("detail-address-line");
    const sub = document.getElementById("detail-address-sub");
    const meta = document.getElementById("detail-meta");
    const photos = document.getElementById("detail-photos");
    const weight = document.getElementById("detail-weight");

    if (line) line.textContent = stop.short;
    if (sub) {
      const rest = stop.address.startsWith(stop.short)
        ? stop.address.slice(stop.short.length).replace(/^,\s*/, "")
        : stop.address;
      sub.textContent = rest;
    }
    if (meta) {
      meta.textContent = `${matrix[0][stop.matrixIndex].toFixed(1)} km · estimasi ${
        individual.stops[0].eta
      } menit`;
    }

    document.querySelectorAll("[data-chip]").forEach((chip) => {
      const index = stop.chips ? stop.chips.indexOf(chip.dataset.chip) : -1;
      chip.classList.toggle("is-on", index === 0);
      chip.classList.toggle("is-soft", index > 0);
    });

    if (photos) {
      photos.replaceChildren();
      const files = photosForTypes(stop.chips || []);
      if (files.length === 0) {
        const empty = document.createElement("p");
        empty.className = "photo-empty";
        empty.textContent = "Belum ada foto contoh untuk jenis barang ini.";
        photos.append(empty);
      } else {
        files.forEach((file) => {
          const img = document.createElement("img");
          img.src = `assets/${file}`;
          img.alt = `${photoLabel(file)} untuk ${stop.short}`;
          img.loading = "lazy";
          photos.append(img);
        });
      }
    }

    if (weight) weight.textContent = stop.weight || "Estimasi berat 3–5 kg";

    if (saveText) {
      saveText.textContent = `Perkiraan hemat ${savings.km} km · ${savings.minutes} menit`;
    }
  }

  /* ------------------------------------------------------------------
     Navigasi layar
     ------------------------------------------------------------------ */

  function isViewAllowed(name) {
    if (name === "auth") return true;
    if (state.role === "collector") return COLLECTOR_VIEWS.includes(name);
    if (state.role === "household") return HOUSEHOLD_VIEWS.includes(name);
    if (state.role === "company") return COMPANY_VIEWS.includes(name);
    return false;
  }

  function showView(name, options = {}) {
    if (!ALL_VIEWS.includes(name)) return;
    if (!isViewAllowed(name)) return;
    if (isLocked()) return;

    if (state.routeTimer) {
      window.clearTimeout(state.routeTimer);
      state.routeTimer = null;
    }

    if (name !== "household") {
      if (householdState.matchTimer) {
        window.clearTimeout(householdState.matchTimer);
        householdState.matchTimer = null;
      }
      const scanScreen = document.getElementById("scan-screen");
      if (scanScreen && !scanScreen.hidden) closeScanScreen();
      const confirmBtn = document.getElementById("household-confirm");
      if (confirmBtn) confirmBtn.disabled = false;
      householdState.requestToken += 1;
      householdState.busy = false;
    }

    if (name !== "route" && routeTruckAnim) {
      routeTruckAnim.cancel();
      routeTruckAnim = null;
    }
    if (name !== "track") {
      cancelTrackAnimations();
      if (trackTruckAnim) {
        trackTruckAnim.cancel();
        trackTruckAnim = null;
      }
    }

    if (name === "route" && !options.keepStop) {
      state.stop = 0;
    }

    if (name === "track") {
      resetTrack();
    }

    state.view = name;
    body.dataset.view = name;

    viewEls.forEach((element, key) => {
      const active = key === name;
      element.classList.toggle("is-active", active);
      element.inert = !active;
    });

    navItems.forEach((item) => {
      const nav = item.dataset.nav;
      let active = false;
      if (nav === "home") active = name === "home" || name === "household";
      else if (nav === "map")
        active = name === "map" || (name === "route" && state.role === "collector");
      else if (nav === "logout") active = false;
      else active = nav === name;
      item.classList.toggle("is-active", active);
      if (active) {
        item.setAttribute("aria-current", "page");
      } else {
        item.removeAttribute("aria-current");
      }
    });

    const flowIndex = FLOW_VIEWS.indexOf(name);
    steps.forEach((step, index) => {
      const active = step.dataset.go === name;
      const done =
        flowIndex >= 0 && FLOW_VIEWS.indexOf(step.dataset.go) < flowIndex;
      step.classList.toggle("is-active", active);
      step.classList.toggle("is-done", done && !active);
      if (stepItems[index]) {
        stepItems[index].classList.toggle("is-done", done && !active);
      }
    });

    if (name === "batch") {
      resetBatchSearch();
    }

    if (name === "profile") {
      syncProfileUI();
    }

    if (name === "edit-profile") {
      fillEditForm();
    }

    if (name === "security") {
      resetSecurityOtpForm();
      resetPinForm();
      syncProfileUI();
    }

    updateBrief(name);

    if (name === "route") {
      fitRoute(false);
      renderStop();
    }

    if (name === "track") {
      fitTrack();
      startTrackTruck();
    }

    if (name === "household") {
      renderHousehold();
      if (householdMap) {
        householdMap.invalidateSize();
        fitHouseholdMap();
      }
    }

    if (name === "map") {
      refreshExplorerView();
    }

    if (name === "rewards") {
      renderRewards();
    }

    if (name === "home") {
      fitHomeMap();
    }

    const scroller = viewEls.get(name)?.querySelector(".view-scroll");
    if (scroller) {
      scroller.scrollTop = 0;
    }

    window.scrollTo(0, 0);
  }

  function updateBrief(name) {
    const data = briefFor(name);
    if (!data) return;

    briefLede.textContent = data.lede;
    briefNote.textContent = data.note;

    const fragment = document.createDocumentFragment();
    data.metrics.forEach(([value, label]) => {
      const card = document.createElement("div");
      const strong = document.createElement("strong");
      const span = document.createElement("span");
      strong.textContent = value;
      span.textContent = label;
      card.append(strong, span);
      fragment.append(card);
    });
    metricsEl.replaceChildren(fragment);
  }

  function nextView(delta) {
    if (state.role !== "collector") return;
    const index = FLOW_VIEWS.indexOf(state.view);
    if (index === -1) {
      showView("home");
      return;
    }
    const next = Math.min(FLOW_VIEWS.length - 1, Math.max(0, index + delta));
    if (next !== index) {
      showView(FLOW_VIEWS[next]);
    }
  }

  function openOrder(id) {
    if (!stopById[id]) return;
    state.orderId = id;
    renderDetail();
    showView("detail");
  }

  function openAiRoute() {
    if (state.role !== "collector") return;
    setPlan("merged", MERGE_START_ID);
    showView("route");
  }

  function resolveGoTarget(target) {
    if (target === "role-home") {
      if (state.role === "household") return "household";
      if (state.role === "company") return "pt";
      return "home";
    }
    if (state.role === "household" && (target === "home" || target === "route")) {
      return "household";
    }
    if (state.role === "company" && target === "home") return "pt";
    return target;
  }

  /* ------------------------------------------------------------------
     Mode rute: gabungan / individu
     ------------------------------------------------------------------ */

  function syncModeButtons() {
    document.querySelectorAll("[data-mode]").forEach((btn) => {
      const active = btn.dataset.mode === state.plan.mode;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  function setPlan(mode, primaryId, options = {}) {
    if (!stopById[primaryId]) primaryId = state.orderId;
    state.orderId = primaryId;
    state.plan = buildPlan(mode, state.orderId);
    if (!options.keepStop) state.stop = 0;

    renderDetail();
    syncModeButtons();

    if (routeMap) {
      drawRouteOverlays();
      if (state.view === "route") {
        fitRoute(false);
        renderStop();
      }
    }
  }

  function setMode(mode) {
    if (!["merged", "individual"].includes(mode)) return;
    if (state.plan.mode === mode) return;

    setPlan(mode, state.orderId);
    if (state.view === "route") updateBrief("route");
    const first = state.plan.stops[0];
    showToast(
      mode === "merged"
        ? `Rute gabungan · mulai dari ${first.short}`
        : `Rute individu · ${first.short}`
    );
  }

  /* ------------------------------------------------------------------
     Rute pickup
     ------------------------------------------------------------------ */

  function renderStop() {
    const plan = state.plan;
    const stop = plan.stops[state.stop];
    if (!stop) return;

    stopLabel.textContent = `Stop ${state.stop + 1} dari ${plan.stops.length}`;
    stopNum.textContent = String(state.stop + 1);
    stopAddress.textContent = stop.address;
    stopEta.textContent = `${stop.eta} menit`;
    stopNext.textContent =
      state.stop < plan.stops.length - 1 ? "Sudah Sampai" : "Selesai";

    const modeLabel = plan.mode === "merged" ? "Rute tercepat" : "Rute individu";
    routeFoot.textContent = `${
      plan.mode === "merged" ? "Rute optimal" : "Rute individu"
    } · ${plan.totalKm.toFixed(1)} km · ${
      plan.totalMinutes
    } mnt termasuk kembali ke depot`;
    routeBadgeText.textContent = `${modeLabel} · ${plan.totalKm.toFixed(
      1
    )} km · ${plan.totalMinutes} mnt`;

    if (routeMap) {
      if (routePulse) routePulse.setLatLng(latLngOf(stop.coord));

      // Restart animasi pulse supaya terlihat "hidup" setiap ganti stop.
      const ping = routePulse
        ?.getElement()
        ?.querySelector(".map-ping");
      if (ping) {
        ping.style.animation = "none";
        void ping.offsetWidth;
        ping.style.animation = "";
      }

      routeStopMarkers.forEach((marker, index) => {
        marker
          .getElement()
          ?.querySelector(".map-pin")
          ?.classList.toggle("is-active", index === state.stop);
      });

      routeLegLines.forEach((line, index) => {
        const style =
          index < state.stop
            ? LEG_STYLES.done
            : index === state.stop
              ? LEG_STYLES.active
              : LEG_STYLES.pending;
        line.setStyle(style);
      });

      if (routeTruckAnim) {
        routeTruckAnim.cancel();
        routeTruckAnim = null;
      }

      if (state.view === "route" && routeTruck) {
        const leg = stop.legGeometry;
        const cum = pathCumulative(leg);
        const legKmValue = (cum[cum.length - 1] || 0) / 1000;
        const duration = Math.round(
          Math.min(3600, Math.max(1200, legKmValue * 340))
        );
        routeTruckAnim = animateAlong(routeTruck, leg, {
          cum,
          from: 0,
          to: 0.92,
          duration,
        });
      } else if (routeTruck) {
        routeTruck.setLatLng(latLngOf(stop.coord));
      }
    }
  }

  function handleStopNext() {
    if (state.routeTimer) return;
    const plan = state.plan;

    if (state.stop < plan.stops.length - 1) {
      const done = state.stop + 1;
      state.stop += 1;
      renderStop();
      showToast(
        `Stop ${done} selesai · menuju ${plan.stops[state.stop].short}`
      );
      return;
    }

    showToast(`Rute selesai · ${plan.stops.length} order berhasil dijemput`);
    state.stop = 0;
    state.routeTimer = window.setTimeout(() => {
      state.routeTimer = null;
      showView("track");
      showToast("ETA pelanggan diperbarui");
    }, 900);
  }

  /* ------------------------------------------------------------------
     Lacak pickup
     ------------------------------------------------------------------ */

  function setTrackStep(activeNumber) {
    document.querySelectorAll(".track-step").forEach((element) => {
      const number = Number(element.dataset.step);
      element.classList.toggle("is-active", number === activeNumber);
      element.classList.toggle("is-done", number < activeNumber);
    });
  }

  function resetTrack() {
    state.simulated = false;
    state.trackPhase = 0;
    state.weighDone = false;
    state.processDone = false;
    cancelTrackAnimations();
    const target = currentTrackTarget();
    setTrackStep(2);

    const summary = document.getElementById("track-summary");
    if (summary) {
      summary.hidden = !target.summary;
      summary.textContent = target.summary || "";
    }

    const simulate = document.getElementById("simulate");
    if (simulate) {
      simulate.hidden = false;
      simulate.disabled = false;
      simulate.textContent = "Simulasikan Pengepul Sampai di Lokasi";
    }
    const successCard = document.getElementById("success-card");
    if (successCard) successCard.hidden = true;
    const miniMap = document.getElementById("mini-map");
    if (miniMap) miniMap.hidden = false;
    const weighCard = document.getElementById("weigh-card");
    if (weighCard) weighCard.hidden = true;
    const processCard = document.getElementById("process-card");
    if (processCard) processCard.hidden = true;
    const weighVal = document.getElementById("weigh-value");
    if (weighVal) weighVal.textContent = "0.00 kg";
    const weighFill = document.getElementById("weigh-bar-fill");
    if (weighFill) weighFill.style.width = "0%";
    const processFill = document.getElementById("process-fill");
    if (processFill) processFill.style.width = "0%";
    setText("eta-caption", "ESTIMASI TIBA");
    setText("track-eta", `${target.eta} MENIT`);

    enterTrackPhase(0);
  }

  function cancelTrackAnimations() {
    if (trackWeighRaf) {
      window.cancelAnimationFrame(trackWeighRaf);
      trackWeighRaf = 0;
    }
    if (trackProcessRaf) {
      window.cancelAnimationFrame(trackProcessRaf);
      trackProcessRaf = 0;
    }
  }

  function getPabrikEta(target) {
    const base =
      target.route && Number.isFinite(Number(target.route.durationMin))
        ? Number(target.route.durationMin)
        : target.eta;
    return Math.max(1, Math.round(base));
  }

  function buildTrackChecklist(phase, target, reward) {
    const weight = reward.weightKg.toFixed(2);
    const typesText =
      reward.types && reward.types.length
        ? reward.types.join(", ")
        : "sampah elektronik";
    const qtyText = reward.qty ? `${reward.qty} item · ` : "";
    const pabrikEta = getPabrikEta(target);
    const tier = tierForLifetime(rewards.lifetime);
    const estimated = Math.round(reward.basePoints * tier.mult);
    const lists = {
      0: [
        { text: "Pengepul menerima pesanan", state: "done" },
        { text: "Rute tercepat AI aktif (depot → lokasi jemput)", state: "done" },
        {
          text: `Pengepul OTW menuju lokasi jemput · estimasi ${target.eta} menit`,
          state: "current",
        },
        { text: "Pengepul tiba di lokasi jemput", state: "pending" },
      ],
      1: [
        { text: "Pengepul tiba di lokasi jemput", state: "done" },
        {
          text: `Jenis & jumlah dicek: ${qtyText}${typesText}`,
          state: "done",
        },
        {
          text: "Barang dijemput & ditimbang di timbangan digital",
          state: state.weighDone ? "done" : "current",
        },
        {
          text: state.weighDone
            ? `Hasil timbangan ${weight} kg · estimasi +${estimated} poin`
            : "Menunggu hasil timbangan…",
          state: state.weighDone ? "done" : "pending",
        },
      ],
      2: [
        { text: `Barang ditimbang ${weight} kg & dikemas`, state: "done" },
        { text: "Pengepul berangkat dari lokasi jemput", state: "done" },
        {
          text: `Pengepul OTW ke pabrik PT Pengelola · estimasi ${pabrikEta} menit`,
          state: "current",
        },
        { text: "Sampah elektronik diterima di pabrik", state: "pending" },
      ],
      3: [
        {
          text: `Sampah elektronik diterima pabrik & ditimbang ulang (${weight} kg)`,
          state: "done",
        },
        {
          text: "Dipilah: logam, plastik, dan komponen berbahaya",
          state: state.processDone ? "done" : "current",
        },
        {
          text: "Didaur ulang menjadi bahan baku sekunder",
          state: state.processDone ? "done" : "pending",
        },
      ],
      4: [
        { text: "Pengepul OTW ke lokasi jemput", state: "done" },
        { text: `Barang dijemput & ditimbang (${weight} kg)`, state: "done" },
        {
          text: "Pengepul OTW ke pabrik & barang diterima",
          state: "done",
        },
        { text: "Diproses / didaur ulang sampai selesai", state: "done" },
        {
          text: reward.qty
            ? `Selesai · insentif +${reward.earnedPoints ?? estimated} poin masuk ke saldo rumah tangga`
            : "Selesai",
          state: "done",
        },
      ],
    };
    return lists[phase] || [];
  }

  function renderPhaseChecklist() {
    const listEl = document.getElementById("phase-check");
    if (!listEl) return;
    const target = currentTrackTarget();
    const reward = trackReward();
    const items = buildTrackChecklist(state.trackPhase, target, reward);
    listEl.replaceChildren();
    items.forEach((item) => {
      const li = document.createElement("li");
      li.className = `phase-item is-${item.state}`;
      const ico = document.createElement("span");
      ico.className = "phase-ico";
      ico.setAttribute("aria-hidden", "true");
      ico.textContent = item.state === "done" ? "✓" : "";
      const text = document.createElement("span");
      text.textContent = item.text;
      li.append(ico, text);
      listEl.append(li);
    });
  }

  function startTrackWeighing() {
    const d = (id) => document.getElementById(id);
    const reward = trackReward();
    const card = d("weigh-card");
    const val = d("weigh-value");
    const fill = d("weigh-bar-fill");
    const pts = d("weigh-points");
    if (!card) return;
    card.hidden = false;
    state.weighDone = false;
    const tier = tierForLifetime(rewards.lifetime);
    const estimated = Math.round(reward.basePoints * tier.mult);
    if (pts) {
      const typeText =
        reward.types && reward.types.length
          ? reward.types.join(", ")
          : "Sampah elektronik";
      pts.textContent = `${reward.qty ? reward.qty + " item · " : ""}${typeText} · estimasi insentif +${estimated} poin (tier ${tier.label} ${tier.mult.toFixed(1)}×)`;
    }
    if (trackWeighRaf) window.cancelAnimationFrame(trackWeighRaf);
    const simulateBtn = d("simulate");
    if (simulateBtn) {
      simulateBtn.disabled = true;
      simulateBtn.textContent = "Menimbang barang…";
    }
    const duration = 1300;
    const started = performance.now();
    const step = (ts) => {
      if (state.trackPhase !== 1) return;
      const p = Math.min(1, (ts - started) / duration);
      const cur = reward.weightKg * p;
      if (val) val.textContent = `${cur.toFixed(2)} kg`;
      if (fill) fill.style.width = `${(p * 100).toFixed(1)}%`;
      if (p < 1) {
        trackWeighRaf = window.requestAnimationFrame(step);
      } else {
        trackWeighRaf = 0;
        if (val) val.textContent = `${reward.weightKg.toFixed(2)} kg`;
        if (fill) fill.style.width = "100%";
        state.weighDone = true;
        renderPhaseChecklist();
        if (simulateBtn) {
          simulateBtn.disabled = false;
          simulateBtn.textContent = "Simulasikan Pengepul OTW ke Pabrik";
        }
      }
    };
    trackWeighRaf = window.requestAnimationFrame(step);
  }

  function startTrackProcessing() {
    const d = (id) => document.getElementById(id);
    const card = d("process-card");
    const fill = d("process-fill");
    const pct = d("process-percent");
    const label = d("process-label");
    if (!card) return;
    card.hidden = false;
    state.processDone = false;
    if (trackProcessRaf) window.cancelAnimationFrame(trackProcessRaf);
    const simulateBtn = d("simulate");
    if (simulateBtn) {
      simulateBtn.disabled = true;
      simulateBtn.textContent = "Memproses…";
    }
    const stages = [
      [0, "Memilah komponen…"],
      [0.3, "Memisahkan logam & plastik…"],
      [0.6, "Mendaur ulang bahan baku…"],
      [0.9, "Menyelesaikan proses…"],
    ];
    const duration = 2400;
    const started = performance.now();
    const step = (ts) => {
      if (state.trackPhase !== 3) return;
      const p = Math.min(1, (ts - started) / duration);
      if (fill) fill.style.width = `${(p * 100).toFixed(1)}%`;
      if (pct) pct.textContent = `${Math.round(p * 100)}%`;
      if (label) {
        let current = stages[0][1];
        stages.forEach(([threshold, text]) => {
          if (p >= threshold) current = text;
        });
        label.textContent = current;
      }
      if (p < 1) {
        trackProcessRaf = window.requestAnimationFrame(step);
      } else {
        trackProcessRaf = 0;
        state.processDone = true;
        if (label) label.textContent = "Proses daur ulang selesai";
        if (fill) fill.style.width = "100%";
        if (pct) pct.textContent = "100%";
        renderPhaseChecklist();
        if (simulateBtn) {
          simulateBtn.disabled = false;
          simulateBtn.textContent = "Simulasikan Proses Selesai";
        }
      }
    };
    trackProcessRaf = window.requestAnimationFrame(step);
  }

  function finishTrackSimulation() {
    if (state.simulated) return;
    state.simulated = true;
    cancelTrackAnimations();
    if (trackTruckAnim) {
      trackTruckAnim.cancel();
      trackTruckAnim = null;
    }
    const target = currentTrackTarget();
    const reward = trackReward();
    const d = (id) => document.getElementById(id);
    const successCard = d("success-card");
    const simulate = d("simulate");
    const miniMap = d("mini-map");
    if (miniMap) miniMap.hidden = true;
    if (successCard) successCard.hidden = false;
    if (simulate) simulate.hidden = true;

    const isHouseholdPickup =
      state.role === "household" &&
      state.trackOverride &&
      state.trackOverride.reward;
    let earned = reward.earnedPoints || 0;
    if (isHouseholdPickup) {
      earned = awardHouseholdReward(reward);
    }

    const detail = d("success-detail");
    if (detail) {
      if (isHouseholdPickup) {
        detail.textContent = `Pickup selesai · ${reward.weightKg.toFixed(2)} kg · +${earned} poin insentif`;
      } else {
        const summary = target.summary;
        detail.textContent = summary
          ? `Pickup selesai · ${summary}`
          : "Pickup selesai · 4.2 kg · +150 poin";
      }
    }
    const homeBtn = d("success-home-btn");
    if (homeBtn) {
      homeBtn.dataset.go = state.role === "household" ? "household" : "home";
    }
    renderPhaseChecklist();
    showToast(
      `Simulasi selesai · ${reward.weightKg.toFixed(2)} kg diproses${isHouseholdPickup ? ` · +${earned} poin` : ""}`
    );
  }

  function enterTrackPhase(phase) {
    const target = currentTrackTarget();
    state.trackPhase = phase;
    cancelTrackAnimations();
    const d = (id) => document.getElementById(id);
    const miniMap = d("mini-map");
    const successCard = d("success-card");
    const simulate = d("simulate");
    const weighCard = d("weigh-card");
    const processCard = d("process-card");

    if (phase === 0) {
      setTrackStep(2);
      setText("eta-caption", "ESTIMASI TIBA");
      setText("track-eta", `${target.eta} MENIT`);
    } else if (phase === 1) {
      setTrackStep(3);
      setText("eta-caption", "STATUS");
      setText("track-eta", "DIJEMPUT & DITIMBANG");
    } else if (phase === 2) {
      setTrackStep(4);
      setText("eta-caption", "OTW PABRIK");
      setText("track-eta", `${getPabrikEta(target)} MENIT`);
    } else if (phase === 3) {
      setTrackStep(5);
      setText("eta-caption", "STATUS");
      setText("track-eta", "DIPROSES");
    } else if (phase === 4) {
      setTrackStep(6);
      setText("eta-caption", "STATUS");
      setText("track-eta", "SELESAI");
    }

    if (weighCard) weighCard.hidden = phase !== 1;
    if (processCard) processCard.hidden = phase !== 3;
    if (miniMap) miniMap.hidden = phase === 4;
    if (successCard) successCard.hidden = phase !== 4;

    if (phase < 4) {
      if (simulate) {
        simulate.hidden = false;
        simulate.disabled = false;
        simulate.textContent =
          phase === 0
            ? "Simulasikan Pengepul Sampai di Lokasi"
            : phase === 1
              ? "Menimbang barang…"
              : phase === 2
                ? "Simulasikan Pengepul Tiba di Pabrik"
                : "Memproses…";
      }
      drawTrackRoute();
      if (trackMap) {
        fitTrack();
        if (phase === 1 || phase >= 3) {
          if (trackTruck && trackGeom) {
            trackTruck.setLatLng(latLngOf(trackGeom[trackGeom.length - 1]));
          }
        } else {
          startTrackTruck();
        }
      }
    }

    renderPhaseChecklist();

    if (phase === 1) startTrackWeighing();
    if (phase === 3) startTrackProcessing();
    if (phase === 4) finishTrackSimulation();
  }

  function advanceTrackSimulation() {
    if (state.simulated) return;
    if (state.trackPhase === 0) {
      enterTrackPhase(1);
      showToast("Pengepul tiba di lokasi · barang dijemput & ditimbang");
    } else if (state.trackPhase === 1) {
      if (!state.weighDone) return;
      enterTrackPhase(2);
      showToast("Barang ditimbang · pengepul OTW ke pabrik");
    } else if (state.trackPhase === 2) {
      enterTrackPhase(3);
      showToast("Sampah elektronik diterima pabrik · mulai diproses");
    } else if (state.trackPhase === 3) {
      if (!state.processDone) return;
      enterTrackPhase(4);
    }
  }

  /* ------------------------------------------------------------------
     Rumah Tangga: form Jemput Sampah + AI pengepul terdekat
     ------------------------------------------------------------------ */

  function renderHouseholdSamples() {
    const wrap = document.getElementById("household-samples");
    if (!wrap) return;
    wrap.replaceChildren();
    const files = photosForTypes([...householdState.chips]);
    if (files.length === 0) {
      const hint = document.createElement("p");
      hint.className = "hh-samples-empty";
      hint.textContent = householdState.chips.size
        ? "Belum ada foto contoh untuk jenis ini — tambahkan foto sendiri."
        : "Pilih jenis sampah untuk melihat foto contohnya.";
      wrap.append(hint);
      return;
    }
    files.forEach((file) => {
      const figure = document.createElement("figure");
      figure.className = "hh-sample";
      const img = document.createElement("img");
      img.src = `assets/${file}`;
      img.alt = photoLabel(file);
      const caption = document.createElement("figcaption");
      caption.textContent = photoLabel(file);
      figure.append(img, caption);
      wrap.append(figure);
    });
  }

  function renderHouseholdUploads() {
    const wrap = document.getElementById("household-uploads");
    if (!wrap) return;
    wrap.hidden = householdState.uploads.length === 0;
    wrap.replaceChildren();
    householdState.uploads.forEach((upload, index) => {
      const figure = document.createElement("figure");
      figure.className = "hh-sample hh-upload";
      const img = document.createElement("img");
      img.src = upload.dataUrl;
      img.alt = upload.name || `Foto unggahan ${index + 1}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "hh-upload-remove";
      remove.dataset.removeUpload = String(index);
      remove.setAttribute("aria-label", `Hapus foto ${upload.name || index + 1}`);
      remove.textContent = "×";
      figure.append(img, remove);
      wrap.append(figure);
    });
  }

  function renderHouseholdQuick() {
    const quick = document.getElementById("household-quick");
    if (!quick) return;
    quick.replaceChildren();
    stopsData.forEach((stop) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hh-quick-chip";
      btn.dataset.hhAddress = stop.id;
      btn.textContent = STOP_LABELS[stop.id] || stop.short;
      const active = householdState.pickup.id === stop.id;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
      quick.append(btn);
    });
  }

  function renderHousehold() {
    const nameEl = document.getElementById("household-name");
    if (nameEl) nameEl.textContent = authState.name || "Rumah Tangga";

    const qtyValue = document.getElementById("qty-value");
    if (qtyValue) qtyValue.textContent = String(householdState.qty);
    const confirmBtn = document.getElementById("household-confirm");
    if (confirmBtn) {
      confirmBtn.textContent = `Cari Pengepul Terdekat (AI) · ${householdState.qty} item`;
    }

    document.querySelectorAll("[data-hh-chip]").forEach((btn) => {
      const active = householdState.chips.has(btn.dataset.hhChip);
      btn.classList.toggle("is-on", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    document
      .querySelectorAll("#household-schedule [data-schedule]")
      .forEach((btn) => {
        const active = btn.dataset.schedule === householdState.schedule;
        btn.classList.toggle("is-active", active);
        btn.setAttribute("aria-pressed", String(active));
      });

    renderHouseholdSamples();
    renderHouseholdUploads();
    renderHouseholdQuick();

    const address = document.getElementById("household-address");
    if (address) address.textContent = householdState.pickup.label;

    drawHouseholdPreview();
  }

  async function confirmHouseholdPickup() {
    if (householdState.busy || householdState.matchTimer) return;
    if (householdState.chips.size === 0) {
      showToast("Pilih minimal 1 jenis sampah elektronik");
      return;
    }
    if (householdState.qty < 1) {
      showToast("Jumlah sampah minimal 1 item");
      return;
    }

    const token = ++householdState.requestToken;
    householdState.busy = true;
    const confirmBtn = document.getElementById("household-confirm");
    if (confirmBtn) confirmBtn.disabled = true;

    const startedAt = Date.now();
    prepareScanScreen();

    const pickup = householdState.pickup;
    const origin = {
      id: "depot",
      label: depot.short || depot.name,
      coord: depot.coord,
    };
    const route = await computeFastestRoute(origin, pickup);
    if (token !== householdState.requestToken || state.role !== "household") {
      return;
    }

    // Minimal tampil "scanning" ~2 detik agar terasa seperti mencari pengepul.
    const minScanMs = 2000;
    const waitMs = Math.max(0, minScanMs - (Date.now() - startedAt));
    if (waitMs > 0) {
      await new Promise((resolve) => window.setTimeout(resolve, waitMs));
    }
    if (token !== householdState.requestToken || state.role !== "household") {
      return;
    }

    const eta = Math.max(1, Math.round(route.durationMin));
    const summary = `${householdState.qty} item · ${[...householdState.chips].join(", ")} · ${pickup.label}`;
    state.trackOverride = {
      geometry: route.geometry,
      coord: pickup.coord.slice(),
      eta,
      label: pickup.label,
      summary,
      route,
      reward: estimatePickupReward(householdState.qty, householdState.chips),
    };

    const screen = document.getElementById("scan-screen");
    const title = document.getElementById("scan-title");
    const subtitle = document.getElementById("scan-subtitle");
    const cancel = document.getElementById("scan-cancel");
    if (screen) screen.classList.add("is-found");
    if (title) title.textContent = "Pengepul terdekat ditemukan!";
    if (subtitle) {
      subtitle.textContent = `${profile.name} · ${profile.vehicle || "Truk Box"} · ★ 4.8 · OTW ke lokasimu`;
    }
    if (cancel) cancel.hidden = true;

    householdState.matchTimer = window.setTimeout(() => {
      householdState.matchTimer = null;
      householdState.busy = false;
      if (confirmBtn) confirmBtn.disabled = false;
      if (state.role !== "household") {
        closeScanScreen();
        return;
      }
      closeScanScreen();
      showView("track");
      showToast(
        `Pengepul terdekat ditemukan · ${profile.name} OTW · ${route.distanceKm.toFixed(1)} km · ${eta} mnt${route.fallback ? " (estimasi offline)" : ""}`
      );
    }, 750);
  }

  /* ------------------------------------------------------------------
     Login & pilih mode (Rumah Tangga / Pengepul / PT)
     ------------------------------------------------------------------ */

  function displayNameFromLogin(raw) {
    const value = (raw || "").trim();
    if (!value || /^[0-9+\s()-]+$/.test(value)) return "Rumah Tangga";
    const prefix = value.includes("@") ? value.split("@")[0] : value;
    const cleaned = prefix.replace(/[._-]+/g, " ").replace(/\s+/g, " ").trim();
    if (!cleaned || /^[0-9\s]+$/.test(cleaned)) return "Rumah Tangga";
    return cleaned
      .split(" ")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  }

  function showAuthStep(step) {
    const form = document.getElementById("login-form");
    const picker = document.getElementById("role-picker");
    if (!form || !picker) return;
    form.hidden = step !== "login";
    picker.hidden = step !== "role";

    if (step === "role") {
      setText(
        "role-greeting",
        "Pilih salah satu dari 3 mode, lalu masuk dengan akun mode tersebut."
      );
    }

    if (step === "login") {
      const role = authState.selectedRole || "household";
      const meta = ROLE_META[role] || ROLE_META.household;
      setText("login-eyebrow", meta.eyebrow);
      setText("login-title", meta.title);
      setText("login-sub", meta.sub);
      setText("login-id-label", meta.idLabel);
      const idInput = document.getElementById("login-id");
      const passInput = document.getElementById("login-pass");
      const errorEl = document.getElementById("login-error");
      const submit = document.getElementById("login-submit");
      if (idInput) {
        idInput.value = meta.demoId;
        idInput.placeholder = meta.placeholder;
      }
      if (passInput) passInput.value = "123456";
      if (errorEl) {
        errorEl.hidden = true;
        errorEl.textContent = "";
      }
      if (submit) submit.textContent = `Masuk sebagai ${meta.label}`;
    }
  }

  function submitLogin(event) {
    event.preventDefault();
    const idInput = document.getElementById("login-id");
    const passInput = document.getElementById("login-pass");
    const errorEl = document.getElementById("login-error");
    const id = (idInput?.value || "").trim();
    const pass = (passInput?.value || "").trim();
    const fail = (text) => {
      if (errorEl) {
        errorEl.textContent = text;
        errorEl.hidden = false;
      }
    };
    if (id.length < 3) {
      fail("Email / No. HP minimal 3 karakter.");
      idInput?.focus();
      return;
    }
    if (pass.length < 3) {
      fail("Kata sandi minimal 3 karakter.");
      passInput?.focus();
      return;
    }
    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = "";
    }
    const role = authState.selectedRole;
    if (!role) {
      showAuthStep("role");
      return;
    }
    authState.loggedIn = true;
    authState.user = id;
    authState.name = displayNameFromLogin(id);
    enterRole(role);
  }

  function enterRole(role) {
    if (!["household", "collector", "company"].includes(role)) return;
    state.role = role;
    body.dataset.role = role;
    useSecurityForRole(role);
    if (role === "collector") {
      state.trackOverride = null;
      syncProfileUI();
      if (security.locked) {
        showView("home");
        openLockScreen("Akun terkunci · verifikasi nomor & PIN untuk masuk");
      } else {
        showView("home");
      }
      showToast("Mode Pengepul");
    } else if (role === "household") {
      state.trackOverride = null;
      householdState.busy = false;
      householdState.requestToken += 1;
      closeScanScreen();
      if (authState.user) {
        if (authState.user.includes("@")) householdProfile.email = authState.user;
        if (!householdProfile.edited && authState.name) {
          householdProfile.name = authState.name;
        }
        saveHouseholdProfile();
      }
      syncProfileUI();
      renderRewards();
      showView("household");
      if (security.locked) {
        openLockScreen("Akun terkunci · verifikasi nomor & PIN untuk masuk");
      } else {
        showToast(`Mode Rumah Tangga · Halo, ${householdProfile.name}`);
      }
    } else {
      showView("pt");
      showToast("Mode PT Pengelola Sampah Elektronik");
    }
  }

  function logoutToAuth(announce) {
    if (householdState.matchTimer) {
      window.clearTimeout(householdState.matchTimer);
      householdState.matchTimer = null;
    }
    householdState.busy = false;
    householdState.requestToken += 1;
    closeScanScreen();
    const confirmBtn = document.getElementById("household-confirm");
    if (confirmBtn) confirmBtn.disabled = false;
    state.role = null;
    state.trackOverride = null;
    authState.selectedRole = null;
    authState.loggedIn = false;
    body.dataset.role = "";
    useSecurityForRole(null);
    if (profileEls.lockScreen) profileEls.lockScreen.hidden = true;
    setAppInert(false);
    showAuthStep("role");
    showView("auth");
    showToast(announce || "Berhasil keluar · pilih mode");
  }

  /* ------------------------------------------------------------------
     Riwayat Batch (pencarian) & Profil
     ------------------------------------------------------------------ */

  const batchSearch = document.getElementById("batch-search");
  const batchCards = [...document.querySelectorAll("#batch-list .batch-card")];
  const batchEmpty = document.getElementById("batch-empty");

  function filterBatches() {
    if (!batchSearch) return;
    const terms = batchSearch.value
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    let visible = 0;

    batchCards.forEach((card) => {
      const haystack = card.dataset.search || "";
      const match = terms.every((term) => haystack.includes(term));
      card.hidden = !match;
      if (match) visible += 1;
    });

    if (batchEmpty) batchEmpty.hidden = visible > 0;
  }

  function resetBatchSearch() {
    if (batchSearch) batchSearch.value = "";
    filterBatches();
  }

  const onlineToggles = [
    document.getElementById("online-toggle"),
    document.getElementById("profile-online-toggle"),
  ].filter(Boolean);
  const onlineLabels = [
    document.getElementById("online-label"),
    document.getElementById("profile-online-label"),
  ].filter(Boolean);
  const profileOnlineHint = document.getElementById("profile-online-hint");

  function syncOnlineUI(online, announce = false) {
    onlineToggles.forEach((toggle) => {
      toggle.classList.toggle("is-on", online);
      toggle.setAttribute("aria-pressed", String(online));
    });
    onlineLabels.forEach((label) => {
      label.textContent = online ? "Online" : "Offline";
      label.style.color = online ? "var(--green)" : "var(--muted)";
    });
    if (profileOnlineHint) {
      profileOnlineHint.textContent = online
        ? "Siap menerima order di sekitarmu"
        : "Sedang istirahat · tidak menerima order";
    }
    if (announce) {
      showToast(online ? "Status: Online" : "Status: Offline");
    }
  }

  /* ------------------------------------------------------------------
     Profil pengepul (tersimpan di localStorage) & Keamanan Akun
     ------------------------------------------------------------------ */

  const STORAGE_KEYS = {
    profile: "urbanlogix.profile.v1",
    security: "urbanlogix.security.v1",
    householdSecurity: "urbanlogix.household-security.v1",
    householdProfile: "urbanlogix.household-profile.v1",
    rewards: "urbanlogix.rewards.v1",
  };
  const DEFAULT_PROFILE = {
    name: "Pak Joko",
    phone: "+62 812-3456-7890",
    address: "Pondok Aren, Bintaro, Ciputat",
    vehicle: "Truk Box · B 4821 KJT",
  };
  const DEFAULT_HOUSEHOLD_PROFILE = {
    name: "Ibu Sari",
    phone: "+62 812-0000-1234",
    address: "Jl. Melati No. 10, Pondok Aren",
    email: "ibu.sari@email.com",
    edited: false,
  };
  const DEFAULT_SECURITY = {
    pin: "123456",
    phoneVerified: true,
    locked: false,
  };
  const DEFAULT_REWARDS = {
    points: 0,
    lifetime: 0,
    pickups: 0,
    history: [],
    vouchers: [],
  };

  function readStore(key) {
    try {
      return JSON.parse(window.localStorage.getItem(key) || "null");
    } catch (error) {
      return null;
    }
  }

  function writeStore(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      // localStorage bisa diblokir di sebagian browser file://; state tetap hidup di memori.
    }
  }

  function sanitizeProfile(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const pick = (key) =>
      typeof source[key] === "string" && source[key].trim()
        ? source[key].trim()
        : DEFAULT_PROFILE[key];
    return {
      name: pick("name"),
      phone: pick("phone"),
      address: pick("address"),
      vehicle: pick("vehicle"),
    };
  }

  function sanitizeSecurity(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      pin:
        typeof source.pin === "string" && /^\d{6}$/.test(source.pin)
          ? source.pin
          : DEFAULT_SECURITY.pin,
      phoneVerified: source.phoneVerified !== false,
      locked: source.locked === true,
    };
  }

  function sanitizeHouseholdProfile(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const pick = (key) =>
      typeof source[key] === "string" && source[key].trim()
        ? source[key].trim()
        : DEFAULT_HOUSEHOLD_PROFILE[key];
    return {
      name: pick("name"),
      phone: pick("phone"),
      address: pick("address"),
      email: pick("email"),
      edited: source.edited === true,
    };
  }

  function sanitizeRewards(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const number = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0);
    return {
      points: number(source.points),
      lifetime: number(source.lifetime),
      pickups: number(source.pickups),
      history: Array.isArray(source.history) ? source.history.slice(0, 50) : [],
      vouchers: Array.isArray(source.vouchers) ? source.vouchers.slice(0, 30) : [],
    };
  }

  const profile = sanitizeProfile(readStore(STORAGE_KEYS.profile));
  const collectorSecurity = sanitizeSecurity(readStore(STORAGE_KEYS.security));
  const householdSecurity = sanitizeSecurity(
    readStore(STORAGE_KEYS.householdSecurity)
  );
  let security = collectorSecurity;
  const householdProfile = sanitizeHouseholdProfile(
    readStore(STORAGE_KEYS.householdProfile)
  );
  const rewards = sanitizeRewards(readStore(STORAGE_KEYS.rewards));

  function useSecurityForRole(role) {
    security = role === "household" ? householdSecurity : collectorSecurity;
  }

  function saveProfile() {
    writeStore(STORAGE_KEYS.profile, profile);
  }

  function saveHouseholdProfile() {
    writeStore(STORAGE_KEYS.householdProfile, householdProfile);
  }

  function saveRewards() {
    writeStore(STORAGE_KEYS.rewards, rewards);
  }

  function activeProfile() {
    return state.role === "household" ? householdProfile : profile;
  }

  function saveSecurity() {
    writeStore(
      state.role === "household"
        ? STORAGE_KEYS.householdSecurity
        : STORAGE_KEYS.security,
      security
    );
  }

  function initialsFor(name) {
    const words = String(name || "")
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!words.length) return "UL";
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  function vehicleLabel(vehicle) {
    const first = String(vehicle || "")
      .split("·")[0]
      .trim();
    return first || String(vehicle || "").trim() || "Kendaraan";
  }

  function randomOtp() {
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  const profileEls = {
    homeName: document.getElementById("home-name"),
    trackAvatar: document.getElementById("track-driver-avatar"),
    trackName: document.getElementById("track-driver-name"),
    trackVehicle: document.getElementById("track-driver-vehicle"),
    callBtn: document.getElementById("call-btn"),
    avatar: document.getElementById("profile-avatar"),
    name: document.getElementById("profile-name"),
    role: document.getElementById("profile-role"),
    phone: document.getElementById("profile-phone"),
    address: document.getElementById("profile-address"),
    vehicle: document.getElementById("profile-vehicle"),
    securityMenuSub: document.getElementById("security-menu-sub"),
    lockScreen: document.getElementById("lock-screen"),
    lockName: document.getElementById("lock-name"),
    lockPhone: document.getElementById("lock-phone"),
    lockDemoHint: document.getElementById("lock-demo-hint"),
    lockSendOtp: document.getElementById("lock-send-otp"),
    lockOtpField: document.getElementById("lock-otp-field"),
    lockOtpInput: document.getElementById("lock-otp"),
    lockOtpHint: document.getElementById("lock-otp-hint"),
    lockPin: document.getElementById("lock-pin"),
    lockError: document.getElementById("lock-error"),
    lockForm: document.getElementById("lock-form"),
    securityPhone: document.getElementById("security-phone"),
    securityPhoneBadge: document.getElementById("security-phone-badge"),
    securityPhoneDesc: document.getElementById("security-phone-desc"),
    securitySendOtp: document.getElementById("security-send-otp"),
    securityOtpBox: document.getElementById("security-otp-box"),
    securityOtpHint: document.getElementById("security-otp-hint"),
    securityOtpInput: document.getElementById("security-otp"),
    securityOtpError: document.getElementById("security-otp-error"),
    securityVerifyOtp: document.getElementById("security-verify-otp"),
    pinForm: document.getElementById("pin-form"),
    pinNew: document.getElementById("pin-new"),
    pinConfirm: document.getElementById("pin-confirm"),
    pinError: document.getElementById("pin-error"),
    pinStatus: document.getElementById("pin-status"),
    editForm: document.getElementById("edit-profile-form"),
    editName: document.getElementById("edit-name"),
    editPhone: document.getElementById("edit-phone"),
    editAddress: document.getElementById("edit-address"),
    editVehicle: document.getElementById("edit-vehicle"),
    editAvatar: document.getElementById("edit-avatar"),
    editPreviewName: document.getElementById("edit-preview-name"),
    editPreviewRole: document.getElementById("edit-preview-role"),
    editError: document.getElementById("edit-error"),
  };

  function updateBatchSearchIndex() {
    const driver = profile.name.toLowerCase();
    batchCards.forEach((card) => {
      if (!card.dataset.searchBase) {
        card.dataset.searchBase = card.dataset.search || "";
      }
      card.dataset.search = `${card.dataset.searchBase} ${driver}`.trim();
    });
  }

  function syncProfileUI() {
    const active = activeProfile();
    const isHousehold = state.role === "household";
    const initials = initialsFor(active.name);
    if (profileEls.homeName) profileEls.homeName.textContent = profile.name;
    const householdNameEl = document.getElementById("household-name");
    if (householdNameEl) householdNameEl.textContent = householdProfile.name;
    if (profileEls.avatar) profileEls.avatar.textContent = initials;
    if (profileEls.name) profileEls.name.textContent = active.name;
    if (profileEls.role) {
      profileEls.role.textContent = isHousehold
        ? `Rumah Tangga · ${active.email}`
        : `Pengepul Mitra · ${vehicleLabel(profile.vehicle)}`;
    }
    if (profileEls.phone) profileEls.phone.textContent = active.phone;
    if (profileEls.address) profileEls.address.textContent = active.address;
    if (profileEls.vehicle) profileEls.vehicle.textContent = profile.vehicle;

    const tier = tierForLifetime(rewards.lifetime);
    setText("profile-panel-title", isHousehold ? "DATA RUMAH TANGGA" : "DATA PENGEPUL");
    setText("profile-id-label", isHousehold ? "ID Pelanggan" : "ID Mitra");
    setText("profile-member-id", isHousehold ? "ULG-RT-0142" : "ULG-PJ-0142");
    setText("profile-stat-1-val", isHousehold ? String(rewards.pickups) : "128");
    setText(
      "profile-stat-1-label",
      isHousehold ? "Setoran selesai" : "Pickup selesai"
    );
    setText(
      "profile-stat-2-val",
      isHousehold ? `${rewards.points} poin` : "340 kg"
    );
    setText(
      "profile-stat-2-label",
      isHousehold ? "Poin insentif" : "Bulan ini"
    );
    setText("profile-stat-3-val", isHousehold ? tier.label : "★ 4.8");
    setText("profile-stat-3-label", isHousehold ? "Tier poin" : "Rating");
    setText(
      "profile-edit-sub",
      isHousehold
        ? "Nama, telepon, dan alamat"
        : "Nama, telepon, alamat, dan kendaraan"
    );
    setText(
      "profile-notif-sub",
      isHousehold
        ? "Pengingat jadwal jemput & promo"
        : "Pengingat order & pembayaran"
    );

    const verifiedEl = document.getElementById("profile-verified");
    const verifiedText = document.getElementById("profile-verified-text");
    if (verifiedEl && verifiedText) {
      const verified = !isHousehold || security.phoneVerified;
      verifiedText.textContent = verified
        ? "Terverifikasi"
        : "Nomor belum terverifikasi";
      verifiedEl.classList.toggle("is-pending", !verified);
    }

    if (profileEls.trackAvatar) profileEls.trackAvatar.textContent = initialsFor(profile.name);
    if (profileEls.trackName) profileEls.trackName.textContent = profile.name;
    if (profileEls.trackVehicle) {
      profileEls.trackVehicle.textContent = profile.vehicle;
      profileEls.trackVehicle.title = profile.vehicle;
    }
    if (profileEls.callBtn) {
      profileEls.callBtn.setAttribute("aria-label", `Hubungi ${profile.name}`);
    }

    if (profileEls.lockName) profileEls.lockName.textContent = active.name;
    if (profileEls.lockPhone) profileEls.lockPhone.textContent = active.phone;
    if (profileEls.lockDemoHint) {
      profileEls.lockDemoHint.textContent = `PIN demo: ${security.pin}`;
    }

    if (profileEls.securityPhone) {
      profileEls.securityPhone.textContent = active.phone;
    }
    if (profileEls.securityPhoneBadge) {
      profileEls.securityPhoneBadge.textContent = security.phoneVerified
        ? "Terverifikasi"
        : "Belum terverifikasi";
      profileEls.securityPhoneBadge.classList.toggle(
        "pending",
        !security.phoneVerified
      );
    }
    if (profileEls.securityPhoneDesc) {
      profileEls.securityPhoneDesc.textContent = security.phoneVerified
        ? "Nomor ini terdaftar dan siap menerima kode OTP placeholder saat masuk akun."
        : "Nomor baru belum terverifikasi. Kirim kode OTP placeholder untuk memverifikasi nomor ini.";
    }
    if (profileEls.securitySendOtp) {
      profileEls.securitySendOtp.textContent = security.phoneVerified
        ? "Kirim Ulang Kode Verifikasi"
        : "Verifikasi Nomor";
    }
    if (profileEls.pinStatus) {
      profileEls.pinStatus.textContent = `PIN placeholder aktif: ${security.pin}`;
    }
    if (profileEls.securityMenuSub) {
      profileEls.securityMenuSub.textContent = security.phoneVerified
        ? "PIN & verifikasi nomor aktif"
        : "Verifikasi nomor & atur PIN";
    }

    syncHouseholdPoints();
    updateBatchSearchIndex();
  }

  /* ---------- Edit Profil ---------- */

  function clearEditErrors() {
    const form = profileEls.editForm;
    if (!form) return;
    form
      .querySelectorAll(".field.is-invalid")
      .forEach((field) => field.classList.remove("is-invalid"));
    form
      .querySelectorAll("[aria-invalid]")
      .forEach((input) => input.removeAttribute("aria-invalid"));
    if (profileEls.editError) {
      profileEls.editError.hidden = true;
      profileEls.editError.textContent = "";
    }
  }

  function syncEditPreview() {
    if (!profileEls.editPreviewName) return;
    const active = activeProfile();
    const isHousehold = state.role === "household";
    const name = profileEls.editName.value.trim() || active.name;
    const vehicle = profileEls.editVehicle?.value.trim() || profile.vehicle;
    profileEls.editPreviewName.textContent = name;
    if (profileEls.editAvatar) {
      profileEls.editAvatar.textContent = initialsFor(name);
    }
    if (profileEls.editPreviewRole) {
      profileEls.editPreviewRole.textContent = isHousehold
        ? `Rumah Tangga · ${active.email}`
        : `Pengepul Mitra · ${vehicleLabel(vehicle)}`;
    }
  }

  function fillEditForm() {
    if (!profileEls.editForm) return;
    const active = activeProfile();
    profileEls.editName.value = active.name;
    profileEls.editPhone.value = active.phone;
    profileEls.editAddress.value = active.address;
    profileEls.editVehicle.value = profile.vehicle;
    clearEditErrors();
    syncEditPreview();
  }

  function handleEditSubmit(event) {
    event.preventDefault();
    if (!profileEls.editForm) return;
    clearEditErrors();

    const active = activeProfile();
    const isHousehold = state.role === "household";
    const nameValue = profileEls.editName.value.replace(/\s+/g, " ").trim();
    const phoneValue = profileEls.editPhone.value.replace(/\s+/g, " ").trim();
    const addressValue = profileEls.editAddress.value
      .replace(/\s+/g, " ")
      .trim();
    const vehicleValue = (profileEls.editVehicle?.value || "")
      .replace(/\s+/g, " ")
      .trim();
    const phoneDigits = phoneValue.replace(/\D/g, "");

    let firstInvalid = null;
    let firstMessage = "";
    const fail = (input, text) => {
      input.closest(".field")?.classList.add("is-invalid");
      input.setAttribute("aria-invalid", "true");
      if (!firstInvalid) {
        firstInvalid = input;
        firstMessage = text;
      }
    };

    if (nameValue.length < 2 || !/[A-Za-z]/.test(nameValue)) {
      fail(
        profileEls.editName,
        "Nama profil wajib diisi (minimal 2 karakter dan mengandung huruf)."
      );
    }
    if (!phoneValue) {
      fail(profileEls.editPhone, "Nomor telepon wajib diisi.");
    } else if (
      !/^[+0-9()\s-]+$/.test(phoneValue) ||
      phoneDigits.length < 8 ||
      phoneDigits.length > 15
    ) {
      fail(
        profileEls.editPhone,
        "Nomor telepon tidak valid. Gunakan 8–15 angka (boleh diawali +62)."
      );
    }
    if (addressValue.length < 3) {
      fail(profileEls.editAddress, "Alamat wajib diisi (minimal 3 karakter).");
    }
    if (!isHousehold && vehicleValue.length < 2) {
      fail(profileEls.editVehicle, "Kendaraan wajib diisi (minimal 2 karakter).");
    }

    if (firstInvalid) {
      profileEls.editError.textContent = firstMessage;
      profileEls.editError.hidden = false;
      firstInvalid.focus();
      return;
    }

    const previousPhoneDigits = active.phone.replace(/\D/g, "");
    active.name = nameValue;
    active.phone = phoneValue;
    active.address = addressValue;
    if (isHousehold) {
      householdProfile.edited = true;
      saveHouseholdProfile();
    } else {
      profile.vehicle = vehicleValue;
      saveProfile();
    }

    let phoneChangedToUnverified = false;
    if (previousPhoneDigits !== phoneDigits && security.phoneVerified) {
      security.phoneVerified = false;
      saveSecurity();
      phoneChangedToUnverified = true;
    }
    syncProfileUI();
    resetSecurityOtpForm();
    showView("profile");
    showToast(
      phoneChangedToUnverified
        ? "Profil diperbarui · verifikasi nomor baru di Keamanan Akun"
        : isHousehold
          ? "Profil rumah tangga berhasil diperbarui"
          : "Profil berhasil diperbarui"
    );
  }

  /* ---------- Keamanan Akun: verifikasi nomor & PIN ---------- */

  let securityOtp = null;

  function resetSecurityOtpForm() {
    securityOtp = null;
    if (profileEls.securityOtpBox) profileEls.securityOtpBox.hidden = true;
    if (profileEls.securityOtpInput) {
      profileEls.securityOtpInput.value = "";
      profileEls.securityOtpInput
        .closest(".field")
        ?.classList.remove("is-invalid");
    }
    if (profileEls.securityOtpHint) profileEls.securityOtpHint.textContent = "";
    if (profileEls.securityOtpError) {
      profileEls.securityOtpError.hidden = true;
      profileEls.securityOtpError.textContent = "";
    }
  }

  function sendSecurityOtp() {
    securityOtp = randomOtp();
    profileEls.securityOtpHint.textContent = `Kode OTP demo: ${securityOtp}`;
    profileEls.securityOtpBox.hidden = false;
    profileEls.securityOtpInput.value = "";
    profileEls.securityOtpInput
      .closest(".field")
      ?.classList.remove("is-invalid");
    profileEls.securityOtpError.hidden = true;
    profileEls.securityOtpInput.focus();
    showToast(`Kode OTP demo dikirim ke ${activeProfile().phone}`);
  }

  function verifySecurityOtp() {
    const value = profileEls.securityOtpInput.value.trim();
    const fail = (text) => {
      profileEls.securityOtpError.textContent = text;
      profileEls.securityOtpError.hidden = false;
      profileEls.securityOtpInput
        .closest(".field")
        ?.classList.add("is-invalid");
      profileEls.securityOtpInput.focus();
    };
    if (!securityOtp) {
      fail("Klik Kirim Kode Verifikasi dulu untuk mendapat kode OTP demo.");
      return;
    }
    if (!/^\d{6}$/.test(value)) {
      fail("Masukkan kode OTP 6 angka.");
      return;
    }
    if (value !== securityOtp) {
      fail("Kode OTP salah. Periksa kode demo di atas.");
      return;
    }
    security.phoneVerified = true;
    saveSecurity();
    resetSecurityOtpForm();
    syncProfileUI();
    showToast("Nomor berhasil diverifikasi");
  }

  function resetPinForm() {
    if (!profileEls.pinForm) return;
    profileEls.pinNew.value = "";
    profileEls.pinConfirm.value = "";
    profileEls.pinError.hidden = true;
    profileEls.pinError.textContent = "";
    [profileEls.pinNew, profileEls.pinConfirm].forEach((input) => {
      input.closest(".field")?.classList.remove("is-invalid");
      input.removeAttribute("aria-invalid");
    });
  }

  function handlePinSubmit(event) {
    event.preventDefault();
    if (!profileEls.pinForm) return;
    const nextPin = profileEls.pinNew.value.trim();
    const confirmPin = profileEls.pinConfirm.value.trim();
    [profileEls.pinNew, profileEls.pinConfirm].forEach((input) => {
      input.closest(".field")?.classList.remove("is-invalid");
      input.removeAttribute("aria-invalid");
    });

    const fail = (input, text) => {
      profileEls.pinError.textContent = text;
      profileEls.pinError.hidden = false;
      input.closest(".field")?.classList.add("is-invalid");
      input.setAttribute("aria-invalid", "true");
      input.focus();
    };

    if (!/^\d{6}$/.test(nextPin)) {
      fail(profileEls.pinNew, "PIN baru harus 6 angka.");
      return;
    }
    if (nextPin !== confirmPin) {
      fail(profileEls.pinConfirm, "Ulangi PIN tidak sama dengan PIN baru.");
      return;
    }

    profileEls.pinError.hidden = true;
    profileEls.pinError.textContent = "";
    [profileEls.pinNew, profileEls.pinConfirm].forEach((input) => {
      input.value = "";
      input.closest(".field")?.classList.remove("is-invalid");
    });
    security.pin = nextPin;
    saveSecurity();
    syncProfileUI();
    showToast("PIN berhasil diperbarui");
  }

  /* ---------- Layar kunci masuk (verifikasi nomor + PIN) ---------- */

  let lockOtp = null;

  function isLocked() {
    return !!profileEls.lockScreen && !profileEls.lockScreen.hidden;
  }

  function setAppInert(locked) {
    viewEls.forEach((element, key) => {
      element.inert = locked ? true : key !== state.view;
    });
    const nav = document.querySelector(".bottom-nav");
    if (nav) nav.inert = locked;
  }

  function resetLockForm() {
    lockOtp = null;
    if (profileEls.lockOtpField) profileEls.lockOtpField.hidden = true;
    if (profileEls.lockOtpInput) {
      profileEls.lockOtpInput.value = "";
      profileEls.lockOtpInput
        .closest(".field")
        ?.classList.remove("is-invalid");
    }
    if (profileEls.lockPin) {
      profileEls.lockPin.value = "";
      profileEls.lockPin.closest(".field")?.classList.remove("is-invalid");
    }
    if (profileEls.lockOtpHint) profileEls.lockOtpHint.textContent = "";
    if (profileEls.lockSendOtp) {
      profileEls.lockSendOtp.textContent = "Kirim Kode OTP";
    }
    if (profileEls.lockError) {
      profileEls.lockError.hidden = true;
      profileEls.lockError.textContent = "";
    }
  }

  function openLockScreen(announce) {
    if (!profileEls.lockScreen) return;
    security.locked = true;
    saveSecurity();
    resetLockForm();
    syncProfileUI();
    profileEls.lockScreen.hidden = false;
    setAppInert(true);
    if (announce) showToast(announce);
    profileEls.lockSendOtp?.focus();
  }

  function sendLockOtp() {
    lockOtp = randomOtp();
    profileEls.lockOtpHint.textContent = `Kode OTP demo: ${lockOtp}`;
    profileEls.lockOtpField.hidden = false;
    profileEls.lockOtpInput.value = "";
    profileEls.lockOtpInput
      .closest(".field")
      ?.classList.remove("is-invalid");
    profileEls.lockError.hidden = true;
    profileEls.lockSendOtp.textContent = "Kirim Ulang Kode OTP";
    profileEls.lockOtpInput.focus();
    showToast(`Kode OTP demo dikirim ke ${activeProfile().phone}`);
  }

  function handleLockSubmit(event) {
    event.preventDefault();
    const otp = profileEls.lockOtpInput.value.trim();
    const pin = profileEls.lockPin.value.trim();
    const fail = (input, text) => {
      profileEls.lockError.textContent = text;
      profileEls.lockError.hidden = false;
      input?.closest(".field")?.classList.add("is-invalid");
      input?.focus();
    };

    if (!lockOtp) {
      fail(
        profileEls.lockSendOtp,
        "Klik Kirim Kode OTP dulu, lalu masukkan kode demo yang tampil."
      );
      return;
    }
    if (!/^\d{6}$/.test(otp)) {
      fail(profileEls.lockOtpInput, "Masukkan kode OTP 6 angka.");
      return;
    }
    if (otp !== lockOtp) {
      fail(profileEls.lockOtpInput, "Kode OTP salah. Periksa kode demo di atas.");
      return;
    }
    if (!/^\d{6}$/.test(pin)) {
      fail(profileEls.lockPin, "Masukkan PIN 6 angka.");
      return;
    }
    if (pin !== security.pin) {
      fail(profileEls.lockPin, "PIN salah. Coba lagi.");
      return;
    }

    security.locked = false;
    security.phoneVerified = true;
    saveSecurity();
    resetLockForm();
    profileEls.lockScreen.hidden = true;
    setAppInert(false);
    syncProfileUI();
    showToast(`Berhasil masuk sebagai ${activeProfile().name}`);
  }

  const profileActionMessages = {
    help: "Pusat Bantuan: hubungi CS UrbanLogix (simulasi).",
    about: "UrbanLogix AI Demo · versi HP 1.0",
  };

  /* ------------------------------------------------------------------
     Toast
     ------------------------------------------------------------------ */

  function showToast(message, duration = 2800) {
    if (state.toastTimer) {
      window.clearTimeout(state.toastTimer);
    }
    toastEl.textContent = message;
    toastEl.classList.add("is-visible");
    state.toastTimer = window.setTimeout(() => {
      toastEl.classList.remove("is-visible");
      state.toastTimer = null;
    }, duration);
  }

  /* ------------------------------------------------------------------
     Event listener
     ------------------------------------------------------------------ */

  document.addEventListener("click", (event) => {
    const go = event.target.closest("[data-go]");
    if (go) {
      showView(resolveGoTarget(go.dataset.go));
      return;
    }

    const order = event.target.closest("[data-order]");
    if (order) {
      openOrder(order.dataset.order);
      return;
    }

    const nav = event.target.closest("[data-nav]");
    if (nav) {
      const target = nav.dataset.nav;
      if (target === "logout") {
        logoutToAuth();
        return;
      }
      const view =
        target === "home" && state.role === "household" ? "household" : target;
      if (ALL_VIEWS.includes(view)) {
        showView(view);
      }
      return;
    }

    const roleBtn = event.target.closest(".role-card[data-role]");
    if (roleBtn) {
      authState.selectedRole = roleBtn.dataset.role;
      showAuthStep("login");
      document.getElementById("login-id")?.focus();
      return;
    }

    const profileAction = event.target.closest("[data-profile-action]");
    if (profileAction) {
      const action = profileAction.dataset.profileAction;
      if (action === "edit") {
        showView("edit-profile");
        return;
      }
      if (action === "security") {
        showView("security");
        return;
      }
      if (action === "logout") {
        logoutToAuth(
          "Kamu telah keluar · pilih mode untuk masuk kembali"
        );
        return;
      }
      showToast(profileActionMessages[action] || "Fitur demo.");
      return;
    }

    const modeBtn = event.target.closest("[data-mode]");
    if (modeBtn) {
      setMode(modeBtn.dataset.mode);
      return;
    }

    const hhChip = event.target.closest("[data-hh-chip]");
    if (hhChip) {
      const label = hhChip.dataset.hhChip;
      if (householdState.chips.has(label)) {
        householdState.chips.delete(label);
      } else {
        householdState.chips.add(label);
      }
      renderHousehold();
      return;
    }

    const hhAddress = event.target.closest("[data-hh-address]");
    if (hhAddress) {
      setHouseholdPickup({ id: hhAddress.dataset.hhAddress });
      renderHousehold();
      fitHouseholdMap();
      return;
    }

    const removeUpload = event.target.closest("[data-remove-upload]");
    if (removeUpload) {
      householdState.uploads.splice(Number(removeUpload.dataset.removeUpload), 1);
      renderHouseholdUploads();
      return;
    }

    const rewardCat = event.target.closest("[data-reward-cat]");
    if (rewardCat) {
      rewardsState.filter = rewardCat.dataset.rewardCat;
      renderRewards();
      return;
    }

    const redeemBtn = event.target.closest("[data-redeem]");
    if (redeemBtn) {
      openRedeem(redeemBtn.dataset.redeem);
      return;
    }

    const redeemProvider = event.target.closest("[data-redeem-provider]");
    if (redeemProvider) {
      rewardsState.redeemProvider = redeemProvider.dataset.redeemProvider;
      document.querySelectorAll("[data-redeem-provider]").forEach((btn) => {
        btn.classList.toggle(
          "is-on",
          btn.dataset.redeemProvider === rewardsState.redeemProvider
        );
      });
      return;
    }

    const pickToggle = event.target.closest("[data-pick]");
    if (pickToggle) {
      setExplorerPick(pickToggle.dataset.pick);
      return;
    }

    const scheduleBtn = event.target.closest("[data-schedule]");
    if (scheduleBtn) {
      householdState.schedule = scheduleBtn.dataset.schedule;
      renderHousehold();
      return;
    }

    const homeMapCard = event.target.closest("#home-map-card");
    if (homeMapCard) {
      openAiRoute();
      return;
    }
  });

  document.getElementById("home-map-card")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openAiRoute();
    }
  });

  document.getElementById("open-ai-route")?.addEventListener("click", openAiRoute);

  document.getElementById("login-form")?.addEventListener("submit", submitLogin);
  document.getElementById("login-back")?.addEventListener("click", () => {
    authState.selectedRole = null;
    showAuthStep("role");
  });

  document.getElementById("household-photo-add")?.addEventListener("click", () => {
    document.getElementById("household-photo-input")?.click();
  });

  document
    .getElementById("household-photo-input")
    ?.addEventListener("change", (event) => {
      const input = event.currentTarget;
      const files = [...(input.files || [])].filter((file) =>
        file.type.startsWith("image/")
      );
      const room = Math.max(0, 6 - householdState.uploads.length);
      if (files.length > room) showToast("Maksimal 6 foto · sebagian dilewati");
      files.slice(0, room).forEach((file) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result !== "string") return;
          householdState.uploads.push({
            name: file.name,
            dataUrl: reader.result,
          });
          if (state.view === "household") renderHouseholdUploads();
          showToast(`Foto ditambahkan: ${file.name}`);
        };
        reader.readAsDataURL(file);
      });
      input.value = "";
    });

  document.getElementById("qty-minus")?.addEventListener("click", () => {
    householdState.qty = Math.max(1, householdState.qty - 1);
    renderHousehold();
  });
  document.getElementById("qty-plus")?.addEventListener("click", () => {
    householdState.qty = Math.min(20, householdState.qty + 1);
    renderHousehold();
  });
  document
    .getElementById("household-confirm")
    ?.addEventListener("click", confirmHouseholdPickup);
  document
    .getElementById("scan-cancel")
    ?.addEventListener("click", cancelHouseholdScan);

  document
    .getElementById("explorer-origin")
    ?.addEventListener("change", (event) => {
      const select = event.currentTarget;
      if (select.value === "__custom__") return;
      const def = EXPLORER_POINTS.find((point) => point.id === select.value);
      if (!def) return;
      explorerState.origin = clonePoint(def);
      updateExplorerMarkers();
      explorerState.result = null;
      explorerRouteLayer?.clearLayers();
      const resultEl = document.getElementById("explorer-result");
      if (resultEl) resultEl.hidden = true;
    });

  document
    .getElementById("explorer-dest")
    ?.addEventListener("change", (event) => {
      const select = event.currentTarget;
      if (select.value === "__custom__") return;
      const def = EXPLORER_POINTS.find((point) => point.id === select.value);
      if (!def) return;
      explorerState.dest = clonePoint(def);
      updateExplorerMarkers();
      explorerState.result = null;
      explorerRouteLayer?.clearLayers();
      const resultEl = document.getElementById("explorer-result");
      if (resultEl) resultEl.hidden = true;
    });

  document
    .getElementById("find-route-btn")
    ?.addEventListener("click", runExplorerSearch);

  document.getElementById("copy-sample")?.addEventListener("click", async () => {
    const sample = document.getElementById("route-sample")?.textContent || "";
    if (!sample) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error("no clipboard");
      await navigator.clipboard.writeText(sample);
      showToast("Sample JSON rute tercepat disalin");
    } catch {
      const area = document.createElement("textarea");
      area.value = sample;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      try {
        document.execCommand("copy");
        showToast("Sample JSON rute tercepat disalin");
      } catch {
        showToast("Gagal menyalin · salin manual dari kotak JSON");
      }
      area.remove();
    }
  });

  onlineToggles.forEach((toggle) => {
    toggle.addEventListener("click", () => {
      const online = !toggle.classList.contains("is-on");
      syncOnlineUI(online, true);
    });
  });

  document.getElementById("see-all").addEventListener("click", () => {
    showToast(`Demo menampilkan ${stopCount} order terdekat.`);
  });

  document.getElementById("open-batches").addEventListener("click", () => {
    showView("batch");
  });

  if (batchSearch) {
    batchSearch.addEventListener("input", filterBatches);
  }

  document.getElementById("notif-toggle").addEventListener("click", (event) => {
    const toggle = event.currentTarget;
    const on = toggle.classList.toggle("is-on");
    toggle.setAttribute("aria-pressed", String(on));
    showToast(on ? "Notifikasi diaktifkan" : "Notifikasi dinonaktifkan");
  });

  if (profileEls.editForm) {
    profileEls.editForm.addEventListener("submit", handleEditSubmit);
    [
      profileEls.editName,
      profileEls.editPhone,
      profileEls.editAddress,
      profileEls.editVehicle,
    ].forEach((input) => {
      input.addEventListener("input", () => {
        input.closest(".field")?.classList.remove("is-invalid");
        input.removeAttribute("aria-invalid");
        profileEls.editError.hidden = true;
        profileEls.editError.textContent = "";
        if (input === profileEls.editName || input === profileEls.editVehicle) {
          syncEditPreview();
        }
      });
    });
  }

  profileEls.securitySendOtp?.addEventListener("click", sendSecurityOtp);
  profileEls.securityVerifyOtp?.addEventListener("click", verifySecurityOtp);
  profileEls.securityOtpInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      verifySecurityOtp();
    }
  });
  profileEls.securityOtpInput?.addEventListener("input", () => {
    profileEls.securityOtpInput
      .closest(".field")
      ?.classList.remove("is-invalid");
    profileEls.securityOtpError.hidden = true;
  });
  profileEls.pinForm?.addEventListener("submit", handlePinSubmit);
  [profileEls.pinNew, profileEls.pinConfirm].forEach((input) => {
    input?.addEventListener("input", () => {
      input.closest(".field")?.classList.remove("is-invalid");
      profileEls.pinError.hidden = true;
    });
  });
  document.getElementById("lock-now")?.addEventListener("click", () => {
    openLockScreen("Akun dikunci · verifikasi nomor & PIN untuk masuk");
  });

  profileEls.lockSendOtp?.addEventListener("click", sendLockOtp);
  profileEls.lockForm?.addEventListener("submit", handleLockSubmit);
  [profileEls.lockOtpInput, profileEls.lockPin].forEach((input) => {
    input?.addEventListener("input", () => {
      input.closest(".field")?.classList.remove("is-invalid");
      profileEls.lockError.hidden = true;
    });
  });

  document.getElementById("merge-btn").addEventListener("click", () => {
    setPlan("merged", state.orderId);
    showView("route");
    const first = state.plan.stops[0];
    const savings = savingsFor(state.plan);
    showToast(
      `AI menggabungkan ${stopCount} order mulai dari Jl. Melati · hemat ${savings.km} km & ${savings.minutes} menit`
    );
  });

  document.getElementById("accept-btn").addEventListener("click", () => {
    setPlan("individual", state.orderId);
    showView("route");
    showToast(`Order diterima · rute individu ke ${state.plan.stops[0].short}`);
  });

  document.getElementById("reject-btn").addEventListener("click", () => {
    showToast("Order ditolak. Coba “Gabung” atau “Terima Order”.");
  });

  document.getElementById("track-btn").addEventListener("click", () => {
    state.trackOverride = null;
    showView("track");
    showToast("Pratinjau tampilan lacak untuk rumah tangga");
  });

  document.getElementById("stop-next").addEventListener("click", handleStopNext);
  document.getElementById("simulate").addEventListener("click", advanceTrackSimulation);

  document.getElementById("call-btn").addEventListener("click", openCallScreen);
  document.getElementById("call-end").addEventListener("click", () => closeCallScreen(true));
  document.getElementById("call-mute").addEventListener("click", () => toggleCallControl("mute"));
  document.getElementById("call-speaker").addEventListener("click", () => toggleCallControl("speaker"));

  document.getElementById("open-rewards")?.addEventListener("click", () => {
    renderRewards();
    showView("rewards");
  });
  document.getElementById("redeem-cancel")?.addEventListener("click", closeRedeemModal);
  document.getElementById("redeem-confirm")?.addEventListener("click", confirmRedeem);
  document.getElementById("redeem-modal")?.addEventListener("click", (event) => {
    if (event.target === event.currentTarget) closeRedeemModal();
  });

  function syncFocusMode() {
    const phoneOnly = body.classList.contains("focus-mode");
    notesToggle.textContent = phoneOnly
      ? "Tampilkan catatan"
      : "Sembunyikan catatan";
    notesToggle.setAttribute("aria-pressed", String(phoneOnly));
  }

  notesToggle.addEventListener("click", () => {
    body.classList.toggle("focus-mode");
    syncFocusMode();
    fitPhone();
  });

  document.addEventListener("keydown", (event) => {
    const tag = event.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

    if (event.key === "h" || event.key === "H") {
      notesToggle.click();
      return;
    }

    if (isLocked()) return;

    if (event.key === "Escape") {
      const callScreen = document.getElementById("call-screen");
      if (callScreen && !callScreen.hidden) {
        closeCallScreen(true);
        return;
      }
      const redeemModal = document.getElementById("redeem-modal");
      if (redeemModal && !redeemModal.hidden) {
        closeRedeemModal();
        return;
      }
    }

    if (event.key === "f" || event.key === "F") {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
      return;
    }

    if (state.role !== "collector") return;

    if (event.key === "ArrowRight") {
      event.preventDefault();
      nextView(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      nextView(-1);
    } else if (/^[1-4]$/.test(event.key)) {
      showView(FLOW_VIEWS[Number(event.key) - 1]);
    }
  });

  /* ------------------------------------------------------------------
     Skala HP mengikuti ruang layar
     ------------------------------------------------------------------ */

  function fitPhone() {
    const box = document.querySelector(".phone-box");
    if (!box) return;

    const wide = window.innerWidth > 1000;
    const phoneOnly = body.classList.contains("focus-mode");
    const availableHeight = window.innerHeight - (wide ? 100 : 88);
    const availableWidth = wide
      ? window.innerWidth - (phoneOnly ? 80 : 502)
      : window.innerWidth - 32;
    const scale = Math.max(
      0.4,
      Math.min(1, availableHeight / 754, availableWidth / 400)
    );

    box.style.setProperty("--scale", scale.toFixed(3));
  }

  window.addEventListener("resize", fitPhone);

  /* ------------------------------------------------------------------
     Init
     ------------------------------------------------------------------ */

  renderDetail();
  initHomeMap();
  initRouteMap();
  initTrackMap();
  initHouseholdMap();
  initScanMap();
  initExplorerMap();
  syncModeButtons();
  showAuthStep("role");
  renderHousehold();
  renderRewards();
  renderStop();
  syncOnlineUI(true);
  syncProfileUI();
  syncFocusMode();
  resetBatchSearch();
  showView("auth");
  fitPhone();
  runExplorerSearch().then(() => {
    if (state.view === "map") refreshExplorerView();
  });
})();
