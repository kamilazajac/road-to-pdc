import { detectDart } from "./detection.js";

// The selected wire intersections are five sectors apart.
const reference = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const labels = ["20/1", "6/10", "3/19", "11/14"];
const storageKey = "road-to-pdc.calibration.v1";
// WDF §4.01: nominal radii for a blade-wire board, using 10 mm apex to apex.
const doubleOuterMm = 170;
const tripleOuterMm = 107.4;
const bladeRingWidthMm = 10;
const sectorsClockwiseFrom20By1 = [1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5, 20];
const sectorAngle = Math.PI / 10;
const ringRadii = [
  doubleOuterMm,
  doubleOuterMm - bladeRingWidthMm,
  tripleOuterMm,
  tripleOuterMm - bladeRingWidthMm
].map(radius => radius / doubleOuterMm);
const unitRing = Array.from({ length: 120 }, (_, i) => {
  const angle = i * Math.PI / 60 - Math.PI / 2;
  return [Math.cos(angle), Math.sin(angle)];
});

function homography(from, to) {
  const rows = from.flatMap(([x, y], i) => {
    const [u, v] = to[i];
    return [
      [x, y, 1, 0, 0, 0, -u * x, -u * y, u],
      [0, 0, 0, x, y, 1, -v * x, -v * y, v]
    ];
  });
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let row = col + 1; row < 8; row++) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    }
    if (Math.abs(rows[pivot][col]) < 1e-9) return null;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const scale = rows[col][col];
    rows[col] = rows[col].map(value => value / scale);
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const factor = rows[row][col];
      rows[row] = rows[row].map((value, i) => value - factor * rows[col][i]);
    }
  }
  return rows.map(row => row[8]);
}

function project([a, b, c, d, e, f, g, h], [x, y]) {
  const denominator = g * x + h * y + 1;
  return [(a * x + b * y + c) / denominator, (d * x + e * y + f) / denominator];
}

export function scoreBoardPoint([x, y]) {
  const radius = Math.hypot(x, y) * doubleOuterMm;
  if (!Number.isFinite(radius) || radius > doubleOuterMm) return { label: "Poza tarczą", points: 0 };
  if (radius <= 6.35) return { label: "Bull", points: 50 };
  if (radius <= 15.9) return { label: "25", points: 25 };

  // The upper model axis is the boundary between 20 and 1.
  const angle = (Math.atan2(y, x) + Math.PI / 2 + 2 * Math.PI) % (2 * Math.PI);
  const sector = sectorsClockwiseFrom20By1[Math.floor(angle / sectorAngle)];
  if (radius >= doubleOuterMm - bladeRingWidthMm) return { label: `D${sector}`, points: 2 * sector };
  if (radius >= tripleOuterMm - bladeRingWidthMm && radius <= tripleOuterMm) {
    return { label: `T${sector}`, points: 3 * sector };
  }
  return { label: `S${sector}`, points: sector };
}

export function fitBoard(points) {
  if (points.length !== 4 || !points.every(point =>
    Array.isArray(point) && point.length === 2 &&
    point.every(value => Number.isFinite(value) && value >= 0 && value <= 1)
  )) return null;

  const clockwise = points.every(([x, y], index) => {
    const [u, v] = points[(index + 1) % 4];
    const [s, t] = points[(index + 2) % 4];
    return (u - x) * (t - v) - (v - y) * (s - u) > 0.001;
  });
  if (!clockwise) return null;

  const forward = homography(reference, points);
  const inverse = homography(points, reference);
  if (!forward || !inverse || Math.hypot(forward[6], forward[7]) >= 0.98) return null;
  return {
    imagePoint: point => project(forward, point),
    scorePoint: point => scoreBoardPoint(project(inverse, point)),
    bullOffset: point => {
      const distance = Math.hypot(...project(inverse, point));
      return Number.isFinite(distance) ? distance : Infinity;
    }
  };
}

export function coverBounds(width, height, videoWidth, videoHeight) {
  const scale = Math.max(width / videoWidth, height / videoHeight);
  const fullWidth = videoWidth * scale;
  const fullHeight = videoHeight * scale;
  return {
    toVideo: ([x, y]) => [(x + (fullWidth - width) / 2) / fullWidth, (y + (fullHeight - height) / 2) / fullHeight],
    toView: ([x, y]) => [x * fullWidth - (fullWidth - width) / 2, y * fullHeight - (fullHeight - height) / 2]
  };
}

