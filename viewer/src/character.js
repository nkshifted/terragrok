/**
 * The explorer's body: a rigged glTF character driven by a shared set of animation clips.
 *
 * Assets live in /characters (packed by experiments/pack_characters.py from Quaternius's CC0
 * Universal Base Characters, Modular Character Outfits and Universal Animation Library). Bodies,
 * outfits, hairstyles and clips all use one skeleton with the same bone names, so:
 *   - a clip made on the library's mannequin plays on any body by name, and
 *   - a hairstyle (its own skinned mesh) is re-bound to the body's bones.
 *
 * A preset is an outfit + head + skin tone + hairstyles. Add one to CHARACTER_PRESETS to offer
 * another. A `puppet` preset has no rigged body at all: the caller shows its own figure.
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const BASE = '/characters/';
const MODEL_HEIGHT_M = 1.8; // the kit's bodies, standing

export const CHARACTER_PRESETS = [
  {
    id: 'rowan',
    label: 'Rowan',
    outfit: 'Male_Ranger',
    head: 'Superhero_Male_FullBody',
    skin: 'T_Superhero_Male_Light',
    hair: ['Hair_SimpleParted', 'Hair_Beard'],
    hairColor: '#8a5a34',
    hide: /Head_Hood/, // hair and a raised hood do not fit together
  },
  { id: 'amara', label: 'Amara', outfit: 'Female_Ranger', outfitColor: 'T_Ranger_3_BaseColor', head: 'Superhero_Female_FullBody', hair: [], hairColor: '#3a2618' },
  { id: 'malik', label: 'Malik', outfit: 'Male_Peasant', head: 'Superhero_Male_FullBody', hair: ['Hair_Buzzed'], hairColor: '#2c2019' },
  {
    id: 'freya',
    label: 'Freya',
    outfit: 'Female_Peasant',
    outfitColor: 'T_Peasant_2_BaseColor',
    head: 'Superhero_Female_FullBody',
    skin: 'T_Superhero_Female_Light',
    hair: ['Hair_Long'],
    hairColor: '#e0b45e',
  },
  // The first explorer: the little figure with the pointed hat and backpack that main.js
  // builds from primitives. It has no model to load, and no clips: it bobs and its cape swings.
  { id: 'pip', label: 'Pip', puppet: true },
];

/** Motion name -> clip in animations.glb */
const MOTIONS = {
  idle: 'Idle_Loop',
  walk: 'Walk_Loop',
  jog: 'Jog_Fwd_Loop',
  sprint: 'Sprint_Loop',
  swim: 'Swim_Fwd_Loop',
  tread: 'Swim_Idle_Loop',
  jump: 'Jump_Loop',
  sit: 'Sitting_Idle_Loop',
  // Sitting on the ground: the chair pose, with the knees straightened so the legs lie out in
  // front and the body lowered until the seat is on the ground (see update())
  sitGround: 'Sitting_Idle_Loop',
  drive: 'Driving_Loop',
  // Lying on an air mattress: the swim stroke's arms, with the hips and legs lying still
  paddleLie: 'Swim_Arms_Loop',
};

// What stays still in the arms-only stroke: everything from the lower back down
const STILL_IN_ARMS_STROKE = /^(root|pelvis|spine_01|thigh_[lr]|calf_[lr]|foot_[lr]|ball_[lr]|ball_leaf_[lr])\./;

// The moment in the swim stroke when the legs are together (the feet 0.14 m apart; at its
// start, mid-kick, they are 0.77 apart)
const SWIM_LEGS_TOGETHER_AT = 0.367;

/**
 * A copy of `clip` named `name` whose lower body holds its pose at time `holdAt` for the whole
 * loop: the arms and shoulders still stroke, the legs lie relaxed.
 */
export function armsOnlyClip(clip, name, holdAt = 0) {
  const tracks = clip.tracks.map((t) => {
    if (!STILL_IN_ARMS_STROKE.test(t.name)) return t;
    const held = Array.from(t.createInterpolant().evaluate(holdAt));
    return new t.constructor(t.name, [0, clip.duration], [...held, ...held]);
  });
  return new THREE.AnimationClip(name, clip.duration, tracks);
}

// How far above the thighs the seat of the trousers is, in model metres: the body is lowered
// until the thighs are this high off the ground
const SEAT_ABOVE_GROUND_M = 0.11;
const LEG_BONES = ['calf_l', 'calf_r', 'foot_l', 'foot_r'];

const loader = new GLTFLoader();
let clipsPromise = null;

/**
 * Clips retargeted by bone name. Only rotations are kept, plus the pelvis position (the body's
 * bounce and lean): other positions and all scales would impose the mannequin's proportions.
 */
