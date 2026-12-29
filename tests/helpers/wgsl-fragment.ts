/**
 * Builds the WGSL fragment shader three emits for a TSL output node, using a
 * minimal fake renderer — enough to exercise a node graph without a GPU.
 *
 * One backend object for the whole process, as in a real renderer: the
 * stale-code cache three keeps in NodeBuilder.buildFunctionNode is keyed on
 * it (see tests/unit/webgpu-composite-aux-sampler-layout.test.ts).
 */

import { context } from 'three/tsl';
import {
  Mesh,
  NodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  StandardNodeLibrary,
  WGSLNodeBuilder,
} from 'three/webgpu';

const BACKEND = {
  utils: {
    getTextureSampleData: () => ({
      primarySamples: 1,
      samples: 1,
      isMSAA: false,
    }),
  },
};

/** Generates a fragment shader for `outputNode` with a fresh NodeBuilder. */
export function buildWgslFragment(outputNode: unknown): string {
  const material = new NodeMaterial();
  material.outputNode = outputNode as typeof material.outputNode;
  const mesh = new Mesh(new PlaneGeometry(), material);
  const renderer = {
    backend: BACKEND,
    contextNode: context({}),
    library: new StandardNodeLibrary(),
    nodes: {},
    getMRT: () => null,
    getRenderTarget: () => null,
    hasFeature: () => true,
    toneMapping: 0,
    outputColorSpace: 'srgb',
    currentToneMapping: 0,
    currentColorSpace: 'srgb',
    xr: {},
    shadowMap: {},
    capabilities: {},
    info: {},
    // A real renderer's default (three 0.186 reads it while registering
    // each declaration).
    debug: { diagnostics: { keywords: false } },
  };
  // The typings stop at the public node API; `build()` and the two scene
  // fields are what the renderer's own Nodes.getForRender sets and calls.
  const builder = new WGSLNodeBuilder(mesh, renderer as never) as unknown as {
    camera: unknown;
    scene: unknown;
    build: () => void;
    fragmentShader: string;
  };
  builder.camera = new OrthographicCamera();
  builder.scene = new Scene();
  builder.build();
  return builder.fragmentShader;
}