export function initCalibration(video, frame) {
  const canvas = document.querySelector("#calibrationOverlay");
  const panel = document.querySelector("#calibrationPanel");
  const status = document.querySelector("#calibrationStatus");
  const begin = document.querySelector("#beginCalibration");
  const undo = document.querySelector("#undoCalibration");
  const cancel = document.querySelector("#cancelCalibration");
  const save = document.querySelector("#saveCalibration");
  const beginHits = document.querySelector("#beginHits");
  const hitPanel = document.querySelector("#hitPanel");
  const hitStatus = document.querySelector("#hitStatus");
  const undoHit = document.querySelector("#undoHit");
  const resetHits = document.querySelector("#resetHits");
  const endHits = document.querySelector("#endHits");
  const detectionPanel = document.querySelector("#detectionPanel");
  const detectionStatus = document.querySelector("#detectionStatus");
  const captureEmpty = document.querySelector("#captureEmptyBoard");
  const compareDart = document.querySelector("#detectNewDart");
  const downloadDiagnostic = document.querySelector("#downloadDartDiagnostic");
  const pointDialog = document.querySelector("#calibrationPointDialog");
  const pointTitle = document.querySelector("#calibrationPointTitle");
  const loupe = document.querySelector("#calibrationLoupe");
  const loupeContext = loupe.getContext("2d");
  const snapshot = document.createElement("canvas");
  const snapshotContext = snapshot.getContext("2d");
  const sample = document.createElement("canvas");
  const sampleContext = sample.getContext("2d", { willReadFrequently: true });
  const context = canvas.getContext("2d");
  let camera = null;
  let saved = null;
  let draft = null;
  let candidate = null;
  let automaticCandidate = false;
  let hits = null;
  let baseline = null;
  let comparison = null;
  let captureTimer = null;
  let captureMessage = "";
  let detectionNotice = "";
  let notice = "";

  function drawLoupe() {
    const side = Math.max(snapshot.width, snapshot.height) / 18;
    const scale = loupe.width / side;
    const [x, y] = candidate;
    loupeContext.clearRect(0, 0, loupe.width, loupe.height);
    loupeContext.drawImage(snapshot,
      loupe.width / 2 - x * scale, loupe.height / 2 - y * scale,
      snapshot.width * scale, snapshot.height * scale);
  }

  function moveCandidate(dx, dy) {
    if (!candidate) return;
    candidate = [
      Math.max(0, Math.min(snapshot.width - 1, candidate[0] + dx)),
      Math.max(0, Math.min(snapshot.height - 1, candidate[1] + dy))
    ];
    drawLoupe();
  }

  function dismissPoint() {
    if (pointDialog.open) pointDialog.close();
    candidate = null;
    automaticCandidate = false;
    snapshot.width = snapshot.height = 0;
    loupeContext?.clearRect(0, 0, loupe.width, loupe.height);
  }

  function captureSnapshot() {
    if (!snapshotContext || !video.videoWidth || video.readyState < 2) return false;
    snapshot.width = video.videoWidth;
    snapshot.height = video.videoHeight;
    snapshotContext.drawImage(video, 0, 0);
    return true;
  }

  function analyzeSnapshot() {
    const scale = Math.min(1, 640 / Math.max(snapshot.width, snapshot.height));
    sample.width = Math.round(snapshot.width * scale);
    sample.height = Math.round(snapshot.height * scale);
    sampleContext.drawImage(snapshot, 0, 0, sample.width, sample.height);
    const pixels = sampleContext.getImageData(0, 0, sample.width, sample.height);
    sample.width = sample.height = 0;
    return pixels;
  }

  function openPoint([x, y], title, automatic = false) {
    candidate = [Math.round(x * snapshot.width), Math.round(y * snapshot.height)];
    automaticCandidate = automatic;
    pointTitle.textContent = title;
    moveCandidate(0, 0);
    pointDialog.showModal();
  }

  function clearDetection({ keepComparison = false } = {}) {
    window.clearTimeout(captureTimer);
    captureTimer = null;
    captureMessage = "";
    baseline = null;
    if (!keepComparison) comparison = null;
    detectionNotice = "";
  }

  function scheduleDetectionCapture(message, capture) {
    if (captureTimer !== null) return;
    captureMessage = message;
    captureTimer = window.setTimeout(() => {
      captureTimer = null;
      captureMessage = "";
      if (!camera || !hits || hits.length || !captureSnapshot()) {
        detectionNotice = "Nie udało się pobrać klatki z kamery. Spróbuj ponownie.";
        render();
        return;
      }
      capture();
    }, 1500);
    render();
  }

  function draw() {
    if (!camera || !video.videoWidth || !context) return;
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const { toView } = coverBounds(width, height, video.videoWidth, video.videoHeight);
    const current = draft ?? saved;
    if (!current) return;
    const { points, bull, fit } = current;

    function path(coordinates, closed = false) {
      context.beginPath();
      coordinates.forEach((point, index) => {
        const [x, y] = toView(point);
        if (index === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
      });
      if (closed) context.closePath();
      context.lineWidth = 3;
      context.strokeStyle = "#07110c";
      context.stroke();
      context.lineWidth = 1.25;
      context.strokeStyle = "#73ff9f";
      context.stroke();
    }

    if (fit) {
      const center = fit.imagePoint([0, 0]);
      const rings = ringRadii.map(radius =>
        unitRing.map(([x, y]) => fit.imagePoint([x * radius, y * radius]))
      );
      for (const ring of rings) path(ring, true);
      for (let i = 0; i < 20; i++) path([center, rings[0][i * 6]]);
    }

    function mark(point, text, color) {
      const [x, y] = toView(point);
      context.beginPath();
      context.arc(x, y, 8, 0, 2 * Math.PI);
      context.fillStyle = "#07110c";
      context.fill();
      context.strokeStyle = color;
      context.lineWidth = 2;
      context.stroke();
      context.fillStyle = "#fff";
      context.font = "bold 10px system-ui";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(text, x, y);
    }
    if (hits) {
      hits.forEach(({ point }, i) => mark(point, i + 1, "#ffe29a"));
    } else {
      points.forEach((point, i) => mark(point, i + 1, "#73ff9f"));
      if (bull) mark(bull, "B", "#ffe29a");
    }
  }

  function render() {
    panel.hidden = !camera;
    const waitingForCamera = captureTimer !== null;
    frame.classList.toggle("is-calibrating", Boolean(draft && !draft.bull) || (hits !== null && hits.length < 3 && !waitingForCamera));
    begin.hidden = Boolean(draft || hits);
    begin.textContent = saved ? "Kalibruj ponownie" : "Kalibruj tarczę";
    beginHits.hidden = !saved || Boolean(draft || hits);
    status.hidden = Boolean(hits);
    hitPanel.hidden = !hits;
    detectionPanel.hidden = !sampleContext || !hits || hits.length > 0;
    captureEmpty.disabled = waitingForCamera;
    compareDart.disabled = waitingForCamera || !baseline;
    downloadDiagnostic.hidden = !comparison;
    detectionStatus.textContent = captureMessage || detectionNotice || (baseline
      ? "Pusta tarcza zapamiętana. Po rzucie zaczekaj, aż lotka przestanie się ruszać i kadr będzie odsłonięty."
      : "Zapamiętaj obraz pustej tarczy przed rzutem. Telefon i oświetlenie powinny pozostać bez zmian.");
    if (hits) {
      undoHit.disabled = resetHits.disabled = hits.length === 0;
      const total = hits.reduce((sum, hit) => sum + hit.points, 0);
      const result = hits.map(hit => `${hit.label} (${hit.points})`).join(", ");
      const next = hits.length < 3 ? `Wskaż grot ${hits.length + 1} z 3.` : "Trzy groty zaznaczone.";
      hitStatus.textContent = result ? `${result}. Suma: ${total} pkt. ${next}` : next;
    }
    undo.hidden = cancel.hidden = !draft;
    undo.disabled = !draft?.points.length;
    save.hidden = !draft?.bull;
    if (!camera) return;

    const current = draft ?? saved;
    if (notice) status.textContent = notice;
    else if (current?.bull) {
      const percent = new Intl.NumberFormat("pl-PL", { style: "percent", maximumFractionDigits: 1 });
      const offset = percent.format(current.fit.bullOffset(current.bull));
      status.textContent = `Odchylenie bulla: ${offset} promienia tarczy do double. Porównaj linie sektorów oraz obie krawędzie double i triple z drutami.`;
    } else if (draft?.fit) status.textContent = "Punkt 5 z 5. Dotknij w pobliżu środka czerwonego bulla.";
    else if (draft) {
      const next = draft.points.length;
      status.textContent = `Punkt ${next + 1} z 5. Dotknij w pobliżu przecięcia drutu ${labels[next]} z zewnętrzną krawędzią double.`;
    } else status.textContent = "Ustaw całą tarczę w kadrze. Kalibruj ponownie po przesunięciu statywu.";
    draw();
  }

  begin.addEventListener("click", () => {
    draft = { points: [], bull: null, fit: null };
    notice = "";
    render();
  });
  undo.addEventListener("click", () => {
    if (draft.bull) draft.bull = null;
    else {
      draft.points.pop();
      draft.fit = null;
    }
    notice = "";
    render();
  });
  cancel.addEventListener("click", () => {
    draft = null;
    notice = "";
    render();
  });
  beginHits.addEventListener("click", () => {
    if (!saved || draft) return;
    hits = [];
    render();
  });
  undoHit.addEventListener("click", () => {
    hits?.pop();
    render();
  });
  resetHits.addEventListener("click", () => {
    hits = [];
    clearDetection();
    render();
  });
  endHits.addEventListener("click", () => {
    hits = null;
    clearDetection();
    render();
  });
  captureEmpty.addEventListener("click", () => {
    if (!sampleContext || !hits || hits.length || pointDialog.open) return;
    scheduleDetectionCapture("Za chwilę zapiszę pustą tarczę. Puść telefon i odsuń się od kadru.", () => {
      clearDetection();
      baseline = analyzeSnapshot();
      dismissPoint();
      render();
    });
  });
  compareDart.addEventListener("click", () => {
    if (!baseline || !hits || hits.length || pointDialog.open) return;
    scheduleDetectionCapture("Za chwilę pobiorę klatkę po rzucie. Puść telefon i odsłoń tarczę.", compareFrames);
  });
  function compareFrames() {
    const after = analyzeSnapshot();
    const { point, reason, changedFraction } = detectDart(baseline, after);
    comparison = { before: baseline, after };
    if (point && saved.fit.scorePoint(point).points > 0) {
      comparison.proposal = point;
      detectionNotice = "";
      render();
      openPoint(point, "Proponowany grot · sprawdź położenie", true);
      return;
    }
    dismissPoint();
    if (reason === "frame" || reason === "scene") {
      const percent = new Intl.NumberFormat("pl-PL", { style: "percent", maximumFractionDigits: 1 });
      detectionNotice = reason === "frame"
        ? "Zmienił się format obrazu z kamery. Sprawdź kalibrację i zapamiętaj nową pustą tarczę."
        : `Różnice obejmują ${percent.format(changedFraction)} kadru po wyrównaniu jasności. Pobierz obie klatki przed zapisaniem nowej pustej tarczy.`;
      baseline = null;
    } else {
      detectionNotice = "Nie udało się wskazać grota. Porównaj ponownie po odsłonięciu kadru albo wskaż go ręcznie.";
    }
    render();
  }
  downloadDiagnostic.addEventListener("click", () => {
    if (!comparison) return;
    const { before, after, proposal, confirmed } = comparison;
    const exportCanvas = document.createElement("canvas");
    const gap = 4;
    exportCanvas.width = before.width + gap + after.width;
    exportCanvas.height = Math.max(before.height, after.height);
    const exportContext = exportCanvas.getContext("2d");
    if (!exportContext) return;
    exportContext.fillStyle = "#18241d";
    exportContext.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
    exportContext.putImageData(before, 0, 0);
    exportContext.putImageData(after, before.width + gap, 0);
    const link = document.createElement("a");
    const pixels = ([x, y]) => `${Math.floor(x * after.width)}-${Math.floor(y * after.height)}`;
    const proposedFilename = proposal ? `-propozycja-${pixels(proposal)}` : "";
    const confirmedFilename = confirmed ? `-grot-${pixels(confirmed)}` : "";
    link.download = `road-to-pdc-przed-i-po${proposedFilename}${confirmedFilename}.png`;
    link.href = exportCanvas.toDataURL("image/png");
    document.body.append(link);
    link.click();
    link.remove();
  });
  canvas.addEventListener("click", event => {
    const selecting = hits ? hits.length < 3 : draft && !draft.bull;
    if (!selecting || captureTimer !== null || !video.videoWidth || pointDialog.open ||
        !snapshotContext || !loupeContext || video.readyState < 2) return;
    const rect = canvas.getBoundingClientRect();
    const mapping = coverBounds(rect.width, rect.height, video.videoWidth, video.videoHeight);
    const point = mapping.toVideo([event.clientX - rect.left, event.clientY - rect.top]);
    if (!captureSnapshot()) return;
    let title;
    if (hits) title = `Grot ${hits.length + 1} z 3`;
    else if (draft.fit) title = "Punkt 5 z 5 · Środek bulla";
    else title = `Punkt ${draft.points.length + 1} z 5 · ${labels[draft.points.length]}`;
    openPoint(point, title);
  });
  loupe.addEventListener("click", event => {
    const rect = loupe.getBoundingClientRect();
    const side = Math.max(snapshot.width, snapshot.height) / 18;
    moveCandidate(
      Math.round(((event.clientX - rect.left) / rect.width - 0.5) * side),
      Math.round(((event.clientY - rect.top) / rect.height - 0.5) * side)
    );
  });
  for (const button of pointDialog.querySelectorAll("[data-nudge]")) {
    const [dx, dy] = button.dataset.nudge.split(",").map(Number);
    button.addEventListener("click", () => moveCandidate(dx, dy));
  }
  pointDialog.addEventListener("cancel", event => {
    event.preventDefault();
    dismissPoint();
  });
  document.querySelector("#discardCalibrationPoint").addEventListener("click", dismissPoint);
  document.querySelector("#confirmCalibrationPoint").addEventListener("click", () => {
    if (!candidate || (!draft && !hits)) return;
    const point = [candidate[0] / snapshot.width, candidate[1] / snapshot.height];
    if (automaticCandidate && comparison?.proposal) comparison.confirmed = point;
    dismissPoint();
    if (hits) {
      hits.push({ point, ...saved.fit.scorePoint(point) });
      clearDetection({ keepComparison: true });
      render();
      return;
    }
    if (draft.fit) {
      if (draft.fit.bullOffset(point) > 1) {
        notice = "Punkt kontrolny musi znajdować się wewnątrz obrysu tarczy. Dotknij środka czerwonego bulla.";
        render();
        return;
      }
      draft.bull = point;
    } else {
      draft.points.push(point);
      if (draft.points.length === 4) {
        draft.fit = fitBoard(draft.points);
        if (!draft.fit) {
          draft.points.pop();
          notice = "Punkty nie tworzą poprawnego obrysu. Wybierz ponownie punkt 11/14 lub cofnij wcześniejszy punkt.";
          render();
          return;
        }
      }
    }
    notice = "";
    render();
  });
  save.addEventListener("click", () => {
    if (!draft?.bull) return;
    saved = draft;
    draft = null;
    try {
      localStorage.setItem(storageKey, JSON.stringify({ camera, points: saved.points, bull: saved.bull }));
    } catch {
      notice = "Przeglądarka zablokowała zapis. Kalibracja będzie dostępna do zatrzymania kamery.";
    }
    render();
  });
  new ResizeObserver(draw).observe(frame);

  function setStream(stream) {
    dismissPoint();
    const device = stream?.getVideoTracks()[0]?.getSettings().deviceId ?? "";
    const aspect = video.videoWidth / video.videoHeight;
    camera = stream && Number.isFinite(aspect) ? { device, aspect } : null;
    saved = draft = null;
    hits = null;
    clearDetection();
    notice = "";
    if (camera) {
      try {
        const record = JSON.parse(localStorage.getItem(storageKey));
        if (record?.camera.device === device && Math.abs(record.camera.aspect - aspect) < 0.001) {
          const fit = fitBoard(record.points);
          if (fit && Array.isArray(record.bull) && record.bull.length === 2 &&
              record.bull.every(value => Number.isFinite(value) && value >= 0 && value <= 1) &&
              fit.bullOffset(record.bull) <= 1) saved = { ...record, fit };
        }
      } catch {
        // An unavailable or stale record should not prevent calibration.
      }
    } else {
      canvas.width = canvas.width;
    }
    render();
  }

  video.addEventListener("resize", () => {
    if (camera && Math.abs(camera.aspect - video.videoWidth / video.videoHeight) >= 0.001) {
      setStream(video.srcObject);
    }
  });
  return { setStream };
}
