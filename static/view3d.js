// 3D viewport controller for VDriSafe (three.js 0.160, vendored importmap).
// Main modes: 'dashcam3d' (driver seat, default) | 'orbit360' (shared 360° orbit seeing ego) | '4d' (3D + future fading ghosts + conflict beacon).
// Legacy LiDAR point-cloud mode ('lidar') is strictly disabled in the 3 main modes and exposed only via the "Thêm" menu.
// Coordinate frame inside egoRoot: +x right, +y up, +z forward (metres); world mirrors x so +x appears on screen right.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { COLORS as K, gapToEgo } from './symbols.js';
import {
  Scene3D,
  SCENE_COLORS,
  EGO_DIMS,
  toLocalOfPose,
  computeStopDistanceM,
  findNearestMovingActor,
} from './scene3d.js';

const CLS_VI = {
  car: 'ô tô',
  motorcycle: 'xe máy',
  person: 'người đi bộ',
  truck: 'xe tải',
  bus: 'xe buýt',
  bicycle: 'xe đạp',
  tricycle: 'xe ba bánh',
  ambulance: 'xe cấp cứu',
  hazard: 'chướng ngại vật',
};
export const clsVi = (c) => CLS_VI[c] || c;
export const VIEW_MODES = ['dashcam3d', 'orbit360', '4d', 'lidar'];

const EGO = EGO_DIMS;

// Scene palette kept backwards-compatible for legends and status badges.
export const SC = {
  bg: SCENE_COLORS.sky,
  lidarBg: '#1b1f24',
  grid: '#262b32',
  ring: '#363c45',
  ego: SCENE_COLORS.egoSolid,
  actor: '#c6cbd2',
  parked: SCENE_COLORS.parked,
  hidden: SCENE_COLORS.hidden,
  lane: '#4d555f',
  laneDash: '#3c434c',
  red: SCENE_COLORS.red,
  amber: SCENE_COLORS.amber,
  green: SCENE_COLORS.green,
  trail: SCENE_COLORS.trail,
};

/** Compute vertical FOV for Dashcam 3D so horizontal coverage stays wide (~94° target) even in tall split/portrait viewports. */
export function computeDashcamFov(aspect, targetHFovDeg = 94) {
  const asp = Math.max(0.45, Math.min(3.0, Number.isFinite(aspect) && aspect > 0 ? aspect : 1));
  const halfH = (targetHFovDeg * Math.PI) / 360;
  const vRad = 2 * Math.atan(Math.tan(halfH) / asp);
  const vDeg = (vRad * 180) / Math.PI;
  return Math.max(58, Math.min(88, vDeg));
}

/** Preset cameras in ego coordinates (+x right, +y up, +z forward; metres). */
export const PRESETS = {
  // Wide windshield/hood-clear dashcam position: keeps 2.0-5.0 m cut-in actors (e.g. motorbike #230) squarely inside frame.
  dashcam3d: { label: 'Dashcam 3D', short: 'Dashcam', pos: [0, 1.65, -1.25], tgt: [0, 0.85, 22], fov: 76 },
  orbit360: { label: '360° 3D', short: '360°', pos: [-7, 9.5, -12.5], tgt: [0, 0.8, 10], fov: 48 },
  '4d': { label: '4D', short: '4D', pos: [-11, 13.5, -15], tgt: [0, 0.6, 15], fov: 48 },
  default: { label: 'Mặc định', pos: [-7, 9.5, -12.5], tgt: [0, 0.8, 10], fov: 48 },
  top: { key: '1', label: 'Từ trên xuống', short: 'Trên', pos: [0, 56, 13.6], tgt: [0, 0, 14], fov: 48 },
  chase: { key: '2', label: 'Sau xe', short: 'Sau', pos: [0, 5.2, -12.5], tgt: [0, 1.1, 14], fov: 48 },
  left: { key: '3', label: 'Bên trái', short: 'Trái', pos: [-22, 8.5, 6], tgt: [0, 0, 6], fov: 48 },
  right: { key: '4', label: 'Bên phải', short: 'Phải', pos: [22, 8.5, 6], tgt: [0, 0, 6], fov: 48 },
  diag: { key: '5', label: 'Chéo 45°', short: 'Chéo', pos: [-16, 14, -13], tgt: [0, 0, 10], fov: 48 },
  driver: { key: '6', label: 'Góc người lái', short: 'Lái', pos: [0, 1.65, -1.25], tgt: [0, 0.85, 22], fov: 76 },
};

const LS_KEY = 'hsgd.view3d';

function boxEdges(c, d, yaw) {
  const [w, h, l] = d, s = Math.sin(yaw), co = Math.cos(yaw);
  const pts = [];
  for (const yy of [-h / 2, h / 2]) {
    for (const [a, b] of [[-1, -1], [-1, 1], [1, 1], [1, -1]]) {
      const lx = a * w / 2, lz = b * l / 2;
      pts.push([c[0] + lx * co + lz * s, c[1] + yy, c[2] - lx * s + lz * co]);
    }
  }
  const E = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  const out = [];
  for (const [i, j] of E) out.push(...pts[i], ...pts[j]);
  return out;
}

const easeOut = (x) => 1 - Math.pow(1 - x, 3);

