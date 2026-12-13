import React, {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
} from "react";
import * as THREE from "three";
import { Camera } from "lucide-react";
import { AuthenticatedImage, cn } from "@inklore/ui";
import {
  edgeSemanticAccent,
  edgeSemanticLabel,
  loreCategoryLabel,
  renderLoreIcon,
  roleAccentVar,
  roleLabel,
  type EdgeSemanticKind,
  type GraphEdgeItem,
  type GraphNodeItem,
} from "./worldviewGraphTypes";

export interface WorldviewGraph3DHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  resetView: () => void;
}

export interface WorldviewGraph3DStageProps {
  nodes: GraphNodeItem[];
  edges: GraphEdgeItem[];
  activeHubId: string;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  traceTargetId: string;
  highlightedNodes: Set<string> | null;
  highlightedEdges: Set<string> | null;
  reducedMotion: boolean;
  autoRotate: boolean;
  inspectorOpen: boolean;
  failedPortraits: Record<string, boolean>;
  onSelectNode: (nodeId: string, shiftKey?: boolean) => void;
  onDoubleClickNode: (node: GraphNodeItem) => void;
  onSelectEdge: (edgeId: string) => void;
  onClearSelection: () => void;
  onPortraitError: (nodeId: string) => void;
  onWebGLUnavailable: () => void;
}

interface TargetVec3 {
  x: number;
  y: number;
  z: number;
}

function resolveCssHexColor(cssColorExpr: string, fallback: string): string {
  if (typeof window === "undefined" || typeof document === "undefined") return fallback;
  const match = /var\((--[^)]+)\)/.exec(cssColorExpr);
  if (!match) return cssColorExpr.startsWith("#") ? cssColorExpr : fallback;
  const val = getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim();
  return val || fallback;
}

function compute3DConstellationPositions(
  nodes: GraphNodeItem[],
  edges: GraphEdgeItem[],
  hubId: string
): {
  positions: Record<string, TargetVec3>;
  r1: number;
  r2: number;
} {
  const positions: Record<string, TargetVec3> = {};
  if (nodes.length === 0) return { positions, r1: 160, r2: 280 };

  if (edges.length === 0) {
    const r = Math.max(155, nodes.length * 16);
    nodes.forEach((n, idx) => {
      if (n.id === hubId) {
        positions[n.id] = { x: 0, y: 0, z: 0 };
        return;
      }
      const phi = Math.acos(1 - (2 * (idx + 0.5)) / Math.max(1, nodes.length));
      const theta = Math.PI * (1 + Math.sqrt(5)) * idx;
      positions[n.id] = {
        x: Math.cos(theta) * Math.sin(phi) * r,
        y: Math.cos(phi) * r * 0.65,
        z: Math.sin(theta) * Math.sin(phi) * r,
      };
    });
    return { positions, r1: r, r2: r + 110 };
  }

  const centerId = hubId || nodes[0].id;
  const nodeSet = new Set(nodes.map((n) => n.id));
  const adj = new Map<string, Set<string>>();
  for (const id of nodeSet) adj.set(id, new Set());
  for (const e of edges) {
    if (!nodeSet.has(e.source) || !nodeSet.has(e.target)) continue;
    adj.get(e.source)!.add(e.target);
    adj.get(e.target)!.add(e.source);
  }

  // Track edge weight connecting direct neighbors to centerId for balanced angular ordering
  const directWeight = new Map<string, number>();
  for (const e of edges) {
    if (e.source === centerId) {
      directWeight.set(e.target, Math.max(directWeight.get(e.target) ?? 0, e.weight));
    } else if (e.target === centerId) {
      directWeight.set(e.source, Math.max(directWeight.get(e.source) ?? 0, e.weight));
    }
  }

  const dist = new Map<string, number>([[centerId, 0]]);
  const parent = new Map<string, string>();
  const queue: string[] = [centerId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const d = dist.get(cur) ?? 0;
    for (const nb of adj.get(cur) || []) {
      if (!dist.has(nb)) {
        dist.set(nb, d + 1);
        parent.set(nb, cur);
        queue.push(nb);
      }
    }
  }

  // Active core always sits at world origin (0, 0, 0)
  positions[centerId] = { x: 0, y: 0, z: 0 };

  const ring1Raw = nodes.filter((n) => n.id !== centerId && dist.get(n.id) === 1);
  const ring2Raw = nodes.filter((n) => n.id !== centerId && (dist.get(n.id) ?? 99) >= 2);

  // Greedy clustering of Ring 1 neighbors so mutually connected entities sit near each other
  const ring1Ordered: GraphNodeItem[] = [];
  const remaining = ring1Raw.toSorted(
    (a, b) =>
      (directWeight.get(b.id) ?? 0) - (directWeight.get(a.id) ?? 0) ||
      b.degree - a.degree ||
      a.label.localeCompare(b.label)
  );
  if (remaining.length > 0) {
    ring1Ordered.push(remaining.shift()!);
    while (remaining.length > 0) {
      const last = ring1Ordered[ring1Ordered.length - 1];
      let bestIdx = 0;
      let bestScore = -1;
      for (let i = 0; i < remaining.length; i++) {
        const cand = remaining[i];
        const linkedToLast = adj.get(last.id)?.has(cand.id) ? 10 : 0;
        const score = linkedToLast + (directWeight.get(cand.id) ?? 0) * 0.05 + cand.degree * 0.1;
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      ring1Ordered.push(remaining.splice(bestIdx, 1)[0]);
    }
  }

  const r1 = ring1Ordered.length > 0 ? Math.max(155, 118 + ring1Ordered.length * 14) : 165;
  const r2 = r1 + 128;
  const angleById = new Map<string, number>();

  ring1Ordered.forEach((n, idx) => {
    const theta = -Math.PI * 0.65 + (idx * 2 * Math.PI) / Math.max(1, ring1Ordered.length);
    angleById.set(n.id, theta);
    // Alternating vertical spherical tilt creates crisp 3D depth parallax without overlap
    const tilt = Math.sin(idx * 1.85 + 0.4) * 58;
    const planarRadius = Math.sqrt(Math.max(900, r1 * r1 - tilt * tilt * 0.45));
    positions[n.id] = {
      x: Math.cos(theta) * planarRadius,
      y: tilt,
      z: Math.sin(theta) * planarRadius,
    };
  });

  if (ring2Raw.length > 0) {
    const sortedRing2 = ring2Raw.toSorted((a, b) => {
      const pa = parent.get(a.id);
      const pb = parent.get(b.id);
      const aa = pa && angleById.has(pa) ? angleById.get(pa)! : 0;
      const ab = pb && angleById.has(pb) ? angleById.get(pb)! : 0;
      return aa - ab || b.degree - a.degree;
    });

    const minSep = (2 * Math.PI) / Math.max(6, sortedRing2.length * 1.35);
    const usedAngles: number[] = [];

    sortedRing2.forEach((n, idx) => {
      const pId = parent.get(n.id);
      let theta =
        pId && angleById.has(pId)
          ? angleById.get(pId)! + 0.18
          : -Math.PI * 0.5 + (idx * 2 * Math.PI) / Math.max(1, sortedRing2.length);
      for (let attempt = 0; attempt < 24; attempt++) {
        const conflict = usedAngles.some((u) => {
          const diff = Math.abs(Math.atan2(Math.sin(theta - u), Math.cos(theta - u)));
          return diff < minSep;
        });
        if (!conflict) break;
        theta += minSep * (attempt % 2 === 0 ? 1 : -1) * Math.ceil((attempt + 1) / 2);
      }
      usedAngles.push(theta);
      angleById.set(n.id, theta);

      const elevation = (idx % 2 === 0 ? 1 : -1) * (42 + ((idx * 37) % 68));
      const planarRadius = Math.sqrt(Math.max(1600, r2 * r2 - elevation * elevation * 0.4));
      positions[n.id] = {
        x: Math.cos(theta) * planarRadius,
        y: elevation,
        z: Math.sin(theta) * planarRadius,
      };
    });
  }

  return { positions, r1, r2 };
}

function makeCirclePoints(radius: number, tiltX: number, tiltZ: number, segments = 96): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  const euler = new THREE.Euler(tiltX, 0, tiltZ);
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const v = new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius);
    v.applyEuler(euler);
    pts.push(v);
  }
  return pts;
}

