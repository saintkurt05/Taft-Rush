// Taft Rush: shared constants. Owned by the lead. Imports nothing.
//
// World units are roughly metres.
//   x: right is positive, lane centres at lane * LANE_WIDTH
//   y: up is positive, road surface is y = 0
//   z: forward is positive and RELATIVE TO THE PLAYER, who is always at z = 0.
//      Entities approach by having their z decrease.

export const LANES = [-1, 0, 1];
export const LANE_WIDTH = 2;

export const DPR_CAP = 2;
export const MAX_DT = 1 / 20; // clamp for a slow frame or a tab switch (seconds)

export const VIEW = {
  spawnZ: 95,    // entities enter here
  despawnZ: -8,  // entities whose far end is behind this are recycled
  nearClip: -5,  // never project anything nearer than this
};

export const CAMERA = {
  back: 7,          // camera distance behind the player
  height: 6.2,      // camera height above the road
  horizon: 0.36,    // horizon as a fraction of view height
  followX: 0.45,    // how much of the player's x the camera follows
};

export const PLAYER = {
  width: 0.9,        // visual size
  height: 1.7,
  depth: 0.7,
  hitWidth: 0.62,    // forgiving hitbox, smaller than the visual
  hitHeight: 1.5,
  rollHeight: 0.75,  // hitbox height while rolling
  hitDepth: 0.4,
  gravity: 30,
  jumpVelocity: 9.6, // apex about 1.54, air time about 0.64 s
  fastFallVelocity: -20,
  rollTime: 0.6,
  laneTime: 0.16,    // seconds per lane change
  bufferTime: 0.28,  // how long a queued swipe stays valid
  coyoteTime: 0.06,
  maxTilt: 0.22,     // radians
};

export const INPUT = {
  swipeThreshold: 28, // CSS px
};

// Obstacle catalogue. hit: what happens on contact.
//   crash    = game over (unless a skateboard absorbs it)
//   stumble  = small delay, run continues
// avoid: which moves clear it. 'lane' always works.
// y0..y1 is the vertical hit extent, w and len the visual footprint.
export const OBSTACLES = {
  jeepney:  { hit: 'crash',   avoid: ['lane'],         w: 1.75, len: 5.0, y0: 0,    y1: 2.3 },
  bus:      { hit: 'crash',   avoid: ['lane'],         w: 1.85, len: 9.0, y0: 0,    y1: 3.1 },
  tricycle: { hit: 'crash',   avoid: ['lane'],         w: 1.5,  len: 2.2, y0: 0,    y1: 1.7 },
  pillar:   { hit: 'crash',   avoid: ['lane'],         w: 1.4,  len: 1.4, y0: 0,    y1: 9.0 }, // lane -1 only
  barrier:  { hit: 'crash',   avoid: ['lane', 'jump'], w: 1.8,  len: 0.6, y0: 0,    y1: 0.9 },
  overhead: { hit: 'crash',   avoid: ['lane', 'roll'], w: 1.9,  len: 0.5, y0: 1.05, y1: 3.4 },
  cone:     { hit: 'stumble', avoid: ['lane', 'jump'], w: 0.6,  len: 0.6, y0: 0,    y1: 0.7 },
  puddle:   { hit: 'stumble', avoid: ['lane', 'jump'], w: 1.5,  len: 1.8, y0: 0,    y1: 0.06 },
};

// Speed in units/s, eased between tiers by elapsed run time in seconds.
// minutesPerSecond is how fast Taft minutes pass in that tier.
export const SPEED_TIERS = [
  { at: 0,   speed: 14, minutesPerSecond: 1.0,  name: 'LIGHT TRAFFIC' },
  { at: 25,  speed: 17, minutesPerSecond: 1.2,  name: 'MODERATE' },
  { at: 55,  speed: 20, minutesPerSecond: 1.45, name: 'HEAVY' },
  { at: 90,  speed: 24, minutesPerSecond: 1.7,  name: 'RUSH HOUR' },
  { at: 140, speed: 28, minutesPerSecond: 2.0,  name: 'PAYDAY FRIDAY' },
];

export const STATIONS = [
  'BACLARAN', 'EDSA', 'LIBERTAD', 'GIL PUYAT', 'VITO CRUZ',
  'QUIRINO', 'PEDRO GIL', 'UN AVE', 'CENTRAL',
];
export const STATION_INTERVAL = 15; // Taft minutes of progress between stations

export const STUMBLE = {
  delayMinutes: 3,
  invulnerable: 0.7, // seconds during which another stumble is ignored
  wobble: 0.45,      // seconds of camera wobble
};

export const SCORE = {
  perSecond: 10,
  coin: 5,
  nearMiss: 25,
  comboStep: 5,      // near misses per extra combo multiplier
  comboMax: 5,
  comboTimeout: 5,   // seconds
};

export const NEAR_MISS_GAP = 0.75; // max sideways gap (units) that counts

export const POWERUPS = {
  board:  { duration: 10, label: 'SKATEBOARD', speedBoost: 1.15 },
  magnet: { duration: 8,  label: 'MAGNET', radius: 6 },
  double: { duration: 10, label: 'EXACT FARE x2' },
};

export const COLORS = {
  ink: '#16181d',
  asphalt: '#4b4d55', asphaltDark: '#3c3e46', laneLine: '#f4e9c8',
  sidewalk: '#b9a98f', curb: '#e8dcc0',
  concrete: '#a8a59c', concreteDark: '#7d7a73', concreteLight: '#c9c5ba',
  jeepRed: '#d8262f', jeepYellow: '#ffc61a', jeepBlue: '#1f56c4',
  jeepGreen: '#12915a', chrome: '#dfe5ea',
  mmdaOrange: '#ff6a13', mmdaPink: '#ff5fa2', mmdaBlue: '#2a6fdb',
  lrtYellow: '#ffd23c', lrtWhite: '#f5f3ea', lrtGreen: '#177245',
  coin: '#ffcf33', coinDark: '#c98a10',
  puddle: '#5f8fb0',
  cream: '#fff4d6',
};

// Sky keyframes by progress minutes; world.js interpolates and wraps.
export const SKY = [
  { at: 0,   top: '#3f9be0', bottom: '#cfeaf5', light: 1.0 },
  { at: 45,  top: '#3a7fc4', bottom: '#ffe0a3', light: 0.95 },
  { at: 80,  top: '#5b3f8f', bottom: '#ff8a4c', light: 0.8 },
  { at: 110, top: '#1d1f4b', bottom: '#d6547a', light: 0.6 },
  { at: 135, top: '#0d1233', bottom: '#3d3a72', light: 0.5 },
  { at: 170, top: '#3f9be0', bottom: '#cfeaf5', light: 1.0 },
];

export const STORAGE = { best: 'taftrush.best', mute: 'taftrush.mute', vhs: 'taftrush.vhs' };