export class View3D {
  constructor(host, labelsEl, opts = {}) {
    this.host = host;
    this.labelsEl = labelsEl;
    if (labelsEl && labelsEl.parentElement !== host) host.appendChild(labelsEl);

    this.active = opts.active !== false;
    this.viewMode = opts.viewMode || 'dashcam3d';
    this.maxDpr = opts.maxDpr || 1.5;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: !!opts.preserveDrawingBuffer,
    });
    this.renderer.setPixelRatio(Math.min(this.maxDpr, window.devicePixelRatio || 1));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(new THREE.Color(SC.bg));
    host.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(76, 1, 0.15, 360);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.minDistance = 1.8;
    this.controls.maxDistance = 160;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.autoRotateSpeed = 2.0;

    this._syncingTwin = false;
    this.twin = null;
    this.controls.addEventListener('change', () => {
      if (this._syncingTwin) return;
      this._userMoved();
      this._syncToTwin();
      this.render();
    });
    this.controls.addEventListener('start', () => { this.tween = null; });

    this.world = new THREE.Group();
    this.world.scale.set(-1, 1, 1);
    this.scene.add(this.world);

    this.egoRoot = new THREE.Group();
    this.world.add(this.egoRoot);

    this.scene3d = new Scene3D(this.scene, this.egoRoot);
    this.scene3d.onAssetReady = () => this.render();

    // Legacy LiDAR point-cloud & wireframe group (strictly hidden in dashcam3d / orbit360 / 4d)
    this.lidarGroup = new THREE.Group();
    this.lidarGroup.visible = false;
    this.egoRoot.add(this.lidarGroup);
    this.ptSize = 2;
    this.trailW = 0.12;
    this._initLidarLayers();

    // State
    this.labels = [];
    this.telemetry = { stopDistM: 0, stopZoneIntruded: false, nearestMoving: null, nearestForward: null, activeSpeedMps: 0 };
    this.follow = 'ego';
    this.frameMode = 'follow';
    this.autoOrbit = false;
    this.anchor = null;
    this.tween = null;
    this.dur = 380;
    this.preset = this.viewMode;
    this.onChange = null;
    this.onTelemetry = null;
    this._raf = null;
    this._lastTs = 0;
    this._dirtyColors = false;
    this._lastFrameArgs = null;
    this._threatActor = null;
    this._split = { enabled: false, ratio: 0.5, altOpt: null };
    this._savedOrbit = null;

    this.setViewMode(this.viewMode, true);
    this.renderer.domElement.addEventListener('dblclick', (e) => this._dbl(e));
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(host);
    this.resize();
  }

  _mat(color, opts = {}) { return new THREE.LineBasicMaterial({ color: new THREE.Color(color), ...opts }); }

  _initLidarLayers() {
    const g = new THREE.Group();
    this.ringMat = this._mat(SC.ring);
    for (const r of [15, 40, 60]) {
      const pts = [];
      for (let a = -Math.PI * 0.62; a <= Math.PI * 0.62 + 1e-6; a += Math.PI / 90) {
        pts.push(new THREE.Vector3(r * Math.sin(a), 0, r * Math.cos(a)));
      }
      g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), this.ringMat));
    }
    this.gridMat = this._mat(SC.grid);
    const gp = [];
    for (let z = -20; z <= 60; z += 10) gp.push(-24, 0, z, 24, 0, z);
    for (let x = -20; x <= 20; x += 10) gp.push(x, 0, -20, x, 0, 60);
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(gp, 3));
    g.add(new THREE.LineSegments(gg, this.gridMat));
    this.lidarGroup.add(g);
    this.ringLabels = [15, 40, 60].map((r) => ({ p: new THREE.Vector3(0, 0, r), html: `${r} m`, cls: 'ring', priority: 6 }));

    const eg = new THREE.BufferGeometry();
    const e = boxEdges([0, EGO.h / 2, 0], [EGO.w, EGO.h, EGO.l], 0);
    e.push(0, EGO.h, EGO.l / 2 - 0.6, 0, EGO.h, EGO.l / 2 + 0.4);
    eg.setAttribute('position', new THREE.Float32BufferAttribute(e, 3));
    this.ego = new THREE.LineSegments(eg, this._mat(SC.ego));
    this.lidarGroup.add(this.ego);

    this.points = new THREE.Points(
      new THREE.BufferGeometry(),
      new THREE.PointsMaterial({ size: 2.2, sizeAttenuation: false, vertexColors: true }),
    );
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.lidarGroup.add(this.points);

    const mk = (color, dashed = false) => {
      const m = dashed
        ? new THREE.LineDashedMaterial({ color: new THREE.Color(color), dashSize: 0.35, gapSize: 0.25 })
        : this._mat(color);
      const o = new THREE.LineSegments(new THREE.BufferGeometry(), m);
      o.frustumCulled = false;
      this.lidarGroup.add(o);
      return o;
    };
    this.boxSeen = mk(SC.actor);
    this.boxParked = mk(SC.parked);
    this.boxFocus = mk('#ffffff');
    this.boxHot = mk(SC.red);
    this.boxHidden = mk(SC.hidden, true);
    this.boxGhost = mk(SC.ego);
    this.boxHandled = mk(SC.ego);
    this.boxHandledMesh = new THREE.Mesh(
      new THREE.BoxGeometry(EGO.w, EGO.h, EGO.l),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(SC.ego), transparent: true, opacity: 0.28, depthWrite: false }),
    );
    this.boxHandledMesh.visible = false;
    this.lidarGroup.add(this.boxHandledMesh);
    this.lineRed = mk(SC.red);
    this.planLine = mk(SC.ego);
    this.laneSolid = mk(SC.lane);
    this.laneDash = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({ color: new THREE.Color(SC.laneDash), dashSize: 1.2, gapSize: 1.0 }),
    );
    this.laneDash.frustumCulled = false;
    this.lidarGroup.add(this.laneDash);
    this.corr = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      new THREE.LineDashedMaterial({ color: new THREE.Color(SC.ego), dashSize: 0.6, gapSize: 0.45 }),
    );
    this.corr.frustumCulled = false;
    this.lidarGroup.add(this.corr);
    this.trails = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(SC.trail), side: THREE.DoubleSide, transparent: true, opacity: 0.55 }),
    );
    this.trails.frustumCulled = false;
    this.lidarGroup.add(this.trails);
    this.band = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(SC.amber), side: THREE.DoubleSide, transparent: true, opacity: 0.16, depthWrite: false }),
    );
    this.band.frustumCulled = false;
    this.lidarGroup.add(this.band);
  }

  setTheme() {
    this.renderer.setClearColor(new THREE.Color(this.viewMode === 'lidar' ? SC.lidarBg : SC.bg));
    if (this.viewMode === 'lidar') this._dirtyColors = true;
    this.render();
  }

  /** Pause or resume WebGL rendering (mobile portrait pauses column B so only 1 renderer runs). */
  setActive(on) {
    this.active = !!on;
    if (this.active) {
      this.resize();
      this.render();
    } else if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = null;
    }
  }

  /** Pre-build road geometry once per episode. */
  setRoad(road, frames) {
    this.scene3d.setRoad(road, frames);
    this.render();
  }

  _updateCameraFov() {
    const targetFov = this.viewMode === 'dashcam3d' ? computeDashcamFov(this.camera.aspect) : 48;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov = targetFov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Switch view mode: 'dashcam3d' | 'orbit360' | '4d' | 'lidar'. */
  setViewMode(mode, instant = false) {
    if (!VIEW_MODES.includes(mode)) mode = 'dashcam3d';
    const prev = this.viewMode;
    if (prev !== 'dashcam3d' && mode === 'dashcam3d') {
      this._savedOrbit = { pos: this.camera.position.clone(), tgt: this.controls.target.clone() };
    }
    this.viewMode = mode;
    const isLidar = mode === 'lidar';
    const isDash = mode === 'dashcam3d';

    this.scene3d.setMode(mode);
    this.lidarGroup.visible = isLidar;
    this.points.visible = isLidar;
    this.scene.fog = isLidar ? null : this.scene3d.meshFog;
    this.renderer.setClearColor(new THREE.Color(isLidar ? SC.lidarBg : SC.bg));
    this.controls.enabled = !isDash;

    this._updateCameraFov();

    if (isDash) {
      this.tween = null;
      this.autoOrbit = false;
      this.controls.autoRotate = false;
      this.preset = 'dashcam3d';
      this._positionDriverCamera(this._activeDriverPose());
    } else if (mode === '4d') {
      this.setPreset('4d', instant);
    } else if (mode === 'orbit360') {
      if (prev === 'dashcam3d' && this._savedOrbit && !instant) {
        this._flyTo(this._savedOrbit.pos, this._savedOrbit.tgt, this.dur);
        this.preset = 'orbit360';
      } else {
        this.setPreset('orbit360', instant);
      }
    } else {
      this._dirtyColors = true;
      if (prev === 'dashcam3d') this.setPreset('default', instant);
    }

    if (this._lastFrameArgs) {
      this.setFrame(this._lastFrameArgs.frame, this._lastFrameArgs.row, this._lastFrameArgs.opt);
    } else {
      this.render();
    }
    if (this.onChange) this.onChange(this.state());
  }

  /** Enable or update mobile single-canvas drag-split comparison (left = recorded, right = handled). */
  setSplitCompare(enabled, ratio = 0.5, altOpt = null) {
    this._split.enabled = !!enabled;
    this._split.ratio = Math.max(0.15, Math.min(0.85, ratio));
    if (altOpt !== undefined) this._split.altOpt = altOpt;
    this.render();
  }

  /** Bidirectional twin orbit link: dragging either column rotates both in lockstep in 360° 3D / 4D / LiDAR. */
  linkTwin(other) {
    if (!other || other === this) return;
    this.twin = other;
    other.twin = this;
    this.maxDpr = 1.5;
    other.maxDpr = 1.5;
    this.renderer.setPixelRatio(Math.min(this.maxDpr, window.devicePixelRatio || 1));
    other.renderer.setPixelRatio(Math.min(other.maxDpr, window.devicePixelRatio || 1));
    this._syncToTwin();
  }

  _syncToTwin() {
    if (!this.twin || this.viewMode === 'dashcam3d' || this.twin.viewMode === 'dashcam3d') return;
    if (!this.twin.active) return;
    const t = this.twin;
    t._syncingTwin = true;
    try {
      t.tween = null;
      t.camera.position.copy(this.camera.position);
      t.controls.target.copy(this.controls.target);
      t.camera.lookAt(t.controls.target);
      t.render();
    } finally {
      t._syncingTwin = false;
    }
  }

  // ---------------------------------------------------------------------------------------------- camera

  _toScene(v) { return this.egoRoot.localToWorld(new THREE.Vector3(v[0], v[1], v[2])); }

  _driverPoint(local, pose) {
    if (!pose) return this._toScene(local);
    const [hx, hz, hyaw] = pose, s = Math.sin(hyaw), co = Math.cos(hyaw);
    const [lx, ly, lz] = local;
    return this._toScene([hx + lx * co + lz * s, ly, hz - lx * s + lz * co]);
  }

  _activeDriverPose(optOverride) {
    const opt = optOverride || this._lastFrameArgs?.opt;
    return opt?.handled?.pose || null;
  }

  _positionDriverCamera(pose) {
    this.egoRoot.updateMatrixWorld(true);
    const P = PRESETS.dashcam3d;
    let tgtLocal = P.tgt;
    // Gentle glance bias (max +-10 deg) when an active nearby threat actor is near the horizontal edge of the windshield
    const ta = this._threatActor;
    if (ta && ta.c) {
      const [lx, lz] = toLocalOfPose(ta.c[0], ta.c[2], pose || [0, 0, 0]);
      const dzCam = lz - P.pos[2];
      if (dzCam > 0.6 && dzCam < 16) {
        const halfH = Math.atan(Math.tan((this.camera.fov * Math.PI) / 360) * (this.camera.aspect || 1));
        const ang = Math.atan2(lx - P.pos[0], dzCam);
        const margin = halfH * 0.68;
        if (Math.abs(ang) > margin) {
          const excess = Math.sign(ang) * Math.min(0.18, Math.abs(ang) - margin + 0.04);
          const dzTgt = P.tgt[2] - P.pos[2];
          tgtLocal = [P.tgt[0] + Math.tan(excess) * dzTgt, P.tgt[1], P.tgt[2]];
        }
      }
    }
    this.camera.position.copy(this._driverPoint(P.pos, pose));
    this.controls.target.copy(this._driverPoint(tgtLocal, pose));
    this.camera.lookAt(this.controls.target);
  }

  _flyTo(pos, tgt, dur = this.dur) {
    if (dur <= 0) {
      this.camera.position.copy(pos);
      this.controls.target.copy(tgt);
      this.controls.update();
      this._userMoved();
      this._syncToTwin();
      this.render();
      return;
    }
    this.tween = {
      t0: performance.now(),
      dur,
      p0: this.camera.position.clone(),
      q0: this.controls.target.clone(),
      p1: pos.clone(),
      q1: tgt.clone(),
    };
    this._kick();
  }

  setPreset(name, instant = false) {
    const P = PRESETS[name];
    if (!P) return;
    if (name === 'driver' || name === 'dashcam3d') {
      if (this.viewMode !== 'dashcam3d') this.setViewMode('dashcam3d', instant);
      return;
    }
    this.egoRoot.updateMatrixWorld(true);
    let pos = this._toScene(P.pos), tgt = this._toScene(P.tgt);
    const c = this._followPoint();
    if (c) {
      const d = c.clone().sub(tgt);
      pos.add(d);
      tgt.add(d);
    }
    this.preset = name;
    this._flyTo(pos, tgt, instant ? 0 : this.dur);
  }

  resetView(instant = false) {
    if (this.viewMode === 'dashcam3d') {
      this._positionDriverCamera(this._activeDriverPose());
      this.render();
      return;
    }
    if (this.frameMode === 'fixed' && this.egoPose) this._setAnchor(this.egoPose);
    this.follow = this.follow === 'threat' ? 'threat' : 'ego';
    this.setPreset(this.viewMode === '4d' ? '4d' : 'orbit360', instant);
  }

  rotate(dAz, dPol) {
    if (this.viewMode === 'dashcam3d') return;
    const off = this.camera.position.clone().sub(this.controls.target);
    const s = new THREE.Spherical().setFromVector3(off);
    s.theta += dAz;
    s.phi = Math.min(this.controls.maxPolarAngle, Math.max(0.05, s.phi + dPol));
    off.setFromSpherical(s);
    this.preset = null;
    this._flyTo(this.controls.target.clone().add(off), this.controls.target.clone(), Math.min(this.dur, 180));
  }

  zoom(f) {
    if (this.viewMode === 'dashcam3d') return;
    const off = this.camera.position.clone().sub(this.controls.target);
    const d = Math.min(this.controls.maxDistance, Math.max(this.controls.minDistance, off.length() * f));
    off.setLength(d);
    this.preset = null;
    this._flyTo(this.controls.target.clone().add(off), this.controls.target.clone(), Math.min(this.dur, 180));
  }

  pan(dx, dy) {
    if (this.viewMode === 'dashcam3d') return;
    const off = this.camera.position.clone().sub(this.controls.target);
    const d = off.length();
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    const mv = right.multiplyScalar(dx * d).add(up.multiplyScalar(dy * d));
    this.preset = null;
    this._flyTo(this.camera.position.clone().add(mv), this.controls.target.clone().add(mv), Math.min(this.dur, 180));
  }

  setFollow(f) {
    this.follow = f === 'threat' ? 'threat' : 'ego';
    if (this.viewMode !== 'dashcam3d') {
      if (this.follow === 'ego') {
        const tgt = this._toScene([0, 0.8, 10]);
        const d = tgt.clone().sub(this.controls.target);
        this._flyTo(this.camera.position.clone().add(d), tgt);
      } else {
        this._kick();
      }
    }
    this._userMoved();
  }

  setFrameMode(m) {
    this.frameMode = m === 'fixed' ? 'fixed' : 'follow';
    if (this.frameMode === 'fixed') {
      if (this.egoPose) this._setAnchor(this.egoPose);
    } else {
      this.anchor = null;
      this.egoRoot.position.set(0, 0, 0);
      this.egoRoot.rotation.set(0, 0, 0);
    }
    this._userMoved();
    this.render();
  }

  setAutoOrbit(on) {
    if (this.viewMode === 'dashcam3d') return;
    this.autoOrbit = !!on;
    this.controls.autoRotate = this.autoOrbit;
    this._userMoved();
    this._kick();
  }

  setDuration(ms) { this.dur = ms; }

  setDriverMirrors() {}

  getTelemetry() { return this.telemetry; }

  state() {
    const f = this.follow;
    return {
      viewMode: this.viewMode,
      follow: typeof f === 'object' ? 'actor' : f,
      actorId: typeof f === 'object' ? f.id : null,
      frameMode: this.frameMode,
      autoOrbit: this.autoOrbit,
      preset: this.preset,
      threatSeen: !!this._threatC,
      fixedOk: !!this.egoPose,
    };
  }

  _setAnchor(p) { this.anchor = { x: p.x, z: p.z, yaw: p.yaw }; this._applyFrame(); }

  _applyFrame() {
    if (this.frameMode !== 'fixed' || !this.anchor || !this.egoPose) return;
    const a = this.anchor, p = this.egoPose, s = Math.sin(-a.yaw), c = Math.cos(-a.yaw);
    const dx = p.x - a.x, dz = p.z - a.z;
    this.egoRoot.position.set(dx * c + dz * s, 0, -dx * s + dz * c);
    this.egoRoot.rotation.set(0, p.yaw - a.yaw, 0);
  }

  _followPoint() {
    if (this.follow === 'threat') return this._threatC || null;
    if (typeof this.follow === 'object') return this._actorC(this.follow.id);
    return null;
  }

  _actorC(id) {
    const a = (this.frame?.seen || []).find((x) => x.id === id) || (this.frame?.hidden || []).find((x) => x.id === id);
    return a ? this._toScene([a.c[0], a.c[1], a.c[2]]) : null;
  }

  _dbl(e) {
    if (this.viewMode === 'dashcam3d') return;
    const r = this.renderer.domElement.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = null, bd = 60;
    const v = new THREE.Vector3();
    for (const a of [...(this.frame?.seen || []), ...(this.showHidden ? this.frame?.hidden || [] : [])]) {
      v.set(a.c[0], a.c[1], a.c[2]);
      this.egoRoot.localToWorld(v);
      v.project(this.camera);
      if (v.z > 1) continue;
      const d = Math.hypot((v.x * 0.5 + 0.5) * r.width - mx, (-v.y * 0.5 + 0.5) * r.height - my);
      if (d < bd) { bd = d; best = a; }
    }
    if (!best) { this.setFollow('ego'); return; }
    this.follow = { id: best.id, label: `${clsVi(best.cls)} #${best.id}` };
    const c = this._toScene(best.c), d = c.clone().sub(this.controls.target);
    this._flyTo(this.camera.position.clone().add(d.clone().multiplyScalar(0.6)), c);
    this._userMoved();
  }

  _userMoved() {
    if (this.viewMode !== 'dashcam3d') {
      if (this._saveT) clearTimeout(this._saveT);
      this._saveT = setTimeout(() => {
        try {
          localStorage.setItem(LS_KEY, JSON.stringify({
            pos: this.camera.position.toArray(),
            tgt: this.controls.target.toArray(),
            follow: this.follow === 'threat' ? 'threat' : 'ego',
            frameMode: this.frameMode,
            preset: this.preset,
          }));
        } catch (_) { /* private mode */ }
      }, 400);
    }
    if (this.onChange) this.onChange(this.state());
  }

  // ---------------------------------------------------------------------------------------------- render loop

  _kick() {
    if (!this.active) return;
    if (!this._raf) this._raf = requestAnimationFrame((ts) => this._loop(ts));
  }

  render() { this._kick(); }

  _loop(ts) {
    this._raf = null;
    if (!this.active) return;
    const dt = this._lastTs ? Math.min(0.1, (ts - this._lastTs) / 1000) : 1 / 60;
    this._lastTs = ts;
    let moving = false;

    if (this.viewMode === 'dashcam3d') {
      this._positionDriverCamera(this._activeDriverPose());
    } else if (this.tween) {
      const T = this.tween, k = Math.min(1, (ts - T.t0) / T.dur), e = easeOut(Math.max(0, k));
      this.camera.position.lerpVectors(T.p0, T.p1, e);
      this.controls.target.lerpVectors(T.q0, T.q1, e);
      this._syncToTwin();
      if (k >= 1) { this.tween = null; this._userMoved(); } else moving = true;
    } else {
      const c = this._followPoint();
      if (c) {
        const d = c.sub(this.controls.target), L = d.length();
        if (L > 0.02) {
          const m = d.multiplyScalar(L > 25 ? 1 : 1 - Math.exp(-dt * 10));
          this.controls.target.add(m);
          this.camera.position.add(m);
          this._syncToTwin();
          moving = true;
        }
      }
    }

    if (this.viewMode !== 'dashcam3d') {
      if (this.autoOrbit && !this.tween) {
        this.controls.update(dt);
        this._syncToTwin();
        moving = true;
      } else {
        this.camera.lookAt(this.controls.target);
      }
    }

    if (this.viewMode === 'lidar' && this._dirtyColors) this._recolor();

    if (this._split.enabled && this._lastFrameArgs && this.viewMode !== 'lidar') {
      this._renderSplitPass();
    } else {
      this.renderer.setScissorTest(false);
      if (this.W && this.H) this.renderer.setViewport(0, 0, this.W, this.H);
      this.renderer.render(this.scene, this.camera);
      this._drawLabels();
    }

    if (moving) this._kick();
    else this._lastTs = 0;
  }

  /** Mobile portrait single-canvas split pass: left = recorded ego (Không can thiệp), right = handled ego (Có xử lý). */
  _renderSplitPass() {
    const W = this.W || this.host.clientWidth, H = this.H || this.host.clientHeight;
    if (!W || !H) return;
    const splitX = Math.max(1, Math.min(W - 1, Math.round(W * this._split.ratio)));
    const { frame, row, opt } = this._lastFrameArgs;
    const leftOpt = this._split.altOpt || { ...opt, handled: null, plan: null, showBothEgos: false, solidEgoPose: [0, 0, 0], ghostEgoPose: null };
    const rightOpt = opt;
    const isDash = this.viewMode === 'dashcam3d';

    this.renderer.setScissorTest(true);
    this.renderer.setViewport(0, 0, W, H);

    // Left pass: Không can thiệp
    this.scene3d.setSelfEgoHidden(isDash, isDash);
    const resL = this.scene3d.update(frame, row, leftOpt);
    this._threatActor = resL.threatActor || null;
    if (isDash) this._positionDriverCamera(null);
    this.renderer.setScissor(0, 0, splitX, H);
    this.renderer.render(this.scene, this.camera);

    // Right pass: Có xử lý
    this.scene3d.setSelfEgoHidden(isDash, !rightOpt.handled);
    const resR = this.scene3d.update(frame, row, rightOpt);
    this._threatActor = resR.threatActor || null;
    if (isDash) this._positionDriverCamera(rightOpt.handled?.pose || null);
    this.renderer.setScissor(splitX, 0, W - splitX, H);
    this.renderer.render(this.scene, this.camera);

    this.renderer.setScissorTest(false);
    this.labels = resR.labels;
    this.telemetry = resR.telemetry;
    this._splitTelemetry = { left: resL.telemetry, right: resR.telemetry };
    this._drawLabels(splitX);
  }

  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + 'px';
    this.renderer.domElement.style.height = h + 'px';
    this.camera.aspect = w / h;
    this._updateCameraFov();
    this.camera.updateProjectionMatrix();
    this.W = w;
    this.H = h;
    this.render();
  }

  setStyle({ ptSize, trailW }) {
    if (ptSize) { this.ptSize = ptSize; this.points.material.size = ptSize; }
    if (trailW) this.trailW = trailW;
  }

  setPoints(pc) {
    this.pc = pc && pc.n ? pc : null;
    if (this.viewMode !== 'lidar') return;
    this._dirtyColors = true;
    this.render();
  }

  _recolor() {
    this._dirtyColors = false;
    const geo = this.points.geometry, pc = this.pc;
    if (!pc) {
      if (geo.getAttribute('position')?.count) {
        geo.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
        geo.setAttribute('color', new THREE.Float32BufferAttribute([], 3));
      }
      this.ptStats = null;
      return;
    }
    const n = pc.n;
    if (!this._col || this._col.length < n * 3) this._col = new Float32Array(Math.ceil(n * 1.25) * 3);
    const col = this._col;
    const SWEEP_S = 0.12, CELL = 4, G0 = -80, NG = 40;
    const grid = new Map();
    for (const b0 of this.actorBoxes || []) {
      const s = Math.sin(b0.yaw), co = Math.cos(b0.yaw);
      const vx = b0.v ? b0.v[0] : 0, vz = b0.v ? b0.v[1] : 0;
      const sx = -(vx * co - vz * s) * SWEEP_S, sz = -(vx * s + vz * co) * SWEEP_S;
      const hx = b0.d[0] / 2 + 0.2, hz = b0.d[2] / 2 + 0.35;
      const b = {
        c: b0.c, threat: b0.threat, s, co,
        x0: -hx + Math.min(0, sx), x1: hx + Math.max(0, sx),
        z0: -hz + Math.min(0, sz), z1: hz + Math.max(0, sz),
        y0: b0.c[1] - b0.d[1] / 2 - 0.15, y1: b0.c[1] + b0.d[1] / 2 + 0.25,
        r: Math.hypot(b0.d[0], b0.d[2]) / 2 + 0.6 + Math.hypot(sx, sz),
      };
      const i0 = Math.floor((b.c[0] - b.r - G0) / CELL), i1 = Math.floor((b.c[0] + b.r - G0) / CELL);
      const j0 = Math.floor((b.c[2] - b.r - G0) / CELL), j1 = Math.floor((b.c[2] + b.r - G0) / CELL);
      for (let i = Math.max(0, i0); i <= Math.min(NG - 1, i1); i++) {
        for (let j = Math.max(0, j0); j <= Math.min(NG - 1, j1); j++) {
          const k = i * NG + j;
          const L = grid.get(k);
          if (L) L.push(b); else grid.set(k, [b]);
        }
      }
    }
    const st = { ground: 0, static: 0, actor: 0, threat: 0 };
    const xyz = pc.xyz, inten = pc.inten, vr = pc.vr || null;
    for (let i = 0; i < n; i++) {
      const x = xyz[i * 3], y = xyz[i * 3 + 1], z = xyz[i * 3 + 2];
      let hit = null;
      if (grid.size) {
        const gi = Math.floor((x - G0) / CELL), gj = Math.floor((z - G0) / CELL);
        const L = gi >= 0 && gi < NG && gj >= 0 && gj < NG ? grid.get(gi * NG + gj) : null;
        if (L) {
          for (const b of L) {
            const dx = x - b.c[0], dz = z - b.c[2];
            const lx = dx * b.co - dz * b.s, lz = dx * b.s + dz * b.co;
            if (lx >= b.x0 && lx <= b.x1 && lz >= b.z0 && lz <= b.z1 && y >= b.y0 && y <= b.y1) { hit = b; break; }
          }
        }
      }
      let r, g, bl;
      if (hit && hit.threat) { r = 0.94; g = 0.33; bl = 0.31; st.threat++; }
      else if (hit) { r = 0.86; g = 0.87; bl = 0.89; st.actor++; }
      else if (y < 0.3) { const v = 0.24 + 0.20 * Math.min(1, inten[i] / 255 * 2.5); r = v; g = v * 1.01; bl = v * 1.04; st.ground++; }
      else { const v = Math.min(0.72, 0.38 + 0.08 * Math.min(4, y)); r = v; g = v * 1.01; bl = v * 1.04; st.static++; }
      if (vr && hit) {
        // FMCW radial velocity relative to our car, on actor points only: closing = red, receding = blue, ~0 = box colour
        const vc = vr[i];
        if (Math.abs(vc) > 0.5) {
          const a = Math.min(1, Math.abs(vc) / 15);
          if (vc < 0) { r = 0.6 + 0.35 * a; g = 0.3 - 0.15 * a; bl = 0.25 - 0.1 * a; }
          else { r = 0.25 - 0.1 * a; g = 0.45 + 0.1 * a; bl = 0.7 + 0.25 * a; }
          st.moving = (st.moving || 0) + 1;
        }
      }
      col[i * 3] = r; col[i * 3 + 1] = g; col[i * 3 + 2] = bl;
    }
    this.ptStats = st;
    const pa = geo.getAttribute('position');
    if (!pa || pa.array !== xyz) geo.setAttribute('position', new THREE.BufferAttribute(xyz, 3));
    const ca = geo.getAttribute('color');
    if (ca && ca.array === col) ca.needsUpdate = true;
    else geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setDrawRange(0, n);
  }

  _setLines(obj, arr, dashed = false) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    obj.geometry.dispose();
    obj.geometry = g;
    if (dashed) obj.computeLineDistances();
  }

  _ribbon(trails) {
    const pos = [], w = this.trailW / 2;
    for (const pts of trails) {
      for (let i = 0; i + 1 < pts.length; i++) {
        const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
        const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz) || 1;
        const nx = -dz / L * w, nz = dx / L * w, y = 0.04;
        pos.push(x0 + nx, y, z0 + nz, x0 - nx, y, z0 - nz, x1 + nx, y, z1 + nz, x0 - nx, y, z0 - nz, x1 - nx, y, z1 - nz, x1 + nx, y, z1 + nz);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.trails.geometry.dispose();
    this.trails.geometry = g;
  }

  _band(pts) {
    const pos = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const [x0, z0, w0] = pts[i], [x1, z1, w1] = pts[i + 1];
      const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz) || 1, nx = -dz / L, nz = dx / L, y = 0.035;
      pos.push(x0 + nx * w0, y, z0 + nz * w0, x0 - nx * w0, y, z0 - nz * w0, x1 + nx * w1, y, z1 + nz * w1,
        x0 - nx * w0, y, z0 - nz * w0, x1 - nx * w1, y, z1 - nz * w1, x1 + nx * w1, y, z1 + nz * w1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.band.geometry.dispose();
    this.band.geometry = g;
  }

  _flat(lines, y = 0.02) {
    const out = [];
    for (const pts of lines) {
      for (let i = 0; i + 1 < pts.length; i++) out.push(pts[i][0], y, pts[i][1], pts[i + 1][0], y, pts[i + 1][1]);
    }
    return out;
  }

  /** Update the scene for playhead frame `frame` and causal timeline row `row`. */
  setFrame(frame, row, opt = {}) {
    this._lastFrameArgs = { frame, row, opt };
    this.frame = frame;
    this.showHidden = !!opt.showHidden;
    const eg = frame?.ego;
    this.egoPose = eg && eg.x != null && eg.z != null && eg.yaw != null ? { x: eg.x, z: eg.z, yaw: eg.yaw } : null;
    if (this.frameMode === 'fixed') {
      if (!this.anchor && this.egoPose) this.anchor = { ...this.egoPose };
      this._applyFrame();
    }
    this.egoRoot.updateMatrixWorld(true);

    const hotId = row && !opt.hideModel && row.p != null && row.p >= 0.15 ? row.actor_id : null;
    const threatId = hotId ?? (opt.threatId ?? null);
    const ta = threatId !== null ? (frame?.seen || []).find((a) => a.id === threatId) : null;
    const had = !!this._threatC;
    this._threatC = ta ? this._toScene(ta.c) : null;
    if (had !== !!this._threatC && this.onChange) this.onChange(this.state());

    // Real 3D mesh modes (dashcam3d | orbit360 | 4d) — zero LiDAR point drawing
    if (this.viewMode !== 'lidar') {
      const isDash = this.viewMode === 'dashcam3d';
      // In dashcam3d ALWAYS hide self-ego (solid ego) so the windshield never shows the ego hood/roof.
      const hideSolid = isDash;
      const hideGhost = isDash && !opt.handled;
      this.scene3d.setSelfEgoHidden(hideSolid, hideGhost);
      const res = this.scene3d.update(frame, row, opt);
      this.labels = res.labels;
      this.telemetry = res.telemetry;
      this._threatActor = res.threatActor || ta || null;
      if (isDash) this._positionDriverCamera(opt.handled?.pose || null);
      if (this.onTelemetry) this.onTelemetry(this.telemetry);
      this.render();
      return this.telemetry;
    }

    // Legacy LiDAR point-cloud mode (only accessible under "Thêm" menu)
    this._setLidarFrame(frame, row, opt, hotId, threatId);
    const activePose = opt.handled?.pose || [0, 0, 0];
    const activeSpeed = opt.handled?.v != null ? opt.handled.v : (frame?.ego?.speed ?? 0);
    const nearest = findNearestMovingActor(frame?.seen, activePose, opt.speeds, frame?.trails);
    const stopDistM = computeStopDistanceM(frame, opt.handled || null, opt.braking, opt.frameIdx ?? frame?.idx ?? 0);
    this.telemetry = {
      stopDistM,
      stopZoneIntruded: false,
      nearestMoving: nearest.overall,
      nearestForward: nearest.forward,
      activeSpeedMps: activeSpeed,
    };
    if (this.onTelemetry) this.onTelemetry(this.telemetry);
    this.render();
    return this.telemetry;
  }

  _setLidarFrame(frame, row, opt, hotId, threatId) {
    const seen = [], hot = [], hid = [], ghost = [], handled = [], red = [], plan = [], parked = [], focus = [];
    this.labels = [];
    const focusId = row && !opt.hideModel ? row.actor_id : null;
    for (const a of frame?.seen || []) {
      const e = boxEdges(a.c, a.d, a.yaw);
      if (a.id === focusId) {
        const bold = [];
        for (const [ox, oz] of [[0, 0], [0.03, 0], [-0.03, 0], [0, 0.03], [0, -0.03]]) {
          bold.push(...boxEdges([a.c[0] + ox, a.c[1], a.c[2] + oz], a.d, a.yaw));
        }
        (a.id === hotId ? hot : focus).push(...bold);
        const top = a.c[1] + a.d[1] / 2, lift = 2.6;
        (a.id === hotId ? red : focus).push(a.c[0], top, a.c[2], a.c[0], top + lift, a.c[2]);
        const sp = opt.speeds?.get(a.id);
        this.labels.push({
          p: new THREE.Vector3(a.c[0], top + lift, a.c[2]),
          cls: a.id === hotId ? 'hot lead' : 'focus lead',
          priority: 1,
          html: `${clsVi(a.cls)} #${a.id} · ${sp != null ? (sp < 0.7 ? 'TĨNH' : `${(sp * 3.6).toFixed(0)} km/h`) : '— km/h'} · cách ${gapToEgo(a).toFixed(1)} m`,
        });
      } else {
        (a.parked ? parked : seen).push(...e);
      }
      const m = opt.meas && opt.meas.get(a.id);
      if (m) {
        const tag = m.ok === null ? '<span class="out">ngoài dải</span>' : m.ok ? 'đạt' : '<span class="bad">vượt</span>';
        const lt = m.lat_ok ? '' : ' <span class="bad">ngang vượt</span>';
        this.labels.push({
          p: new THREE.Vector3(a.c[0], a.c[1] - a.d[1] / 2, a.c[2]),
          cls: m.ok === false || !m.lat_ok ? 'hot' : '',
          priority: 5,
          html: `${m.r_meas.toFixed(2)} m ${m.err >= 0 ? '+' : ''}${m.err.toFixed(2)} ${tag}${lt}`,
          below: true,
        });
      }
    }
    if (opt.showHidden) {
      for (const a of frame?.hidden || []) {
        hid.push(...boxEdges(a.c, a.d, a.yaw));
        this.labels.push({ p: new THREE.Vector3(a.c[0], a.c[1] + a.d[1] / 2 + 0.2, a.c[2]), cls: 'hid', priority: 5, html: `${clsVi(a.cls)} bị che, không vào mô hình` });
      }
    }
    for (const gh of opt.ghosts || []) {
      const [x, z, yaw] = gh.pose;
      ghost.push(...boxEdges([x, EGO.h / 2, z], [EGO.w, EGO.h, EGO.l], yaw));
    }
    if (opt.handled?.pose) {
      const [hx, hz, hyaw] = opt.handled.pose;
      handled.push(...boxEdges([hx, EGO.h / 2, hz], [EGO.w, EGO.h, EGO.l], hyaw));
      this.boxHandledMesh.position.set(hx, EGO.h / 2, hz);
      this.boxHandledMesh.rotation.set(0, hyaw, 0);
      this.boxHandledMesh.visible = true;
    } else {
      this.boxHandledMesh.visible = false;
    }
    let band = [];
    if (row && !opt.hideModel && row.p != null && row.p >= 0.15) {
      const risk = row.alert ? SC.red : SC.amber;
      this.lineRed.material.color.set(risk);
      this.band.material.color.set(risk);
      if (row.pred_path?.length > 1) {
        for (let i = 0; i + 1 < row.pred_path.length; i++) {
          red.push(row.pred_path[i][0], 0.05, row.pred_path[i][1], row.pred_path[i + 1][0], 0.05, row.pred_path[i + 1][1]);
        }
        band = row.pred_path.map((p, k) => [p[0], p[1], 0.4 + 0.08 * k]);
      }
      if (row.conflict_point) {
        const [cx, cz] = row.conflict_point;
        for (const r of [1.1, 1.25]) {
          for (let k = 0; k < 40; k++) {
            const a0 = (k / 40) * Math.PI * 2, a1 = ((k + 1) / 40) * Math.PI * 2;
            red.push(cx + r * Math.cos(a0), 0.06, cz + r * Math.sin(a0), cx + r * Math.cos(a1), 0.06, cz + r * Math.sin(a1));
          }
        }
        this.labels.push({
          p: new THREE.Vector3(cx, 0.1, cz),
          cls: row.alert ? 'hot cp' : 'warn cp',
          priority: 2,
          html: row.tta != null ? `xung đột sau ${row.tta.toFixed(1)} s` : 'điểm xung đột',
          below: true,
        });
      }
    }
    this._band(band);
    if (opt.plan?.pts?.length > 1) {
      const P = opt.plan.pts;
      for (let i = 0; i + 1 < P.length; i++) plan.push(P[i][0], 0.08, P[i][1], P[i + 1][0], 0.08, P[i + 1][1]);
    }
    this.ego.material.color.set(opt.handled ? SC.parked : SC.ego);
    this._setLines(this.boxFocus, focus);
    this._setLines(this.boxSeen, seen);
    this._setLines(this.boxParked, parked);
    this._setLines(this.boxHot, hot);
    this._setLines(this.boxHidden, hid, true);
    this._setLines(this.boxGhost, ghost);
    this._setLines(this.boxHandled, handled);
    this._setLines(this.lineRed, red);
    this._setLines(this.planLine, plan);
    this.actorBoxes = [...(frame?.seen || []), ...(frame?.hidden || [])].map((a) => ({
      c: a.c, d: a.d, yaw: a.yaw, v: a.v, threat: threatId !== null && a.id === threatId,
    }));
    this._dirtyColors = true;
    const lanes = opt.lanes || [];
    this._setLines(this.laneSolid, this._flat(lanes.filter((l) => l.kind !== 'divider').map((l) => l.pts)));
    this._setLines(this.laneDash, this._flat(lanes.filter((l) => l.kind === 'divider').map((l) => l.pts)), true);
    this._setLines(this.corr, opt.corridor ? this._flat([opt.corridor.left, opt.corridor.right], 0.03) : [], true);
    const tr = [];
    if (opt.showTrails !== false) {
      for (const a of frame?.seen || []) { const t = frame.trails?.[String(a.id)]; if (t) tr.push(t); }
    }
    this._ribbon(tr);
  }

  _drawLabels(splitMinX = null) {
    const el = this.labelsEl;
    if (!el) return;
    const W = this.W || this.host.clientWidth, H = this.H || this.host.clientHeight;
    if (!W || !H) return;
    const rawList = this.viewMode === 'lidar' ? [...this.ringLabels, ...this.labels] : this.labels;
    const sorted = [...rawList].sort((a, b) => (a.priority ?? 5) - (b.priority ?? 5));
    const parts = [];
    const placed = [];
    const v = new THREE.Vector3();
    const minY = 66, maxY = Math.max(minY + 20, H - 44);

    for (const L of sorted) {
      v.copy(L.p);
      this.egoRoot.localToWorld(v);
      v.project(this.camera);
      if (v.z > 1 || v.z < -1) continue;

      let htmlText = L.html;
      let vx = v.x;
      if (L.pinEdge && (vx < -0.96 || vx > 0.96)) {
        htmlText = vx < 0 ? `◀ ${htmlText}` : `${htmlText} ▶`;
        vx = Math.max(-0.96, Math.min(0.96, vx));
      } else if (vx < -1.02 || vx > 1.02 || v.y < -1.02 || v.y > 1.02) {
        continue;
      }

      const rawX = (vx * 0.5 + 0.5) * W;
      const x = Math.max(10, Math.min(W - 10, rawX));
      if (splitMinX != null && x < splitMinX + 8) continue;

      const edge = x > W - 180 ? ' ra' : x < 110 ? ' la' : '';
      const estW = Math.min(W - 20, Math.max(68, htmlText.replace(/<[^>]+>/g, '').length * 7.2 + 16));
      const estH = 24;
      const boxLeft = edge === ' ra' ? x - estW : edge === ' la' ? x : x - estW * 0.5;
      const boxRight = boxLeft + estW;

      let y = Math.max(minY, Math.min(maxY, (-v.y * 0.5 + 0.5) * H + (L.below ? 26 : 0)));
      const overlaps = (candY) => placed.some((p) => (
        boxLeft < p.r + 4 && boxRight > p.l - 4 && (candY - estH) < p.b + 2 && candY > p.t - 2
      ));
      if (overlaps(y)) {
        const offsets = [-26, 26, -52, 52];
        let found = false;
        for (const dy of offsets) {
          const cy = Math.max(minY, Math.min(maxY, y + dy));
          if (!overlaps(cy)) { y = cy; found = true; break; }
        }
        if (!found && (L.priority ?? 5) > 2) continue;
      }
      placed.push({ l: boxLeft, r: boxRight, t: y - estH, b: y });
      parts.push(`<div class="lbl ${L.cls}${edge}" style="left:${x.toFixed(0)}px;top:${y.toFixed(0)}px">${htmlText}</div>`);
    }
    const html = parts.join('');
    if (html !== this._lastLabels) { el.innerHTML = html; this._lastLabels = html; }
  }
}