function loadClips() {
  if (!clipsPromise) {
    clipsPromise = loader.loadAsync(`${BASE}animations.glb`).then((gltf) => {
      const byName = new Map();
      for (const clip of gltf.animations) {
        clip.tracks = clip.tracks.filter((t) => t.name.endsWith('.quaternion') || t.name === 'pelvis.position');
        byName.set(clip.name, clip);
      }
      const swim = byName.get(MOTIONS.swim);
      if (swim) byName.set(MOTIONS.paddleLie, armsOnlyClip(swim, MOTIONS.paddleLie, SWIM_LEGS_TOGETHER_AT));
      return byName;
    });
  }
  return clipsPromise;
}

const HEAD_BONES = new Set(['Head', 'neck_01']);

async function loadTexture(name) {
  const map = await new THREE.TextureLoader().loadAsync(`${BASE}tex/${name}.jpg`);
  map.flipY = false; // glTF convention
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

/** Drop every triangle that is not on the head or neck (judged by each vertex's main bone). */
function keepHeadOnly(mesh) {
  const g = mesh.geometry;
  const { skinIndex, skinWeight } = g.attributes;
  const headIdx = new Set();
  mesh.skeleton.bones.forEach((b, i) => HEAD_BONES.has(b.name) && headIdx.add(i));
  const onHead = (v) => {
    let best = -1;
    let bone = 0;
    for (let k = 0; k < 4; k++) {
      const w = skinWeight.getComponent(v, k);
      if (w > best) {
        best = w;
        bone = skinIndex.getComponent(v, k);
      }
    }
    return headIdx.has(bone);
  };
  const src = g.index.array;
  const kept = [];
  for (let i = 0; i < src.length; i += 3) {
    if (onHead(src[i]) && onHead(src[i + 1]) && onHead(src[i + 2])) kept.push(src[i], src[i + 1], src[i + 2]);
  }
  g.setIndex(kept);
}

/** Re-bind a skinned mesh from its own skeleton to `bones` (same rig, matched by name). */
function adopt(mesh, bones, anchor) {
  const target = mesh.skeleton.bones.map((b) => bones.get(b.name));
  if (target.some((b) => !b)) return false; // not this rig
  anchor.add(mesh);
  mesh.bind(new THREE.Skeleton(target, mesh.skeleton.boneInverses), mesh.bindMatrix);
  mesh.castShadow = true;
  mesh.frustumCulled = false; // skinned bounds are the bind pose's; the animated body leaves them
  return true;
}

function skinnedMeshes(root) {
  const out = [];
  root.traverse((o) => o.isSkinnedMesh && out.push(o));
  return out;
}

/**
 * A preset is assembled on the outfit's skeleton: the outfit is a headless clothed body, and
 * the head (cut from a base body), eyes, eyebrows and hair are re-bound to its bones.
 */
async function loadBody(preset) {
  const [outfit, base, skinMap, clothMap, ...hair] = await Promise.all([
    loader.loadAsync(`${BASE}${preset.outfit}.gltf`),
    loader.loadAsync(`${BASE}${preset.head}.gltf`),
    preset.skin ? loadTexture(preset.skin) : null,
    preset.outfitColor ? loadTexture(preset.outfitColor) : null,
    ...(preset.hair || []).map((name) => loader.loadAsync(`${BASE}${name}.gltf`)),
  ]);
  const root = outfit.scene;
  const bones = new Map();
  root.traverse((o) => o.isBone && bones.set(o.name, o));
  let anchor = root;
  const setMap = (material, map) => {
    material.map = map;
    material.needsUpdate = true;
  };
  for (const mesh of skinnedMeshes(root)) {
    anchor = mesh.parent.isSkinnedMesh ? anchor : mesh.parent;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    if (preset.hide?.test(mesh.name) || preset.hide?.test(mesh.parent.name)) mesh.visible = false;
    const name = mesh.material.name || '';
    // Bare arms on the outfit share the base bodies' skin layout
    if (skinMap && /MI_Regular_/.test(name)) setMap(mesh.material, skinMap);
    if (clothMap && /MI_(Ranger|Peasant)/.test(name)) setMap(mesh.material, clothMap);
  }
  for (const mesh of skinnedMeshes(base.scene)) {
    const isBody = /MI_Superhero_/.test(mesh.material.name || '');
    if (isBody) {
      keepHeadOnly(mesh);
      if (skinMap) setMap(mesh.material, skinMap);
    }
    adopt(mesh, bones, anchor);
  }
  for (const h of hair) {
    for (const mesh of skinnedMeshes(h.scene)) adopt(mesh, bones, anchor);
  }
  // The kit's hair and eyebrow textures are greyscale, made to be tinted
  if (preset.hairColor) {
    for (const mesh of skinnedMeshes(root)) {
      if (/MI_Hair/.test(mesh.material.name || '')) mesh.material.color.set(preset.hairColor);
    }
  }
  return root;
}


/**
 * @param {object} opts
 * @param {THREE.Object3D} opts.parent   group that is positioned and turned as the player
 * @param {number} opts.height           standing height in world units
 * @param {() => void} [opts.onReady]    called each time a preset has finished loading
 * @param {(root: THREE.Object3D) => Promise<void>} [opts.prepare]  readies a built body for the
 *   GPU (compiles its shaders, uploads its textures) before it is shown, so the switch to it
 *   does not stall a frame
 */
export function createCharacter({ parent, height, onReady, prepare }) {
  const holder = new THREE.Group();
  holder.scale.setScalar(height / MODEL_HEIGHT_M);
  parent.add(holder);

  let model = null;
  let mixer = null;
  let actions = new Map();
  let current = null;
  let motion = 'idle';
  let presetIndex = -1;
  let loadToken = 0;
  // Sitting on the ground: the leg bones' rest rotations (a straight leg), and how far into the
  // pose the body is, 0..1, so that sitting down and getting up are eased
  let legRest = [];
  let sitBlend = 0;
  const thighPos = new THREE.Vector3();

  function play(name, fade) {
    const next = actions.get(name) || actions.get('idle');
    if (!next || next === current) return;
    next.reset().setEffectiveWeight(1).fadeIn(fade).play();
    if (current) current.fadeOut(fade);
    current = next;
  }

  // Each preset is built once and kept: switching back to it costs no requests, no shader
  // compiles and no texture uploads. index -> Promise<{ root, mixer, actions, legRest }>
  const built = new Map();

  function build(i) {
    if (!built.has(i)) {
      const job = (async () => {
        const [clips, root] = await Promise.all([loadClips(), loadBody(CHARACTER_PRESETS[i])]);
        const mixer = new THREE.AnimationMixer(root);
        const actions = new Map();
        for (const [name, clipName] of Object.entries(MOTIONS)) {
          const clip = clips.get(clipName);
          if (clip) actions.set(name, mixer.clipAction(clip));
        }
        const legRest = LEG_BONES.map((name) => root.getObjectByName(name)).filter(Boolean).map((bone) => ({ bone, rest: bone.quaternion.clone() }));
        if (prepare) await prepare(root).catch((err) => console.warn('[character] prepare failed', err.message));
        return { root, mixer, actions, legRest };
      })();
      built.set(i, job);
      job.catch(() => built.delete(i)); // a failed load is tried again next time
    }
    return built.get(i);
  }

  function detach() {
    if (!model) return;
    mixer.stopAllAction();
    holder.remove(model);
    model.position.y = 0;
    for (const { bone, rest } of legRest) bone.quaternion.copy(rest);
    model = null;
    mixer = null;
    actions = new Map();
    current = null;
  }

  /** The current body stays on screen until the next one is built and ready to draw. */
  async function setPreset(index) {
    const i = ((index % CHARACTER_PRESETS.length) + CHARACTER_PRESETS.length) % CHARACTER_PRESETS.length;
    if (i === presetIndex) return;
    presetIndex = i;
    const token = ++loadToken;
    if (CHARACTER_PRESETS[i].puppet) {
      detach();
      onReady?.();
      return;
    }
    const next = await build(i);
    if (token !== loadToken) return; // another preset was picked meanwhile; this one stays built
    detach();
    ({ root: model, mixer, actions, legRest } = next);
    holder.add(model);
    sitBlend = 0;
    play(motion, 0);
    onReady?.();
  }

  return {
    get ready() {
      return Boolean(model);
    },
    get presetIndex() {
      return presetIndex;
    },
    holder,
    setPreset,
    /** @param {keyof MOTIONS} name  @param {number} [rate] playback speed */
    setMotion(name, rate = 1) {
      motion = name;
      if (!mixer) return;
      play(name, 0.22);
      if (current) current.timeScale = rate;
    },
    update(dt) {
      if (!mixer) return;
      mixer.update(dt);
      sitBlend = THREE.MathUtils.clamp(sitBlend + (motion === 'sitGround' ? 1 : -1) * dt * 2.5, 0, 1);
      if (sitBlend === 0) {
        model.position.y = 0;
        return;
      }
      const k = sitBlend * sitBlend * (3 - 2 * sitBlend);
      for (const { bone, rest } of legRest) bone.quaternion.slerp(rest, k);
      // Lower the body so the thighs lie just over the ground the holder stands on
      model.position.y = 0;
      model.updateMatrixWorld(true);
      const thigh = model.getObjectByName('thigh_l');
      if (thigh) {
        holder.worldToLocal(thigh.getWorldPosition(thighPos));
        model.position.y = -(thighPos.y - SEAT_ABOVE_GROUND_M) * k;
      }
    },
    /** True once the body is all the way down in a ground sit. */
    get seated() {
      return sitBlend === 1;
    },
  };
}
