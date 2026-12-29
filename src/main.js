// Taft Rush: composition root. Owned by the lead. The only file that imports every system.
import { emit } from './state.js';
import * as engine from './engine.js';
import * as input from './input.js';
import * as world from './world.js';
import * as spawner from './spawner.js';
import * as items from './items.js';
import * as audio from './audio.js';
import * as ui from './ui.js';

const canvas = document.getElementById('game');
const stage = document.getElementById('stage');

audio.initAudio();
ui.initUI();
world.initWorld();
spawner.initSpawner();
items.initItems();
input.initInput(stage, (action) => emit('input', action));
engine.initEngine(canvas, { world, spawner, items, ui });
engine.start();
