import { initCalibration } from "./calibration.js";

const cameraPreview = document.querySelector("#cameraPreview");
const cameraFrame = document.querySelector("#cameraFrame");
const cameraStatus = document.querySelector("#cameraStatus");
const cameraStatusText = document.querySelector("#cameraStatusText");
const cameraError = document.querySelector("#cameraError");
const startCameraButton = document.querySelector("#startCamera");
const stopCameraButton = document.querySelector("#stopCamera");
const installAppButton = document.querySelector("#installApp");
const calibration = initCalibration(cameraPreview, cameraFrame);

let cameraStream = null;
let deferredInstallPrompt = null;

const cameraConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: "environment" },
    width: { ideal: 1920 },
    height: { ideal: 1080 }
  }
};

function setCameraStatus(state, label) {
  cameraStatus.dataset.state = state;
  cameraStatusText.textContent = label;
}

function setCameraControls(isActive) {
  startCameraButton.disabled = isActive;
  stopCameraButton.disabled = !isActive;
  cameraFrame.classList.toggle("is-active", isActive);
}

function showCameraError(message) {
  cameraError.textContent = message;
  cameraError.hidden = false;
  setCameraStatus("error", "Błąd");
}

function clearCameraError() {
  cameraError.textContent = "";
  cameraError.hidden = true;
}

function getCameraErrorMessage(error) {
  const messages = {
    NotAllowedError: "Dostęp do kamery został zablokowany. Zmień uprawnienia witryny w ustawieniach przeglądarki i spróbuj ponownie.",
    NotFoundError: "Nie znaleziono kamery na tym urządzeniu.",
    NotReadableError: "Kamera jest zajęta przez inną aplikację albo nie może zostać uruchomiona.",
    OverconstrainedError: "Tylna kamera nie obsługuje wymaganych ustawień obrazu.",
    SecurityError: "Przeglądarka zablokowała dostęp do kamery ze względów bezpieczeństwa.",
    AbortError: "Uruchamianie kamery zostało przerwane. Spróbuj ponownie."
  };

  return messages[error.name] ?? "Nie udało się uruchomić kamery. Sprawdź jej uprawnienia i spróbuj ponownie.";
}

function stopCamera() {
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }

  cameraPreview.srcObject = null;
  calibration.setStream(null);
  setCameraControls(false);
  setCameraStatus("idle", "Gotowa");
}

async function startCamera() {
  clearCameraError();

  if (!navigator.mediaDevices?.getUserMedia) {
    showCameraError("Ta przeglądarka nie obsługuje dostępu do kamery przez getUserMedia.");
    return;
  }

  setCameraStatus("loading", "Uruchamianie");
  startCameraButton.disabled = true;

  try {
    cameraStream = await navigator.mediaDevices.getUserMedia(cameraConstraints);
    cameraPreview.srcObject = cameraStream;
    await cameraPreview.play();
    setCameraControls(true);
    calibration.setStream(cameraStream);
    setCameraStatus("active", "Aktywna");
  } catch (error) {
    stopCamera();
    showCameraError(getCameraErrorMessage(error));
  }
}

startCameraButton.addEventListener("click", startCamera);
stopCameraButton.addEventListener("click", stopCamera);
window.addEventListener("pagehide", stopCamera);

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  installAppButton.hidden = false;
});

installAppButton.addEventListener("click", async () => {
  if (!deferredInstallPrompt) {
    return;
  }

  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installAppButton.hidden = true;
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  installAppButton.hidden = true;
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {
      // Rejestracja PWA nie blokuje podstawowej obsługi kamery.
    });
  });
}