const WorldviewGraph3DStage = forwardRef<WorldviewGraph3DHandle, WorldviewGraph3DStageProps>(
  function WorldviewGraph3DStage(
    {
      nodes,
      edges,
      activeHubId,
      selectedNodeId,
      selectedEdgeId,
      traceTargetId,
      highlightedNodes,
      highlightedEdges,
      reducedMotion,
      autoRotate,
      inspectorOpen,
      failedPortraits,
      onSelectNode,
      onDoubleClickNode,
      onSelectEdge,
      onClearSelection,
      onPortraitError,
      onWebGLUnavailable,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const nodeDomRefs = useRef<Record<string, HTMLDivElement | null>>({});
    const edgeDomRefs = useRef<Record<string, HTMLButtonElement | null>>({});

    // Camera spherical orbit targets (no React re-render during orbit/morph)
    const orbitRef = useRef({
      theta: 0.42,
      phi: 1.24,
      radius: 470,
      targetTheta: 0.42,
      targetPhi: 1.24,
      targetRadius: 470,
      lookOffsetX: 0,
      targetLookOffsetX: 0,
      dragging: false,
      moved: false,
      lastX: 0,
      lastY: 0,
      hoveringInteractive: false,
    });

    const targetPosMapRef = useRef<Record<string, TargetVec3>>({});
    const currentPosMapRef = useRef<Map<string, THREE.Vector3>>(new Map());
    const ringRadiiRef = useRef<{ r1: number; r2: number }>({ r1: 165, r2: 295 });
    const latestStateRef = useRef({
      nodes,
      edges,
      activeHubId,
      selectedNodeId,
      selectedEdgeId,
      traceTargetId,
      highlightedNodes,
      highlightedEdges,
      reducedMotion,
      autoRotate,
      inspectorOpen,
    });
    latestStateRef.current = {
      nodes,
      edges,
      activeHubId,
      selectedNodeId,
      selectedEdgeId,
      traceTargetId,
      highlightedNodes,
      highlightedEdges,
      reducedMotion,
      autoRotate,
      inspectorOpen,
    };

    const callbacksRef = useRef({
      onClearSelection,
      onWebGLUnavailable,
    });
    callbacksRef.current = { onClearSelection, onWebGLUnavailable };

    // Compute 3D spherical layout around activeHubId
    const layoutInfo = useMemo(
      () => compute3DConstellationPositions(nodes, edges, activeHubId),
      [nodes, edges, activeHubId]
    );
    targetPosMapRef.current = layoutInfo.positions;
    ringRadiiRef.current = { r1: layoutInfo.r1, r2: layoutInfo.r2 };

    // Compute parallel edge curve index so multi-edges between same pair separate in 3D
    const edgeCurveOffsets = useMemo(() => {
      const pairBuckets = new Map<string, GraphEdgeItem[]>();
      for (const edge of edges) {
        const a = edge.source < edge.target ? edge.source : edge.target;
        const b = edge.source < edge.target ? edge.target : edge.source;
        const key = `${a}|${b}`;
        if (!pairBuckets.has(key)) pairBuckets.set(key, []);
        pairBuckets.get(key)!.push(edge);
      }
      const offsets = new Map<string, number>();
      for (const edge of edges) {
        const a = edge.source < edge.target ? edge.source : edge.target;
        const b = edge.source < edge.target ? edge.target : edge.source;
        const bucket = pairBuckets.get(`${a}|${b}`) || [edge];
        const idx = bucket.indexOf(edge);
        let off = 18;
        if (bucket.length > 1) {
          const sign = idx % 2 === 0 ? 1 : -1;
          const step = Math.floor(idx / 2) + 1;
          off = sign * step * 34;
        } else if (edge.source > edge.target) {
          off = -18;
        }
        offsets.set(edge.id, off);
      }
      return offsets;
    }, [edges]);
    const edgeOffsetsRef = useRef(edgeCurveOffsets);
    edgeOffsetsRef.current = edgeCurveOffsets;

    // Decide which edge predicate labels stay visible cleanly without overcrowding
    const labeledEdges = useMemo(() => {
      if (edges.length <= 16) return edges;
      return edges.filter(
        (e) =>
          e.id === selectedEdgeId ||
          highlightedEdges?.has(e.id) ||
          e.source === activeHubId ||
          e.target === activeHubId ||
          e.source === selectedNodeId ||
          e.target === selectedNodeId
      );
    }, [edges, selectedEdgeId, highlightedEdges, activeHubId, selectedNodeId]);
    const labeledEdgeIdsRef = useRef<Set<string>>(new Set());
    labeledEdgeIdsRef.current = new Set(labeledEdges.map((e) => e.id));

    useImperativeHandle(
      ref,
      () => ({
        zoomIn: () => {
          orbitRef.current.targetRadius = Math.max(220, orbitRef.current.targetRadius * 0.84);
        },
        zoomOut: () => {
          orbitRef.current.targetRadius = Math.min(860, orbitRef.current.targetRadius * 1.18);
        },
        resetView: () => {
          orbitRef.current.targetTheta = 0.42;
          orbitRef.current.targetPhi = 1.24;
          orbitRef.current.targetRadius = Math.max(410, ringRadiiRef.current.r2 + 175);
        },
      }),
      []
    );

    // Offset camera horizontally when right inspector drawer is open on desktop
    useEffect(() => {
      const w = containerRef.current?.clientWidth ?? 0;
      orbitRef.current.targetLookOffsetX = inspectorOpen && w >= 768 ? 92 : 0;
    }, [inspectorOpen]);

    // Gently frame scene when radii change meaningfully
    useEffect(() => {
      const ideal = Math.max(390, Math.min(720, layoutInfo.r2 + 165));
      orbitRef.current.targetRadius = ideal;
    }, [layoutInfo.r2]);

    // Three.js scene lifecycle + animation loop
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: true,
          alpha: true,
          powerPreference: "high-performance",
        });
      } catch {
        callbacksRef.current.onWebGLUnavailable();
        return;
      }

      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight));
      renderer.domElement.style.position = "absolute";
      renderer.domElement.style.inset = "0";
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      renderer.domElement.style.pointerEvents = "none";
      container.prepend(renderer.domElement);

      const handleContextLost = (e: Event) => {
        e.preventDefault();
        callbacksRef.current.onWebGLUnavailable();
      };
      renderer.domElement.addEventListener("webglcontextlost", handleContextLost);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(
        44,
        Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
        10,
        3000
      );

      // Lighting for sculptural 3D depth
      const ambient = new THREE.AmbientLight(0xffffff, 0.92);
      const keyLight = new THREE.DirectionalLight(0xfff5e4, 1.15);
      keyLight.position.set(260, 380, 320);
      const rimLight = new THREE.DirectionalLight(0x88b4a8, 0.65);
      rimLight.position.set(-280, -180, -240);
      const coreGlowLight = new THREE.PointLight(0xffffff, 1.4, 480);
      coreGlowLight.position.set(0, 0, 0);
      scene.add(ambient, keyLight, rimLight, coreGlowLight);

      const primaryHex = resolveCssHexColor("var(--action-primary)", "#1f6f5b");
      const borderHex = resolveCssHexColor("var(--border-control)", "#c7bfb2");
      const warningHex = resolveCssHexColor("var(--status-warning)", "#b7791f");
      const successHex = resolveCssHexColor("var(--status-success)", "#2f855a");
      const infoHex = resolveCssHexColor("var(--status-info)", "#2b6cb0");
      const dangerHex = resolveCssHexColor("var(--status-danger)", "#c53030");
      const mutedHex = resolveCssHexColor("var(--text-secondary)", "#6b7280");

      coreGlowLight.color.set(primaryHex);

      const semanticHex = (sem: EdgeSemanticKind): string => {
        switch (sem) {
          case "conflict":
            return dangerHex;
          case "affiliation":
            return successHex;
          case "lore":
            return infoHex;
          case "scene":
            return mutedHex;
          default:
            return warningHex;
        }
      };

      const nodeHex = (n: GraphNodeItem): string => {
        const expr = roleAccentVar(n);
        return resolveCssHexColor(expr, primaryHex);
      };

      // Subtle atmospheric particle field for volumetric 3D space cue
      const dustCount = 90;
      const dustPos = new Float32Array(dustCount * 3);
      for (let i = 0; i < dustCount; i++) {
        const a = i * 2.39996;
        const distR = 200 + ((i * 53) % 340);
        const y = ((i * 71) % 320) - 160;
        dustPos[i * 3] = Math.cos(a) * distR;
        dustPos[i * 3 + 1] = y;
        dustPos[i * 3 + 2] = Math.sin(a) * distR;
      }
      const dustGeo = new THREE.BufferGeometry();
      dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
      const dustMat = new THREE.PointsMaterial({
        color: borderHex,
        size: 2.4,
        transparent: true,
        opacity: 0.35,
      });
      const dustPoints = new THREE.Points(dustGeo, dustMat);
      scene.add(dustPoints);

      // Concentric 3D orbital rings around world origin (0, 0, 0)
      const ringGroup = new THREE.Group();
      scene.add(ringGroup);
      const ringMeshes: THREE.LineLoop[] = [];
      const ringConfigs = [
        { scale: 1, tiltX: 0.16, tiltZ: -0.08, opacity: 0.34, color: primaryHex },
        { scale: 1.75, tiltX: -0.22, tiltZ: 0.14, opacity: 0.22, color: borderHex },
        { scale: 1.28, tiltX: 0.92, tiltZ: 0.45, opacity: 0.16, color: borderHex },
      ];
      for (const cfg of ringConfigs) {
        const geo = new THREE.BufferGeometry().setFromPoints(
          makeCirclePoints(165 * cfg.scale, cfg.tiltX, cfg.tiltZ)
        );
        const mat = new THREE.LineBasicMaterial({
          color: cfg.color,
          transparent: true,
          opacity: cfg.opacity,
        });
        const loop = new THREE.LineLoop(geo, mat);
        ringMeshes.push(loop);
        ringGroup.add(loop);
      }

      // Active Core Halo Ring at (0, 0, 0)
      const haloGeo = new THREE.TorusGeometry(29, 1.35, 16, 64);
      const haloMat = new THREE.MeshBasicMaterial({
        color: primaryHex,
        transparent: true,
        opacity: 0.52,
      });
      const haloMesh = new THREE.Mesh(haloGeo, haloMat);
      haloMesh.rotation.x = Math.PI / 2 - 0.2;
      scene.add(haloMesh);

      // Shared geometries for nodes & edge pulses
      const sphereGeo = new THREE.SphereGeometry(1, 24, 24);
      const loreGeo = new THREE.OctahedronGeometry(1.18, 0);
      const pulseGeo = new THREE.SphereGeometry(2.6, 12, 12);

      const nodeMeshes = new Map<
        string,
        { mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; baseScale: number }
      >();
      const edgeVisuals = new Map<
        string,
        {
          line: THREE.Line;
          geo: THREE.BufferGeometry;
          mat: THREE.LineBasicMaterial;
          pulse: THREE.Mesh;
          pulseMat: THREE.MeshBasicMaterial;
          curve: THREE.QuadraticBezierCurve3;
          samples: Float32Array;
        }
      >();

      const CURVE_SEGMENTS = 24;

      const syncSceneGraphObjects = () => {
        const { nodes: curNodes, edges: curEdges } = latestStateRef.current;
        const aliveNodes = new Set(curNodes.map((n) => n.id));
        const aliveEdges = new Set(curEdges.map((e) => e.id));

        for (const [id, entry] of nodeMeshes.entries()) {
          if (!aliveNodes.has(id)) {
            scene.remove(entry.mesh);
            entry.mat.dispose();
            nodeMeshes.delete(id);
            currentPosMapRef.current.delete(id);
          }
        }
        for (const [id, entry] of edgeVisuals.entries()) {
          if (!aliveEdges.has(id)) {
            scene.remove(entry.line);
            scene.remove(entry.pulse);
            entry.geo.dispose();
            entry.mat.dispose();
            entry.pulseMat.dispose();
            edgeVisuals.delete(id);
          }
        }

        for (const n of curNodes) {
          if (!currentPosMapRef.current.has(n.id)) {
            const tgt = targetPosMapRef.current[n.id] ?? { x: 0, y: 0, z: 0 };
            currentPosMapRef.current.set(n.id, new THREE.Vector3(tgt.x, tgt.y, tgt.z));
          }
          if (!nodeMeshes.has(n.id)) {
            const hex = nodeHex(n);
            const mat = new THREE.MeshStandardMaterial({
              color: hex,
              emissive: hex,
              emissiveIntensity: 0.28,
              roughness: 0.35,
              metalness: 0.18,
              transparent: true,
              opacity: 0.94,
            });
            const geo = n.entityKind === "character" ? sphereGeo : loreGeo;
            const mesh = new THREE.Mesh(geo, mat);
            const scale = n.roleType === "protagonist" ? 16 : n.degree > 0 ? 12.5 : 10;
            mesh.scale.setScalar(scale);
            scene.add(mesh);
            nodeMeshes.set(n.id, { mesh, mat, baseScale: scale });
          }
        }

        for (const e of curEdges) {
          if (!edgeVisuals.has(e.id)) {
            const samples = new Float32Array((CURVE_SEGMENTS + 1) * 3);
            const geo = new THREE.BufferGeometry();
            geo.setAttribute("position", new THREE.BufferAttribute(samples, 3));
            const colorHex = semanticHex(e.semantic);
            const mat = new THREE.LineBasicMaterial({
              color: colorHex,
              transparent: true,
              opacity: e.isDerivedScene ? 0.38 : 0.72,
            });
            const line = new THREE.Line(geo, mat);
            const pulseMat = new THREE.MeshBasicMaterial({
              color: primaryHex,
              transparent: true,
              opacity: 0.9,
            });
            const pulse = new THREE.Mesh(pulseGeo, pulseMat);
            pulse.visible = false;
            scene.add(line, pulse);
            edgeVisuals.set(e.id, {
              line,
              geo,
              mat,
              pulse,
              pulseMat,
              curve: new THREE.QuadraticBezierCurve3(),
              samples,
            });
          }
        }
      };

      const handleResize = () => {
        if (!container) return;
        const w = Math.max(1, container.clientWidth);
        const h = Math.max(1, container.clientHeight);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        const curInspector = latestStateRef.current.inspectorOpen;
        orbitRef.current.targetLookOffsetX = curInspector && w >= 768 ? 92 : 0;
      };
      const ro = new ResizeObserver(handleResize);
      ro.observe(container);

      let rafId = 0;
      let prevTime = performance.now();
      let elapsed = 0;
      const projVec = new THREE.Vector3();
      const midVec = new THREE.Vector3();
      const upVec = new THREE.Vector3(0, 1, 0);
      const dirVec = new THREE.Vector3();
      const perpVec = new THREE.Vector3();
      const ctrlVec = new THREE.Vector3();
      const curvePt = new THREE.Vector3();

      const animate = (now: number) => {
        if (!running) return;
        rafId = window.requestAnimationFrame(animate);
        const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000));
        prevTime = now;
        elapsed += dt;

        syncSceneGraphObjects();

        const st = latestStateRef.current;
        const orb = orbitRef.current;
        const w = Math.max(1, container.clientWidth);
        const h = Math.max(1, container.clientHeight);

        // Auto-rotate gently when idle & unhovered
        if (st.autoRotate && !st.reducedMotion && !orb.dragging && !orb.hoveringInteractive) {
          orb.targetTheta += dt * 0.14;
        }

        // Smooth camera damping
        const camAlpha = st.reducedMotion ? 1 : 1 - Math.exp(-9 * dt);
        orb.theta += (orb.targetTheta - orb.theta) * camAlpha;
        orb.phi += (orb.targetPhi - orb.phi) * camAlpha;
        orb.radius += (orb.targetRadius - orb.radius) * camAlpha;
        orb.lookOffsetX += (orb.targetLookOffsetX - orb.lookOffsetX) * camAlpha;

        const sinPhi = Math.sin(orb.phi);
        camera.position.set(
          orb.radius * sinPhi * Math.sin(orb.theta),
          orb.radius * Math.cos(orb.phi),
          orb.radius * sinPhi * Math.cos(orb.theta)
        );
        camera.lookAt(0, 0, 0);
        // Apply screen-space right-drawer framing shift via projection offset cleanly
        if (Math.abs(orb.lookOffsetX) > 0.5) {
          camera.setViewOffset(w, h, orb.lookOffsetX, 0, w, h);
        } else {
          camera.clearViewOffset();
        }
        camera.updateMatrixWorld();

        // Update orbital guide rings scale smoothly
        const { r1, r2 } = ringRadiiRef.current;
        if (ringMeshes[0]) ringMeshes[0].scale.setScalar(r1 / 165);
        if (ringMeshes[1]) ringMeshes[1].scale.setScalar(r2 / (165 * 1.75));
        if (ringMeshes[2]) ringMeshes[2].scale.setScalar(((r1 + r2) * 0.5) / (165 * 1.28));
        if (!st.reducedMotion) {
          ringGroup.rotation.y += dt * 0.04;
          haloMesh.rotation.z += dt * 0.45;
          dustPoints.rotation.y += dt * 0.018;
        }

        // Morph node positions toward target spherical coordinates around activeHubId
        const posAlpha = st.reducedMotion ? 1 : 1 - Math.exp(-7.5 * dt);
        for (const n of st.nodes) {
          const tgt = targetPosMapRef.current[n.id] ?? { x: 0, y: 0, z: 0 };
          let cur = currentPosMapRef.current.get(n.id);
          if (!cur) {
            cur = new THREE.Vector3(tgt.x, tgt.y, tgt.z);
            currentPosMapRef.current.set(n.id, cur);
          } else {
            cur.x += (tgt.x - cur.x) * posAlpha;
            cur.y += (tgt.y - cur.y) * posAlpha;
            cur.z += (tgt.z - cur.z) * posAlpha;
          }

          const visual = nodeMeshes.get(n.id);
          if (visual) {
            visual.mesh.position.copy(cur);
            if (!st.reducedMotion && n.entityKind !== "character") {
              visual.mesh.rotation.y += dt * 0.55;
            }
            const isCore = n.id === st.activeHubId;
            const isSel = n.id === st.selectedNodeId || n.id === st.traceTargetId;
            const isDim = Boolean(st.highlightedNodes && !st.highlightedNodes.has(n.id));
            const targetScale = isCore ? 19 : isSel ? visual.baseScale * 1.22 : visual.baseScale;
            visual.mesh.scale.setScalar(targetScale);
            visual.mat.opacity = isDim ? 0.22 : 0.94;
            visual.mat.emissiveIntensity = isCore ? 0.62 : isSel ? 0.52 : 0.25;
          }

          // Project 3D node position onto 2D HTML overlay
          const dom = nodeDomRefs.current[n.id];
          if (dom) {
            projVec.copy(cur).project(camera);
            if (projVec.z > 1) {
              dom.style.opacity = "0";
              dom.style.pointerEvents = "none";
            } else {
              const sx = (projVec.x * 0.5 + 0.5) * w;
              const sy = (-projVec.y * 0.5 + 0.5) * h;
              const depthRatio = THREE.MathUtils.clamp(1.22 - (projVec.z - 0.85) * 1.9, 0.72, 1.15);
              const isCore = n.id === st.activeHubId;
              const isSel = n.id === st.selectedNodeId || n.id === st.traceTargetId;
              const isDim = Boolean(st.highlightedNodes && !st.highlightedNodes.has(n.id));

              dom.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%) scale(${(isCore ? Math.max(1.02, depthRatio) : depthRatio).toFixed(3)})`;
              dom.style.opacity = isDim ? "0.24" : "1";
              dom.style.pointerEvents = "auto";
              dom.style.zIndex = isCore || isSel ? "24" : String(Math.round((1 - projVec.z) * 18) + 2);
            }
          }
        }

        // Update 3D curved Bezier edges, flowing pulse spheres, and projected label pills
        st.edges.forEach((e, edgeIdx) => {
          const visual = edgeVisuals.get(e.id);
          if (!visual) return;
          const p1 = currentPosMapRef.current.get(e.source);
          const p2 = currentPosMapRef.current.get(e.target);
          if (!p1 || !p2) return;

          const offset = edgeOffsetsRef.current.get(e.id) ?? 18;
          dirVec.subVectors(p2, p1);
          const dist = Math.max(1, dirVec.length());
          dirVec.divideScalar(dist);
          perpVec.crossVectors(dirVec, upVec);
          if (perpVec.lengthSq() < 0.001) {
            perpVec.set(1, 0, 0);
          } else {
            perpVec.normalize();
          }

          midVec.addVectors(p1, p2).multiplyScalar(0.5);
          ctrlVec.copy(midVec).addScaledVector(perpVec, offset).addScaledVector(upVec, Math.abs(offset) * 0.35);

          visual.curve.v0.copy(p1);
          visual.curve.v1.copy(ctrlVec);
          visual.curve.v2.copy(p2);

          for (let s = 0; s <= CURVE_SEGMENTS; s++) {
            visual.curve.getPoint(s / CURVE_SEGMENTS, curvePt);
            visual.samples[s * 3] = curvePt.x;
            visual.samples[s * 3 + 1] = curvePt.y;
            visual.samples[s * 3 + 2] = curvePt.z;
          }
          const attr = visual.geo.getAttribute("position") as THREE.BufferAttribute;
          attr.needsUpdate = true;

          const isSelectedEdge = st.selectedEdgeId === e.id;
          const isHighlightedEdge = Boolean(st.highlightedEdges && st.highlightedEdges.has(e.id));
          const isDimmedEdge = Boolean(st.highlightedEdges && !isHighlightedEdge);
          const showPulse = !st.reducedMotion && (isHighlightedEdge || isSelectedEdge || (!st.highlightedEdges && e.weight >= 85 && !e.isDerivedScene));

          visual.mat.color.set(isSelectedEdge || isHighlightedEdge ? primaryHex : semanticHex(e.semantic));
          visual.mat.opacity = isDimmedEdge ? 0.12 : isSelectedEdge || isHighlightedEdge ? 0.96 : e.isDerivedScene ? 0.34 : 0.68;

          if (showPulse) {
            const t = (elapsed * 0.42 + edgeIdx * 0.19) % 1;
            visual.curve.getPoint(t, visual.pulse.position);
            visual.pulseMat.color.set(isSelectedEdge || isHighlightedEdge ? primaryHex : semanticHex(e.semantic));
            visual.pulse.visible = true;
          } else {
            visual.pulse.visible = false;
          }

          const pillDom = edgeDomRefs.current[e.id];
          if (pillDom) {
            const shouldShowPill = labeledEdgeIdsRef.current.has(e.id);
            if (!shouldShowPill || isDimmedEdge) {
              pillDom.style.opacity = isDimmedEdge && shouldShowPill ? "0.14" : "0";
              pillDom.style.pointerEvents = isDimmedEdge ? "none" : shouldShowPill ? "auto" : "none";
            } else {
              visual.curve.getPoint(0.5, curvePt);
              projVec.copy(curvePt).project(camera);
              if (projVec.z > 1) {
                pillDom.style.opacity = "0";
                pillDom.style.pointerEvents = "none";
              } else {
                const sx = (projVec.x * 0.5 + 0.5) * w;
                const sy = (-projVec.y * 0.5 + 0.5) * h;
                pillDom.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -50%)`;
                pillDom.style.opacity = isHighlightedEdge || isSelectedEdge ? "1" : "0.9";
                pillDom.style.pointerEvents = "auto";
                pillDom.style.zIndex = isHighlightedEdge || isSelectedEdge ? "22" : "12";
              }
            }
          }
        });

        renderer.render(scene, camera);
      };

      let isDocumentVisible = typeof document === "undefined" ? true : document.visibilityState !== "hidden";
      let isStageVisible = true;
      let running = false;

      const startLoop = () => {
        if (running || !isDocumentVisible || !isStageVisible) return;
        running = true;
        prevTime = performance.now();
        rafId = window.requestAnimationFrame(animate);
      };

      const stopLoop = () => {
        if (!running) return;
        running = false;
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      };

      const handleVisibilityChange = () => {
        isDocumentVisible = document.visibilityState !== "hidden";
        if (isDocumentVisible) {
          startLoop();
        } else {
          stopLoop();
        }
      };
      document.addEventListener("visibilitychange", handleVisibilityChange);

      const handleContentVisibilityChange = (event: Event) => {
        const cvEvent = event as Event & { skipped?: boolean };
        isStageVisible = !cvEvent.skipped;
        if (isStageVisible) {
          startLoop();
        } else {
          stopLoop();
        }
      };
      const supportsContentVisibility =
        typeof document !== "undefined" && "contentVisibility" in document.documentElement.style;
      if (supportsContentVisibility) {
        container.addEventListener("contentvisibilityautostatechange", handleContentVisibilityChange);
      }

      let io: IntersectionObserver | null = null;
      if (typeof IntersectionObserver === "function") {
        io = new IntersectionObserver(
          (entries) => {
            const entry = entries[0];
            if (!entry) return;
            isStageVisible = entry.isIntersecting;
            if (isStageVisible) {
              startLoop();
            } else {
              stopLoop();
            }
          },
          { rootMargin: "120px" }
        );
        io.observe(container);
      }

      startLoop();

      return () => {
        stopLoop();
        document.removeEventListener("visibilitychange", handleVisibilityChange);
        if (supportsContentVisibility) {
          container.removeEventListener("contentvisibilityautostatechange", handleContentVisibilityChange);
        }
        io?.disconnect();
        ro.disconnect();
        renderer.domElement.removeEventListener("webglcontextlost", handleContextLost);
        for (const entry of nodeMeshes.values()) {
          entry.mat.dispose();
        }
        for (const entry of edgeVisuals.values()) {
          entry.geo.dispose();
          entry.mat.dispose();
          entry.pulseMat.dispose();
        }
        for (const ring of ringMeshes) {
          ring.geometry.dispose();
          (ring.material as THREE.Material).dispose();
        }
        dustGeo.dispose();
        dustMat.dispose();
        haloGeo.dispose();
        haloMat.dispose();
        sphereGeo.dispose();
        loreGeo.dispose();
        pulseGeo.dispose();
        renderer.dispose();
        if (renderer.domElement.parentNode === container) {
          container.removeChild(renderer.domElement);
        }
      };
    }, []);

    // Pointer orbit & wheel handlers on empty stage
    useEffect(() => {
      const onPointerMove = (e: PointerEvent) => {
        const orb = orbitRef.current;
        if (!orb.dragging) return;
        const dx = e.clientX - orb.lastX;
        const dy = e.clientY - orb.lastY;
        if (!orb.moved && (Math.abs(dx) > 2 || Math.abs(dy) > 2)) {
          orb.moved = true;
        }
        orb.lastX = e.clientX;
        orb.lastY = e.clientY;
        orb.targetTheta -= dx * 0.0065;
        orb.targetPhi = THREE.MathUtils.clamp(orb.targetPhi - dy * 0.0055, 0.28, Math.PI - 0.28);
      };
      const onPointerUp = () => {
        orbitRef.current.dragging = false;
      };
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
      return () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
      };
    }, []);

    return (
      <div
        ref={containerRef}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest("[data-graph-interactive='true']")) return;
          orbitRef.current.dragging = true;
          orbitRef.current.moved = false;
          orbitRef.current.lastX = e.clientX;
          orbitRef.current.lastY = e.clientY;
        }}
        onClick={(e) => {
          if (orbitRef.current.moved) {
            orbitRef.current.moved = false;
            return;
          }
          const target = e.target as HTMLElement | null;
          if (target?.closest("[data-graph-interactive='true']")) return;
          callbacksRef.current.onClearSelection();
        }}
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 0.91 : 1.1;
          orbitRef.current.targetRadius = THREE.MathUtils.clamp(
            orbitRef.current.targetRadius * factor,
            220,
            860
          );
        }}
        className="inklore-cv-auto relative h-full w-full overflow-hidden select-none cursor-grab active:cursor-grabbing"
      >
        {/* Projected Floating Predicate Pills */}
        {edges.map((edge) => {
          const isSelected = selectedEdgeId === edge.id;
          const isHighlighted = highlightedEdges ? highlightedEdges.has(edge.id) : false;
          const semanticColor = edgeSemanticAccent(edge.semantic);
          return (
            <button
              key={`pill3d-${edge.id}`}
              ref={(el) => {
                edgeDomRefs.current[edge.id] = el;
              }}
              type="button"
              data-graph-interactive="true"
              title={`${edge.predicate}（${edgeSemanticLabel(edge.semantic)} · 强度 ${edge.weight}/100）`}
              onMouseEnter={() => {
                orbitRef.current.hoveringInteractive = true;
              }}
              onMouseLeave={() => {
                orbitRef.current.hoveringInteractive = false;
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSelectEdge(edge.id);
              }}
              style={{
                left: 0,
                top: 0,
                opacity: 0,
                borderColor:
                  isSelected || isHighlighted
                    ? "var(--action-primary)"
                    : `color-mix(in srgb, ${semanticColor} 36%, var(--border-subtle))`,
              }}
              className={cn(
                "absolute inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium backdrop-blur-md shadow-xs transition-colors cursor-pointer",
                isSelected || isHighlighted
                  ? "bg-[var(--bg-paper)] text-[var(--action-primary)] font-semibold shadow-sm"
                  : "bg-[var(--bg-paper)]/88 text-[var(--text-primary)] hover:border-[var(--action-primary)]"
              )}
            >
              <span
                className="h-1.5 w-1.5 rounded-full shrink-0"
                style={{
                  backgroundColor:
                    isSelected || isHighlighted ? "var(--action-primary)" : semanticColor,
                }}
              />
              <span className="max-w-[112px] truncate">{edge.predicate}</span>
              {(isSelected || isHighlighted) && (
                <span className="font-mono text-[9.5px] opacity-75 tabular-nums">{edge.weight}</span>
              )}
            </button>
          );
        })}

        {/* Projected Node Medallions */}
        {nodes.map((node) => {
          const isCoreHub = node.id === activeHubId;
          const isSelected = selectedNodeId === node.id;
          const isTraceEnd = traceTargetId === node.id;
          const accent = roleAccentVar(node);
          const portraitOk = Boolean(node.portraitFileId && !failedPortraits[node.id]);
          const sizePx = isCoreHub ? 62 : node.roleType === "protagonist" ? 54 : 46;

          return (
            <div
              key={`node3d-${node.id}`}
              ref={(el) => {
                nodeDomRefs.current[node.id] = el;
              }}
              data-graph-interactive="true"
              onMouseEnter={() => {
                orbitRef.current.hoveringInteractive = true;
              }}
              onMouseLeave={() => {
                orbitRef.current.hoveringInteractive = false;
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSelectNode(node.id, e.shiftKey);
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onDoubleClickNode(node);
              }}
              style={{
                left: 0,
                top: 0,
                opacity: 0,
              }}
              className="group absolute flex flex-col items-center cursor-pointer will-change-transform"
            >
              <div
                style={{
                  width: sizePx,
                  height: sizePx,
                  borderColor: isSelected || isTraceEnd || isCoreHub ? "var(--action-primary)" : accent,
                  boxShadow:
                    isCoreHub
                      ? `0 0 0 5px color-mix(in srgb, var(--action-primary) 20%, transparent), 0 12px 28px -6px color-mix(in srgb, var(--action-primary) 30%, transparent)`
                      : isSelected || isTraceEnd
                        ? `0 0 0 4px color-mix(in srgb, var(--action-primary) 22%, transparent), 0 10px 22px -6px color-mix(in srgb, var(--text-primary) 22%, transparent)`
                        : `0 8px 18px -6px color-mix(in srgb, var(--text-primary) 18%, transparent)`,
                  background: portraitOk
                    ? "var(--bg-paper)"
                    : `radial-gradient(circle at 32% 28%, color-mix(in srgb, ${accent} 24%, var(--bg-paper)) 0%, color-mix(in srgb, ${accent} 10%, var(--bg-surface)) 100%)`,
                }}
                className={cn(
                  "relative flex items-center justify-center overflow-hidden border-2 transition-transform duration-150 group-hover:scale-105",
                  node.entityKind === "character" ? "rounded-full" : "rounded-2xl"
                )}
              >
                {portraitOk ? (
                  <AuthenticatedImage
                    src={`/v1/platform/files/${encodeURIComponent(node.portraitFileId!)}/download`}
                    alt={node.label}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    className="w-full h-full object-cover"
                    onError={() => onPortraitError(node.id)}
                  />
                ) : node.entityKind === "character" ? (
                  <span
                    style={{ color: accent }}
                    className={cn("font-serif font-bold tracking-tight select-none", isCoreHub ? "text-xl" : "text-base")}
                  >
                    {node.label.trim().slice(0, 1) || "角"}
                  </span>
                ) : (
                  <span style={{ color: accent }}>
                    {renderLoreIcon(node.loreCategory, isCoreHub ? "w-6 h-6" : "w-5 h-5")}
                  </span>
                )}

                {!portraitOk && (node.character || node.loreItem) && (
                  <span className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center gap-0.5 bg-[var(--bg-paper)]/85 py-0.5 text-[9px] font-medium text-[var(--text-secondary)] opacity-0 group-hover:opacity-100 transition-opacity">
                    <Camera className="w-2.5 h-2.5" />
                    <span>挂图</span>
                  </span>
                )}
              </div>

              {node.degree >= 2 && (
                <span
                  style={{
                    borderColor: "var(--bg-paper)",
                    backgroundColor: isCoreHub || isSelected ? "var(--action-primary)" : "var(--bg-surface)",
                    color: isCoreHub || isSelected ? "var(--bg-paper)" : "var(--text-primary)",
                  }}
                  className="absolute -right-1 -top-1 flex h-5 min-w-[20px] items-center justify-center rounded-full border px-1 font-mono text-[10px] font-bold shadow-xs tabular-nums"
                >
                  {node.degree}
                </span>
              )}

              <div
                className={cn(
                  "mt-1.5 flex w-max max-w-[168px] items-center gap-1 rounded-lg border px-2 py-0.5 backdrop-blur-md shadow-xs",
                  isCoreHub || isSelected || isTraceEnd
                    ? "border-[var(--action-primary)] bg-[var(--bg-paper)] text-[var(--action-primary)]"
                    : "border-[var(--border-subtle)]/90 bg-[var(--bg-paper)]/90 text-[var(--text-primary)]"
                )}
              >
                {isCoreHub && (
                  <span className="shrink-0 rounded bg-[var(--action-primary)]/14 px-1 py-0 text-[9px] font-bold text-[var(--action-primary)]">
                    核心
                  </span>
                )}
                <span className="truncate whitespace-nowrap text-[11.5px] font-semibold leading-tight">
                  {node.label}
                </span>
                <span className="shrink-0 whitespace-nowrap text-[9.5px] font-medium text-[var(--text-muted)]">
                  {node.entityKind === "character"
                    ? roleLabel(node.roleType)
                    : loreCategoryLabel(node.loreCategory)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    );
  }
);

export default WorldviewGraph3DStage;
