// The explicit Move controls write sibling order by reordering map.nodes keys,
// which is how the app's layout engines read order. These pin the two
// non-obvious operations: a same-side sibling swap and indent-under-previous.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { loadFns } from './helpers/load-app-fns.mjs';

function harness() {
  const map = {
    rootId: 'r',
    nodes: {
      r: { id: 'r', text: 'Root', parent: null, side: 'root' },
      a: { id: 'a', text: 'A', parent: 'r', side: 'right' },
      b: { id: 'b', text: 'B', parent: 'r', side: 'right' },
      c: { id: 'c', text: 'C', parent: 'r', side: 'left' }
    }
  };
  const notes = [];
  const api = loadFns(['moveSibling', '_moveMapKey', 'indentNode', '_lastDescendantId'], {
    READONLY: false,
    map,
    childrenOf: (id) => Object.values(map.nodes).filter(n => n.parent === id).map(n => n.id),
    toast: (m) => notes.push(m),
    pushHistory: () => {},
    autoLayout: () => {},
    withChildIndex: (fn) => fn()
  });
  return { map, notes, ...api };
}

const rightOrder = (map) => Object.values(map.nodes).filter(n => n.parent === 'r' && n.side === 'right').map(n => n.id);

describe('explicit topic move controls', () => {
  test('move up swaps same-side siblings and leaves the other side alone', () => {
    const h = harness();
    assert.deepEqual(rightOrder(h.map), ['a', 'b']);
    assert.equal(h.moveSibling('b', -1), true);
    assert.deepEqual(rightOrder(h.map), ['b', 'a']);
    assert.equal(h.map.nodes.c.side, 'left');
  });

  test('the first sibling cannot move up, the last cannot move down', () => {
    const h = harness();
    assert.equal(h.moveSibling('a', -1), false);
    assert.equal(h.moveSibling('b', 1), false);
    assert.deepEqual(rightOrder(h.map), ['a', 'b']);
  });

  test('indent nests a node under its previous same-side sibling', () => {
    const h = harness();
    assert.equal(h.indentNode('b'), true);
    assert.equal(h.map.nodes.b.parent, 'a');
    // It is now a's child, not one of the root's right-hand siblings.
    assert.deepEqual(rightOrder(h.map), ['a']);
  });

  test('indent on the first sibling is a no-op with an explanation', () => {
    const h = harness();
    assert.equal(h.indentNode('a'), false);
    assert.equal(h.map.nodes.a.parent, 'r');
    assert.match(h.notes.at(-1), /previous sibling/);
  });
});
