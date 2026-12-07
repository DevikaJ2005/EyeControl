import { Profiler, useEffect, useRef, useState } from 'react';
import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm';
import { CalibrationStorage, eyeCalibrationContext } from '../storage/CalibrationStorage';
import { GazeModel } from '../eyeTracking/GazeModel';
import { applyGazeInversion } from '../eyeTracking/EyeTracker';
import { EyeFeatureExtractor } from '../vision/EyeFeatureExtractor';
import { HeadPoseEstimator } from '../vision/HeadPoseEstimator';
import { fitVertical, verticalInput } from '../eyeTracking/VerticalCalibration';
import { DwellEngine } from '../interaction/DwellEngine';
import { OneEuroFilter2D } from '../interaction/OneEuroFilter';
import { FaceLandmarkerService } from '../vision/FaceLandmarker';
import { extractRegressionFeaturesV2 } from '../vision/FeatureSchema';
import { readResearchFrame, ResearchBlink, researchEyeTensor } from '../vision/ResearchEyeInput';
import type { CalibrationResult, EyeFeatureVector, Point2D } from '../types/tracking';

const base = '/__eye_research/';
const rawProbe = new URLSearchParams(location.search).has('raw');
const verticalProbe = new URLSearchParams(location.search).has('vertical');
const nineTargets = ['Upper left','Upper centre','Upper right','Middle left','Centre','Middle right','Lower left','Lower centre','Lower right'];
env.wasm.numThreads = 1;
env.wasm.wasmPaths = base + 'ort/';
type Mode = 'personal' | 'general' | 'neural' | 'ensemble';
type Filter = 'raw' | 'one-euro' | 'adaptive' | 'hysteresis' | 'region';
type Outcome = 'correct' | 'missed' | 'incorrect' | 'accidental' | 'no activation';
type Trial = { intended: number | null; selected: number | null; outcome: Outcome; elapsedMs: number };
type SampleStats = {
  frames: number; accepted: number; elapsedMs: number; inferenceMs: number[]; pipelineMs: number[];
  landmarkMs: number[]; featureAndPreviewMs: number[];
  cropAndImageFeaturesMs: number[]; previewPaintMs: number[]; featureMs: number[];
  jitterPx: number[]; recoveryMs: number[]; targetErrors: { target: number; elapsedMs: number; rawPx: number; filteredPx: number }[];
};

const emptyStats = (): SampleStats => ({
  frames:0, accepted:0, elapsedMs:0, inferenceMs:[], pipelineMs:[], landmarkMs:[], featureAndPreviewMs:[],
  cropAndImageFeaturesMs:[],previewPaintMs:[],featureMs:[],
  jitterPx:[], recoveryMs:[], targetErrors:[],
});
type Telemetry = { raw: Point2D | null; filtered: Point2D | null; fps: number; webcamFps?: number; latency: number; reason: string; hovered: number | null;
  model?: Point2D; timestamp?: number; age?: number; iris?: Point2D[];
  vertical?: { cameraY:number; ringY:number; lidY:number; cornerY:number; openness:number; pitchDeg:number; modelY:number; filteredY:number };
  camera?: {acquisitionMs:number;width:number;height:number;configuredFps?:number};
  stages?: {modelLoad:number;landmarkerLoad:number;landmark:number;crop:number;preview:number;feature:number;inference:number;callback:number;reactCommit:number}; };
type GeneralRidge = { mean: number[]; scale: number[]; lower: number[]; upper: number[]; coefficients: number[][]; intercept: number[] };
type Pair = readonly [Uint8Array, Uint8Array];
type Predictor = (features: EyeFeatureVector, eyes: Pair) => Promise<Point2D>;
const directionTargets = ['CENTER', 'LEFT', 'RIGHT', 'UP', 'DOWN'];
const directionPositions = ['2 / 2', '2 / 1', '2 / 3', '1 / 2', '3 / 2'];
const verticalTargets = [
  { label:'TOP', y:.12 }, { label:'UPPER MIDDLE', y:.31 }, { label:'CENTER', y:.50 },
  { label:'LOWER MIDDLE', y:.69 }, { label:'BOTTOM', y:.88 },
  { label:'VALIDATE UPPER', y:.21 }, { label:'VALIDATE UPPER MIDDLE', y:.40 },
  { label:'VALIDATE LOWER MIDDLE', y:.60 }, { label:'VALIDATE LOWER', y:.79 },
];
type VerticalSample = {
  target: number; features: EyeFeatureVector; raw: Point2D; filtered: Point2D; region: number | null;
  rawIrisCenters: Point2D[]; boundaryIrisCenters: Point2D[]; filteredIrisY: Point2D;
};

function classifyRegion(point: Point2D, size: number, old: number | null, width: number, height: number) {
  const cellWidth = width / size, cellHeight = height / size;
  if (old !== null) {
    const x = (old % size) * cellWidth, y = Math.floor(old / size) * cellHeight;
    const margin = Math.min(16, cellWidth * 0.08, cellHeight * 0.08);
    if (point.x >= x-margin && point.x < x+cellWidth+margin &&
        point.y >= y-margin && point.y < y+cellHeight+margin) return old;
  }
  return Math.min(size-1, Math.floor(point.y / cellHeight)) * size + Math.min(size-1, Math.floor(point.x / cellWidth));
}

function directionalResult(samples: Point2D[][], minimum: number) {
  const [center, left, right, up, down] = samples.map(points => {
    if (points.length < 5) return null;
    const median = (axis: 'x' | 'y') => points.map(point => point[axis]).sort((a,b)=>a-b)[Math.floor(points.length/2)];
    return {x:median('x'), y:median('y')};
  });
  const check = (delta: number | null) => delta === null ? null : {
    signedExpectedPx: delta,
    status: delta >= minimum ? 'correct' : delta <= -minimum ? 'reversed' : 'movement too small',
  };
  return {
    left: check(center && left ? center.x-left.x : null),
    right: check(center && right ? right.x-center.x : null),
    up: check(center && up ? center.y-up.y : null),
    down: check(center && down ? down.y-center.y : null),
  };
}

async function getJson<T>(file: string): Promise<T> {
  const response = await fetch(base + file);
  if (!response.ok) throw new Error(`Local research asset unavailable: ${file}`);
  return response.json();
}

async function neural(session: InferenceSession, image: Float32Array, numeric: number[]) {
  const results = await session.run({
    eye_image: new Tensor('float32', image, [1,3,64,64]),
    features_v2: new Tensor('float32', Float32Array.from(numeric), [1,9]),
  });
  const [x, y] = results.gaze_xy.data as Float32Array;
  return {x, y};
}

