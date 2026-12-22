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
  const ALL_VIEWS = [
    ...FLOW_VIEWS,
    "request",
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

  const bestMergeSavings = savingsFor(buildPlan("merged", MERGE_START_ID));
  const bestMergeSavingsKm = bestMergeSavings.km;

  /* ------------------------------------------------------------------
     State
     ------------------------------------------------------------------ */

  const state = {
    view: "home",
    stop: 0,
    simulated: false,
    toastTimer: null,
    routeTimer: null,
    orderId: "melati",
    plan: buildPlan("merged", "melati"),
  };

  const requestState = {
    addressId: "melati",
    schedule: "Sekarang",
    chips: new Set(["HP/Laptop", "Kabel & Charger"]),
    photoAdded: false,
    matchTimer: null,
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
    request: {
      lede:
        "Sisi rumah tangga: pesan penjemputan sampah on-demand layaknya Gojek — pilih jenis sampah, alamat jemput, dan jadwal.",
      note:
        "Fitur tambahan demo: setelah Konfirmasi Pickup, rumah tangga langsung masuk ke layar Lacak Pickup dengan pengepul terdekat (Pak Joko) dan ETA dari rute nyata.",
      metrics: [
        ["3", "jenis"],
        ["Sekarang", "jadwal"],
        ["1", "pengepul"],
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

  function getTrackBrief() {
    const first = state.plan.stops[0];
    return {
      lede:
        "Prediksi tiba yang sama ditampilkan ke rumah tangga. Pelanggan melihat posisi pengepul dan estimasi waktu secara live.",
      note:
        `Tampilan sisi rumah tangga untuk ${first.short}. ETA ${first.eta} menit dihitung dari jarak depot ke stop 1 + buffer layanan; di aplikasi nyata nilainya mengikuti posisi dan lalu lintas.`,
      metrics: [
        [String(first.eta), "mnt ETA"],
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

  let requestMap = null;
  let requestLayers = null;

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
      paddingTopLeft: [24, 144],
      paddingBottomRight: [62, 72],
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

  function drawTrackRoute() {
    if (!trackMap || !trackLayers) return;
    if (trackTruckAnim) {
      trackTruckAnim.cancel();
      trackTruckAnim = null;
    }

    trackLayers.clearLayers();
    const primary = state.plan.stops[0];
    trackGeom = primary.legGeometry;
    trackCum = pathCumulative(trackGeom);

    L.polyline(trackGeom, {
      color: "#d4825a",
      weight: 3.5,
      opacity: 0.95,
      dashArray: "7 8",
      lineCap: "round",
    }).addTo(trackLayers);

    L.circleMarker(depot.coord, {
      radius: 5,
      color: "#f0a67e",
      weight: 2,
      fillColor: "#1d1f23",
      fillOpacity: 1,
      interactive: false,
    }).addTo(trackLayers);

    L.marker(primary.coord, {
      icon: makePinIcon("1", "small"),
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
    trackTruckAnim = animateAlong(trackTruck, trackGeom, {
      cum: trackCum,
      from: 0.02,
      to: 0.92,
      duration: 24000,
    });
  }

  /* ---------- Peta Jemput Sampah (Request) ---------- */

  function initRequestMap() {
    if (requestMap || !leafletReady()) return;
    const el = document.getElementById("request-map");
    if (!el) return;

    requestMap = L.map(el, {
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

    addBaseLayer(requestMap, el, "osm");
    requestLayers = L.layerGroup().addTo(requestMap);
    drawRequestOverlays();
  }

  function requestStop() {
    return stopById[requestState.addressId] || stopsData[0];
  }

  function drawRequestOverlays() {
    if (!requestMap || !requestLayers) return;
    requestLayers.clearLayers();
    const stop = requestStop();
    const geom = geometryFor(0, stop.matrixIndex);

    L.polyline(geom, {
      color: "#d4825a",
      weight: 3.5,
      opacity: 0.95,
      dashArray: "7 8",
      lineCap: "round",
    }).addTo(requestLayers);

    L.circleMarker(depot.coord, {
      radius: 4.5,
      color: "#f0a67e",
      weight: 2,
      fillColor: "#1d1f23",
      fillOpacity: 1,
      interactive: false,
    }).addTo(requestLayers);

    L.marker(stop.coord, {
      icon: makePinIcon("1", "small"),
      interactive: false,
      zIndexOffset: 300,
    }).addTo(requestLayers);
  }

  function fitRequest() {
    if (!requestMap) return;
    const stop = requestStop();
    const geom = geometryFor(0, stop.matrixIndex);
    requestMap.fitBounds(
      L.latLngBounds(geom.map((point) => [point[0], point[1]])),
      { padding: [28, 24], animate: false }
    );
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
      (stop.photos || []).forEach((file) => {
        const img = document.createElement("img");
        img.src = `assets/${file}`;
        img.alt = `Foto barang ${stop.short}`;
        img.loading = "lazy";
        photos.append(img);
      });
    }

    if (weight) weight.textContent = stop.weight || "Estimasi berat 3–5 kg";

    if (saveText) {
      saveText.textContent = `Perkiraan hemat ${savings.km} km · ${savings.minutes} menit`;
    }
  }

  /* ------------------------------------------------------------------
     Navigasi layar
     ------------------------------------------------------------------ */

  function showView(name, options = {}) {
    if (!ALL_VIEWS.includes(name)) return;
    if (isLocked()) return;

    if (state.routeTimer) {
      window.clearTimeout(state.routeTimer);
      state.routeTimer = null;
    }

    if (name !== "request" && requestState.matchTimer) {
      window.clearTimeout(requestState.matchTimer);
      requestState.matchTimer = null;
      const overlay = document.getElementById("match-overlay");
      const confirmBtn = document.getElementById("confirm-pickup");
      if (overlay) overlay.hidden = true;
      if (confirmBtn) confirmBtn.disabled = false;
    }

    if (name !== "route" && routeTruckAnim) {
      routeTruckAnim.cancel();
      routeTruckAnim = null;
    }
    if (name !== "track" && trackTruckAnim) {
      trackTruckAnim.cancel();
      trackTruckAnim = null;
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
      const active = item.dataset.nav === name;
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

    if (name === "request") {
      if (requestMap) {
        requestMap.invalidateSize();
        fitRequest();
      }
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
    setTrackStep(2);
    const primary = state.plan.stops[0];
    document.getElementById("eta-caption").textContent = "ESTIMASI TIBA";
    document.getElementById("track-eta").textContent = `${primary.eta} MENIT`;

    const miniMap = document.getElementById("mini-map");
    const successCard = document.getElementById("success-card");
    const simulate = document.getElementById("simulate");

    miniMap.hidden = false;
    successCard.hidden = true;
    simulate.hidden = false;
    simulate.disabled = false;
    simulate.textContent = "Simulasikan Selesai";

    drawTrackRoute();
    if (trackTruck && trackGeom) {
      trackTruck.setLatLng(latLngOf(trackGeom[0]));
    }
  }

  function simulateDone() {
    if (state.simulated) return;
    state.simulated = true;
    if (trackTruckAnim) {
      trackTruckAnim.cancel();
      trackTruckAnim = null;
    }
    setTrackStep(6);
    document.getElementById("eta-caption").textContent = "STATUS";
    document.getElementById("track-eta").textContent = "SELESAI";
    document.getElementById("mini-map").hidden = true;
    document.getElementById("success-card").hidden = false;
    document.getElementById("simulate").hidden = true;
    showToast("Simulasi selesai · 4.2 kg dijemput & ditimbang");
  }

  /* ------------------------------------------------------------------
     Jemput Sampah (Request Pickup ala Gojek)
     ------------------------------------------------------------------ */

  function renderRequest() {
    document.querySelectorAll("[data-req-chip]").forEach((btn) => {
      btn.classList.toggle(
        "is-on",
        requestState.chips.has(btn.dataset.reqChip)
      );
    });

    const photoBtn = document.getElementById("req-photo");
    const empty = document.getElementById("req-photo-empty");
    const filled = document.getElementById("req-photo-filled");
    if (photoBtn) {
      photoBtn.setAttribute("aria-pressed", String(requestState.photoAdded));
      empty.hidden = requestState.photoAdded;
      filled.hidden = !requestState.photoAdded;
    }

    const stop = requestStop();
    const addressText = document.getElementById("req-address-text");
    if (addressText) addressText.textContent = stop.address;

    document.querySelectorAll("[data-schedule]").forEach((btn) => {
      btn.classList.toggle(
        "is-active",
        btn.dataset.schedule === requestState.schedule
      );
    });

    const matchDetail = document.getElementById("match-detail");
    if (matchDetail) {
      matchDetail.textContent = `${requestState.schedule} · ${stop.short}`;
    }

    drawRequestOverlays();
    if (state.view === "request" && requestMap) {
      requestMap.invalidateSize();
      fitRequest();
    }
  }

  function confirmPickup() {
    if (requestState.matchTimer) return;
    const stop = requestStop();
    const overlay = document.getElementById("match-overlay");
    const confirmBtn = document.getElementById("confirm-pickup");
    const detail = document.getElementById("match-detail");
    if (detail) {
      detail.textContent = `${requestState.schedule} · ${stop.short}`;
    }
    overlay.hidden = false;
    confirmBtn.disabled = true;

    requestState.matchTimer = window.setTimeout(() => {
      requestState.matchTimer = null;
      overlay.hidden = true;
      confirmBtn.disabled = false;
      setPlan("individual", stop.id);
      showView("track");
      showToast(`Pengepul ditemukan · ${profile.name} menuju ${stop.short}`);
    }, 1200);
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
  };
  const DEFAULT_PROFILE = {
    name: "Pak Joko",
    phone: "+62 812-3456-7890",
    address: "Pondok Aren, Bintaro, Ciputat",
    vehicle: "Truk Box · B 4821 KJT",
  };
  const DEFAULT_SECURITY = {
    pin: "123456",
    phoneVerified: true,
    locked: false,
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

  const profile = sanitizeProfile(readStore(STORAGE_KEYS.profile));
  const security = sanitizeSecurity(readStore(STORAGE_KEYS.security));

  function saveProfile() {
    writeStore(STORAGE_KEYS.profile, profile);
  }

  function saveSecurity() {
    writeStore(STORAGE_KEYS.security, security);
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
    const initials = initialsFor(profile.name);
    if (profileEls.homeName) profileEls.homeName.textContent = profile.name;
    if (profileEls.avatar) profileEls.avatar.textContent = initials;
    if (profileEls.name) profileEls.name.textContent = profile.name;
    if (profileEls.role) {
      profileEls.role.textContent = `Pengepul Mitra · ${vehicleLabel(
        profile.vehicle
      )}`;
    }
    if (profileEls.phone) profileEls.phone.textContent = profile.phone;
    if (profileEls.address) profileEls.address.textContent = profile.address;
    if (profileEls.vehicle) profileEls.vehicle.textContent = profile.vehicle;

    if (profileEls.trackAvatar) profileEls.trackAvatar.textContent = initials;
    if (profileEls.trackName) profileEls.trackName.textContent = profile.name;
    if (profileEls.trackVehicle) {
      profileEls.trackVehicle.textContent = profile.vehicle;
      profileEls.trackVehicle.title = profile.vehicle;
    }
    if (profileEls.callBtn) {
      profileEls.callBtn.setAttribute("aria-label", `Hubungi ${profile.name}`);
    }

    if (profileEls.lockName) profileEls.lockName.textContent = profile.name;
    if (profileEls.lockPhone) profileEls.lockPhone.textContent = profile.phone;
    if (profileEls.lockDemoHint) {
      profileEls.lockDemoHint.textContent = `PIN demo: ${security.pin}`;
    }

    if (profileEls.securityPhone) {
      profileEls.securityPhone.textContent = profile.phone;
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
    const name = profileEls.editName.value.trim() || profile.name;
    const vehicle = profileEls.editVehicle.value.trim() || profile.vehicle;
    profileEls.editPreviewName.textContent = name;
    if (profileEls.editAvatar) {
      profileEls.editAvatar.textContent = initialsFor(name);
    }
    if (profileEls.editPreviewRole) {
      profileEls.editPreviewRole.textContent = `Pengepul Mitra · ${vehicleLabel(
        vehicle
      )}`;
    }
  }

  function fillEditForm() {
    if (!profileEls.editForm) return;
    profileEls.editName.value = profile.name;
    profileEls.editPhone.value = profile.phone;
    profileEls.editAddress.value = profile.address;
    profileEls.editVehicle.value = profile.vehicle;
    clearEditErrors();
    syncEditPreview();
  }

  function handleEditSubmit(event) {
    event.preventDefault();
    if (!profileEls.editForm) return;
    clearEditErrors();

    const nameValue = profileEls.editName.value.replace(/\s+/g, " ").trim();
    const phoneValue = profileEls.editPhone.value.replace(/\s+/g, " ").trim();
    const addressValue = profileEls.editAddress.value
      .replace(/\s+/g, " ")
      .trim();
    const vehicleValue = profileEls.editVehicle.value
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
    if (vehicleValue.length < 2) {
      fail(profileEls.editVehicle, "Kendaraan wajib diisi (minimal 2 karakter).");
    }

    if (firstInvalid) {
      profileEls.editError.textContent = firstMessage;
      profileEls.editError.hidden = false;
      firstInvalid.focus();
      return;
    }

    const previousPhoneDigits = profile.phone.replace(/\D/g, "");
    profile.name = nameValue;
    profile.phone = phoneValue;
    profile.address = addressValue;
    profile.vehicle = vehicleValue;

    let phoneChangedToUnverified = false;
    if (previousPhoneDigits !== phoneDigits && security.phoneVerified) {
      security.phoneVerified = false;
      saveSecurity();
      phoneChangedToUnverified = true;
    }
    saveProfile();
    syncProfileUI();
    resetSecurityOtpForm();
    showView("profile");
    showToast(
      phoneChangedToUnverified
        ? "Profil diperbarui · verifikasi nomor baru di Keamanan Akun"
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
    showToast(`Kode OTP demo dikirim ke ${profile.phone}`);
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
    showToast(`Kode OTP demo dikirim ke ${profile.phone}`);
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
    showToast(`Berhasil masuk sebagai ${profile.name}`);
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
      showView(go.dataset.go);
      return;
    }

    const order = event.target.closest("[data-order]");
    if (order) {
      openOrder(order.dataset.order);
      return;
    }

    const nav = event.target.closest("[data-nav]");
    if (nav) {
      if (ALL_VIEWS.includes(nav.dataset.nav)) {
        showView(nav.dataset.nav);
      }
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
        openLockScreen(
          "Kamu telah keluar · verifikasi nomor & PIN untuk masuk kembali"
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

    const reqChip = event.target.closest("[data-req-chip]");
    if (reqChip) {
      const label = reqChip.dataset.reqChip;
      if (requestState.chips.has(label)) {
        requestState.chips.delete(label);
      } else {
        requestState.chips.add(label);
      }
      renderRequest();
      return;
    }

    const scheduleBtn = event.target.closest("[data-schedule]");
    if (scheduleBtn) {
      requestState.schedule = scheduleBtn.dataset.schedule;
      renderRequest();
      return;
    }
  });

  document.getElementById("open-request").addEventListener("click", () => {
    showView("request");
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
    showView("track");
    showToast("Pratinjau tampilan lacak untuk rumah tangga");
  });

  document.getElementById("stop-next").addEventListener("click", handleStopNext);
  document.getElementById("simulate").addEventListener("click", simulateDone);

  document.getElementById("call-btn").addEventListener("click", () => {
    showToast(`Menghubungi ${profile.name} (simulasi).`);
  });

  document.getElementById("req-photo").addEventListener("click", () => {
    requestState.photoAdded = !requestState.photoAdded;
    renderRequest();
    showToast(
      requestState.photoAdded ? "Foto contoh ditambahkan" : "Foto dihapus"
    );
  });

  document.getElementById("req-change-address").addEventListener("click", () => {
    const list = stopsData;
    const index = list.findIndex((s) => s.id === requestState.addressId);
    const next = list[(index + 1) % list.length];
    requestState.addressId = next.id;
    renderRequest();
    showToast(`Alamat jemput: ${next.short}`);
  });

  document.getElementById("confirm-pickup").addEventListener("click", confirmPickup);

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

    if (event.key === "ArrowRight") {
      event.preventDefault();
      nextView(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      nextView(-1);
    } else if (event.key === "f" || event.key === "F") {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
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
  initRouteMap();
  initTrackMap();
  initRequestMap();
  syncModeButtons();
  renderRequest();
  renderStop();
  syncOnlineUI(true);
  syncProfileUI();
  syncFocusMode();
  resetBatchSearch();
  showView("home");
  fitPhone();
  if (security.locked) {
    openLockScreen("Akun terkunci · verifikasi nomor & PIN untuk masuk");
  }
})();
