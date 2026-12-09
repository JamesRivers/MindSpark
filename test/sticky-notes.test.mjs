// Sticky notes are untrusted map content (a share link/import can carry them)
// and they must survive undo/redo like every other canvas field. These pin the
// two halves that are easy to break: sanitising their shape, and carrying them
// through the history snapshot.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadFns, extractConst, extractFunction } from './helpers/load-app-fns.mjs';

let n = 0;
const { sanitizeMapData } = loadFns(['sanitizeMapData', 'sanitizeNodeFields', 'repairTree', 'safeColor', 'safeImageUrl'], {
  UNSAFE_NODE_IDS: extractConst('UNSAFE_NODE_IDS'),
  uid: () => 'fresh' + (++n),
  SAFE_COLOR_RE: extractConst('SAFE_COLOR_RE'),
  SAFE_ID_RE: extractConst('SAFE_ID_RE'),
  SAFE_IMAGE_RE: extractConst('SAFE_IMAGE_RE'),
  NODE_ALIGNS: extractConst('NODE_ALIGNS'),
});

const base = (extra = {}) => ({
  id: 'm', title: 'T', color: '#e0613a', rootId: 'r',
  nodes: { r: { id: 'r', text: 'Root', parent: null } },
  ...extra
});

describe('sticky notes in map sanitising', () => {
  test('a map without stickies does not grow the field', () => {
    const out = sanitizeMapData(base());
    assert.equal('stickies' in out, false);
  });

  test('valid notes keep their text, colour and position', () => {
    const out = sanitizeMapData(base({ stickies: {
      s1: { id: 's1', text: 'Remember this', x: 12, y: -8, w: 260, h: 180, z: 3, color: '#d9f2ff' }
    } }));
    assert.deepEqual(out.stickies.s1, {
      id: 's1', text: 'Remember this', x: 12, y: -8, w: 260, h: 180, z: 3, color: '#d9f2ff'
    });
  });

  test('sizes, coordinates and colours are repaired, and bad entries dropped', () => {
    const stickies = JSON.parse('{"__proto__":{"text":"pollute"},"ok":{"text":"x","x":99999999,"y":-99999999,"w":10,"h":10,"z":-4,"color":"javascript:alert(1)"},"nope":null}');
    const out = sanitizeMapData(base({ stickies }));
    assert.equal(Object.prototype.hasOwnProperty.call(out.stickies, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(out.stickies, 'nope'), false);
    const s = out.stickies.ok;
    assert.equal(s.x, 200000);
    assert.equal(s.y, -200000);
    assert.equal(s.w, 140, 'minimum width');
    assert.equal(s.h, 90, 'minimum height');
    assert.equal(s.z, 0, 'negative z clamped');
    assert.equal(s.color, '#fff7b0', 'invalid colour falls back to the note yellow');
  });

  test('text is bounded', () => {
    const out = sanitizeMapData(base({ stickies: { s: { text: 'x'.repeat(25000) } } }));
    assert.equal(out.stickies.s.text.length, 20000);
  });
});

function historyHarness() {
  const map = base({ nodes: { r: { id: 'r', text: 'Root', parent: null } } });
  const titleEl = { value: '' };
  const api = new Function('$', 'autoLayout', 'updateUndo',
    `let map = arguments[3]; let history = [], hpos = -1;
     const scheduleSave = () => {}, mdMode = false, _mdSyncing = false, syncTextFromMap = () => {};
     ${extractFunction('historySnapshot')}
     ${extractFunction('pushHistory')}
     ${extractFunction('restore')}
     ${extractFunction('undo')}
     ${extractFunction('redo')}
     return { pushHistory, undo, redo, get map(){ return map; }, get depth(){ return history.length; } };`)(
    () => titleEl, () => {}, () => {}, map);
  return { api, map };
}

describe('sticky notes in undo / redo', () => {
  test('creating, moving and deleting notes is undoable', () => {
    const { api, map } = historyHarness();
    api.pushHistory();                     // baseline: no notes
    map.stickies = { s1: { id: 's1', text: 'A', x: 0, y: 0, w: 240, h: 160, z: 1, color: '#fff7b0' } };
    api.pushHistory();
    assert.equal(api.depth, 2);

    map.stickies.s1.x = 300;
    map.stickies.s1.text = 'B';
    api.pushHistory();
    assert.equal(api.depth, 3);

    api.undo();
    assert.equal(api.map.stickies.s1.x, 0);
    assert.equal(api.map.stickies.s1.text, 'A');

    api.undo();
    assert.deepEqual(api.map.stickies, {});

    api.redo();
    assert.equal(api.map.stickies.s1.text, 'A');
  });

  test('a no-op push after a note edit is deduped', () => {
    const { api, map } = historyHarness();
    api.pushHistory();
    map.stickies = { s1: { id: 's1', text: 'A', x: 0, y: 0, w: 240, h: 160, z: 1, color: '#fff7b0' } };
    api.pushHistory();
    const depth = api.depth;
    api.pushHistory();
    assert.equal(api.depth, depth);
  });
});

describe('group colour', () => {
  test('recolours selected nodes and sticky notes, leaving the root alone', () => {
    const map = base({
      nodes: {
        r: { id: 'r', text: 'Root', parent: null, color: '#e0613a' },
        a: { id: 'a', text: 'A', parent: 'r', color: '#fff' }
      },
      stickies: { s1: { id: 's1', text: 'note', x: 0, y: 0, w: 240, h: 160, z: 1, color: '#fff7b0' } }
    });
    const toast = [];
    const { bulkRecolor } = loadFns(['bulkRecolor'], {
      multiSel: new Set(['r', 'a']),
      multiSelStickies: new Set(['s1']),
      map,
      pushHistory: () => {},
      render: () => {},
      updateMultiSelUI: () => {},
      toast: (m) => toast.push(m)
    });
    bulkRecolor('#d9f2ff');
    assert.equal(map.nodes.a.color, '#d9f2ff');
    assert.equal(map.nodes.r.color, '#e0613a', 'the root keeps the map accent');
    assert.equal(map.stickies.s1.color, '#d9f2ff');
    assert.match(toast[0], /2 items/);
  });
});

describe('group boxes in map sanitising', () => {
  test('a map without groups does not grow the field', () => {
    const out = sanitizeMapData(base());
    assert.equal('groups' in out, false);
  });

  test('valid groups keep their geometry and label', () => {
    const out = sanitizeMapData(base({ groups: [
      { id: 'g1', x: 10, y: 20, w: 300, h: 200, label: 'Research' }
    ] }));
    assert.deepEqual(out.groups[0], { id: 'g1', x: 10, y: 20, w: 300, h: 200, label: 'Research' });
  });

  test('sizes are clamped, labels bounded, bad entries dropped and ids made unique', () => {
    const out = sanitizeMapData(base({ groups: [
      null,
      { id: 'g1', x: 1e9, y: -1e9, w: 1, h: 1, label: 'x'.repeat(200) },
      { id: 'g1', x: 0, y: 0, w: 360, h: 240, label: 'second' }
    ] }));
    assert.equal(out.groups.length, 2);
    const a=out.groups[0], b=out.groups[1];
    assert.equal(a.x, 200000);
    assert.equal(a.y, -200000);
    assert.equal(a.w, 100);
    assert.equal(a.h, 80);
    assert.equal(a.label.length, 80);
    assert.notEqual(a.id, b.id, 'duplicate ids are renamed');
  });
});

describe('group boxes in undo / redo', () => {
  test('creating and resizing a group is undoable', () => {
    const { api, map } = historyHarness();
    api.pushHistory();
    map.groups = [{ id: 'g1', x: 0, y: 0, w: 360, h: 240, label: 'Group' }];
    api.pushHistory();
    map.groups[0].w = 500;
    api.pushHistory();
    api.undo();
    assert.equal(api.map.groups[0].w, 360);
    api.undo();
    assert.deepEqual(api.map.groups, []);
    api.redo();
    assert.equal(api.map.groups[0].label, 'Group');
  });
});

describe('sticky notes and groups in share payloads', () => {
  test('_shareePayload carries both new canvas object types', () => {
    const { _shareePayload } = loadFns(['_shareePayload']);
    const p = _shareePayload(base({
      stickies: { s1: { id: 's1', text: 'note' } },
      groups: [{ id: 'g1', label: 'Group' }]
    }));
    assert.deepEqual(p.stickies, { s1: { id: 's1', text: 'note' } });
    assert.deepEqual(p.groups, [{ id: 'g1', label: 'Group' }]);
  });
});