function paintEye(canvas: HTMLCanvasElement | null, eye: Uint8Array, iris: {raw: Point2D; used: Point2D}) {
  if (!canvas) return;
  const image = new ImageData(64, 40);
  for (let i=0; i < 64*40; i++) {
    image.data[i*4] = eye[i*3];
    image.data[i*4+1] = eye[i*3+1];
    image.data[i*4+2] = eye[i*3+2];
    image.data[i*4+3] = 255;
  }
  const context = canvas.getContext('2d');
  if (!context) return;
  context.putImageData(image, 0, 0);
  context.strokeStyle = '#ffbf63';
  context.beginPath();
  context.arc(iris.raw.x, iris.raw.y, 2.5, 0, 2 * Math.PI);
  context.stroke();
  context.fillStyle = '#29a9ff';
  context.fillRect(iris.used.x - 1, iris.used.y - 1, 2, 2);
}

function inside(point: Point2D, element: HTMLElement | null, margin = 0) {
  if (!element) return false;
  const r = element.getBoundingClientRect();
  return point.x >= r.left - margin && point.x <= r.right + margin &&
         point.y >= r.top - margin && point.y <= r.bottom + margin;
}

const unreliable = { confidence: 0, isReliable: false, isBlinking: false,
  isFaceLost: false, isPoseExtreme: false, isOutOfBounds: false };

