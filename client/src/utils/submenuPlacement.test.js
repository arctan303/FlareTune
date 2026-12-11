import assert from 'node:assert/strict';
import test from 'node:test';
import { placeSubmenu, pointerAimsAtSubmenu } from './submenuPlacement.js';

test('submenus open on the available side and stay inside a short or narrow viewport', () => {
  const trigger = { top: 210 };
  const child = { width: 185, height: 150 };
  const parent = { left: 580, right: 760, top: 160 };
  assert.deepEqual(placeSubmenu(parent, trigger, child, { width: 1100, height: 300 }),
    { side: 'right', left: 764, top: 142 });
  assert.deepEqual(placeSubmenu(parent, trigger, child, { width: 780, height: 300 }),
    { side: 'left', left: 391, top: 142 });
  assert.deepEqual(placeSubmenu({ left: 140, right: 318, top: 160 }, trigger, child, { width: 320, height: 500 }),
    { side: 'inline', left: 127, top: 160 });
});

test('a diagonal approach stays protected only toward the submenu’s actual near edge', () => {
  const start = { x: 160, y: 70 };
  const right = { left: 206, right: 380, top: 45, bottom: 240 };
  const left = { left: 2, right: 118, top: 45, bottom: 240 };
  assert.equal(pointerAimsAtSubmenu(start, { x: 185, y: 100 }, right, 'right'), true);
  assert.equal(pointerAimsAtSubmenu(start, { x: 140, y: 120 }, left, 'left'), true);
  assert.equal(pointerAimsAtSubmenu(start, { x: 141, y: 200 }, left, 'left'), false);
  assert.equal(pointerAimsAtSubmenu(start, { x: 141, y: 90 }, right, 'right'), false);
  assert.equal(pointerAimsAtSubmenu(start, { x: 185, y: 100 }, right, 'inline'), false);
});
