import {
  ArcRotateCamera,
  Color3,
  HemisphericLight,
  MeshBuilder,
  RegisterInstancedMesh,
  RegisterStandardEngineExtensions,
  Scene,
  StandardMaterial,
  Vector3,
} from "@babylonjs/core/pure";
import {
  createRenderEngine,
  rendererDiagnosticLabel,
} from "./renderEngine";
import initRuntime, { DefendRuntime } from "../pkg/defend_hybrid_runtime.js";
import {
  advanceFixedStep,
  type FixedStepPolicy,
  INITIAL_FIXED_STEP_STATE,
} from "./fixedStep";

// "@babylonjs/core/pure" is the side-effect-free barrel: it exports classes but
// registers none of the prototype extensions or mesh capabilities they rely on
// at runtime. Everything this lab actually uses has to be registered explicitly,
// or the failure only appears in a browser.
RegisterStandardEngineExtensions();
RegisterInstancedMesh();

const BODY_COUNT = 128;
const ARENA_RADIUS = 72;
const MAX_CATCH_UP_STEPS = 8;
const MAX_FRAME_DELTA_SECONDS = 0.25;

async function main(): Promise<void> {
  await initRuntime();

  const canvas = document.querySelector<HTMLCanvasElement>("#renderCanvas");
  const metrics = document.querySelector<HTMLElement>("#metrics");
  const pauseButton = document.querySelector<HTMLButtonElement>("#arena-pause");
  const restartButton = document.querySelector<HTMLButtonElement>("#arena-restart");
  const cameraButton = document.querySelector<HTMLButtonElement>("#arena-camera");
  if (!canvas || !metrics || !pauseButton || !restartButton || !cameraButton) {
    throw new Error("Hybrid arena DOM is incomplete");
  }

  const renderer = await createRenderEngine(canvas);
  const { engine } = renderer;
  const scene = new Scene(engine);
  scene.clearColor.set(0.031, 0.019, 0.051, 1);

  const camera = new ArcRotateCamera(
    "camera",
    -Math.PI / 2,
    Math.PI / 3.2,
    118,
    Vector3.Zero(),
    scene,
  );
  camera.attachControl(canvas, true);
  camera.lowerRadiusLimit = 48;
  camera.upperRadiusLimit = 180;

  const resetCamera = (): void => {
    camera.alpha = -Math.PI / 2;
    camera.beta = Math.PI / 3.2;
    camera.radius = 118;
    camera.setTarget(Vector3.Zero());
  };

  const light = new HemisphericLight(
    "ambient",
    new Vector3(0.2, 1, 0.1),
    scene,
  );
  light.intensity = 0.8;

  const coreMaterial = new StandardMaterial("coreMaterial", scene);
  coreMaterial.diffuseColor = new Color3(0.66, 0.31, 0.13);
  coreMaterial.emissiveColor = new Color3(0.18, 0.055, 0.02);
  MeshBuilder.CreateCylinder(
    "energy-core",
    { diameter: 14, height: 4, tessellation: 6 },
    scene,
  ).material = coreMaterial;

  const bodyMaterial = new StandardMaterial("bodyMaterial", scene);
  bodyMaterial.diffuseColor = new Color3(0.28, 0.08, 0.42);
  bodyMaterial.emissiveColor = new Color3(0.06, 0.01, 0.09);

  const bodyTemplate = MeshBuilder.CreateSphere(
    "enemy-template",
    { diameter: 2.8, segments: 8 },
    scene,
  );
  bodyTemplate.material = bodyMaterial;
  bodyTemplate.isVisible = false;

  const runtime = new DefendRuntime();
  const bodyInstances = new Map<
    number,
    ReturnType<typeof bodyTemplate.createInstance>
  >();

  for (let index = 0; index < BODY_COUNT; index += 1) {
    const angle = (index / BODY_COUNT) * Math.PI * 2;
    const radius = ARENA_RADIUS * (0.72 + (index % 11) / 40);
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const tangentX = -Math.sin(angle);
    const tangentZ = Math.cos(angle);
    const inwardX = -Math.cos(angle);
    const inwardZ = -Math.sin(angle);
    const speed = 2.2 + (index % 7) * 0.35;

    const bodyId = runtime.spawn_body(
      x,
      1.5 + (index % 3) * 0.4,
      z,
      tangentX * speed + inwardX * 0.45,
      0,
      tangentZ * speed + inwardZ * 0.45,
    );

    const instance = bodyTemplate.createInstance(`enemy-${bodyId}`);
    instance.isVisible = true;
    bodyInstances.set(bodyId, instance);
  }

  const snapshotIds = Array.from(runtime.body_ids());
  if (
    snapshotIds.length !== BODY_COUNT ||
    snapshotIds.some((id) => !bodyInstances.has(id))
  ) {
    throw new Error("Hybrid runtime body identity contract is inconsistent");
  }

  let inspectable: { dispose(): void } | undefined;
  if (new URLSearchParams(location.search).has("inspect")) {
    const { StartInspectable } = await import("@babylonjs/inspector");
    inspectable = StartInspectable(scene);
  }

  const fixedStepPolicy: FixedStepPolicy = {
    fixedDeltaSeconds: runtime.fixed_delta_seconds(),
    maxCatchUpSteps: MAX_CATCH_UP_STEPS,
    maxFrameDeltaSeconds: MAX_FRAME_DELTA_SECONDS,
  };
  let fixedStepState = INITIAL_FIXED_STEP_STATE;
  let frame = 0;
  let snapshotBytes = 0;
  let stepsThisFrame = 0;
  let renderAlpha = 0;
  let paused = false;

  const updatePauseButton = (): void => {
    pauseButton.textContent = paused
      ? "Resume simulation [Space]"
      : "Pause simulation [Space]";
    pauseButton.setAttribute("aria-pressed", String(paused));
  };

  const togglePaused = (): void => {
    paused = !paused;
    updatePauseButton();
  };

  pauseButton.addEventListener("click", togglePaused);
  restartButton.addEventListener("click", () => location.reload());
  cameraButton.addEventListener("click", resetCamera);

  const keydown = (event: KeyboardEvent): void => {
    const target = event.target;
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      (target instanceof HTMLElement && target.isContentEditable) ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLButtonElement ||
      target instanceof HTMLAnchorElement
    ) {
      return;
    }

    if (event.code === "Space") {
      event.preventDefault();
      if (!event.repeat) togglePaused();
      return;
    }
    if (event.repeat) return;
    if (event.key.toLowerCase() === "r") {
      location.reload();
      return;
    }
    if (event.key.toLowerCase() === "c") {
      resetCamera();
    }
  };
  window.addEventListener("keydown", keydown);
  updatePauseButton();

  engine.runRenderLoop(() => {
    if (!paused) {
      const advance = advanceFixedStep(
        fixedStepState,
        engine.getDeltaTime() / 1000,
        fixedStepPolicy,
      );
      fixedStepState = advance.state;
      stepsThisFrame = advance.steps;
      renderAlpha = advance.alpha;

      if (stepsThisFrame > 0) {
        runtime.step_fixed(stepsThisFrame);
      }
    } else {
      stepsThisFrame = 0;
    }

    const positions = runtime.positions();
    if (positions.length !== snapshotIds.length * 3) {
      throw new Error(
        "Hybrid runtime position snapshot changed without a lifecycle event",
      );
    }

    snapshotBytes = positions.length * Float32Array.BYTES_PER_ELEMENT;
    for (let index = 0; index < snapshotIds.length; index += 1) {
      const body = bodyInstances.get(snapshotIds[index]);
      if (!body) {
        throw new Error(
          `Missing Babylon instance for body ${snapshotIds[index]}`,
        );
      }
      const offset = index * 3;
      body.position.set(
        positions[offset],
        positions[offset + 1],
        positions[offset + 2],
      );
    }

    scene.render();
    frame += 1;
    if (frame % 15 === 0) {
      const fingerprint = runtime.state_fingerprint();
      metrics.textContent = [
        `renderer: ${rendererDiagnosticLabel(renderer)}`,
        "Defend modern preview — Babylon 9 + Bevy 0.19 ECS/WASM",
        `bodies: ${BODY_COUNT}`,
        `fps: ${engine.getFps().toFixed(1)}`,
        `simulation: ${(1 / fixedStepPolicy.fixedDeltaSeconds).toFixed(0)} Hz fixed tick`,
        `paused: ${paused ? "yes" : "no"}`,
        `tick: ${runtime.tick()} (${stepsThisFrame} step(s) this frame)`,
        `state: ${fingerprint}`,
        `render alpha: ${renderAlpha.toFixed(2)}`,
        `snapshot: ${snapshotBytes} B/frame + ${snapshotIds.length * Uint32Array.BYTES_PER_ELEMENT} B identity table`,
        `dropped catch-up time: ${(fixedStepState.droppedSeconds * 1000).toFixed(1)} ms`,
        `WebGPU API exposed: ${"gpu" in navigator}`,
        `crossOriginIsolated: ${String(crossOriginIsolated)}`,
        "?inspect=1 enables Babylon Inspector CLI bridge",
      ].join("\n");
    }
  });

  const resize = () => engine.resize();
  window.addEventListener("resize", resize);
  window.addEventListener(
    "beforeunload",
    () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", keydown);
      inspectable?.dispose();
      engine.stopRenderLoop();
      scene.dispose();
      engine.dispose();
      runtime.free();
    },
    { once: true },
  );
}

void main();