export default function GazeLabPage() {
  const video = useRef<HTMLVideoElement>(null);
  const left = useRef<HTMLCanvasElement>(null), right = useRef<HTMLCanvasElement>(null);
  const targets = useRef<(HTMLButtonElement | null)[]>([]);
  const stream = useRef<MediaStream>();
  const generation = useRef(0);
  const focusEpoch = useRef(0);
  const previous = useRef<Point2D | null>(null);
  const hover = useRef<number | null>(null);
  const region = useRef<number | null>(null);
  const settings = useRef({ filter: 'one-euro' as Filter });
  const trial = useRef<{ start: number; target: number | null } | null>(null);
  const timer = useRef<number>();
  const runningProtocol = useRef(false);
  const stats = useRef<SampleStats>(emptyStats());
  const cameraInfo = useRef<{acquisitionMs:number;width:number;height:number;configuredFps?:number}>();
  const startupMs = useRef({modelLoad:0,landmarkerLoad:0});
  const reactCommits = useRef<number[]>([]);
  const [mode, setMode] = useState<Mode>('personal');
  const [format, setFormat] = useState('multi-fp32.onnx');
  const [filter, setFilter] = useState<Filter>(rawProbe ? 'raw' : 'one-euro');
  const measureOnly = rawProbe;
  const [applyOverrides, setApplyOverrides] = useState(!rawProbe);
  const traceRows = useRef<{target:number; timestamp:number; model:Point2D; mapped:Point2D; filtered:Point2D;
    rendered:Point2D | null; expected:Point2D; iris:Point2D[]; features:EyeFeatureVector}[]>([]);
  const [grid, setGrid] = useState(3);
  const [regions, setRegions] = useState<'targets' | 2 | 3 | 4>('targets');
  const [overlay, setOverlay] = useState(false);
  const [visibleRegion, setVisibleRegion] = useState<number | null>(null);
  const [directional, setDirectional] = useState(false);
  const [vertical, setVertical] = useState(verticalProbe);
  const [diagnosticCalibration, setDiagnosticCalibration] = useState<CalibrationResult>();
  const [importStatus, setImportStatus] = useState('');
  const verticalSamples = useRef<VerticalSample[]>([]);
  const verticalSequence = useRef<number[]>([]);
  const localVerticalFit = useRef<ReturnType<typeof fitVertical>>();
  const useLocalVerticalFit = useRef(false);
  const [showLocalVerticalFit, setShowLocalVerticalFit] = useState(false);
  const [quickVertical, setQuickVertical] = useState<{ name: string; y: number | null }[]>();
  const [verticalReport, setVerticalReport] = useState<{
    kind: string; before: number; after: number; ordered: boolean; rawCentersY: number[];
  }>();
  const directionSamples = useRef<Point2D[][]>(directionTargets.map(() => []));
  const [directions, setDirections] = useState<ReturnType<typeof directionalResult>>();
  const [modelLabel, setModelLabel] = useState('Personal Ridge');
  const [inversion, setInversion] = useState({ x:false, y:false });
  const [state, setState] = useState('Camera stopped');
  const [active, setActive] = useState(false);
  const [prompt, setPrompt] = useState<number | null>(null);
  const [records, setRecords] = useState<Trial[]>([]);
  const [meter, setMeter] = useState(0);
  const [parity, setParity] = useState('');
  const [telemetry, setTelemetry] = useState<Telemetry>({ raw:null, filtered:null, fps:0, latency:0, reason:'Camera stopped', hovered:null });
  const [verticalTrace, setVerticalTrace] = useState<{camera:number;ring:number;lid:number;corner:number}[]>([]);
  const dwell = useRef(new DwellEngine());
  const euro = useRef(new OneEuroFilter2D());
  const irisFilter = useRef(new OneEuroFilter2D(30, 2, 0, 1, 0));
  settings.current.filter = filter;
  const recordReactCommit = (_id:string, _phase:string, actualDuration:number) => {
    reactCommits.current.push(actualDuration);
    if (reactCommits.current.length > 120) reactCommits.current.shift();
  };

  useEffect(()=>{
    if (!telemetry.timestamp || !telemetry.filtered) return;
    const timer = window.setTimeout(()=>setTelemetry(previous=>previous.timestamp===telemetry.timestamp
      ? {...previous,raw:null,filtered:null,reason:'Camera sample expired',fps:0} : previous),
    Math.max(0,300-(performance.now()-telemetry.timestamp)));
    return ()=>window.clearTimeout(timer);
  },[telemetry.timestamp,telemetry.filtered]);

  useEffect(()=>{
    const value=telemetry.vertical;
    if (telemetry.timestamp === undefined || !value) return;
    setVerticalTrace(previous=>[...previous,{camera:value.cameraY,ring:value.ringY,lid:value.lidY,corner:value.cornerY}].slice(-80));
  },[telemetry.timestamp]);

  function stop() {
    generation.current++;
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = undefined;
    if (video.current) video.current.srcObject = null;
    window.clearTimeout(timer.current);
    trial.current = null;
    runningProtocol.current = false;
    localVerticalFit.current = undefined;
    useLocalVerticalFit.current = false;
    dwell.current.cancel();
    euro.current.reset();
    irisFilter.current.reset();
    previous.current = null;
    hover.current = null;
    region.current = null;
    setVisibleRegion(null);
  }

  useEffect(() => {
    const unsubscribe = dwell.current.subscribe(update => setMeter(update.progress));
    const invalidate = () => {
      focusEpoch.current++;
      dwell.current.cancel();
      euro.current.reset();
      previous.current = null;
      hover.current = null;
      region.current = null;
    };
    document.addEventListener('visibilitychange', invalidate);
    window.addEventListener('resize', invalidate);
    return () => { unsubscribe(); document.removeEventListener('visibilitychange', invalidate); window.removeEventListener('resize', invalidate); stop(); };
  }, []);

  function end(activeTrial: NonNullable<typeof trial.current>, selected: number | null) {
    if (trial.current !== activeTrial) return;
    trial.current = null;
    window.clearTimeout(timer.current);
    const intended = activeTrial.target;
    if (vertical) {
      const next = intended === null ? undefined : verticalSequence.current[verticalSequence.current.indexOf(intended)+1];
      if (next !== undefined) {
        timer.current = window.setTimeout(() => { if (runningProtocol.current) beginTrial(next); }, 600);
      } else {
        runningProtocol.current = false;
        if (verticalSequence.current.length === 3) {
          setQuickVertical(verticalSequence.current.map(index => {
            const samples = verticalSamples.current.filter(sample => sample.target === index);
            return { name:verticalTargets[index].label,
              y:samples.length >= 5 ? samples.reduce((sum, sample) => sum+sample.raw.y,0)/samples.length : null };
          }));
        } else evaluateVertical();
      }
      setPrompt(null);
      return;
    }
    if (directional) setDirections(directionalResult(directionSamples.current, 8));
    const outcome: Outcome = intended === null
      ? selected === null ? 'no activation' : 'accidental'
      : selected === null ? 'missed' : selected === intended ? 'correct' : 'incorrect';
    setRecords(old => [...old, { intended, selected, outcome, elapsedMs:performance.now() - activeTrial.start }]);
    dwell.current.cancel();
    setPrompt(null);
    if (intended === null) {
      runningProtocol.current = false;
    } else {
      const next = intended + 1 < (directional ? directionTargets.length : grid * grid) ? intended + 1 : null;
      timer.current = window.setTimeout(() => { if (runningProtocol.current) beginTrial(next); }, 800);
    }
  }

  function evaluateVertical() {
    const samples = verticalTargets.map((_, index) => verticalSamples.current.filter(sample => sample.target === index));
    if (samples.some(group => group.length < 5)) {
      setState('Vertical check needs five reliable frames at every target. Try again.');
      return;
    }
    const train = samples.slice(0, 5).flat().map(sample => ({
      group: String(sample.target), y: verticalTargets[sample.target].y,
      raw: sample.features, v2: extractRegressionFeaturesV2(sample.features),
    }));
    try {
      const fit = fitVertical(train, { lambda:0.5, degree:1 });
      const height = window.innerHeight;
      const heldOut = samples.slice(5);
      const averages = heldOut.map(group => group.reduce((sum, sample) => sum + fit.model.predict(
        verticalInput(fit.kind, extractRegressionFeaturesV2(sample.features), sample.features)) * height, 0) / group.length);
      const errors = heldOut.map((group, i) => {
        const target = verticalTargets[i+5].y * height;
        return { before: Math.abs(group.reduce((sum, sample) => sum + sample.raw.y, 0) / group.length - target),
          after: Math.abs(averages[i] - target) };
      });
      const report = {kind:fit.kind, before:errors.reduce((sum, row) => sum+row.before,0)/errors.length,
        after:errors.reduce((sum, row) => sum+row.after,0)/errors.length,
        rawCentersY:samples.slice(0, 5).map(group => group.reduce((sum, sample) => sum+sample.raw.y,0)/group.length),
        ordered:averages.every((value, i) => i === 0 || value > averages[i-1])};
      if (report.ordered && report.after < report.before) localVerticalFit.current = fit;
      setVerticalReport(report);
    } catch {
      setState('Vertical fit could not be evaluated. Try again with reliable eye tracking.');
    }
  }

  function beginTrial(target: number | null) {
    window.clearTimeout(timer.current);
    dwell.current.cancel();
    euro.current.reset();
    irisFilter.current.reset();
    previous.current = null;
    hover.current = null;
    const specimen = {start:performance.now(), target};
    trial.current = specimen;
    setPrompt(target);
    dwell.current.setOnSelect(id => { if (!directional && !vertical && !measureOnly) end(specimen, Number(id)); });
    timer.current = window.setTimeout(() => end(specimen, null), vertical || measureOnly ? 2600 : directional ? 2000 : 4500);
  }

  function startProtocol(quick = false) {
    setRecords([]);
    setDirections(undefined);
    if (!quick) {
      setVerticalReport(undefined);
      localVerticalFit.current = undefined;
      useLocalVerticalFit.current = false;
      setShowLocalVerticalFit(false);
    }
    setQuickVertical(undefined);
    verticalSamples.current = [];
    verticalSequence.current = quick ? [0, 2, 4] : verticalTargets.map((_, index) => index);
    directionSamples.current = directionTargets.map(() => []);
    traceRows.current = [];
    runningProtocol.current = true;
    beginTrial(0);
  }

  async function start() {
    stop();
    setShowLocalVerticalFit(false);
    const token = generation.current;
    setActive(false);
    setPrompt(null);
    setState('Loading model and camera');
    setTelemetry({ raw:null, filtered:null, fps:0, latency:0, reason:'Starting', hovered:null });
    setVerticalTrace([]);
    setRecords([]);
    stats.current = emptyStats();
    startupMs.current = {modelLoad:0,landmarkerLoad:0};
    reactCommits.current = [];
    let inference: InferenceSession | undefined;
    try {
      const modelLoadStart = performance.now();
      let predict: Predictor;
      let loadPersonal: (() => Promise<void>) | undefined;
      let overrides = {x:false,y:false};
      setInversion({ x:false, y:false });
      if (mode === 'personal') {
        const model = new GazeModel();
        const savedSettings = await CalibrationStorage.loadSettings();
        const invert = { x:!!savedSettings?.invertGazeX, y:!!savedSettings?.invertGazeY };
        overrides = invert;
        setInversion(invert);
        const cameraId = () => stream.current?.getVideoTracks()[0]?.getSettings().deviceId ?? '';
        setModelLabel('Personal Ridge');
        predict = async raw => model.predictRaw(raw).normalized;
        loadPersonal = async () => {
          const local = await CalibrationStorage.loadEyeCalibration(eyeCalibrationContext(cameraId()));
          const calibration = (vertical || rawProbe) && diagnosticCalibration ? diagnosticCalibration : local;
          if (!calibration || (!calibration.passed && !vertical) || !model.deserialize(calibration))
            throw new Error('Complete and pass eye calibration with this camera and window size before starting Personal Ridge.');
          if (!calibration.passed) setModelLabel('Personal Ridge · failed calibration, diagnostics only');
          else if (rawProbe && diagnosticCalibration) setModelLabel('Historical Ridge export');
        };
      } else if (mode === 'general') {
        const model = await getJson<GeneralRidge>('ridge.json');
        setModelLabel('General Ridge · research only');
        predict = async raw => {
          const values = extractRegressionFeaturesV2(raw).map((v,i) =>
            (Math.max(model.lower[i],Math.min(model.upper[i],v)) - model.mean[i]) / model.scale[i]);
          const [x,y] = model.coefficients.map((weights,index) =>
            weights.reduce((result, weight, i)=> result + weight * values[i], model.intercept[index]));
          return {x,y};
        };
      } else {
        const metadata = await getJson<{ fold: number }>('model.json');
        inference = await InferenceSession.create(base + (mode === 'ensemble' ? 'multi-ensemble.onnx' : format),
          { executionProviders:['wasm'] });
        const session = inference;
        setModelLabel(mode === 'ensemble' ? 'Four-fold neural ensemble · research only' : `Neural fold ${metadata.fold} · research only`);
        predict = (raw, eyes) => neural(session, researchEyeTensor(...eyes), extractRegressionFeaturesV2(raw));
      }
      startupMs.current.modelLoad = performance.now()-modelLoadStart;
      const landmarkerLoadStart = performance.now();
      const landmark = FaceLandmarkerService.getInstance();
      if (!await landmark.initialize()) throw new Error('Face Landmarker unavailable');
      startupMs.current.landmarkerLoad = performance.now()-landmarkerLoadStart;
      if (generation.current !== token) { await inference?.release(); return; }
      const cameraAcquireStart = performance.now();
      const media = await navigator.mediaDevices.getUserMedia({video:{width:{ideal:640},height:{ideal:480},frameRate:{ideal:30}},audio:false});
      const trackSettings = media.getVideoTracks()[0]?.getSettings();
      cameraInfo.current = {acquisitionMs:performance.now()-cameraAcquireStart,width:trackSettings?.width ?? 0,
        height:trackSettings?.height ?? 0,configuredFps:trackSettings?.frameRate};
      if (!video.current || generation.current !== token) {
        media.getTracks().forEach(track => track.stop());
        await inference?.release();
        return;
      }
      stream.current = media;
      await loadPersonal?.();
      if (generation.current !== token) { await inference?.release(); return; }
      const preview = video.current;
      preview.srcObject = media;
      await preview.play();
      if (generation.current !== token) { await inference?.release(); return; }
      const canvas = document.createElement('canvas');
      const begin = performance.now();
      let lastTick = begin;
      let lastStop = 0;
      let lossStarted: number | null = null;
      let blinkStarted: number | null = null;
      let firstVideoFrame: VideoFrameCallbackMetadata | undefined;
      setActive(true);
      setState('Camera running');

      const tick = async (_time: number, frame: VideoFrameCallbackMetadata) => {
        if (token !== generation.current) { await inference?.release(); return; }
        firstVideoFrame ??= frame;
        const mediaSeconds = frame.mediaTime - firstVideoFrame.mediaTime;
        const webcamFps = mediaSeconds > 0 ? (frame.presentedFrames - firstVideoFrame.presentedFrames) / mediaSeconds : undefined;
        const now = performance.now();
        const epoch = focusEpoch.current;
        let raw: Point2D | null = null, filtered: Point2D | null = null;
        let modelPoint: Point2D | undefined, irisPositions: Point2D[] | undefined;
        let verticalValues: Telemetry['vertical'];
        let reason = '', latency = 0, hit: number | null = null;
        try {
          if (document.hidden) throw new Error('Tab hidden');
          stats.current.frames++;
          if (now - lastTick > 300) {
            lossStarted ??= lastTick;
            dwell.current.cancel(); euro.current.reset(); previous.current = null; hover.current = null; lastStop = now;
          }
          const landmarkStart = performance.now();
          const result = landmark.detectVideoFrame(preview, now);
          const featuresStart = performance.now();
          stats.current.landmarkMs.push(featuresStart-landmarkStart);
          if (!result?.faceLandmarks[0]) throw new Error('Face unavailable');
          const landmarks = result.faceLandmarks[0];
          irisPositions = [landmarks[473],landmarks[468]].filter(Boolean).map(({x,y})=>({x,y}));
          const matrix = result.facialTransformationMatrixes?.[0]?.data;
          const {features, eyes, iris, vertical: irisVertical} = readResearchFrame(preview, canvas, landmarks, matrix, now);
          const paintStart = performance.now();
          stats.current.cropAndImageFeaturesMs.push(paintStart-featuresStart);
          paintEye(left.current, eyes[0], iris[0]); paintEye(right.current, eyes[1], iris[1]);
          const eyeFeaturesStart = performance.now();
          stats.current.previewPaintMs.push(eyeFeaturesStart-paintStart);
          const input = mode === 'personal' ? EyeFeatureExtractor.buildFeatureVector(
            landmarks, HeadPoseEstimator.estimate(landmarks, matrix), now) : features;
          if (!input) throw new Error('Invalid personal Ridge features');
          const start = performance.now();
          stats.current.featureMs.push(start-eyeFeaturesStart);
          stats.current.featureAndPreviewMs.push(start-featuresStart);
          const original = await predict(input, eyes);
          modelPoint = original;
          const adjusted = applyOverrides ? applyGazeInversion(original,overrides.x,overrides.y) : original;
          const candidate = vertical && useLocalVerticalFit.current ? localVerticalFit.current : undefined;
          const point = candidate ? {x:adjusted.x, y:candidate.model.predict(
            verticalInput(candidate.kind, extractRegressionFeaturesV2(input), input))} : adjusted;
          latency = performance.now() - start;
          if (token !== generation.current) { await inference?.release(); return; }
          if (document.hidden || epoch !== focusEpoch.current || performance.now() - _time > 250) throw new Error('Stale prediction');
          if (![point.x,point.y].every(p=>Number.isFinite(p) && (rawProbe || vertical || (p >= 0 && p <= 1)))) {
            throw new Error('Invalid or out-of-viewport prediction');
          }
          blinkStarted = null;
          raw = {x:point.x*window.innerWidth,y:point.y*window.innerHeight};
          const prior = previous.current;
          const jump = prior ? Math.hypot(raw.x-prior.x,raw.y-prior.y) : 0;
          const method = settings.current.filter;
          if (method === 'one-euro') filtered = euro.current.filter(raw.x,raw.y,now);
          else if (method === 'adaptive' && prior) {
            const dt = Math.max(1,now-lastTick);
            const alpha = 1 - Math.exp(-dt/(jump > 80 ? 35 : 105));
            filtered = {x:prior.x+alpha*(raw.x-prior.x),y:prior.y+alpha*(raw.y-prior.y)};
          } else filtered = raw;
          const found = rawProbe && trial.current?.target != null
            ? (inside(filtered,targets.current[trial.current.target]) ? trial.current.target : -1)
            : targets.current.slice(0, vertical ? verticalTargets.length : directional ? directionTargets.length : grid*grid).findIndex(el => inside(filtered!,el));
          hit = found < 0 ? null : found;
          if (hit === null && method === 'hysteresis' && hover.current !== null &&
              inside(filtered,targets.current[hover.current],12)) hit = hover.current;
          if (method === 'region' && hit !== null) {
            const rect = targets.current[hit]?.getBoundingClientRect();
            if (rect) filtered = {x:0.75*filtered.x+0.25*(rect.left+rect.width/2),
              y:0.75*filtered.y+0.25*(rect.top+rect.height/2)};
          }
          verticalValues = raw && filtered ? { ...irisVertical,
            modelY: modelPoint?.y ?? raw.y / (window.innerHeight || 1),
            filteredY: filtered.y / (window.innerHeight || 1) } : undefined;
          const oldRegion = region.current;
          region.current = regions === 'targets' ? hit :
            classifyRegion(filtered, regions, oldRegion, window.innerWidth, window.innerHeight);
          setVisibleRegion(region.current);
          if (regions !== 'targets' && oldRegion !== null && region.current !== oldRegion) dwell.current.cancel();
          if (prior && hit !== null && hit === hover.current) stats.current.jitterPx.push(Math.hypot(filtered.x-prior.x,filtered.y-prior.y));
          previous.current = filtered; hover.current = hit;
          stats.current.accepted++;
          stats.current.inferenceMs.push(latency);
          const currentTrial = trial.current;
          if (vertical && currentTrial?.target != null && now-currentTrial.start >= 650) {
            verticalSamples.current.push({target:currentTrial.target,features:input,raw,filtered,region:region.current,
              rawIrisCenters:iris.map(eye=>eye.raw), boundaryIrisCenters:iris.map(eye=>eye.used),
              filteredIrisY:irisFilter.current.filter(input.leftIrisY,input.rightIrisY,now)});
          }
          if (currentTrial && currentTrial.target !== null && now - currentTrial.start >= 300) {
            if (directional && now-currentTrial.start >= 500) directionSamples.current[currentTrial.target].push(raw);
            const bounds = targets.current[currentTrial.target]?.getBoundingClientRect();
            if (bounds) {
              const x = bounds.left + bounds.width / 2, y = bounds.top + bounds.height / 2;
              if (rawProbe) traceRows.current.push({target:currentTrial.target,timestamp:_time,model:original,mapped:raw,filtered,
                rendered:filtered.x>=0 && filtered.y>=0 && filtered.x<=innerWidth && filtered.y<=innerHeight ? filtered : null,
                expected:{x,y},iris:irisPositions ?? [],features:input});
              stats.current.targetErrors.push({ target: currentTrial.target, elapsedMs: now - begin,
                rawPx: Math.hypot(raw.x-x,raw.y-y), filteredPx: Math.hypot(filtered.x-x,filtered.y-y) });
            }
          }
          if (lossStarted !== null && now-lastStop >= 450) {
            stats.current.recoveryMs.push(now-lossStarted);
            lossStarted = null;
          }
          if (!vertical && !measureOnly && trial.current && now-lastStop >= 450) dwell.current.update(hit === null ? null : String(hit),
            {...unreliable,confidence:1,isReliable:true}, now);
          if (now-lastStop < 450) reason = 'Recovery cooldown';
        } catch (error) {
          for (const eye of [left.current, right.current]) eye?.getContext('2d')?.clearRect(0, 0, 64, 40);
          reason = error instanceof Error ? error.message : String(error);
          if (error instanceof ResearchBlink) blinkStarted ??= now;
          else blinkStarted = null;
          if (blinkStarted !== null && now-blinkStarted < 250 && lossStarted === null) {
            dwell.current.update(null, {...unreliable, isBlinking:true}, now);
          } else {
            irisFilter.current.reset();
            region.current = null;
            setVisibleRegion(null);
            lossStarted ??= now;
            dwell.current.cancel(); euro.current.reset(); previous.current = null; hover.current = null; lastStop = now;
          }
        }
        lastTick = now;
        stats.current.elapsedMs = performance.now()-begin;
        stats.current.pipelineMs.push(performance.now()-now);
        const recentMedian = (values:number[]) => {
          const recent = values.slice(-60).sort((a,b)=>a-b);
          return recent.length ? recent[Math.floor(recent.length/2)] : 0;
        };
        setTelemetry({ raw, filtered, fps:1000*stats.current.frames/stats.current.elapsedMs, webcamFps, latency, reason, hovered:hit,
          model:modelPoint,iris:irisPositions,timestamp:_time,age:performance.now()-_time,camera:cameraInfo.current,
          vertical:verticalValues,
          stages:{modelLoad:startupMs.current.modelLoad,landmarkerLoad:startupMs.current.landmarkerLoad,
            landmark:recentMedian(stats.current.landmarkMs),crop:recentMedian(stats.current.cropAndImageFeaturesMs),
            preview:recentMedian(stats.current.previewPaintMs),feature:recentMedian(stats.current.featureMs),
            inference:recentMedian(stats.current.inferenceMs),callback:recentMedian(stats.current.pipelineMs),
            reactCommit:recentMedian(reactCommits.current)} });
        preview.requestVideoFrameCallback(tick);
      };
      preview.requestVideoFrameCallback(tick);
    } catch(error) {
      await inference?.release();
      if (token === generation.current) { stop(); setState(error instanceof Error ? error.message : String(error)); }
    }
  }

  async function checkParity() {
    setParity('Checking...');
    let session: InferenceSession | undefined;
    try {
      const fixture = await getJson<{eyes:number[];tensor:number[];numeric:number[];expected:number[];raw:EyeFeatureVector}>(
        mode === 'ensemble' ? 'parity-ensemble.json' : 'parity.json');
      const bytes = Uint8Array.from(fixture.eyes);
      const tensor = researchEyeTensor(bytes.slice(0,64*40*3), bytes.slice(64*40*3));
      const numeric = extractRegressionFeaturesV2(fixture.raw);
      const delta = Math.max(...tensor.map((v,i) => Math.abs(v-fixture.tensor[i])));
      const featuresDelta = Math.max(...numeric.map((v,i) => Math.abs(v-fixture.numeric[i])));
      session = await InferenceSession.create(base + (mode === 'ensemble' ? 'multi-ensemble.onnx' : format),{executionProviders:['wasm']});
      const gaze = await neural(session,tensor,numeric);
      const modelDelta = Math.max(Math.abs(gaze.x-fixture.expected[0]), Math.abs(gaze.y-fixture.expected[1]));
      const reference = await neural(session,Float32Array.from(fixture.tensor),fixture.numeric);
      const runtimeDelta = Math.max(Math.abs(reference.x-fixture.expected[0]), Math.abs(reference.y-fixture.expected[1]));
      setParity(`Max difference · image tensor ${delta.toFixed(6)} · features ${featuresDelta.toFixed(8)} · runtime only ${runtimeDelta.toFixed(8)} · full input + runtime ${modelDelta.toFixed(6)} normalized`);
    } catch(error) { setParity(String(error)); } finally { await session?.release(); }
  }

  function download() {
    const data = stats.current;
    const url = URL.createObjectURL(new Blob([JSON.stringify({
      modelLabel,inversion,filter,grid,regions,directional,directions,records:directional || measureOnly ? [] : records,
      camera:cameraInfo.current,startupMs:startupMs.current,reactCommitMs:reactCommits.current,
      measuredFrames:data.frames, trackingAvailability: data.frames ? data.accepted/data.frames : null,
      fps:telemetry.fps, webcamFps:telemetry.webcamFps, inferenceMs:data.inferenceMs,
      pipelineMs:data.pipelineMs,landmarkMs:data.landmarkMs,featureAndPreviewMs:data.featureAndPreviewMs,jitterPx:data.jitterPx,
      recoveryMs:data.recoveryMs, targetErrors:data.targetErrors, vertical, verticalReport, verticalSamples:verticalSamples.current,
      quickVertical, localYPreview:showLocalVerticalFit, frames:traceRows.current, measureOnly, applyOverrides,
      cropAndImageFeaturesMs:data.cropAndImageFeaturesMs, previewPaintMs:data.previewPaintMs, featureMs:data.featureMs,
      ninePointMetrics: summariseTrace(),
    },null,2)],{type:'application/json'}));
    const anchor = Object.assign(document.createElement('a'),{href:url,download:'eyecontrol-live-lab.json'});
    anchor.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  function summariseTrace() {
    const rows = traceRows.current;
    if (!rows.length) return null;
    const percentile = (data:number[],q:number) => [...data].sort((a,b)=>a-b)[Math.ceil(data.length*q)-1] ?? null;
    const median = (data:number[])=>percentile(data,.5);
    const perTarget = nineTargets.map((target,index)=>{
      const points = rows.filter(row=>row.target===index);
      return {target,frames:points.length,x:median(points.map(row=>row.filtered.x)),
        y:median(points.map(row=>row.filtered.y)),
        biasX:median(points.map(row=>row.filtered.x-row.expected.x)),biasY:median(points.map(row=>row.filtered.y-row.expected.y))};
    });
    const ordered = (axis:'x'|'y',a:number,b:number,c:number) => {
      const [low,mid,high] = [perTarget[a][axis],perTarget[b][axis],perTarget[c][axis]];
      return low===null || mid===null || high===null ? null : low<mid && mid<high;
    };
    const distances = rows.map(row=>Math.hypot(row.filtered.x-row.expected.x,row.filtered.y-row.expected.y));
    const steps = rows.slice(1).flatMap((row,i)=>row.target===rows[i].target && row.timestamp-rows[i].timestamp<=400 ?
      [Math.hypot(row.filtered.x-rows[i].filtered.x,row.filtered.y-rows[i].filtered.y)] : []);
    return {frames:rows.length, mean:distances.reduce((sum,n)=>sum+n,0)/distances.length,
      median:median(distances),p90:percentile(distances,.9),max:Math.max(...distances),
      absoluteX:median(rows.map(row=>Math.abs(row.filtered.x-row.expected.x))),
      absoluteY:median(rows.map(row=>Math.abs(row.filtered.y-row.expected.y))), stationaryJitter:median(steps),
      horizontalOrder:[ordered('x',0,1,2),ordered('x',3,4,5),ordered('x',6,7,8)],
      verticalOrder:[ordered('y',0,3,6),ordered('y',1,4,7),ordered('y',2,5,8)],perTarget};
  }

  const quickVerticalStatus = () => {
    const [up, center, down] = quickVertical?.map(item => item.y) ?? [];
    if (up == null || center == null || down == null) return 'Direction unavailable';
    if (up >= center || center >= down) return 'Y ordering is incorrect';
    const minimumStep = window.innerHeight * 0.057;
    return Math.min(center-up, down-center) < minimumStep
      ? 'Y is ordered, but at least one movement is too small' : 'Y increases down the screen with measurable separation';
  };
  const nineSummary = rawProbe && !runningProtocol.current ? summariseTrace() : null;

  return <Profiler id="gaze-lab" onRender={recordReactCommit}><main style={{maxWidth:1100,margin:'auto',padding:20,display:'grid',gap:14}}>
    <a href="/">← Main EyeControl website</a>
    <h1>{rawProbe ? 'Raw gaze verification' : 'Local gaze evaluation'}</h1>
    <p>Research mode. Webcam frames stay on this device. {rawProbe
      ? 'Targets are passive measurement prompts only. This mode has no selection, click, scroll, blink, backend, or extension actions.'
      : 'The targets record trial outcomes and do not control other websites.'}</p>
    <p>Eye previews show the direct MediaPipe centre as an amber ring and the iris-boundary centroid as a blue dot. The corner-relative trace is diagnostic only; the production feature/model remains unchanged.</p>
    <div style={{display:'flex',flexWrap:'wrap',gap:12}}>
      <label>Model <select value={mode} onChange={e=>{stop();setActive(false);setPrompt(null);setState('Press Start camera');setMode(e.target.value as Mode);}}>
        <option value="personal">Current personal Ridge</option><option value="general">Full-dataset Ridge · research only</option><option value="neural">Fold 3 ONNX neural · research only</option>
        <option value="ensemble">Four-fold neural ensemble · research only</option>
      </select></label>
      {rawProbe && <span>Neural models need no Ridge calibration and map predictions directly to this viewport.</span>}
      <label>Format <select disabled={active || mode === 'ensemble'} value={mode === 'ensemble' ? 'multi-fp32.onnx' : format} onChange={e=>setFormat(e.target.value)}>
        <option value="multi-fp32.onnx">ONNX FP32</option><option value="multi-optimized.onnx">Optimized ONNX</option><option value="multi-linear-int8.onnx">Linear INT8 ONNX</option>
      </select></label>
      <label>Filter <select disabled={active} value={filter} onChange={e=>setFilter(e.target.value as Filter)}>
        <option value="raw">Raw</option><option value="one-euro">One Euro</option>
        {!rawProbe && <><option value="adaptive">Adaptive EMA</option><option value="hysteresis">Spatial hysteresis</option><option value="region">Target-region snap</option></>}
      </select></label>
      {!rawProbe && <><label>Grid <select disabled={active} value={grid} onChange={e=>setGrid(Number(e.target.value))}>
        <option value="2">2 × 2</option><option value="3">3 × 3</option><option value="4">4 × 4</option>
      </select></label>
      <label><input type="checkbox" checked={directional} disabled={active} onChange={e=>{setDirectional(e.target.checked);setVertical(false);}}/> Direction check</label>
      <label><input type="checkbox" checked={vertical} disabled={active} onChange={e=>{setVertical(e.target.checked);setDirectional(false);}}/> Vertical check</label>
      <label>Stabilisation regions <select value={regions} disabled={active} onChange={e=>setRegions(e.target.value === 'targets' ? 'targets' : Number(e.target.value) as 2 | 3 | 4)}>
        <option value="targets">Interactive targets</option><option value="2">2 × 2</option><option value="3">3 × 3</option><option value="4">4 × 4</option>
      </select></label>
      <label><input type="checkbox" checked={overlay} onChange={e=>setOverlay(e.target.checked)}/> Grid overlay</label></>}
      {rawProbe && <>
        <label><input type="checkbox" checked={vertical} disabled={active} onChange={e=>setVertical(e.target.checked)}/> Vertical eye test</label>
        <label><input type="checkbox" checked={applyOverrides} disabled={active} onChange={e=>setApplyOverrides(e.target.checked)}/> Apply saved direction overrides</label>
      </>}
      <button onClick={()=>void start()} disabled={active || state.startsWith('Loading')}>Start camera</button>
      <button onClick={()=>{stop();setActive(false);setPrompt(null);setState('Camera stopped');}}>Stop camera</button>
    </div>
    {(vertical || rawProbe) && mode === 'personal' && <label>{rawProbe ? 'Historical Ridge JSON (optional)' : 'Calibration JSON for diagnostics'} <input type="file" accept=".json" disabled={active}
      onChange={async e=>{
        setDiagnosticCalibration(undefined);
        const file = e.target.files?.[0];
        if (!file) { setImportStatus(''); return; }
        try {
          const data = JSON.parse(await file.text());
          const calibration = (data.calibrationResult ?? data) as CalibrationResult;
          if (!new GazeModel().deserialize(calibration)) throw new Error('Incompatible calibration');
          setDiagnosticCalibration(calibration);
          setImportStatus('Loaded locally for this diagnostic.');
        } catch { setImportStatus('Could not read a compatible EyeControl calibration.'); }
      }}/>{importStatus}</label>}
    <div style={{display:'flex',alignItems:'center',gap:8}}>
      <video ref={video} muted playsInline style={{width:160,background:'#172333'}}/>
      <canvas ref={left} width={64} height={40} style={{width:96}} aria-label="Anatomical left eye"/>
      <canvas ref={right} width={64} height={40} style={{width:96}} aria-label="Anatomical right eye"/>
      <div>{state} · {modelLabel}<br/>{telemetry.webcamFps?.toFixed(1) ?? '—'} camera video FPS · {telemetry.fps.toFixed(1)} processed FPS · {telemetry.age?.toFixed(1) ?? telemetry.latency.toFixed(1)} ms capture-to-prediction age<br/>
        {telemetry.camera && `Camera ${telemetry.camera.width}×${telemetry.camera.height} · getUserMedia ${telemetry.camera.acquisitionMs.toFixed(0)} ms · track rate ${telemetry.camera.configuredFps ?? 'unknown'} FPS`}<br/>
        {mode === 'personal' && <>Website overrides · Horizontal {inversion.x ? 'inverted' : 'normal'} · Vertical {inversion.y ? 'inverted' : 'normal'}<br/></>}
        {rawProbe && <>{telemetry.model && `Raw normalized ${telemetry.model.x.toFixed(3)}, ${telemetry.model.y.toFixed(3)} · `}
          {telemetry.timestamp !== undefined && `Frame time ${telemetry.timestamp.toFixed(1)} ms · callback-to-result ${telemetry.age?.toFixed(1)} ms`}<br/>
          {telemetry.stages && `Startup ms · model ${telemetry.stages.modelLoad.toFixed(0)} · FaceLandmarker ${telemetry.stages.landmarkerLoad.toFixed(0)}<br/>p50 per-frame ms · FaceLandmarker ${telemetry.stages.landmark.toFixed(1)} · eye crop + image features ${telemetry.stages.crop.toFixed(1)} · preview canvas paint ${telemetry.stages.preview.toFixed(1)} · numeric features ${telemetry.stages.feature.toFixed(1)} · ONNX/Ridge prediction ${telemetry.stages.inference.toFixed(1)} · callback pipeline ${telemetry.stages.callback.toFixed(1)} · React commit ${telemetry.stages.reactCommit.toFixed(1)}`}<br/>
          {telemetry.iris?.map((p,i)=>`${i ? 'Right' : 'Left'} iris ${p.x.toFixed(3)}, ${p.y.toFixed(3)}`).join(' · ')}<br/></>}
        {telemetry.vertical && <>Iris Y · camera {telemetry.vertical.cameraY.toFixed(4)} · ring {telemetry.vertical.ringY.toFixed(4)} · eyelid-normalized {telemetry.vertical.lidY.toFixed(4)} · corner-relative (+0.5 display offset) {telemetry.vertical.cornerY.toFixed(4)}<br/>
          Eye openness {telemetry.vertical.openness.toFixed(3)} · head pitch {telemetry.vertical.pitchDeg.toFixed(1)}° · model Y {telemetry.vertical.modelY.toFixed(3)} · filtered Y {telemetry.vertical.filteredY.toFixed(3)}<br/></>}
        {telemetry.reason ? `Rejected: ${telemetry.reason}` : 'Tracking quality gate passed'}{!rawProbe && ` · ${Math.round(meter*100)}% dwell`}<br/>
        {!rawProbe && `Region ${visibleRegion === null ? 'none' : visibleRegion+1} · `}Mapped {telemetry.raw ? `${Math.round(telemetry.raw.x)}, ${Math.round(telemetry.raw.y)}` : '—'} · Filtered {telemetry.filtered ? `${Math.round(telemetry.filtered.x)}, ${Math.round(telemetry.filtered.y)}` : '—'}
        {rawProbe && <><br/>Blue cursor {telemetry.filtered &&
          telemetry.filtered.x>=0 && telemetry.filtered.x<=innerWidth && telemetry.filtered.y>=0 && telemetry.filtered.y<=innerHeight
          ? `${Math.round(telemetry.filtered.x)}, ${Math.round(telemetry.filtered.y)}` : 'outside viewport or no fresh prediction'}</>}</div>
    </div>
    {vertical && <section aria-label="Live vertical iris movement graph" style={{border:'1px solid #d8e2ea',borderRadius:10,padding:12,background:'#f6f9fc'}}>
      <strong>Live vertical iris movement · newest at right</strong>
      <svg viewBox="0 0 320 96" role="img" aria-label="Recent raw, boundary-centre, eyelid-normalized and corner-relative vertical iris traces" style={{width:'100%',height:130,display:'block',marginTop:6}}>
        {[.25,.5,.75].map(v=><line key={v} x1="0" x2="320" y1={8+v*80} y2={8+v*80} stroke="#d7e0e8" strokeDasharray="3 4"/>)}
        {(['camera','ring','lid','corner'] as const).map((key,index)=>{
          const path=verticalTrace.map((point,i)=>`${i?'L':'M'} ${(i/Math.max(1,verticalTrace.length-1))*320} ${8+Math.max(0,Math.min(1,point[key]))*80}`).join(' ');
          return <path key={key} d={path} fill="none" stroke={['#e76f51','#168ec2','#7257a6','#29936e'][index]} strokeWidth="2"/>;
        })}
      </svg>
      <div style={{display:'flex',flexWrap:'wrap',gap:'6px 14px',fontSize:12}}>
        <span style={{color:'#c34e32'}}>● Raw camera iris Y</span><span style={{color:'#087da8'}}>● Boundary-centre Y</span>
        <span style={{color:'#654590'}}>● Eyelid-normalized Y</span><span style={{color:'#247b5b'}}>● Corner-relative Y (+0.5 display offset)</span>
      </div>
      <small>Image Y increases downward. The corner-relative series is an alternative measurement for comparison only; it does not control the cursor.</small>
    </section>}
    <div style={{display:'flex',gap:8}}>
      {vertical && active && localVerticalFit.current && <label><input type="checkbox" checked={showLocalVerticalFit}
        disabled={runningProtocol.current} onChange={e=>{
          useLocalVerticalFit.current = e.target.checked;
          setShowLocalVerticalFit(e.target.checked);
          euro.current.reset();
          previous.current = null;
        }}/> Preview held-out-tested Y fit</label>}
      {vertical && <button onClick={()=>startProtocol(true)} disabled={!active || runningProtocol.current}>Start UP / CENTER / DOWN</button>}
      <button onClick={()=>startProtocol()} disabled={!active || runningProtocol.current}>{vertical ? 'Run full vertical evaluation' : rawProbe && measureOnly ? 'Start nine-point check' : 'Start target trial'}</button>
      <button onClick={download} disabled={!records.length && !verticalSamples.current.length && !quickVertical}>Save results</button>
      <button onClick={()=>void checkParity()} disabled={active}>Check browser / Python parity</button>
    </div>
    {parity && <output>{parity}</output>}
    {nineSummary && <p>{nineSummary.frames} valid frames · median {nineSummary.median?.toFixed(1)} px ·
      P90 {nineSummary.p90?.toFixed(1)} px · median absolute X {nineSummary.absoluteX?.toFixed(1)} px · Y {nineSummary.absoluteY?.toFixed(1)} px<br/>
      Ordered horizontal rows {nineSummary.horizontalOrder.filter(Boolean).length}/3 ·
      ordered vertical columns {nineSummary.verticalOrder.filter(Boolean).length}/3</p>}
    {vertical && <p>Keep a comfortable, steady head position and move only your eyes between the targets. Let your eyelids remain natural; a caregiver can help position the screen if needed.</p>}
    <p>{prompt !== null ? `Look at ${rawProbe ? vertical ? verticalTargets[prompt].label : nineTargets[prompt] : vertical ? verticalTargets[prompt].label : directional ? directionTargets[prompt] : `target ${prompt+1}`}` : trial.current ? 'Look between the targets without selecting' : 'Wait for the next target prompt.'}</p>
    {vertical && quickVertical && <p>{quickVertical.map((item,index)=>
      `${['UP','CENTER','DOWN'][index]} ${item.y === null ? 'insufficient samples' : `${Math.round(item.y)} px`}`).join(' · ')}
      {' · '}{quickVerticalStatus()}</p>}
    {verticalReport && vertical && <p>Held-out mean Y error {verticalReport.before.toFixed(1)} px with the selected model,
      {' '}{verticalReport.after.toFixed(1)} px with the local Y-only fit ({verticalReport.kind}).
      {' '}Held-out Y ordering {verticalReport.ordered ? 'correct' : 'incorrect'}. Diagnostic fit only.
      <br/>Raw mean Y by target {verticalReport.rawCentersY.map((value,index)=>
        `${verticalTargets[index].label} ${Math.round(value)} px`).join(' · ')}</p>}
    {directional && directions && <p>{Object.entries(directions).map(([name,result]) =>
      `${name}: ${result === null ? 'pending or insufficient data' : `${result.status} (${Math.round(result.signedExpectedPx)} px)`}`).join(' · ')}</p>}
    {vertical ? verticalTargets.map((target,i)=><button key={target.label} ref={el=>{targets.current[i]=el;}}
      type="button" tabIndex={-1} style={{position:'fixed',left:'50%',top:`${target.y*100}%`,transform:'translate(-50%,-50%)',
        pointerEvents:'none',zIndex:2,visibility:prompt===i?'visible':'hidden',background:'#14608c',color:'white'}}>{target.label}</button>)
    : <div style={{display:'grid',gridTemplateColumns:`repeat(${directional ? 3 : grid},1fr)`,gap:14}}>
      {Array.from({length:directional ? directionTargets.length : grid*grid},(_,i)=><button type="button" key={i} ref={el=>{targets.current[i]=el;}}
        style={{minHeight:76,outline:overlay && regions === 'targets' && visibleRegion===i?'3px solid #29a9ff':undefined,
          ...(rawProbe ? {position:'fixed' as const,left:`${15+35*(i%3)}%`,top:`${16+34*Math.floor(i/3)}%`,
            transform:'translate(-50%,-50%)',width:115,minHeight:38,zIndex:2,visibility:prompt===i?'visible' as const:'hidden' as const,pointerEvents:'none' as const} : {}),
          gridArea:directional ? directionPositions[i] : undefined,
          background:prompt===i?'#14608c':undefined,color:prompt===i?'white':undefined}}
        aria-label={`${rawProbe ? nineTargets[i] : directional ? directionTargets[i] : `Target ${i+1}`}${prompt===i?', intended':''}`}>{rawProbe ? nineTargets[i] : directional ? directionTargets[i] : i+1}</button>)}
    </div>}
    {!directional && !vertical && !measureOnly && <p>Correct {records.filter(r=>r.outcome==='correct').length} · missed {records.filter(r=>r.outcome==='missed').length} · incorrect {records.filter(r=>r.outcome==='incorrect').length} · accidental {records.filter(r=>r.outcome==='accidental').length}</p>}
    {overlay && regions !== 'targets' && <div aria-hidden="true" style={{position:'fixed',inset:0,pointerEvents:'none',
      display:'grid',gridTemplateColumns:`repeat(${regions},1fr)`,gridTemplateRows:`repeat(${regions},1fr)`}}>
      {Array.from({length:regions*regions},(_,i)=><div key={i} style={{border:'1px solid #29a9ff66',
        background:i===visibleRegion?'#29a9ff22':undefined}}/>)}
    </div>}
    {telemetry.raw && <span aria-hidden="true" style={{pointerEvents:'none',position:'fixed',left:telemetry.raw.x-3,top:telemetry.raw.y-3,width:6,height:6,borderRadius:'50%',background:'#f8b857'}}/>}
    {telemetry.filtered && <svg aria-hidden="true" width="36" height="36" style={{pointerEvents:'none',position:'fixed',left:telemetry.filtered.x-18,top:telemetry.filtered.y-18}}>
      <circle cx="18" cy="18" r="14" fill="none" stroke="#43728a" strokeWidth="2"/>
      <circle cx="18" cy="18" r="14" fill="none" stroke="#0096ff" strokeWidth="4"
        strokeDasharray={88} strokeDashoffset={88*(1-meter)} transform="rotate(-90 18 18)"/>
    </svg>}
  </main></Profiler>;
}
